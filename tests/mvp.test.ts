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

// ---- Level 1 voice call mode ----
test('voice channel: reply is spoken-style, persisted as voice, counted in owner voiceCalls', async () => {
  const j = await onboardSample()
  const token = new URL(j.ownerUrl).searchParams.get('token')!
  _setFetch(modelReply({ reply: '- We are open **Mon-Sat** 10am-8pm. Book at https://example.com/book-harbour', citations: ['S1'], handoff: false, lead: null }))
  const v = await (await post('chat', { slug: j.slug, text: 'What are your opening hours?', channel: 'voice' })).json()
  assert.equal(v.channel, 'voice')
  assert.doesNotMatch(v.reply, /[*_#`]|https?:\/\//)
  assert.ok(v.citations.length >= 1)
  await (await post('chat', { slug: j.slug, text: 'Do you take walk-ins?', channel: 'web' })).json()
  const o = await (await get(`action=owner&slug=${j.slug}&token=${token}`)).json()
  assert.equal(o.analytics.voiceCalls, 1)
  assert.equal(o.analytics.conversations, 2)
  assert.equal(o.conversations.filter((c: { channel: string }) => c.channel === 'voice').length, 1)
})

test('voice chat keeps handoff guardrail for emergencies', async () => {
  const j = await onboardSample()
  _setFetch(modelReply({ reply: 'Please stay calm.', citations: [], handoff: false, lead: null }))
  const v = await (await post('chat', { slug: j.slug, text: 'I have severe bleeding, it is an emergency', channel: 'voice' })).json()
  assert.equal(v.handoff, true)
})

test('stt validates audio input and returns the Whisper transcript', async () => {
  const j = await onboardSample()
  assert.equal((await post('stt', { slug: j.slug })).status, 400)
  assert.equal((await post('stt', { slug: j.slug, audio: '!!!not base64!!!' })).status, 400)
  assert.equal((await post('stt', { slug: j.slug, audio: Buffer.alloc(50).toString('base64') })).status, 400)
  assert.equal((await post('stt', { slug: j.slug, audio: Buffer.alloc(4000).toString('base64'), mimeType: 'application/pdf' })).status, 400)
  assert.equal((await post('stt', { slug: 'no-such-business', audio: Buffer.alloc(4000).toString('base64') })).status, 404)
  process.env.GROQ_API_KEY = 'test-key'
  let sentModel = ''
  _setFetch((async (url: string | URL | Request, init?: RequestInit) => {
    const form = init?.body as FormData
    sentModel = String(form.get('model'))
    assert.match(String(url), /audio\/transcriptions/)
    return new Response(JSON.stringify({ text: ' What are your opening hours?', language: 'English' }), { status: 200 })
  }) as typeof fetch)
  const r = await post('stt', { slug: j.slug, audio: Buffer.alloc(4000, 7).toString('base64'), mimeType: 'audio/webm;codecs=opus' })
  const s = await r.json()
  assert.equal(r.status, 200, JSON.stringify(s))
  assert.equal(s.text, 'What are your opening hours?')
  assert.equal(s.speech, true)
  assert.equal(sentModel, 'whisper-large-v3-turbo')
  delete process.env.GROQ_API_KEY
})

test('tts validates text, caps length, and returns audio bytes (Gemini fallback)', async () => {
  const j = await onboardSample()
  assert.equal((await post('tts', { slug: j.slug, text: '   ' })).status, 400)
  assert.equal((await post('tts', { slug: 'no-such-business', text: 'hello' })).status, 404)
  process.env.MVP_EDGE_TTS_DISABLED = '1'
  process.env.GEMINI_API_KEY = 'test-key'
  let spoken = ''
  _setFetch((async (_url: string | URL | Request, init?: RequestInit) => {
    spoken = JSON.parse(String(init?.body)).contents[0].parts[0].text
    const wav = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4000)])
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/wav', data: wav.toString('base64') } }] } }] }), { status: 200 })
  }) as typeof fetch)
  const r = await post('tts', { slug: j.slug, text: `**Hello** there, see https://example.com ${'and more words '.repeat(80)}` })
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('content-type'), 'audio/wav')
  assert.match(r.headers.get('x-tts-engine') ?? '', /gemini-tts/)
  assert.ok((await r.arrayBuffer()).byteLength > 1000)
  assert.doesNotMatch(spoken, /\*\*|https?:\/\//)
  assert.ok(spoken.length <= 600)
  delete process.env.MVP_EDGE_TTS_DISABLED
  delete process.env.GEMINI_API_KEY
})

test('speakable strips markdown, links and list markers', async () => {
  const { speakable, decodeAudio } = await import('../api/_lib/mvpVoice.ts')
  assert.equal(speakable('- **Open** daily\n- Call us at [our site](https://x.com)'), 'Open daily. Call us at our site')
  assert.ok('error' in decodeAudio(undefined, ''))
})

// ---- Owner dashboard: enriched analytics + knowledge/settings management ----
test('owner response includes dailySeries, leadStatusCounts, channelBreakdown, knowledge and editable tenant fields', async () => {
  const j = await onboardSample()
  const token = new URL(j.ownerUrl).searchParams.get('token')!
  await post('chat', { slug: j.slug, text: 'Do you take walk-ins?', channel: 'web' })
  await post('chat', { slug: j.slug, text: 'Is there parking?', channel: 'widget' })
  await post('chat', { slug: j.slug, text: 'What are your opening hours?', channel: 'voice' })
  await post('lead', { slug: j.slug, name: 'Omar', contact: 'omar@example.com', leadType: 'callback' })
  const o = await (await get('action=owner&slug=' + j.slug + '&token=' + token)).json()
  assert.equal(o.tenant.timezone, 'Asia/Dubai')
  assert.equal(o.tenant.hours, sample.hours)
  assert.equal(o.tenant.services.length, 3)
  assert.ok(Array.isArray(o.knowledge) && o.knowledge.length >= 6)
  for (const k of ['id', 'title', 'sourceType', 'content', 'createdAt']) assert.ok(k in o.knowledge[0], k)
  assert.ok(o.knowledge.some((k: { sourceType: string }) => k.sourceType === 'hours'))
  const ds = o.analytics.dailySeries
  assert.equal(ds.length, 7)
  const today = ds[6]
  assert.equal(today.conversations, 3)
  assert.equal(today.voiceCalls, 1)
  assert.equal(today.leads, 1)
  assert.equal(ds.reduce((n: number, d: { conversations: number }) => n + d.conversations, 0), 3)
  assert.deepEqual(o.analytics.channelBreakdown, { voice: 1, web: 1, widget: 1 })
  assert.deepEqual(o.analytics.leadStatusCounts, { new: 1, contacted: 0, booked: 0, closed: 0 })
})

test('update-tenant is owner-protected and refreshes generated knowledge so answers use new info', async () => {
  const j = await onboardSample()
  const token = new URL(j.ownerUrl).searchParams.get('token')!
  assert.equal((await post('update-tenant', { slug: j.slug, token: 'wrong', name: 'X' })).status, 401)
  assert.equal((await post('update-tenant', { slug: j.slug, token, timezone: 'Mars/Olympus' })).status, 400)
  assert.equal((await post('update-tenant', { slug: j.slug, token, name: 'A' })).status, 400)
  assert.equal((await post('update-tenant', { slug: j.slug, token, bookingUrl: 'not a url' })).status, 400)
  const before = await (await get('action=owner&slug=' + j.slug + '&token=' + token)).json()
  const faqCount = before.knowledge.filter((k: { sourceType: string }) => k.sourceType === 'faq').length
  const r = await post('update-tenant', {
    slug: j.slug, token, name: 'Harbour Glow Beauty', hours: 'Mon–Sun 9am–9pm',
    services: 'Haircut | AED 150 | 45 min\nKeratin treatment | AED 600', bookingUrl: 'www.example.com/new-booking',
  })
  const u = await r.json()
  assert.equal(r.status, 200, JSON.stringify(u))
  assert.equal(u.tenant.name, 'Harbour Glow Beauty')
  assert.equal(u.tenant.bookingUrl, 'https://www.example.com/new-booking')
  const hours = u.knowledge.filter((k: { sourceType: string }) => k.sourceType === 'hours')
  assert.equal(hours.length, 1, 'old hours chunk replaced, not duplicated')
  assert.equal(hours[0].content, 'Mon–Sun 9am–9pm')
  const svc = u.knowledge.find((k: { sourceType: string }) => k.sourceType === 'services')
  assert.match(svc.content, /Keratin treatment — AED 600/)
  assert.doesNotMatch(svc.content, /Manicure/)
  assert.match(u.knowledge.find((k: { sourceType: string }) => k.sourceType === 'booking').content, /new-booking/)
  assert.equal(u.knowledge.filter((k: { sourceType: string }) => k.sourceType === 'faq').length, faqCount, 'FAQs untouched')
  assert.ok(u.knowledge.some((k: { sourceType: string }) => k.sourceType === 'text'), 'notes untouched')
  const pub = await (await get('action=tenant&slug=' + j.slug)).json()
  assert.equal(pub.tenant.hours, 'Mon–Sun 9am–9pm')
  assert.equal(pub.tenant.services.length, 2)
  const c = await (await post('chat', { slug: j.slug, text: 'What are your opening hours?' })).json()
  assert.match(c.reply, /9am–9pm/)
  assert.doesNotMatch(c.reply, /Sun closed/)
})

test('add-knowledge and delete-knowledge manage FAQs, notes and PDFs with owner token', async () => {
  const j = await onboardSample()
  const token = new URL(j.ownerUrl).searchParams.get('token')!
  assert.equal((await post('add-knowledge', { slug: j.slug, token: 'bad', sourceType: 'faq', title: 'Q', content: 'A' })).status, 401)
  assert.equal((await post('add-knowledge', { slug: j.slug, token, sourceType: 'faq', title: 'Only question?' })).status, 400)
  assert.equal((await post('add-knowledge', { slug: j.slug, token, sourceType: 'weird', content: 'hello there' })).status, 400)
  const a = await (await post('add-knowledge', { slug: j.slug, token, sourceType: 'faq', title: 'Do you offer bridal packages?', content: 'Yes, bridal hair and makeup packages start at AED 900.' })).json()
  assert.equal(a.ok, true)
  assert.equal(a.items.length, 1)
  assert.equal(a.items[0].sourceType, 'faq')
  const n = await (await post('add-knowledge', { slug: j.slug, token, sourceType: 'text', title: 'Loyalty', content: 'Loyalty members get 10% off every fifth visit.' })).json()
  assert.equal(n.items[0].sourceType, 'text')
  const c = await (await post('chat', { slug: j.slug, text: 'Do you offer bridal packages?' })).json()
  assert.match(c.reply, /bridal/i)
  const pdf = await post('add-knowledge', { slug: j.slug, token, pdfBase64: Buffer.from('not a pdf').toString('base64'), pdfName: 'x.pdf' })
  assert.equal(pdf.status, 400)

  const id = a.items[0].id
  assert.equal((await post('delete-knowledge', { slug: j.slug, token: 'bad', id })).status, 401)
  assert.equal((await post('delete-knowledge', { slug: j.slug, token, id: 'does-not-exist-123' })).status, 404)
  const d = await (await post('delete-knowledge', { slug: j.slug, token, id })).json()
  assert.equal(d.deleted, id)
  assert.ok(!d.knowledge.some((k: { id: string }) => k.id === id))
  const o = await (await get('action=owner&slug=' + j.slug + '&token=' + token)).json()
  assert.ok(!o.knowledge.some((k: { id: string }) => k.id === id))
  assert.ok(o.knowledge.some((k: { title: string }) => k.title === 'Loyalty'))
})
