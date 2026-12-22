import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import {
  BookOpen, Check, Code2, Copy, Download, ExternalLink, Eye, EyeOff, Globe, Inbox, LayoutDashboard,
  Menu, MessageSquare, Mic, PhoneCall, Plus, RefreshCw, Search, Settings, Trash2, UserCheck, Users, X, Zap,
} from 'lucide-react'
import './mvp.css'
import './owner.css'

interface Citation { id: string; title: string; snippet: string; sourceType?: string }
interface Lead { id: string; conversationId?: string | null; name: string; contact: string; service: string; preferredTime: string; notes: string; leadType: string; status: string; createdAt: string }
interface Message { id: string; role: string; content: string; citations: Citation[]; handoff: boolean; latencyMs: number | null; createdAt: string }
interface Conversation { id: string; channel: string; createdAt: string; updatedAt: string; handoff: boolean; messages: Message[] }
interface Service { name: string; price?: string; duration?: string }
interface Knowledge { id: string; title: string; sourceType: string; content: string; createdAt: string }
interface DayPoint { date: string; label: string; conversations: number; voiceCalls: number; leads: number }
interface Tenant { slug: string; name: string; vertical: string; timezone: string; hours: string; services: Service[]; bookingUrl: string | null; createdAt?: string }
interface OwnerData {
  tenant: Tenant
  analytics: {
    conversations: number; messages: number; leads: number; bookings: number; handoffs: number; groundedReplies: number; groundedRate: number
    newLeads: number; p50LatencyMs: number | null; voiceCalls?: number; totalConversations?: number; webChats?: number
    dailySeries?: DayPoint[]; leadStatusCounts?: Record<string, number>; channelBreakdown?: { voice: number; web: number; widget: number }
  }
  leads: Lead[]
  conversations: Conversation[]
  knowledge?: Knowledge[]
}

type View = 'overview' | 'leads' | 'inbox' | 'knowledge' | 'deploy'
const VIEWS: Array<{ id: View; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'leads', label: 'Leads & Bookings', icon: Inbox },
  { id: 'inbox', label: 'Calls & Chats', icon: MessageSquare },
  { id: 'knowledge', label: 'Knowledge & Settings', icon: Settings },
  { id: 'deploy', label: 'Deploy & Embed', icon: Code2 },
]
const STATUSES = ['new', 'contacted', 'booked', 'closed']
const STATUS_LABEL: Record<string, string> = { new: 'New', contacted: 'Contacted', booked: 'Booked', closed: 'Closed' }

function csvCell(v: unknown): string {
  const s = String(v ?? '')
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
}
const when = (iso: string) => { try { return new Date(iso).toLocaleString(undefined, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) } catch { return iso } }
const timeOnly = (iso: string) => { try { return new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) } catch { return '' } }
const rel = (iso: string) => {
  const d = Date.now() - new Date(iso).getTime()
  if (!Number.isFinite(d)) return ''
  const m = Math.round(d / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return m + 'm ago'
  const h = Math.round(m / 60)
  if (h < 24) return h + 'h ago'
  const days = Math.round(h / 24)
  return days < 7 ? days + 'd ago' : when(iso)
}
const ms = (n: number | null | undefined) => (n == null ? '—' : n < 1000 ? n + ' ms' : (n / 1000).toFixed(1) + ' s')
const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s)

type ChannelKind = 'voice' | 'widget' | 'web'
const channelKind = (c: string): ChannelKind => (c === 'voice' ? 'voice' : c === 'widget' ? 'widget' : 'web')
const CHANNEL_LABEL: Record<ChannelKind, string> = { voice: 'Voice Call', widget: 'Widget', web: 'Web Chat' }
function ChannelBadge({ channel }: { channel: string }) {
  const k = channelKind(channel)
  const Icon = k === 'voice' ? PhoneCall : k === 'widget' ? Code2 : Globe
  return <span className={'od-badge od-ch-' + k}><Icon size={12} /> {CHANNEL_LABEL[k]}</span>
}

const servicesToText = (s: Service[]) => s.map((x) => [x.name, x.price, x.duration].filter(Boolean).join(' | ')).join('\n')

function viewFromHash(): View {
  const h = window.location.hash.replace('#', '') as View
  return VIEWS.some((v) => v.id === h) ? h : 'overview'
}

export default function OwnerPage() {
  const { slug = '' } = useParams()
  const [params] = useSearchParams()
  const token = params.get('token') ?? ''
  const [data, setData] = useState<OwnerData | null>(null)
  const [error, setError] = useState('')
  const [view, setViewState] = useState<View>(() => viewFromHash())
  const [loading, setLoading] = useState(false)
  const [menu, setMenu] = useState(false)
  const [toast, setToast] = useState<{ text: string; kind: 'ok' | 'err' } | null>(null)
  const [selectedConv, setSelectedConv] = useState<string | null>(null)
  const [inboxFilter, setInboxFilter] = useState<string>('all')

  const setView = (v: View) => { setViewState(v); setMenu(false); try { history.replaceState(null, '', window.location.pathname + window.location.search + '#' + v) } catch { /* ignore */ } }
  useEffect(() => { const f = () => setViewState(viewFromHash()); window.addEventListener('hashchange', f); return () => window.removeEventListener('hashchange', f) }, [])
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 3200); return () => clearTimeout(t) }, [toast])
  const notify = (text: string, kind: 'ok' | 'err' = 'ok') => setToast({ text, kind })

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const r = await fetch('/api/mvp?action=owner&slug=' + encodeURIComponent(slug) + '&token=' + encodeURIComponent(token))
      const j = await r.json().catch(() => ({}))
      if (!r.ok || !j.ok) { setError(r.status === 401 ? 'This owner link is invalid or missing its token.' : j.message || 'Could not load the dashboard.'); return }
      setError('')
      setData(j as OwnerData)
    } catch { setError('Network error. Please try again.') } finally { setLoading(false) }
  }, [slug, token])

  useEffect(() => { void load() }, [load])

  const api = async (action: string, body: Record<string, unknown>) => {
    const r = await fetch('/api/mvp?action=' + action, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ slug, token, ...body }) })
    const j = await r.json().catch(() => ({}))
    return { ok: r.ok && j.ok, status: r.status, j }
  }

  async function setStatus(leadId: string, status: string) {
    const prev = data?.leads.find((l) => l.id === leadId)?.status
    setData((d) => (d ? { ...d, leads: d.leads.map((l) => (l.id === leadId ? { ...l, status } : l)) } : d))
    const { ok } = await api('lead-status', { leadId, status })
    if (ok) { notify('Lead marked as ' + (STATUS_LABEL[status] ?? status)); void load() }
    else { setData((d) => (d && prev ? { ...d, leads: d.leads.map((l) => (l.id === leadId ? { ...l, status: prev } : l)) } : d)); notify('Could not update the lead status.', 'err') }
  }

  function exportCsv(rows: Lead[]) {
    const head = ['created_at', 'type', 'status', 'name', 'contact', 'service', 'preferred_time', 'notes']
    const lines = rows.map((l) => [l.createdAt, l.leadType, l.status, l.name, l.contact, l.service, l.preferredTime, l.notes].map(csvCell).join(','))
    const blob = new Blob([[head.join(','), ...lines].join('\n')], { type: 'text/csv;charset=utf-8' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = slug + '-leads.csv'
    a.click()
    URL.revokeObjectURL(a.href)
  }

  const openTranscript = (id: string) => { setSelectedConv(id); setInboxFilter('all'); setView('inbox') }

  if (error) return <div className="mv mv-center"><div className="mv-card"><h1 className="mv-h2">Owner dashboard</h1><p className="mv-lead">{error}</p><Link className="mv-btn mv-btn-ghost" to="/onboard">Create a receptionist</Link></div></div>
  if (!data) return <div className="mv mv-center"><p className="mv-lead">Loading dashboard…</p></div>

  const total = data.analytics.totalConversations ?? data.conversations.length
  const voice = data.analytics.voiceCalls ?? data.conversations.filter((c) => c.channel === 'voice').length
  const counts: Record<View, number | null> = { overview: null, leads: data.leads.length, inbox: data.conversations.length, knowledge: data.knowledge?.length ?? null, deploy: null }

  return (
    <div className="od">
      <aside className="od-side" data-open={menu} aria-label="Dashboard navigation">
        <div className="od-side-brand">
          <span className="od-logo">{data.tenant.name.slice(0, 1).toUpperCase()}</span>
          <div><strong>{data.tenant.name}</strong><small>Receptionist dashboard</small></div>
          <button type="button" className="od-icon od-side-close" onClick={() => setMenu(false)} aria-label="Close menu"><X size={18} /></button>
        </div>
        <nav className="od-nav">
          <span className="od-nav-label">Workspace</span>
          {VIEWS.map((v) => {
            const Icon = v.icon
            return (
              <button key={v.id} type="button" className="od-nav-item" aria-current={view === v.id ? 'page' : undefined} onClick={() => setView(v.id)} data-view={v.id}>
                <Icon size={17} /><span>{v.label}</span>
                {counts[v.id] != null && <em>{counts[v.id]}</em>}
                {v.id === 'leads' && data.analytics.newLeads > 0 && <i className="od-dot-new" title={data.analytics.newLeads + ' new'} />}
              </button>
            )
          })}
        </nav>
        <div className="od-side-foot">
          <a href={'/r/' + slug} target="_blank" rel="noreferrer"><ExternalLink size={14} /> Open live receptionist</a>
          <small>AI Receptionist · Owner console</small>
        </div>
      </aside>
      {menu && <button type="button" className="od-backdrop" aria-label="Close menu" onClick={() => setMenu(false)} />}

      <div className="od-body">
        <header className="od-top">
          <button type="button" className="od-icon od-burger" onClick={() => setMenu(true)} aria-label="Open menu"><Menu size={19} /></button>
          <div className="od-top-title">
            <h1>{VIEWS.find((v) => v.id === view)?.label}</h1>
            <span className="od-biz">{data.tenant.name}</span>
            <span className="od-pill">{cap(data.tenant.vertical)}</span>
            <span className="od-live"><i /> Live</span>
          </div>
          <div className="od-top-actions">
            <button type="button" className="od-btn" onClick={() => void load()} disabled={loading} aria-label="Refresh"><RefreshCw size={15} className={loading ? 'od-spin' : ''} /> <span className="od-hide-sm">Refresh</span></button>
            <Link className="od-btn" to="/dashboard"><LayoutDashboard size={15} /> <span className="od-hide-sm">Master Dashboard</span></Link>
            <a className="od-btn od-btn-primary" href={'/r/' + slug} target="_blank" rel="noreferrer"><ExternalLink size={15} /> <span className="od-hide-sm">Open Receptionist</span></a>
          </div>
        </header>

        <main className="od-main">
          {view === 'overview' && <Overview data={data} total={total} voice={voice} setView={setView} openTranscript={openTranscript} />}
          {view === 'leads' && <LeadsView data={data} setStatus={setStatus} exportCsv={exportCsv} openTranscript={openTranscript} />}
          {view === 'inbox' && <InboxView data={data} selected={selectedConv} setSelected={setSelectedConv} filter={inboxFilter} setFilter={setInboxFilter} />}
          {view === 'knowledge' && <KnowledgeView data={data} api={api} reload={load} notify={notify} />}
          {view === 'deploy' && <DeployView slug={slug} token={token} notify={notify} />}
        </main>
      </div>
      {toast && <div className={'od-toast' + (toast.kind === 'err' ? ' is-err' : '')} role="status">{toast.kind === 'ok' ? <Check size={15} /> : <X size={15} />} {toast.text}</div>}
    </div>
  )
}

// ---------------- Overview ----------------
function Kpi({ icon: Icon, label, value, sub, badge, tone }: { icon: typeof Users; label: string; value: string | number; sub?: string; badge?: string; tone: string }) {
  return (
    <div className="od-card od-kpi">
      <div className="od-kpi-head"><span className={'od-kpi-icon t-' + tone}><Icon size={16} /></span><span className="od-kpi-label">{label}</span>{badge && <span className="od-kpi-badge">{badge}</span>}</div>
      <strong className="od-kpi-value">{value}</strong>
      {sub && <small className="od-kpi-sub">{sub}</small>}
    </div>
  )
}

function Overview({ data, total, voice, setView, openTranscript }: { data: OwnerData; total: number; voice: number; setView: (v: View) => void; openTranscript: (id: string) => void }) {
  const a = data.analytics
  const chats = Math.max(0, total - voice)
  const cb = a.channelBreakdown ?? { voice, web: data.conversations.filter((c) => channelKind(c.channel) === 'web').length, widget: data.conversations.filter((c) => c.channel === 'widget').length }
  const lsc = a.leadStatusCounts ?? Object.fromEntries(STATUSES.map((s) => [s, data.leads.filter((l) => l.status === s).length]))
  const series = a.dailySeries ?? []
  return (
    <div className="od-stack">
      <section className="od-kpis" aria-label="Key metrics">
        <Kpi icon={MessageSquare} label="Total Conversations" value={total} sub={voice + ' voice calls · ' + chats + ' chats'} tone="indigo" />
        <Kpi icon={Inbox} label="Leads & Bookings" value={a.leads} sub={a.bookings + ' booking requests'} badge={a.newLeads > 0 ? a.newLeads + ' new' : undefined} tone="emerald" />
        <Kpi icon={BookOpen} label="Grounded Answer Rate" value={a.groundedRate + '%'} sub={a.groundedReplies + ' replies cited a source'} tone="sky" />
        <Kpi icon={UserCheck} label="Handoffs" value={a.handoffs} sub="Passed to your team" tone="amber" />
        <Kpi icon={Zap} label="Median Reply Speed" value={ms(a.p50LatencyMs)} sub="Half of replies are faster" tone="violet" />
      </section>

      <section className="od-grid-2">
        <div className="od-card">
          <div className="od-card-head"><div><h2>7-Day Activity</h2><p>Conversations, voice calls and leads per day</p></div>
            <div className="od-legend"><span><i className="c-conv" />Conversations</span><span><i className="c-voice" />Voice calls</span><span><i className="c-lead" />Leads</span></div></div>
          <ActivityChart series={series} />
        </div>
        <div className="od-card">
          <div className="od-card-head"><div><h2>Channel Split & Lead Pipeline</h2><p>Where conversations come from and how leads progress</p></div></div>
          <ChannelSplit cb={cb} />
          <LeadFunnel counts={lsc} total={a.leads} />
        </div>
      </section>

      <section className="od-grid-2">
        <div className="od-card od-card-flush">
          <div className="od-card-head od-pad"><div><h2>Recent Leads</h2><p>Latest booking and callback requests</p></div><button type="button" className="od-link" onClick={() => setView('leads')}>View all →</button></div>
          {data.leads.length === 0 ? <p className="od-empty od-pad">No leads yet. Booking and callback requests will appear here.</p> : (
            <ul className="od-list">
              {data.leads.slice(0, 5).map((l) => (
                <li key={l.id}>
                  <span className="od-avatar">{(l.name || l.contact || '?').slice(0, 1).toUpperCase()}</span>
                  <div className="od-list-main"><strong>{l.name || 'Unnamed visitor'}</strong><small>{l.contact || '—'}{l.service ? ' · ' + l.service : ''}{l.preferredTime ? ' · ' + l.preferredTime : ''}</small></div>
                  <span className={'od-type t-' + l.leadType}>{cap(l.leadType)}</span>
                  <span className={'od-status s-' + l.status}>{STATUS_LABEL[l.status] ?? l.status}</span>
                  <small className="od-muted od-hide-sm">{rel(l.createdAt)}</small>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="od-card od-card-flush">
          <div className="od-card-head od-pad"><div><h2>Recent Calls & Chats</h2><p>Latest conversations with your receptionist</p></div><button type="button" className="od-link" onClick={() => setView('inbox')}>View all →</button></div>
          {data.conversations.length === 0 ? <p className="od-empty od-pad">No conversations yet.</p> : (
            <ul className="od-list">
              {data.conversations.slice(0, 5).map((c) => {
                const first = c.messages.find((m) => m.role === 'user')
                return (
                  <li key={c.id}>
                    <div className="od-list-main"><strong>{first ? first.content : 'No messages'}</strong><small>{c.messages.length} messages · {rel(c.updatedAt)}</small></div>
                    <ChannelBadge channel={c.channel} />
                    {c.handoff && <span className="od-handoff">Handoff</span>}
                    <button type="button" className="od-link" onClick={() => openTranscript(c.id)}>Open transcript</button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </section>
    </div>
  )
}

function ActivityChart({ series }: { series: DayPoint[] }) {
  const [hover, setHover] = useState<number | null>(null)
  const W = 640, H = 250, L = 34, R = 10, T = 14, B = 34
  const iw = W - L - R, ih = H - T - B
  const maxRaw = Math.max(1, ...series.flatMap((d) => [d.conversations, d.voiceCalls, d.leads]))
  const step = maxRaw <= 5 ? 1 : maxRaw <= 10 ? 2 : Math.ceil(maxRaw / 5)
  const max = Math.ceil(maxRaw / step) * step
  const ticks: number[] = []
  for (let v = 0; v <= max; v += step) ticks.push(v)
  const y = (v: number) => T + ih - (v / max) * ih
  const groupW = series.length ? iw / series.length : iw
  const bw = Math.min(16, groupW / 4.2)
  const colors = { conversations: '#4f46e5', voiceCalls: '#0ea5e9', leads: '#10b981' }
  if (!series.length) return <p className="od-empty">No activity data yet.</p>
  return (
    <div className="od-chart">
      <svg viewBox={'0 0 ' + W + ' ' + H} role="img" aria-label="7-day activity chart" onMouseLeave={() => setHover(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} className="od-grid" />
            <text x={L - 8} y={y(t) + 4} textAnchor="end" className="od-axis">{t}</text>
          </g>
        ))}
        {series.map((d, i) => {
          const cx = L + groupW * i + groupW / 2
          const vals: Array<[keyof typeof colors, number]> = [['conversations', d.conversations], ['voiceCalls', d.voiceCalls], ['leads', d.leads]]
          return (
            <g key={d.date} onMouseEnter={() => setHover(i)}>
              <rect x={L + groupW * i} y={T} width={groupW} height={ih} fill={hover === i ? 'rgba(79,70,229,.06)' : 'transparent'} />
              {vals.map(([k, v], j) => {
                const x = cx + (j - 1) * (bw + 3) - bw / 2
                const h = Math.max(0, T + ih - y(v))
                return <rect key={k} x={x} y={y(v)} width={bw} height={h} rx={Math.min(3, h / 2)} fill={colors[k]} />
              })}
              <text x={cx} y={H - 16} textAnchor="middle" className="od-axis od-axis-day">{d.label}</text>
              <text x={cx} y={H - 4} textAnchor="middle" className="od-axis od-axis-date">{d.date.slice(8)}</text>
            </g>
          )
        })}
      </svg>
      {hover != null && series[hover] && (
        <div className="od-tip" style={{ left: ((L + groupW * hover + groupW / 2) / W) * 100 + '%' }}>
          <strong>{series[hover].label} · {series[hover].date}</strong>
          <span><i className="c-conv" />Conversations <b>{series[hover].conversations}</b></span>
          <span><i className="c-voice" />Voice calls <b>{series[hover].voiceCalls}</b></span>
          <span><i className="c-lead" />Leads <b>{series[hover].leads}</b></span>
        </div>
      )}
    </div>
  )
}

function ChannelSplit({ cb }: { cb: { voice: number; web: number; widget: number } }) {
  const total = cb.voice + cb.web + cb.widget
  const pct = (n: number) => (total ? Math.round((n / total) * 100) : 0)
  const rows: Array<[ChannelKind, number]> = [['voice', cb.voice], ['web', cb.web], ['widget', cb.widget]]
  return (
    <div className="od-split">
      <div className="od-sub-head"><span>Channel split</span><small>{total} conversations</small></div>
      <div className="od-stackbar" role="img" aria-label="Channel split">
        {total === 0 ? <i style={{ width: '100%', background: '#e2e8f0' }} /> : rows.map(([k, n]) => n > 0 && <i key={k} className={'c-' + k} style={{ width: pct(n) + '%' }} title={CHANNEL_LABEL[k] + ': ' + n} />)}
      </div>
      <div className="od-split-rows">
        {rows.map(([k, n]) => (
          <div key={k}><span className="od-split-name"><i className={'c-' + k} />{CHANNEL_LABEL[k]}</span><b>{n}</b><small>{pct(n)}%</small></div>
        ))}
      </div>
    </div>
  )
}

function LeadFunnel({ counts, total }: { counts: Record<string, number>; total: number }) {
  const max = Math.max(1, ...STATUSES.map((s) => counts[s] ?? 0))
  return (
    <div className="od-funnel">
      <div className="od-sub-head"><span>Lead pipeline</span><small>{total} leads</small></div>
      <div className="od-funnel-steps">
        {STATUSES.map((s, i) => (
          <div key={s} className="od-funnel-step">
            <div className="od-funnel-label"><span>{STATUS_LABEL[s]}</span>{i < STATUSES.length - 1 && <em>→</em>}</div>
            <div className="od-funnel-track"><i className={'s-' + s} style={{ width: ((counts[s] ?? 0) / max) * 100 + '%' }} /></div>
            <b>{counts[s] ?? 0}</b>
          </div>
        ))}
      </div>
    </div>
  )
}

// ---------------- Leads & Bookings ----------------
function LeadsView({ data, setStatus, exportCsv, openTranscript }: { data: OwnerData; setStatus: (id: string, s: string) => Promise<void>; exportCsv: (rows: Lead[]) => void; openTranscript: (id: string) => void }) {
  const [q, setQ] = useState('')
  const [status, setF] = useState('all')
  const counts = useMemo(() => Object.fromEntries(STATUSES.map((s) => [s, data.leads.filter((l) => l.status === s).length])), [data.leads])
  const rows = data.leads.filter((l) => (status === 'all' || l.status === status) && (!q || [l.name, l.contact, l.service, l.preferredTime, l.notes, l.leadType].join(' ').toLowerCase().includes(q.toLowerCase())))
  return (
    <div className="od-stack">
      <div className="od-toolbar">
        <label className="od-search"><Search size={15} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, contact, service…" aria-label="Search leads" /></label>
        <div className="od-filters" role="group" aria-label="Filter by status">
          {['all', ...STATUSES].map((s) => (
            <button key={s} type="button" className="od-filter" aria-pressed={status === s} onClick={() => setF(s)}>{s === 'all' ? 'All' : STATUS_LABEL[s]}<em>{s === 'all' ? data.leads.length : counts[s]}</em></button>
          ))}
        </div>
        <button type="button" className="od-btn od-toolbar-end" onClick={() => exportCsv(rows)} disabled={!rows.length}><Download size={15} /> Export CSV</button>
      </div>
      <div className="od-card od-card-flush">
        {rows.length === 0 ? <p className="od-empty od-pad">{data.leads.length ? 'No leads match this filter.' : 'No leads yet. Booking and callback requests from your receptionist will appear here.'}</p> : (
          <div className="od-tablewrap">
            <table className="od-table">
              <thead><tr><th>Name</th><th>Contact</th><th>Type</th><th>Service & preferred time</th><th>Notes</th><th>Created</th><th>Status</th></tr></thead>
              <tbody>
                {rows.map((l) => (
                  <tr key={l.id}>
                    <td><div className="od-namecell"><span className="od-avatar">{(l.name || l.contact || '?').slice(0, 1).toUpperCase()}</span><strong>{l.name || '—'}</strong></div></td>
                    <td>{l.contact || '—'}</td>
                    <td><span className={'od-type t-' + l.leadType}>{l.leadType === 'question' ? 'Lead' : cap(l.leadType)}</span></td>
                    <td><div className="od-twoline"><span>{l.service || '—'}</span><small>{l.preferredTime || 'No time given'}</small></div></td>
                    <td className="od-notes" title={l.notes}>{l.notes || '—'}</td>
                    <td className="od-nowrap">{when(l.createdAt)}</td>
                    <td>
                      <div className="od-statuscell">
                        <select className={'od-select s-' + l.status} value={l.status} onChange={(e) => void setStatus(l.id, e.target.value)} aria-label="Lead status">
                          {STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
                        </select>
                        {l.conversationId && data.conversations.some((c) => c.id === l.conversationId) && <button type="button" className="od-link" onClick={() => openTranscript(l.conversationId!)}>Transcript</button>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}

// ---------------- Calls & Chats ----------------
function InboxView({ data, selected, setSelected, filter, setFilter }: { data: OwnerData; selected: string | null; setSelected: (id: string | null) => void; filter: string; setFilter: (f: string) => void }) {
  const [q, setQ] = useState('')
  const list = data.conversations.filter((c) => {
    const k = channelKind(c.channel)
    if (filter === 'voice' && k !== 'voice') return false
    if (filter === 'web' && k !== 'web') return false
    if (filter === 'widget' && k !== 'widget') return false
    if (filter === 'handoff' && !c.handoff) return false
    if (q && !c.messages.some((m) => m.content.toLowerCase().includes(q.toLowerCase()))) return false
    return true
  })
  const current = data.conversations.find((c) => c.id === selected) ?? data.conversations[0] ?? null
  const filters: Array<[string, string]> = [['all', 'All'], ['voice', 'Voice Call'], ['web', 'Web Chat'], ['widget', 'Widget'], ['handoff', 'Handoffs only']]
  return (
    <div className="od-card od-inbox">
      <div className="od-inbox-list">
        <div className="od-inbox-tools">
          <label className="od-search"><Search size={15} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search transcripts…" aria-label="Search conversations" /></label>
          <div className="od-filters od-filters-wrap" role="group" aria-label="Filter conversations">
            {filters.map(([id, label]) => <button key={id} type="button" className="od-filter" aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}</button>)}
          </div>
        </div>
        <ul className="od-convlist">
          {list.length === 0 && <li className="od-empty od-pad">{data.conversations.length ? 'No conversations match.' : 'No conversations yet.'}</li>}
          {list.map((c) => {
            const first = c.messages.find((m) => m.role === 'user')
            return (
              <li key={c.id}>
                <button type="button" className="od-convitem" aria-current={current?.id === c.id ? 'true' : undefined} onClick={() => setSelected(c.id)}>
                  <div className="od-convitem-top"><ChannelBadge channel={c.channel} /><small>{rel(c.updatedAt)}</small></div>
                  <p>{first ? first.content : 'No visitor message'}</p>
                  <div className="od-convitem-bot"><small>{c.messages.length} messages</small>{c.handoff && <span className="od-handoff">Passed to team</span>}</div>
                </button>
              </li>
            )
          })}
        </ul>
      </div>
      <div className="od-inbox-detail">
        {!current ? <div className="od-empty od-detail-empty"><MessageSquare size={28} /><p>Select a conversation to read its transcript.</p></div> : (
          <>
            <div className="od-detail-head">
              <div><strong>{channelKind(current.channel) === 'voice' ? 'Voice call' : 'Conversation'}</strong><small>Started {when(current.createdAt)} · {current.messages.length} messages</small></div>
              <div className="od-detail-badges"><ChannelBadge channel={current.channel} />{current.handoff && <span className="od-handoff">Passed to team</span>}</div>
            </div>
            <div className="od-thread">
              {current.messages.map((m) => (
                <div key={m.id} className={'od-turn ' + (m.role === 'user' ? 'is-user' : 'is-agent')}>
                  <span className="od-turn-role">{m.role === 'user' ? 'Visitor' : data.tenant.name + ' receptionist'} · {timeOnly(m.createdAt)}</span>
                  <p>{m.content}</p>
                  {m.role !== 'user' && (m.citations.length > 0 || m.handoff || m.latencyMs != null) && (
                    <div className="od-turn-meta">
                      {m.citations.map((ct) => <span key={ct.id} className="od-cite" tabIndex={0} title={ct.snippet}><BookOpen size={11} /> {ct.title}<span className="od-cite-pop" role="tooltip">{ct.snippet}</span></span>)}
                      {m.citations.length === 0 && !m.handoff && <span className="od-nocite">No source cited</span>}
                      {m.handoff && <span className="od-handoff">Passed to team</span>}
                      {m.latencyMs != null && <span className="od-lat">{ms(m.latencyMs)}</span>}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

// ---------------- Knowledge & Settings ----------------
type ApiFn = (action: string, body: Record<string, unknown>) => Promise<{ ok: boolean; status: number; j: Record<string, unknown> }>
const SOURCE_LABEL: Record<string, string> = { profile: 'Profile', hours: 'Hours', services: 'Services', booking: 'Booking', faq: 'FAQ', text: 'Note', pdf: 'PDF' }
const GENERATED = new Set(['profile', 'hours', 'services', 'booking'])

function KnowledgeView({ data, api, reload, notify }: { data: OwnerData; api: ApiFn; reload: () => Promise<void>; notify: (t: string, k?: 'ok' | 'err') => void }) {
  const t = data.tenant
  const [form, setForm] = useState({ name: t.name, vertical: t.vertical, timezone: t.timezone, hours: t.hours, services: servicesToText(t.services), bookingUrl: t.bookingUrl ?? '' })
  const [saving, setSaving] = useState(false)
  const [formErr, setFormErr] = useState<string[]>([])
  const [savedAt, setSavedAt] = useState<string>('')
  const knowledge = data.knowledge ?? []

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true); setFormErr([])
    const { ok, j } = await api('update-tenant', form)
    setSaving(false)
    if (!ok) { const errs = Array.isArray(j.errors) ? (j.errors as string[]) : [String(j.message ?? 'Could not save changes.')]; setFormErr(errs); notify('Could not save changes.', 'err'); return }
    await reload()
    setSavedAt(new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }))
    notify('Saved. Your receptionist now uses the updated details.')
  }

  return (
    <div className="od-grid-2 od-ks">
      <form className="od-card od-form" onSubmit={save}>
        <div className="od-card-head"><div><h2>Business Profile & Hours</h2><p>Changes update what your receptionist tells visitors.</p></div></div>
        <div className="od-form-row">
          <label>Business name<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required minLength={2} /></label>
          <label>Vertical<input value={form.vertical} onChange={(e) => setForm({ ...form, vertical: e.target.value })} placeholder="salon, clinic, hotel…" /></label>
        </div>
        <label>Timezone<input value={form.timezone} onChange={(e) => setForm({ ...form, timezone: e.target.value })} placeholder="Asia/Dubai" /><small>IANA name, e.g. Asia/Dubai or Asia/Karachi</small></label>
        <label>Opening hours<textarea rows={4} value={form.hours} onChange={(e) => setForm({ ...form, hours: e.target.value })} placeholder={'Mon–Fri 9am–6pm\nSat 10am–4pm\nSun closed'} /></label>
        <label>Services & prices<textarea rows={5} value={form.services} onChange={(e) => setForm({ ...form, services: e.target.value })} placeholder="Haircut | AED 120 | 45 min" /><small>One per line: name | price | duration</small></label>
        <label>Existing booking system URL<input value={form.bookingUrl} onChange={(e) => setForm({ ...form, bookingUrl: e.target.value })} placeholder="https://…" /><small>The receptionist sends visitors to this link; it does not replace your booking system.</small></label>
        {formErr.length > 0 && <ul className="od-errors">{formErr.map((e) => <li key={e}>{e}</li>)}</ul>}
        <div className="od-form-actions">
          <button type="submit" className="od-btn od-btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save Changes'}</button>
          {savedAt && <span className="od-saved"><Check size={14} /> Saved at {savedAt}</span>}
        </div>
      </form>
      <KnowledgeCard knowledge={knowledge} api={api} reload={reload} notify={notify} />
    </div>
  )
}

function KnowledgeCard({ knowledge, api, reload, notify }: { knowledge: Knowledge[]; api: ApiFn; reload: () => Promise<void>; notify: (t: string, k?: 'ok' | 'err') => void }) {
  const [openId, setOpenId] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [kind, setKind] = useState<'faq' | 'text' | 'pdf'>('faq')
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [pdf, setPdf] = useState<{ name: string; b64: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [confirmId, setConfirmId] = useState<string | null>(null)

  async function onFile(f: File | undefined) {
    setErr('')
    if (!f) { setPdf(null); return }
    if (f.size > 2 * 1024 * 1024) { setErr('The PDF is larger than 2 MB.'); return }
    const buf = new Uint8Array(await f.arrayBuffer())
    let bin = ''
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000))
    setPdf({ name: f.name, b64: btoa(bin) })
  }

  async function add(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true); setErr('')
    const body: Record<string, unknown> = kind === 'pdf' ? { sourceType: 'pdf', title, pdfBase64: pdf?.b64 ?? '', pdfName: pdf?.name ?? '' } : { sourceType: kind, title, content }
    if (kind === 'pdf' && !pdf) { setErr('Choose a PDF file first.'); setBusy(false); return }
    const { ok, j } = await api('add-knowledge', body)
    setBusy(false)
    if (!ok) { setErr(Array.isArray(j.errors) ? (j.errors as string[]).join(' ') : String(j.message ?? 'Could not add this item.')); return }
    setTitle(''); setContent(''); setPdf(null); setAdding(false)
    await reload()
    notify('Knowledge added. Your receptionist can use it now.')
  }

  async function del(id: string) {
    const { ok } = await api('delete-knowledge', { id })
    setConfirmId(null)
    if (!ok) { notify('Could not delete this item.', 'err'); return }
    await reload()
    notify('Knowledge item deleted.')
  }

  return (
    <div className="od-card od-kb">
      <div className="od-card-head"><div><h2>Knowledge Base</h2><p>{knowledge.length} indexed items · FAQs, notes & PDFs</p></div>
        <button type="button" className="od-btn od-btn-primary" onClick={() => setAdding((v) => !v)}>{adding ? <X size={15} /> : <Plus size={15} />} {adding ? 'Cancel' : 'Add Knowledge / Upload PDF'}</button></div>
      {adding && (
        <form className="od-form od-add" onSubmit={add}>
          <div className="od-seg" role="group" aria-label="Knowledge type">
            {([['faq', 'FAQ'], ['text', 'Text note'], ['pdf', 'Upload PDF']] as Array<['faq' | 'text' | 'pdf', string]>).map(([k, l]) => <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}>{l}</button>)}
          </div>
          <label>{kind === 'faq' ? 'Question' : 'Title (optional)'}<input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={kind === 'faq' ? 'Do you offer parking?' : 'e.g. Loyalty programme'} required={kind === 'faq'} /></label>
          {kind === 'pdf'
            ? <label>PDF file (text PDFs up to 2 MB)<input type="file" accept="application/pdf,.pdf" onChange={(e) => void onFile(e.target.files?.[0])} />{pdf && <small>Selected: {pdf.name}</small>}</label>
            : <label>{kind === 'faq' ? 'Answer' : 'Note'}<textarea rows={4} value={content} onChange={(e) => setContent(e.target.value)} required /></label>}
          {err && <p className="od-errors">{err}</p>}
          <div className="od-form-actions"><button type="submit" className="od-btn od-btn-primary" disabled={busy}>{busy ? 'Adding…' : 'Add to knowledge base'}</button></div>
        </form>
      )}
      <ul className="od-klist">
        {knowledge.length === 0 && <li className="od-empty">No knowledge yet.</li>}
        {knowledge.map((k) => (
          <li key={k.id} className="od-kitem">
            <button type="button" className="od-kitem-head" onClick={() => setOpenId(openId === k.id ? null : k.id)} aria-expanded={openId === k.id}>
              <span className={'od-src s-' + k.sourceType}>{SOURCE_LABEL[k.sourceType] ?? k.sourceType}</span>
              <strong>{k.title}</strong>
              <small>{openId === k.id ? 'Hide' : 'Preview'}</small>
            </button>
            {openId === k.id && <p className="od-kitem-body">{k.content}</p>}
            <div className="od-kitem-actions">
              {GENERATED.has(k.sourceType) && <small className="od-muted">Auto-generated from profile</small>}
              {confirmId === k.id ? (
                <span className="od-confirm">Delete? <button type="button" className="od-link od-danger" onClick={() => void del(k.id)}>Yes, delete</button> <button type="button" className="od-link" onClick={() => setConfirmId(null)}>Cancel</button></span>
              ) : (
                <button type="button" className="od-icon od-del" onClick={() => setConfirmId(k.id)} aria-label={'Delete ' + k.title} title="Delete"><Trash2 size={15} /></button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}

// ---------------- Deploy & Embed ----------------
function CopyBtn({ text, notify, label = 'Copy' }: { text: string; notify: (t: string) => void; label?: string }) {
  const [done, setDone] = useState(false)
  return <button type="button" className="od-btn" onClick={async () => { try { await navigator.clipboard.writeText(text); setDone(true); notify(label === 'Copy' ? 'Copied to clipboard' : label + ' copied'); setTimeout(() => setDone(false), 1800) } catch { notify('Copy failed. Select the text and copy it manually.') } }}>{done ? <Check size={15} /> : <Copy size={15} />} {done ? 'Copied' : 'Copy'}</button>
}

function DeployView({ slug, token, notify }: { slug: string; token: string; notify: (t: string) => void }) {
  const origin = window.location.origin
  const live = origin + '/r/' + slug
  const embed = '<script src="https://agent-receptionist.vercel.app/widget.js" data-tenant="' + slug + '" async></script>'
  const owner = origin + '/owner/' + slug + '?token=' + token
  const masked = origin + '/owner/' + slug + '?token=' + '•'.repeat(Math.min(24, Math.max(8, token.length)))
  const [reveal, setReveal] = useState(false)
  return (
    <div className="od-stack od-deploy">
      <div className="od-card">
        <div className="od-card-head"><div><h2><Globe size={16} /> Live Receptionist URL</h2><p>Share this link with customers, or put it in your Instagram bio, Google profile or WhatsApp.</p></div></div>
        <div className="od-copyrow"><code>{live}</code><CopyBtn text={live} notify={notify} label="Live link" /><a className="od-btn od-btn-primary" href={live} target="_blank" rel="noreferrer"><ExternalLink size={15} /> Open Live</a></div>
        <p className="od-note"><Mic size={14} /> Visitors can tap <b>Call Receptionist</b> on this page to talk to your AI receptionist by voice.</p>
      </div>
      <div className="od-card">
        <div className="od-card-head"><div><h2><Code2 size={16} /> Website Embed</h2><p>Adds a floating chat bubble to your website. It works alongside your existing booking system.</p></div></div>
        <div className="od-copyrow"><code>{embed}</code><CopyBtn text={embed} notify={notify} label="Embed code" /></div>
        <ol className="od-steps">
          <li>Copy the snippet above.</li>
          <li>Paste it just before the closing <code>&lt;/body&gt;</code> tag on your website (or in your site builder's custom code / footer HTML setting).</li>
          <li>Publish. A chat bubble appears at the bottom-right; visitors can chat or start a voice call, and leads land in this dashboard.</li>
        </ol>
      </div>
      <div className="od-card">
        <div className="od-card-head"><div><h2><Eye size={16} /> Private Owner Dashboard Link</h2><p>Anyone with this link can see your leads and edit your receptionist. Keep it private.</p></div></div>
        <div className="od-copyrow"><code data-masked={!reveal}>{reveal ? owner : masked}</code>
          <button type="button" className="od-btn" onClick={() => setReveal((v) => !v)}>{reveal ? <EyeOff size={15} /> : <Eye size={15} />} {reveal ? 'Hide' : 'Reveal'}</button>
          <CopyBtn text={owner} notify={notify} label="Owner link" /></div>
      </div>
    </div>
  )
}
