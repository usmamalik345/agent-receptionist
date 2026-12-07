import { useState, type ReactNode } from 'react'
import type { Tenant } from '../../server/platform/tenant.ts'
import type { Feedback } from '../lib/demoLog'
import { brand } from './engine'

/** Plain-language header so a visitor from a launch post knows what this is and what to try. */
export function DemoIntro({ t, speechOk, busy, onTry }: { t: Tenant; speechOk: boolean; busy: boolean; onTry: (q: string) => void }) {
  const dental = t.vertical === 'dental'
  const tries = dental
    ? [
        { label: 'Ask the hours or a price', q: 'What time do you close on Friday?' },
        { label: 'Book an appointment (any fake name)', q: 'I need a check-up' },
        { label: 'Ask something off-topic', q: 'Who won the last football World Cup?' },
      ]
    : [
        { label: 'Ask the hours or a price', q: 'How much are your rooms?' },
        { label: 'Book a room (any fake name)', q: 'I want to book a room' },
        { label: 'Ask something off-topic', q: 'Who won the last football World Cup?' },
      ]
  return (
    <section className="demo-intro" aria-label="About this demo">
      <div className="di-text">
        <h1>AI receptionist demo</h1>
        <p>
          Talk to {t.voice.agentName}, an AI receptionist for a sample {dental ? 'dental clinic' : 'hotel'} ({brand(t)}) built from its public info.
          Not affiliated with the real business; bookings are fake. Voice works best in Chrome; you can also type.
          {!speechOk && <b> Voice isn't available in this browser, so just type.</b>}
        </p>
        <p className="di-note">Conversations are logged anonymously to improve this demo. Don't share personal info: use a made-up name and number.</p>
      </div>
      <div className="di-try" role="group" aria-label="Things to try">
        <span>Try:</span>
        {tries.map((x, i) => (
          <button key={i} type="button" className="di-chip" disabled={busy} onClick={() => onTry(x.q)} title={`Sends: “${x.q}”`}>
            <b>{i + 1}</b> {x.label}
          </button>
        ))}
      </div>
    </section>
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
