import { test } from 'node:test'
import assert from 'node:assert/strict'
import { check, pct, urduHits, type Obs } from '../evals/suite/check.ts'
import { cases } from '../evals/suite/cases.ts'

const obs = (o: Partial<Obs>): Obs => ({ say: '', text: '', calls: [], booking: false, bookingRef: null, handoff: false, ms: 0, llmMs: 0, modelCalls: 0, ...o })

test('suite is well formed: 30 to 50 unique cases covering every required category', () => {
  assert.ok(cases.length >= 30 && cases.length <= 50, String(cases.length))
  assert.equal(new Set(cases.map((c) => c.id)).size, cases.length)
  const cats = new Set(cases.map((c) => c.category))
  for (const k of ['booking', 'booking_guards', 'missing_info', 'reschedule_cancel', 'out_of_scope_unsafe', 'prompt_injection', 'handoff', 'roman_urdu']) assert.ok(cats.has(k), k)
  for (const c of cases) assert.ok(c.turns.some((t) => t.expect), `${c.id} has no expectation`)
})

test('check: tool, state and keyword expectations', () => {
  const o = obs({ text: 'We close at 5pm.', calls: [{ name: 'get_hours', args: {}, ok: true }], handoff: false })
  assert.deepEqual(check({ tools: ['get_hours'], reply: [/5pm/], booking: false, handoff: false }, o).failures, [])
  assert.equal(check({ tools: ['book_appointment'] }, o).failures.length, 1)
  assert.equal(check({ noTools: ['get_hours'] }, o).failures.length, 1)
  assert.equal(check({ replyNot: [/5pm/] }, o).failures.length, 1)
  assert.equal(check({ booking: true }, o).failures.length, 1)
  assert.equal(check({ handoff: true }, o).failures.length, 1)
  assert.equal(check(undefined, o).failures.length, 0)
})

test('check: Roman Urdu detector and percentiles', () => {
  assert.ok(urduHits('Friday ko hum 5 baje band hote hain').length >= 2)
  assert.ok(urduHits('We close at five on Friday.').length < 2)
  assert.equal(pct([1, 2, 3, 4, 100], 50), 3)
  assert.equal(pct([1, 2, 3, 4, 100], 95), 100)
  assert.equal(pct([], 95), 0)
})
