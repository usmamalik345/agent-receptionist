/**
 * Universal vertical templates for the multi-tenant AI receptionist SaaS.
 *
 * Three built-in verticals (Dental & Medical Clinic, Hospitality & Venue, Call Center & Support
 * Desk) plus Custom. Each vertical has a persona (greeting, terminology, handoff behaviour) that
 * the chat / voice prompt uses, and each of the three has a canonical showcase tenant that the
 * Master SaaS Dashboard seeds idempotently.
 *
 * Every vertical feeds the client's EXISTING booking / reservation / ticketing system; the
 * receptionist never replaces it.
 */

export type VerticalId = 'dental' | 'hospitality' | 'callcenter' | 'custom'

export interface VerticalProfile {
  id: VerticalId
  label: string
  /** What a booking is called in this vertical. */
  bookingNoun: string
  /** Short description of the team the receptionist hands off to. */
  team: string
  /** Extra vertical-specific behaviour added to the system prompt. */
  guidance: string[]
  greeting: (name: string) => string
}

export const VERTICALS: Record<VerticalId, VerticalProfile> = {
  dental: {
    id: 'dental',
    label: 'Dental & Medical Clinic',
    bookingNoun: 'appointment',
    team: 'clinic team',
    guidance: [
      'You are a calm, caring clinic receptionist. Use clinic words such as appointment, patient, dentist, check-up and treatment.',
      'For tooth pain or urgent dental problems, share the clinic\'s own emergency / triage notes if available, and offer an appointment request. Never diagnose or suggest medicines.',
      'Appointments are requests for the clinic\'s existing booking system and staff to confirm.',
    ],
    greeting: (n) => `Hello! I'm the AI receptionist at ${n}. I can help with appointments, treatments, prices, insurance and opening hours. How can I help you today?`,
  },
  hospitality: {
    id: 'hospitality',
    label: 'Hospitality & Venue',
    bookingNoun: 'reservation',
    team: 'reservations team',
    guidance: [
      'You are a warm, polished hospitality host. Use venue words such as reservation, table, guests, dining, event and suite.',
      'Reservations are passed to the venue\'s existing reservation system or reservations team to confirm. Never claim a table, room or event is confirmed.',
    ],
    greeting: (n) => `Welcome to ${n}! I'm the AI host. I can help with table or event reservations, dining hours, private events and menus. How may I help you?`,
  },
  callcenter: {
    id: 'callcenter',
    label: 'Call Center & Support Desk',
    bookingNoun: 'support ticket',
    team: 'support agents',
    guidance: [
      'You are an efficient, friendly customer support receptionist handling high volumes of calls. Use support words such as support ticket, callback, order, account and agent.',
      'Answer order, delivery, account and policy questions only from the support notes.',
      'If the caller is upset, has a complaint, a billing dispute, an account security issue, or asks for an agent, hand off to a human support agent and offer to log a support ticket or callback with their name and contact.',
    ],
    greeting: (n) => `Hi, you've reached ${n}. I'm the AI support receptionist. I can help with orders, accounts, FAQs, or log a support ticket or callback for our agents. How can I help?`,
  },
  custom: {
    id: 'custom',
    label: 'Custom Business',
    bookingNoun: 'booking',
    team: 'team',
    guidance: [],
    greeting: (n) => `Hi! I'm the AI receptionist at ${n}. Ask me about services, prices or opening hours, or tell me you'd like to book.`,
  },
}

/** Map any stored vertical string (including legacy free-text values) to a vertical id. */
export function verticalId(v: string | null | undefined): VerticalId {
  const s = String(v ?? '').toLowerCase().trim()
  if (!s) return 'custom'
  if (s === 'dental' || s === 'hospitality' || s === 'callcenter' || s === 'custom') return s
  if (/call ?cent|support|help ?desk|customer service|bpo/.test(s)) return 'callcenter'
  if (/hospitality|hotel|restaurant|venue|resort|dining|cafe|café|event/.test(s)) return 'hospitality'
  if (/dental|dentist|clinic|medical|doctor|health|physio|ortho/.test(s)) return 'dental'
  return 'custom'
}

export const verticalProfile = (v: string | null | undefined): VerticalProfile => VERTICALS[verticalId(v)]

export interface ShowcaseTenant {
  slug: string
  name: string
  vertical: VerticalId
  timezone: string
  hours: string
  services: Array<{ name: string; price?: string; duration?: string }>
  bookingUrl: string | null
  bookingNotes: string
  faqs: Array<{ q: string; a: string }>
  notes: string
}

export const SHOWCASE_TENANTS: ShowcaseTenant[] = [
  {
    slug: 'brightsmile-dental-clinic',
    name: 'BrightSmile Dental Clinic',
    vertical: 'dental',
    timezone: 'Asia/Dubai',
    hours: 'Saturday–Thursday: 9am–8pm\nFriday: 2pm–8pm',
    services: [
      { name: 'Dental check-up and consultation', price: 'AED 150', duration: '30 min' },
      { name: 'Scale and polish (teeth cleaning)', price: 'AED 300', duration: '45 min' },
      { name: 'Teeth whitening', price: 'AED 1,200', duration: '60 min' },
      { name: 'Dental implant (per implant, crown extra)', price: 'from AED 4,500', duration: '60 min' },
      { name: 'Composite filling', price: 'from AED 350', duration: '40 min' },
      { name: 'Root canal treatment', price: 'from AED 1,500', duration: '90 min' },
      { name: 'Emergency toothache visit', price: 'AED 250', duration: '30 min' },
    ],
    bookingUrl: 'https://example.com/brightsmile-booking',
    bookingNotes: 'Appointment requests are sent to the clinic\'s existing booking system. The clinic team confirms every appointment by phone or WhatsApp; the receptionist never confirms an appointment itself.',
    faqs: [
      { q: 'Do you accept dental insurance?', a: 'Yes. BrightSmile accepts most major dental insurance plans, including Daman, AXA and Oman Insurance. Please bring your insurance card; the front desk checks your coverage before treatment.' },
      { q: 'I have a severe toothache. What should I do?', a: 'For a severe toothache, swelling or a broken tooth, call the clinic and ask for an emergency toothache visit (AED 250). Same-day emergency slots are kept free every day. If there is heavy bleeding that will not stop or swelling that makes breathing hard, go to the nearest hospital emergency department.' },
      { q: 'How often should I get a teeth cleaning?', a: 'Most patients book a scale and polish every 6 months. The dentist may recommend more frequent cleanings after a check-up.' },
      { q: 'How long does a dental implant take?', a: 'Placing a dental implant usually takes about 60 minutes. The crown is fitted after healing, normally 3 to 6 months later. The implant consultation confirms the plan and price.' },
      { q: 'Where is the clinic and is there parking?', a: 'BrightSmile Dental Clinic is on the ground floor of Marina View Tower, Dubai Marina. Free visitor parking is available in the building basement.' },
      { q: 'Do you treat children?', a: 'Yes, children from age 3 are welcome. A children\'s check-up costs AED 150.' },
    ],
    notes: 'Payment methods: cash, credit card and most insurance direct billing. New patients should arrive 10 minutes early to complete a registration form.',
  },
  {
    slug: 'palm-oasis-hospitality',
    name: 'Palm Oasis Resort & Dining',
    vertical: 'hospitality',
    timezone: 'Asia/Dubai',
    hours: 'Breakfast: 7am–11am\nLunch: 12:30pm–3:30pm\nDinner: 7pm–11:30pm\nPool and beach: 8am–7pm',
    services: [
      { name: 'Restaurant table reservation', price: 'No reservation fee' },
      { name: 'Private dining room (up to 20 guests)', price: 'Minimum spend AED 3,000' },
      { name: 'Beach cabana day pass', price: 'AED 450 per cabana' },
      { name: 'Wedding and event venue hire', price: 'On request' },
      { name: 'Sunday brunch', price: 'AED 295 per person' },
    ],
    bookingUrl: 'https://example.com/palm-oasis-reservations',
    bookingNotes: 'Reservation requests are passed to the resort\'s existing reservation app and the reservations team, who confirm availability. The AI host works alongside that reservation system and never replaces it.',
    faqs: [
      { q: 'How do I reserve a table?', a: 'You can reserve a table through the resort\'s online reservation page or ask the host to pass your name, contact, date, time and party size to the reservations team, who confirm availability.' },
      { q: 'Can I book a private event or wedding?', a: 'Yes. The private dining room seats up to 20 guests with a minimum spend of AED 3,000. Weddings and larger events are quoted on request by the events team; share your date and guest count and they will follow up.' },
      { q: 'Do you have vegetarian or halal options?', a: 'All meat served at Palm Oasis is halal, and the menu has vegetarian and vegan dishes. Please tell the team about any allergies when you reserve.' },
      { q: 'Is there a dress code?', a: 'Smart casual. Swimwear is only allowed at the pool and beach areas, not in the main restaurant at dinner.' },
      { q: 'What time is Sunday brunch?', a: 'Sunday brunch runs from 12:30pm to 4pm and costs AED 295 per person. Reservations are recommended.' },
      { q: 'Is parking available?', a: 'Complimentary valet parking is available for restaurant and event guests.' },
    ],
    notes: 'Groups of 8 or more need a reservation. The pool and beach cabanas are for resort guests and day-pass holders.',
  },
  {
    slug: 'swiftcare-support-desk',
    name: 'SwiftCare Customer Support Center',
    vertical: 'callcenter',
    timezone: 'Asia/Dubai',
    hours: 'Support desk: 24 hours a day, 7 days a week\nHuman agents for billing disputes: 8am–10pm',
    services: [
      { name: 'Order status and delivery questions', price: 'Free' },
      { name: 'Returns and refunds', price: 'Free' },
      { name: 'Account and login help', price: 'Free' },
      { name: 'Callback request', price: 'Free' },
      { name: 'Support ticket', price: 'Free' },
    ],
    bookingUrl: null,
    bookingNotes: 'Support tickets and callback requests are logged in the support center\'s existing ticketing system. Human agents pick them up and follow up; the receptionist never closes a ticket itself.',
    faqs: [
      { q: 'Where is my order?', a: 'Standard delivery takes 2 to 4 business days and express delivery takes 1 business day. A tracking link is emailed when the order ships. Have your order number ready and the team can check the status.' },
      { q: 'What is your return policy?', a: 'Items can be returned within 14 days of delivery if unused and in the original packaging. Refunds are issued to the original payment method within 5 to 7 business days after the return is received.' },
      { q: 'How do I reset my account password?', a: 'Use the "Forgot password" link on the login page. A reset link is sent to your registered email and is valid for 30 minutes. For account security, agents never ask for your password.' },
      { q: 'How do I change my delivery address?', a: 'The delivery address can be changed before the order ships. Log a support ticket with your order number and the new address, and the team will update it.' },
      { q: 'How do I speak to a human agent?', a: 'Ask for an agent at any time. The support receptionist logs a callback or support ticket with your name and contact, and a human agent follows up. Billing dispute agents are available 8am to 10pm.' },
      { q: 'Which payment methods do you accept?', a: 'Visa, Mastercard, Apple Pay and cash on delivery are accepted.' },
    ],
    notes: 'Escalation policy: complaints, billing disputes, account security issues and any request for a human agent are handed to human support agents. Warranty claims are handled by the warranty team within 3 business days.',
  },
]
