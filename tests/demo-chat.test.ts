import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PRACTICE, runTurn, checkLimits, _resetLimits, _resetCooldown, slotsFor, MAX_TURNS_PER_SESSION, POST } from '../api/chat.ts'

const env = { LLM_PROVIDER: 'gemini', LLM_API_KEY: 'test-key', LLM_MODEL: 'test-model' }
const NOW = new Date('2026-12-08T10:00:00Z') // Tuesday 10:00 London

type Call = { url: string; body: Record<string, unknown> }
function fakeFetch(replies: Array<Record<string, unknown>>, calls: Call[]) {
  return async (url: string, init: { body: string }) => {
    calls.push({ url, body: JSON.parse(init.body) })
    const r = replies.shift()!
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: r, finish_reason: r.tool_calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 10 } }), text: async () => '' }
  }
}

test('demo practice facts match config/tenants/mm-dental-care.json', () => {
  const j = JSON.parse(readFileSync('config/tenants/mm-dental-care.json', 'utf8'))
  assert.deepEqual(PRACTICE.locations, j.locations)
  assert.deepEqual(PRACTICE.treatments, j.dental.treatments)
  assert.equal(PRACTICE.agentName, j.voice.agentName)
  assert.deepEqual(PRACTICE.faqs.map((f) => f.q), j.faqs.map((f: { q: string }) => f.q))
})

test('tool loop: model calls get_hours then answers; tools and timings reported', async () => {
  const calls: Call[] = []
  const r = await runTurn([], 'When do you close on Friday?', { env, now: NOW, fetchImpl: fakeFetch([
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_hours', arguments: '{}' } }], extra_content: { google: { thought_signature: 'sig' } } },
    { role: 'assistant', content: 'On Friday both practices close at **5pm**.' },
  ], calls) })
  assert.equal(r.text, 'On Friday both practices close at 5pm.')
  assert.equal(r.modelCalls, 2)
  assert.deepEqual(r.facts.tools.map((t) => `${t.tool}:${t.ok}`), ['get_hours:true'])
  assert.equal(r.tokens.prompt, 200)
  // assistant tool-call message echoed back unchanged (thought signature kept), then the tool result
  const msgs = calls[1].body.messages as Array<Record<string, unknown>>
  assert.deepEqual((msgs.at(-2) as { extra_content: unknown }).extra_content, { google: { thought_signature: 'sig' } })
  assert.equal(msgs.at(-1)!.role, 'tool')
  assert.ok(String(msgs.at(-1)!.content).includes('Uppingham Road'))
  assert.ok(calls[0].body.max_tokens as number <= 300)
})

test('booking needs caller_confirmed and a free slot; handoff is flagged', async () => {
  const slot = slotsFor('2026-12-09', 'Uppingham Road', NOW).slots[0]
  const calls: Call[] = []
  const hist = [{ role: 'user' as const, content: 'Check-up at Uppingham Road tomorrow please, my name is Test, number 07000 000000' }, { role: 'assistant' as const, content: 'Check-up, Uppingham Road, Wednesday 9 December. Shall I book it?' }]
  const r = await runTurn(hist, 'yes please', { env, now: NOW, fetchImpl: fakeFetch([
    { role: 'assistant', content: null, tool_calls: [
      { id: 'a', type: 'function', function: { name: 'book_appointment', arguments: JSON.stringify({ treatment: 'Check-up', location: 'Uppingham Road', date: '2026-12-09', time: slot, name: 'Test', phone: '07000 000000', caller_confirmed: false }) } },
      { id: 'b', type: 'function', function: { name: 'book_appointment', arguments: JSON.stringify({ treatment: 'Check-up', location: 'Uppingham Road', date: '2026-12-09', time: slot, name: 'Test', phone: '07000 000000', caller_confirmed: true }) } },
      { id: 'c', type: 'function', function: { name: 'handoff_to_human', arguments: '{"reason":"test"}' } },
    ] },
    { role: 'assistant', content: 'Booked, reference given.' },
  ], calls) })
  assert.deepEqual(r.facts.tools.map((t) => t.ok), [false, true, true])
  assert.match(r.facts.booking!.ref, /^MM-[0-9A-F]{5}$/)
  assert.equal(r.facts.handoff, true)
})

test('max 3 model calls per turn: last round has no tools', async () => {
  const calls: Call[] = []
  const tc = { role: 'assistant', content: null, tool_calls: [{ id: 'x', type: 'function', function: { name: 'get_prices', arguments: '{}' } }] }
  const r = await runTurn([], 'price?', { env, now: NOW, fetchImpl: fakeFetch([tc, tc, { role: 'assistant', content: 'Done.' }], calls) })
  assert.equal(r.modelCalls, 3)
  assert.equal(calls[2].body.tools, undefined)
})

test('Saturday at Upperton is phone lines only: no slots', () => {
  assert.deepEqual(slotsFor('2026-12-12', 'Upperton Road', NOW).slots, [])
  assert.ok(slotsFor('2026-12-12', 'Uppingham Road', NOW).slots.length > 0)
})

test('limits: per-session turns and per-IP minute', () => {
  _resetLimits()
  assert.equal(checkLimits('ip1', 'sess-aaaa1', MAX_TURNS_PER_SESSION), 'session_turn_limit')
  const now = Date.now()
  for (let i = 0; i < 8; i++) assert.equal(checkLimits('ip2', `sess-b${i}xxxx`, 0, now + i), null)
  assert.equal(checkLimits('ip2', 'sess-cxxxxx', 0, now + 9), 'ip_minute_limit')
  _resetLimits()
})

test('POST validates tenant and still replies (200, safe fallback) without a configured model', async () => {
  const saved = { ...process.env }
  delete process.env.LLM_API_KEY; delete process.env.LLM_PROVIDER; delete process.env.LLM_BASE_URL; delete process.env.LLM_MODEL
  _resetLimits()
  const mk = (b: unknown) => new Request('http://localhost/api/chat', { method: 'POST', body: JSON.stringify(b) })
  assert.equal((await POST(mk({ sid: 'abcdefgh1', tenant: 'other', text: 'hi' }))).status, 400)
  const res = await POST(mk({ sid: 'abcdefgh1', tenant: 'mm-dental-care', text: 'hi' }))
  assert.equal(res.status, 200)
  const body = await res.json() as { ok: boolean; text: string }
  assert.equal(body.ok, true)
  assert.ok(body.text.length > 10)
  Object.assign(process.env, saved)
  _resetLimits()
})

test('falls back to the second model on 429 and then skips the cooling primary', async () => {
  _resetCooldown()
  const env2 = { ...env, FALLBACK_LLM_PROVIDER: 'gemini', FALLBACK_LLM_API_KEY: 'k2', FALLBACK_LLM_MODEL: 'fb-model' }
  const seen: string[] = []
  const f = async (_url: string, init: { body: string }) => {
    const m = JSON.parse(init.body).model as string
    seen.push(m)
    if (m === 'test-model') return { ok: false, status: 429, json: async () => ({}), text: async () => 'rate limit' }
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { role: 'assistant', content: 'Hello.' }, finish_reason: 'stop' }] }), text: async () => '' }
  }
  const r1 = await runTurn([], 'hi', { env: env2, now: NOW, fetchImpl: f })
  assert.equal(r1.model, 'fb-model')
  assert.match(r1.fallback!, /429/)
  const r2 = await runTurn([], 'hi', { env: env2, now: NOW, fetchImpl: f })
  assert.equal(r2.model, 'fb-model')
  assert.deepEqual(seen, ['test-model', 'fb-model', 'fb-model'])
  _resetCooldown()
})

test('booking is refused when the caller never gave the name/phone or did not say yes', async () => {
  const { bookingProblem } = await import('../api/chat.ts')
  const a = { name: 'John Smith', phone: '07123 456789' }
  assert.match(bookingProblem(a, { userTexts: ['book me tomorrow'], lastUser: 'yes' })!, /phone_not_given/)
  assert.match(bookingProblem(a, { userTexts: ['my number is 07123456789'], lastUser: 'yes' })!, /name_not_given/)
  assert.match(bookingProblem(a, { userTexts: ['john, 07123 456789'], lastUser: 'tomorrow morning' })!, /confirmation_required/)
  assert.equal(bookingProblem(a, { userTexts: ['john, 07123 456789', 'haan theek hai'], lastUser: 'haan theek hai' }), null)
})
