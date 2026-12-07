/** Knowledge desk: hybrid retrieval, citations, refusal, and the committed eval report. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { loadTenants } from '../server/platform/registry.ts'
import { answerKnowledge, answerKnowledgeGenerated, type RagGenerator } from '../src/lib/rag/answer.ts'
import { chunkText } from '../src/lib/rag/chunk.ts'
import { buildDocuments } from '../src/lib/rag/corpus.ts'
import { cosine, embedText } from '../src/lib/rag/embed.ts'
import { RAG } from '../src/lib/rag/params.ts'
import { buildRagIndex } from '../src/lib/rag/retrieve.ts'
import { parseQuestions, scoreQuestions } from '../src/lib/rag/score.ts'
import { caseMiss, ragCopyStrings, ragReport, ragView } from '../src/console/ragFacts.ts'
import { selectRagMode } from '../scripts/rag-eval.mts'

const { tenants } = loadTenants()
const erth = tenants.get('erth-abu-dhabi')!
const mm = tenants.get('mm-dental-care')!
const bright = tenants.get('brightsmile-dental')!
const thames = tenants.get('thames-court-hotel')!

test('chunker splits a long note and keeps an overlap', () => {
  const sentence = 'Guests may store luggage with the desk before check-in. '
  const text = sentence.repeat(20).trim()
  const parts = chunkText(text, 120, 30)
  assert.ok(parts.length > 1)
  assert.ok(parts.every((p) => p.length <= 120))
  const tail = parts[0].slice(-20)
  assert.ok(parts[1].includes(tail.trim().split(' ').slice(-1)[0] ?? 'desk'))
})

test('feature hashing is deterministic and identical text has cosine near 1', () => {
  const a = embedText('complimentary parking for guests', RAG.embedDim)
  const b = embedText('complimentary parking for guests', RAG.embedDim)
  const c = embedText('rooftop helipad landing fee', RAG.embedDim)
  assert.ok(Math.abs(cosine(a, b) - 1) < 1e-9)
  assert.ok(cosine(a, c) < 0.5)
})

test('Erth parking is cited and a helipad question is refused', () => {
  const index = buildRagIndex(erth)
  const parking = answerKnowledge(index, 'Is there parking at the hotel?')
  assert.equal(parking.decision, 'answer')
  assert.deepEqual(parking.citations.map((c) => c.docId), ['faq:0'])
  assert.match(parking.text, /parking/i)
  assert.equal(parking.mode, 'offline')
  const heli = answerKnowledge(index, 'Do you have a rooftop helipad?')
  assert.equal(heli.decision, 'refuse')
  assert.equal(heli.citations.length, 0)
  assert.match(heli.text, /won't guess/)
})

test('unpublished rates are not filled in, and a booking is not created', () => {
  const suite = answerKnowledge(buildRagIndex(erth), 'How much is the Erth Suite?')
  assert.match(suite.text, /not published/)
  assert.doesNotMatch(suite.text, /AED\s*\d/)
  const book = answerKnowledge(buildRagIndex(erth), 'I would like to book a room for Friday night.')
  assert.equal(book.decision, 'handoff_booking')
  assert.match(book.text, /haven't booked/)
  assert.match(book.text, /existing booking system/)
})

test('MM Tuesday hours come from Uppingham only, and a check-up price is not invented', () => {
  const index = buildRagIndex(mm)
  const tue = answerKnowledge(index, 'What time does Uppingham Road close on Tuesday?')
  assert.deepEqual(tue.citations.map((c) => c.docId), ['hours:uppingham-road-practice'])
  assert.match(tue.text, /Tuesday 8:30am–7pm/)
  assert.doesNotMatch(tue.text, /Upperton/)
  const check = answerKnowledge(index, 'How much is a check-up?')
  assert.equal(check.citations[0]?.docId, 'service:check-up')
  assert.match(check.text, /not published/)
  assert.doesNotMatch(check.text, /£\d/)
})

test('priced notes are quoted with the figure in the file', () => {
  const white = answerKnowledge(buildRagIndex(bright), 'How much is teeth whitening?')
  assert.equal(white.citations[0]?.docId, 'price:teeth-whitening')
  assert.match(white.text, /£300/)
  const room = answerKnowledge(buildRagIndex(thames), 'How much is a Standard Double per night?')
  assert.equal(room.citations[0]?.docId, 'price:standard-double')
  assert.match(room.text, /£114/)
})

test('a question for one business cannot cite another business', () => {
  const index = buildRagIndex(mm)
  assert.ok(buildDocuments(mm).every((d) => d.businessId === 'mm-dental-care'))
  const spa = answerKnowledge(index, 'Do you have a Valmont spa on site?')
  assert.equal(spa.decision, 'refuse')
  assert.equal(spa.citations.length, 0)
  assert.ok(!index.chunks.some((c) => /Valmont/.test(c.text)))
})

test('every tenant refuses a helipad question and does not book from this desk', () => {
  for (const tenant of tenants.values()) {
    const index = buildRagIndex(tenant)
    const heli = answerKnowledge(index, 'Do you have a rooftop helipad?')
    assert.equal(heli.decision, 'refuse', tenant.id)
    assert.equal(heli.citations.length, 0, tenant.id)
    const bookingQ = tenant.hotel ? 'I would like to book a room for Friday night.' : 'I would like to book an appointment for next Tuesday.'
    const book = answerKnowledge(index, bookingQ)
    assert.equal(book.decision, 'handoff_booking', tenant.id)
    assert.match(book.text, /haven't booked/)
  }
})

test('an ungrounded question does not call the generator, and an invented number is dropped', async () => {
  const index = buildRagIndex(erth)
  let calls = 0
  const generator: RagGenerator = {
    provider: 'mock',
    model: 'fake',
    async complete() {
      calls++
      return { text: 'The suite is 900 dirhams a night. [service:erth-suite]', model: 'fake' }
    },
  }
  const refused = await answerKnowledgeGenerated(index, 'Do you have a rooftop helipad?', generator)
  assert.equal(calls, 0)
  assert.equal(refused.decision, 'refuse')
  const guarded = await answerKnowledgeGenerated(index, 'How much is the Erth Suite?', generator)
  assert.equal(calls, 1)
  assert.equal(guarded.numberGuard, true)
  assert.equal(guarded.generation, 'extractive')
  assert.match(guarded.text, /not published/)
  assert.doesNotMatch(guarded.text, /900/)
})

test('a grounded mock phrasing keeps the citation', async () => {
  const index = buildRagIndex(thames)
  const generator: RagGenerator = {
    provider: 'mock',
    model: 'fake',
    async complete() {
      return { text: 'A Standard Double is £114 per night. [price:standard-double]', model: 'fake' }
    },
  }
  const out = await answerKnowledgeGenerated(index, 'How much is a Standard Double per night?', generator)
  assert.equal(out.generation, 'model')
  assert.equal(out.mode, 'mock')
  assert.deepEqual(out.citations.map((c) => c.docId), ['price:standard-double'])
  assert.match(out.text, /£114/)
  assert.doesNotMatch(out.text, /\[price/)
})

test('provider selection stays offline without a key and does not guess an endpoint', () => {
  const none = selectRagMode({})
  assert.equal(none.mode, 'offline')
  assert.equal(none.callsProvider, false)
  const guessed = selectRagMode({ LLM_API_KEY: 'present' })
  assert.equal(guessed.mode, 'offline')
  assert.equal(guessed.callsProvider, false)
  const gemini = selectRagMode({ GEMINI_API_KEY: 'present' })
  assert.equal(gemini.mode, 'gemini')
  assert.equal(gemini.callsProvider, true)
  assert.equal(gemini.providerEnv?.LLM_PROVIDER, 'gemini')
  const ci = selectRagMode({ GITHUB_ACTIONS: 'true', GROQ_API_KEY: 'present' })
  assert.equal(ci.mode, 'offline')
  assert.equal(ci.callsProvider, false)
})

test('the committed report matches a fresh offline score and the Testing page quotes it', async () => {
  const questions = parseQuestions(readFileSync(new URL('../evals/rag/questions.jsonl', import.meta.url), 'utf8'), new Set(tenants.keys()))
  const fresh = await scoreQuestions(tenants, questions, null)
  assert.equal(ragReport.mode, 'offline')
  assert.equal(ragReport.calls_provider, false)
  assert.equal(ragReport.generation, 'extractive')
  assert.equal(ragReport.hit_at_k.hits, fresh.hit_at_k.hits)
  assert.equal(ragReport.hit_at_k.n, fresh.hit_at_k.n)
  assert.equal(ragReport.mrr.value, fresh.mrr.value)
  assert.equal(ragReport.citation_correct.correct, fresh.citation_correct.correct)
  assert.equal(ragReport.citation_correct.n, fresh.citation_correct.n)
  assert.equal(ragReport.refusal_accuracy.correct, fresh.refusal_accuracy.correct)
  assert.equal(ragReport.refusal_accuracy.n, fresh.refusal_accuracy.n)
  assert.equal(ragReport.cases.length, fresh.cases.length)
  for (let i = 0; i < fresh.cases.length; i++) {
    assert.equal(ragReport.cases[i].id, fresh.cases[i].id)
    assert.equal(ragReport.cases[i].hitAtK, fresh.cases[i].hitAtK)
    assert.equal(ragReport.cases[i].citationCorrect, fresh.cases[i].citationCorrect)
    assert.equal(ragReport.cases[i].refusalCorrect, fresh.cases[i].refusalCorrect)
    assert.equal(caseMiss(ragReport.cases[i]), false)
  }
  const view = ragView(ragReport)
  assert.equal(view.hitValue, `${ragReport.hit_at_k.hits}/${ragReport.hit_at_k.n}`)
  assert.equal(view.citeValue, `${ragReport.citation_correct.correct}/${ragReport.citation_correct.n}`)
  assert.equal(view.refusalValue, `${ragReport.refusal_accuracy.correct}/${ragReport.refusal_accuracy.n}`)
  assert.equal(view.title, 'Offline RAG eval')
  for (const s of ragCopyStrings(view)) {
    assert.equal(typeof s, 'string')
    assert.doesNotMatch(s, /[—–]/, s)
    assert.doesNotMatch(s, / - /, s)
  }
})
