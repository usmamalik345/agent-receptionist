import { MessageCircle, Mic } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import type { Tenant } from '../../server/platform/tenant.ts'
import type { Feedback } from '../lib/demoLog'
import { brand } from './engine'

export interface Starter { label: string; q: string }

/** Example questions a visitor can tap to send as their first message. */
export function startersFor(t: Tenant): Starter[] {
  return t.vertical === 'dental'
    ? [
        { label: 'Can I book a cleaning tomorrow at 5 pm?', q: 'Can I book a cleaning tomorrow at 5 pm?' },
        { label: 'How much is a root canal?', q: 'How much is a root canal?' },
        { label: 'Kal shaam ko appointment mil sakti hai?', q: 'Kal shaam ko appointment mil sakti hai?' },
      ]
    : [
        { label: 'Book a room for tomorrow', q: 'Can I book a room for tomorrow?' },
        { label: 'Check-in times', q: 'What time is check-in and check-out?' },
        { label: 'Room prices', q: 'How much are your rooms?' },
      ]
}

/** Plain-language hero so a first-time visitor knows what this is and can start a chat in one tap. */
export function DemoIntro({ t, speechOk, started, busy, onStart, onPick }: { t: Tenant; speechOk: boolean; started: boolean; busy: boolean; onStart: () => void; onPick: (q: string) => void }) {
  const dental = t.vertical === 'dental'
  const starters = startersFor(t)
  return (
    <section className="demo-intro" aria-label="About this demo">
      <div className="di-text">
        <h1>AI receptionist for a {dental ? 'dental clinic' : 'hotel'}</h1>
        <p className="di-lead">
          {dental
            ? 'It answers patient questions and books appointments by chat or voice, 24/7. Try it like a patient.'
            : 'It answers guest questions and takes bookings by chat or voice, 24/7. Try it like a guest.'}
        </p>
        {!started && (
          <div className="di-cta">
            <button type="button" className="btn acc di-btn" onClick={onStart} disabled={busy}>
              <MessageCircle size={18} aria-hidden /> Try it now
            </button>
            <div className="di-chips" role="group" aria-label="Example questions">
              {starters.map((x) => (
                <button key={x.q} type="button" className="starter-chip" disabled={busy} onClick={() => onPick(x.q)} title={`Sends: “${x.q}”`}>
                  {x.label}
                </button>
              ))}
            </div>
          </div>
        )}
        <p className="di-about">
          Sample {dental ? 'dental clinic' : 'hotel'} ({brand(t)}) built from its public info. Not affiliated with the real business; bookings are fake. Voice works best in Chrome; you can also type.
          {!speechOk && <b> Voice isn't available in this browser, so just type.</b>}
        </p>
        <p className="di-note">Conversations are logged anonymously to improve this demo. Don't share personal info: use a made-up name and number.</p>
        <p className="di-short">Sample {dental ? 'dental clinic' : 'hotel'}; bookings are fake. Logged anonymously, so use a made-up name and number.</p>
      </div>
    </section>
  )
}

/** Receptionist greeting shown before the first message. The button and example questions live in the hero above. */
export function ChatStarter({ t, greeting, speechOk }: { t: Tenant; greeting: string; speechOk: boolean }) {
  return (
    <div className="starter">
      <div className="starter-msg">
        <span className="starter-avatar" aria-hidden>{t.voice.agentName.slice(0, 1)}</span>
        <div className="starter-bubble">
          <b>{t.voice.agentName} · receptionist</b>
          <p>{greeting}</p>
        </div>
      </div>
      {speechOk && <div className="starter-cta"><span className="starter-voice"><Mic size={13} aria-hidden /> Type below, or press Mic to speak</span></div>}
    </div>
  )
}

type Speed = NonNullable<Feedback['speed']>

function Pick<T>({ v, cur, set, children }: { v: T; cur: T | null; set: (x: T) => void; children: ReactNode }) {
  return <button type="button" className="fb-pick" aria-pressed={cur === v} onClick={() => set(v)}>{children}</button>
}

/** Quick taps after a call; saved with the same anonymous session id. */
export function FeedbackCard({ onSend }: { onSend: (f: Feedback) => Promise<boolean> }) {
  const [bookingDone, setBooking] = useState<boolean | null>(null)
  const [wrongAnswer, setWrong] = useState<boolean | null>(null)
  const [wrongText, setWrongText] = useState('')
  const [speed, setSpeed] = useState<Speed | null>(null)
  const [rating, setRating] = useState<number | null>(null)
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle')
  if (state === 'sent') return <div className="fb-card fb-done" role="status">Thanks! Your feedback was saved.</div>
  const any = bookingDone !== null || wrongAnswer !== null || speed !== null || rating !== null
  async function send() {
    setState('sending')
    const ok = await onSend({ bookingDone, wrongAnswer, wrongText: wrongAnswer ? wrongText.trim().slice(0, 1000) : '', speed, rating })
    setState(ok ? 'sent' : 'failed')
  }
  return (
    <form className="fb-card" aria-label="Feedback on this call" onSubmit={(e) => { e.preventDefault(); void send() }}>
      <div className="fb-h">How did it go? <span>(optional, 5 seconds)</span></div>
      <div className="fb-row"><span>Booking done?</span><Pick v={true} cur={bookingDone} set={setBooking}>Yes</Pick><Pick v={false} cur={bookingDone} set={setBooking}>No</Pick></div>
      <div className="fb-row"><span>Any wrong answer?</span><Pick v={true} cur={wrongAnswer} set={setWrong}>Yes</Pick><Pick v={false} cur={wrongAnswer} set={setWrong}>No</Pick></div>
      {wrongAnswer && <input className="fb-text" value={wrongText} onChange={(e) => setWrongText(e.target.value)} maxLength={1000} placeholder="What was wrong? (optional)" aria-label="What was wrong" />}
      <div className="fb-row"><span>Speed</span><Pick v="fine" cur={speed} set={setSpeed}>Fine</Pick><Pick v="bit_slow" cur={speed} set={setSpeed}>A bit slow</Pick><Pick v="very_slow" cur={speed} set={setSpeed}>Very slow</Pick></div>
      <div className="fb-row"><span>Rating</span>{[1, 2, 3, 4, 5].map((n) => <Pick key={n} v={n} cur={rating} set={setRating}>{n}</Pick>)}</div>
      <div className="fb-row"><button type="submit" className="btn acc" disabled={!any || state === 'sending'}>{state === 'sending' ? 'Sending…' : 'Send feedback'}</button>{state === 'failed' && <span style={{ color: 'var(--bad)' }}>Could not save. Try again.</span>}</div>
    </form>
  )
}
