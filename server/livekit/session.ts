/**
 * Turn adapter: STT text (or a mock) -> platform.start/turn/silence -> TTS chunks.
 * This is the piece unit tests cover with mocked STT/TTS. The LiveKit worker wires
 * real Inference STT/TTS and barge-in around it.
 */
import type { Logger } from '../platform/logger.ts'
import { silentLogger } from '../platform/logger.ts'
import type { Platform, PlatformTurnResult } from '../platform/orchestrator.ts'
import type { SilenceAction } from '../latency.ts'
import { annotateVoiceLatency, createVoiceTurnMeter, latencyLogFields, type VoiceTurnLatency, type VoiceTurnMeter } from './latency.ts'
import { resolveTenantId } from './tenant.ts'


function applyLatency(trace: PlatformTurnResult['trace'], latency: VoiceTurnLatency): void {
  Object.assign(trace, annotateVoiceLatency(trace, latency))
  delete trace.user_text
}

export interface SttAdapter {
  transcribe(audio: { text: string }): Promise<string>
}
export interface TtsAdapter {
  /** Resolves when the first audio byte for `text` is ready. */
  firstByte(text: string): Promise<void>
}

export interface VoiceCall {
  tenantId: string
  callId: string
  greeting: string
  chunks: string[]
}

export class VoiceSession {
  private call: VoiceCall | null = null
  private readonly log: Logger
  private readonly platform: Platform
  private readonly knownTenants: Iterable<string>
  private readonly fallbackTenant: string | null
  constructor(
    platform: Platform,
    knownTenants: Iterable<string>,
    opts: { logger?: Logger; fallbackTenant?: string | null } = {},
  ) {
    this.platform = platform
    this.knownTenants = knownTenants
    this.log = opts.logger ?? silentLogger
    this.fallbackTenant = opts.fallbackTenant ?? null
  }

  get current(): VoiceCall | null {
    return this.call
  }

  /** Pick the tenant for a LiveKit room (name or metadata). */
  tenantFor(roomName: string, metadata?: string | null): string | null {
    return resolveTenantId({ roomName, metadata, known: this.knownTenants, fallback: this.fallbackTenant })
  }

  begin(tenantId: string, input: { callId?: string; roomName?: string } = {}): VoiceCall {
    if (this.call) this.end()
    const started = this.platform.start(tenantId, { callId: input.callId })
    this.call = { tenantId, callId: started.callId, greeting: started.greeting, chunks: started.chunks }
    this.log.info('livekit_call_start', { tenant: tenantId, call_id: started.callId, room: input.roomName, chars_out: started.greeting.length })
    return this.call
  }

  async turn(text: string, meter: VoiceTurnMeter = createVoiceTurnMeter()): Promise<{ result: PlatformTurnResult; latency: VoiceTurnLatency }> {
    if (!this.call) throw new Error('no active call')
    const { tenantId, callId } = this.call
    meter.markSpeechEnded()
    meter.markSttFinal()
    meter.markAgentStart()
    const result = await this.platform.turn(tenantId, callId, text)
    meter.markAgentEnd()
    const latency = meter.snapshot()
    applyLatency(result.trace, latency)
    this.log.info('livekit_turn', { tenant: tenantId, call_id: callId, intent: result.intent, agent: result.agent, chars_in: text.length, chars_out: result.text.length, ...latencyLogFields(latency) })
    return { result, latency }
  }

  silence(silentMs: number): SilenceAction {
    if (!this.call) return { action: 'wait' }
    return this.platform.silence(this.call.tenantId, this.call.callId, silentMs)
  }

  end(): void {
    if (!this.call) return
    const { tenantId, callId } = this.call
    this.call = null
    try {
      this.platform.end(tenantId, callId)
    } catch {
      /* already ended */
    }
  }
}

/**
 * One adapted turn with injected STT/TTS (used by tests; the LiveKit worker uses the same
 * VoiceSession.turn path after the SDK has produced a final transcript).
 */
export async function runAdaptedTurn(
  session: VoiceSession,
  audio: { text: string },
  deps: { stt: SttAdapter; tts: TtsAdapter; meter?: VoiceTurnMeter },
): Promise<{ text: string; chunks: string[]; latency: VoiceTurnLatency; firstAudioSource: 'tts' }> {
  const meter = deps.meter ?? createVoiceTurnMeter()
  meter.markSpeechEnded()
  const transcript = await deps.stt.transcribe(audio)
  meter.markSttFinal()
  const { result, latency: mid } = await session.turn(transcript, meter)
  const first = result.chunks[0] ?? result.text
  if (first) await deps.tts.firstByte(first)
  meter.markTtsFirstAudio()
  const latency = meter.snapshot()
  // mid is pre-TTS; prefer the completed snapshot
  void mid
  applyLatency(result.trace, latency)
  return { text: result.text, chunks: result.chunks, latency, firstAudioSource: 'tts' }
}
