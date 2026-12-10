/**
 * POST /api/log: anonymous test-call logs from the public demo page.
 * One private Vercel Blob per page session (overwritten with the latest snapshot) and one per feedback form.
 * Guards: 32 KB body cap, per-IP and per-instance rate limits, text length caps, origin allowlist.
 * IPs are never stored; only a salted SHA-256 prefix is kept to spot abuse.
 */
import { put } from '@vercel/blob'
import { createHash } from 'node:crypto'

const MAX_BODY = 32 * 1024
const PER_IP_MIN = 30
const PER_IP_DAY = 300
const GLOBAL_10MIN = 200
const SID = /^[a-z0-9-]{8,64}$/i
const ALLOWED_ORIGIN = /^https:\/\/(agent-receptionist[a-z0-9-]*\.vercel\.app)$|^http:\/\/localhost(:\d+)?$/

const hits = new Map<string, number[]>()
let global: number[] = []

const INSTANCE = Math.random().toString(36).slice(2, 8)

/** Recent requests from this IP hash on this instance (for the x-demo-rl debug header). */
function seen(key: string, now: number): number { return (hits.get(key) ?? []).filter((t) => now - t < 60_000).length }

function limited(key: string, now: number): boolean {
  const arr = (hits.get(key) ?? []).filter((t) => now - t < 86_400_000)
  global = global.filter((t) => now - t < 600_000)
  const lastMin = arr.filter((t) => now - t < 60_000).length
  if (lastMin >= PER_IP_MIN || arr.length >= PER_IP_DAY || global.length >= GLOBAL_10MIN) { hits.set(key, arr); return true }
  arr.push(now); global.push(now); hits.set(key, arr)
  if (hits.size > 5000) hits.clear()
  return false
}

const str = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : v == null ? null : String(v).slice(0, n))
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) / 10 : null)
const bool = (v: unknown) => v === true
const arr = (v: unknown, n: number): unknown[] => (Array.isArray(v) ? v.slice(0, n) : [])

function cleanTurn(t: Record<string, unknown>) {
  return {
    i: num(t.i), call: num(t.call), at: num(t.at), via: str(t.via, 12),
    caller: str(t.caller, 600), agent: str(t.agent, 1200), ms: num(t.ms),
    refusal: bool(t.refusal), booking: bool(t.booking), bookingRef: str(t.bookingRef, 40), tool: bool(t.tool),
    tools: arr(t.tools, 10).map((x) => str(x, 60)), decisions: arr(t.decisions, 10).map((x) => str(x, 60)),
    escalated: bool(t.escalated), injection: bool(t.injection), error: str(t.error, 300),
    engine: t.engine === 'model' || t.engine === 'rules' ? t.engine : null, model: str(t.model, 60),
    llmMs: num(t.llmMs), firstCallMs: num(t.firstCallMs), modelCalls: num(t.modelCalls), serverMs: num(t.serverMs), tokIn: num(t.tokIn), tokOut: num(t.tokOut), fallback: str(t.fallback, 80),
  }
}

function cleanSession(s: Record<string, unknown>) {
  const o = (s.outcome ?? {}) as Record<string, unknown>
  return {
    v: 1, sid: str(s.sid, 64), vid: str(s.vid, 64), tenant: str(s.tenant, 60), page: str(s.page, 200),
    startedAt: num(s.startedAt), lastAt: num(s.lastAt), endedAt: num(s.endedAt), durationMs: num(s.durationMs), endReason: str(s.endReason, 30),
    src: str(s.src, 40), utm: str(s.utm, 200), referrer: str(s.referrer, 120), internal: bool(s.internal),
    device: str(s.device, 20), browser: str(s.browser, 20), os: str(s.os, 20), lang: str(s.lang, 20), speech: bool(s.speech), voiceUsed: bool(s.voiceUsed),
    calls: num(s.calls), turns: arr(s.turns, 80).map((t) => cleanTurn((t ?? {}) as Record<string, unknown>)),
    outcome: { booked: bool(o.booked), refs: arr(o.refs, 10).map((x) => str(x, 40)) },
    errors: arr(s.errors, 25).map((e) => str(e, 300)),
    ...(s.ui && typeof s.ui === 'object' ? { ui: cleanUi(s.ui as Record<string, unknown>) } : {}),
  }
}

const UI_EVENTS = ['start_chat', 'chip'] as const
function cleanUi(u: Record<string, unknown>) {
  const out: Record<string, number> = {}
  for (const k of UI_EVENTS) { const n = num(u[k]); if (n !== null && n > 0) out[k] = Math.min(Math.round(n), 1000) }
  return out
}

function cleanFeedback(f: Record<string, unknown>) {
  const rating = num(f.rating)
  return {
    v: 1, sid: str(f.sid, 64), tenant: str(f.tenant, 60), at: num(f.at), internal: bool(f.internal), src: str(f.src, 40),
    bookingDone: f.bookingDone === true ? true : f.bookingDone === false ? false : null,
    wrongAnswer: f.wrongAnswer === true ? true : f.wrongAnswer === false ? false : null,
    wrongText: str(f.wrongText, 1000), speed: ['fine', 'bit_slow', 'very_slow'].includes(String(f.speed)) ? String(f.speed) : null,
    rating: rating && rating >= 1 && rating <= 5 ? Math.round(rating) : null,
  }
}

const json = (status: number, body: unknown, rl = '') => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...(rl ? { 'x-demo-rl': rl } : {}) } })

export async function POST(request: Request): Promise<Response> {
  const now = Date.now()
  const origin = request.headers.get('origin')
  if (origin && !ALLOWED_ORIGIN.test(origin)) return json(403, { ok: false, error: 'origin' })
  const ip = (request.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || request.headers.get('x-real-ip') || 'unknown'
  const ipHash = createHash('sha256').update(`${process.env.DEMO_LOG_IP_SALT ?? 'demo'}|${ip}`).digest('hex').slice(0, 16)
  const isLimited = limited(ipHash, now)
  const rl = `${INSTANCE}:${ipHash.slice(0, 6)}:${seen(ipHash, now)}/${PER_IP_MIN}`
  if (isLimited) return json(429, { ok: false, error: 'rate_limited' }, rl)
  const len = Number(request.headers.get('content-length') ?? 0)
  if (len > MAX_BODY) return json(413, { ok: false, error: 'too_large' }, rl)
  const raw = await request.text()
  if (raw.length > MAX_BODY) return json(413, { ok: false, error: 'too_large' }, rl)
  let body: Record<string, unknown>
  try { body = JSON.parse(raw) } catch { return json(400, { ok: false, error: 'bad_json' }, rl) }
  if (!body || typeof body !== 'object') return json(400, { ok: false, error: 'bad_body' }, rl)
  const kind = body.kind
  const data = (body.data ?? {}) as Record<string, unknown>
  if ((kind !== 'session' && kind !== 'feedback') || typeof data.sid !== 'string' || !SID.test(data.sid)) return json(400, { ok: false, error: 'bad_kind_or_sid' }, rl)
  const meta = { receivedAt: new Date(now).toISOString(), ipHash, country: str(request.headers.get('x-vercel-ip-country'), 4), ua: str(request.headers.get('user-agent'), 200) }
  const record = kind === 'session' ? { ...cleanSession(data), meta } : { ...cleanFeedback(data), meta }
  const path = kind === 'session' ? `sessions/${data.sid}.json` : `feedback/${data.sid}.json`
  try {
    await put(path, JSON.stringify(record), { access: 'private', addRandomSuffix: false, allowOverwrite: true, contentType: 'application/json' })
  } catch (e) {
    console.error('demo-log put failed', e instanceof Error ? e.message : e)
    return json(502, { ok: false, error: 'store_failed' }, rl)
  }
  return json(200, { ok: true, kind }, rl)
}

export function GET(): Response { return json(405, { ok: false, error: 'POST only' }) }
