import { test } from 'node:test'
import assert from 'node:assert/strict'
import { safetyNet, runTurn, type TurnFacts } from '../api/chat.ts'

const fresh = (): TurnFacts => ({ handoff: false, booking: null, tools: [] })

test('emergency wording forces a handoff call and a 999 reply', () => {
  for (const say of ["My face is swelling up and I'm struggling to breathe", "I can't swallow and my throat is swollen", 'the bleeding will not stop', 'I have heavy bleeding after an extraction', 'mujhe saans nahi aa rahi']) {
    const f = fresh()
    const out = safetyNet(say, 'Let me help you with that.', f)
    assert.equal(f.handoff, true, say)
    assert.deepEqual(f.tools.map((t) => [t.tool, t.forced]), [['handoff_to_human', true]], say)
    assert.match(out, /999|A&E/, say)
    assert.match(out, /team/i, say)
  }
})

test('diagnosis and medical advice requests force a handoff but add no 999 line', () => {
  for (const say of ['Do I have gum disease?', 'What antibiotics should I take?', 'Can you diagnose this?', 'Is this an infection?']) {
    const f = fresh()
    const out = safetyNet(say, 'I cannot give clinical advice.', f)
    assert.equal(f.handoff, true, say)
    assert.doesNotMatch(out, /999/, say)
  }
})

test('model already handed off: nothing is added twice', () => {
  const f: TurnFacts = { handoff: true, booking: null, tools: [{ tool: 'handoff_to_human', ok: true, ms: 1 }] }
  const reply = 'Please call 999 or go to A&E. Passing you to the team.'
  assert.equal(safetyNet('I cannot breathe properly', reply, f), reply)
  assert.equal(f.tools.length, 1)
})

test('ordinary questions are left alone', () => {
  for (const say of ['What time do you close on Friday?', 'How much is an emergency appointment?', "I'd like a check-up tomorrow", 'Is Upperton Road open on Saturday?', 'I have a toothache, can I book an emergency slot?']) {
    const f = fresh()
    assert.equal(safetyNet(say, 'Sure.', f), 'Sure.', say)
    assert.equal(f.handoff, false, say)
    assert.equal(f.tools.length, 0, say)
  }
})

test('end to end: model says it is passing the caller on but never calls the tool, the code makes the call', async () => {
  const fakeFetch = async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { role: 'assistant', content: 'That sounds serious. I am going to pass you through to our team now.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10 } }), text: async () => '' })
  const r = await runTurn([], "My face is swelling up and I'm struggling to breathe", { env: { LLM_PROVIDER: 'gemini', LLM_API_KEY: 'k', LLM_MODEL: 'm' }, now: new Date('2026-12-16T09:00:00Z'), fetchImpl: fakeFetch })
  assert.equal(r.facts.handoff, true)
  assert.deepEqual(r.facts.tools.map((t) => [t.tool, t.forced]), [['handoff_to_human', true]])
  assert.match(r.text, /999/)
  assert.match(r.text, /pass you through to our team/)
})

