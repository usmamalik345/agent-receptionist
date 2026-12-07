/** Voice turn pipeline on the knowledge desk's hybrid RAG: cited chunks, gate refusals, booking untouched. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { retrieve } from '../server/agents/retrieval.ts'
import { createMockClient, type LlmClient } from '../server/llm.ts'
import { Platform } from '../server/platform/orchestrator.ts'
import { loadTenants } from '../server/platform/registry.ts'
import { mmDentalBusiness } from '../src/businesses/mm-dental.ts'
import { indexFor } from '../src/lib/rag/answer.ts'
import { retrieveForVoice } from '../src/lib/rag/voice.ts'

const { tenants } = loadTenants()
const FROZEN = () => new Date('2026-11-25T09:00:00Z')

function countingLlm(): { llm: LlmClient; calls: () => number } {
  const base = createMockClient()
  let n = 0
  const llm: LlmClient = { ...base, complete: (req) => { n++; return base.complete(req) } }
  return { llm, calls: () => n }
}

function call(tenantId: string, llm: LlmClient = createMockClient()) {
  const p = new Platform({ tenants, llm, now: FROZEN })
  const { callId } = p.start(tenantId)
  return { p, say: (text: string) => p.turn(tenantId, callId, text) }
}

type Rt = { ids: string[]; chunks: string[]; decision: string; grounded: boolean; considered: Array<{ chunkId: string; passes: boolean }> }
const rt = (r: { trace: unknown }) => (r.trace as { retrieval?: Rt }).retrieval
const citations = (r: { trace: unknown }) => (r.trace as { citations?: string[] }).citations ?? []

test('voice (Erth): an info question is answered from the cited chunk; citation in the trace, not spoken', async () => {
  const { say } = call('erth-abu-dhabi')
  const r = await say('Is there parking?')
  assert.equal(r.agent, 'faq')
  assert.equal(rt(r)?.decision, 'answer')
  assert.deepEqual(rt(r)?.chunks, ['faq:0#0'])
  assert.deepEqual(citations(r), ['faq:0'])
  assert.match(r.text, /parking/i)
  assert.doesNotMatch(r.text, /\[|faq:/)
  assert.ok(r.tools.some((t) => t.tool === 'search_knowledge' && t.ok))
})

test('voice (Erth): a question no note covers is refused with no model call and no citation', async () => {
  const { llm, calls } = countingLlm()
  const { say } = call('erth-abu-dhabi', llm)
  const r = await say('Do you have a rooftop helipad?')
  assert.equal(rt(r)?.decision, 'refuse')
  assert.equal(rt(r)?.grounded, false)
  assert.deepEqual(rt(r)?.chunks, [])
  assert.deepEqual(citations(r), [])
  assert.match(r.text, /won't guess/)
  assert.doesNotMatch(r.text, /helipad is|we have a helipad/i)
  assert.equal(calls(), 0)
  assert.equal(r.escalated, false)
})

test('voice: two refusals in a row hand the caller to the team', async () => {
  const { say } = call('erth-abu-dhabi')
  await say('Do you have a rooftop helipad?')
  const r = await say('Is there a casino on the roof?')
  assert.equal(r.escalated, true)
})

test('voice: a misheard fragment is asked again, not refused', async () => {
  const { say } = call('erth-abu-dhabi')
  const r = await say('blue elephant trombone')
  assert.equal(rt(r)?.decision, 'empty')
  assert.match(r.text, /didn't quite catch that/)
})

test('voice: spoken fillers do not turn an answerable question into a refusal', async () => {
  const { say } = call('mm-dental-care')
  const r = await say('Sorry, is there parking?')
  assert.equal(rt(r)?.decision, 'answer')
  assert.deepEqual(citations(r), ['faq:5'])
})

test('voice: another business named in the question is refused, not answered with this business phone', async () => {
  const { say } = call('erth-abu-dhabi')
  const r = await say('What is the phone number for MM Dental Care?')
  assert.equal(rt(r)?.decision, 'refuse')
  assert.doesNotMatch(r.text, /\+971/)
})

test('voice: booking requests still go to the booking flow, not RAG', async () => {
  const { say } = call('erth-abu-dhabi')
  const r = await say('I would like to book a room for Friday night.')
  assert.equal(r.agent, 'booking')
  assert.equal(rt(r), undefined)
  assert.ok(!r.tools.some((t) => t.tool === 'search_knowledge'))
})

test('voice: hours stay on the get_hours config tool', async () => {
  const { say } = call('mm-dental-care')
  const r = await say('What time does Uppingham Road close on Tuesday?')
  assert.ok(r.tools.some((t) => t.tool === 'get_hours'))
  assert.equal(rt(r), undefined)
})

test('voice: one index per tenant, built once and reused', () => {
  const erth = tenants.get('erth-abu-dhabi')!
  const a = indexFor(erth)
  assert.equal(indexFor(erth), a)
  const r = retrieveForVoice(a, 'Do you have wifi?')
  assert.equal(r.decision, 'answer')
  assert.equal(r.passages[0].id, 'faq:1')
  assert.equal(r.passages[0].chunkId, 'faq:1#0')
})

test('legacy voice retrieval (BusinessConfig) uses the same gate: answerable cites, unanswerable refuses', () => {
  const ok = retrieve(mmDentalBusiness, 'Are you taking new patients?')
  assert.equal(ok.decision, 'answer')
  assert.equal(ok.passages[0].id, 'faq:0')
  assert.equal(ok.passages[0].chunkId, 'faq:0#0')
  const no = retrieve(mmDentalBusiness, 'Do you have a rooftop helipad?')
  assert.equal(no.decision, 'refuse')
  assert.equal(no.grounded, false)
  assert.deepEqual(no.passages, [])
  assert.ok(no.considered.length > 0 && no.considered.every((c) => !c.passes))
})
