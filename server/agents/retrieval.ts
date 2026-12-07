/**
 * Retrieval agent: the business's OWN config (services, pricing, hours, locations,
 * FAQs, emergency policy) indexed by the shared hybrid RAG in src/lib/rag (BM25 plus
 * 256-dim hashed vectors, relevance / coverage gate). Returns gate-passing passages
 * with source ids (citations), never prose. Pure TS, no embeddings service, no network.
 */
import type { BusinessConfig, DayKey } from '../../src/config/businessTypes.ts'
import type { RagDoc } from '../../src/lib/rag/corpus.ts'
import { RAG } from '../../src/lib/rag/params.ts'
import { buildDocIndex, type DocIndex } from '../../src/lib/rag/retrieve.ts'
import { retrieveForVoice, type VoiceDecision, type VoiceRetrieval } from '../../src/lib/rag/voice.ts'

export interface Passage {
  id: string
  text: string
  /** which config field the passage came from */
  source: 'faq' | 'pricing' | 'service' | 'hours' | 'location' | 'emergency' | 'about' | 'after_hours' | 'policy'
  /** Extra index-only terms (e.g. words from the FAQ's keyword regex); never spoken */
  terms?: string
}
export interface ScoredPassage extends Passage {
  /** fused hybrid score, 0..1 */
  score: number
  /** chunk id inside the note (e.g. faq:0#0), for the trace */
  chunkId?: string
}

const DAY_NAMES: Record<DayKey, string> = {
  mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday',
}
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

/** Index-only synonyms so plain caller wording reaches the hours / address passages. */
const HOURS_TERMS = 'open opening close closing closed hours time times day days today weekday weekend late early'
const LOCATION_TERMS = 'address where based located location find directions practice phone number call ring'

export function buildPassages(biz: BusinessConfig): Passage[] {
  const out: Passage[] = []
  biz.faqs.forEach((f, i) =>
    out.push({ id: `faq:${i}`, source: 'faq', text: `Q: ${f.q} A: ${f.a}`, terms: f.keywords ? regexTerms(f.keywords) : undefined }),
  )
  biz.pricing.forEach((p, i) => out.push({ id: `price:${i}`, source: 'pricing', text: `${p.item}: ${p.price}.` }))
  biz.services.forEach((s, i) =>
    out.push({
      id: `service:${i}`,
      source: 'service',
      text: !s.priceNote ? `${s.name} is offered.` : /^available$/i.test(s.priceNote) ? `${s.name} is available.` : `${s.name}: ${s.priceNote}.`,
    }),
  )
  for (const loc of biz.locations) {
    const days = (Object.keys(DAY_NAMES) as DayKey[]).map((d) => `${DAY_NAMES[d]} ${loc.hours[d]}`).join(', ')
    // Location notes are facts about hours (e.g. "Saturday patients are seen at Uppingham Road"):
    // without them a model reads "Saturday 9am–12pm phone lines only" as open for appointments.
    const note = loc.notes ? ` Note: ${loc.notes}` : ''
    out.push({ id: `hours:${slug(loc.name)}`, source: 'hours', text: `${loc.name} opening hours: ${days}.${note}`, terms: HOURS_TERMS })
    out.push({ id: `location:${slug(loc.name)}`, source: 'location', text: `${loc.name} address: ${loc.address}. Phone ${loc.phone}.`, terms: LOCATION_TERMS })
  }
  if (biz.emergency?.enabled) {
    out.push({ id: 'emergency', source: 'emergency', text: `${biz.emergency.message} ${biz.emergency.severeAdvice ?? ''}`.trim() })
  }
  if (biz.about) out.push({ id: 'about', source: 'about', text: biz.about })
  if (biz.afterHoursMessage) out.push({ id: 'after-hours', source: 'after_hours', text: `Only when the practice is closed (outside opening hours): ${biz.afterHoursMessage}` })
  return out
}

/** Literal words inside a keyword regex source, e.g. /pay(ment| as you go)|monthly/ -> "pay ment as you go monthly". */
export function regexTerms(re: RegExp): string {
  return re.source.replace(/\\[a-z]\*?|\\b|[?*+]/gi, ' ').replace(/[^a-z\s]/gi, ' ').replace(/\s+/g, ' ').trim()
}

/** The voice path's notes as documents for the shared hybrid index (src/lib/rag). Ids stay the same, so citations do too. */
export function passagesToDocs(biz: BusinessConfig, passages: Passage[] = buildPassages(biz)): RagDoc[] {
  return passages.map((p) => ({ id: p.id, businessId: biz.slug, title: '', source: p.source, text: p.text, terms: p.terms ?? '' }))
}

export interface RetrievalResult {
  /** Gate-passing passages only, best first (at most RAG.citeLimit, or opts.k when smaller). */
  passages: ScoredPassage[]
  /** true when at least one passage cleared the relevance / coverage gate */
  grounded: boolean
  /** 'refuse': the question names something no note covers. 'empty': nothing indexable was said. */
  decision: VoiceDecision
  /** Top ranked chunks with their gate result, for the trace. Never spoken. */
  considered: VoiceRetrieval['considered']
  ms: number
}

/** One index per business object, built on first use and kept for the life of the process. */
const indexCache = new WeakMap<BusinessConfig, DocIndex>()

export function indexForBusiness(biz: BusinessConfig): DocIndex {
  let idx = indexCache.get(biz)
  if (!idx) {
    idx = buildDocIndex(passagesToDocs(biz))
    indexCache.set(biz, idx)
  }
  return idx
}

/** Same result shape for a voice retrieval over either kind of index. */
export function toRetrievalResult(r: VoiceRetrieval, k: number = RAG.citeLimit): RetrievalResult {
  return {
    passages: r.passages.slice(0, k).map((p) => ({ id: p.id, text: p.text, source: p.source, score: p.score, chunkId: p.chunkId })),
    grounded: r.grounded,
    decision: r.decision,
    considered: r.considered,
    ms: r.ms,
  }
}

/**
 * Hybrid retrieval (BM25 plus hashed vectors, fused, then the coverage gate) from src/lib/rag.
 * Only gate-passing chunks come back, so the response agent cannot quote a weak match.
 */
export function retrieve(biz: BusinessConfig, query: string, opts: { k?: number } = {}): RetrievalResult {
  return toRetrievalResult(retrieveForVoice(indexForBusiness(biz), query), opts.k)
}

/** Trace-only view of the retrieval behind a reply. Citations live here and in `citations`; never in the spoken text. */
export interface RetrievalTrace {
  ids: string[]
  scores: number[]
  grounded: boolean
  ms: number
  chunks: string[]
  decision: VoiceDecision
  considered: VoiceRetrieval['considered']
}

export function retrievalTrace(r: RetrievalResult): RetrievalTrace {
  return {
    ids: r.passages.map((p) => p.id),
    scores: r.passages.map((p) => p.score),
    grounded: r.grounded,
    ms: r.ms,
    chunks: r.passages.map((p) => p.chunkId ?? p.id),
    decision: r.decision,
    considered: r.considered,
  }
}
