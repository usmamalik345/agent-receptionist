/**
 * Per-turn voice timing, measured from end-of-caller-speech.
 * Never stores or logs caller words — only millisecond timings and ids.
 */
import type { Sink, TurnTrace } from '../tracingCore.ts'

export interface VoiceTurnLatency {
  /** end of caller speech -> STT final transcript */
  sttMs: number | null
  /** time spent in the platform orchestrator */
  agentMs: number | null
  /** end of caller speech -> first TTS audio (time-to-first-audio) */
  ttfaMs: number | null
  /** end of caller speech -> turn complete (TTS started or agent returned) */
  totalMs: number
}

export interface VoiceTurnMeter {
  markSpeechEnded(): void
  markSttFinal(): void
  markAgentStart(): void
  markAgentEnd(): void
  markTtsFirstAudio(): void
  snapshot(): VoiceTurnLatency
  /** true once end-of-speech was seen for this turn */
  started(): boolean
  /** first call returns true and records TTFA; later calls are no-ops (per-turn log) */
  takeTtsFirstAudio(): VoiceTurnLatency | null
}

export function createVoiceTurnMeter(clock: () => number = () => performance.now()): VoiceTurnMeter {
  let speechEndedAt: number | null = null
  let sttMs: number | null = null
  let agentStartedAt: number | null = null
  let agentMs: number | null = null
  let ttfaMs: number | null = null
  const sinceSpeech = (at: number) => (speechEndedAt == null ? null : Math.round(at - speechEndedAt))
  return {
    markSpeechEnded() {
      if (speechEndedAt == null) speechEndedAt = clock()
    },
    markSttFinal() {
      const t = clock()
      if (speechEndedAt == null) speechEndedAt = t
      if (sttMs == null) sttMs = sinceSpeech(t)
    },
    markAgentStart() {
      if (agentStartedAt == null) agentStartedAt = clock()
    },
    markAgentEnd() {
      const t = clock()
      if (agentStartedAt != null && agentMs == null) agentMs = Math.round(t - agentStartedAt)
    },
    markTtsFirstAudio() {
      const t = clock()
      if (speechEndedAt == null) speechEndedAt = t
      if (ttfaMs == null) ttfaMs = sinceSpeech(t)
    },
    snapshot(): VoiceTurnLatency {
      const t = clock()
      return {
        sttMs,
        agentMs,
        ttfaMs,
        totalMs: speechEndedAt == null ? 0 : Math.round(t - speechEndedAt),
      }
    },
    started: () => speechEndedAt != null,
    takeTtsFirstAudio() {
      if (ttfaMs != null || speechEndedAt == null) return null
      this.markTtsFirstAudio()
      return this.snapshot()
    },
  }
}

/** Copy STT / TTFA timings onto an existing turn trace (no user text) and re-emit it to the sink. */
export function annotateVoiceLatency(trace: TurnTrace, latency: VoiceTurnLatency, sink?: Sink): TurnTrace {
  const next: TurnTrace = {
    ...trace,
    stt_ms: latency.sttMs,
    tts_ttfb_ms: latency.ttfaMs,
    ttfa_ms: latency.ttfaMs,
    first_audio_ready_ms: latency.agentMs,
  }
  delete next.user_text
  sink?.(next)
  return next
}

export const VOICE_LATENCY_FIELDS = ['stt_ms', 'agent_ms', 'ttfa_ms', 'total_ms'] as const

export function latencyLogFields(latency: VoiceTurnLatency): Record<string, number | null> {
  return { stt_ms: latency.sttMs, agent_ms: latency.agentMs, ttfa_ms: latency.ttfaMs, total_ms: latency.totalMs }
}
