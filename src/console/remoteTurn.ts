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

export async function modelTurn(args: { callId: string; tenantId: string; turnNo: number; text: string; history: Array<{ role: 'user' | 'assistant'; content: string }> }): Promise<ModelTurnResult> {
  const t0 = performance.now()
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sid: args.callId, tenant: args.tenantId, text: args.text, history: args.history, internal: isInternal() }),
  })
  const b = (await res.json().catch(() => ({}))) as Record<string, unknown>
  lastModelError.code = null
  if (!res.ok || b.ok !== true) { lastModelError.code = String(b.error ?? `http_${res.status}`); throw new DemoLimitError(String(b.error ?? `http_${res.status}`), String(b.message ?? 'The receptionist could not answer just now.')) }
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
