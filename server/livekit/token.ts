/**
 * LiveKit access tokens for the console (and the Agents Playground).
 * Secrets are read from env and never logged or returned.
 */
import { AccessToken } from 'livekit-server-sdk'
import { roomNameFor } from './tenant.ts'

export interface LivekitConfig {
  url: string
  apiKey: string
  apiSecret: string
}

export function readLivekitConfig(env: Record<string, string | undefined> = process.env): LivekitConfig | null {
  const url = env.LIVEKIT_URL?.trim()
  const apiKey = env.LIVEKIT_API_KEY?.trim()
  const apiSecret = env.LIVEKIT_API_SECRET?.trim()
  if (!url || !apiKey || !apiSecret) return null
  return { url, apiKey, apiSecret }
}

export function livekitConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return readLivekitConfig(env) !== null
}

export interface MintTokenInput {
  tenantId: string
  identity: string
  roomName?: string
  ttlSec?: number
  /** optional room metadata JSON (tenantId is always included) */
  metadata?: string
}

export interface MintedToken {
  url: string
  token: string
  roomName: string
  tenantId: string
  identity: string
  expiresIn: number
}

export async function mintLivekitToken(cfg: LivekitConfig, input: MintTokenInput): Promise<MintedToken> {
  const ttl = input.ttlSec ?? 15 * 60
  const roomName = input.roomName?.trim() || roomNameFor(input.tenantId)
  const at = new AccessToken(cfg.apiKey, cfg.apiSecret, {
    identity: input.identity,
    ttl,
    metadata: JSON.stringify({ tenantId: input.tenantId }),
  })
  at.addGrant({
    roomJoin: true,
    room: roomName,
    canPublish: true,
    canSubscribe: true,
    canPublishData: true,
  })
  const token = await at.toJwt()
  return { url: cfg.url, token, roomName, tenantId: input.tenantId, identity: input.identity, expiresIn: ttl }
}

/** The room name must be this tenant, or start with `<tenantId>-`. */
export function assertRoomBelongsToTenant(roomName: string, tenantId: string): boolean {
  return roomName === tenantId || roomName.startsWith(`${tenantId}-`)
}
