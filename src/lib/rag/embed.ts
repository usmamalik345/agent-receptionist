/**
 * Local feature hashing (signed hash of tokens and character trigrams into a
 * fixed vector, then L2 normalised). Deterministic, in-process, no model file
 * and no network. Cosine similarity is the vector half of hybrid retrieval.
 */
import { tokenize } from './text.ts'

export function hash32(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

export function embedTokens(tokens: readonly string[], dim: number): Float64Array {
  const v = new Float64Array(dim)
  for (const t of tokens) addToken(v, t, dim, 1)
  return normalise(v)
}

export function embedText(text: string, dim: number): Float64Array {
  return embedTokens(tokenize(text), dim)
}

function addToken(v: Float64Array, token: string, dim: number, weight: number) {
  const h = hash32(token)
  v[h % dim] += (h & 0x100) === 0 ? weight : -weight
  const padded = ` ${token} `
  for (let i = 0; i < padded.length - 2; i++) {
    const hg = hash32(`3:${padded.slice(i, i + 3)}`)
    v[hg % dim] += (hg & 0x100) === 0 ? weight * 0.5 : -weight * 0.5
  }
}

function normalise(v: Float64Array): Float64Array {
  let n = 0
  for (let i = 0; i < v.length; i++) n += v[i] * v[i]
  n = Math.sqrt(n)
  if (n === 0) return v
  for (let i = 0; i < v.length; i++) v[i] /= n
  return v
}

export function cosine(a: Float64Array, b: Float64Array): number {
  const n = Math.min(a.length, b.length)
  let s = 0
  for (let i = 0; i < n; i++) s += a[i] * b[i]
  return s
}
