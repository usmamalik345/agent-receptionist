/**
 * Resolve which tenant a LiveKit room belongs to.
 * Prefer room metadata `{ "tenantId": "…" }`, then a room name that is the tenant
 * id or starts with `<tenantId>-` (e.g. erth-abu-dhabi-xxxx). Longest id wins.
 */
export function parseRoomMetadata(raw: string | undefined | null): Record<string, unknown> {
  const s = raw?.trim()
  if (!s) return {}
  try {
    const v = JSON.parse(s) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

export function resolveTenantId(
  input: { roomName: string; metadata?: string | null; known: Iterable<string>; fallback?: string | null },
): string | null {
  const known = new Set(input.known)
  const meta = parseRoomMetadata(input.metadata)
  const fromMeta = meta.tenantId ?? meta.tenant
  if (typeof fromMeta === 'string' && known.has(fromMeta)) return fromMeta

  const name = input.roomName.trim()
  if (known.has(name)) return name
  const matches = [...known].filter((id) => name === id || name.startsWith(`${id}-`))
  matches.sort((a, b) => b.length - a.length)
  if (matches[0]) return matches[0]
  const fb = input.fallback?.trim()
  return fb && known.has(fb) ? fb : null
}

/** `<tenantId>-<suffix>` so the worker can recover the tenant from the room name alone. */
export function roomNameFor(tenantId: string, suffix = globalThis.crypto.randomUUID().slice(0, 8)): string {
  return `${tenantId}-${suffix}`
}

/** Room name/metadata may be empty on ctx.room until connect(); the job proto is populated immediately. */
export function jobRoomIdentity(
  job: { room?: { name?: string; metadata?: string }; metadata?: string },
  room: { name?: string; metadata?: unknown },
): { name: string; metadata: string } {
  const name = (job.room?.name || room.name || '').trim()
  const metaFromRoom = typeof room.metadata === 'string' ? room.metadata : ''
  const metadata = (job.room?.metadata || metaFromRoom || job.metadata || '').trim()
  return { name, metadata }
}
