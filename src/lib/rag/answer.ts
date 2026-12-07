/**
 * Answers a visitor from one tenant's index.
 * Offline, the words are the cited notes themselves.
 * An optional generator (Gemini or Groq free tier, or the mock client) may
 * phrase a grounded answer. It is not called when nothing clears the gate.
 * A booking request is handed to the existing reservation desk. This layer
 * does not create a booking.
 */
import type { RagSource } from './corpus.ts'
import { RAG } from './params.ts'
import { buildRagIndex, selectCitations, type RagIndex, type ScoredChunk } from './retrieve.ts'
import type { Tenant } from '../../../server/platform/tenant.ts'

export type RagMode = 'offline' | 'mock' | 'gemini' | 'groq'
export type RagDecision = 'answer' | 'refuse' | 'handoff_booking' | 'empty'

export interface RagHit {
  id: string
  docId: string
  title: string
  source: RagSource
  text: string
  bm25: number
  cosine: number
  fused: number
  coverage: number
  passes: boolean
  used: boolean
}

export interface RagAnswer {
  businessId: string
  question: string
  mode: RagMode
  generation: 'extractive' | 'model'
  decision: RagDecision
  text: string
  citations: RagHit[]
  /** Top-k ranked chunks, including ones the gate rejected. */
  considered: RagHit[]
  grounded: boolean
  ms: number
  documents: number
  chunks: number
  /** True when a model answer contained a number that is not in the cited notes, and the extractive wording was kept. */
  numberGuard: boolean
  /** Set when the generator was called and threw. Null when it was not called, or when it returned. */
  providerError: string | null
}

export interface RagGenerator {
  provider: Exclude<RagMode, 'offline'>
  model: string
  complete(input: { system: string; user: string }): Promise<{ text: string; model: string }>
}

const BOOKING = /\b(book(?:ing)?s?|reserve|reservation)\b/i
const CITE = /\[([a-z0-9_:#.-]+)\]/gi

const cache = new WeakMap<Tenant, RagIndex>()

export function indexFor(tenant: Tenant): RagIndex {
  let idx = cache.get(tenant)
  if (!idx) {
    idx = buildRagIndex(tenant)
    cache.set(tenant, idx)
  }
  return idx
}

export function brandName(name: string): string {
  return name.replace(/\s*\(SAMPLE\)\s*/i, '')
}

export function answerKnowledge(index: RagIndex, question: string): RagAnswer {
  return finish(index, question, null)
}

export async function answerKnowledgeGenerated(index: RagIndex, question: string, generator: RagGenerator): Promise<RagAnswer> {
  const base = finish(index, question, generator.provider)
  if (base.decision !== 'answer') return base
  const cited = base.citations
  try {
    const res = await generator.complete(promptFor(brandName(index.tenant.name), question, cited))
    const parsed = applyModel(base, res.text)
    return { ...parsed, mode: generator.provider, providerError: null }
  } catch (err) {
    // A failed call must not be reported as a model answer. The extractive note is what was shown.
    return { ...base, mode: 'offline', generation: 'extractive', providerError: providerErrorText(err) }
  }
}

/** One short line, with any bearer token removed. Safe to store in an eval report. */
export function providerErrorText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  const clean = raw.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]').replace(/\s+/g, ' ').trim()
  return (clean || 'provider_error').slice(0, 160)
}

function finish(index: RagIndex, question: string, mode: RagMode | null): RagAnswer {
  const t0 = performance.now()
  const q = question.trim().slice(0, 500)
  const brand = brandName(index.tenant.name)
  const ranked = q ? index.search(q) : []
  const picked = q ? selectCitations(ranked, q) : []
  const usedIds = new Set(picked.map((c) => c.id))
  const considered = ranked.slice(0, RAG.k).map((c) => publish(c, usedIds.has(c.id)))
  const citations = picked.map((c) => publish(c, true))
  const booking = BOOKING.test(q)
  let decision: RagDecision = 'refuse'
  let text = `I don't have that in ${brand}'s notes, so I won't guess. I'll ask the team to confirm it.`
  if (!q) {
    decision = 'empty'
    text = `Ask about hours, prices, policies, or services at ${brand}.`
  } else if (booking) {
    decision = 'handoff_booking'
    const fact = speak(picked)
    text = `I haven't booked anything. ${brand} keeps reservations in the existing booking system, and the desk confirms them.`
    if (fact) text = `${text} ${fact}`
  } else if (picked.length) {
    decision = 'answer'
    text = speak(picked)
  }
  return {
    businessId: index.tenant.id,
    question: q,
    mode: mode ?? 'offline',
    generation: 'extractive',
    decision,
    text,
    citations: decision === 'refuse' || decision === 'empty' ? [] : citations,
    considered,
    grounded: picked.length > 0,
    ms: round4(performance.now() - t0),
    documents: index.docs.length,
    chunks: index.chunks.length,
    numberGuard: false,
    providerError: null,
  }
}

function applyModel(base: RagAnswer, raw: string): RagAnswer {
  const allowed = new Map(base.citations.map((c) => [c.docId, c]))
  const { spoken, ids } = stripCites(raw)
  const citedDocs = [...new Set(ids.map((id) => id.split('#')[0]).filter((id) => allowed.has(id)))]
  const citations = citedDocs.length ? citedDocs.map((id) => allowed.get(id)!) : base.citations
  const used = new Set(citations.map((c) => c.docId))
  const nextCitations = citations.map((c) => ({ ...c, used: true }))
  const considered = base.considered.map((c) => ({ ...c, used: used.has(c.docId) && nextCitations.some((x) => x.id === c.id || x.docId === c.docId) }))
  if (!spoken || inventedNumber(spoken, nextCitations)) {
    return { ...base, generation: 'extractive', numberGuard: Boolean(spoken) && inventedNumber(spoken, nextCitations), citations: base.citations }
  }
  return {
    ...base,
    generation: 'model',
    text: spoken,
    citations: nextCitations,
    considered,
    numberGuard: false,
  }
}

function promptFor(business: string, question: string, chunks: RagHit[]): { system: string; user: string } {
  const ctx = chunks.map((c) => `[${c.docId}] ${c.text}`).join('\n')
  return {
    system: [
      `You are the receptionist for ${business}.`,
      'Answer in at most two short spoken sentences, using only the CONTEXT lines.',
      'Do not state a price, time, date, or phone number that is not written in CONTEXT.',
      'Do not say a room or appointment has been booked.',
      'End each fact with the document id in square brackets, for example [faq:0].',
    ].join(' '),
    user: `CONTEXT:\n${ctx}\n\nCALLER: ${question}`,
  }
}

export function stripCites(text: string): { spoken: string; ids: string[] } {
  const ids: string[] = []
  const spoken = text
    .replace(CITE, (_m, id: string) => {
      ids.push(id)
      return ''
    })
    .replace(/\s+([.,!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim()
  return { spoken, ids }
}

function inventedNumber(text: string, chunks: Array<{ text: string }>): boolean {
  const allowed = new Set<string>()
  for (const c of chunks) for (const m of c.text.matchAll(/\d+(?:\.\d+)?/g)) allowed.add(m[0])
  for (const m of text.matchAll(/\d+(?:\.\d+)?/g)) if (!allowed.has(m[0])) return true
  return false
}

function speak(chunks: ScoredChunk[]): string {
  const parts: string[] = []
  for (const c of chunks) {
    const t = c.text.replace(/\s+/g, ' ').trim()
    if (t && !parts.includes(t)) parts.push(t)
  }
  return parts.join(' ')
}

function publish(c: ScoredChunk, used: boolean): RagHit {
  return {
    id: c.id,
    docId: c.docId,
    title: c.title,
    source: c.source,
    text: c.text,
    bm25: round4(c.bm25),
    cosine: round4(Math.max(0, c.cosine)),
    fused: round4(c.fused),
    coverage: round4(c.coverage),
    passes: c.passes,
    used,
  }
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000
}
