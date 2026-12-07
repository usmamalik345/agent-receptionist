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
  assert.equal(raw.platform.turn_latency_ms.p50, 0.21)
  assert.equal(raw.platform.turn_latency_ms.p95, 0.61)
  assert.equal(raw.platform.turn_latency_ms.n, 737)

  const view = engineeringView(raw)
  assert.equal(view.mockPipeline, true)
  assert.equal(view.casesValue, '297/297')
  assert.equal(view.turnsValue, '737/737')
  assert.equal(view.p50Value, '0.21 ms')
  assert.equal(view.p95Value, '0.61 ms')
  assert.equal(view.benchmarkTitle, 'Mock LLM pipeline benchmark')
  assert.match(view.benchmarkDetail, /Not end to end response time/)
  assert.match(view.containerBody, /does not deploy/)
  assert.match(view.containerBody, /does not call a language model/)
  assert.match(view.latencyBody, /latency:eval/)
  assert.match(view.measuredLine, /7 Dec 2026, 12:35 UTC/)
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

test('the real Gemini block is labeled real, separate from mock, and has no dashes', async () => {
  const { realLatencyView } = await import('../src/console/realLatency.ts')
  const real = JSON.parse(readFileSync(new URL('../evals/reports/latency-gemini-relaxed-budget-2026-12-07.json', import.meta.url), 'utf8'))
  assert.equal(real.mode, 'gemini')
  assert.equal(real.calls_provider, true)
  const v = realLatencyView(real)
  assert.equal(v.valid, true)
  assert.match(v.title, /Real Gemini network latency/)
  assert.match(v.detail, /separate from the mock CPU benchmark/)
  assert.equal(v.kpis[0][1], `${real.platform.model_turn_latency_ms.p50} ms`)
  for (const s of [v.title, v.detail, ...v.lines, ...v.kpis.flat()]) {
    assert.doesNotMatch(s, /[—–]/, s)
    assert.doesNotMatch(s, / - /, s)
  }
  assert.equal(realLatencyView({ ...real, mode: 'mock', calls_provider: false }).valid, false)
})
