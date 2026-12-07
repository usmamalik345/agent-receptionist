/**
 * The knowledge desk's retrieval and gate, shaped for the voice turn pipeline.
 * One hybrid index per business, built on first use and cached. No network.
 * Only the chunks that clear the relevance or coverage gate are handed to the
 * response agent, so a call answer can only draw on cited notes. When nothing
 * clears the gate the caller hears a refusal, not a guess. Booking requests are
 * routed by triage to the booking flow before this runs, and nothing here books.
 */
import type { RagSource } from './corpus.ts'
import { RAG } from './params.ts'
import { selectCitations, type DocIndex, type ScoredChunk } from './retrieve.ts'
import { coverageTokens } from './text.ts'

/** Passage handed to the response agent. `id` is the note id the model cites, e.g. faq:0. */
export interface VoicePassage {
  id: string
  text: string
  source: RagSource
  /** Fused hybrid score, 0..1 */
  score: number
  /** Chunk id inside the note, e.g. faq:0#0. Goes to the trace, never spoken. */
  chunkId: string
}

/** answer: chunks passed the gate. refuse: a real question no note covers. empty: nothing to search on, ask again. */
export type VoiceDecision = 'answer' | 'refuse' | 'empty'

export interface VoiceRetrieval {
  /** Gate-passing chunks only (at most RAG.citeLimit), best first. Empty unless decision is 'answer'. */
  passages: VoicePassage[]
  /** True only when at least one chunk cleared the gate. */
  grounded: boolean
  decision: VoiceDecision
  /** Telemetry: the top ranked chunks, including the ones the gate rejected. */
  considered: Array<{ chunkId: string; fused: number; bm25: number; coverage: number; passes: boolean }>
  ms: number
}

/** Looks like a question or a request, as opposed to a misheard fragment ("blue elephant trombone"). */
const ASKING = /\?|^\s*(do|does|did|is|are|was|were|can|could|would|will|have|has|what|what's|where|where's|when|which|who|how|why|any|tell me)\b|\b(i need|i want|i'd like|looking for|wondering)\b/i

const round4 = (n: number) => Math.round(n * 10000) / 10000

function toPassage(c: ScoredChunk): VoicePassage {
  return { id: c.docId, text: c.text, source: c.source, score: round4(c.fused), chunkId: c.id }
}

export function retrieveForVoice(index: DocIndex, question: string): VoiceRetrieval {
  const t0 = performance.now()
  const q = question.trim().slice(0, 500)
  // Nothing an index could match (filler, a single stop word): the caller is asked again, not refused.
  if (!q || coverageTokens(q).length === 0) {
    return { passages: [], grounded: false, decision: 'empty', considered: [], ms: round4(performance.now() - t0) }
  }
  const ranked = index.search(q)
  const considered = ranked.slice(0, RAG.k).map((c) => ({ chunkId: c.id, fused: round4(c.fused), bm25: round4(c.bm25), coverage: round4(c.coverage), passes: c.passes }))
  // No word of it is in any note and it is not phrased as a question: likely a speech-to-text miss. Ask again.
  if (!ASKING.test(q) && ranked.every((c) => c.bm25 === 0)) {
    return { passages: [], grounded: false, decision: 'empty', considered, ms: round4(performance.now() - t0) }
  }
  const picked = selectCitations(ranked, q)
  const passages = picked.map(toPassage)
  return {
    passages,
    grounded: passages.length > 0,
    decision: passages.length ? 'answer' : 'refuse',
    considered,
    ms: round4(performance.now() - t0),
  }
}

/** Spoken when nothing in the business's notes clears the gate. No number, no promise that a ticket was raised. */
export function refusalText(brand: string, vertical: 'hotel' | 'dental' | string): string {
  return `I don't have that in ${brand}'s notes, so I won't guess. I can pass you to the team, or help with ${vertical === 'hotel' ? 'room bookings' : 'appointments'}, opening hours or prices.`
}
