/** Provider selection for the latency harness. No network, no .env, keys must not appear in notes. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { parseCaseLine, percentile, selectHarnessProvider } from '../scripts/llm-latency-harness.mts'

const SECRET = 'super-secret-key-should-not-leak'

test('no key selects the mock responder and says so', () => {
  const c = selectHarnessProvider({})
  assert.equal(c.mode, 'mock')
  assert.equal(c.callsProvider, false)
  assert.match(c.note, /mock/i)
  assert.equal(c.clientEnv.LLM_PROVIDER, 'mock')
  assert.equal(c.clientEnv.LLM_API_KEY, undefined)
})

test('GitHub Actions ignores a real key and does not put it on the client env', () => {
  const c = selectHarnessProvider({
    GITHUB_ACTIONS: 'true',
    LLM_PROVIDER: 'groq',
    LLM_API_KEY: SECRET,
    GROQ_API_KEY: 'gsk-another-secret',
    GEMINI_API_KEY: 'gem-secret',
  })
  assert.equal(c.mode, 'mock')
  assert.equal(c.callsProvider, false)
  assert.equal(c.clientEnv.LLM_API_KEY, undefined)
  assert.equal(JSON.stringify(c.clientEnv).includes(SECRET), false)
  assert.equal(c.note.includes(SECRET), false)
  assert.match(c.note, /GitHub Actions/)
})

test('GEMINI_API_KEY alone uses the Gemini free tier', () => {
  const c = selectHarnessProvider({ GEMINI_API_KEY: 'gem-key' })
  assert.equal(c.mode, 'gemini')
  assert.equal(c.callsProvider, true)
  assert.equal(c.clientEnv.LLM_PROVIDER, 'gemini')
  assert.equal(c.clientEnv.LLM_API_KEY, 'gem-key')
  assert.equal(c.note.includes('gem-key'), false)
})

test('GOOGLE_API_KEY is accepted as a Gemini key', () => {
  const c = selectHarnessProvider({ GOOGLE_API_KEY: 'goog-key' })
  assert.equal(c.mode, 'gemini')
  assert.equal(c.clientEnv.LLM_API_KEY, 'goog-key')
})

test('GROQ_API_KEY alone uses the Groq free tier', () => {
  const c = selectHarnessProvider({ GROQ_API_KEY: 'gsk-key' })
  assert.equal(c.mode, 'groq')
  assert.equal(c.callsProvider, true)
  assert.equal(c.clientEnv.LLM_PROVIDER, 'groq')
  assert.equal(c.clientEnv.LLM_API_KEY, 'gsk-key')
})

test('when both free-tier alias keys are set and LLM_PROVIDER is unset, Gemini is used', () => {
  const c = selectHarnessProvider({ GEMINI_API_KEY: 'gem', GROQ_API_KEY: 'gsk' })
  assert.equal(c.mode, 'gemini')
  assert.equal(c.clientEnv.LLM_API_KEY, 'gem')
})

test('explicit LLM_PROVIDER wins over the other alias key', () => {
  const c = selectHarnessProvider({ LLM_PROVIDER: 'groq', GEMINI_API_KEY: 'gem', GROQ_API_KEY: 'gsk' })
  assert.equal(c.mode, 'groq')
  assert.equal(c.clientEnv.LLM_API_KEY, 'gsk')
})

test('LLM_PROVIDER=groq prefers LLM_API_KEY over GROQ_API_KEY', () => {
  const c = selectHarnessProvider({ LLM_PROVIDER: 'groq', LLM_API_KEY: 'primary', GROQ_API_KEY: 'alias' })
  assert.equal(c.clientEnv.LLM_API_KEY, 'primary')
})

test('LLM_API_KEY without a known provider stays mock and does not guess an endpoint', () => {
  const c = selectHarnessProvider({ LLM_API_KEY: 'might-be-paid' })
  assert.equal(c.mode, 'mock')
  assert.equal(c.callsProvider, false)
  assert.match(c.note, /refusing to guess/)
  assert.equal(c.clientEnv.LLM_API_KEY, undefined)
})

test('LLM_PROVIDER=gemini with no key falls back to mock and says so', () => {
  const c = selectHarnessProvider({ LLM_PROVIDER: 'gemini' })
  assert.equal(c.mode, 'mock')
  assert.equal(c.callsProvider, false)
  assert.match(c.note, /no API key/)
})

test('openai-compatible is allowed without a key, but not inside GitHub Actions', () => {
  const local = selectHarnessProvider({ LLM_PROVIDER: 'openai-compatible', LLM_BASE_URL: 'http://127.0.0.1:11434/v1' })
  assert.equal(local.mode, 'openai-compatible')
  assert.equal(local.callsProvider, true)
  assert.equal(local.clientEnv.LLM_BASE_URL, 'http://127.0.0.1:11434/v1')
  const ci = selectHarnessProvider({ GITHUB_ACTIONS: 'true', LLM_PROVIDER: 'openai-compatible' })
  assert.equal(ci.mode, 'mock')
  assert.equal(ci.callsProvider, false)
})

test('real providers get a request cap so a free tier cannot be hammered by accident', () => {
  const c = selectHarnessProvider({ LLM_PROVIDER: 'groq', LLM_API_KEY: 'k' })
  assert.equal(c.clientEnv.LLM_MAX_REQUESTS, '200')
  const raised = selectHarnessProvider({ LLM_PROVIDER: 'groq', LLM_API_KEY: 'k', LLM_MAX_REQUESTS: '40' })
  assert.equal(raised.clientEnv.LLM_MAX_REQUESTS, '40')
})

test('percentile matches the platform eval nearest-rank index and is null when empty', () => {
  assert.equal(percentile([], 50), null)
  assert.equal(percentile([10], 95), 10)
  const xs = Array.from({ length: 100 }, (_, i) => i + 1)
  assert.equal(percentile(xs, 50), 50)
  assert.equal(percentile(xs, 95), 95)
})

test('a contributed case line is rejected when a field name is wrong', () => {
  assert.throws(() => parseCaseLine({ id: 'x', tenant: 't', vertical: 'hotel', category: 'hours', turns: [{ say: 'hi', expect: { must_include: ['9'] } }] }, 'line 1'), /unknown expect.must_include/)
})

test('a contributed case line accepts the documented shape', () => {
  const c = parseCaseLine({
    id: 'example-hours',
    tenant: 'abbey-dental-studio',
    vertical: 'dental',
    category: 'hours',
    turns: [{ say: 'What time do you close on Friday?', expect: { agent: 'faq', intent: 'hours', tools: ['get_hours'], must: ['9am to 4pm'] } }],
  }, 'line 1')
  assert.equal(c.id, 'example-hours')
  assert.equal(c.turns[0].expect.tools?.[0], 'get_hours')
})
