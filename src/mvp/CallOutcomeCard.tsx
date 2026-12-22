export interface CallOutcome { disposition: string; whisperSummary: string; complianceFlags: string[] }

const SHOW = new Set(['WARM_TRANSFER', 'DNC', 'DISQUALIFIED', 'BOOKED', 'CALLBACK'])
const LABEL: Record<string, string> = {
  WARM_TRANSFER: 'Warm transfer to a human specialist',
  DNC: 'Do-not-call opt-out',
  DISQUALIFIED: 'Disqualified / closed politely',
  BOOKED: 'Consultation booked',
  CALLBACK: 'Callback requested',
}

/** Compact call-center disposition + warm-transfer whisper card shown in chat and voice transcripts. */
export default function CallOutcomeCard({ outcome }: { outcome?: CallOutcome | null }) {
  if (!outcome || !SHOW.has(outcome.disposition)) return null
  const d = outcome.disposition
  return (
    <div className={'mv-outcome o-' + d.toLowerCase()} role="status" aria-label={'Call disposition ' + d}>
      <div className="mv-outcome-head"><span className="mv-outcome-tag">{d}</span><span>{LABEL[d]}</span></div>
      {outcome.whisperSummary && <p className="mv-outcome-whisper"><strong>{d === 'WARM_TRANSFER' ? 'Whisper to agent: ' : 'Call summary: '}</strong>{outcome.whisperSummary}</p>}
      {outcome.complianceFlags?.length > 0 && <div className="mv-outcome-flags">{outcome.complianceFlags.map((f) => <span key={f}>{f}</span>)}</div>}
    </div>
  )
}
