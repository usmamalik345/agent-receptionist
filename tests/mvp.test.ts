import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { GET, POST, OPTIONS, _setFetch, _resetLimits, retrieve, chunkText, fallbackAnswer } from '../api/mvp.ts'
import { _resetDb } from '../api/_lib/mvpDb.js'

const base = 'http://localhost:5173/api/mvp'
const post = (action: string, body: unknown) => POST(new Request(`${base}?action=${action}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
const get = (qs: string) => GET(new Request(`${base}?${qs}`))

const sample = {
  name: 'Harbour Glow Salon',
  vertical: 'salon',
  timezone: 'Asia/Dubai',
  hours: 'Mon–Sat 10am–8pm\nSun closed',
  services: 'Haircut | AED 120 | 45 min\nHair colour | AED 350\nManicure | AED 90',
  bookingUrl: 'https://example.com/book-harbour',
  faqs: [{ q: 'Do you take walk-ins?', a: 'Yes, walk-ins are welcome when a stylist is free.' }, { q: 'Is there parking?', a: 'Free parking is available behind the salon.' }],
  knowledgeText: 'Gift cards are available in any amount and never expire.',
}

function modelReply(obj: Record<string, unknown>) {
  return (async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(obj) } }] }), { status: 200 })) as typeof fetch
}

beforeEach(() => {
  _resetDb()
  _resetLimits()
  _setFetch(null)
  delete process.env.MVP_DATABASE_URL
  delete process.env.DATABASE_URL
  delete process.env.POSTGRES_URL
  process.env.LLM_PROVIDER = 'mock'
})

async function onboardSample() {
  const r = await post('onboard', sample)
  const j = await r.json()
  assert.equal(r.status, 200, JSON.stringify(j))
  return j as { slug: string; liveUrl: string; ownerUrl: string; embedSnippet: string; knowledgeChunks: number }
}

test('onboard validates and returns live, owner and embed links', async () => {
  const bad = await post('onboard', { name: '' })
  assert.equal(bad.status, 400)
  const j = await onboardSample()
  assert.equal(j.slug, 'harbour-glow-salon')
  assert.match(j.liveUrl, /\/r\/harbour-glow-salon$/)
  assert.match(j.ownerUrl, /\/owner\/harbour-glow-salon\?token=/)
  assert.equal(j.embedSnippet, '<script src="https://agent-receptionist.vercel.app/widget.js" data-tenant="harbour-glow-salon" async></script>')
  assert.ok(j.knowledgeChunks >= 6)
  const again = await onboardSample()
  assert.notEqual(again.slug, j.slug, 'duplicate names get a unique slug')
})

test('tenant profile is public and never exposes the owner token', async () => {
  const j = await onboardSample()
  const r = await get(`action=tenant&slug=${j.slug}`)
  const t = await r.json()
  assert.equal(r.status, 200)
  assert.equal(t.tenant.name, 'Harbour Glow Salon')
  assert.equal(t.tenant.services.length, 3)
  assert.equal(t.tenant.services[0].price, 'AED 120')
  assert.equal(t.tenant.bookingUrl, 'https://example.com/book-harbour')
  assert.ok(!JSON.stringify(t).includes('token'))
  assert.equal((await get('action=tenant&slug=nope-nope')).status, 404)
})

test('chat without a model falls back to grounded notes with citations', async () => {
  const j = await onboardSample()
  const r = await post('chat', { slug: j.slug, text: 'Do you take walk-ins?' })
  const c = await r.json()
  assert.equal(r.status, 200, JSON.stringify(c))
  assert.equal(c.engine, 'fallback')
  assert.match(c.reply, /walk-ins are welcome/)
  assert.equal(c.citations[0].title, 'Do you take walk-ins?')
  assert.equal(c.handoff, false)
  assert.ok(c.conversationId)
  assert.equal(r.headers.get('access-control-allow-origin'), '*')
})

test('unknown question is refused and handed to the team', async () => {
  const j = await onboardSample()
  const c = await (await post('chat', { slug: j.slug, text: 'Do you sell wedding dresses?' })).json()
  assert.equal(c.handoff, true)
  assert.equal(c.citations.length, 0)
})

test('model answer keeps only valid citations; human request forces handoff', async () => {
  const j = await onboardSample()
  _setFetch(modelReply({ reply: 'Free parking is available behind the salon.', citations: ['S1'], handoff: false, lead: null }))
  process.env.LLM_PROVIDER = 'groq'; process.env.LLM_API_KEY = 'k'; process.env.LLM_MODEL = 'openai/gpt-oss-120b'
  try {
    const c = await (await post('chat', { slug: j.slug, text: 'Is there parking at the salon?' })).json()
    assert.equal(c.engine, 'model')
    assert.equal(c.citations.length, 1)
    assert.equal(c.citations[0].title, 'Is there parking?')
    const h = await (await post('chat', { slug: j.slug, text: 'Can I talk to a real person please?', conversationId: c.conversationId })).json()
    assert.equal(h.handoff, true)
    assert.equal(h.conversationId, c.conversationId)
  } finally {
    process.env.LLM_PROVIDER = 'mock'; delete process.env.LLM_API_KEY; delete process.env.LLM_MODEL
  }
})

test('lead capture from chat and explicit lead form, then owner analytics and status update', async () => {
  const j = await onboardSample()
  const token = new URL(j.ownerUrl).searchParams.get('token')!
  const c = await (await post('chat', { slug: j.slug, text: 'I want to book a haircut. My name is Sara Khan, my number is 050 123 4567' })).json()
  assert.equal(c.leadCaptured, true, JSON.stringify(c))
  const bad = await post('lead', { slug: j.slug, name: 'No Contact' })
  assert.equal(bad.status, 400)
  const l = await (await post('lead', { slug: j.slug, name: 'Omar', contact: 'omar@example.com', service: 'Manicure', preferredTime: 'Friday 3pm', leadType: 'callback', conversationId: c.conversationId })).json()
  assert.equal(l.ok, true)

  assert.equal((await get(`action=owner&slug=${j.slug}&token=wrong`)).status, 401)
  const o = await (await get(`action=owner&slug=${j.slug}&token=${token}`)).json()
  assert.equal(o.analytics.conversations, 1)
  assert.equal(o.analytics.leads, 2)
  assert.equal(o.analytics.bookings, 1)
  assert.ok(o.analytics.groundedReplies >= 0)
  assert.equal(o.conversations[0].messages.length, 2)
  assert.ok(!JSON.stringify(o).includes(token))

  const leadId = o.leads.find((x: { name: string }) => x.name === 'Omar').id
  assert.equal((await post('lead-status', { slug: j.slug, token: 'wrong', leadId, status: 'booked' })).status, 401)
  assert.equal((await post('lead-status', { slug: j.slug, token, leadId, status: 'nope' })).status, 400)
  const u = await (await post('lead-status', { slug: j.slug, token, leadId, status: 'booked' })).json()
  assert.equal(u.status, 'booked')
  const o2 = await (await get(`action=owner&slug=${j.slug}&token=${token}`)).json()
  assert.equal(o2.leads.find((x: { id: string }) => x.id === leadId).status, 'booked')
})

test('pdf upload without text is rejected cleanly; CORS preflight works', async () => {
  const r = await post('onboard', { name: 'PDF Test', pdfBase64: Buffer.from('not a pdf').toString('base64') })
  assert.equal(r.status, 400)
  assert.equal((await r.json()).error, 'pdf_unreadable')
  const o = OPTIONS()
  assert.equal(o.status, 204)
  assert.equal(o.headers.get('access-control-allow-origin'), '*')
})

test('retrieval, chunking and fallback helpers', () => {
  const chunks = [
    { id: '1', title: 'Opening hours', content: 'Mon-Fri 9-5', sourceType: 'hours' },
    { id: '2', title: 'Parking', content: 'Free parking behind the building', sourceType: 'faq' },
  ]
  assert.equal(retrieve('Where can I park?', chunks)[0].chunk.id, '2')
  assert.equal(chunkText('a'.repeat(10) + '\n\n' + 'b'.repeat(10)).length, 1)
  const f = fallbackAnswer({ slug: 's', name: 'X', vertical: 'v', timezone: 'UTC', hours: 'Mon-Fri 9-5', services: [], bookingUrl: null, ownerToken: 't', createdAt: '' }, [], 'quantum physics')
  assert.equal(f.handoff, true)
})
