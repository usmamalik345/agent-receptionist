/**
 * LiveKit Agents worker: STT (LiveKit Inference) -> platform orchestrator -> TTS.
 * Barge-in / interruptions are handled by the Agents SDK.
 *
 * Run (from the repo root, with LIVEKIT_* in the environment):
 *   npm run agent:dev                      (tsx, for development)
 *   npm run agent:build && npm run agent:prod   (prebuilt JS: job processes start in ~1s)
 *
 * Job processes import this module, so nothing heavy runs at import time: the platform
 * (22 tenants, persistence) is built once per job process in prewarm, never per job.
 *
 * Do not set agentName: automatic dispatch joins any new room (console + Agents Playground).
 * Tenant comes from the room name (`erth-abu-dhabi-xxxx`) or room/participant metadata.
 */
import 'dotenv/config'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  type JobContext,
  ServerOptions,
  cli,
  defineAgent,
  inference,
  voice,
  AgentSessionEventTypes,
} from '@livekit/agents'
import type { ChatContext, JobProcess } from '@livekit/agents'
import { ParticipantKind } from '@livekit/rtc-node'
import { createResponseCache } from '../cache.ts'
import { loadLatencyConfig } from '../latency.ts'
import { createPersistence } from '../platform/bootstrap.ts'
import { loadPlatformEnv } from '../platform/config.ts'
import { createLogger } from '../platform/logger.ts'
import { Platform } from '../platform/orchestrator.ts'
import { loadTenants } from '../platform/registry.ts'
import { defaultTraceSink } from '../tracing.ts'
import { indexFor } from '../../src/lib/rag/answer.ts'
import { createVoiceTurnMeter, latencyLogFields, type VoiceTurnMeter } from './latency.ts'
import { livekitModels, sttModelOptions, ttsOptions, WORKER_PROCESS_OPTIONS } from './models.ts'
import { PlatformLlmPlaceholder, VOICE_ACK } from './placeholderLlm.ts'
import { VoiceSession } from './session.ts'
import { jobRoomIdentity } from './tenant.ts'
import { livekitConfigured } from './token.ts'

export type WorkerUserData = {
  voice: VoiceSession
  meter: VoiceTurnMeter | null
  /** true while llmNode is producing a reply — silence prompts must not cancel it */
  generating: boolean
}

export function lastUserText(chatCtx: ChatContext): string {
  for (let i = chatCtx.items.length - 1; i >= 0; i--) {
    const it = chatCtx.items[i]
    if (it && it.type === 'message' && it.role === 'user') {
      const raw = 'rawTextContent' in it ? (it as { rawTextContent?: string }).rawTextContent : undefined
      return (it.textContent ?? raw ?? '').trim()
    }
  }
  return ''
}

/** Say VOICE_ACK only if the orchestrator has not answered within this many ms. */
const ACK_AFTER_MS = 900

export async function settlesWithin(p: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms)
  })
  try {
    return await Promise.race([p.then(() => true, () => true), timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

async function createWorkerPlatform(): Promise<{ platform: Platform; tenants: Map<string, { id: string }> }> {
  const logger = createLogger({ service: 'livekit-worker' })
  const { config, problems } = loadPlatformEnv()
  for (const p of problems) logger.error('config_problem', { problem: p })
  const { tenants, errors } = loadTenants(config.tenantsDir)
  for (const e of errors) logger.error('tenant_file_rejected', { file: e.file, problems: e.problems })
  const sink = defaultTraceSink()
  const traceSink = (r: object) => {
    try {
      sink(r)
    } catch (e) {
      logger.warn('trace_write_failed', { error: e instanceof Error ? e.message : String(e) })
    }
  }
  const persistence = await createPersistence(config, logger)
  const platform = new Platform({
    tenants,
    logger,
    traceSink,
    cache: createResponseCache(),
    defaultRateLimitPerMinute: config.defaultRateLimitPerMinute,
    store: persistence.store,
    callLog: persistence.callLog,
  })
  // Build each tenant's knowledge index here (prewarm), so the first caller question does not pay for it.
  const ragT0 = performance.now()
  for (const t of tenants.values()) indexFor(t)
  logger.info('worker_platform_ready', { tenants: tenants.size, storage: persistence.storage, llm: platform.llm.provider, rag_index_ms: Math.round(performance.now() - ragT0) })
  return { platform, tenants }
}

type Boot = Awaited<ReturnType<typeof createWorkerPlatform>>
let bootPromise: Promise<Boot> | null = null
/** Platform for this process, built on first use (prewarm in a job process), then reused. */
function getBoot(): Promise<Boot> {
  bootPromise ??= createWorkerPlatform()
  return bootPromise
}

/** Another agent already in the room (e.g. a re-dispatched job after a slow start)? */
export function otherAgentInRoom(participants: Iterable<{ kind?: ParticipantKind; identity?: string }>, selfIdentity?: string): string | null {
  for (const p of participants) {
    if (p.kind === ParticipantKind.AGENT && p.identity !== selfIdentity) return p.identity ?? 'agent'
  }
  return null
}

const models = livekitModels()
const silenceBudgetMs = loadLatencyConfig().callerSilenceMs

export default defineAgent({
  prewarm: async (_proc: JobProcess) => {
    const t0 = Date.now()
    await getBoot()
    createLogger({ service: 'livekit-worker' }).info('job_process_prewarmed', { ms: Date.now() - t0 })
  },
  entry: async (ctx: JobContext) => {
    const { platform, tenants } = await getBoot()
    const log = createLogger({ service: 'livekit-worker' })
    const { name: roomName, metadata: roomMeta } = jobRoomIdentity(ctx.job, ctx.room)
    // One receptionist per room: connect first, and if an agent is already there (the
    // server re-dispatched the room, or the caller rejoined), leave without greeting.
    await ctx.connect()
    const existing = otherAgentInRoom(ctx.room.remoteParticipants.values(), ctx.room.localParticipant?.identity)
    if (existing) {
      log.warn('livekit_duplicate_agent_exit', { room: roomName, existing })
      ctx.shutdown('agent already in room')
      return
    }
    const voiceCall = new VoiceSession(platform, tenants.keys(), {
      logger: log,
      fallbackTenant: process.env.LIVEKIT_DEFAULT_TENANT?.trim() || null,
    })
    const tenantId = voiceCall.tenantFor(roomName, roomMeta)
    if (!tenantId) {
      log.warn('livekit_unknown_tenant', { room: roomName })
      const session = new voice.AgentSession({
        tts: new inference.TTS(ttsOptions()),
        stt: new inference.STT({ model: models.stt, language: 'en', modelOptions: sttModelOptions(models.stt) }),
        vad: null,
        turnHandling: { turnDetection: 'stt' },
      })
      await session.start({
        agent: voice.Agent.create({ instructions: 'Explain the room must be named after a tenant.' }),
        room: ctx.room,
      })
      await session.say('I could not tell which business this call is for. Please use a room name that starts with the tenant id, for example erth-abu-dhabi-test.')
      return
    }

    const started = voiceCall.begin(tenantId, { roomName })
    const userData: WorkerUserData = { voice: voiceCall, meter: null, generating: false }
    // An LLM instance is required: the SDK skips generateReply when session.llm is undefined,
    // which is why STT finals produced no speech on the first live user call.
    const sessionLlm = new PlatformLlmPlaceholder()
    const session = new voice.AgentSession<WorkerUserData>({
      stt: new inference.STT({ model: models.stt, language: 'en', modelOptions: sttModelOptions(models.stt) }),
      tts: new inference.TTS(ttsOptions()),
      llm: sessionLlm,
      userData,
      // No local VAD: the default Silero VAD ran on the laptop CPU and fell 5-15s behind realtime
      // (calls felt stuck / not listening). AssemblyAI ends the turn server-side instead, and
      // interruptions come from STT transcripts.
      vad: null,
      turnHandling: {
        turnDetection: 'stt',
        // applied after AssemblyAI's own end-of-turn, so keep it small
        endpointing: { mode: 'fixed', minDelay: 150, maxDelay: 1500 },
        // Off: llmNode advances the booking state machine, so a speculative run on an interim
        // transcript (then re-run on the final one) could repeat or skip a step.
        preemptiveGeneration: { enabled: false },
        // One word ("yes", "no", "Friday") must count, otherwise short answers were dropped.
        interruption: { minDuration: 500, minWords: 1, resumeFalseInterruption: true },
      },
    })

    const agent = voice.Agent.create<WorkerUserData>({
      instructions: 'You are a front-desk receptionist. Replies come from the business orchestrator.',
      llm: sessionLlm,
      async *llmNode(hookCtx, chatCtx) {
        const text = lastUserText(chatCtx)
        if (!text) {
          log.warn('livekit_llm_empty_context', { tenant: tenantId, call_id: started.callId, items: chatCtx.items.length })
          return
        }
        const data = hookCtx.session.userData
        data.generating = true
        clearSilence()
        const meter = data.meter ?? createVoiceTurnMeter()
        data.meter = meter
        meter.markSpeechEnded()
        meter.markSttFinal()
        log.info('livekit_llm_start', { tenant: tenantId, call_id: started.callId, chars_in: text.length })
        try {
          // Only say the short acknowledgement when the orchestrator is slow (Groq turn), so quick
          // template replies are not prefixed with "Sure, let me check." on every turn.
          const pending = data.voice.turn(text, meter)
          if (!(await settlesWithin(pending, ACK_AFTER_MS))) yield VOICE_ACK
          const { result, latency } = await pending
          log.info('livekit_llm_done', {
            tenant: tenantId,
            call_id: started.callId,
            chars_out: result.chunks.reduce((n, c) => n + c.length, 0),
            ...latencyLogFields(latency),
          })
          for (const chunk of result.chunks) yield chunk
        } catch (e) {
          log.warn('livekit_llm_error', { tenant: tenantId, call_id: started.callId, error: e instanceof Error ? e.message : String(e) })
          yield 'Sorry, I had a problem. Could you say that again?'
        } finally {
          data.generating = false
        }
      },
    })

    let silenceTimer: ReturnType<typeof setTimeout> | undefined
    const clearSilence = () => {
      if (silenceTimer) clearTimeout(silenceTimer)
      silenceTimer = undefined
    }
    const armSilence = () => {
      if (userData.generating) return
      clearSilence()
      silenceTimer = setTimeout(() => {
        if (userData.generating) return
        const a = voiceCall.silence(silenceBudgetMs)
        if (a.action !== 'wait' && 'text' in a) session.say(a.text)
      }, silenceBudgetMs)
      silenceTimer.unref?.()
    }

    session.on(AgentSessionEventTypes.UserStateChanged, (ev) => {
      if (ev.newState === 'speaking') {
        clearSilence()
        userData.meter = createVoiceTurnMeter()
      } else if (ev.oldState === 'speaking') {
        userData.meter?.markSpeechEnded()
        armSilence()
      }
    })
    session.on(AgentSessionEventTypes.UserInputTranscribed, (ev) => {
      if (ev.isFinal) {
        if (!userData.meter) userData.meter = createVoiceTurnMeter()
        userData.meter.markSpeechEnded()
        userData.meter.markSttFinal()
        // never log ev.transcript (caller words)
        log.info('livekit_stt_final', { tenant: tenantId, call_id: started.callId, chars_in: ev.transcript.length })
      }
    })
    session.on(AgentSessionEventTypes.AgentStateChanged, (ev) => {
      if (ev.newState === 'speaking') {
        const meter = userData.meter
        const latency = meter?.takeTtsFirstAudio()
        const call = voiceCall.current
        if (latency && call) {
          log.info('livekit_ttfa', { tenant: tenantId, call_id: call.callId, ...latencyLogFields(latency) })
        }
      }
      if (ev.newState === 'listening') armSilence()
    })
    session.on(AgentSessionEventTypes.Close, () => {
      clearSilence()
      voiceCall.end()
    })

    await session.start({ agent, room: ctx.room })
    await session.say(started.greeting)
    log.info('livekit_job_ready', { tenant: tenantId, call_id: started.callId, room: roomName, stt: models.stt, tts: models.tts, turn_detection: 'stt', tts_rate: ttsOptions().modelOptions.speaking_rate ?? null })
  },
})

function launchedAsMain(): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return fileURLToPath(import.meta.url) === path.resolve(entry)
  } catch {
    return false
  }
}

if (launchedAsMain()) {
  if (!livekitConfigured()) {
    process.stderr.write('LiveKit worker: set LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET (see .env.example), then retry.\n')
    process.exit(1)
  }
  // No local VAD / turn-detector is used, so job and inference processes skip loading the
  // native local-inference model (saves seconds of CPU per process on a laptop).
  process.env.LIVEKIT_AGENTS_PRELOAD_LOCAL_INFERENCE ??= '0'
  const modelsNote = livekitModels()
  createLogger({ service: 'livekit-worker' }).info('worker_starting', { stt: modelsNote.stt, tts: modelsNote.tts })
  cli.runApp(new ServerOptions({ agent: fileURLToPath(import.meta.url), ...WORKER_PROCESS_OPTIONS }))
}
