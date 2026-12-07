#!/usr/bin/env node
/**
 * Pull every public-demo test log (sessions + feedback) from the live site into a local folder.
 *   node scripts/pull-test-logs.mjs [--out DIR] [--base URL] [--full]
 * Auth: DEMO_LOG_ADMIN_KEY env, or the key file at /workspace/.creds/receptionist-logs-admin-key.txt. The key is never printed.
 * Incremental: only blobs changed since the last pull are downloaded (use --full to re-read everything).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > -1 ? process.argv[i + 1] : d }
const BASE = arg('--base', process.env.DEMO_LOG_BASE ?? 'https://agent-receptionist.vercel.app').replace(/\/$/, '')
const OUT = arg('--out', '/workspace/receptionist-launch/logs')
const FULL = process.argv.includes('--full')
const KEY_FILE = process.env.DEMO_LOG_KEY_FILE ?? '/workspace/.creds/receptionist-logs-admin-key.txt'
const KEY = (process.env.DEMO_LOG_ADMIN_KEY ?? (existsSync(KEY_FILE) ? readFileSync(KEY_FILE, 'utf8') : '')).trim()
if (!KEY) { console.error(`No admin key: set DEMO_LOG_ADMIN_KEY or create ${KEY_FILE}`); process.exit(2) }

const statePath = join(OUT, 'state.json')
mkdirSync(OUT, { recursive: true })
const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : {}
const startedAt = new Date()

for (const prefix of ['sessions/', 'feedback/']) {
  const dir = join(OUT, prefix)
  mkdirSync(dir, { recursive: true })
  const after = !FULL && state[prefix] ? new Date(Date.parse(state[prefix]) - 5 * 60_000).toISOString() : ''
  let cursor = null, listed = 0, fetched = 0, errors = 0
  do {
    const u = new URL('/api/logs', BASE)
    u.searchParams.set('prefix', prefix); u.searchParams.set('limit', '200')
    if (cursor) u.searchParams.set('cursor', cursor)
    if (after) u.searchParams.set('after', after)
    const r = await fetch(u, { headers: { authorization: `Bearer ${KEY}` } })
    if (!r.ok) { console.error(`${prefix}: HTTP ${r.status} ${await r.text().catch(() => '')}`.slice(0, 300)); process.exit(1) }
    const j = await r.json()
    for (const it of j.items) {
      listed++
      if (it.error) { errors++; continue }
      if (!it.data) continue
      writeFileSync(join(OUT, it.pathname), JSON.stringify({ ...it.data, _uploadedAt: it.uploadedAt }, null, 2))
      fetched++
    }
    cursor = j.hasMore ? j.cursor : null
  } while (cursor)
  state[prefix] = startedAt.toISOString()
  console.log(`${prefix.padEnd(10)} listed ${listed}, downloaded ${fetched}${errors ? `, read errors ${errors}` : ''}${after ? ` (changed since ${after})` : ' (full)'}`)
}

// Combined JSONL files for quick grepping.
for (const prefix of ['sessions', 'feedback']) {
  const dir = join(OUT, prefix)
  const rows = readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => readFileSync(join(dir, f), 'utf8')).map((s) => JSON.stringify(JSON.parse(s)))
  writeFileSync(join(OUT, `${prefix}.jsonl`), rows.join('\n') + (rows.length ? '\n' : ''))
}
writeFileSync(statePath, JSON.stringify(state, null, 2))
console.log(`saved to ${OUT}`)
