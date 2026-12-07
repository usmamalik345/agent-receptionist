import { engineeringView, latencyReport } from './engineeringFacts'
import { realLatencyReport, realLatencyView } from './realLatency'
import { RagReportPanel } from './RagReportPanel'

export function EngineeringView() {
  const m = engineeringView(latencyReport)
  const real = realLatencyView(realLatencyReport)
  const kpis: Array<[string, string, string]> = [
    [m.casesLabel, m.casesValue, 'scripted regression'],
    [m.turnsLabel, m.turnsValue, 'scripted regression'],
    [m.p50Label, m.p50Value, m.p50Note],
    [m.p95Label, m.p95Value, m.p95Note],
  ]
  return (
    <div className="sb-scroll">
      <div className="kpis cols-4" aria-label="Pipeline benchmark">
        {kpis.map(([label, value, note]) => (
          <div className="kpi" key={label}><b>{value}</b><span>{label}</span><small>{note}</small></div>
        ))}
      </div>
      <div className="page">
        <p className="eng-lead">{m.pageLead}</p>
        <section className={`note${m.mockPipeline ? '' : ' ok'}`} aria-label={m.benchmarkTitle}>
          <b>{m.benchmarkTitle}</b>
          <p>{m.benchmarkDetail}</p>
        </section>
        <div className="grid2">
          <section className="sec">
            <header><div><h3>{m.containerTitle}</h3><p>Image build only. No deploy in this job.</p></div></header>
            <div className="bd"><p className="eng-body">{m.containerBody}</p></div>
          </section>
          <section className="sec">
            <header><div><h3>{m.latencyTitle}</h3><p className="mono">{m.sourceFile}</p></div></header>
            <div className="bd"><p className="eng-body">{m.latencyBody}</p></div>
          </section>
        </div>
        {real.valid && (
          <section className="sec" aria-label={real.title}>
            <header><div><h3>{real.title}</h3><p className="mono">{real.sourceFile}</p></div></header>
            <div className="bd">
              <p className="eng-body">{real.detail}</p>
              <div className="kpis cols-4" aria-label="Real Gemini latency">
                {real.kpis.map(([label, value, note]) => (
                  <div className="kpi" key={label}><b>{value}</b><span>{label}</span><small>{note}</small></div>
                ))}
              </div>
              {real.lines.map((line) => <p className="eng-body" key={line}>{line}</p>)}
            </div>
          </section>
        )}
        <section className="sec">
          <header><div><h3>What the numbers are</h3><p>One committed run. Not a live chart.</p></div></header>
          <div className="bd">
            <p className="eng-body">{m.measuredLine}</p>
            <p className="eng-body">{m.passLine}</p>
            <p className="eng-body">{m.modelLine}</p>
          </div>
        </section>
      </div>
      <RagReportPanel />
    </div>
  )
}
