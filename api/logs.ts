/**
 * GET /api/logs?prefix=sessions/|feedback/&cursor=&limit=&after=ISO
 * Read-only export of the demo test logs for the owner's pull script. Needs `Authorization: Bearer <DEMO_LOG_ADMIN_KEY>`.
 * `after` skips reading blobs not changed since that time (they are still listed, so the caller can keep its copy).
 */
import { get, list } from '@vercel/blob'
import { createHash, timingSafeEqual } from 'node:crypto'

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })
const digest = (s: string) => createHash('sha256').update(s).digest()

export async function GET(request: Request): Promise<Response> {
  const key = process.env.DEMO_LOG_ADMIN_KEY
  const auth = request.headers.get('authorization') ?? ''
  const given = auth.startsWith('Bearer ') ? auth.slice(7) : ''
  if (!key || !given || !timingSafeEqual(digest(key), digest(given))) return json(401, { ok: false, error: 'unauthorized' })
  const u = new URL(request.url)
  const prefix = u.searchParams.get('prefix') ?? 'sessions/'
  if (prefix !== 'sessions/' && prefix !== 'feedback/') return json(400, { ok: false, error: 'bad_prefix' })
  const limit = Math.min(Math.max(Number(u.searchParams.get('limit') ?? 100) || 100, 1), 200)
  const after = u.searchParams.get('after') ? Date.parse(u.searchParams.get('after')!) : 0
  const res = await list({ prefix, limit, cursor: u.searchParams.get('cursor') ?? undefined })
  const items = await Promise.all(res.blobs.map(async (b) => {
    const uploadedAt = new Date(b.uploadedAt).toISOString()
    if (after && Date.parse(uploadedAt) <= after) return { pathname: b.pathname, uploadedAt, data: null, skipped: true }
    try {
      const r = await get(b.pathname, { access: 'private', useCache: false })
      if (!r || !r.stream) return { pathname: b.pathname, uploadedAt, data: null, error: 'missing' }
      const text = await new Response(r.stream).text()
      return { pathname: b.pathname, uploadedAt, data: JSON.parse(text) }
    } catch (e) {
      return { pathname: b.pathname, uploadedAt, data: null, error: e instanceof Error ? e.message : 'read_failed' }
    }
  }))
  return json(200, { ok: true, prefix, items, cursor: res.cursor ?? null, hasMore: res.hasMore })
}
