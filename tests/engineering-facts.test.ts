/** The demo "How it's tested" panel must quote the committed harness report and label mock runs honestly. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { engineeringCopyStrings, engineeringView, formatMeasuredAt, type LatencyReport } from '../src/console/engineeringFacts.ts'

const raw = JSON.parse(readFileSync(new URL('../evals/reports/latency-harness-latest.json', import.meta.url), 'utf8')) as LatencyReport

test('measured time formats without a punctuation dash', () => {
  assert.equal(formatMeasuredAt('2026-12-07T09:03:18.794Z'), '7 Dec 2026, 09:03 UTC')
  assert.equal(formatMeasuredAt('not-a-date'), 'not-a-date')
})

test('panel quotes the committed mock report and does not call it end to end response time', () => {
  assert.equal(raw.mode, 'mock')
  assert.equal(raw.calls_provider, false)
  assert.equal(raw.platform.cases, 297)
  assert.equal(raw.platform.cases_passed, 297)
  assert.equal(raw.platform.turns, 737)
  assert.equal(raw.platform.turns_passed, 737)
  assert.equal(raw.platform.turn_latency_ms.p50, 0.18)
  assert.equal(raw.platform.turn_latency_ms.p95, 0.54)
  assert.equal(raw.platform.turn_latency_ms.n, 737)

  const view = engineeringView(raw)
  assert.equal(view.mockPipeline, true)
  assert.equal(view.casesValue, '297/297')
  assert.equal(view.turnsValue, '737/737')
  assert.equal(view.p50Value, '0.18 ms')
  assert.equal(view.p95Value, '0.54 ms')
  assert.equal(view.benchmarkTitle, 'Mock LLM pipeline benchmark')
  assert.match(view.benchmarkDetail, /Not end to end response time/)
  assert.match(view.containerBody, /does not deploy/)
  assert.match(view.containerBody, /does not call a language model/)
  assert.match(view.latencyBody, /latency:eval/)
  assert.match(view.measuredLine, /7 Dec 2026, 09:03 UTC/)
  assert.match(view.modelLine, /not measured/)
  for (const s of engineeringCopyStrings(view)) {
    assert.doesNotMatch(s, /[—–]/, s)
    assert.doesNotMatch(s, / - /, s)
  }
})

test('a provider run is not labeled as the mock benchmark', () => {
  const groq: LatencyReport = {
    ...raw,
    mode: 'groq',
    calls_provider: true,
    provider: 'groq',
    platform: {
      ...raw.platform,
      turn_latency_ms: { p50: 120.5, p95: 400, n: 10 },
      cases_passed: 9,
      cases: 10,
    },
  }
  const view = engineeringView(groq)
  assert.equal(view.mockPipeline, false)
  assert.equal(view.benchmarkTitle, 'groq pipeline benchmark')
  assert.doesNotMatch(view.benchmarkDetail, /mock language model/)
  assert.equal(view.casesValue, '9/10')
  assert.equal(view.p50Value, '120.5 ms')
  assert.equal(view.p95Value, '400 ms')
  assert.doesNotMatch(view.modelLine, /not measured/)
})

test('the console keeps a Testing section on its own key', () => {
  const src = readFileSync(new URL('../src/console/ConsoleApp.tsx', import.meta.url), 'utf8')
  assert.match(src, /id: 'engineering'/)
  assert.match(src, /label: 'Testing'/)
  assert.match(src, /key: '6'/)
  assert.match(src, /<EngineeringView \/>/)
})
