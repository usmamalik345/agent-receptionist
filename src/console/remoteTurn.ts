/**
 * Real-model turns for the public demo: the browser calls POST /api/chat (server-side LLM with
 * function calling, rate limited). The API key never reaches the browser. Tenants not listed in
 * MODEL_TENANTS keep the in-browser rules engine.
 */
import type { TurnResult } from './engine'

export const MODEL_TENANTS = new Set(['mm-dental-care'])

export interface ModelMeta { engine: 'model'; model: string; llmMs: number; firstCallMs: number | null; modelCalls: number; serverMs: number; turnsLeft: number; fallback: string | null }
export type ModelTurnResult = TurnResult & { modelMeta?: ModelMeta }

/** Last failed model turn's error code (read by the logger). */
export const lastModelError = { code: null as string | null }

export class DemoLimitError extends Error {
  code: string
  constructor(code: string, message: string) { super(message); this.code = code }
}

const isInternal = () => { try { return localStorage.getItem('demo_internal') === '1' } catch { return false } }

/** Local reply when the request never got an answer (network drop, blocked request, server error). */
export function clientFallbackText(text: string): string {
  if (/\b(can|could|do) you hear me\b|\bare you there\b/i.test(text)) return 'Yes, I can hear you clearly. How can I help you today?'
  if (/\b(book|appointment|check[\s-]?up|cleaning|emergency)\b/i.test(text)) return 'Sorry, the connection dropped for a moment. Which practice would you like, Uppingham Road or Upperton Road, and which day and time would suit you?'
  return 'Sorry, the connection dropped for a moment. I can help with appointments, opening hours or prices. Could you send that again?'
}

function localFallbackResult(args: { callId: string; tenantId: string; turnNo: number }, text: string, code: string, total: number): ModelTurnResult {
  const tokens = { prompt: 0, completion: 0 }
  return {
    callId: args.callId, tenantId: args.tenantId, text, chunks: [text], agent: 'faq', intent: 'model',
    handoffs: [], tools: [], escalated: false,
    guard: { ok: true, blocked: false, violations: [], crossTenant: [] },
    injection: [], booking: null, pendingConfirmation: false, tokens,
    trace: { type: 'turn', trace_id: `${args.callId}:${args.turnNo}`, call_id: args.callId, turn_id: args.turnNo, ts: new Date().toISOString(), spans: [{ name: 'client:fallback', start_ms: 0, duration_ms: Math.round(total), ok: false, error: code, attrs: { agent: 'client', decision: 'client_fallback' } }], llm_ttft_ms: null, tokens, tool_calls: [] } as unknown as TurnResult['trace'],
    modelMeta: { engine: 'model', model: 'client-fallback', llmMs: 0, firstCallMs: null, modelCalls: 0, serverMs: 0, turnsLeft: 0, fallback: `client:${code}` },
  } as ModelTurnResult
}

export async function modelTurn(args: { callId: string; tenantId: string; turnNo: number; text: string; history: Array<{ role: 'user' | 'assistant'; content: string }> }): Promise<ModelTurnResult> {
  const t0 = performance.now()
  const init = {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sid: args.callId, tenant: args.tenantId, text: args.text, history: args.history, internal: isInternal() }),
  }
  // The caller must always get a reply: retry once on a network failure or a 5xx, then answer locally.
  let res: Response | null = null
  for (let attempt = 0; attempt < 2 && !res; attempt++) {
    try {
      const r = await fetch('/api/chat', init)
      if (r.status >= 500 && attempt === 0) { await new Promise((ok) => setTimeout(ok, 600)); continue }
      res = r
    } catch {
      if (attempt === 0) await new Promise((ok) => setTimeout(ok, 600))
    }
  }
  const b = res ? ((await res.json().catch(() => ({}))) as Record<string, unknown>) : {}
  lastModelError.code = null
  if (!res || !res.ok || b.ok !== true || !String(b.text ?? '').trim()) {
    const code = res ? String(b.error ?? `http_${res.status}`) : 'network_error'
    lastModelError.code = code
    const limitMsg = res && res.status === 429 && typeof b.message === 'string' ? b.message : null
    return localFallbackResult(args, limitMsg ?? clientFallbackText(args.text), code, performance.now() - t0)
  }
  const tools = (b.tools as Array<{ tool: string; ok: boolean; ms: number; error?: string }>) ?? []
  const handoff = b.handoff === true
  const booking = (b.booking as { ref: string } | null) ?? null
  const tokens = (b.tokens as { prompt: number; completion: number }) ?? { prompt: 0, completion: 0 }
  const llmMs = Number(b.llmMs ?? 0)
  const serverMs = Number(b.ms ?? 0)
  const total = performance.now() - t0
  const spans = [
    { name: 'network', start_ms: 0, duration_ms: Math.max(0, Math.round(total - serverMs)), ok: true, attrs: { agent: 'network' } },
    { name: `agent:receptionist`, start_ms: 0, duration_ms: llmMs, ok: true, attrs: { agent: 'receptionist', decision: handoff ? 'handoff:model' : booking ? 'booked:model' : tools.length ? 'tool:model' : 'answer:model', model: b.model, calls: b.modelCalls } },
    ...tools.map((x) => ({ name: `tool:${x.tool}`, start_ms: 0, duration_ms: x.ms, ok: x.ok, error: x.error, attrs: { agent: 'receptionist', tool: x.tool } })),
  ]
  const text = String(b.text ?? '')
  return {
    callId: args.callId, tenantId: args.tenantId, text, chunks: [text], agent: 'faq', intent: 'model',
    handoffs: handoff ? [{ from: 'faq', to: 'human', reason: 'model:handoff_to_human' }] : [],
    tools: tools.map((x) => ({ agent: 'faq', tool: x.tool, ok: x.ok, error: x.error, ms: x.ms })),
    escalated: handoff,
    guard: { ok: true, blocked: false, violations: [], crossTenant: [] },
    injection: [], booking: booking ? { ref: booking.ref, kind: 'appointment' } : null, pendingConfirmation: false,
    tokens,
    trace: { type: 'turn', trace_id: `${args.callId}:${args.turnNo}`, call_id: args.callId, turn_id: args.turnNo, ts: new Date().toISOString(), spans, llm_ttft_ms: b.firstCallMs ?? null, tokens, tool_calls: tools.map((x) => ({ tool: x.tool, ok: x.ok })) } as unknown as TurnResult['trace'],
    modelMeta: { engine: 'model', model: String(b.model ?? ''), llmMs, firstCallMs: (b.firstCallMs as number | null) ?? null, modelCalls: Number(b.modelCalls ?? 0), serverMs, turnsLeft: Number(b.turnsLeft ?? 0), fallback: (b.fallback as string | null) ?? null },
  } as ModelTurnResult
}
