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
