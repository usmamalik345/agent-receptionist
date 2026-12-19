import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  extractBookingState,
  isRomanUrdu,
  matchLocation,
  isCasualFiller,
  runTool,
  runTurn,
  slotsFor,
  systemPrompt,
  modelChain,
  _resetCooldown,
  type TurnFacts,
} from '../api/chat.ts'

const env = { LLM_PROVIDER: 'gemini', LLM_API_KEY: 'test-key', LLM_MODEL: 'test-model' }
const NOW = new Date('2026-12-08T10:00:00Z')

type Call = { url: string; body: Record<string, unknown> }
function fakeFetch(replies: Array<Record<string, unknown>>, calls: Call[]) {
  return async (url: string, init: { body: string }) => {
    calls.push({ url, body: JSON.parse(init.body) })
    const r = replies.shift()!
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: r, finish_reason: r.tool_calls ? 'tool_calls' : 'stop' }],
        usage: { prompt_tokens: 100, completion_tokens: 10 },
      }),
      text: async () => '',
    }
  }
}

// Bug 1: booking state preservation (no name re-asking)
test('Bug 1: extractBookingState preserves name, phone, practice, treatment, date and time across turns', () => {
  const history = [
    { role: 'user' as const, content: 'I need a check-up at Uppingham Road tomorrow at 10:30' },
    { role: 'assistant' as const, content: 'May I take your full name and phone number?' },
    { role: 'user' as const, content: 'Usama Malik, 07123 456789' },
    { role: 'assistant' as const, content: 'Thanks Usama.' },
  ]
  const state = extractBookingState(
    history.filter((m) => m.role === 'user').map((m) => m.content),
    history,
  )
  assert.equal(state.treatment, 'Check-up')
  assert.equal(state.location, 'Uppingham Road Practice')
  assert.equal(state.date, 'tomorrow')
  assert.equal(state.time, '10:30')
  assert.equal(state.name, 'Usama Malik')
  assert.equal(state.phone, '07123 456789')
})

test('Bug 1: extractBookingState captures name given directly after assistant asks for full name', () => {
  const history = [
    { role: 'user' as const, content: 'Book an emergency appointment at Upperton Road' },
    { role: 'assistant' as const, content: 'Could I take your full name please?' },
    { role: 'user' as const, content: 'Ayesha Khan' },
    { role: 'assistant' as const, content: 'And your phone number?' },
  ]
  const state = extractBookingState(['Book an emergency appointment at Upperton Road', 'Ayesha Khan', '07700 900123'], history)
  assert.equal(state.name, 'Ayesha Khan')
  assert.equal(state.phone, '07700 900123')
  assert.equal(state.treatment, 'Emergency appointment')
  assert.equal(state.location, 'Upperton Road Practice')
})

test('Bug 1: runTurn injects Known caller details into system prompt so name is never re-asked', async () => {
  const calls: Call[] = []
  const history = [
    { role: 'user' as const, content: 'Check-up at Uppingham Road tomorrow 10:30' },
    { role: 'assistant' as const, content: 'What is your full name and phone number?' },
    { role: 'user' as const, content: 'Usama Malik, 07123 456789' },
    { role: 'assistant' as const, content: 'Let me check that.' },
  ]
  await runTurn(history, 'yes please', {
    env,
    now: NOW,
    fetchImpl: fakeFetch([{ role: 'assistant', content: 'Booked!' }], calls),
  })
  const sys = String((calls[0].body.messages as Array<{ content: string }>)[0].content)
  assert.match(sys, /Known caller details \(DO NOT re-ask for these\)/)
  assert.match(sys, /name="Usama Malik"/)
  assert.match(sys, /phone="07123 456789"/)
})

// Bug 2: model fallback reliability & history trimming
test('Bug 2: modelChain appends fast Groq 20b backup when primary is Groq 120b', () => {
  const chain = modelChain({
    LLM_PROVIDER: 'groq',
    LLM_MODEL: 'openai/gpt-oss-120b',
    LLM_API_KEY: 'gk',
    FALLBACK_LLM_PROVIDER: 'gemini',
    FALLBACK_LLM_MODEL: 'gemini-flash-lite-latest',
    GEMINI_API_KEY: 'gemk',
  })
  assert.deepEqual(
    chain.map((c) => `${c.provider}:${c.model}`),
    ['groq:openai/gpt-oss-120b', 'gemini:gemini-flash-lite-latest', 'groq:openai/gpt-oss-20b'],
  )
})

test('Bug 2: runTurn retries once on transient 503 when all models fail on first pass', async () => {
  _resetCooldown()
  let attempts = 0
  const f = async () => {
    attempts++
    if (attempts === 1) return { ok: false, status: 503, json: async () => ({}), text: async () => 'high demand' }
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { role: 'assistant', content: 'Hello!' }, finish_reason: 'stop' }] }),
      text: async () => '',
    }
  }
  const r = await runTurn([], 'hello', { env, now: NOW, fetchImpl: f })
  assert.equal(r.text, 'Hello!')
  assert.equal(attempts, 2)
  assert.match(r.fallback!, /retried/)
  _resetCooldown()
})

test('Bug 2: runTurn trims long history sent to LLM while retaining earlier booking details', async () => {
  const calls: Call[] = []
  const history: Array<{ role: 'user' | 'assistant'; content: string }> = [
    { role: 'user', content: 'My name is Usama Malik and phone is 07123 456789' },
    { role: 'assistant', content: 'Got it.' },
  ]
  for (let i = 0; i < 8; i++) {
    history.push({ role: 'user', content: `Question ${i}` })
    history.push({ role: 'assistant', content: `Answer ${i}` })
  }
  await runTurn(history, 'Book Uppingham Road', {
    env,
    now: NOW,
    fetchImpl: fakeFetch([{ role: 'assistant', content: 'Sure.' }], calls),
  })
  const msgs = calls[0].body.messages as Array<{ role: string; content: string }>
  // 1 system + 10 recent history + 1 current user = 12 messages (instead of 20)
  assert.equal(msgs.length, 12)
  assert.match(msgs[0].content, /name="Usama Malik"/)
  assert.match(msgs[0].content, /phone="07123 456789"/)
})

// Bug 3: Roman Urdu detection and turn-level reinforcement
test('Bug 3: isRomanUrdu detects Roman Urdu and ignores plain English', () => {
  assert.equal(isRomanUrdu('Kal shaam ko appointment mil sakti hai?'), true)
  assert.equal(isRomanUrdu('Mujhe emergency appointment chahiye'), true)
  assert.equal(isRomanUrdu('Emergency fees kitni hai?'), true)
  assert.equal(isRomanUrdu('Haan theek hai'), true)
  assert.equal(isRomanUrdu('What time do you close on Friday?'), false)
  assert.equal(isRomanUrdu('Can I book a check-up at Uppingham Road?'), false)
})

test('Bug 3: runTurn reinforces Roman Urdu instruction on Roman Urdu turns and short follow-ups', async () => {
  const calls: Call[] = []
  await runTurn([], 'Kal shaam ko appointment mil sakti hai?', {
    env,
    now: NOW,
    fetchImpl: fakeFetch([{ role: 'assistant', content: 'Ji bilkul, kis practice par?' }], calls),
  })
  assert.match(String((calls[0].body.messages as Array<{ content: string }>)[0].content), /CRITICAL LANGUAGE: Caller is using Roman Urdu/)

  const calls2: Call[] = []
  await runTurn(
    [
      { role: 'user', content: 'Kal shaam ko appointment mil sakti hai?' },
      { role: 'assistant', content: 'Ji bilkul, Uppingham Road ya Upperton Road?' },
    ],
    'Upperton Road',
    {
      env,
      now: NOW,
      fetchImpl: fakeFetch([{ role: 'assistant', content: 'Theek hai, Upperton Road check karti hoon.' }], calls2),
    },
  )
  assert.match(String((calls2[0].body.messages as Array<{ content: string }>)[0].content), /CRITICAL LANGUAGE: Caller is using Roman Urdu/)
})

// Bug 4: fuzzy practice name matching for typos
test('Bug 4: matchLocation resolves typos like Uttarpradesh, Uperton, Uppingam without false positives', () => {
  const u1 = matchLocation('Uttarpradesh')
  assert.ok(u1 && !u1.exact && u1.location.name === 'Upperton Road Practice')
  const u2 = matchLocation('Uperton Road')
  assert.ok(u2 && !u2.exact && u2.location.name === 'Upperton Road Practice')
  const u3 = matchLocation('Uppingam')
  assert.ok(u3 && !u3.exact && u3.location.name === 'Uppingham Road Practice')
  const exact = matchLocation('Upperton Road')
  assert.ok(exact && exact.exact && exact.location.name === 'Upperton Road Practice')

  assert.equal(matchLocation('urgent'), null)
  assert.equal(matchLocation('unfortunately'), null)
  assert.equal(matchLocation('hello'), null)
  assert.equal(matchLocation('check-up tomorrow'), null)

  // slotsFor accepts close typo too
  assert.equal(slotsFor('2026-12-09', 'Uperton', NOW).ok, true)
})

test('Bug 4: runTurn adds typo confirmation hint without dropping booking state', async () => {
  const calls: Call[] = []
  const history = [
    { role: 'user' as const, content: 'I need a check-up tomorrow, my name is Ali Khan 07123 456789' },
    { role: 'assistant' as const, content: 'Which practice would you like, Uppingham Road or Upperton Road?' },
  ]
  await runTurn(history, 'Uttarpradesh', {
    env,
    now: NOW,
    fetchImpl: fakeFetch([{ role: 'assistant', content: 'Did you mean Upperton Road Practice?' }], calls),
  })
  const sys = String((calls[0].body.messages as Array<{ content: string }>)[0].content)
  assert.match(sys, /Practice typo:.*Upperton Road Practice/)
  assert.match(sys, /name="Ali Khan"/)
})

// Bug 5: casual filler never triggers handoff_to_human
test('Bug 5: isCasualFiller detects short filler and blocks handoff_to_human', async () => {
  for (const s of ['lol', 'LOL!', 'haha', 'ok', 'hmm', 'thanks', 'hi']) assert.equal(isCasualFiller(s), true, s)
  for (const s of ['yes please', 'I want to speak to a human', 'my face is swollen']) assert.equal(isCasualFiller(s), false, s)

  const calls: Call[] = []
  const r = await runTurn([], 'lol', {
    env,
    now: NOW,
    fetchImpl: fakeFetch(
      [
        { role: 'assistant', content: null, tool_calls: [{ id: 'h1', type: 'function', function: { name: 'handoff_to_human', arguments: '{"reason":"unclear"}' } }] },
        { role: 'assistant', content: 'Haha, no worries! How can I help you today?' },
      ],
      calls,
    ),
  })
  assert.equal(r.facts.handoff, false)
  assert.equal(r.facts.tools[0].ok, false)
  assert.equal(r.facts.tools[0].error, 'casual_filler_no_handoff')
})

// Bug 6: full pricing strings from tools and prompt rule
test('Bug 6: get_prices returns full emergency fee string and prompt forbids omitting X-ray add-on', () => {
  const facts: TurnFacts = { handoff: false, booking: null, tools: [] }
  const prices = runTool('get_prices', {}, facts, NOW) as { treatments: Array<{ item: string; price: string | null; note?: string }> }
  const emerg = prices.treatments.find((t) => t.item === 'Emergency appointment')!
  assert.equal(emerg.price, '£50 consultation + £10 for any X-rays; treatment charged on top')
  assert.match(emerg.note ?? '', /£10.*X-rays/i)

  const checkup = prices.treatments.find((t) => t.item === 'Check-up')!
  assert.equal(checkup.price, null)
  assert.match(checkup.note ?? '', /not published/i)

  assert.match(systemPrompt(NOW), /£50 consultation plus £10 for any X-rays.*never omit add-on fees/i)
})
