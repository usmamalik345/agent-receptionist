/**
 * Hybrid index for one tenant: BM25 plus feature-hashing cosine, fused, then a
 * coverage gate. A question that names something in no note is not grounded.
 */
import { chunkText } from './chunk.ts'
import { buildDocuments, type RagDoc, type RagSource } from './corpus.ts'
import { cosine, embedText, embedTokens } from './embed.ts'
import { RAG, fuseScore } from './params.ts'
import { coverageTokens, retrievalTokens, tokenize } from './text.ts'
import type { Tenant } from '../../../server/platform/tenant.ts'

export interface RagChunk {
  id: string
  docId: string
  businessId: string
  title: string
  source: RagSource
  text: string
  indexText: string
}

export interface ScoredChunk extends RagChunk {
  bm25: number
  cosine: number
  fused: number
  coverage: number
  unsupportedShare: number
  passes: boolean
  tokens: Set<string>
}

interface Posting {
  tf: Map<string, number>
  len: number
  tokens: Set<string>
  vector: Float64Array
}

/** Hybrid index over any list of notes. The voice path also indexes the older business configs with it. */
export interface DocIndex {
  docs: RagDoc[]
  chunks: RagChunk[]
  search(question: string): ScoredChunk[]
}

export interface RagIndex extends DocIndex {
  tenant: Tenant
}

export function buildRagIndex(tenant: Tenant): RagIndex {
  return { tenant, ...buildDocIndex(buildDocuments(tenant)) }
}

export function buildDocIndex(docs: RagDoc[]): DocIndex {
  const chunks = chunkDocuments(docs)
  const postings: Posting[] = chunks.map((c) => {
    const toks = tokenize(c.indexText)
    const tf = new Map<string, number>()
    for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1)
    return { tf, len: toks.length, tokens: new Set(toks), vector: embedText(c.indexText, RAG.embedDim) }
  })
  const df = new Map<string, number>()
  for (const p of postings) for (const t of p.tf.keys()) df.set(t, (df.get(t) ?? 0) + 1)
  const avgLen = postings.reduce((s, p) => s + p.len, 0) / Math.max(1, postings.length)
  const N = postings.length

  return {
    docs,
    chunks,
    search(question: string): ScoredChunk[] {
      const qTokens = retrievalTokens(question)
      const cover = coverageTokens(question)
      const qVec = embedTokens(qTokens, RAG.embedDim)
      const scored = chunks.map((chunk, i) => {
        const p = postings[i]
        const bm25 = bm25Score(qTokens, p, df, N, avgLen)
        const cos = qTokens.length ? cosine(qVec, p.vector) : 0
        const gate = coverageOf(cover, p.tokens, df, N)
        const row = {
          bm25,
          cosine: cos,
          coverage: gate.coverage,
          unsupportedShare: gate.unsupportedShare,
        }
        return {
          ...chunk,
          bm25,
          cosine: cos,
          fused: fuseScore(bm25, cos),
          coverage: gate.coverage,
          unsupportedShare: gate.unsupportedShare,
          passes: chunkPasses(row),
          tokens: p.tokens,
        }
      })
      scored.sort((a, b) => b.fused - a.fused || b.bm25 - a.bm25 || a.id.localeCompare(b.id))
      return scored
    },
  }
}

export function chunkDocuments(docs: RagDoc[], target = RAG.chunkTarget, overlap = RAG.chunkOverlap): RagChunk[] {
  const out: RagChunk[] = []
  for (const doc of docs) {
    const parts = chunkText(doc.text, target, overlap)
    parts.forEach((text, i) => {
      out.push({
        id: `${doc.id}#${i}`,
        docId: doc.id,
        businessId: doc.businessId,
        title: doc.title,
        source: doc.source,
        text,
        indexText: `${doc.title ? `${doc.title}. ` : ''}${text} ${doc.terms}`.replace(/\s+/g, ' ').trim(),
      })
    })
  }
  return out
}

function bm25Score(q: string[], p: Posting, df: Map<string, number>, n: number, avgLen: number): number {
  let score = 0
  for (const t of q) {
    const f = p.tf.get(t)
    if (!f) continue
    const dfi = df.get(t) ?? 0
    const idf = Math.log(1 + (n - dfi + 0.5) / (dfi + 0.5))
    score += idf * ((f * (RAG.bm25K1 + 1)) / (f + RAG.bm25K1 * (1 - RAG.bm25B + (RAG.bm25B * p.len) / avgLen)))
  }
  return score
}

export function idfOf(df: number, n: number): number {
  return Math.log(1 + (n - df + 0.5) / (df + 0.5))
}

function coverageOf(query: string[], chunkTokens: Set<string>, df: Map<string, number>, n: number): { coverage: number; unsupportedShare: number } {
  if (!query.length) return { coverage: 0, unsupportedShare: 1 }
  let mass = 0
  let hit = 0
  let unsupported = 0
  for (const t of query) {
    const d = df.get(t) ?? 0
    const w = idfOf(d, n)
    mass += w
    if (d === 0) unsupported += w
    else if (chunkTokens.has(t)) hit += w
  }
  const supported = mass - unsupported
  return {
    coverage: supported <= 0 ? 0 : hit / supported,
    unsupportedShare: mass <= 0 ? 1 : unsupported / mass,
  }
}

function chunkPasses(row: { bm25: number; cosine: number; coverage: number; unsupportedShare: number }): boolean {
  if (row.unsupportedShare > RAG.unsupportedMax) return false
  if (row.coverage < RAG.coverageMin) return false
  if (row.bm25 >= RAG.bm25Floor) return true
  return row.cosine >= RAG.cosineFloor && row.bm25 > 0
}

/**
 * Chunks the answer may quote. Extras must be close in score and must contain
 * every question term the top chunk used, so a neighbouring site is not cited
 * for a question that named one site.
 */
export function selectCitations(ranked: ScoredChunk[], question: string): ScoredChunk[] {
  const passing = ranked.filter((c) => c.passes)
  if (!passing.length) return []
  const top = passing[0]
  const required = coverageTokens(question).filter((t) => top.tokens.has(t))
  const picked: ScoredChunk[] = []
  const seen = new Set<string>()
  for (const c of passing) {
    if (top.fused - c.fused > RAG.citeMargin) break
    if (required.some((t) => !c.tokens.has(t))) continue
    if (seen.has(c.docId)) continue
    seen.add(c.docId)
    picked.push(c)
    if (picked.length >= RAG.citeLimit) break
  }
  return picked.length ? picked : [top]
}
