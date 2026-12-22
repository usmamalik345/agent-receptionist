/**
 * MVP storage for the self-serve AI receptionist (Phase 1).
 *
 * - Postgres (pg) when MVP_DATABASE_URL / DATABASE_URL / POSTGRES_URL is a postgres:// URL.
 * - SQLite (node:sqlite, built into Node 22+) when MVP_SQLITE=<path> is set (local dev).
 * - In-memory (per process) otherwise: local tests only. On Vercel without a database the API
 *   answers 503 db_not_configured instead of silently losing data between instances.
 *
 * Tables are created on first use (CREATE TABLE IF NOT EXISTS). Nothing here touches the
 * existing demo endpoints.
 */

export type Row = Record<string, unknown>

export interface Sql {
  dialect: 'pg' | 'sqlite' | 'memory'
  query(sql: string, params?: unknown[]): Promise<Row[]>
}

export const SCHEMA: string[] = [
  `CREATE TABLE IF NOT EXISTS mvp_tenants (
    slug TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    vertical TEXT NOT NULL,
    timezone TEXT NOT NULL DEFAULT 'UTC',
    hours TEXT NOT NULL DEFAULT '',
    services_json TEXT NOT NULL DEFAULT '[]',
    booking_url TEXT,
    owner_token TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS mvp_knowledge (
    id TEXT PRIMARY KEY,
    tenant_slug TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    source_type TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS mvp_knowledge_tenant ON mvp_knowledge (tenant_slug)`,
  `CREATE TABLE IF NOT EXISTS mvp_conversations (
    id TEXT PRIMARY KEY,
    tenant_slug TEXT NOT NULL,
    visitor_id TEXT,
    channel TEXT NOT NULL DEFAULT 'web',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS mvp_conversations_tenant ON mvp_conversations (tenant_slug, updated_at)`,
  `CREATE TABLE IF NOT EXISTS mvp_messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    tenant_slug TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    citations_json TEXT NOT NULL DEFAULT '[]',
    handoff INTEGER NOT NULL DEFAULT 0,
    latency_ms INTEGER,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS mvp_messages_conv ON mvp_messages (conversation_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS mvp_leads (
    id TEXT PRIMARY KEY,
    tenant_slug TEXT NOT NULL,
    conversation_id TEXT,
    name TEXT,
    contact TEXT,
    service TEXT,
    preferred_time TEXT,
    notes TEXT,
    lead_type TEXT NOT NULL DEFAULT 'callback',
    status TEXT NOT NULL DEFAULT 'new',
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS mvp_leads_tenant ON mvp_leads (tenant_slug, created_at)`,
]

export function databaseUrl(env: Record<string, string | undefined> = process.env): string | null {
  for (const k of ['MVP_DATABASE_URL', 'DATABASE_URL', 'POSTGRES_URL', 'POSTGRES_PRISMA_URL', 'DATABASE_URL_UNPOOLED', 'POSTGRES_URL_NON_POOLING']) {
    const v = env[k]
    if (v && /^postgres(ql)?:\/\//i.test(v)) return v
  }
  return null
}

export type StorageMode = 'pg' | 'sqlite' | 'memory' | 'none'

export function storageMode(env: Record<string, string | undefined> = process.env): StorageMode {
  if (databaseUrl(env)) return 'pg'
  if (env.MVP_SQLITE) return 'sqlite'
  if (env.VERCEL) return 'none'
  return 'memory'
}

async function connectPg(url: string): Promise<Sql> {
  const { Pool } = await import('pg')
  const local = /localhost|127\.0\.0\.1/.test(url)
  const clean = url.replace(/([?&])sslmode=[^&]*&?/i, '$1').replace(/[?&]$/, '')
  const pool = new Pool({ connectionString: clean, max: 3, ssl: local ? undefined : { rejectUnauthorized: false }, idleTimeoutMillis: 10_000 })
  return {
    dialect: 'pg',
    async query(sql, params = []) {
      const r = await pool.query(sql, params)
      return r.rows as Row[]
    },
  }
}

async function connectSqlite(file: string): Promise<Sql> {
  const { DatabaseSync } = await import('node:sqlite')
  if (file !== ':memory:') {
    const { mkdirSync } = await import('node:fs')
    const { dirname } = await import('node:path')
    mkdirSync(dirname(file), { recursive: true })
  }
  const db = new DatabaseSync(file)
  return {
    dialect: 'sqlite',
    async query(sql, params = []) {
      const text = sql.replace(/\$(\d+)/g, '?')
      const stmt = db.prepare(text)
      if (/^\s*(select|with)/i.test(text) || /returning/i.test(text)) return stmt.all(...(params as never[])) as Row[]
      stmt.run(...(params as never[]))
      return []
    },
  }
}

/** Test double: understands only the statements api/mvp.ts issues. */
type MemTable = 'tenants' | 'knowledge' | 'conversations' | 'messages' | 'leads'
function connectMemory(): Sql {
  const m: Record<MemTable, Row[]> = { tenants: [], knowledge: [], conversations: [], messages: [], leads: [] }
  return {
    dialect: 'memory',
    async query(sql, p = []) {
      const s = sql.replace(/\s+/g, ' ').trim()
      if (/^create /i.test(s)) return []
      const t = s.match(/mvp_(tenants|knowledge|conversations|messages|leads)/)?.[1] as MemTable | undefined
      if (!t) throw new Error(`memory db: unknown table in ${s.slice(0, 60)}`)
      const rows = m[t]
      const ins = s.match(/^insert into \S+ \(([^)]+)\)/i)
      if (ins) {
        const cols = ins[1].split(',').map((c) => c.trim())
        const row: Row = {}
        cols.forEach((c, i) => { row[c] = p[i] ?? null })
        if (t === 'tenants' && rows.some((r) => r.slug === row.slug)) throw new Error('duplicate key value violates unique constraint')
        rows.push(row)
        return []
      }
      if (/^update mvp_leads set status/i.test(s)) {
        const r = rows.find((x) => x.id === p[1] && x.tenant_slug === p[2])
        if (r) r.status = p[0]
        return r ? [{ id: r.id }] : []
      }
      if (/^update mvp_tenants set/i.test(s)) {
        const r = rows.find((x) => x.slug === p[6])
        if (r) { r.name = p[0]; r.vertical = p[1]; r.timezone = p[2]; r.hours = p[3]; r.services_json = p[4]; r.booking_url = p[5] }
        return []
      }
      if (/^delete from mvp_knowledge/i.test(s)) {
        const gen = /source_type in/i.test(s)
        m.knowledge = rows.filter((x) => gen
          ? !(x.tenant_slug === p[0] && ['profile', 'hours', 'services', 'booking'].includes(String(x.source_type)))
          : !(x.id === p[0] && x.tenant_slug === p[1]))
        return []
      }
      if (/^update mvp_conversations set updated_at/i.test(s)) {
        const r = rows.find((x) => x.id === p[1])
        if (r) r.updated_at = p[0]
        return []
      }
      let out = rows.slice()
      const all = !/\bwhere\b/i.test(s)
      if (all) out = out.slice()
      else if (t === 'tenants') out = out.filter((r) => r.slug === p[0])
      else if (t === 'conversations' && /where id = \$1/i.test(s)) out = out.filter((r) => r.id === p[0])
      else if (t === 'messages' && /conversation_id = \$1/i.test(s)) out = out.filter((r) => r.conversation_id === p[0])
      else out = out.filter((r) => r.tenant_slug === p[0])
      const asc = (k: string) => (a: Row, b: Row) => String(a[k]).localeCompare(String(b[k]))
      if (t === 'conversations' && /order by updated_at desc/i.test(s)) out.sort((a, b) => -asc('updated_at')(a, b))
      else out.sort(asc('created_at'))
      if (/order by created_at desc/i.test(s)) out.reverse()
      const lim = s.match(/limit (\d+)/i)
      if (lim) out = out.slice(0, Number(lim[1]))
      return out.map((r) => ({ ...r }))
    },
  }
}

let current: Promise<Sql> | null = null
let ready: Promise<void> | null = null

export function getSql(): Promise<Sql> {
  if (!current) {
    const mode = storageMode()
    current = mode === 'pg' ? connectPg(databaseUrl()!) : mode === 'sqlite' ? connectSqlite(process.env.MVP_SQLITE!) : Promise.resolve(connectMemory())
  }
  return current
}

export async function ensureSchema(sql: Sql): Promise<void> {
  if (!ready) {
    ready = (async () => {
      for (const stmt of SCHEMA) await sql.query(stmt)
    })().catch((e) => { ready = null; throw e })
  }
  return ready
}

/** Tests only: drop the cached connection so the next call starts empty. */
export function _resetDb(): void {
  current = null
  ready = null
}
