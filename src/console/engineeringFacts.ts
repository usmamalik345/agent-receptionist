/**
 * Facts for the demo "How it's tested" panel.
 * Numbers come from the committed latency harness report. Do not hard-code a second copy.
 */
import reportJson from '../../evals/reports/latency-harness-latest.json' with { type: 'json' }

export interface LatencyReport {
  measured_at: string
  mode: string
  calls_provider: boolean
  provider: string
  node: string
  os: string
  latency_definition: string
  what_a_pass_means: string
  platform: {
    cases: number
    cases_passed: number
    turns: number
    turns_passed: number
    model_turns: number
    turn_latency_ms: { p50: number; p95: number; n: number }
    model_turn_latency_ms: { p50: number; p95: number; n: number }
    llm_ttft_ms: { p50: number; p95: number; n: number }
  }
}

export const latencyReport = reportJson as LatencyReport

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "7 Dec 2026, 09:03 UTC". Falls back to the raw string if it is not a date. */
export function formatMeasuredAt(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const hh = String(d.getUTCHours()).padStart(2, '0')
  const mm = String(d.getUTCMinutes()).padStart(2, '0')
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${hh}:${mm} UTC`
}

export function formatMs(n: number): string {
  if (!Number.isFinite(n)) return String(n)
  return String(Math.round(n * 100) / 100)
}

export interface EngineeringViewModel {
  mockPipeline: boolean
  pageLead: string
  containerTitle: string
  containerBody: string
  latencyTitle: string
  latencyBody: string
  benchmarkTitle: string
  benchmarkDetail: string
  sourceFile: string
  casesLabel: string
  casesValue: string
  turnsLabel: string
  turnsValue: string
  p50Label: string
  p50Value: string
  p50Note: string
  p95Label: string
  p95Value: string
  p95Note: string
  measuredLine: string
  passLine: string
  modelLine: string
}

export function engineeringView(report: LatencyReport): EngineeringViewModel {
  const mockPipeline = report.mode === 'mock' && report.calls_provider === false
  const p = report.platform
  const measured = formatMeasuredAt(report.measured_at)
  const p50 = formatMs(p.turn_latency_ms.p50)
  const p95 = formatMs(p.turn_latency_ms.p95)
  const note = mockPipeline ? `mock pipeline, n=${p.turn_latency_ms.n}` : `${report.provider}, n=${p.turn_latency_ms.n}`
  const modelLine = mockPipeline
    ? `${p.model_turns} of ${p.turns} turns reached the model slot. Time to first token p50 was ${formatMs(p.llm_ttft_ms.p50)} ms and p95 was ${formatMs(p.llm_ttft_ms.p95)} ms (n=${p.llm_ttft_ms.n}). On a mock run that is the mock client returning immediately, not a network measurement. Model slot p50 was ${formatMs(p.model_turn_latency_ms.p50)} ms and p95 was ${formatMs(p.model_turn_latency_ms.p95)} ms (n=${p.model_turn_latency_ms.n}). Real Gemini or Groq latency was not measured in this report.`
    : `${p.model_turns} of ${p.turns} turns reached the model slot on ${report.provider}. Time to first token p50 was ${formatMs(p.llm_ttft_ms.p50)} ms and p95 was ${formatMs(p.llm_ttft_ms.p95)} ms (n=${p.llm_ttft_ms.n}). Model slot p50 was ${formatMs(p.model_turn_latency_ms.p50)} ms and p95 was ${formatMs(p.model_turn_latency_ms.p95)} ms (n=${p.model_turn_latency_ms.n}).`
  return {
    mockPipeline,
    pageLead: 'This browser runs the same agents with a mock responder. The figures below are copied from the latency harness report in the repo. They are not timed from this page.',
    containerTitle: 'Container build in CI',
    containerBody: 'The API ships as a container image built from the Dockerfile. GitHub Actions builds that image on every pull request and on main. The workflow file is .github/workflows/docker.yml. The job starts the container and checks /healthz and /readyz. It does not push the image, does not deploy it, and does not call a language model.',
    latencyTitle: 'Latency regression eval',
    latencyBody: 'npm run latency:eval replays the cases in evals/platform.jsonl through the agent pipeline and records p50 and p95. With no API key the run stays on the mock responder. It also stays on mock when GITHUB_ACTIONS is true. This CI workflow does not run the harness.',
    benchmarkTitle: mockPipeline ? 'Mock LLM pipeline benchmark' : `${report.provider} pipeline benchmark`,
    benchmarkDetail: mockPipeline
      ? 'CPU only, with a mock language model. Not end to end response time.'
      : 'This run called a language model. These times are still only the agent pipeline in one process, not a phone call.',
    sourceFile: 'evals/reports/latency-harness-latest.json',
    casesLabel: 'Cases passed',
    casesValue: `${p.cases_passed}/${p.cases}`,
    turnsLabel: 'Turns passed',
    turnsValue: `${p.turns_passed}/${p.turns}`,
    p50Label: 'Pipeline p50',
    p50Value: `${p50} ms`,
    p50Note: note,
    p95Label: 'Pipeline p95',
    p95Value: `${p95} ms`,
    p95Note: note,
    measuredLine: mockPipeline
      ? `${measured} on ${report.os}, ${report.node}. Wall clock inside Platform.turn in one process: caller text in, reply text out. The mock client adds no delay. No HTTP server, no speech to text, no text to speech, and no phone network.`
      : `${measured} on ${report.os}, ${report.node}. Wall clock inside Platform.turn in one process: caller text in, reply text out. No HTTP server, no speech to text, no text to speech, and no phone network.`,
    passLine: report.what_a_pass_means,
    modelLine,
  }
}

export function engineeringCopyStrings(model: EngineeringViewModel): string[] {
  return [
    model.pageLead,
    model.containerTitle,
    model.containerBody,
    model.latencyTitle,
    model.latencyBody,
    model.benchmarkTitle,
    model.benchmarkDetail,
    model.sourceFile,
    model.casesLabel,
    model.casesValue,
    model.turnsLabel,
    model.turnsValue,
    model.p50Label,
    model.p50Value,
    model.p50Note,
    model.p95Label,
    model.p95Value,
    model.p95Note,
    model.measuredLine,
    model.passLine,
    model.modelLine,
  ]
}
