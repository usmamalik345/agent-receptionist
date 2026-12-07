/**
 * Sentence-window chunker. Short notes stay one chunk. Longer notes split on
 * sentence boundaries, then on words, and each next chunk keeps a short overlap
 * so a fact on the boundary is still retrievable.
 */

export function chunkText(text: string, target = 280, overlap = 48): string[] {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) return []
  if (clean.length <= target) return [clean]
  const parts = clean.split(/(?<=[.!?])\s+/)
  const chunks: string[] = []
  let buf = ''
  const push = (s: string) => {
    const t = s.trim()
    if (t) chunks.push(t)
  }
  for (const part of parts) {
    if (part.length > target) {
      if (buf) push(buf)
      buf = ''
      for (const piece of hardSplit(part, target, overlap)) push(piece)
      continue
    }
    if (!buf) {
      buf = part
      continue
    }
    if (buf.length + 1 + part.length <= target) {
      buf = `${buf} ${part}`
      continue
    }
    push(buf)
    const tail = wordTail(buf, overlap)
    const next = tail ? `${tail} ${part}` : part
    buf = next.length <= target ? next : part
  }
  if (buf) push(buf)
  return chunks
}

function wordTail(s: string, overlap: number): string {
  if (overlap <= 0 || s.length <= overlap) return ''
  const tail = s.slice(s.length - overlap)
  const sp = tail.indexOf(' ')
  if (sp < 0) return ''
  return tail.slice(sp + 1).trim()
}

function hardSplit(s: string, target: number, overlap: number): string[] {
  const words = s.split(' ')
  const out: string[] = []
  let buf = ''
  for (const w of words) {
    if (!buf) {
      buf = w
      continue
    }
    if (w.length > target) {
      out.push(buf)
      out.push(w)
      buf = ''
      continue
    }
    if (buf.length + 1 + w.length <= target) {
      buf = `${buf} ${w}`
      continue
    }
    out.push(buf)
    const tail = wordTail(buf, overlap)
    const next = tail ? `${tail} ${w}` : w
    buf = next.length <= target ? next : w
  }
  if (buf) out.push(buf)
  return out
}
