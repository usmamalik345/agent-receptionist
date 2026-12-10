/**
 * Anonymous production-style logging for the public test page.
 * One record per page session, re-sent (overwritten server-side) as it grows: debounced after turns,
 * immediately on "New call", and via sendBeacon when the tab is hidden or closed.
 * Never sends IPs (the server hashes them); callers are told not to share personal info.
 * `?src=internal` (or `?internal=1`) marks this browser as internal so the owner's own runs drop out of metrics.
 */
export interface LogTurn {
  i: number; call: number; at: number; via: 'text' | 'voice' | 'scenario' | 'chip'
  caller: string; agent: string | null; ms: number | null
  refusal: boolean; booking: boolean; bookingRef: string | null; tool: boolean; tools: string[]; decisions: string[]
  escalated: boolean; injection: boolean; error: string | null
  /** 'model' = real LLM via /api/chat; 'rules' = in-browser engine */
  engine?: 'model' | 'rules'; model?: string | null; llmMs?: number | null; firstCallMs?: number | null; modelCalls?: number | null; serverMs?: number | null; tokIn?: number | null; tokOut?: number | null; fallback?: string | null
}
export interface LogSession {
  sid: string; vid: string; tenant: string; page: string
  startedAt: number; lastAt: number; endedAt: number | null; durationMs: number; endReason: string | null
  src: string | null; utm: string | null; referrer: string | null; internal: boolean
  device: string; browser: string; os: string; lang: string; speech: boolean; voiceUsed: boolean
  calls: number; turns: LogTurn[]; outcome: { booked: boolean; refs: string[] }; errors: string[]
  /** Engagement clicks that are not turns: "Start chat" button and example-question chips (the chip's message is logged as a turn with via 'chip'). */
  ui?: Partial<Record<UiEvent, number>>
}
export type UiEvent = 'start_chat' | 'chip'
export interface Feedback { bookingDone: boolean | null; wrongAnswer: boolean | null; wrongText: string; speed: 'fine' | 'bit_slow' | 'very_slow' | null; rating: number | null }

const ENDPOINT = '/api/log'
const DEBOUNCE_MS = 8000
const uid = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`

function ls(k: string, v?: string): string | null {
  try { if (v !== undefined) localStorage.setItem(k, v); return localStorage.getItem(k) } catch { return null }
}

export function uaInfo(ua = navigator.userAgent) {
  const device = /iPad|Tablet/i.test(ua) ? 'tablet' : /Mobi|Android|iPhone/i.test(ua) ? 'mobile' : 'desktop'
  const browser = /Edg\//.test(ua) ? 'edge' : /OPR\//.test(ua) ? 'opera' : /SamsungBrowser/.test(ua) ? 'samsung' : /Firefox|FxiOS/.test(ua) ? 'firefox' : /CriOS|Chrome\//.test(ua) ? 'chrome' : /Safari\//.test(ua) ? 'safari' : 'other'
  const os = /Windows/.test(ua) ? 'windows' : /iPhone|iPad|iPod/.test(ua) ? 'ios' : /Android/.test(ua) ? 'android' : /Mac OS X/.test(ua) ? 'macos' : /Linux/.test(ua) ? 'linux' : 'other'
  return { device, browser, os }
}

/** Where the visitor came from: ?src= wins, then utm_source, then the referrer host. */
export function sourceOf(search: string, referrer: string): { src: string | null; utm: string | null; ref: string | null } {
  const q = new URLSearchParams(search)
  let ref: string | null = null
  try { ref = referrer ? new URL(referrer).hostname : null } catch { ref = null }
  const utm = ['utm_source', 'utm_medium', 'utm_campaign'].map((k) => q.get(k) && `${k.slice(4)}=${q.get(k)}`).filter(Boolean).join('&') || null
  let src = (q.get('src') || q.get('utm_source') || '').toLowerCase().slice(0, 40) || null
  if (!src && ref) {
    src = /reddit/.test(ref) ? 'reddit' : /ycombinator|hn\./.test(ref) ? 'hn' : /producthunt/.test(ref) ? 'producthunt' : /linkedin|lnkd/.test(ref) ? 'linkedin' : /(^|\.)(x|twitter|t)\.co(m)?$/.test(ref) ? 'x' : /google\./.test(ref) ? 'google' : /agent-receptionist/.test(ref) ? null : ref
  }
  return { src, utm, ref }
}

export class DemoLogger {
  readonly s: LogSession
  private timer: ReturnType<typeof setTimeout> | null = null
  private dirty = true
  private sentFeedback = false
  private readonly onHide = () => { if (document.visibilityState === 'hidden') this.flush('hidden', true) }
  private readonly onPageHide = () => this.flush('unload', true)
  private readonly onErr = (e: ErrorEvent) => this.error(`window: ${e.message}`)
  private readonly onRej = (e: PromiseRejectionEvent) => this.error(`promise: ${e.reason instanceof Error ? e.reason.message : String(e.reason)}`)

  constructor(tenant: string, speech: boolean) {
    const q = new URLSearchParams(location.search)
    if (q.get('internal') === '1' || q.get('src') === 'internal') ls('demo_internal', '1')
    if (q.get('internal') === '0') ls('demo_internal', '0')
    const vid = ls('demo_vid') ?? ls('demo_vid', uid()) ?? uid()
    const { src, utm, ref } = sourceOf(location.search, document.referrer)
    const now = Date.now()
    this.s = {
      sid: uid(), vid, tenant, page: location.pathname, startedAt: now, lastAt: now, endedAt: null, durationMs: 0, endReason: null,
      src, utm, referrer: ref, internal: ls('demo_internal') === '1', ...uaInfo(), lang: navigator.language || '', speech, voiceUsed: false,
      calls: 0, turns: [], outcome: { booked: false, refs: [] }, errors: [],
    }
    document.addEventListener('visibilitychange', this.onHide)
    window.addEventListener('pagehide', this.onPageHide)
    window.addEventListener('error', this.onErr)
    window.addEventListener('unhandledrejection', this.onRej)
    this.flush('start')
  }

  get internal() { return this.s.internal }
  get sid() { return this.s.sid }

  newCall() { this.s.calls += 1; this.touch(); if (this.s.calls > 1) this.flush('new_call') }

  turn(t: Omit<LogTurn, 'i' | 'call' | 'at'>) {
    if (this.s.turns.length >= 80) return
    if (this.s.calls === 0) this.s.calls = 1
    this.s.turns.push({ ...t, i: this.s.turns.length + 1, call: this.s.calls, at: Date.now() })
    if (t.via === 'voice') this.s.voiceUsed = true
    if (t.booking) { this.s.outcome.booked = true; if (t.bookingRef) this.s.outcome.refs.push(t.bookingRef) }
    if (t.error) this.error(`turn: ${t.error}`, false)
    this.touch()
    if (this.s.turns.length === 1) this.flush('turn1')
    else this.schedule()
  }

  /** Count a UI engagement click on the session record. Does not touch turns or calls. */
  ui(kind: UiEvent) {
    const u = (this.s.ui ??= {})
    u[kind] = (u[kind] ?? 0) + 1
    this.touch(); this.schedule()
  }

  error(msg: string, schedule = true) {
    if (this.s.errors.length < 25) this.s.errors.push(msg.slice(0, 300))
    this.touch(); if (schedule) this.schedule()
  }

  async feedback(f: Feedback): Promise<boolean> {
    if (this.sentFeedback) return true
    this.flush('feedback')
    const ok = await this.send('feedback', { ...f, sid: this.s.sid, tenant: this.s.tenant, at: Date.now(), internal: this.s.internal, src: this.s.src }, false)
    this.sentFeedback = ok
    return ok
  }

  dispose() {
    document.removeEventListener('visibilitychange', this.onHide)
    window.removeEventListener('pagehide', this.onPageHide)
    window.removeEventListener('error', this.onErr)
    window.removeEventListener('unhandledrejection', this.onRej)
    this.flush('leave', true)
  }

  private touch() { this.s.lastAt = Date.now(); this.s.durationMs = this.s.lastAt - this.s.startedAt; this.dirty = true }
  private schedule() { if (this.timer) clearTimeout(this.timer); this.timer = setTimeout(() => this.flush('debounce'), DEBOUNCE_MS) }

  flush(reason: string, beacon = false) {
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
    if (!this.dirty) return
    this.dirty = false
    if (beacon || reason === 'leave') { this.s.endedAt = Date.now(); this.s.durationMs = this.s.endedAt - this.s.startedAt; this.s.endReason = reason }
    void this.send('session', this.s, beacon)
  }

  private async send(kind: 'session' | 'feedback', data: unknown, beacon: boolean): Promise<boolean> {
    let body = JSON.stringify({ kind, data })
    if (body.length > 30_000 && kind === 'session') {
      const s = data as LogSession
      body = JSON.stringify({ kind, data: { ...s, turns: s.turns.map((t) => ({ ...t, caller: t.caller.slice(0, 160), agent: t.agent?.slice(0, 160) ?? null })) } })
    }
    if (body.length > 30_000) return false
    try {
      if (beacon && navigator.sendBeacon) return navigator.sendBeacon(ENDPOINT, new Blob([body], { type: 'application/json' }))
      const r = await fetch(ENDPOINT, { method: 'POST', headers: { 'content-type': 'application/json' }, body, keepalive: body.length < 60_000 })
      return r.ok
    } catch { return false }
  }
}
