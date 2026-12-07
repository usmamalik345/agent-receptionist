import { useMemo, useState } from 'react'
import { caseMiss, geminiRagReport, ragReport, ragView, type RagReportCase, type RagViewModel } from './ragFacts.ts'
import { brand, tenants } from './engine'

type Filter = 'all' | 'misses' | 'unanswerable' | 'answerable'

function businessName(id: string): string {
  const t = tenants.get(id)
  return t ? brand(t) : id
}

function outcome(c: RagReportCase): { cls: string; label: string } {
  if (caseMiss(c)) return { cls: 'bad', label: 'Miss' }
  if (c.unanswerable) return { cls: 'acc', label: 'Refused' }
  return { cls: 'acc', label: 'Cited' }
}

function RunCard({ model }: { model: RagViewModel }) {
  const kpis: Array<[string, string, string]> = [
    [model.hitLabel, model.hitValue, 'answerable questions'],
    [model.mrrLabel, model.mrrValue, model.mrrNote],
    [model.citeLabel, model.citeValue, 'expected documents only'],
    [model.refusalLabel, model.refusalValue, 'unanswerable questions'],
  ]
  return (
    <section className="sec" aria-label={model.title}>
      <header><div><h3>{model.title}</h3><p className="mono">{model.sourceFile}</p></div></header>
      <div className="bd">
        <p className="eng-body">{model.measuredLine}</p>
        <p className="eng-body">{model.modelLine}. {model.generatedLine}</p>
        <div className="kpis cols-4" aria-label={`${model.title} metrics`}>
          {kpis.map(([label, value, note]) => (
            <div className="kpi" key={label}><b>{value}</b><span>{label}</span><small>{note}</small></div>
          ))}
        </div>
      </div>
    </section>
  )
}

export function RagReportPanel() {
  const offline = ragView(ragReport, 'evals/reports/rag-latest.json')
  const gemini = ragView(geminiRagReport, 'evals/reports/rag-gemini-latest.json')
  const [filter, setFilter] = useState<Filter>('all')
  const [biz, setBiz] = useState('all')
  const businesses = useMemo(() => [...new Set(ragReport.cases.map((c) => c.business))], [])
  const rows = ragReport.cases.filter((c) => {
    if (biz !== 'all' && c.business !== biz) return false
    if (filter === 'misses') return caseMiss(c)
    if (filter === 'unanswerable') return c.unanswerable
    if (filter === 'answerable') return !c.unanswerable
    return true
  })
  const filters: Array<[Filter, string]> = [
    ['all', 'All'],
    ['answerable', 'Answerable'],
    ['unanswerable', 'Unanswerable'],
    ['misses', 'Misses'],
  ]
  return (
    <section className="rag-block" aria-label="Knowledge retrieval eval">
      <div className="page">
        <div className="grid2 rag-pair">
          <RunCard model={offline} />
          <RunCard model={gemini} />
        </div>
        <section className="note">
          <b>{offline.title}</b>
          <p>{offline.detail}</p>
        </section>
        <section className="note ok">
          <b>{gemini.title}</b>
          <p>{gemini.detail}. {gemini.modelLine}. {gemini.generatedLine}</p>
        </section>
        <p className="eng-body">{offline.what}</p>
        <section className="sec">
          <header><div><h3>Per business, offline extractive</h3><p>Split by tenant file.</p></div></header>
          <div className="bd" style={{ overflowX: 'auto' }}>
            <table className="tbl">
              <thead>
                <tr><th>Business</th><th>Notes</th><th>Chunks</th><th>Hit@k</th><th>MRR</th><th>Citations</th><th>Refusals</th></tr>
              </thead>
              <tbody>
                {ragReport.per_business.map((b) => (
                  <tr key={b.business}>
                    <td>{businessName(b.business)}</td>
                    <td className="mono">{b.documents}</td>
                    <td className="mono">{b.chunks}</td>
                    <td className="mono">{b.hit_at_k.hits}/{b.hit_at_k.n}</td>
                    <td className="mono">{b.mrr === null ? 'n/a' : b.mrr}</td>
                    <td className="mono">{b.citation_correct.correct}/{b.citation_correct.n}</td>
                    <td className="mono">{b.refusal_accuracy.correct}/{b.refusal_accuracy.n}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        <section className="sec">
          <header>
            <div><h3>Offline extractive questions</h3><p>{rows.length} shown</p></div>
          </header>
          <div className="bd">
            <div className="filters" role="group" aria-label="Filter questions">
              {filters.map(([id, label]) => (
                <button key={id} type="button" className="btn" aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}</button>
              ))}
              <button type="button" className="btn" aria-pressed={biz === 'all'} onClick={() => setBiz('all')}>Every business</button>
              {businesses.map((id) => (
                <button key={id} type="button" className="btn" aria-pressed={biz === id} onClick={() => setBiz(id)}>{businessName(id)}</button>
              ))}
            </div>
            {rows.length === 0 ? (
              <p className="eng-body">No questions in this filter.</p>
            ) : (
              <div className="case-scroll">
                <table className="tbl">
                  <thead>
                    <tr><th>Result</th><th>Business</th><th>Question</th><th>Rank</th><th>Cited</th></tr>
                  </thead>
                  <tbody>
                    {rows.map((c) => {
                      const o = outcome(c)
                      return (
                        <tr key={c.id}>
                          <td><span className={`chip ${o.cls}`}>{o.label}</span></td>
                          <td>{businessName(c.business)}</td>
                          <td>{c.question}</td>
                          <td className="mono">{c.rank ?? 'none'}</td>
                          <td className="mono">{c.citedDocIds.length ? c.citedDocIds.join(', ') : 'none'}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      </div>
    </section>
  )
}
