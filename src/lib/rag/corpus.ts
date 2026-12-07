/**
 * One business's notes: FAQs, hours, addresses, policies, prices, services,
 * emergency advice. Built only from that tenant's config. Nothing is invented,
 * and a missing price stays "not published".
 */
import { money, type Tenant } from '../../../server/platform/tenant.ts'
import type { DayKey } from '../../../server/agents/hoursTool.ts'

export type RagSource = 'faq' | 'policy' | 'hours' | 'service' | 'pricing' | 'location' | 'emergency' | 'about' | 'after_hours'

export interface RagDoc {
  id: string
  businessId: string
  title: string
  source: RagSource
  /** What the receptionist may say. */
  text: string
  /** Extra index words. Not spoken. */
  terms: string
}

const DAY_NAMES: Record<DayKey, string> = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
}
const DAYS = Object.keys(DAY_NAMES) as DayKey[]

export function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

// Same caller wording the voice retrieval has indexed since b2beb16 ("Where are you based?", "Which day are you closed?").
const HOURS_TERMS = 'open opening close closing closed hours time times day days today weekday weekend late early'
const LOCATION_TERMS = 'address where based located location find directions phone number call ring'
const PRICE_TERMS = 'price cost rate charge fee how much'
const CHECKIN_TERMS = 'check-in checkin check-out checkout arrive arrival leave departure time hours'
const CANCEL_TERMS = 'cancel cancellation refund policy free'

export function buildDocuments(tenant: Tenant): RagDoc[] {
  const docs: RagDoc[] = []
  const id = tenant.id
  tenant.faqs.forEach((f, i) => {
    docs.push({
      id: `faq:${i}`,
      businessId: id,
      title: f.q,
      source: 'faq',
      text: f.a,
      terms: f.keywords ?? '',
    })
  })
  for (const loc of tenant.locations) {
    const key = slug(loc.name)
    const days = DAYS.map((d) => `${DAY_NAMES[d]} ${loc.hours[d]}`).join(', ')
    docs.push({
      id: `hours:${key}`,
      businessId: id,
      title: `${loc.name} opening hours`,
      source: 'hours',
      text: `${loc.name} opening hours: ${days}.`,
      terms: HOURS_TERMS,
    })
    docs.push({
      id: `location:${key}`,
      businessId: id,
      title: `${loc.name} address`,
      source: 'location',
      text: `${loc.name} address: ${loc.address}. Phone ${loc.phone}.`,
      terms: LOCATION_TERMS,
    })
  }
  if (tenant.hotel) {
    const h = tenant.hotel
    docs.push({
      id: 'policy:check-in',
      businessId: id,
      title: 'Check-in and check-out',
      source: 'policy',
      text: `Check-in is from ${h.checkInTime} and check-out is by ${h.checkOutTime}.`,
      terms: CHECKIN_TERMS,
    })
    docs.push({
      id: 'policy:cancellation',
      businessId: id,
      title: 'Cancellation policy',
      source: 'policy',
      text: `Cancellation policy: ${h.cancellationPolicy}`,
      terms: CANCEL_TERMS,
    })
    for (const room of h.rooms) {
      const key = slug(room.type)
      if (room.ratePerNight === null) {
        docs.push({
          id: `service:${key}`,
          businessId: id,
          title: room.type,
          source: 'service',
          text: `${room.type} (up to ${room.maxGuests} guests): the nightly rate is not published. Reservations confirm the rate.`,
          terms: `${PRICE_TERMS} room suite villa`,
        })
      } else {
        docs.push({
          id: `price:${key}`,
          businessId: id,
          title: room.type,
          source: 'pricing',
          text: `${room.type}: ${money(tenant, room.ratePerNight)} per night, up to ${room.maxGuests} guests.`,
          terms: PRICE_TERMS,
        })
      }
    }
  }
  if (tenant.dental) {
    for (const tr of tenant.dental.treatments) {
      const key = slug(tr.name)
      if (tr.price === null) {
        docs.push({
          id: `service:${key}`,
          businessId: id,
          title: tr.name,
          source: 'service',
          text: `${tr.name}: the price is not published and is given after an assessment. Appointment length ${tr.durationMin} minutes.`,
          terms: PRICE_TERMS,
        })
      } else {
        docs.push({
          id: `price:${key}`,
          businessId: id,
          title: tr.name,
          source: 'pricing',
          text: `${tr.name}: from ${money(tenant, tr.price)}. Appointment length ${tr.durationMin} minutes.`,
          terms: PRICE_TERMS,
        })
      }
    }
    const e = tenant.dental.emergency
    docs.push({
      id: 'emergency',
      businessId: id,
      title: 'Emergency advice',
      source: 'emergency',
      text: `${e.message} ${e.severeAdvice}`.trim(),
      terms: 'emergency urgent pain swelling severe same-day',
    })
  }
  return docs
}

export interface SamplePrompt {
  label: string
  question: string
}

/** Buttons on the business page. Drawn from that tenant's own notes, plus one question no note covers, plus a booking hand-off. */
export function samplePrompts(tenant: Tenant): SamplePrompt[] {
  const out: SamplePrompt[] = []
  for (const f of tenant.faqs.slice(0, 3)) out.push({ label: f.q, question: f.q })
  if (tenant.hotel) {
    out.push({ label: 'What time is check-in?', question: 'What time is check-in?' })
    const priced = tenant.hotel.rooms.find((r) => r.ratePerNight !== null)
    if (priced) out.push({ label: `How much is a ${priced.type}?`, question: `How much is a ${priced.type}?` })
    out.push({ label: 'Book a room for Friday', question: 'I would like to book a room for Friday night.' })
  } else {
    out.push({ label: 'What are your opening hours?', question: 'What are your opening hours?' })
    const priced = tenant.dental?.treatments.find((tr) => tr.price !== null)
    if (priced) out.push({ label: `How much is a ${priced.name}?`, question: `How much is a ${priced.name}?` })
    out.push({ label: 'Book an appointment', question: 'I would like to book an appointment for next Tuesday.' })
  }
  out.push({ label: 'Do you have a rooftop helipad?', question: 'Do you have a rooftop helipad?' })
  return out
}
