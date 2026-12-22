import { ArrowUp, Mic, Phone, RotateCcw, Volume2, VolumeX } from 'lucide-react'
import { useRef, useState, type KeyboardEvent } from 'react'
import { Link } from 'react-router-dom'
import { getSpeechRecognition, speakText, stopSpeaking, type SpeechRecognitionLike } from '../lib/speech'
import { DemoLogger, type LogTurn } from '../lib/demoLog'
import { brand, tenants, type TurnResult } from '../console/engine'
import { lastModelError, MODEL_TENANTS, type ModelTurnResult } from '../console/remoteTurn'
import { ConsoleState, useConsole, type Turn } from '../console/state'
import { lazy, Suspense, useEffect } from 'react'
const LiveKitCallButton = lazy(() => import('../console/LiveKitCallButton').then((m) => ({ default: m.LiveKitCallButton })))
import { FeedbackCard } from '../console/DemoIntro'
import type { DeskHandle, DeskMood } from './deskScene'
import './frontdesk.css'

/** The public front desk shows the one tenant that runs on the live AI model. */
const DESK_TENANT = 'mm-dental-care'

const STARTERS = [
  { label: 'Book a check-up', q: 'Can I book a check-up?' },
  { label: 'Emergency appointment cost?', q: 'How much is an emergency appointment?' },
  { label: 'Opening hours?', q: 'What are your opening hours?' },
]

function modelFields(r: TurnResult | null) {
  const m = (r as ModelTurnResult | null)?.modelMeta
  if (!m) return { engine: r ? 'rules' as const : undefined }
  return { engine: 'model' as const, model: m.model, llmMs: m.llmMs, firstCallMs: m.firstCallMs, modelCalls: m.modelCalls, serverMs: m.serverMs, tokIn: r?.tokens?.prompt ?? null, tokOut: r?.tokens?.completion ?? null, fallback: m.fallback }
}

/** Charming illustrated fallback when WebGL is unavailable. */
function DeskFallback({ mood }: { mood: DeskMood }) {
  return (
    <svg className="fd-fallback" data-mood={mood} viewBox="0 0 320 220" role="img" aria-label="Front desk bell and phone">
      <ellipse cx="160" cy="186" rx="118" ry="14" fill="#46342222" />
      <ellipse cx="160" cy="170" rx="112" ry="22" fill="#e3d8c6" />
      <ellipse cx="160" cy="164" rx="108" ry="20" fill="#f3ebdd" />
      <rect x="62" y="142" width="86" height="12" rx="5" fill="#8d6a3c" />
      <path d="M68 144 C70 104, 92 92, 105 92 C118 92, 140 104, 142 144 Z" fill="#b8925a" />
      <rect x="101" y="80" width="8" height="12" rx="3" fill="#8d6a3c" />
      <ellipse cx="105" cy="78" rx="9" ry="6" fill="#f3ebdd" />
      <ellipse cx="214" cy="150" rx="40" ry="12" fill="#f3ebdd" stroke="#8a9a7b" strokeWidth="1.5" />
      <path d="M182 132 C196 112, 232 112, 246 132" stroke="#2b2723" strokeWidth="11" strokeLinecap="round" fill="none" />
      <ellipse cx="180" cy="136" rx="13" ry="9" fill="#2b2723" />
      <ellipse cx="248" cy="136" rx="13" ry="9" fill="#2b2723" />
      <circle cx="160" cy="150" r="9" fill="#8a9a7b" />
    </svg>
  )
}

function Desk3D({ mood, ringKey }: { mood: DeskMood; ringKey: number }) {
  const host = useRef<HTMLDivElement>(null)
  const handle = useRef<DeskHandle | null>(null)
  const [failed, setFailed] = useState(false)
  const [ready, setReady] = useState(false)
  const moodRef = useRef(mood)
  useEffect(() => { moodRef.current = mood; handle.current?.setMood(mood) }, [mood])
  useEffect(() => { if (ringKey) handle.current?.ring() }, [ringKey])
  useEffect(() => {
    let cancelled = false
    const el = host.current
    if (!el) return
    import('./deskScene')
      .then(({ createDeskScene }) => {
        if (cancelled) return
        const h = createDeskScene(el, () => setFailed(true))
        if (!h) { setFailed(true); return }
        handle.current = h
        h.setMood(moodRef.current)
        setReady(true)
      })
      .catch(() => { if (!cancelled) setFailed(true) })
    return () => { cancelled = true; handle.current?.dispose(); handle.current = null }
  }, [])
  return (
    <div className="fd-stage" data-mood={mood}>
      {failed ? <DeskFallback mood={mood} /> : <div ref={host} className="fd-canvas" data-ready={ready} />}
    </div>
  )
}

function DebugRow({ x }: { x: Turn }) {
  const r = x.result
  if (!r) return null
  return (
    <div className="fd-debug">
      {r.tools.map((t, j) => <span key={j}>{t.tool}</span>)}
      {r.pendingConfirmation && <span>confirm_id issued</span>}
      {r.injection.length > 0 && <span>injection screened</span>}
      {r.tokens && <span>LLM {r.tokens.prompt + r.tokens.completion} tok</span>}
      {x.ms !== undefined && <span>{Math.round(x.ms)} ms</span>}
      {r.trace.spans.length > 0 && <span>{r.trace.spans.map((s) => s.name).join(' › ')}</span>}
    </div>
  )
}

function Desk() {
  const tenantId = tenants.has(DESK_TENANT) ? DESK_TENANT : [...tenants.keys()][0]
  const t = tenants.get(tenantId)!
  const name = brand(t)
  const { calls, startCall, send } = useConsole()
  const [callId, setCallId] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [voiceOn, setVoiceOn] = useState(false)
  const [listening, setListening] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [debug, setDebug] = useState(false)
  const [ringKey, setRingKey] = useState(0)
  const [spokeAt, setSpokeAt] = useState(0)
  const call = calls.find((c) => c.id === callId) ?? null
  const started = Boolean(call && call.turns.length > 0)
  const busy = Boolean(call?.busy)
  const inputRef = useRef<HTMLInputElement>(null)
  const threadRef = useRef<HTMLDivElement>(null)
  const recRef = useRef<SpeechRecognitionLike | null>(null)
  const speechOk = typeof window !== 'undefined' && Boolean((window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition || (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition)

  useEffect(() => { document.title = `${name} · Front desk` }, [name])
  useEffect(() => { if (started) { const th = threadRef.current; if (th) th.scrollTo({ top: th.scrollHeight, behavior: 'smooth' }) } }, [call?.turns.length, busy, started])
  useEffect(() => () => stopSpeaking(), [])

  const logRef = useRef<DemoLogger | null>(null)
  useEffect(() => {
    const l = new DemoLogger(tenantId, speechOk)
    logRef.current = l
    return () => { l.dispose(); if (logRef.current === l) logRef.current = null }
  }, [tenantId, speechOk])
  const logTurn = (caller: string, via: LogTurn['via'], r: TurnResult | null, ms: number, err?: string) => {
    const decisions = r ? r.trace.spans.map((x) => (x.attrs as Record<string, unknown> | undefined)?.decision).filter((d): d is string => typeof d === 'string') : []
    const refusal = Boolean(r && (r.guard.blocked || r.injection.length > 0 || decisions.some((d) => d === 'rag_refuse' || d === 'no_grounded_passage' || d === 'injection_blocked' || d.includes('off_topic') || d.startsWith('cross_tenant'))))
    logRef.current?.turn({
      via, caller, agent: r?.text ?? null, ms: Math.round(ms), refusal, booking: Boolean(r?.booking), bookingRef: r?.booking?.ref ?? null,
      tool: Boolean(r && r.tools.length > 0), tools: r ? r.tools.map((x) => `${x.tool}:${x.ok ? 'ok' : 'fail'}`) : [], decisions,
      escalated: Boolean(r?.escalated), injection: Boolean(r && r.injection.length > 0), error: r ? null : (err ?? (MODEL_TENANTS.has(tenantId) ? lastModelError.code : null) ?? 'turn failed'),
      ...modelFields(r),
    })
  }

  // Spoken replies: identical to the ops console Test call (same provider switch and voice settings).
  const say = (s: string) => {
    setSpokeAt(Date.now())
    if (!voiceOn) return
    if (import.meta.env.VITE_TTS_PROVIDER === 'edge') {
      const a = new Audio(`/api/tts?lang=en&tenant=${encodeURIComponent(tenantId)}&q=${encodeURIComponent(s)}`)
      const fb = () => void speakText(s, 'en', { voiceLocale: t.voice.locale, preferredVoices: t.voice.preferredVoices, rate: t.voice.rate, pitch: t.voice.pitch })
      a.onerror = fb; a.play().catch(fb); return
    }
    void speakText(s, 'en', { voiceLocale: t.voice.locale, preferredVoices: t.voice.preferredVoices, rate: t.voice.rate, pitch: t.voice.pitch })
  }
  const ensureCall = () => {
    if (call) return call
    const c = startCall(tenantId); setCallId(c.id); logRef.current?.newCall(); return c
  }
  async function submit(v = text, via: LogTurn['via'] = 'text') {
    const s = v.trim().slice(0, 500)
    if (!s || busy) return
    setText('')
    const c = ensureCall()
    const t0 = performance.now()
    const r = await send(c.id, s)
    logTurn(s, via, r, performance.now() - t0)
    if (r) say(r.text)
    inputRef.current?.focus({ preventScroll: true })
  }
  function toggleMic() {
    setNotice(null)
    logRef.current?.ui('start_chat')
    if (listening) { recRef.current?.stop(); return }
    const rec = getSpeechRecognition()
    if (!rec) { setNotice("Voice isn't supported in this browser. Type your message instead (voice works best in Chrome)."); inputRef.current?.focus(); return }
    rec.lang = t.voice.locale; rec.interimResults = true; rec.continuous = false
    rec.onresult = (ev) => {
      let s = ''
      for (let i = 0; i < ev.results.length; i++) s += ev.results[i][0].transcript
      setText(s)
      if (ev.results[ev.results.length - 1]?.isFinal) void submit(s, 'voice')
    }
    rec.onerror = (ev) => { logRef.current?.error(`speech: ${ev.error}`); setNotice(ev.error === 'not-allowed' ? 'Microphone permission was denied. You can type instead.' : `Voice input error: ${ev.error}. You can type instead.`) }
    rec.onend = () => setListening(false)
    recRef.current = rec; setListening(true)
    setRingKey((k) => k + 1)
    try { rec.start() } catch (e) { setListening(false); logRef.current?.error(`speech start: ${e instanceof Error ? e.message : String(e)}`); setNotice('Could not start the microphone. You can type instead.') }
  }
  function reset() { stopSpeaking(); setCallId(null); setText(''); setNotice(null); inputRef.current?.focus({ preventScroll: true }) }
  function onKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') { e.preventDefault(); void submit() }
  }

  const [speakDone, setSpeakDone] = useState(0)
  useEffect(() => {
    if (!spokeAt) return
    const id = setTimeout(() => setSpeakDone(spokeAt), 2500)
    return () => clearTimeout(id)
  }, [spokeAt])
  const speaking = spokeAt > 0 && speakDone !== spokeAt
  const mood: DeskMood = listening ? 'listening' : busy ? 'thinking' : speaking ? 'speaking' : 'idle'
  const greeting = `Hi, I'm the front desk at ${name.replace(/ Care$/, '')}. Call or type to book, check prices, or ask anything.`
  const agent = t.voice.agentName

  return (
    <div className="fd" data-started={started}>
      <header className="fd-top">
        <div className="fd-brand">
          <span className="fd-mark" aria-hidden>{name.slice(0, 1)}</span>
          <span className="fd-name">{name}</span>
          <span className="fd-online"><i />Online</span>
        </div>
        <Link className="fd-ops" to={`/app/${tenantId}/live`}>Ops console</Link>
      </header>

      <main className="fd-main">
        <section className="fd-hero">
          <Desk3D mood={mood} ringKey={ringKey} />
          {!started && (
            <div className="fd-intro">
              <h1>{greeting}</h1>
              <div className="fd-actions">
                <button type="button" className="fd-call" onClick={toggleMic} aria-pressed={listening} data-live={listening}>
                  {listening ? <Mic size={18} /> : <Phone size={18} />}
                  {listening ? 'Listening… tap to stop' : 'Voice call'}
                </button>
                <Suspense fallback={null}><LiveKitCallButton tenantId={tenantId} /></Suspense>
              </div>
              <form className="fd-input" onSubmit={(e) => { e.preventDefault(); void submit() }}>
                <input ref={inputRef} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} placeholder="Or type your message…" maxLength={500} autoComplete="off" enterKeyHint="send" aria-label="Your message" />
                <button type="submit" className="fd-send" disabled={!text.trim() || busy} aria-label="Send"><ArrowUp size={18} /></button>
              </form>
              <div className="fd-pills" role="group" aria-label="Try asking">
                {STARTERS.map((s) => (
                  <button key={s.q} type="button" disabled={busy} onClick={() => { logRef.current?.ui('chip'); void submit(s.q, 'chip') }}>{s.label}</button>
                ))}
              </div>
              {notice && <p className="fd-notice" role="alert">{notice}</p>}
              <p className="fd-fine">Sample clinic built from public info, not affiliated with the real practice. Bookings are simulated. Logged anonymously, so please use a made-up name and number.</p>
              <p className="fd-fine"><Link to="/onboard" className="fd-mvp-link">Launch your own receptionist →</Link>{" · "}<Link to="/dashboard" className="fd-mvp-link">Master SaaS dashboard</Link></p>
            </div>
          )}
        </section>

        {started && call && (
          <section className="fd-chat" aria-label="Conversation">
            <div className="fd-chat-bar">
              <span className="fd-chat-title">{agent} · front desk</span>
              <span className="fd-sp" />
              <button type="button" className="fd-mini" onClick={toggleMic} aria-pressed={listening} data-live={listening}><Mic size={14} />{listening ? 'Listening' : 'Speak'}</button>
              <button type="button" className="fd-mini" onClick={() => { setVoiceOn((v) => !v); stopSpeaking() }} aria-pressed={voiceOn} aria-label={voiceOn ? 'Mute spoken replies' : 'Speak replies aloud'}>{voiceOn ? <Volume2 size={14} /> : <VolumeX size={14} />}</button>
              <button type="button" className="fd-mini" onClick={reset}><RotateCcw size={14} />New</button>
            </div>
            <div className="fd-thread" aria-live="polite" ref={threadRef}>
              <div className="fd-msg agent"><p>{call.greeting}</p></div>
              {call.turns.map((x) => (
                <div key={x.id} className="fd-pair">
                  <div className="fd-msg user"><p>{x.say}</p></div>
                  <div className="fd-msg agent">
                    {x.result ? <p>{x.result.text}</p> : x.error ? <p className="fd-err">Sorry, something went wrong: {x.error}</p> : <p className="fd-typing" aria-label="Typing"><i /><i /><i /></p>}
                  </div>
                  {debug && <DebugRow x={x} />}
                </div>
              ))}
              {call.turns.length > 0 && !busy && <FeedbackCard key={call.id} onSend={(f) => logRef.current?.feedback(f) ?? Promise.resolve(false)} />}
            </div>
            <form className="fd-input fd-input-chat" onSubmit={(e) => { e.preventDefault(); void submit() }}>
              <input ref={inputRef} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} placeholder={listening ? 'Listening…' : 'Type your reply…'} maxLength={500} autoComplete="off" enterKeyHint="send" aria-label="Your message" />
              <button type="submit" className="fd-send" disabled={!text.trim() || busy} aria-label="Send"><ArrowUp size={18} /></button>
            </form>
            {notice && <p className="fd-notice" role="alert">{notice}</p>}
            <div className="fd-foot">
              <Link to="/onboard" className="fd-mvp-link">Launch your own receptionist</Link>{" · "}<Link to="/dashboard" className="fd-mvp-link">Master SaaS dashboard</Link>
              <button type="button" className="fd-debug-toggle" aria-pressed={debug} onClick={() => setDebug((d) => !d)}>Debug{debug ? ' on' : ''}</button>
            </div>
          </section>
        )}
      </main>
    </div>
  )
}

export default function FrontDesk() {
  return <ConsoleState><Desk /></ConsoleState>
}
