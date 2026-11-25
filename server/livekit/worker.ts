/**
 * LiveKit Agents worker: STT (LiveKit Inference) -> platform orchestrator -> TTS.
 * Barge-in / interruptions are handled by the Agents SDK.
 *
 * Run (from the repo root, with LIVEKIT_* in the environment):
 *   npm run agent:dev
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
import type { ChatContext } from '@livekit/agents'
import { createResponseCache } from '../cache.ts'
import { loadLatencyConfig } from '../latency.ts'
import { createPersistence } from '../platform/bootstrap.ts'
import { loadPlatformEnv } from '../platform/config.ts'
import { createLogger } from '../platform/logger.ts'
import { Platform } from '../platform/orchestrator.ts'
import { loadTenants } from '../platform/registry.ts'
import { defaultTraceSink } from '../tracing.ts'
import { createVoiceTurnMeter, latencyLogFields, type VoiceTurnMeter } from './latency.ts'
import { livekitModels } from './models.ts'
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
  logger.info('worker_platform_ready', { tenants: tenants.size, storage: persistence.storage, llm: platform.llm.provider })
  return { platform, tenants }
}

const boot = createWorkerPlatform()
const models = livekitModels()
const silenceBudgetMs = loadLatencyConfig().callerSilenceMs

export default defineAgent({
  entry: async (ctx: JobContext) => {
    const { platform, tenants } = await boot
    const log = createLogger({ service: 'livekit-worker' })
    const { name: roomName, metadata: roomMeta } = jobRoomIdentity(ctx.job, ctx.room)
    const voiceCall = new VoiceSession(platform, tenants.keys(), {
      logger: log,
      fallbackTenant: process.env.LIVEKIT_DEFAULT_TENANT?.trim() || null,
    })
    const tenantId = voiceCall.tenantFor(roomName, roomMeta)
    if (!tenantId) {
      log.warn('livekit_unknown_tenant', { room: roomName })
      await ctx.connect()
      const session = new voice.AgentSession({
        tts: new inference.TTS({ model: models.tts }),
        stt: new inference.STT({ model: models.stt, language: 'en' }),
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
      stt: new inference.STT({ model: models.stt, language: 'en' }),
      tts: new inference.TTS({ model: models.tts }),
      llm: sessionLlm,
      userData,
      // VAD-only: skip the on-box turn-detector/EOU model (CPU + 2.5s uncertain delays).
      turnHandling: {
        turnDetection: 'vad',
        endpointing: { mode: 'fixed', minDelay: 400, maxDelay: 800 },
        preemptiveGeneration: { enabled: true, preemptiveTts: true },
        interruption: { minDuration: 700, minWords: 2, resumeFalseInterruption: true },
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
          // Start TTS immediately so a ~7s Groq turn is not cancelled by barge-in or the silence timer.
          yield VOICE_ACK
          const { result, latency } = await data.voice.turn(text, meter)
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
    await ctx.connect()
    await session.say(started.greeting)
    log.info('livekit_job_ready', { tenant: tenantId, call_id: started.callId, room: roomName, stt: models.stt, tts: models.tts })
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
  const modelsNote = livekitModels()
  createLogger({ service: 'livekit-worker' }).info('worker_starting', { stt: modelsNote.stt, tts: modelsNote.tts })
  cli.runApp(new ServerOptions({ agent: fileURLToPath(import.meta.url) }))
}
