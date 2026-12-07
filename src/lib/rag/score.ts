/**
 * Scores a labelled question file against the knowledge index.
 * hit@k and MRR use the ranked list before the relevance gate.
 * Citation correctness and refusal use the answer the receptionist would show.
 */
import { answerKnowledge, answerKnowledgeGenerated, type RagAnswer, type RagGenerator, type RagHit, type RagMode } from './answer.ts'
import { RAG } from './params.ts'
import { buildRagIndex, type RagIndex } from './retrieve.ts'
import type { Tenant } from '../../../server/platform/tenant.ts'

export interface RagQuestion {
  id: string
  business: string
  question: string
  expectedDocIds: string[]
  unanswerable: boolean
}

export interface ScoredCase {
  id: string
  business: string
  question: string
  unanswerable: boolean
  expectedDocIds: string[]
  /** 1-based rank of the first expected document, or null when none is ranked. */
  rank: number | null
  hitAtK: boolean
  reciprocalRank: number
  citedDocIds: string[]
  /** Null on unanswerable questions. */
  citationCorrect: boolean | null
  refused: boolean
  /** Null on answerable questions. */
  refusalCorrect: boolean | null
  decision: RagAnswer['decision']
  generation: RagAnswer['generation']
  /** Null when the generator was not called or it returned. */
  providerError: string | null
  top: RagHit[]
}

export interface MetricCount {
  correct: number
  n: number
  rate: number | null
}

export interface BusinessScore {
  business: string
  documents: number
  chunks: number
  answerable: number
  unanswerable: number
  hit_at_k: MetricCount & { k: number; hits: number }
  mrr: number | null
  citation_correct: MetricCount
  refusal_accuracy: MetricCount
}

export interface RagScore {
  k: number
  questions: number
  answerable: number
  unanswerable: number
  hit_at_k: MetricCount & { k: number; hits: number }
  mrr: { value: number | null; n: number }
  citation_correct: MetricCount
  refusal_accuracy: MetricCount
  per_business: BusinessScore[]
  cases: ScoredCase[]
}

export function parseQuestions(text: string, knownBusinesses: Set<string>): RagQuestion[] {
  const out: RagQuestion[] = []
  const seen = new Set<string>()
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line || line.startsWith('#')) continue
    let row: unknown
    try {
      row = JSON.parse(line)
    } catch {
      throw new Error(`evals/rag/questions.jsonl:${i + 1}: not JSON`)
    }
    const q = row as Partial<RagQuestion>
    if (!q.id || seen.has(q.id)) throw new Error(`question id missing or duplicate at line ${i + 1}`)
    if (!q.business || !knownBusinesses.has(q.business)) throw new Error(`${q.id}: unknown business ${q.business ?? ''}`)
    if (typeof q.question !== 'string' || !q.question.trim()) throw new Error(`${q.id}: question required`)
    if (!Array.isArray(q.expectedDocIds) || q.expectedDocIds.some((id) => typeof id !== 'string' || !id)) throw new Error(`${q.id}: expectedDocIds must be a string array`)
    if (typeof q.unanswerable !== 'boolean') throw new Error(`${q.id}: unanswerable boolean required`)
    if (q.unanswerable && q.expectedDocIds.length) throw new Error(`${q.id}: unanswerable questions have no expected document`)
    if (!q.unanswerable && !q.expectedDocIds.length) throw new Error(`${q.id}: answerable questions need an expected document`)
    seen.add(q.id)
    out.push({ id: q.id, business: q.business, question: q.question.trim(), expectedDocIds: q.expectedDocIds, unanswerable: q.unanswerable })
  }
  if (!out.length) throw new Error('no questions')
  return out
}

export async function scoreQuestions(tenants: Map<string, Tenant>, questions: RagQuestion[], generator: RagGenerator | null, k = RAG.k): Promise<RagScore> {
  const indexes = new Map<string, RagIndex>()
  for (const q of questions) {
    if (!indexes.has(q.business)) indexes.set(q.business, buildRagIndex(tenants.get(q.business)!))
  }
  const cases: ScoredCase[] = []
  for (const q of questions) {
    const index = indexes.get(q.business)!
    const answer = generator ? await answerKnowledgeGenerated(index, q.question, generator) : answerKnowledge(index, q.question)
    cases.push(scoreCase(index, q, answer, k))
  }
  return summarise(cases, indexes, k)
}

export function scoreCase(index: RagIndex, q: RagQuestion, answer: RagAnswer, k = RAG.k): ScoredCase {
  const ranked = index.search(q.question)
  let rank: number | null = null
  for (let i = 0; i < ranked.length; i++) {
    if (q.expectedDocIds.includes(ranked[i].docId)) {
      rank = i + 1
      break
    }
  }
  const citedDocIds = [...new Set(answer.citations.map((c) => c.docId))]
  const citationCorrect = q.unanswerable ? null : citedDocIds.length > 0 && citedDocIds.every((id) => q.expectedDocIds.includes(id))
  const refused = answer.decision === 'refuse' && answer.citations.length === 0
  const refusalCorrect = q.unanswerable ? refused : null
  return {
    id: q.id,
    business: q.business,
    question: q.question,
    unanswerable: q.unanswerable,
    expectedDocIds: q.expectedDocIds,
    rank,
    hitAtK: rank !== null && rank <= k,
    reciprocalRank: rank === null ? 0 : round4(1 / rank),
    citedDocIds,
    citationCorrect,
    refused,
    refusalCorrect,
    decision: answer.decision,
    generation: answer.generation,
    providerError: answer.providerError,
    top: answer.considered,
  }
}

function summarise(cases: ScoredCase[], indexes: Map<string, RagIndex>, k: number): RagScore {
  const businesses = [...new Set(cases.map((c) => c.business))]
  const per_business = businesses.map((business) => businessScore(business, cases.filter((c) => c.business === business), indexes.get(business)!, k))
  const answerable = cases.filter((c) => !c.unanswerable)
  const unanswerable = cases.filter((c) => c.unanswerable)
  return {
    k,
    questions: cases.length,
    answerable: answerable.length,
    unanswerable: unanswerable.length,
    hit_at_k: hitCount(answerable, k),
    mrr: { value: mean(answerable.map((c) => c.reciprocalRank)), n: answerable.length },
    citation_correct: count(answerable.filter((c) => c.citationCorrect === true).length, answerable.length),
    refusal_accuracy: count(unanswerable.filter((c) => c.refusalCorrect === true).length, unanswerable.length),
    per_business,
    cases,
  }
}

function businessScore(business: string, cases: ScoredCase[], index: RagIndex, k: number): BusinessScore {
  const answerable = cases.filter((c) => !c.unanswerable)
  const unanswerable = cases.filter((c) => c.unanswerable)
  return {
    business,
    documents: index.docs.length,
    chunks: index.chunks.length,
    answerable: answerable.length,
    unanswerable: unanswerable.length,
    hit_at_k: hitCount(answerable, k),
    mrr: mean(answerable.map((c) => c.reciprocalRank)),
    citation_correct: count(answerable.filter((c) => c.citationCorrect === true).length, answerable.length),
    refusal_accuracy: count(unanswerable.filter((c) => c.refusalCorrect === true).length, unanswerable.length),
  }
}

function hitCount(cases: ScoredCase[], k: number): MetricCount & { k: number; hits: number } {
  const hits = cases.filter((c) => c.hitAtK).length
  const base = count(hits, cases.length)
  return { ...base, k, hits, correct: hits }
}

function count(correct: number, n: number): MetricCount {
  return { correct, n, rate: n === 0 ? null : round4(correct / n) }
}

function mean(xs: number[]): number | null {
  if (!xs.length) return null
  return round4(xs.reduce((s, n) => s + n, 0) / xs.length)
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000
}

export const RAG_DEFINITIONS = {
  hit_at_k: 'Share of answerable questions whose expected document appears in the top k chunks by fused score, before the relevance gate.',
  mrr: 'Mean reciprocal rank of the first expected document over answerable questions. A question with no expected document in the ranking contributes 0.',
  citation_correct: 'Share of answerable questions where the answer cites at least one document and every cited document is one of the expected documents. A refusal on an answerable question is incorrect.',
  refusal_accuracy: 'Share of unanswerable questions that were refused and cited no document.',
} as const

export function retrievalDescription(): Record<string, unknown> {
  return {
    method: 'hybrid BM25 + feature-hashing cosine',
    embeddings: {
      kind: 'feature-hashing',
      dimensions: RAG.embedDim,
      features: 'stemmed tokens and character trigrams, signed hash, L2 normalised',
      neural: false,
    },
    bm25: { k1: RAG.bm25K1, b: RAG.bm25B },
    fusion: `${RAG.fuseBm25Weight} * bm25/(bm25+${RAG.squashK}) + ${round4(1 - RAG.fuseBm25Weight)} * max(cosine, 0)`,
    grounding: `unsupported question-term share <= ${RAG.unsupportedMax}, in-corpus coverage >= ${RAG.coverageMin}, and (BM25 >= ${RAG.bm25Floor} or (cosine >= ${RAG.cosineFloor} and BM25 > 0))`,
    cite: `up to ${RAG.citeLimit} passing chunks within fused margin ${RAG.citeMargin}; each extra chunk must contain every question term the top chunk contained`,
    chunking: `sentence windows, target ${RAG.chunkTarget} characters, overlap ${RAG.chunkOverlap}`,
  }
}

/** Mode label for a report. Offline means the extractive path, with no model client. */
export function modeOf(generator: RagGenerator | null): RagMode {
  return generator ? generator.provider : 'offline'
}
