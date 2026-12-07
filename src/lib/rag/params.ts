/**
 * Knobs for the knowledge desk. The eval report copies these so a reader can
 * see which threshold produced the numbers.
 */
export const RAG = {
  /** Ranked chunks the eval's hit@k looks at, before the relevance gate. */
  k: 5,
  /** Passing chunks quoted in one answer. */
  citeLimit: 3,
  /** A later chunk is quoted only when its fused score is at least this close to the best. */
  citeMargin: 0.08,
  bm25K1: 1.2,
  bm25B: 0.75,
  /** Feature-hashing width. Not a neural embedding. */
  embedDim: 256,
  /** Weight of the squashed BM25 term in the fused score. The rest is cosine. */
  fuseBm25Weight: 0.62,
  /** bm25 / (bm25 + squashK) maps the unbounded BM25 score into 0..1. */
  squashK: 1.5,
  /** A chunk may pass on lexical score alone when coverage is already enough. */
  bm25Floor: 1,
  /** Cosine may rescue a weak lexical score. It cannot pass with BM25 at 0. */
  cosineFloor: 0.42,
  /** Share of the question's in-corpus IDF mass that the chunk must contain. */
  coverageMin: 0.5,
  /** Share of question IDF that names something in no note. Above this, refuse. */
  unsupportedMax: 0.45,
  chunkTarget: 280,
  chunkOverlap: 48,
} as const

export function fuseScore(bm25: number, cosine: number): number {
  const lexical = bm25 / (bm25 + RAG.squashK)
  const semantic = Math.max(0, cosine)
  return RAG.fuseBm25Weight * lexical + (1 - RAG.fuseBm25Weight) * semantic
}
