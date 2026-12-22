import { useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, Check, Copy, FileText, Sparkles } from 'lucide-react'
import './mvp.css'
import './saas.css'

type Preset = { name: string; vertical: string; timezone: string; hours: string; services: string; bookingUrl: string; bookingNotes: string; faqs: string; knowledgeText: string }
interface Template { id: string; label: string; bookingNoun: string; preset: Preset }
const PRESET_CARDS = [
  { id: 'dental', label: 'Dental Clinic', hint: 'Appointments, treatments, insurance' },
  { id: 'hospitality', label: 'Hospitality & Venue', hint: 'Table & event reservations' },
  { id: 'callcenter', label: 'Call Center / Support', hint: 'Tickets, callbacks, escalation' },
  { id: 'solar', label: 'Solar Call Center', hint: 'Qualification, objections, DNC' },
  { id: 'medical_insurance', label: 'Medical Insurance', hint: 'Medicare / ACA fronter compliance' },
  { id: 'custom', label: 'Custom Business', hint: 'Start from a blank form' },
]
const BLANK: Preset = { name: '', vertical: 'custom', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', hours: '', services: '', bookingUrl: '', bookingNotes: '', faqs: '', knowledgeText: '' }

interface OnboardResult { slug: string; liveUrl: string; ownerUrl: string; embedSnippet: string; knowledgeChunks: number }

const VERTICALS = ['dental', 'hospitality', 'callcenter', 'solar', 'medical_insurance', 'custom', 'clinic', 'salon', 'spa', 'hotel', 'restaurant', 'real estate', 'gym', 'other']

const SAMPLE = {
  name: 'Harbour Glow Salon',
  vertical: 'salon',
  timezone: 'Asia/Dubai',
  hours: 'Mon–Sat: 10am–8pm\nSunday: closed',
  services: 'Haircut | AED 120 | 45 min\nHair colour | AED 350 | 2 hours\nManicure | AED 90 | 40 min\nBlow dry | AED 80 | 30 min',
  bookingUrl: 'https://example.com/book-harbour-glow',
  bookingNotes: 'Bookings are confirmed by the salon team on WhatsApp.',
  faqs: 'Q: Do you take walk-ins?\nA: Yes, walk-ins are welcome when a stylist is free.\n\nQ: Is there parking?\nA: Free parking is available behind the salon.\n\nQ: Do you offer bridal packages?\nA: Yes, bridal hair and makeup packages start from AED 1,200. The team confirms details.',
  knowledgeText: 'Gift cards are available in any amount and never expire. We use ammonia-free colour on request.',
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false)
  return (
    <button type="button" className="mv-btn mv-btn-ghost" onClick={() => { void navigator.clipboard?.writeText(value).then(() => { setDone(true); setTimeout(() => setDone(false), 1600) }) }} aria-label={`Copy ${label}`}>
      {done ? <Check size={15} /> : <Copy size={15} />} {done ? 'Copied' : 'Copy'}
    </button>
  )
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '')
    r.onerror = () => reject(r.error)
    r.readAsDataURL(file)
  })
}

export default function OnboardPage() {
  const [f, setF] = useState<Preset>({ ...BLANK, vertical: 'dental' })
  const [templates, setTemplates] = useState<Template[]>([])
  const [preset, setPreset] = useState('')
  useEffect(() => { fetch('/api/mvp?action=templates').then((r) => r.json()).then((j) => { if (j.ok && Array.isArray(j.templates)) setTemplates(j.templates) }).catch(() => {}) }, [])
  function applyPreset(id: string) {
    setPreset(id); setErrors([]); setPdf(null); setTxtName('')
    if (id === 'custom') { setF({ ...BLANK }); return }
    const t = templates.find((x) => x.id === id)
    if (t) setF({ ...t.preset, timezone: t.preset.timezone || BLANK.timezone })
  }
  const [pdf, setPdf] = useState<{ name: string; base64: string } | null>(null)
  const [txtName, setTxtName] = useState('')
  const [busy, setBusy] = useState(false)
  const [errors, setErrors] = useState<string[]>([])
  const [result, setResult] = useState<OnboardResult | null>(null)
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((p) => ({ ...p, [k]: e.target.value }))

  async function onFile(file: File | undefined) {
    if (!file) return
    setErrors([])
    if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
      if (file.size > 2 * 1024 * 1024) { setErrors(['The PDF is larger than 2 MB. Please upload a smaller file or paste the text.']); return }
      setPdf({ name: file.name, base64: await fileToBase64(file) })
      setTxtName('')
    } else {
      const text = await file.text()
      setF((p) => ({ ...p, knowledgeText: [p.knowledgeText, text].filter(Boolean).join('\n\n').slice(0, 40000) }))
      setTxtName(file.name)
      setPdf(null)
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setErrors([])
    try {
      const res = await fetch('/api/mvp?action=onboard', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...f, ...(pdf ? { pdfBase64: pdf.base64, pdfName: pdf.name } : {}) }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok || !j.ok) {
        setErrors(Array.isArray(j.errors) ? j.errors : [j.message || (j.error === 'db_not_configured' ? 'The receptionist database is not connected yet.' : 'Could not create the receptionist. Please try again.')])
        return
      }
      setResult(j as OnboardResult)
      window.scrollTo({ top: 0 })
    } catch {
      setErrors(['Network error. Please try again.'])
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mv">
      <header className="mv-top">
        <Link to="/app" className="mv-brand"><span className="mv-mark">R</span> AI Receptionist</Link>
        <Link to="/dashboard" className="mv-link">Master SaaS dashboard</Link>{" · "}<Link to="/app" className="mv-link">See the live demo</Link>
      </header>
      <main className="mv-main mv-narrow">
        {!result ? (
          <>
            <p className="mv-eyebrow"><Sparkles size={14} /> Set up in about 2 minutes</p>
            <h1 className="mv-h1">Launch your own AI receptionist</h1>
            <p className="mv-lead">Add your business details and FAQs. Your receptionist answers visitors from your own information, shows the source of each answer, and passes booking requests to the booking system you already use.</p>
            <div className="mv-presets" role="group" aria-label="Vertical templates">
              {PRESET_CARDS.map((c) => (
                <button key={c.id} type="button" className="mv-preset" aria-pressed={preset === c.id} onClick={() => applyPreset(c.id)} disabled={c.id !== 'custom' && !templates.some((t) => t.id === c.id)}>
                  <strong>{c.label}</strong><span>{c.hint}</span>
                </button>
              ))}
            </div>
            <form className="mv-card mv-form" onSubmit={submit}>
              <div className="mv-row">
                <label>Business name *<input value={f.name} onChange={set('name')} placeholder="e.g. Harbour Glow Salon" maxLength={80} required /></label>
                <label>Type<select value={f.vertical} onChange={set('vertical')}>{VERTICALS.map((v) => <option key={v} value={v}>{v[0].toUpperCase() + v.slice(1)}</option>)}</select></label>
              </div>
              <div className="mv-row">
                <label>Timezone<input value={f.timezone} onChange={set('timezone')} placeholder="Asia/Dubai" /></label>
                <label>Your existing booking link<input value={f.bookingUrl} onChange={set('bookingUrl')} placeholder="https://your-booking-system.com/..." /></label>
              </div>
              <label>Opening hours<textarea value={f.hours} onChange={set('hours')} rows={3} placeholder={'Mon–Fri: 9am–6pm\nSat: 10am–2pm\nSun: closed'} /></label>
              <label>Services, one per line <span className="mv-hint">(name | price | duration)</span><textarea value={f.services} onChange={set('services')} rows={4} placeholder={'Haircut | AED 120 | 45 min\nManicure | AED 90'} /></label>
              <label>How booking works with your current system <span className="mv-hint">(optional)</span><input value={f.bookingNotes} onChange={set('bookingNotes')} placeholder="e.g. The team confirms bookings on WhatsApp" maxLength={800} /></label>
              <label>FAQs <span className="mv-hint">(Q: … / A: …)</span><textarea value={f.faqs} onChange={set('faqs')} rows={6} placeholder={'Q: Do you take walk-ins?\nA: Yes, when a stylist is free.'} /></label>
              <label>Extra notes <span className="mv-hint">(optional: policies, directions, anything visitors ask)</span><textarea value={f.knowledgeText} onChange={set('knowledgeText')} rows={4} /></label>
              <div className="mv-upload">
                <label className="mv-btn mv-btn-ghost"><FileText size={15} /> Upload FAQ / info file (PDF or text)
                  <input type="file" accept=".pdf,.txt,.md,application/pdf,text/plain" hidden onChange={(e) => void onFile(e.target.files?.[0])} />
                </label>
                {pdf && <span className="mv-file"><Check size={14} /> {pdf.name}</span>}
                {txtName && <span className="mv-file"><Check size={14} /> {txtName} added to notes</span>}
              </div>
              {errors.length > 0 && <ul className="mv-errors" role="alert">{errors.map((x) => <li key={x}>{x}</li>)}</ul>}
              <div className="mv-actions">
                <button type="button" className="mv-btn mv-btn-ghost" onClick={() => { setF({ ...SAMPLE }); setErrors([]) }}>Fill sample business</button>
                <button type="submit" className="mv-btn mv-btn-primary" disabled={busy}>{busy ? 'Creating…' : 'Create my receptionist'} <ArrowRight size={16} /></button>
              </div>
            </form>
          </>
        ) : (
          <div className="mv-done">
            <p className="mv-eyebrow"><Check size={14} /> Your receptionist is live</p>
            <h1 className="mv-h1">Ready to talk to visitors</h1>
            <p className="mv-lead">Built from {result.knowledgeChunks} pieces of your business information. Save the owner link: it is the only key to your leads and conversations.</p>
            <div className="mv-card mv-links">
              <div className="mv-linkrow"><div><span>Live receptionist</span><a href={result.liveUrl} target="_blank" rel="noreferrer">{result.liveUrl}</a></div><CopyButton value={result.liveUrl} label="live link" /></div>
              <div className="mv-linkrow"><div><span>Owner dashboard (private)</span><a href={result.ownerUrl}>{result.ownerUrl}</a></div><CopyButton value={result.ownerUrl} label="owner link" /></div>
              <div className="mv-linkrow"><div><span>Embed on your website</span><code>{result.embedSnippet}</code></div><CopyButton value={result.embedSnippet} label="embed snippet" /></div>
            </div>
            <div className="mv-actions">
              <a className="mv-btn mv-btn-primary" href={result.liveUrl} target="_blank" rel="noreferrer">Open receptionist <ArrowRight size={16} /></a>
              <a className="mv-btn mv-btn-ghost" href={result.ownerUrl}>Open owner dashboard</a>
              <Link className="mv-btn mv-btn-ghost" to="/dashboard">Master SaaS dashboard</Link>
            </div>
          </div>
        )}
      </main>
    </div>
  )
}
