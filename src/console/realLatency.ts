/**
 * Facts for the "Real Gemini latency" block on the demo Testing page.
 * Numbers come from the committed real-provider run. Do not hard-code a second copy.
 */
import reportJson from '../../evals/reports/latency-gemini-relaxed-budget-2026-12-07.json' with { type: 'json' }
import { formatMeasuredAt, formatMs } from './engineeringFacts'

export interface RealLatencyReport {
  measured_at: string
  mode: string
  calls_provider: boolean
  provider: string
  model: string
  small_model: string
  os: string
  node: string
  pace_ms: number
  provider_stats: { requests: number; errors: number; http429: number }
  ladder_config: { first_audio_budget_ms: number; headroom_ms: number; fallback_timeout_ms: number }
  platform: {
    cases: number
    cases_passed: number
    turns: number
    turns_passed: number
    model_turns: number
    ladder_fallback_turns: number
    model_turn_latency_ms: { p50: number; p95: number; n: number }
    llm_ttft_ms: { p50: number; p95: number; n: number }
  }
}

export const realLatencyReport = reportJson as RealLatencyReport

export interface RealLatencyViewModel {
  valid: boolean
  title: string
  detail: string
  kpis: Array<[string, string, string]>
  lines: string[]
  sourceFile: string
}

export function realLatencyView(r: RealLatencyReport): RealLatencyViewModel {
  const p = r.platform
  const real = r.mode !== 'mock' && r.calls_provider === true
  const m = p.model_turn_latency_ms
  const t = p.llm_ttft_ms
  const note = `${r.provider} ${r.model}, n=${m.n} model turns`
  return {
    valid: real,
    title: 'Real Gemini network latency',
    detail: 'This run called the Gemini API over the internet. It is separate from the mock CPU benchmark above, which never calls a model. Still text only: no speech to text, no text to speech, no phone network.',
    kpis: [
      ['Model turn p50', `${formatMs(m.p50)} ms`, note],
      ['Model turn p95', `${formatMs(m.p95)} ms`, note],
      ['Time to first token p50', `${formatMs(t.p50)} ms`, `n=${t.n}`],
      ['Time to first token p95', `${formatMs(t.p95)} ms`, `n=${t.n}`],
    ],
    lines: [
      `${formatMeasuredAt(r.measured_at)}, run from a cloud Linux box (${r.os}, ${r.node}) to the Gemini API, not from a phone or a browser. One run of ${p.cases} scripted cases, ${p.turns} turns. ${p.model_turns} of those turns called the model.`,
      `Provider requests ${r.provider_stats.requests}, provider errors ${r.provider_stats.errors}, HTTP 429 ${r.provider_stats.http429}. On ${p.ladder_fallback_turns} turns the latency ladder fell back from the primary model after an error or timeout, and those turns are inside the p95. Error types were not logged.`,
      `Scripted checks passed on ${p.cases_passed} of ${p.cases} cases. The misses are replies worded differently from the exact text a case expects. They are not an accuracy score.`,
      `Ladder budgets for this run were relaxed to ${formatMs(r.ladder_config.first_audio_budget_ms)} ms first audio and ${formatMs(r.ladder_config.fallback_timeout_ms)} ms fallback, because the default 800 ms budget is shorter than this model's median reply here. With the default budget most turns would fall back to a human handoff. Pace between model turns was ${formatMs(r.pace_ms)} ms on the free tier. The mock numbers above did not use these settings.`,
    ],
    sourceFile: 'evals/reports/latency-gemini-relaxed-budget-2026-12-07.json',
  }
}
