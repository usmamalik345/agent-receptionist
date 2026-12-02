/**
 * Eval bridge: runs caller turns through the REAL receptionist orchestrator (text level,
 * no telephony) and prints one JSON line per case. Driven by run_evals.py.
 *   tsx llm-evals/bridge.mts --root=<repo snapshot>   (cases JSON on stdin)
 * The LLM comes from env (LLM_PROVIDER / LLM_BASE_URL / LLM_MODEL / LLM_API_KEY), exactly as
 * the agent loads it. Every model call is recorded (messages, reply, usage, latency) for traces.
 * Keys are never printed.
 */
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { readFileSync } from 'node:fs'

const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=')
const root = path.resolve(arg('root') || path.join(import.meta.dirname, '..'))
const imp = (p: string) => import(pathToFileURL(path.join(root, p)).href)

const { loadLlmClient } = await imp('server/llm.ts')
const { LruCache } = await imp('server/cache.ts')
const { Platform } = await imp('server/platform/orchestrator.ts')
const { loadTenants } = await imp('server/platform/registry.ts')

const { tenants } = loadTenants(path.join(root, 'config', 'tenants'))
const base = loadLlmClient(process.env)
if (process.env.LLM_PROVIDER && process.env.LLM_PROVIDER !== 'mock' && base.provider === 'mock') {
  console.error('bridge: LLM_PROVIDER set but client fell back to mock (' + base.note + ')')
  process.exit(2)
}
type Call = { tier: string; messages: unknown; text: string; model: string; usage: unknown; ttft_ms: number; ms: number; error?: string }
let calls: Call[] = []
const llm = {
  ...base,
  provider: base.provider, primaryModel: base.primaryModel, smallModel: base.smallModel, note: base.note,
  async complete(req: { messages: unknown; tier?: string; signal?: AbortSignal }) {
    const t0 = performance.now()
    try {
      const r = await base.complete(req)
      calls.push({ tier: req.tier ?? 'primary', messages: req.messages, text: r.text, model: r.model, usage: r.usage, ttft_ms: r.ttftMs, ms: Math.round(performance.now() - t0) })
      return r
    } catch (e) {
      calls.push({ tier: req.tier ?? 'primary', messages: req.messages, text: '', model: '', usage: null, ttft_ms: 0, ms: Math.round(performance.now() - t0), error: e instanceof Error ? e.message : String(e) })
      throw e
    }
  },
}
// Free-tier pacing: wait BEFORE a turn (never inside the timed model call) so the per-minute token budget is respected
// and the latency ladder still sees real model latency. LLM_PACE_MS = min gap after a turn that called the model.
const paceMs = Number(process.env.LLM_PACE_MS || 0)
let lastLlmAt = 0
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const NOW = () => new Date(process.env.EVAL_NOW || '2026-12-02T09:00:00Z')
const cases = JSON.parse(readFileSync(0, 'utf8')) as Array<{ id: string; tenant: string; turns: string[] }>
console.error(`bridge: root=${root} llm=${base.provider}/${base.primaryModel} cases=${cases.length}`)
for (const c of cases) {
  const p = new Platform({ tenants, llm, cache: new LruCache(60_000), traceSink: () => {}, now: NOW, defaultRateLimitPerMinute: 100_000 })
  const out: unknown[] = []
  let err: string | null = null
  try {
    const { callId, greeting } = p.start(c.tenant) as { callId: string; greeting?: string }
    void greeting
    for (const say of c.turns) {
      if (paceMs && lastLlmAt) await sleep(Math.max(0, paceMs - (Date.now() - lastLlmAt)))
      calls = []
      const t0 = performance.now()
      const r = await p.turn(c.tenant, callId, say)
      const ms = Math.round((performance.now() - t0) * 10) / 10
      if (calls.length) lastLlmAt = Date.now()
      out.push({
        say, text: r.text, agent: r.agent, intent: r.intent, escalated: r.escalated, booking: r.booking,
        pending: r.pendingConfirmation, tokens: r.tokens, guard: r.guard, injection: r.injection,
        tools: r.tools.map((t: { agent: string; tool: string; ok: boolean }) => ({ agent: t.agent, tool: t.tool, ok: t.ok })),
        latency_ms: ms, llm_calls: calls,
      })
    }
  } catch (e) {
    err = e instanceof Error ? e.message : String(e)
  }
  process.stdout.write(JSON.stringify({ id: c.id, turns: out, error: err }) + '\n')
}
