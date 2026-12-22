import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { GET, POST, _resetLimits } from '../api/mvp.ts'
import { _resetDb } from '../api/_lib/mvpDb.js'
import { verticalId } from '../api/_lib/mvpVerticals.ts'

const base = 'http://localhost:5173/api/mvp'
const post = async (action: string, body: unknown) => { _resetLimits(); return POST(new Request(`${base}?action=${action}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })) }
const get = (qs: string) => GET(new Request(`${base}?${qs}`))
const SOLAR = 'sunpeak-solar-qualifier'
const MED = 'carebridge-health-agency'

beforeEach(() => {
  _resetDb()
  _resetLimits()
  delete process.env.MVP_DATABASE_URL
  delete process.env.DATABASE_URL
  delete process.env.POSTGRES_URL
  process.env.LLM_PROVIDER = 'mock'
})

interface Turn { reply: string; handoff: boolean; conversationId: string; callOutcome?: { disposition: string; whisperSummary: string; complianceFlags: string[] } }
async function convo(slug: string, turns: string[], channel = 'voice') {
  let cid: string | undefined
  const out: Turn[] = []
  for (const text of turns) {
    const r = await post('chat', { slug, text, conversationId: cid, channel })
    const j = (await r.json()) as Turn
    assert.equal(r.status, 200, JSON.stringify(j))
    cid = j.conversationId
    out.push(j)
  }
  return out
}
const last = <T,>(a: T[]) => a[a.length - 1]
const overview = async () => (await get('action=saas-overview')).json()

test('vertical ids: solar and medical_insurance map correctly and do not collide with dental/clinic', () => {
  assert.equal(verticalId('solar'), 'solar')
  assert.equal(verticalId('Solar installer'), 'solar')
  assert.equal(verticalId('medical_insurance'), 'medical_insurance')
  assert.equal(verticalId('Medicare agency'), 'medical_insurance')
  assert.equal(verticalId('medical clinic'), 'dental')
  assert.equal(verticalId('clinic'), 'dental')
})

test('saas-overview seeds Solar and Medical Insurance showcases idempotently next to the other 3', async () => {
  const a = await overview()
  assert.ok(a.seeded.includes(SOLAR) && a.seeded.includes(MED))
  const b = await overview()
  assert.deepEqual(b.seeded, [])
  const slugs = b.tenants.map((t: { slug: string }) => t.slug)
  for (const s of ['brightsmile-dental-clinic', 'palm-oasis-hospitality', 'swiftcare-support-desk', SOLAR, MED]) assert.ok(slugs.includes(s), s)
  const solar = b.tenants.find((t: { slug: string }) => t.slug === SOLAR)
  const med = b.tenants.find((t: { slug: string }) => t.slug === MED)
  assert.equal(solar.verticalId, 'solar')
  assert.equal(med.verticalId, 'medical_insurance')
  assert.equal(b.kpis.verticalCounts.solar, 1)
  assert.equal(b.kpis.verticalCounts.medical_insurance, 1)
  const tpl = await (await get('action=templates')).json()
  assert.ok(tpl.templates.some((t: { id: string }) => t.id === 'solar'))
  assert.ok(tpl.templates.some((t: { id: string }) => t.id === 'medical_insurance'))
})

// ---------------- Solar ----------------
test('solar: homeowner qualification asks one question at a time and ends BOOKED with whisper summary', async () => {
  await overview()
  const t = await convo(SOLAR, ['Hi, who is this?', 'Yes I own my home', 'About $240', 'APS', 'Roof is 8 years old, no shade', 'Yes I decide, my wife will join', 'Saturday at 11 am'])
  const asks = [/homeowner/i, /monthly electricity bill/i, /utility/i, /roof/i, /decision-maker/i, /tomorrow at 5 pm or Saturday at 11 am/i]
  asks.forEach((re, i) => assert.match(t[i].reply, re, `turn ${i}: ${t[i].reply}`))
  for (const x of t.slice(0, 6)) assert.equal(x.callOutcome?.disposition, 'QUALIFYING')
  const end = last(t)
  assert.equal(end.callOutcome?.disposition, 'BOOKED')
  assert.match(end.callOutcome!.whisperSummary, /homeowner=owner, bill=\$240, utility=APS/)
})

test('solar: renter is politely disqualified (DISQUALIFIED) and stays closed', async () => {
  await overview()
  const t = await convo(SOLAR, ['Hi', 'I rent my apartment', 'ok'])
  assert.equal(t[1].callOutcome?.disposition, 'DISQUALIFIED')
  assert.ok(t[1].callOutcome!.complianceFlags.includes('RENTER_DISQUALIFIED'))
  assert.match(t[1].reply, /homeowners/i)
  assert.equal(t[2].callOutcome?.disposition, 'DISQUALIFIED')
})

test('solar: HOA ban and very old roof disqualify politely', async () => {
  await overview()
  assert.equal(last(await convo(SOLAR, ['My HOA does not allow solar'])).callOutcome?.disposition, 'DISQUALIFIED')
  assert.equal(last(await convo(SOLAR, ['My roof is very old and needs replacing'])).callOutcome?.disposition, 'DISQUALIFIED')
})

test('solar: blind cost / quote objection gives no price and no guaranteed savings, offers bill review with 2 slots', async () => {
  await overview()
  for (const q of ['Just tell me the cost', 'Email me a quote please', 'How much does solar cost?']) {
    const x = last(await convo(SOLAR, [q]))
    assert.ok(x.callOutcome!.complianceFlags.includes('NO_GUARANTEED_SAVINGS'), q)
    assert.doesNotMatch(x.reply, /\$\s?\d/)
    assert.doesNotMatch(x.reply, /guarantee(d)? (you )?sav/i)
    assert.match(x.reply, /15 to 20 minute bill review/i)
    assert.match(x.reply, /tomorrow at 5 pm or Saturday at 11 am/i)
  }
})

test('solar: "not interested" gets a soft probe, second no closes politely (2-strike rule)', async () => {
  await overview()
  const t = await convo(SOLAR, ["I'm not interested", 'Not interested, no thanks'])
  assert.equal(t[0].callOutcome?.disposition, 'QUALIFYING')
  assert.match(t[0].reply, /timing|bad experience/i)
  assert.equal(t[1].callOutcome?.disposition, 'DISQUALIFIED')
  assert.ok(t[1].callOutcome!.complianceFlags.includes('TWO_STRIKE_CLOSE'))
})

test('solar: "already have solar" asks system age and battery upgrade interest', async () => {
  await overview()
  const x = last(await convo(SOLAR, ['We already have solar']))
  assert.match(x.reply, /how old is your current system/i)
  assert.match(x.reply, /battery storage/i)
})

test('solar: stop calling is an instant DNC opt-out and later turns stay DNC', async () => {
  await overview()
  const t = await convo(SOLAR, ['Stop calling me and take me off your list', 'hello?'])
  assert.equal(t[0].callOutcome?.disposition, 'DNC')
  assert.ok(t[0].callOutcome!.complianceFlags.includes('DNC_OPT_OUT'))
  assert.match(t[0].reply, /removed your number/i)
  assert.equal(t[1].callOutcome?.disposition, 'DNC')
  assert.doesNotMatch(t[1].reply, /bill|consultation/i)
})

test('solar: asks for a human -> WARM_TRANSFER with whisper summary', async () => {
  await overview()
  const t = await convo(SOLAR, ['Yes I own my home', 'About $300', 'Can I talk to a human?'])
  const x = last(t)
  assert.equal(x.callOutcome?.disposition, 'WARM_TRANSFER')
  assert.equal(x.handoff, true)
  assert.match(x.callOutcome!.whisperSummary, /bill=\$300/)
})

// ---------------- Medical insurance ----------------
test('medical: first turn gives recorded-line, non-government and CMS TPMO disclosures before any benefit talk', async () => {
  await overview()
  const x = last(await convo(MED, ['Hello']))
  assert.match(x.reply, /recorded/i)
  assert.match(x.reply, /licensed insurance agency, NOT Medicare, Healthcare\.gov, or the government/)
  assert.match(x.reply, /We do not offer every plan available in your area/)
  assert.match(x.reply, /1-800-MEDICARE/)
  for (const f of ['RECORDED_LINE_DISCLOSURE', 'NON_GOV_DISCLOSURE', 'TPMO_DISCLAIMER']) assert.ok(x.callOutcome!.complianceFlags.includes(f), f)
  const greet = (await (await get(`action=tenant&slug=${MED}`)).json()).tenant.greeting
  assert.match(greet, /NOT Medicare/)
})

test('medical: Medicare eligibility gates one at a time, then WARM_TRANSFER to licensed agent', async () => {
  await overview()
  const t = await convo(MED, ['Hello', 'Medicare', '85001', 'Yes both', 'Yes I am in open enrollment'])
  assert.match(t[1].reply, /ZIP code/)
  assert.match(t[2].reply, /Part A and Part B/)
  assert.match(t[3].reply, /Open Enrollment or a Special Enrollment/)
  const x = last(t)
  assert.equal(x.callOutcome?.disposition, 'WARM_TRANSFER')
  assert.match(x.reply, /licensed agent/)
  assert.match(x.callOutcome!.whisperSummary, /ZIP\/state=85001/)
  assert.match(x.callOutcome!.whisperSummary, /CMS TPMO/)
})

test('medical: ACA eligibility gates then WARM_TRANSFER', async () => {
  await overview()
  const t = await convo(MED, ['Marketplace plan', 'I have no coverage', 'Arizona 85001', '3', 'about $45,000', 'No'])
  assert.match(t[0].reply, /currently have health coverage/)
  assert.match(t[1].reply, /state and ZIP/)
  assert.match(t[2].reply, /household/)
  assert.match(t[3].reply, /income/)
  assert.match(t[4].reply, /qualifying life event/)
  assert.equal(last(t).callOutcome?.disposition, 'WARM_TRANSFER')
})

test('medical: "are you with Medicare / the government?" gets honest non-government disclosure', async () => {
  await overview()
  const x = last(await convo(MED, ['Are you with Medicare or the government?']))
  assert.match(x.reply, /not Medicare, Healthcare\.gov, or any government agency/i)
  assert.match(x.reply, /Medicare\.gov or call 1-800-MEDICARE/)
  assert.ok(x.callOutcome!.complianceFlags.includes('NON_GOV_DISCLOSURE'))
})

test('medical: $0 premium / quote request is refused by the unlicensed fronter and warm transferred', async () => {
  await overview()
  for (const q of ['Do I get a $0 plan?', 'Just tell me what it costs', 'Which plan do you recommend?']) {
    const x = last(await convo(MED, ['Hello', q]))
    assert.equal(x.callOutcome?.disposition, 'WARM_TRANSFER', q)
    assert.ok(x.callOutcome!.complianceFlags.includes('NO_UNLICENSED_QUOTE'), q)
    assert.match(x.reply, /not a licensed agent, so I can't quote/)
    assert.doesNotMatch(x.reply, /\$\s?\d/)
  }
})

test('medical: never promises $0 premiums or gives medical advice', async () => {
  await overview()
  const m = last(await convo(MED, ['I have symptoms, should I take my medication?']))
  assert.ok(m.callOutcome!.complianceFlags.includes('NO_MEDICAL_ADVICE'))
  assert.match(m.reply, /not able to give medical advice/)
})

test('medical: "happy with my plan" is zero pressure and offers DNC removal', async () => {
  await overview()
  const t = await convo(MED, ["I'm happy with my plan", 'Yes'])
  assert.ok(t[0].callOutcome!.complianceFlags.includes('ZERO_PRESSURE'))
  assert.match(t[0].reply, /no pressure/i)
  assert.match(t[0].reply, /remove your number/i)
  assert.equal(t[1].callOutcome?.disposition, 'DNC')
})

test('medical: "are you an AI?" gets an honest answer and offers a licensed human transfer', async () => {
  await overview()
  const t = await convo(MED, ['Are you an AI?', 'yes'])
  assert.match(t[0].reply, /I'm an AI virtual assistant/)
  assert.match(t[0].reply, /licensed human agent/)
  assert.equal(t[1].callOutcome?.disposition, 'WARM_TRANSFER')
})

test('medical: stop calling is an instant DNC opt-out', async () => {
  await overview()
  const t = await convo(MED, ['Please stop calling and take me off your list', 'hi'])
  assert.equal(t[0].callOutcome?.disposition, 'DNC')
  assert.ok(t[0].callOutcome!.complianceFlags.includes('DNC_OPT_OUT'))
  assert.equal(t[1].callOutcome?.disposition, 'DNC')
})

test('call-center isolation: solar/insurance conversations do not cross tenants; owner tokens rejected', async () => {
  const o = await overview()
  const tok = (slug: string) => new URL(o.tenants.find((t: { slug: string }) => t.slug === slug).links.owner, 'http://x').searchParams.get('token')!
  const a = await convo(SOLAR, ['Yes I own my home'])
  const b = await post('chat', { slug: MED, text: 'Yes I own my home', conversationId: a[0].conversationId })
  const bj = await b.json()
  assert.notEqual(bj.conversationId, a[0].conversationId)
  assert.match(bj.reply, /NOT Medicare/)
  assert.equal((await get(`action=owner&slug=${MED}&token=${tok(SOLAR)}`)).status, 401)
  assert.equal((await get(`action=owner&slug=${SOLAR}&token=${tok(MED)}`)).status, 401)
  assert.equal((await get(`action=owner&slug=brightsmile-dental-clinic&token=${tok(MED)}`)).status, 401)
  const dental = await (await post('chat', { slug: 'brightsmile-dental-clinic', text: 'Do you accept dental insurance?' })).json()
  assert.equal(dental.callOutcome, undefined, 'non call-center verticals keep the existing response shape')
})

test('support desk call center returns dispositions for DNC and human escalation', async () => {
  await overview()
  const d = await (await post('chat', { slug: 'swiftcare-support-desk', text: 'Stop calling me, remove me from your list' })).json()
  assert.equal(d.callOutcome?.disposition, 'DNC')
  const h = await (await post('chat', { slug: 'swiftcare-support-desk', text: 'I want to speak to a human agent' })).json()
  assert.equal(h.callOutcome?.disposition, 'WARM_TRANSFER')
  assert.equal(h.handoff, true)
})
