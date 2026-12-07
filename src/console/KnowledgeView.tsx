import { useMemo, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { answerKnowledge, brandName, indexFor, type RagAnswer, type RagHit } from '../lib/rag/answer.ts'
import { samplePrompts } from '../lib/rag/corpus.ts'
import { brand, tenants } from './engine'

const SOURCE: Record<RagHit['source'], string> = {
  faq: 'FAQ',
  policy: 'Policy',
  hours: 'Hours',
  service: 'Service',
  pricing: 'Price',
  location: 'Address',
  emergency: 'Emergency',
  about: 'About',
  after_hours: 'After hours',
}

function fmt(n: number): string {
  return n.toFixed(3)
}

function decisionChip(a: RagAnswer): { cls: string; label: string } {
  if (a.decision === 'answer') return { cls: 'acc', label: 'From the notes' }
  if (a.decision === 'handoff_booking') return { cls: 'warn', label: 'Not booked' }
  if (a.decision === 'refuse') return { cls: 'warn', label: 'Not in the notes' }
  return { cls: '', label: 'Ask a question' }
}

export function KnowledgeView({ tenantId }: { tenantId: string }) {
  const tenant = tenants.get(tenantId)
  const [draft, setDraft] = useState('')
  const [asked, setAsked] = useState<string | null>(null)
  const [result, setResult] = useState<RagAnswer | null>(null)
  const [prev, setPrev] = useState(tenantId)
  if (prev !== tenantId) {
    setPrev(tenantId)
    setDraft('')
    setAsked(null)
    setResult(null)
  }
  const index = useMemo(() => (tenant ? indexFor(tenant) : null), [tenant])
  if (!tenant || !index) return null
  const name = brand(tenant)
  const prompts = samplePrompts(tenant)

  function ask(q: string) {
    const text = q.trim()
    if (!text || !index) return
    setAsked(text)
    setDraft(text)
    setResult(answerKnowledge(index, text))
  }
  function onSubmit(e: FormEvent) {
    e.preventDefault()
    ask(draft)
  }

  const chip = result ? decisionChip(result) : null
  const unused = result ? result.considered.filter((c) => !c.used && (c.passes || c.bm25 > 0)).slice(0, 2) : []

  return (
    <div className="ask">
      <section className="qlist" aria-label="Sample questions">
        <div className="th">Sample questions</div>
        {prompts.map((p) => (
          <button key={p.question} type="button" className="case" aria-pressed={asked === p.question} onClick={() => ask(p.question)}>
            <b>{p.label}</b>
          </button>
        ))}
        <p className="qnote">{index.docs.length} notes · {index.chunks.length} chunks · this business only</p>
      </section>
      <section className="answer" aria-label="Answer">
        <div className="eng-strip">
          <span>Offline. Local BM25 and feature-hashing vectors. No API key.</span>
          <Link to={`/app/${tenantId}/engineering`}>Retrieval eval</Link>
        </div>
        <form className="cmdbox ask-box" onSubmit={onSubmit}>
          <label htmlFor="rag-q" className="p">ask ›</label>
          <input id="rag-q" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={`Ask ${name} about hours, prices, or policies`} maxLength={500} autoComplete="off" />
          <button type="submit" className="btn pri" disabled={!draft.trim()}>Ask</button>
        </form>
        <p className="qnote">Answers use only {name}&apos;s notes. If nothing relevant is on file, the receptionist says so. Bookings stay in the existing reservation system.</p>
        <div aria-live="polite">
          {!result || !chip ? (
            <div className="empty" style={{ marginTop: 24 }}>
              <h2>Ask {brandName(tenant.name)}</h2>
              <p>Choose a sample question, or type one. Each answer shows the note it came from and the retrieval scores.</p>
            </div>
          ) : (
            <div className="rag-out">
              <div className="tags" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <span className={`chip ${chip.cls}`}>{chip.label}</span>
                <span className="chip">Offline extractive</span>
                <span className="chip">{result.ms} ms</span>
              </div>
              <p className="rag-text">{result.text}</p>
              {result.citations.length > 0 && (
                <div>
                  <div className="th">Cited sources</div>
                  <div className="cites">
                    {result.citations.map((c) => <Cite key={c.id} hit={c} />)}
                  </div>
                </div>
              )}
              {result.citations.length === 0 && result.decision !== 'empty' && (
                <p className="qnote">No note cleared the relevance threshold, so nothing was quoted.</p>
              )}
              {unused.length > 0 && (
                <div>
                  <div className="th">Also retrieved, not quoted</div>
                  <div className="cites">
                    {unused.map((c) => <Cite key={c.id} hit={c} muted />)}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  )
}

function Cite({ hit, muted }: { hit: RagHit; muted?: boolean }) {
  return (
    <article className={`cite${muted ? ' mute' : ''}`}>
      <div className="top">
        <span className="chip">{SOURCE[hit.source]}</span>
        <b>{hit.title}</b>
        <span className="mono">{hit.id}</span>
      </div>
      <p>{hit.text}</p>
      <div className="scores">
        <span>BM25 {fmt(hit.bm25)}</span>
        <span>cosine {fmt(hit.cosine)}</span>
        <span>fused {fmt(hit.fused)}</span>
        <span>coverage {fmt(hit.coverage)}</span>
        <span>{hit.passes ? 'above threshold' : 'below threshold'}</span>
      </div>
    </article>
  )
}
