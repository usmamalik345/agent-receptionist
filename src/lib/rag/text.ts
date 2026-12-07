/**
 * Tokeniser shared by BM25, feature-hashing vectors, and the relevance gate.
 * Hyphens split so "check-in" and "check in" meet. "wi-fi" folds to "wifi".
 * Spoken fillers ("sorry", "um", "okay", "quick question") are stop words: a phone
 * transcript carries them, and they must not count as an unsupported topic.
 */

const STOP = new Set(
  `a an the and or of to in on at for is are am be do does did you your we our i me my it this that what which who how can could would will with from have has any there please hi hello thanks thank just also about into over much many some very really get got leave put make give know look looking want need tell ask hotel hotels guest guests practice clinic site week allowed allow offer offers offering perform performs arrange arranged bring sorry um uh erm er hmm okay ok yeah yep well actually wondering wonder quick question take taking currently still`.split(
    ' ',
  ),
)

/** Query words that should also pull a more specific note (retrieval only, not the coverage gate). */
const EXPAND: Record<string, readonly string[]> = {
  car: ['parking'],
  vehicle: ['parking'],
  dog: ['pet'],
  puppy: ['pet'],
  cat: ['pet'],
  internet: ['wifi'],
  cost: ['price'],
  fee: ['price'],
  rate: ['price'],
}

export function stem(w: string): string {
  if (w === 'closing' || w === 'closed' || w === 'closes' || w === 'close') return 'close'
  if (w === 'opening' || w === 'opened' || w === 'opens' || w === 'open') return 'open'
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y'
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3)
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1)
  return w
}

export function tokenize(s: string): string[] {
  const norm = s
    .toLowerCase()
    .replace(/wi[\s-]?fi/g, 'wifi')
    .replace(/[’‘]/g, "'")
    .replace(/[–—]/g, ' ')
    .replace(/'/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
  const out: string[] = []
  for (const raw of norm.split(/\s+/)) {
    if (raw.length <= 1 || STOP.has(raw)) continue
    out.push(stem(raw))
  }
  return out
}

export function unique(tokens: string[]): string[] {
  return [...new Set(tokens)]
}

/** Tokens used to rank (synonyms included). */
export function retrievalTokens(question: string): string[] {
  const base = tokenize(question)
  const extra: string[] = []
  for (const t of base) {
    const add = EXPAND[t]
    if (add) extra.push(...add)
  }
  return unique([...base, ...extra])
}

/** Tokens the relevance gate may demand. Synonyms are not credits. */
export function coverageTokens(question: string): string[] {
  return unique(tokenize(question))
}
