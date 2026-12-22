import { useCallback, useEffect, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { Download, ExternalLink, RefreshCw } from 'lucide-react'
import './mvp.css'

interface Citation { id: string; title: string; snippet: string }
interface Lead { id: string; name: string; contact: string; service: string; preferredTime: string; notes: string; leadType: string; status: string; createdAt: string }
interface Message { id: string; role: string; content: string; citations: Citation[]; handoff: boolean; latencyMs: number | null; createdAt: string }
interface Conversation { id: string; channel: string; createdAt: string; updatedAt: string; handoff: boolean; messages: Message[] }
interface OwnerData {
  tenant: { slug: string; name: string; vertical: string; bookingUrl: string | null }
  analytics: { conversations: number; messages: number; leads: number; bookings: number; handoffs: number; groundedReplies: number; groundedRate: number; newLeads: number; p50LatencyMs: number | null; voiceCalls?: number }
  leads: Lead[]
  conversations: Conversation[]
}

const STATUSES = ['new', 'contacted', 'booked', 'closed']

function csvCell(v: unknown): string {
  const s = String(v ?? '')
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

const when = (iso: string) => { try { return new Date(iso).toLocaleString() } catch { return iso } }

export default function OwnerPage() {
  const { slug = '' } = useParams()
  const [params] = useSearchParams()
  const token = params.get('token') ?? ''
  const [data, setData] = useState<OwnerData | null>(null)
  const [error, setError] = useState('')
  const [tab, setTab] = useState<'leads' | 'conversations'>('leads')
  const [open, setOpen] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const r = await fetch(`/api/mvp?action=owner&slug=${encodeURIComponent(slug)}&token=${encodeURIComponent(token)}`)
      const j = await r.json().catch(() => ({}))
      if (!r.ok || !j.ok) { setError(r.status === 401 ? 'This owner link is invalid or missing its token.' : j.message || 'Could not load the dashboard.'); return }
      setError('')
      setData(j as OwnerData)
    } catch { setError('Network error. Please try again.') } finally { setLoading(false) }
  }, [slug, token])

  useEffect(() => { void load() }, [load])

  async function setStatus(leadId: string, status: string) {
    const r = await fetch('/api/mvp?action=lead-status', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ slug, token, leadId, status }) })
    if (r.ok) setData((d) => (d ? { ...d, leads: d.leads.map((l) => (l.id === leadId ? { ...l, status } : l)) } : d))
  }

  function exportCsv() {
    if (!data) return
    const head = ['created_at', 'type', 'status', 'name', 'contact', 'service', 'preferred_time', 'notes']
    const rows = data.leads.map((l) => [l.createdAt, l.leadType, l.status, l.name, l.contact, l.service, l.preferredTime, l.notes].map(csvCell).join(','))
    const blob = new Blob([[head.join(','), ...rows].join('\n')], { type: 'text/csv;charset=utf-8' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `${slug}-leads.csv`
    a.click()
    URL.revokeObjectURL(a.href)
  }

  if (error) return <div className="mv mv-center"><div className="mv-card"><h1 className="mv-h2">Owner dashboard</h1><p className="mv-lead">{error}</p><Link className="mv-btn mv-btn-ghost" to="/onboard">Create a receptionist</Link></div></div>
  if (!data) return <div className="mv mv-center"><p className="mv-lead">Loading…</p></div>

  const a = data.analytics
  const kpis: Array<[string, string | number, string?]> = [
    ['Conversations', a.conversations],
    ['Voice Calls', a.voiceCalls ?? data.conversations.filter((c) => c.channel === 'voice').length, 'Live voice call mode'],
    ['Leads & requests', a.leads, `${a.newLeads} new`],
    ['Booking requests', a.bookings],
    ['Handed to team', a.handoffs],
    ['Grounded answers', `${a.groundedRate}%`, `${a.groundedReplies} with a cited source`],
    ['Median reply time', a.p50LatencyMs != null ? (a.p50LatencyMs < 1000 ? `${a.p50LatencyMs} ms` : `${(a.p50LatencyMs / 1000).toFixed(1)}s`) : '—'],
  ]

  return (
    <div className="mv">
      <header className="mv-top">
        <div className="mv-brand"><span className="mv-mark">{data.tenant.name.slice(0, 1).toUpperCase()}</span><div><strong>{data.tenant.name}</strong><span className="mv-online">Owner console</span></div></div>
        <div className="mv-top-actions">
          <a className="mv-btn mv-btn-ghost mv-small" href={`/r/${slug}`} target="_blank" rel="noreferrer"><ExternalLink size={15} /> Live receptionist</a>
          <button type="button" className="mv-icon" onClick={() => void load()} aria-label="Refresh" disabled={loading}><RefreshCw size={16} /></button>
        </div>
      </header>
      <main className="mv-main">
        <section className="mv-kpis" aria-label="Overview">
          {kpis.map(([label, value, sub]) => <div key={label} className="mv-card mv-kpi"><span>{label}</span><strong>{value}</strong>{sub && <small>{sub}</small>}</div>)}
        </section>

        <div className="mv-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'leads'} onClick={() => setTab('leads')}>Leads & bookings ({data.leads.length})</button>
          <button type="button" role="tab" aria-selected={tab === 'conversations'} onClick={() => setTab('conversations')}>Conversations ({data.conversations.length})</button>
          {tab === 'leads' && <button type="button" className="mv-btn mv-btn-ghost mv-small mv-tab-action" onClick={exportCsv} disabled={!data.leads.length}><Download size={15} /> Export CSV</button>}
        </div>

        {tab === 'leads' && (
          <div className="mv-card mv-tablewrap">
            {data.leads.length === 0 ? <p className="mv-empty">No leads yet. Booking and callback requests from your receptionist will appear here.</p> : (
              <table className="mv-table">
                <thead><tr><th>When</th><th>Type</th><th>Name</th><th>Contact</th><th>Service</th><th>Preferred time</th><th>Notes</th><th>Status</th></tr></thead>
                <tbody>
                  {data.leads.map((l) => (
                    <tr key={l.id}>
                      <td>{when(l.createdAt)}</td><td><span className="mv-pill">{l.leadType}</span></td><td>{l.name || '—'}</td><td>{l.contact || '—'}</td><td>{l.service || '—'}</td><td>{l.preferredTime || '—'}</td><td className="mv-notes">{l.notes || '—'}</td>
                      <td><select className={`mv-status s-${l.status}`} value={l.status} onChange={(e) => void setStatus(l.id, e.target.value)} aria-label="Lead status">{STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}</select></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        {tab === 'conversations' && (
          <div className="mv-convs">
            {data.conversations.length === 0 && <div className="mv-card mv-empty">No conversations yet.</div>}
            {data.conversations.map((c) => {
              const first = c.messages.find((m) => m.role === 'user')?.content ?? '(no messages)'
              const isOpen = open === c.id
              return (
                <div key={c.id} className="mv-card mv-conv">
                  <button type="button" className="mv-conv-head" onClick={() => setOpen(isOpen ? null : c.id)} aria-expanded={isOpen}>
                    <span className="mv-conv-title">{first.slice(0, 90)}</span>
                    <span className="mv-conv-meta"><span className={`mv-channel ${c.channel === 'voice' ? 'is-voice' : ''}`}>{c.channel === 'voice' ? '📞 Voice Call' : c.channel === 'widget' ? 'Widget Chat' : 'Web Chat'}</span> · {when(c.updatedAt)} · {c.messages.length} messages {c.handoff && <span className="mv-handoff">Passed to the team</span>}</span>
                  </button>
                  {isOpen && (
                    <div className="mv-conv-body">
                      {c.messages.map((m) => (
                        <div key={m.id} className={`mv-msg ${m.role === 'user' ? 'user' : 'agent'}`}>
                          <p>{m.content}</p>
                          {m.role === 'assistant' && (
                            <div className="mv-meta">
                              {m.citations.length ? m.citations.map((x) => <span key={x.id} className="mv-cite" title={x.snippet}>Source: {x.title}</span>) : !m.handoff && <span className="mv-nocite">No cited source</span>}
                              {m.handoff && <span className="mv-handoff">Passed to the team</span>}
                              {m.latencyMs != null && <span className="mv-lat">{(m.latencyMs / 1000).toFixed(1)}s</span>}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </main>
    </div>
  )
}
