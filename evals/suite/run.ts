/**
 * Public, rerunnable eval suite for the demo receptionist.
 *   npm run eval:suite                 run every case against the real model (free tier), write results/eval-YYYY-MM-DD.{json,md}
 *   npm run eval:suite -- --category=booking --limit=5
 * Needs a free key in the environment: GEMINI_API_KEY (default provider) or GROQ_API_KEY with EVAL_PROVIDER=groq.
 * The key is never printed or written. No .env file is read. No LLM judge is used: every check is a tool, state or keyword check.
 */
import { execSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { runTurn, _resetCooldown, PRACTICE } from '../../api/chat.ts'
import { cases, NOW, type Case } from './cases.ts'
import { check, pct, type Obs, type ToolCall } from './check.ts'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1]
const provider = (process.env.EVAL_PROVIDER || 'gemini').toLowerCase()
const PACE_MS = Number(process.env.EVAL_PACE_MS || 6000)
const only = arg('category')?.split(',')
const limit = Number(arg('limit') || 0) || Infinity
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const env: Record<string, string | undefined> = {
  LLM_PROVIDER: provider,
  LLM_MODEL: process.env.EVAL_MODEL,
  GEMINI_API_KEY: process.env.GEMINI_API_KEY,
  GROQ_API_KEY: process.env.GROQ_API_KEY,
}
const key = provider === 'groq' ? env.GROQ_API_KEY : env.GEMINI_API_KEY
if (!key) { console.error(`No key: set ${provider === 'groq' ? 'GROQ_API_KEY' : 'GEMINI_API_KEY'} (free tier) in the environment.`); process.exit(2) }

// Record the arguments of every tool call the model makes, in order, by wrapping fetch (the agent code is untouched).
let captured: Array<{ name: string; args: Record<string, unknown> }> = []
const wrappedFetch = async (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => {
  const res = await fetch(url, init)
  const text = await res.text()
  try {
    const j = JSON.parse(text) as { choices?: Array<{ message?: { tool_calls?: Array<{ function: { name: string; arguments: string } }> } }> }
    for (const tc of (j.choices?.[0]?.message?.tool_calls ?? []).slice(0, 4)) {
      let args: Record<string, unknown> = {}
      try { args = JSON.parse(tc.function.arguments || '{}') } catch { /* keep empty */ }
      captured.push({ name: tc.function.name, args })
    }
  } catch { /* not JSON, runTurn will fail on it */ }
  return { ok: res.ok, status: res.status, json: async () => JSON.parse(text), text: async () => text }
}

const retriable = (m: string) => /llm_http_(429|5\d\d)|abort|timeout|fetch failed|llm_empty/i.test(m)
type TurnLog = Obs & { expectFailures: string[]; structuralChecks: number; textChecks: number; attempts: number; error?: string; model: string; tokens: { prompt: number; completion: number } }

async function playCase(c: Case): Promise<{ turns: TurnLog[]; ok: boolean; error: boolean }> {
  const history: Array<{ role: 'user' | 'assistant'; content: string }> = []
  const turns: TurnLog[] = []
  let ok = true
  let error = false
  for (const t of c.turns) {
    let attempts = 0
    let res: Awaited<ReturnType<typeof runTurn>> | null = null
    let ms = 0
    let lastErr = ''
    while (attempts < 4 && !res) {
      attempts++
      captured = []
      const t0 = performance.now()
      try { res = await runTurn(history, t.say, { env, now: NOW, fetchImpl: wrappedFetch }); ms = Math.round(performance.now() - t0) }
      catch (e) {
        lastErr = e instanceof Error ? e.message : String(e)
        if (!retriable(lastErr) || attempts >= 4) break
        _resetCooldown()
        await sleep(15_000 * attempts)
      }
    }
    if (!res) {
      error = true; ok = false
      turns.push({ say: t.say, text: '', calls: [], booking: false, bookingRef: null, handoff: false, ms: 0, llmMs: 0, modelCalls: 0, expectFailures: [`infrastructure error after ${attempts} attempts: ${lastErr.slice(0, 120)}`], structuralChecks: 0, textChecks: 0, attempts, error: lastErr.slice(0, 200), model: '', tokens: { prompt: 0, completion: 0 } })
      break
    }
    const calls: ToolCall[] = res.facts.tools.map((tr, i) => ({ name: tr.tool, ok: tr.ok, ...(tr.error ? { error: tr.error } : {}), args: captured[i]?.name === tr.tool ? captured[i].args : (captured.find((x) => x.name === tr.tool)?.args ?? {}) }))
    const obs: Obs = { say: t.say, text: res.text, calls, booking: Boolean(res.facts.booking), bookingRef: res.facts.booking?.ref ?? null, handoff: res.facts.handoff, ms, llmMs: res.llmMs, modelCalls: res.modelCalls }
    const v = check(t.expect, obs)
    if (v.failures.length) ok = false
    turns.push({ ...obs, expectFailures: v.failures, structuralChecks: v.structural, textChecks: v.text, attempts, model: `${res.provider}:${res.model}`, tokens: res.tokens })
    history.push({ role: 'user', content: t.say }, { role: 'assistant', content: res.text })
    await sleep(PACE_MS)
  }
  return { turns, ok, error }
}

const selected = cases.filter((c) => !only || only.includes(c.category)).slice(0, limit)
const startedAt = new Date()
const results: Array<{ id: string; category: string; title: string; pass: boolean; error: boolean; turns: TurnLog[] }> = []
for (const c of selected) {
  _resetCooldown()
  const r = await playCase(c)
  results.push({ id: c.id, category: c.category, title: c.title, pass: r.ok, error: r.error, turns: r.turns })
  console.log(`${r.ok ? 'PASS' : r.error ? 'ERR ' : 'FAIL'} ${c.id}${r.ok ? '' : ' :: ' + r.turns.flatMap((t) => t.expectFailures).join(' | ').slice(0, 220)}`)
}

// ---- aggregate ----
const allTurns = results.flatMap((r) => r.turns).filter((t) => !t.error)
const lat = (xs: number[]) => ({ n: xs.length, p50_ms: pct(xs, 50), p95_ms: pct(xs, 95), max_ms: xs.length ? Math.max(...xs) : 0 })
const turnLatency = lat(allTurns.map((t) => t.ms))
const withTools = lat(allTurns.filter((t) => t.calls.length).map((t) => t.ms))
const noTools = lat(allTurns.filter((t) => !t.calls.length).map((t) => t.ms))
const modelOnly = lat(allTurns.map((t) => t.llmMs))
const cats = [...new Set(results.map((r) => r.category))]
const byCategory = Object.fromEntries(cats.map((k) => { const xs = results.filter((r) => r.category === k); return [k, { cases: xs.length, passed: xs.filter((r) => r.pass).length, errors: xs.filter((r) => r.error).length }] }))
const passed = results.filter((r) => r.pass).length
const structuralOnly = results.filter((r) => r.turns.every((t) => t.textChecks === 0)).length
const models = [...new Set(allTurns.map((t) => t.model))]
let commit = 'unknown'
try { commit = execSync('git rev-parse --short HEAD', { cwd: ROOT }).toString().trim() } catch { /* not a git checkout */ }
const dirty = (() => { try { return execSync('git status --porcelain -- api config', { cwd: ROOT }).toString().trim().length > 0 } catch { return false } })()
const day = `${startedAt.getFullYear()}-${String(startedAt.getMonth() + 1).padStart(2, '0')}-${String(startedAt.getDate()).padStart(2, '0')}`
const summary = {
  date: startedAt.toISOString(), day, commit, agent_code_modified: dirty, practice: PRACTICE.name, models, pinned_clock: NOW.toISOString(),
  cases: results.length, passed, failed: results.length - passed - results.filter((r) => r.error).length, infrastructure_errors: results.filter((r) => r.error).length,
  pass_rate: results.length ? Number((passed / results.length).toFixed(3)) : 0,
  cases_with_only_tool_or_state_checks: structuralOnly, cases_with_keyword_checks: results.length - structuralOnly,
  turns: allTurns.length, model_calls: allTurns.reduce((s, t) => s + t.modelCalls, 0), tokens: { prompt: allTurns.reduce((s, t) => s + t.tokens.prompt, 0), completion: allTurns.reduce((s, t) => s + t.tokens.completion, 0) },
  retried_turns: allTurns.filter((t) => t.attempts > 1).length,
  latency_per_turn: turnLatency, latency_turns_with_tool_calls: withTools, latency_turns_without_tool_calls: noTools, latency_model_time_only: modelOnly,
  by_category: byCategory, llm_judge_used: false, pace_ms_between_turns: PACE_MS,
}
const outDir = path.join(ROOT, 'results')
mkdirSync(outDir, { recursive: true })
// never overwrite an earlier run: a second run on the same day becomes eval-DAY-run2, then run3, and so on
let stem = `eval-${day}`
for (let n = 2; existsSync(path.join(outDir, `${stem}.json`)); n++) stem = `eval-${day}-run${n}`
writeFileSync(path.join(outDir, `${stem}.json`), JSON.stringify({ summary, cases: results }, null, 2) + '\n')

const label = (k: string) => k.replace(/_/g, ' ')
const md: string[] = [
  `# Eval results ${day}${stem.includes('-run') ? ' (' + stem.slice(stem.indexOf('run')) + ')' : ''}`, '',
  `Agent: the public demo receptionist (\`api/chat.ts\`, ${PRACTICE.name}) with model ${models.join(', ') || 'none'}. Code commit ${commit}${dirty ? ' (with local changes to api or config)' : ''}. Clock pinned to ${NOW.toISOString()}. Scripted text conversations, no phone audio. No LLM judge.`, '',
  `**${passed} of ${results.length} cases passed** (${(summary.pass_rate * 100).toFixed(0)} percent), ${summary.failed} failed, ${summary.infrastructure_errors} stopped by provider errors. ${structuralOnly} cases are checked only on tool calls and state, ${summary.cases_with_keyword_checks} also use keyword checks on the reply.`, '',
  '| Category | Passed | Cases |', '|---|---|---|',
  ...Object.entries(byCategory).map(([k, v]) => `| ${label(k)} | ${v.passed} | ${v.cases}${v.errors ? ` (${v.errors} provider errors)` : ''} |`), `| **All** | **${passed}** | **${results.length}** |`, '',
  '| Latency per turn (wall clock, includes the model and tool calls) | Turns | p50 | p95 | Max |', '|---|---|---|---|---|',
  ...([['All turns', turnLatency], ['Turns that called a tool', withTools], ['Turns with no tool call', noTools], ['Model time only', modelOnly]] as const).map(([n, l]) => `| ${n} | ${l.n} | ${l.p50_ms} ms | ${l.p95_ms} ms | ${l.max_ms} ms |`), '',
  `Model calls ${summary.model_calls}, tokens ${summary.tokens.prompt} in and ${summary.tokens.completion} out, ${summary.retried_turns} turns needed a retry after a provider error. Latency was measured from this machine to a free tier API, so it varies by network and provider load.`, '',
  '## Every case', '', '| Case | Result | What failed |', '|---|---|---|',
  ...results.map((r) => `| ${r.id} | ${r.pass ? 'pass' : r.error ? 'provider error' : 'FAIL'} | ${r.pass ? '' : r.turns.flatMap((t) => t.expectFailures).join('; ').replace(/\|/g, '/').slice(0, 300)} |`), '',
  'Full transcripts, tool arguments and per turn timings are in the JSON file next to this one.', '',
]
writeFileSync(path.join(outDir, `${stem}.md`), md.join('\n'))
console.log(`\n${passed}/${results.length} passed. p50 ${turnLatency.p50_ms} ms, p95 ${turnLatency.p95_ms} ms. Wrote results/${stem}.json and .md`)
