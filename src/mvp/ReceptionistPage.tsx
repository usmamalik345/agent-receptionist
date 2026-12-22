import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { ArrowUp, CalendarCheck, Mic, PhoneCall, Volume2, VolumeX, X } from 'lucide-react'
import './mvp.css'
import './saas.css'
import CallOutcomeCard, { type CallOutcome } from './CallOutcomeCard'
import VoiceCall, { type CallTurn } from './VoiceCall'

interface Service { name: string; price?: string; duration?: string }
interface Tenant { slug: string; name: string; vertical: string; timezone: string; hours: string; services: Service[]; bookingUrl: string | null; greeting?: string; bookingNoun?: string }
interface Citation { id: string; title: string; sourceType: string; snippet: string }
interface Msg { id: string; role: 'user' | 'assistant'; text: string; citations?: Citation[]; handoff?: boolean; leadCaptured?: boolean; pending?: boolean; error?: boolean; callOutcome?: CallOutcome | null }

type Recognition = { lang: string; interimResults: boolean; continuous: boolean; onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null; onend: (() => void) | null; onerror: (() => void) | null; start(): void; stop(): void }
function getRecognition(): Recognition | null {
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition }
  const C = w.SpeechRecognition ?? w.webkitSpeechRecognition
  return C ? new C() : null
}

function visitorId(): string {
  try {
    let v = localStorage.getItem('mvp_visitor')
    if (!v) { v = crypto.randomUUID(); localStorage.setItem('mvp_visitor', v) }
    return v
  } catch { return 'anon-' + Math.random().toString(36).slice(2) }
}

export default function ReceptionistPage() {
  const { slug = '' } = useParams()
  const [params] = useSearchParams()
  const embed = params.get('embed') === '1'
  const [tenant, setTenant] = useState<Tenant | null>(null)
  const [notFound, setNotFound] = useState(false)
  const [msgs, setMsgs] = useState<Msg[]>([])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [convId, setConvId] = useState<string | null>(null)
  const [voiceOn, setVoiceOn] = useState(false)
  const [listening, setListening] = useState(false)
  const [drawer, setDrawer] = useState(false)
  const [lead, setLead] = useState({ name: '', contact: '', service: '', preferredTime: '', leadType: 'booking' })
  const [leadMsg, setLeadMsg] = useState('')
  const [leadBusy, setLeadBusy] = useState(false)
  const threadRef = useRef<HTMLDivElement>(null)
  const recRef = useRef<Recognition | null>(null)
  const [inCall, setInCall] = useState(params.get('call') === '1')

  function closeCall(turns: CallTurn[]) {
    setInCall(false)
    // Keep the call transcript in the chat thread so the visitor can read what was said.
    const spoken = turns.filter((t, i) => !(i === 0 && t.role === 'assistant'))
    if (spoken.length) setMsgs((m) => [...m, ...spoken.map((t) => ({ id: t.id, role: t.role, text: t.text, citations: t.citations, handoff: t.handoff, leadCaptured: t.leadCaptured, callOutcome: t.callOutcome }))])
  }

  useEffect(() => {
    let alive = true
    fetch(`/api/mvp?action=tenant&slug=${encodeURIComponent(slug)}`)
      .then(async (r) => { const j = await r.json().catch(() => ({})); if (!alive) return; if (r.ok && j.ok) { setTenant(j.tenant); document.title = `${j.tenant.name} · AI Receptionist` } else setNotFound(true) })
      .catch(() => alive && setNotFound(true))
    return () => { alive = false }
  }, [slug])

  useEffect(() => { threadRef.current?.scrollTo({ top: threadRef.current.scrollHeight, behavior: 'smooth' }) }, [msgs, drawer])

  function speak(t: string) {
    if (!voiceOn || typeof speechSynthesis === 'undefined') return
    speechSynthesis.cancel()
    speechSynthesis.speak(new SpeechSynthesisUtterance(t.replace(/[*_#`]/g, '')))
  }

  async function send(q?: string) {
    const say = (q ?? text).trim()
    if (!say || busy || !tenant) return
    setText('')
    const uid = crypto.randomUUID()
    const aid = crypto.randomUUID()
    setMsgs((m) => [...m, { id: uid, role: 'user', text: say }, { id: aid, role: 'assistant', text: '', pending: true }])
    setBusy(true)
    try {
      const r = await fetch('/api/mvp?action=chat', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ slug, text: say, conversationId: convId, visitorId: visitorId(), channel: embed ? 'widget' : 'web' }),
      })
      const j = await r.json().catch(() => ({}))
      if (!r.ok || !j.ok) throw new Error(j.message || 'Sorry, I could not answer just now. Please try again.')
      setConvId(j.conversationId)
      setMsgs((m) => m.map((x) => (x.id === aid ? { id: aid, role: 'assistant', text: j.reply, citations: j.citations ?? [], handoff: Boolean(j.handoff), leadCaptured: Boolean(j.leadCaptured), callOutcome: j.callOutcome ?? null } : x)))
      speak(j.reply)
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Something went wrong.'
      setMsgs((m) => m.map((x) => (x.id === aid ? { id: aid, role: 'assistant', text: msg, error: true } : x)))
    } finally {
      setBusy(false)
    }
  }

  function toggleMic() {
    if (listening) { recRef.current?.stop(); setListening(false); return }
    const rec = getRecognition()
    if (!rec) { setMsgs((m) => [...m, { id: crypto.randomUUID(), role: 'assistant', text: 'Voice input is not supported in this browser. Please type your message.', error: true }]); return }
    rec.lang = 'en-US'
    rec.interimResults = false
    rec.continuous = false
    rec.onresult = (e) => { const t = e.results[0]?.[0]?.transcript ?? ''; if (t) void send(t) }
    rec.onend = () => setListening(false)
    rec.onerror = () => setListening(false)
    recRef.current = rec
    setListening(true)
    rec.start()
  }

  async function submitLead(e: FormEvent) {
    e.preventDefault()
    setLeadBusy(true)
    setLeadMsg('')
    try {
      const r = await fetch('/api/mvp?action=lead', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ slug, conversationId: convId, ...lead }) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok || !j.ok) { setLeadMsg(j.message || 'Could not send your request. Please try again.'); return }
      setLeadMsg(`Thanks${lead.name ? `, ${lead.name}` : ''}! Your request is with the ${tenant?.name ?? ''} team. They will confirm with you.`)
      setLead({ name: '', contact: '', service: '', preferredTime: '', leadType: 'booking' })
    } catch { setLeadMsg('Network error. Please try again.') } finally { setLeadBusy(false) }
  }

  if (notFound) return <div className="mv mv-center"><div className="mv-card"><h1 className="mv-h2">Receptionist not found</h1><p className="mv-lead">This link may be wrong or the business is not set up yet.</p><Link className="mv-btn mv-btn-primary" to="/onboard">Create your own receptionist</Link></div></div>
  if (!tenant) return <div className="mv mv-center"><p className="mv-lead">Loading…</p></div>

  const chips = [...tenant.services.slice(0, 4).map((s) => `Tell me about ${s.name}`), 'What are your opening hours?', 'I want to book']

  return (
    <div className="mv mv-chat-page" data-embed={embed}>
      <header className="mv-top mv-chat-top">
        <div className="mv-brand"><span className="mv-mark">{tenant.name.slice(0, 1).toUpperCase()}</span><div><strong>{tenant.name}</strong><span className="mv-online"><i /> AI receptionist · online</span></div></div>
        <div className="mv-top-actions">
          <button type="button" className="mv-btn mv-btn-call mv-small" onClick={() => { speechSynthesis?.cancel(); setInCall(true) }}><PhoneCall size={15} /> Call Receptionist</button>
          <button type="button" className="mv-icon" onClick={() => { setVoiceOn((v) => !v); if (voiceOn) speechSynthesis?.cancel() }} aria-pressed={voiceOn} aria-label={voiceOn ? 'Mute spoken replies' : 'Speak replies aloud'}>{voiceOn ? <Volume2 size={17} /> : <VolumeX size={17} />}</button>
          <button type="button" className="mv-btn mv-btn-ghost mv-small" onClick={() => setDrawer(true)}><CalendarCheck size={15} /> Book / callback</button>
        </div>
      </header>

      <main className="mv-thread" ref={threadRef} aria-live="polite">
        <div className="mv-msg agent"><p>{tenant.greeting ?? "Hi! I'm the AI receptionist at " + tenant.name + ". Ask me about services, prices or opening hours, or tell me you'd like to book."}</p></div>
        {msgs.map((m) => (
          <div key={m.id} className={`mv-msg ${m.role === 'user' ? 'user' : 'agent'}`}>
            {m.pending ? <p className="mv-typing" aria-label="Typing"><i /><i /><i /></p> : <p className={m.error ? 'mv-err' : ''}>{m.text}</p>}
            {m.role === 'assistant' && !m.pending && (m.citations?.length || m.handoff || m.leadCaptured) ? (
              <div className="mv-meta">
                {m.citations?.map((c) => <span key={c.id} className="mv-cite" title={c.snippet}>Source: {c.title}</span>)}
                {m.handoff && <span className="mv-handoff">Passed to the team</span>}
                {m.leadCaptured && <span className="mv-lead-ok"><Check /> Request saved for the team</span>}
              </div>
            ) : null}
            {m.role === 'assistant' && !m.pending && <CallOutcomeCard outcome={m.callOutcome} />}
          </div>
        ))}
        {msgs.length === 0 && (
          <div className="mv-chips">{chips.map((c) => <button key={c} type="button" onClick={() => void send(c)}>{c}</button>)}</div>
        )}
      </main>

      {inCall && <VoiceCall tenant={tenant} visitorId={visitorId()} embed={embed} onClose={closeCall} onBook={() => setDrawer(true)} />}

      {drawer && (
        <div className="mv-drawer" role="dialog" aria-label="Request a booking or callback">
          <div className="mv-drawer-head"><strong>Request a booking or callback</strong><button type="button" className="mv-icon" onClick={() => setDrawer(false)} aria-label="Close"><X size={17} /></button></div>
          {tenant.bookingUrl && (
            <a className="mv-btn mv-btn-primary mv-block" href={tenant.bookingUrl} target="_blank" rel="noreferrer"><CalendarCheck size={16} /> Book online in our booking system</a>
          )}
          <p className="mv-hint">{tenant.bookingUrl ? 'Or leave your details and the team will confirm with you.' : 'Leave your details and the team will confirm with you.'}</p>
          <form className="mv-form" onSubmit={submitLead}>
            <div className="mv-row">
              <label>Name<input value={lead.name} onChange={(e) => setLead({ ...lead, name: e.target.value })} maxLength={80} /></label>
              <label>Phone or email *<input value={lead.contact} onChange={(e) => setLead({ ...lead, contact: e.target.value })} required maxLength={120} /></label>
            </div>
            <div className="mv-row">
              <label>Service<select value={lead.service} onChange={(e) => setLead({ ...lead, service: e.target.value })}><option value="">Any / not sure</option>{tenant.services.map((s) => <option key={s.name} value={s.name}>{s.name}</option>)}</select></label>
              <label>Preferred time<input value={lead.preferredTime} onChange={(e) => setLead({ ...lead, preferredTime: e.target.value })} placeholder="e.g. Friday afternoon" maxLength={120} /></label>
            </div>
            <div className="mv-seg" role="radiogroup" aria-label="Request type">
              <button type="button" aria-pressed={lead.leadType === 'booking'} onClick={() => setLead({ ...lead, leadType: 'booking' })}><CalendarCheck size={14} /> Booking request</button>
              <button type="button" aria-pressed={lead.leadType === 'callback'} onClick={() => setLead({ ...lead, leadType: 'callback' })}><PhoneCall size={14} /> Call me back</button>
            </div>
            <button type="submit" className="mv-btn mv-btn-primary" disabled={leadBusy}>{leadBusy ? 'Sending…' : 'Send request'}</button>
            {leadMsg && <p className="mv-note" role="status">{leadMsg}</p>}
          </form>
        </div>
      )}

      <form className="mv-input" onSubmit={(e) => { e.preventDefault(); void send() }}>
        <button type="button" className="mv-icon" onClick={toggleMic} aria-pressed={listening} data-live={listening} aria-label="Speak"><Mic size={18} /></button>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder={listening ? 'Listening…' : 'Type your message…'} maxLength={600} autoComplete="off" enterKeyHint="send" aria-label="Your message" />
        <button type="submit" className="mv-send" disabled={!text.trim() || busy} aria-label="Send"><ArrowUp size={18} /></button>
      </form>
      {!embed && <p className="mv-foot">AI receptionist · answers from {tenant.name}'s own information · <Link to="/onboard">Launch yours</Link></p>}
    </div>
  )
}

function Check() { return <span aria-hidden>✓</span> }
