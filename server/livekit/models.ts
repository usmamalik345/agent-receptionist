/**
 * LiveKit Inference models for STT / TTS (no extra provider keys).
 *
 * Choice (Nov 2026, LiveKit Cloud Build free $2.50/month inference credits):
 *   STT  assemblyai/universal-streaming     $0.0025/min  — cheapest English streaming STT
 *   TTS  inworld/inworld-tts-2-flash        $15 / 1M chars — cheap realtime voice
 *
 * The conversation LLM is NOT LiveKit Inference: llmNode calls this repo's
 * platform orchestrator, which already uses Groq when LLM_PROVIDER=groq.
 * Groq Whisper was considered for STT but would need a separate plugin key
 * path; LiveKit Inference keeps the worker on LIVEKIT_* only.
 *
 * Override with LIVEKIT_STT_MODEL / LIVEKIT_TTS_MODEL if needed.
 *
 * Sources:
 *   https://docs.livekit.io/agents/models/stt/
 *   https://docs.livekit.io/agents/models/inference/
 *   https://livekit.com/blog/get-more-from-the-livekit-cloud-free-plan
 */
export const DEFAULT_STT_MODEL = 'assemblyai/universal-streaming'
export const DEFAULT_TTS_MODEL = 'inworld/inworld-tts-2-flash'

export function livekitModels(env: Record<string, string | undefined> = process.env): { stt: string; tts: string } {
  return {
    stt: env.LIVEKIT_STT_MODEL?.trim() || DEFAULT_STT_MODEL,
    tts: env.LIVEKIT_TTS_MODEL?.trim() || DEFAULT_TTS_MODEL,
  }
}

/**
 * Speaking pace for Inworld TTS (`speaking_rate`, valid range >0.5 to 1.5; 1.0 = provider default).
 * The default voice at 1.0 sounded rushed on live calls, so a receptionist pace of 0.9 is used.
 * Override with LIVEKIT_TTS_SPEAKING_RATE; LIVEKIT_TTS_VOICE picks another Inworld voice.
 */
export const DEFAULT_TTS_SPEAKING_RATE = 0.9

export function ttsSpeakingRate(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.LIVEKIT_TTS_SPEAKING_RATE)
  if (!Number.isFinite(n) || n <= 0.5 || n > 1.5) return DEFAULT_TTS_SPEAKING_RATE
  return n
}

/** Inference TTS constructor options: model, optional voice, and the pace for Inworld models. */
export function ttsOptions(env: Record<string, string | undefined> = process.env): {
  model: string
  voice?: string
  modelOptions: Record<string, unknown>
} {
  const { tts: model } = livekitModels(env)
  const voice = env.LIVEKIT_TTS_VOICE?.trim() || undefined
  const modelOptions: Record<string, unknown> = model.startsWith('inworld/') ? { speaking_rate: ttsSpeakingRate(env) } : {}
  return { model, ...(voice ? { voice } : {}), modelOptions }
}

/**
 * AssemblyAI Universal-Streaming end-of-turn settings (server-side turn detection, so the
 * worker needs no local VAD / turn-detector model). Values follow AssemblyAI's voice-agent
 * guidance: end the turn after ~0.5s of silence when confident, never wait more than ~1.3s.
 */
export function sttModelOptions(model: string): Record<string, unknown> {
  if (!model.startsWith('assemblyai/')) return {}
  return {
    end_of_turn_confidence_threshold: 0.4,
    min_end_of_turn_silence_when_confident: 500,
    max_turn_silence: 1300,
  }
}

/**
 * Worker process settings. The laptop worker used to pre-spawn up to 4 idle job processes
 * (production default) that, with the on-device Silero VAD, starved the CPU: VAD ran 5-15s
 * behind realtime and runner initialisation timed out. One idle process is enough for a
 * single receptionist line; a 60s init timeout covers a cold laptop on battery (the worker is
 * prebuilt to plain JS, so a process normally initialises in about a second).
 */
export const WORKER_PROCESS_OPTIONS = {
  numIdleProcesses: 1,
  initializeProcessTimeout: 60_000,
  loadThreshold: 0.85,
} as const
