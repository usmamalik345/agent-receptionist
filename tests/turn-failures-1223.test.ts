import { test } from 'node:test'
import assert from 'node:assert/strict'
import { POST, extractBookingState, fixReasks, nextQuestion, isAudioCheck, _resetLimits, _resetCooldown } from '../api/chat.ts'
import { metaKind } from '../server/platform/agents/meta.ts'
import { callCenterTurn } from '../api/_lib/mvpCallCenter.ts'

const dec17 = [
  { role: 'assistant' as const, content: "Hi, you're through to MM Dental Care, this is Mia. How can I help?" },
  { role: 'user' as const, content: 'Can I book a check-up on 21 December at 11 am?' },
  { role: 'assistant' as const, content: 'Which practice would you like to visit, Uppingham Road or Upperton Road?' },
  { role: 'user' as const, content: 'Upperton Road please.' },
  { role: 'assistant' as const, content: '11:00 is available at Upperton Road on Monday 21 December, so could I please have your full name?' },
  { role: 'user' as const, content: 'Ali Khan' },
  { role: 'assistant' as const, content: 'Thanks Ali, and could I please have your phone number?' },
]

test('17 Dec: name and phone already given are both known, and a name re-ask is replaced by the read-back', () => {
  const users = dec17.filter((m) => m.role === 'user').map((m) => m.content).concat(['07700 900123'])
  const st = extractBookingState(users, dec17)
  assert.equal(st.name, 'Ali Khan')
  assert.equal(st.phone, '07700 900123')
  const fx = fixReasks('May I have your full name, please?', st)
  assert.equal(fx.fixed, true)
  assert.doesNotMatch(fx.text, /your full name/i)
  assert.match(fx.text, /Shall I book that for you/)
  assert.match(fx.text, /Ali Khan/)
})

test('re-ask of a missing detail is left alone', () => {
  const st = { treatment: 'Check-up', location: 'Upperton Road Practice' }
  assert.equal(fixReasks('Could I have your full name, please?', st).fixed, false)
  assert.match(nextQuestion(st), /day and time/)
})

test('19 Dec: "can you hear me" is an audio check, not a notes question', () => {
  assert.equal(isAudioCheck('can you hear me'), true)
  assert.equal(isAudioCheck('Hello, are you there?'), true)
  assert.equal(isAudioCheck('Can I book a check-up?'), false)
  assert.equal(metaKind('can you hear me'), 'audio_check')
})

test('call center: line check, order status and callback get direct replies', () => {
  const a = callCenterTurn('callcenter', [], 'Hi, can you hear me?', 'SwiftCare')
  assert.match(a!.reply, /I can hear you/)
  const b = callCenterTurn('callcenter', [], 'Where is my order? My order number is 4521', 'SwiftCare')
  assert.match(b!.reply, /4521/)
  const c = callCenterTurn('callcenter', [], 'Please call me back, my name is Sara and my number is 050 123 4567', 'SwiftCare')
  assert.equal(c!.outcome.disposition, 'CALLBACK')
  assert.match(c!.reply, /Sara/)
})

test('POST: when every model fails the caller still gets a 200 reply that continues the booking', async () => {
  const saved = { ...process.env }
  process.env.LLM_PROVIDER = 'groq'; process.env.LLM_API_KEY = 'x'; process.env.LLM_MODEL = 'openai/gpt-oss-120b'
  delete process.env.FALLBACK_LLM_PROVIDER; delete process.env.FALLBACK_LLM_API_KEY; delete process.env.GEMINI_API_KEY
  const realFetch = globalThis.fetch
  let calls = 0
  globalThis.fetch = (async () => { calls++; return new Response('{"error":"bad"}', { status: 400 }) }) as typeof fetch
  _resetLimits(); _resetCooldown()
  try {
    const res = await POST(new Request('http://localhost/api/chat', { method: 'POST', body: JSON.stringify({ sid: 'test-fail-1223', tenant: 'mm-dental-care', text: '07700 900123', history: dec17 }) }))
    assert.equal(res.status, 200)
    const b = await res.json() as { ok: boolean; text: string }
    assert.equal(b.ok, true)
    assert.match(b.text, /Shall I book that for you/)
    assert.ok(calls >= 2, 'should try the backup Groq model after a 400')
  } finally {
    globalThis.fetch = realFetch
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]
    Object.assign(process.env, saved)
    _resetLimits(); _resetCooldown()
  }
})

test('POST: chip "Can I book a check-up?" gets a reply even if the model errors', async () => {
  const saved = { ...process.env }
  process.env.LLM_PROVIDER = 'groq'; process.env.LLM_API_KEY = 'x'
  const realFetch = globalThis.fetch
  globalThis.fetch = (async () => { throw new TypeError('fetch failed') }) as typeof fetch
  _resetLimits(); _resetCooldown()
  try {
    const res = await POST(new Request('http://localhost/api/chat', { method: 'POST', body: JSON.stringify({ sid: 'test-chip-1223', tenant: 'mm-dental-care', text: 'Can I book a check-up?', history: [] }) }))
    assert.equal(res.status, 200)
    const b = await res.json() as { text: string }
    assert.match(b.text, /practice/i)
  } finally {
    globalThis.fetch = realFetch
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]
    Object.assign(process.env, saved)
    _resetLimits(); _resetCooldown()
  }
})
