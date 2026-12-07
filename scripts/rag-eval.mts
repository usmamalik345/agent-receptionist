/**
 * Retrieval eval for the knowledge desk.
 *
 * Scores evals/rag/questions.jsonl: hit@k, MRR, citation correctness, refusal
 * accuracy. Writes evals/reports/rag-latest.json and .md.
 *
 * This file does not read a .env file and does not print secrets.
 *   - No key: offline extractive answers. No model is called.
 *   - GITHUB_ACTIONS=true: offline, even if a key is present.
 *   - GEMINI_API_KEY or GOOGLE_API_KEY, or LLM_PROVIDER=gemini with a key: Gemini free tier, generation only.
 *   - GROQ_API_KEY, or LLM_PROVIDER=groq with a key: Groq free tier, generation only.
 *   - LLM_PROVIDER=mock: the deterministic mock client phrases grounded answers. No network.
 * Retrieval always runs locally (BM25 + feature hashing). Embeddings are never a paid API.
 *
 *   npm run eval:rag
 *   npm run eval:rag -- --pace-ms=4000
 *
 * Output: a run with no provider writes evals/reports/rag-latest.json (the offline baseline).
 * A Gemini or Groq run writes evals/reports/rag-<mode>-latest.json and does not replace the baseline.
 * If every provider call fails, the report mode is offline, the note says offline/fallback, and the process exits 1.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { arch, platform as osPlatform, release } from 'node:os'
import path from 'node:path'
import { createMockClient, loadLlmClient, type LlmClient } from '../server/llm.ts'
import { loadTenants } from '../server/platform/registry.ts'
import type { RagGenerator, RagMode } from '../src/lib/rag/answer.ts'
import { RAG } from '../src/lib/rag/params.ts'
import { parseQuestions, RAG_DEFINITIONS, retrievalDescription, scoreQuestions, type RagScore, type ScoredCase } from '../src/lib/rag/score.ts'

const ROOT = path.resolve(import.meta.dirname, '..')
const QUESTIONS = path.join(ROOT, 'evals', 'rag', 'questions.jsonl')
const REPORTS = path.join(ROOT, 'evals', 'reports')

const WHAT_THIS_MEASURES = 'Questions were written for the tenant files in this repo, including questions with no supporting note. Hit@k and MRR check whether the labelled document was ranked. Citation correctness and refusal check the answer that was shown. This is not an accuracy score on real callers.'

function firstSet(...vals: Array<string | undefined>): string | undefined {
  for (const v of vals) {
    const t = v?.trim()
    if (t) return t
  }
  return undefined
}

function argValue(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : undefined
}

export function selectRagMode(env: Record<string, string | undefined>): { mode: RagMode; callsProvider: boolean; note: string; providerEnv: Record<string, string | undefined> | null } {
  if (env.GITHUB_ACTIONS === 'true') {
    return { mode: 'offline', callsProvider: false, note: 'offline (GitHub Actions: this eval does not call a language model)', providerEnv: null }
  }
  const explicit = (env.LLM_PROVIDER || '').trim().toLowerCase()
  if (explicit === 'mock') return { mode: 'mock', callsProvider: false, note: 'mock client phrases grounded answers; no network', providerEnv: { LLM_PROVIDER: 'mock' } }
  if (explicit === 'offline' || explicit === '') {
    const gemini = firstSet(env.GEMINI_API_KEY, env.GOOGLE_API_KEY)
    if (!explicit && gemini) {
      return { mode: 'gemini', callsProvider: true, note: 'GEMINI_API_KEY or GOOGLE_API_KEY is set, so generation uses the Gemini free tier', providerEnv: forwarded(env, 'gemini', gemini) }
    }
    if (!explicit && firstSet(env.GROQ_API_KEY)) {
      return { mode: 'groq', callsProvider: true, note: 'GROQ_API_KEY is set, so generation uses the Groq free tier', providerEnv: forwarded(env, 'groq', firstSet(env.GROQ_API_KEY)!) }
    }
    if (!explicit && firstSet(env.LLM_API_KEY)) {
      return { mode: 'offline', callsProvider: false, note: 'offline (LLM_API_KEY is set but LLM_PROVIDER is not gemini or groq; refusing to guess an endpoint)', providerEnv: null }
    }
    return { mode: 'offline', callsProvider: false, note: 'offline extractive answers (no API key in the environment)', providerEnv: null }
  }
  if (explicit === 'gemini') {
    const key = firstSet(env.LLM_API_KEY, env.GEMINI_API_KEY, env.GOOGLE_API_KEY)
    if (!key) return { mode: 'offline', callsProvider: false, note: 'offline (LLM_PROVIDER=gemini but no API key)', providerEnv: null }
    return { mode: 'gemini', callsProvider: true, note: 'LLM_PROVIDER=gemini', providerEnv: forwarded(env, 'gemini', key) }
  }
  if (explicit === 'groq') {
    const key = firstSet(env.LLM_API_KEY, env.GROQ_API_KEY)
    if (!key) return { mode: 'offline', callsProvider: false, note: 'offline (LLM_PROVIDER=groq but no API key)', providerEnv: null }
    return { mode: 'groq', callsProvider: true, note: 'LLM_PROVIDER=groq', providerEnv: forwarded(env, 'groq', key) }
  }
  return { mode: 'offline', callsProvider: false, note: `offline (unknown LLM_PROVIDER=${explicit}; not calling it)`, providerEnv: null }
}

function forwarded(env: Record<string, string | undefined>, provider: 'gemini' | 'groq', key: string): Record<string, string | undefined> {
  return {
    LLM_PROVIDER: provider,
    LLM_API_KEY: key,
    LLM_BASE_URL: env.LLM_BASE_URL,
    LLM_MODEL: env.LLM_MODEL,
    LLM_SMALL_MODEL: env.LLM_SMALL_MODEL,
    LLM_TIMEOUT_MS: env.LLM_TIMEOUT_MS,
    LLM_STREAM: env.LLM_STREAM,
    LLM_REASONING_EFFORT: env.LLM_REASONING_EFFORT,
    LLM_MIN_COMPLETION_TOKENS: env.LLM_MIN_COMPLETION_TOKENS,
    LLM_MAX_REQUESTS: firstSet(env.LLM_MAX_REQUESTS) ?? '80',
  }
}

function makeGenerator(choice: ReturnType<typeof selectRagMode>, paceMs: number): RagGenerator | null {
  if (choice.mode === 'offline' || !choice.providerEnv) return null
  const llm: LlmClient = choice.mode === 'mock' ? createMockClient({ note: choice.note }) : loadLlmClient(choice.providerEnv)
  if (llm.provider === 'mock' && choice.mode !== 'mock') return null
  let nextAt = 0
  return {
    provider: choice.mode === 'mock' ? 'mock' : llm.provider === 'groq' ? 'groq' : 'gemini',
    model: llm.primaryModel,
    async complete(input) {
      const wait = nextAt - Date.now()
      if (paceMs > 0 && wait > 0) await new Promise((r) => setTimeout(r, wait))
      nextAt = Date.now() + paceMs
      const res = await llm.complete({
        messages: [
          { role: 'system', content: input.system },
          { role: 'user', content: input.user },
        ],
        temperature: 0,
        maxTokens: 160,
      })
      return { text: res.text, model: res.model }
    },
  }
}

export interface ProviderRunLabel {
  mode: RagMode
  calls_provider: boolean
  provider: string | null
  model: string | null
  note: string
  generated_count: number
  provider_errors: number
  provider_error_samples: string[]
  /** 1 when every attempted provider call failed. 0 otherwise. */
  exitCode: number
}

/** Decide how a finished run is labelled. All-failed provider runs are not called gemini or groq. */
export function labelProviderRun(input: {
  intendedMode: RagMode
  callsProvider: boolean
  model: string | null
  note: string
  generatedCount: number
  providerErrors: number
  samples: string[]
}): ProviderRunLabel {
  const allFailed = input.callsProvider && input.providerErrors > 0 && input.generatedCount === 0
  if (allFailed) {
    const sample = input.samples[0] ? ` First error: ${input.samples[0]}` : ''
    return {
      mode: 'offline',
      calls_provider: false,
      provider: null,
      model: null,
      note: `offline/fallback (all ${input.providerErrors} ${input.intendedMode} calls failed; answers are extractive).${sample}`,
      generated_count: 0,
      provider_errors: input.providerErrors,
      provider_error_samples: input.samples,
      exitCode: 1,
    }
  }
  const note = input.providerErrors > 0 ? `${input.note} ${input.providerErrors} provider calls failed and those answers stayed extractive.` : input.note
  return {
    mode: input.intendedMode,
    calls_provider: input.callsProvider,
    provider: input.callsProvider ? input.intendedMode : null,
    model: input.model,
    note,
    generated_count: input.generatedCount,
    provider_errors: input.providerErrors,
    provider_error_samples: input.samples,
    exitCode: 0,
  }
}

function providerStats(cases: ScoredCase[]): { generatedCount: number; providerErrors: number; samples: string[] } {
  const samples: string[] = []
  let providerErrors = 0
  let generatedCount = 0
  for (const c of cases) {
    if (c.generation === 'model') generatedCount++
    if (!c.providerError) continue
    providerErrors++
    if (!samples.includes(c.providerError) && samples.length < 3) samples.push(c.providerError)
  }
  return { generatedCount, providerErrors, samples }
}

function misses(cases: ScoredCase[]): ScoredCase[] {
  return cases.filter((c) => (c.unanswerable ? c.refusalCorrect === false : c.hitAtK === false || c.citationCorrect === false))
}

function renderMd(report: Report): string {
  const h = report.hit_at_k
  const lines = [
    `# RAG eval (${report.mode})`,
    '',
    report.note,
    '',
    report.what_this_measures,
    '',
    `Measured ${report.measured_at} on ${report.os}, ${report.node}.`,
    '',
    '| Metric | Result |',
    '|---|---|',
    `| Mode | ${report.mode} |`,
    `| Model | ${report.model ?? 'none'} |`,
    `| Generation | ${report.generation} |`,
    `| Model-generated answers | ${report.generated_count} |`,
    `| Provider errors | ${report.provider_errors} |`,
    `| Questions | ${report.questions} (${report.answerable} answerable, ${report.unanswerable} unanswerable) |`,
    `| Hit@${h.k} | ${h.hits}/${h.n} |`,
    `| MRR | ${report.mrr.value} (n=${report.mrr.n}) |`,
    `| Citation correctness | ${report.citation_correct.correct}/${report.citation_correct.n} |`,
    `| Refusal accuracy | ${report.refusal_accuracy.correct}/${report.refusal_accuracy.n} |`,
    '',
    'Hit@k and MRR are computed on the ranked chunks before the relevance gate. Citation correctness and refusal use the answer that was shown.',
    '',
    '## Per business',
    '',
    '| Business | Notes | Chunks | Hit@k | MRR | Citations | Refusals |',
    '|---|---|---|---|---|---|---|',
  ]
  for (const b of report.per_business) {
    lines.push(`| ${b.business} | ${b.documents} | ${b.chunks} | ${b.hit_at_k.hits}/${b.hit_at_k.n} | ${b.mrr} | ${b.citation_correct.correct}/${b.citation_correct.n} | ${b.refusal_accuracy.correct}/${b.refusal_accuracy.n} |`)
  }
  const bad = misses(report.cases)
  lines.push('', '## Misses', '')
  if (!bad.length) lines.push('None.')
  for (const c of bad) {
    const why = c.unanswerable ? `refused=${c.refused} decision=${c.decision}` : `rank=${c.rank ?? 'none'} hit=${c.hitAtK} cited=${c.citedDocIds.join(', ') || 'none'}`
    lines.push(`- **${c.id}** (${c.business}): ${why}`)
    lines.push(`  - ${c.question}`)
  }
  if (report.provider_error_samples.length) {
    lines.push('', '## Provider errors', '')
    for (const sample of report.provider_error_samples) lines.push(`- ${sample}`)
  }
  lines.push('')
  return lines.join('\n')
}

interface Report extends RagScore {
  measured_at: string
  mode: RagMode
  generation: 'extractive' | 'model' | 'mixed'
  calls_provider: boolean
  provider: string | null
  model: string | null
  note: string
  generated_count: number
  provider_errors: number
  provider_error_samples: string[]
  node: string
  os: string
  questions_file: string
  what_this_measures: string
  run_elapsed_ms: number
  definitions: typeof RAG_DEFINITIONS
  retrieval: Record<string, unknown>
}

function generationOf(cases: ScoredCase[]): Report['generation'] {
  const kinds = new Set(cases.map((c) => c.generation))
  if (kinds.size === 1) return kinds.has('model') ? 'model' : 'extractive'
  return 'mixed'
}

function invokedDirectly(): boolean {
  const entry = process.argv[1] ?? ''
  return entry.endsWith('rag-eval.mts') || entry.endsWith('rag-eval.js')
}

async function main(): Promise<void> {
  const paceRaw = argValue('pace-ms')
  const choice = selectRagMode(process.env)
  const paceMs = paceRaw === undefined ? (choice.callsProvider ? 4000 : 0) : Number(paceRaw)
  if (!Number.isFinite(paceMs) || paceMs < 0) throw new Error('--pace-ms must be a non-negative number')
  const generator = makeGenerator(choice, paceMs)
  const mode: RagMode = generator ? generator.provider : 'offline'
  const callsProvider = Boolean(generator && generator.provider !== 'mock')
  const { tenants, errors } = loadTenants()
  if (errors.length) throw new Error(`tenant files failed validation: ${errors.map((e) => e.file).join(', ')}`)
  const questions = parseQuestions(readFileSync(QUESTIONS, 'utf8'), new Set(tenants.keys()))
  const t0 = Date.now()
  const score = await scoreQuestions(tenants, questions, generator, RAG.k)
  const stats = providerStats(score.cases)
  const labelled = labelProviderRun({
    intendedMode: mode,
    callsProvider,
    model: generator?.model ?? null,
    note: choice.note,
    generatedCount: stats.generatedCount,
    providerErrors: stats.providerErrors,
    samples: stats.samples,
  })
  const report: Report = {
    measured_at: new Date().toISOString(),
    mode: labelled.mode,
    generation: generationOf(score.cases),
    calls_provider: labelled.calls_provider,
    provider: labelled.provider,
    model: labelled.model,
    note: labelled.note,
    generated_count: labelled.generated_count,
    provider_errors: labelled.provider_errors,
    provider_error_samples: labelled.provider_error_samples,
    what_this_measures: WHAT_THIS_MEASURES,
    node: process.version,
    os: `${osPlatform()} ${release()} ${arch()}`,
    questions_file: 'evals/rag/questions.jsonl',
    run_elapsed_ms: Date.now() - t0,
    definitions: RAG_DEFINITIONS,
    retrieval: retrievalDescription(),
    ...score,
  }
  // A provider run must not replace the committed offline baseline.
  const stem = choice.callsProvider ? `rag-${choice.mode}-latest` : 'rag-latest'
  const outJson = path.join(REPORTS, `${stem}.json`)
  const outMd = path.join(REPORTS, `${stem}.md`)
  mkdirSync(REPORTS, { recursive: true })
  writeFileSync(outJson, `${JSON.stringify(report, null, 2)}\n`)
  writeFileSync(outMd, renderMd(report))
  const h = report.hit_at_k
  console.log(`RAG ${report.mode}: hit@${h.k} ${h.hits}/${h.n}  MRR ${report.mrr.value}  citation ${report.citation_correct.correct}/${report.citation_correct.n}  refusal ${report.refusal_accuracy.correct}/${report.refusal_accuracy.n}  generated ${report.generated_count}  provider_errors ${report.provider_errors}`)
  console.log(`wrote ${path.relative(ROOT, outJson)}`)
  if (labelled.exitCode !== 0) {
    console.error(labelled.note)
    process.exit(labelled.exitCode)
  }
  for (const c of misses(score.cases)) {
    const detail = c.unanswerable ? `decision=${c.decision} cited=${c.citedDocIds.join(',')}` : `rank=${c.rank ?? 'none'} cited=${c.citedDocIds.join(',') || 'none'} expected=${c.expectedDocIds.join(',')}`
    console.log(`MISS ${c.id}: ${detail}`)
    const top = c.top.slice(0, 3).map((t) => `${t.docId} fused=${t.fused} bm25=${t.bm25} cov=${t.coverage} pass=${t.passes}`).join(' | ')
    if (top) console.log(`     ${top}`)
  }
}

if (invokedDirectly()) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  })
}
