/** LiveKit token routes (tenant scope, auth, missing env, rate limit) and the worker turn adapter with mocked STT/TTS. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import express from 'express'
import { LruCache } from '../server/cache.ts'
import { createAuth } from '../server/auth/http.ts'
import { hashPassword } from '../server/auth/password.ts'
import { MemoryUserRepo } from '../server/auth/users.ts'
import { mountLivekitRoutes } from '../server/livekit/http.ts'
import { annotateVoiceLatency, createVoiceTurnMeter } from '../server/livekit/latency.ts'
import { PlatformLlmPlaceholder, VOICE_ACK } from '../server/livekit/placeholderLlm.ts'
import { llm } from '@livekit/agents'
import { runAdaptedTurn, VoiceSession } from '../server/livekit/session.ts'
import { jobRoomIdentity, resolveTenantId, roomNameFor } from '../server/livekit/tenant.ts'
import { assertRoomBelongsToTenant, livekitConfigured, mintLivekitToken, readLivekitConfig } from '../server/livekit/token.ts'
import { silentLogger } from '../server/platform/logger.ts'
import { mountPlatformRoutes } from '../server/platform/http.ts'
import { Platform } from '../server/platform/orchestrator.ts'
import { loadTenants } from '../server/platform/registry.ts'

const SECRET = 'test-secret-'.padEnd(48, 'x')
const FAST = { N: 1 << 10 }
const PW = 'correct horse battery'
const { tenants } = loadTenants()
const LK = { url: 'wss://example.livekit.cloud', apiKey: 'devkey', apiSecret: 'devsecret-'.padEnd(32, 's') }

function decodePayload(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) as Record<string, unknown>
}

test('jobRoomIdentity: prefers job.room when ctx.room is still empty', () => {
  const emptyRoom = { name: '', metadata: '' }
  const identified = jobRoomIdentity(
    { room: { name: 'erth-abu-dhabi-smoke-1', metadata: '{"tenantId":"erth-abu-dhabi"}' } },
    emptyRoom,
  )
  assert.equal(identified.name, 'erth-abu-dhabi-smoke-1')
  assert.equal(identified.metadata, '{"tenantId":"erth-abu-dhabi"}')
  const afterConnect = jobRoomIdentity({ room: { name: '' } }, { name: 'erth-abu-dhabi-live', metadata: '  ' })
  assert.equal(afterConnect.name, 'erth-abu-dhabi-live')
  assert.equal(afterConnect.metadata, '')
})

test('resolveTenantId: metadata, exact name, prefix (longest wins), fallback, unknown', () => {
  const known = ['erth-abu-dhabi', 'erth', 'mm-dental-care']
  assert.equal(resolveTenantId({ roomName: 'playground', metadata: '{"tenantId":"mm-dental-care"}', known }), 'mm-dental-care')
  assert.equal(resolveTenantId({ roomName: 'erth-abu-dhabi', known }), 'erth-abu-dhabi')
  assert.equal(resolveTenantId({ roomName: 'erth-abu-dhabi-a1b2c3', known }), 'erth-abu-dhabi', 'longest prefix, not erth')
  assert.equal(resolveTenantId({ roomName: 'random-room', known, fallback: 'erth-abu-dhabi' }), 'erth-abu-dhabi')
  assert.equal(resolveTenantId({ roomName: 'random-room', known }), null)
  assert.equal(resolveTenantId({ roomName: 'x', metadata: 'not-json', known }), null)
  assert.ok(roomNameFor('erth-abu-dhabi', 'test1').startsWith('erth-abu-dhabi-'))
  assert.equal(assertRoomBelongsToTenant('erth-abu-dhabi-zz', 'erth-abu-dhabi'), true)
  assert.equal(assertRoomBelongsToTenant('mm-dental-care', 'erth-abu-dhabi'), false)
})

test('readLivekitConfig: all three vars required; values are not part of the boolean helper', () => {
  assert.equal(livekitConfigured({}), false)
  assert.equal(livekitConfigured({ LIVEKIT_URL: 'wss://x', LIVEKIT_API_KEY: 'k' }), false)
  assert.deepEqual(readLivekitConfig({ LIVEKIT_URL: '  wss://x  ', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's' }), {
    url: 'wss://x',
    apiKey: 'k',
    apiSecret: 's',
  })
})

test('mintLivekitToken: JWT joins the tenant room and does not embed the API secret in the payload', async () => {
  const minted = await mintLivekitToken(LK, { tenantId: 'erth-abu-dhabi', identity: 'demo-1', roomName: 'erth-abu-dhabi-test' })
  assert.equal(minted.url, LK.url)
  assert.equal(minted.roomName, 'erth-abu-dhabi-test')
  const payload = decodePayload(minted.token)
  const video = payload.video as { room?: string; roomJoin?: boolean }
  assert.equal(video.room, 'erth-abu-dhabi-test')
  assert.equal(video.roomJoin, true)
  assert.equal(payload.sub, 'demo-1')
  const raw = JSON.stringify(payload)
  assert.equal(raw.includes(LK.apiSecret), false)
})

async function authedApp(o: { auth?: boolean; livekit?: typeof LK | null } = {}) {
  const users = new MemoryUserRepo()
  const hash = await hashPassword(PW, FAST)
  await users.upsert({ email: 'admin@example.com', passwordHash: hash, role: 'admin', tenantId: null })
  await users.upsert({ email: 'front@erth.example', passwordHash: hash, role: 'staff', tenantId: 'erth-abu-dhabi' })
  const app = express()
  app.use(express.json())
  const platform = new Platform({ tenants, traceSink: () => {}, cache: new LruCache(60_000), now: () => new Date('2026-11-25T09:00:00Z') })
  const auth = o.auth === false ? undefined : createAuth({ users, secret: SECRET, logger: silentLogger })
  mountPlatformRoutes(app, platform, { logger: silentLogger, tenantErrors: [], auth, livekit: o.livekit === undefined ? LK : o.livekit })
  const srv = app.listen(0)
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`
  const call = (path: string, init: RequestInit & { cookie?: string } = {}) =>
    fetch(`${base}${path}`, { ...init, headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), ...(init.cookie ? { cookie: init.cookie } : {}), ...(init.headers as Record<string, string> | undefined) } })
  const login = async (email: string) => {
    const r = await call('/api/v1/auth/login', { method: 'POST', body: JSON.stringify({ email, password: PW }) })
    const set = r.headers.get('set-cookie') ?? ''
    return { r, cookie: set.split(';')[0] }
  }
  return { call, login, close: () => srv.close() }
}

test('token endpoint: missing LiveKit env -> 503 and status.configured is false', async () => {
  const s = await authedApp({ auth: false, livekit: null })
  try {
    const st = await (await s.call('/api/v1/livekit/status')).json()
    assert.equal(st.configured, false)
    const r = await s.call('/api/v1/livekit/token', { method: 'POST', body: JSON.stringify({ tenantId: 'erth-abu-dhabi' }) })
    assert.equal(r.status, 503)
    const body = await r.json()
    assert.equal(body.error, 'livekit is not configured')
    assert.equal(JSON.stringify(body).includes(LK.apiSecret), false)
  } finally {
    s.close()
  }
})

test('token endpoint (demo mode): mints a token for a known tenant; rejects unknown tenant and cross-tenant room names', async () => {
  const s = await authedApp({ auth: false })
  try {
    const st = await (await s.call('/api/v1/livekit/status')).json()
    assert.equal(st.configured, true)
    const r = await s.call('/api/v1/livekit/token', { method: 'POST', body: JSON.stringify({ tenantId: 'erth-abu-dhabi' }) })
    assert.equal(r.status, 200)
    const body = await r.json()
    assert.equal(body.ok, true)
    assert.equal(body.tenantId, 'erth-abu-dhabi')
    assert.match(body.roomName, /^erth-abu-dhabi-/)
    assert.equal(typeof body.token, 'string')
    assert.equal(JSON.stringify(body).includes(LK.apiSecret), false)
    assert.equal((await s.call('/api/v1/livekit/token', { method: 'POST', body: JSON.stringify({ tenantId: 'no-such-tenant' }) })).status, 400)
    assert.equal(
      (await s.call('/api/v1/livekit/token', { method: 'POST', body: JSON.stringify({ tenantId: 'erth-abu-dhabi', roomName: 'mm-dental-care-x' }) })).status,
      400,
    )
  } finally {
    s.close()
  }
})

test('token endpoint (auth on): no session 401; staff cannot mint another tenant; admin can', async () => {
  const s = await authedApp()
  try {
    assert.equal((await s.call('/api/v1/livekit/token', { method: 'POST', body: JSON.stringify({ tenantId: 'erth-abu-dhabi' }) })).status, 401)
    assert.equal((await s.call('/api/v1/livekit/status')).status, 401)
    const staff = (await s.login('front@erth.example')).cookie
    assert.equal((await s.call('/api/v1/livekit/token', { method: 'POST', cookie: staff, body: JSON.stringify({ tenantId: 'erth-abu-dhabi' }) })).status, 200)
    assert.equal((await s.call('/api/v1/livekit/token', { method: 'POST', cookie: staff, body: JSON.stringify({ tenantId: 'mm-dental-care' }) })).status, 403)
    const admin = (await s.login('admin@example.com')).cookie
    assert.equal((await s.call('/api/v1/livekit/token', { method: 'POST', cookie: admin, body: JSON.stringify({ tenantId: 'mm-dental-care' }) })).status, 200)
  } finally {
    s.close()
  }
})

test('token endpoint (demo mode): rate limit returns 429 with Retry-After', async () => {
  const app = express()
  app.use(express.json())
  mountLivekitRoutes(app, { logger: silentLogger, tenants: tenants.keys(), livekit: LK, tokenRatePerMinute: 2, now: () => 0 })
  const srv = app.listen(0)
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`
  try {
    const post = () => fetch(`${base}/api/v1/livekit/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tenantId: 'erth-abu-dhabi' }) })
    assert.equal((await post()).status, 200)
    assert.equal((await post()).status, 200)
    const blocked = await post()
    assert.equal(blocked.status, 429)
    assert.ok(Number(blocked.headers.get('retry-after')) > 0)
  } finally {
    srv.close()
  }
})

test('worker turn adapter: mocked STT/TTS, timings recorded, no caller words on the trace or logs', async () => {
  const traces: object[] = []
  const logs: Array<{ msg: string; fields?: Record<string, unknown> }> = []
  const logger = {
    log(_l: 'info', msg: string, fields?: Record<string, unknown>) { logs.push({ msg, fields }) },
    info(msg: string, fields?: Record<string, unknown>) { logs.push({ msg, fields }) },
    warn() {},
    error() {},
  }
  const platform = new Platform({
    tenants,
    traceSink: (r) => traces.push(r),
    cache: new LruCache(60_000),
    now: () => new Date('2026-11-25T09:00:00Z'),
    logger,
  })
  const session = new VoiceSession(platform, tenants.keys(), { logger })
  assert.equal(session.tenantFor('erth-abu-dhabi-room-9'), 'erth-abu-dhabi')
  const call = session.begin('erth-abu-dhabi')
  assert.match(call.greeting, /Erth/i)

  let ttsFirst = ''
  const stt = {
    async transcribe(audio: { text: string }) {
      await new Promise((r) => setTimeout(r, 8))
      return audio.text
    },
  }
  const tts = {
    async firstByte(text: string) {
      await new Promise((r) => setTimeout(r, 5))
      ttsFirst = text
    },
  }
  const spoken = 'What time is check-in?'
  const out = await runAdaptedTurn(session, { text: spoken }, { stt, tts })
  assert.ok(out.text.length > 0)
  assert.ok(out.chunks.length >= 1)
  assert.equal(out.firstAudioSource, 'tts')
  assert.ok(ttsFirst.length > 0)
  assert.ok(out.latency.sttMs != null && out.latency.sttMs >= 8)
  assert.ok(out.latency.agentMs != null && out.latency.agentMs >= 0)
  assert.ok(out.latency.ttfaMs != null && out.latency.ttfaMs >= (out.latency.sttMs ?? 0))
  assert.ok(out.latency.totalMs >= (out.latency.ttfaMs ?? 0))
  const blob = JSON.stringify({ traces, logs, out })
  assert.equal(blob.includes(spoken), false, 'caller words must not appear in traces or logs')
  const turnLogs = logs.filter((l) => l.msg === 'livekit_turn')
  assert.equal(turnLogs.length, 1)
  assert.equal(turnLogs[0]?.fields?.stt_ms, out.latency.sttMs)
  assert.ok(!('text' in (turnLogs[0]?.fields ?? {})))
  const annotated = annotateVoiceLatency(
    { ...(traces[0] as { type: 'turn' } & Record<string, unknown>), type: 'turn', trace_id: 't', call_id: call.callId, turn_id: 1, ts: '', source: 'server', business: 'erth-abu-dhabi', channel: 'voice', route: null, router: null, spans: [], stt_ms: null, endpointing_ms: null, llm_ttft_ms: null, tts_ttfb_ms: null, ttfa_ms: null, first_audio_ready_ms: null, tokens: null, tts_chars: null, tool_calls: [], intent: null, outcome: null, step_before: null, step_after: null, failed_clarification: false, handoff: false, fallback: null, model: null, reply_chars: null, error: null, user_text: spoken } as never,
    out.latency,
  )
  assert.equal(annotated.user_text, undefined)
  assert.equal(annotated.stt_ms, out.latency.sttMs)
  session.end()
})

test('voice turn meter: end-of-speech -> STT, agent, TTFA, total', () => {
  let now = 1000
  const m = createVoiceTurnMeter(() => now)
  m.markSpeechEnded()
  now = 1080
  m.markSttFinal()
  m.markAgentStart()
  now = 1200
  m.markAgentEnd()
  now = 1250
  m.markTtsFirstAudio()
  const s = m.snapshot()
  assert.equal(s.sttMs, 80)
  assert.equal(s.agentMs, 120)
  assert.equal(s.ttfaMs, 250)
  assert.equal(s.totalMs, 250)
})

test('voice turn meter: takeTtsFirstAudio logs once per turn; a new meter starts a new turn', () => {
  let now = 0
  const m = createVoiceTurnMeter(() => now)
  m.markSpeechEnded()
  now = 80
  m.markSttFinal()
  m.markAgentStart()
  now = 200
  m.markAgentEnd()
  now = 250
  const first = m.takeTtsFirstAudio()
  assert.equal(first?.sttMs, 80)
  assert.equal(first?.agentMs, 120)
  assert.equal(first?.ttfaMs, 250)
  now = 9000
  assert.equal(m.takeTtsFirstAudio(), null, 'same turn must not reuse the first TTFA')
  const later = m.snapshot()
  assert.equal(later.ttfaMs, 250)
  assert.ok(later.totalMs >= 9000)
  const m2 = createVoiceTurnMeter(() => now)
  m2.markSpeechEnded()
  now = 9100
  m2.markSttFinal()
  m2.markAgentStart()
  now = 9400
  m2.markAgentEnd()
  now = 9500
  const second = m2.takeTtsFirstAudio()
  assert.equal(second?.sttMs, 100)
  assert.equal(second?.agentMs, 300)
  assert.equal(second?.ttfaMs, 500)
})

test('PlatformLlmPlaceholder is an SDK LLM so generateReply is not skipped', () => {
  const placeholder = new PlatformLlmPlaceholder()
  assert.equal(placeholder instanceof llm.LLM, true)
  assert.equal(placeholder.label(), 'platform-orchestrator')
  assert.ok(VOICE_ACK.split(' ').length >= 2)
})

test('voice tuning: calmer Inworld pace, AssemblyAI end-of-turn, one idle process', async () => {
  const { ttsOptions, sttModelOptions, ttsSpeakingRate, WORKER_PROCESS_OPTIONS } = await import('../server/livekit/models.ts')
  assert.deepEqual(ttsOptions({}).modelOptions, { speaking_rate: 0.9 })
  assert.equal(ttsOptions({}).model, 'inworld/inworld-tts-2-flash')
  assert.equal(ttsOptions({ LIVEKIT_TTS_SPEAKING_RATE: '0.8', LIVEKIT_TTS_VOICE: 'Olivia' }).modelOptions.speaking_rate, 0.8)
  assert.equal(ttsOptions({ LIVEKIT_TTS_VOICE: 'Olivia' }).voice, 'Olivia')
  assert.equal(ttsSpeakingRate({ LIVEKIT_TTS_SPEAKING_RATE: '3' }), 0.9, 'out of range falls back')
  assert.deepEqual(ttsOptions({ LIVEKIT_TTS_MODEL: 'cartesia/sonic-3' }).modelOptions, {})
  assert.ok(Number(sttModelOptions('assemblyai/universal-streaming').max_turn_silence) <= 1500)
  assert.deepEqual(sttModelOptions('deepgram/nova-3'), {})
  assert.equal(WORKER_PROCESS_OPTIONS.numIdleProcesses, 1)
  assert.ok(WORKER_PROCESS_OPTIONS.initializeProcessTimeout >= 20_000)
})

test('one agent per room: a second job sees the existing agent and leaves', async () => {
  const { otherAgentInRoom } = await import('../server/livekit/worker.ts')
  const { ParticipantKind } = await import('@livekit/rtc-node')
  assert.equal(otherAgentInRoom([{ kind: ParticipantKind.STANDARD, identity: 'caller' }], 'agent-me'), null)
  assert.equal(otherAgentInRoom([{ kind: ParticipantKind.STANDARD, identity: 'caller' }, { kind: ParticipantKind.AGENT, identity: 'agent-old' }], 'agent-me'), 'agent-old')
  assert.equal(otherAgentInRoom([{ kind: ParticipantKind.AGENT, identity: 'agent-me' }], 'agent-me'), null)
})

test('prebuilt worker: tenants dir resolves from any depth', async () => {
  const { DEFAULT_TENANTS_DIR, loadTenants } = await import('../server/platform/registry.ts')
  assert.match(DEFAULT_TENANTS_DIR, /config[\\/]tenants$/)
  assert.ok(loadTenants(DEFAULT_TENANTS_DIR).tenants.size > 0)
})
