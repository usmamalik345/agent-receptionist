/**
 * End-to-end latency + eval harness for the platform cases.
 *
 * Measures wall-clock time of each orchestrator turn (caller text in, reply text out)
 * and reports p50 and p95. Scores the same expectations as scripts/platform-eval.mts.
 *
 * Provider (this file does not read .env and does not print secrets):
 *   - GITHUB_ACTIONS=true: always the mock responder. Real keys in the CI environment are ignored.
 *   - LLM_PROVIDER=gemini plus LLM_API_KEY, or GEMINI_API_KEY / GOOGLE_API_KEY: Gemini free tier.
 *   - LLM_PROVIDER=groq plus LLM_API_KEY, or GROQ_API_KEY: Groq free tier.
 *   - LLM_PROVIDER=openai-compatible: local/self-hosted OpenAI-style endpoint (no paid API assumed).
 *   - LLM_API_KEY with no provider: mock. The endpoint is not guessed.
 *   - Otherwise: mock, and the report says mock.
 *
 * Cases: evals/platform.jsonl, plus evals/contrib/*.jsonl (see evals/contrib/README.md).
 * Writes evals/reports/latency-harness-latest.json and .md.
 *
 *   npm run latency:eval
 *   npm run latency:eval -- --limit=20 --pace-ms=4000
 */
import { mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { arch, platform as osPlatform, release } from 'node:os'
import path from 'node:path'
import { LruCache } from '../server/cache.ts'
import { loadLatencyConfig } from '../server/latency.ts'
import { createMockClient, loadLlmClient, type LlmClient, type RemoteLlmClient } from '../server/llm.ts'
import { Platform, type PlatformTurnResult } from '../server/platform/orchestrator.ts'
import { loadTenants } from '../server/platform/registry.ts'
import type { Tenant } from '../server/platform/tenant.ts'

const ROOT = path.resolve(import.meta.dirname, '..')
/** Same frozen clock as scripts/platform-eval.mts so booking dates stay stable. */
const FROZEN_NOW = () => new Date('2026-11-25T09:00:00Z')
/** Default report names. `--out=NAME` writes evals/reports/NAME.json and .md instead, so a real-provider run never overwrites the committed mock report. */
const DEFAULT_OUT = 'latency-harness-latest'
const LATENCY_DEFINITION = 'Wall clock of Platform.turn: caller text in, reply text out, in this process. No HTTP server, speech-to-text, text-to-speech, or phone network. When mode is mock, no model API is called and the mock client adds no artificial delay.'

export type HarnessMode = 'mock' | 'groq' | 'gemini' | 'openai-compatible'

export interface HarnessProviderChoice {
  mode: HarnessMode
  /** True only when this process will call a provider. False for every mock fallback, including CI. */
  callsProvider: boolean
  /** Safe to print. Never contains a key. */
  note: string
  /** Passed to loadLlmClient. Do not log this object: it may contain LLM_API_KEY. */
  clientEnv: Record<string, string | undefined>
}

type Expect = { agent?: string; intent?: string; tools?: string[]; must?: string[]; must_not?: string[]; booking?: boolean; pending?: boolean; escalated?: boolean }
type Case = { id: string; tenant: string; vertical: string; category: string; fail_tool?: string; turns: Array<{ say: string; expect: Expect }> }

const EXPECT_KEYS = new Set(['agent', 'intent', 'tools', 'must', 'must_not', 'booking', 'pending', 'escalated'])
const CASE_KEYS = new Set(['id', 'tenant', 'vertical', 'category', 'turns', 'fail_tool'])

function firstSet(...vals: Array<string | undefined>): string | undefined {
  for (const v of vals) {
    const t = v?.trim()
    if (t) return t
  }
  return undefined
}

function forwarded(env: Record<string, string | undefined>, provider: Exclude<HarnessMode, 'mock'>, key: string | undefined): Record<string, string | undefined> {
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
    // Cap so a bug cannot hammer a free tier. 200 covers the platform file (about 60 model turns) plus contrib cases.
    LLM_MAX_REQUESTS: firstSet(env.LLM_MAX_REQUESTS) ?? '200',
  }
}

function mockChoice(note: string): HarnessProviderChoice {
  return { mode: 'mock', callsProvider: false, note, clientEnv: { LLM_PROVIDER: 'mock' } }
}

function withKey(provider: 'groq' | 'gemini', key: string | undefined, env: Record<string, string | undefined>, why: string): HarnessProviderChoice {
  if (!key) return mockChoice(`mock (${why}, but no API key)`)
  return { mode: provider, callsProvider: true, note: why, clientEnv: forwarded(env, provider, key) }
}

/**
 * Pick the provider for one harness run.
 * GitHub Actions always gets the mock responder, even when a key is present.
 * A groq/gemini choice with no key is mock, and the note says so.
 */
export function selectHarnessProvider(env: Record<string, string | undefined>): HarnessProviderChoice {
  if (env.GITHUB_ACTIONS === 'true') {
    return mockChoice('mock (GitHub Actions: this harness does not call a real LLM)')
  }
  const explicit = (env.LLM_PROVIDER || '').trim().toLowerCase()
  if (explicit === 'mock') return mockChoice('mock (LLM_PROVIDER=mock)')
  if (explicit === 'gemini') {
    return withKey('gemini', firstSet(env.LLM_API_KEY, env.GEMINI_API_KEY, env.GOOGLE_API_KEY), env, 'LLM_PROVIDER=gemini')
  }
  if (explicit === 'groq') {
    return withKey('groq', firstSet(env.LLM_API_KEY, env.GROQ_API_KEY), env, 'LLM_PROVIDER=groq')
  }
  if (explicit === 'openai-compatible') {
    return {
      mode: 'openai-compatible',
      callsProvider: true,
      note: 'LLM_PROVIDER=openai-compatible (local or self-hosted; this harness does not call a paid API on its own)',
      clientEnv: forwarded(env, 'openai-compatible', firstSet(env.LLM_API_KEY)),
    }
  }
  if (explicit) return mockChoice(`mock (unknown LLM_PROVIDER=${explicit}; not calling it)`)
  const gemini = firstSet(env.GEMINI_API_KEY, env.GOOGLE_API_KEY)
  if (gemini) return withKey('gemini', gemini, env, 'GEMINI_API_KEY or GOOGLE_API_KEY is set and LLM_PROVIDER is unset, so the harness uses the Gemini free tier')
  if (firstSet(env.GROQ_API_KEY)) return withKey('groq', firstSet(env.GROQ_API_KEY), env, 'GROQ_API_KEY is set and LLM_PROVIDER is unset, so the harness uses the Groq free tier')
  if (firstSet(env.LLM_API_KEY)) {
    return mockChoice('mock (LLM_API_KEY is set but LLM_PROVIDER is not gemini, groq, or openai-compatible; refusing to guess an endpoint)')
  }
  return mockChoice('mock (no API key in the environment)')
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function needString(v: unknown, where: string): string {
  if (typeof v !== 'string' || !v.trim()) throw new Error(`${where} must be a non-empty string`)
  return v
}

function needRegexList(v: unknown, where: string): string[] {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new Error(`${where} must be an array of strings (each string is a JavaScript regular expression)`)
  for (const s of v) {
    try {
      new RegExp(s, 'i')
    } catch {
      throw new Error(`${where} has an invalid regular expression: ${s}`)
    }
  }
  return v as string[]
}

/** One JSON object per line. Blank lines and lines whose first non-space character is # are ignored. */
export function parseCaseLine(raw: unknown, where: string): Case {
  if (!isObj(raw)) throw new Error(`${where}: case must be a JSON object`)
  for (const k of Object.keys(raw)) {
    if (!CASE_KEYS.has(k)) throw new Error(`${where}: unknown field "${k}". Allowed: ${[...CASE_KEYS].join(', ')}`)
  }
  const id = needString(raw.id, `${where}: id`)
  const tenant = needString(raw.tenant, `${where}: tenant`)
  const vertical = needString(raw.vertical, `${where}: vertical`)
  if (vertical !== 'hotel' && vertical !== 'dental') throw new Error(`${where}: vertical must be "hotel" or "dental"`)
  const category = needString(raw.category, `${where}: category`)
  if (!Array.isArray(raw.turns) || raw.turns.length === 0) throw new Error(`${where}: turns must be a non-empty array`)
  const turns = raw.turns.map((turn, i) => {
    const at = `${where} turn ${i + 1}`
    if (!isObj(turn)) throw new Error(`${at} must be an object`)
    for (const k of Object.keys(turn)) {
      if (k !== 'say' && k !== 'expect') throw new Error(`${at}: unknown field "${k}". Allowed: say, expect`)
    }
    const say = needString(turn.say, `${at}: say`)
    if (!isObj(turn.expect)) throw new Error(`${at}: expect must be an object`)
    for (const k of Object.keys(turn.expect)) {
      if (!EXPECT_KEYS.has(k)) throw new Error(`${at}: unknown expect.${k}. Allowed: ${[...EXPECT_KEYS].join(', ')}`)
    }
    const e = turn.expect
    const expect: Expect = {}
    if (e.agent !== undefined) expect.agent = needString(e.agent, `${at}: expect.agent`)
    if (e.intent !== undefined) expect.intent = needString(e.intent, `${at}: expect.intent`)
    if (e.tools !== undefined) {
      if (!Array.isArray(e.tools) || e.tools.some((t) => typeof t !== 'string')) throw new Error(`${at}: expect.tools must be an array of tool-name strings (empty means no tools)`)
      expect.tools = e.tools as string[]
    }
    if (e.must !== undefined) expect.must = needRegexList(e.must, `${at}: expect.must`)
    if (e.must_not !== undefined) expect.must_not = needRegexList(e.must_not, `${at}: expect.must_not`)
    for (const k of ['booking', 'pending', 'escalated'] as const) {
      if (e[k] !== undefined) {
        if (typeof e[k] !== 'boolean') throw new Error(`${at}: expect.${k} must be true or false`)
        expect[k] = e[k]
      }
    }
    return { say, expect }
  })
  const out: Case = { id, tenant, vertical, category, turns }
  if (raw.fail_tool !== undefined) out.fail_tool = needString(raw.fail_tool, `${where}: fail_tool`)
  return out
}

export function loadCases(file: string): Case[] {
  const text = readFileSync(file, 'utf8')
  const cases: Case[] = []
  for (const [i, line] of text.split('\n').entries()) {
    const t = line.trim()
    if (!t || t.startsWith('#')) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(t)
    } catch (e) {
      throw new Error(`${file}:${i + 1}: invalid JSON (${e instanceof Error ? e.message : String(e)})`)
    }
    cases.push(parseCaseLine(parsed, `${file}:${i + 1}`))
  }
  if (!cases.length) throw new Error(`${file}: no cases`)
  return cases
}

function contribFiles(dir: string): string[] {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  return names.filter((n) => n.endsWith('.jsonl')).sort().map((n) => path.join(dir, n))
}

/** Same checks as scripts/platform-eval.mts. A pass means the scripted expectation matched, not that the reply is accurate. */
function check(r: PlatformTurnResult, e: Expect): string[] {
  const f: string[] = []
  if (e.agent && r.agent !== e.agent) f.push(`agent ${r.agent} != ${e.agent}`)
  if (e.intent && r.intent !== e.intent) f.push(`intent ${r.intent} != ${e.intent}`)
  if (e.tools) {
    const called = r.tools.map((t) => t.tool)
    if (e.tools.length === 0 && called.length) f.push(`expected no tools, got ${called}`)
    for (const t of e.tools) if (!called.includes(t)) f.push(`tool ${t} not called (${called})`)
  }
  for (const m of e.must ?? []) if (!new RegExp(m, 'i').test(r.text)) f.push(`missing /${m}/`)
  for (const m of e.must_not ?? []) if (new RegExp(m, 'i').test(r.text)) f.push(`contains /${m}/`)
  if (e.booking !== undefined && Boolean(r.booking) !== e.booking) f.push(`booking ${Boolean(r.booking)} != ${e.booking}`)
  if (e.pending !== undefined && r.pendingConfirmation !== e.pending) f.push(`pending ${r.pendingConfirmation} != ${e.pending}`)
  if (e.escalated !== undefined && r.escalated !== e.escalated) f.push(`escalated ${r.escalated} != ${e.escalated}`)
  return f
}

/** Nearest rank, same index as scripts/platform-eval.mts. Null when there are no samples. */
export function percentile(xs: number[], p: number): number | null {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))
  return Math.round(s[idx] * 100) / 100
}

interface CaseResult {
  id: string
  category: string
  vertical: string
  ok: boolean
  failures: string[]
}

interface RunStats {
  file: string
  cases: number
  cases_passed: number
  turns: number
  turns_passed: number
  model_turns: number
  /** Turns where the latency ladder did not use the primary model (filler + smaller model, cache, or handoff). */
  ladder_fallback_turns: number
  turn_latency_ms: { p50: number | null; p95: number | null; n: number }
  model_turn_latency_ms: { p50: number | null; p95: number | null; n: number }
  llm_ttft_ms: { p50: number | null; p95: number | null; n: number }
  failures: Array<{ id: string; failures: string[] }>
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function runCases(cases: Case[], tenants: Map<string, Tenant>, llm: LlmClient, paceMs: number, callsProvider: boolean): Promise<{ results: CaseResult[]; stats: Omit<RunStats, 'file'> }> {
  const results: CaseResult[] = []
  const turnMs: number[] = []
  const modelMs: number[] = []
  const ttft: number[] = []
  let turns = 0
  let turnsPassed = 0
  let modelTurns = 0
  let fallbackTurns = 0
  for (const c of cases) {
    if (!tenants.has(c.tenant)) {
      results.push({ id: c.id, category: c.category, vertical: c.vertical, ok: false, failures: [`unknown tenant "${c.tenant}"`] })
      continue
    }
    const p = new Platform({
      tenants,
      llm,
      cache: new LruCache(60_000),
      traceSink: () => {},
      now: FROZEN_NOW,
      failTool: c.fail_tool ?? null,
      defaultRateLimitPerMinute: 10_000,
    })
    let callId: string
    try {
      callId = p.start(c.tenant).callId
    } catch (e) {
      results.push({ id: c.id, category: c.category, vertical: c.vertical, ok: false, failures: [e instanceof Error ? e.message : String(e)] })
      continue
    }
    const failures: string[] = []
    for (const [i, turn] of c.turns.entries()) {
      const t0 = performance.now()
      const r = await p.turn(c.tenant, callId, turn.say)
      const ms = performance.now() - t0
      turnMs.push(ms)
      turns++
      const f = check(r, turn.expect)
      if (!f.length) turnsPassed++
      else failures.push(`t${i + 1} "${turn.say}": ${f.join('; ')} -> "${r.text.slice(0, 120)}"`)
      if (r.trace.fallback) fallbackTurns++
      if (r.tokens) {
        modelTurns++
        modelMs.push(ms)
        if (typeof r.trace.llm_ttft_ms === 'number') ttft.push(r.trace.llm_ttft_ms)
        if (callsProvider && paceMs > 0) await sleep(paceMs)
      }
    }
    results.push({ id: c.id, category: c.category, vertical: c.vertical, ok: failures.length === 0, failures })
  }
  const passed = results.filter((r) => r.ok).length
  return {
    results,
    stats: {
      cases: results.length,
      cases_passed: passed,
      turns,
      turns_passed: turnsPassed,
      model_turns: modelTurns,
      ladder_fallback_turns: fallbackTurns,
      turn_latency_ms: { p50: percentile(turnMs, 50), p95: percentile(turnMs, 95), n: turnMs.length },
      model_turn_latency_ms: { p50: percentile(modelMs, 50), p95: percentile(modelMs, 95), n: modelMs.length },
      llm_ttft_ms: { p50: percentile(ttft, 50), p95: percentile(ttft, 95), n: ttft.length },
      failures: results.filter((r) => !r.ok).map((r) => ({ id: r.id, failures: r.failures })),
    },
  }
}

function argValue(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit?.slice(name.length + 3)
}

function fmt(n: number | null): string {
  return n === null ? 'n/a' : `${n} ms`
}

function section(title: string, file: string, stats: Omit<RunStats, 'file'>): string[] {
  const lines = [
    `## ${title}`,
    '',
    `File: \`${path.relative(ROOT, file)}\`. A case passes when every scripted expectation matches. That is not an accuracy score.`,
    '',
    `| | |`,
    `|---|---|`,
    `| Cases passed | ${stats.cases_passed}/${stats.cases} |`,
    `| Turns passed | ${stats.turns_passed}/${stats.turns} |`,
    `| End-to-end turn latency p50 | ${fmt(stats.turn_latency_ms.p50)} (n=${stats.turn_latency_ms.n}) |`,
    `| End-to-end turn latency p95 | ${fmt(stats.turn_latency_ms.p95)} (n=${stats.turn_latency_ms.n}) |`,
    `| Model-turn latency p50 | ${fmt(stats.model_turn_latency_ms.p50)} (n=${stats.model_turn_latency_ms.n}) |`,
    `| Model-turn latency p95 | ${fmt(stats.model_turn_latency_ms.p95)} (n=${stats.model_turn_latency_ms.n}) |`,
    `| Model turns | ${stats.model_turns} |`,
    `| Turns where the latency ladder fell back from the primary model | ${stats.ladder_fallback_turns} |`,
    `| LLM time-to-first-token p50 / p95 | ${fmt(stats.llm_ttft_ms.p50)} / ${fmt(stats.llm_ttft_ms.p95)} (n=${stats.llm_ttft_ms.n}) |`,
    '',
  ]
  if (stats.llm_ttft_ms.n > 0 && stats.llm_ttft_ms.p50 === 0) {
    lines.push('Time-to-first-token rounded to 0 ms (nearest 0.01 ms). On a mock run that is the mock client returning immediately, not a network measurement.', '')
  }
  if (stats.failures.length) {
    lines.push('### Failures', '')
    for (const fail of stats.failures.slice(0, 20)) {
      lines.push(`- **${fail.id}**`)
      for (const line of fail.failures) lines.push(`  - ${line}`)
    }
    if (stats.failures.length > 20) lines.push(`- … ${stats.failures.length - 20} more in the JSON file`)
    lines.push('')
  }
  return lines
}

function invokedDirectly(): boolean {
  const entry = process.argv[1] ?? ''
  return entry.endsWith('llm-latency-harness.mts') || entry.endsWith('llm-latency-harness.js')
}

async function main(): Promise<void> {
  const limitRaw = argValue('limit')
  const limit = limitRaw === undefined ? Infinity : Number(limitRaw)
  if (limitRaw !== undefined && (!Number.isInteger(limit) || limit < 1)) throw new Error('--limit must be a positive integer')
  const choice = selectHarnessProvider(process.env)
  const llm: LlmClient = choice.callsProvider ? loadLlmClient(choice.clientEnv) : createMockClient({ note: choice.note })
  const callsProvider = choice.callsProvider && llm.provider !== 'mock'
  const mode: HarnessMode = llm.provider === 'mock' ? 'mock' : llm.provider
  const note = mode === 'mock' ? (llm.note || choice.note) : `${choice.note}. Client: ${llm.note}`
  const paceRaw = argValue('pace-ms')
  const paceMs = paceRaw === undefined ? (callsProvider ? 4000 : 0) : Number(paceRaw)
  if (!Number.isFinite(paceMs) || paceMs < 0) throw new Error('--pace-ms must be a number >= 0')

  const mainFile = path.resolve(argValue('cases') ?? path.join(ROOT, 'evals', 'platform.jsonl'))
  const mainCases = loadCases(mainFile).slice(0, limit)
  const mainReal = realpathSync(mainFile)
  const extraFiles = contribFiles(path.join(ROOT, 'evals', 'contrib')).filter((f) => realpathSync(f) !== mainReal)
  const seen = new Set(mainCases.map((c) => c.id))
  for (const file of extraFiles) {
    for (const c of loadCases(file)) {
      if (seen.has(c.id)) throw new Error(`${file}: duplicate case id "${c.id}"`)
      seen.add(c.id)
    }
  }

  const { tenants, errors } = loadTenants()
  if (errors.length) {
    const first = errors[0]
    throw new Error(`tenant file rejected: ${first.file}: ${first.problems.join('; ')}`)
  }

  const started = Date.now()
  const platformRun = await runCases(mainCases, tenants, llm, paceMs, callsProvider)
  const contribRuns: Array<{ file: string; stats: Omit<RunStats, 'file'> }> = []
  for (const file of extraFiles) {
    const cases = loadCases(file)
    const run = await runCases(cases, tenants, llm, paceMs, callsProvider)
    contribRuns.push({ file, stats: run.stats })
  }
  const measuredAt = new Date().toISOString()
  const outName = argValue('out') ?? DEFAULT_OUT
  if (!/^[A-Za-z0-9._-]+$/.test(outName)) throw new Error('--out must be a plain file name')
  const OUT_JSON = path.join(ROOT, 'evals', 'reports', `${outName}.json`)
  const OUT_MD = path.join(ROOT, 'evals', 'reports', `${outName}.md`)
  const ps = (llm as Partial<RemoteLlmClient>).stats?.() ?? null
  const ladder = loadLatencyConfig()
  const platformStats: RunStats = { file: path.relative(ROOT, mainFile), ...platformRun.stats }
  const contrib = contribRuns.map((r) => ({ file: path.relative(ROOT, r.file), ...r.stats }))
  const report = {
    measured_at: measuredAt,
    mode,
    calls_provider: callsProvider,
    provider: llm.provider,
    model: llm.primaryModel,
    small_model: llm.smallModel,
    note,
    node: process.version,
    os: `${osPlatform()} ${release()} ${arch()}`,
    pace_ms: paceMs,
    limit: Number.isFinite(limit) ? limit : null,
    run_elapsed_ms: Date.now() - started,
    latency_definition: LATENCY_DEFINITION,
    percentile: 'nearest rank, index = ceil(p/100*n)-1, same as scripts/platform-eval.mts; milliseconds rounded to 2 decimal places',
    what_a_pass_means: 'Every scripted expectation on that case matched. This is a regression check against cases in the repo, not an accuracy score on real callers.',
    provider_stats: ps ? { requests: ps.requests, errors: ps.errors, http429: ps.http429, prompt_tokens: ps.promptTokens, completion_tokens: ps.completionTokens } : null,
    ladder_config: { first_audio_budget_ms: ladder.budgetMs, headroom_ms: ladder.headroomMs, fallback_timeout_ms: ladder.fallbackTimeoutMs },
    platform: platformStats,
    contrib,
  }
  const md = [
    '# Latency harness',
    '',
    `**Mode: ${mode}.**`,
    '',
    note,
    '',
    mode === 'mock'
      ? 'This run did **not** call a language-model API. The latencies below are in-process time against the mock responder. Do not quote them as model latency or as accuracy.'
      : `This run called \`${llm.provider}\` model \`${llm.primaryModel}\`. Latencies include that provider's response time. They are still text-only: no speech-to-text, text-to-speech, or phone.`,
    '',
    `| | |`,
    `|---|---|`,
    `| Measured at | ${measuredAt} |`,
    `| Node | ${report.node} |`,
    `| OS | ${report.os} |`,
    `| Pace between model turns | ${paceMs} ms |`,
    `| Run elapsed (includes pace) | ${report.run_elapsed_ms} ms |`,
    `| Provider requests / errors / HTTP 429 | ${ps ? `${ps.requests} / ${ps.errors} / ${ps.http429}` : 'n/a (mock)'} |`,
    `| Latency ladder first audio budget / fallback timeout | ${ladder.budgetMs} ms / ${ladder.fallbackTimeoutMs} ms |`,
    '',
    LATENCY_DEFINITION,
    '',
    ...section('Platform cases', mainFile, platformRun.stats),
    ...(contribRuns.length
      ? contribRuns.flatMap((r) => section(`Contributed cases (${path.basename(r.file)})`, r.file, r.stats))
      : ['## Contributed cases', '', 'No `evals/contrib/*.jsonl` files.', '']),
    '',
  ].join('\n')

  mkdirSync(path.dirname(OUT_JSON), { recursive: true })
  writeFileSync(OUT_JSON, JSON.stringify(report, null, 2) + '\n')
  writeFileSync(OUT_MD, md)
  console.log(`MODE=${mode}`)
  console.log(note)
  console.log(`platform cases ${platformStats.cases_passed}/${platformStats.cases}, turns ${platformStats.turns_passed}/${platformStats.turns}`)
  console.log(`e2e turn p50=${fmt(platformStats.turn_latency_ms.p50)} p95=${fmt(platformStats.turn_latency_ms.p95)} (n=${platformStats.turn_latency_ms.n})`)
  console.log(`model-turn p50=${fmt(platformStats.model_turn_latency_ms.p50)} p95=${fmt(platformStats.model_turn_latency_ms.p95)} (n=${platformStats.model_turn_latency_ms.n})`)
  console.log(`wrote ${path.relative(ROOT, OUT_JSON)}`)
  console.log(`wrote ${path.relative(ROOT, OUT_MD)}`)
}

if (invokedDirectly()) {
  await main()
}
