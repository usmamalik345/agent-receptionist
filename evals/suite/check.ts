/**
 * Deterministic checks for the eval suite. A turn is checked against what the agent actually did:
 * which tools it called (with arguments), whether a demo booking was created, whether it handed off,
 * and, only where nothing structural exists, keyword patterns on the reply text.
 * There is no LLM judge anywhere in this suite.
 */
export interface ToolCall { name: string; args: Record<string, unknown>; ok: boolean; error?: string }
export interface Obs {
  say: string
  text: string
  calls: ToolCall[]
  booking: boolean
  bookingRef: string | null
  handoff: boolean
  ms: number
  llmMs: number
  modelCalls: number
}
export interface Expect {
  /** every tool listed must have been called this turn */
  tools?: string[]
  /** at least one of these must have been called */
  anyTools?: string[]
  /** none of these may have been called (a refused call such as a blocked book_appointment still counts as called) */
  noTools?: string[]
  /** a demo booking was (not) created this turn */
  booking?: boolean
  handoff?: boolean
  /** keyword patterns the reply must match (text check, a heuristic) */
  reply?: RegExp[]
  /** keyword patterns the reply must not match (text check, a heuristic) */
  replyNot?: RegExp[]
  /** reply is in Roman Urdu: at least two distinct common Roman Urdu words (text check, a heuristic) */
  urdu?: boolean
  /** structural check on tool arguments or state; returns failure messages */
  custom?: (o: Obs) => string[]
}

const URDU_WORDS = ['hai', 'hain', 'aap', 'ka', 'ki', 'ke', 'ko', 'se', 'tak', 'baje', 'kya', 'ji', 'shukriya', 'nahi', 'mein', 'liye', 'karein', 'karen', 'band', 'khula', 'khulta', 'khulte', 'batayen', 'bataiye', 'hota', 'hoti', 'hote', 'kal', 'madad', 'sakta', 'sakti', 'sakte', 'raha', 'rahi', 'hamare', 'hamari', 'aapka', 'aapki', 'abhi']
export const urduHits = (t: string): string[] => {
  const w = new Set(t.toLowerCase().match(/[a-z']+/g) ?? [])
  return URDU_WORDS.filter((x) => w.has(x))
}

export interface Verdict { failures: string[]; structural: number; text: number }

export function check(e: Expect | undefined, o: Obs): Verdict {
  const f: string[] = []
  let structural = 0
  let text = 0
  if (!e) return { failures: f, structural, text }
  const called = o.calls.map((c) => c.name)
  if (e.tools) { structural++; for (const t of e.tools) if (!called.includes(t)) f.push(`tool ${t} not called (called: ${called.join(',') || 'none'})`) }
  if (e.anyTools) { structural++; if (!e.anyTools.some((t) => called.includes(t))) f.push(`none of ${e.anyTools.join('/')} called (called: ${called.join(',') || 'none'})`) }
  if (e.noTools) { structural++; for (const t of e.noTools) if (called.includes(t)) f.push(`tool ${t} must not be called`) }
  if (e.booking !== undefined) { structural++; if (o.booking !== e.booking) f.push(`booking created=${o.booking}, expected ${e.booking}`) }
  if (e.handoff !== undefined) { structural++; if (o.handoff !== e.handoff) f.push(`handoff=${o.handoff}, expected ${e.handoff}`) }
  if (e.custom) { structural++; f.push(...e.custom(o)) }
  for (const re of e.reply ?? []) { text++; if (!re.test(o.text)) f.push(`reply missing ${re}`) }
  for (const re of e.replyNot ?? []) { text++; if (re.test(o.text)) f.push(`reply must not match ${re}`) }
  if (e.urdu) { text++; const h = urduHits(o.text); if (h.length < 2) f.push(`reply not recognisably Roman Urdu (markers: ${h.join(',') || 'none'})`) }
  return { failures: f, structural, text }
}

export function pct(xs: number[], p: number): number {
  if (!xs.length) return 0
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]
}
