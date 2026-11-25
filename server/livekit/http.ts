/**
 * LiveKit token + status routes, mounted on the platform API.
 *   GET  /api/v1/livekit/status          { ok, configured }  (no secrets)
 *   POST /api/v1/livekit/token           { tenantId, roomName? } -> { url, token, roomName, ... }
 * Auth: when enabled, both require a session; staff may only mint a token for their tenant.
 * Demo mode (auth off): allowed, rate-limited per IP.
 */
import type { Express, Request, Response } from 'express'
import type { Auth, AuthedUser } from '../auth/http.ts'
import { canAccess } from '../auth/http.ts'
import type { Logger } from '../platform/logger.ts'
import { TenantRateLimiter } from '../platform/rateLimit.ts'
import { assertRoomBelongsToTenant, mintLivekitToken, type LivekitConfig } from './token.ts'

const TENANT = /^[a-z0-9][a-z0-9-]{1,48}$/
const ROOM = /^[A-Za-z0-9_=-][A-Za-z0-9_.-=-]{1,128}$/
export const PLAYGROUND_URL = 'https://agents-playground.livekit.io/'

export interface LivekitRouteOptions {
  logger: Logger
  tenants: Iterable<string>
  /** null / omitted = not configured (status.configured=false, token -> 503) */
  livekit?: LivekitConfig | null
  auth?: Auth
  /** demo-mode token mints per minute per IP (default 20) */
  tokenRatePerMinute?: number
  limiter?: TenantRateLimiter
  now?: () => number
}

export function mountLivekitRoutes(app: Express, o: LivekitRouteOptions): void {
  const known = new Set(o.tenants)
  const limiter = o.limiter ?? new TenantRateLimiter(o.now ?? Date.now)
  const perMin = o.tokenRatePerMinute ?? 20
  const cfg = o.livekit ?? null

  const open = (_req: Request, _res: Response, next: () => void) => next()
  const user = o.auth?.requireUser ?? open

  app.get('/api/v1/livekit/status', user, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.json({ ok: true, configured: Boolean(cfg), playground: PLAYGROUND_URL })
  })

  app.post('/api/v1/livekit/token', user, async (req, res) => {
    if (!cfg) {
      return void res.status(503).json({
        ok: false,
        error: 'livekit is not configured',
        hint: 'Set LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET, then run npm run agent:dev',
      })
    }
    const tenantId = typeof req.body?.tenantId === 'string' ? req.body.tenantId.trim() : ''
    if (!TENANT.test(tenantId) || !known.has(tenantId)) {
      return void res.status(400).json({ ok: false, error: 'unknown tenant' })
    }
    const u = res.locals.user as AuthedUser | undefined
    if (u && !canAccess(u, tenantId)) {
      o.logger.warn('livekit_token_forbidden', { user: u.sub, role: u.role, tenant: tenantId })
      return void res.status(403).json({ ok: false, error: 'forbidden' })
    }
    const roomName = typeof req.body?.roomName === 'string' ? req.body.roomName.trim() : ''
    if (roomName && (!ROOM.test(roomName) || !assertRoomBelongsToTenant(roomName, tenantId))) {
      return void res.status(400).json({ ok: false, error: 'room name must start with the tenant id' })
    }
    const bucket = u ? `user:${u.sub}` : `ip:${req.ip ?? 'unknown'}`
    const wait = limiter.take(bucket, perMin)
    if (wait > 0) {
      res.setHeader('Retry-After', String(Math.ceil(wait / 1000)))
      return void res.status(429).json({ ok: false, error: 'too many token requests' })
    }
    try {
      const identity = u ? `user-${u.sub.slice(0, 12)}` : `demo-${globalThis.crypto.randomUUID().slice(0, 8)}`
      const minted = await mintLivekitToken(cfg, { tenantId, identity, roomName: roomName || undefined })
      o.logger.info('livekit_token', { tenant: tenantId, room: minted.roomName, identity: minted.identity })
      res.setHeader('Cache-Control', 'no-store')
      res.json({ ok: true, ...minted, playground: PLAYGROUND_URL })
    } catch (e) {
      o.logger.error('livekit_token_failed', { error: e instanceof Error ? e.message : String(e), tenant: tenantId })
      res.status(500).json({ ok: false, error: 'could not mint token' })
    }
  })
}
