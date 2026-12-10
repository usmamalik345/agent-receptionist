#!/usr/bin/env node
/**
 * Metrics for the public demo from the pulled logs (run pull-test-logs.mjs first).
 *   node scripts/test-metrics.mjs [--dir DIR] [--since YYYY-MM-DD] [--include-internal] [--json]
 * Internal runs (?src=internal / ?internal=1) are excluded unless --include-internal is passed.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > -1 ? process.argv[i + 1] : d }
const DIR = arg('--dir', '/workspace/receptionist-launch/logs')
const SINCE = arg('--since', '') ? Date.parse(arg('--since')) : 0
const INCL = process.argv.includes('--include-internal')
const AS_JSON = process.argv.includes('--json')

const load = (sub) => { const d = join(DIR, sub); return existsSync(d) ? readdirSync(d).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(d, f), 'utf8'))) : [] }
const allSessions = load('sessions')
const allFeedback = load('feedback')
const internalSids = new Set(allSessions.filter((s) => s.internal || s.src === 'internal').map((s) => s.sid))
const keepS = (s) => (INCL || !(s.internal || s.src === 'internal')) && (!SINCE || (s.startedAt ?? 0) >= SINCE)
const sessions = allSessions.filter(keepS)
const sids = new Set(sessions.map((s) => s.sid))
const feedback = allFeedback.filter((f) => (INCL || !(f.internal || internalSids.has(f.sid))) && (sids.has(f.sid) || (!SINCE || (f.at ?? 0) >= SINCE)))

const pct = (a, b) => (b ? `${((a / b) * 100).toFixed(1)}%` : 'n/a')
const quant = (xs, q) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))] }
const count = (xs) => Object.entries(xs.reduce((m, x) => ((m[x] = (m[x] ?? 0) + 1), m), {})).sort((a, b) => b[1] - a[1])

const turns = sessions.flatMap((s) => (s.turns ?? []).map((t) => ({ ...t, sid: s.sid })))
const engaged = sessions.filter((s) => (s.turns ?? []).length > 0)
const BOOK_RE = /\b(book|appointment|check-?up|reserve|room)\b/i
const attempted = engaged.filter((s) => s.turns.some((t) => BOOK_RE.test(t.caller ?? '') || (t.decisions ?? []).some((d) => /book|slot/i.test(d)) || (t.tools ?? []).some((x) => /slot|book/i.test(x))))
const booked = engaged.filter((s) => s.outcome?.booked || s.turns.some((t) => t.booking))
const refusals = turns.filter((t) => t.refusal)
const lat = turns.map((t) => t.ms).filter((x) => typeof x === 'number')
const mt = turns.filter((t) => t.engine === 'model')
const mtLat = mt.map((t) => t.llmMs).filter((x) => typeof x === 'number')
const turnErrors = count(turns.filter((t) => t.error).map((t) => String(t.error).slice(0, 60)))
const ratings = feedback.map((f) => f.rating).filter((x) => typeof x === 'number')
const wrong = feedback.filter((f) => f.wrongAnswer === true)
const errors = count(sessions.flatMap((s) => s.errors ?? []).map((e) => e.replace(/\d{3,}/g, 'N').slice(0, 120)))

const m = {
  dir: DIR, includeInternal: INCL, since: SINCE ? new Date(SINCE).toISOString().slice(0, 10) : null,
  excludedInternalSessions: allSessions.length - allSessions.filter((s) => !(s.internal || s.src === 'internal')).length,
  sessions: sessions.length, uniqueVisitors: new Set(sessions.map((s) => s.vid)).size,
  bySource: count(sessions.map((s) => s.src || 'direct')),
  engagedBySource: count(engaged.map((s) => s.src || 'direct')),
  sessionsWithTurn: engaged.length, sessionsWithTurnRate: pct(engaged.length, sessions.length),
  turns: turns.length, turnsByInput: count(turns.map((t) => t.via ?? 'text')),
  bookingAttempted: attempted.length, booked: booked.length,
  bookingCompletionOfAttempts: pct(booked.length, attempted.length), bookingRateOfEngaged: pct(booked.length, engaged.length),
  refusalTurns: refusals.length, refusalRate: pct(refusals.length, turns.length), sessionsWithRefusal: new Set(refusals.map((t) => t.sid)).size,
  latencyMs: { p50: quant(lat, 0.5), p95: quant(lat, 0.95), max: lat.length ? Math.max(...lat) : null, n: lat.length },
  feedback: feedback.length, avgRating: ratings.length ? +(ratings.reduce((a, b) => a + b, 0) / ratings.length).toFixed(2) : null, ratings: ratings.length,
  speed: count(feedback.map((f) => f.speed).filter(Boolean)),
  bookingDoneReported: count(feedback.map((f) => f.bookingDone).filter((x) => x !== null && x !== undefined).map(String)),
  wrongAnswerReports: wrong.length, wrongAnswerTexts: wrong.map((f) => f.wrongText).filter(Boolean),
  devices: count(sessions.map((s) => s.device)), browsers: count(sessions.map((s) => s.browser)), voiceUsedSessions: sessions.filter((s) => s.voiceUsed).length,
  topErrors: errors.slice(0, 10),
  modelTurns: mt.length, modelTurnRate: pct(mt.length, turns.length), models: count(mt.map((t) => t.model || '?')),
  modelLatencyMs: { p50: quant(mtLat, 0.5), p95: quant(mtLat, 0.95), max: mtLat.length ? Math.max(...mtLat) : null, n: mtLat.length },
  modelToolTurns: mt.filter((t) => t.tool).length, modelToolRate: pct(mt.filter((t) => t.tool).length, mt.length),
  modelHandoffTurns: mt.filter((t) => t.escalated).length, modelHandoffRate: pct(mt.filter((t) => t.escalated).length, mt.length),
  toolsUsed: count(mt.flatMap((t) => t.tools ?? [])), avgModelCallsPerTurn: mt.length ? +(mt.reduce((a, t) => a + (t.modelCalls ?? 0), 0) / mt.length).toFixed(2) : null,
  tokens: { in: mt.reduce((a, t) => a + (t.tokIn ?? 0), 0), out: mt.reduce((a, t) => a + (t.tokOut ?? 0), 0) },
  modelFallbackTurns: mt.filter((t) => t.fallback).length,
  turnErrors: turnErrors.slice(0, 10),
  startChatClicks: sessions.reduce((a, s) => a + (s.ui?.start_chat ?? 0), 0), sessionsWithStartChat: sessions.filter((s) => (s.ui?.start_chat ?? 0) > 0).length,
  chipClicks: sessions.reduce((a, s) => a + (s.ui?.chip ?? 0), 0), sessionsWithChipClick: sessions.filter((s) => (s.ui?.chip ?? 0) > 0).length,
}

if (AS_JSON) { console.log(JSON.stringify(m, null, 2)); process.exit(0) }
const kv = (pairs) => pairs.map(([k, v]) => `${k} ${v}`).join(', ') || 'none'
console.log(`Demo test metrics (${INCL ? 'including' : 'excluding'} internal; ${m.excludedInternalSessions} internal session(s) in store)${m.since ? ` since ${m.since}` : ''}`)
console.log(`Sessions: ${m.sessions} (unique visitors ${m.uniqueVisitors})`)
console.log(`  by source: ${kv(m.bySource)}`)
console.log(`Sessions with >=1 turn: ${m.sessionsWithTurn} (${m.sessionsWithTurnRate}); by source: ${kv(m.engagedBySource)}`)
console.log(`Turns: ${m.turns} (${kv(m.turnsByInput)})`)
console.log(`Booking completion: ${m.booked}/${m.bookingAttempted} attempted (${m.bookingCompletionOfAttempts}); ${m.bookingRateOfEngaged} of engaged sessions`)
console.log(`Refusal rate: ${m.refusalTurns}/${m.turns} turns (${m.refusalRate}); sessions with a refusal ${m.sessionsWithRefusal}`)
console.log(`Turn latency: p50 ${m.latencyMs.p50 ?? 'n/a'} ms, p95 ${m.latencyMs.p95 ?? 'n/a'} ms, max ${m.latencyMs.max ?? 'n/a'} ms (n=${m.latencyMs.n})`)
console.log(`Feedback: ${m.feedback}; avg rating ${m.avgRating ?? 'n/a'} (n=${m.ratings}); speed ${kv(m.speed)}; booking done ${kv(m.bookingDoneReported)}`)
console.log(`Wrong-answer reports: ${m.wrongAnswerReports}${m.wrongAnswerTexts.length ? '\n  - ' + m.wrongAnswerTexts.join('\n  - ') : ''}`)
console.log(`Devices: ${kv(m.devices)}; browsers: ${kv(m.browsers)}; voice used in ${m.voiceUsedSessions} session(s)`)
console.log(`Real-model turns: ${m.modelTurns}/${m.turns} (${m.modelTurnRate}); models ${kv(m.models)}; model time p50 ${m.modelLatencyMs.p50 ?? 'n/a'} ms, p95 ${m.modelLatencyMs.p95 ?? 'n/a'} ms (n=${m.modelLatencyMs.n}); avg model calls/turn ${m.avgModelCallsPerTurn ?? 'n/a'}`)
console.log(`  tool used in ${m.modelToolTurns} (${m.modelToolRate}): ${kv(m.toolsUsed)}; handed off ${m.modelHandoffTurns} (${m.modelHandoffRate}); tokens in ${m.tokens.in}, out ${m.tokens.out}; answered by fallback model ${m.modelFallbackTurns}`)
console.log(`Turn errors (incl. rate limits): ${kv(m.turnErrors)}`)
console.log(`Engagement clicks (not turns): Start chat ${m.startChatClicks} in ${m.sessionsWithStartChat} session(s); example-question chips ${m.chipClicks} in ${m.sessionsWithChipClick} session(s)`)
console.log(`Top errors: ${m.topErrors.length ? '\n  ' + m.topErrors.map(([e, n]) => `${n}x ${e}`).join('\n  ') : 'none'}`)
