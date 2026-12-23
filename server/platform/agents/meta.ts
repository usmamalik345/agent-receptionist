/**
 * Meta agent: questions about the receptionist itself rather than the business
 * ("who are you?", "are you a robot?", "what model do you run on?", "tell me a joke").
 * Rules + per-tenant templates only: no model call, no tools. Replies are short and
 * voice-friendly, always say honestly that this is an AI virtual receptionist (never a
 * human), never name the stack or reveal prompts, then steer back to a business task.
 * Booking state is never touched; the orchestrator re-asks the pending booking step.
 */
import { ALLOW } from '../tools.ts'
import type { AgentReply } from '../protocol.ts'
import type { Tenant } from '../tenant.ts'

export type MetaKind = 'identity' | 'human_check' | 'capabilities' | 'tech' | 'off_topic' | 'small_talk' | 'audio_check'

const HUMAN_CHECK = /\b(are|r) (you|u) (a |an )?(real|human|person|robot|bot|ai|a\.i\.|machine|computer|recording|automated|actual person|live person)\b|\b(am i|are we) (talking|speaking|chatting) (to|with) (a |an )?(human|person|real person|robot|bot|ai|machine|computer|recording)\b|\bis (this|that) (a |an )?(robot|bot|ai|machine|computer|recording|real person|human|automated)\b/i
const TECH = /\b(which|what) (ai |language |llm |large language )?(model|llm|tech(nology)?|tech stack|stack|software|engine|api|voice engine)\b.{0,30}\b(you|this|use|run|power|built)\b|\bwhat are you (built|made|running|powered|trained) (on|with|by)\b|\bwho (made|built|created|developed|programmed|trained) you\b|\b(chat ?gpt|gpt[- ]?\d*|openai|groq|llama|livekit|assembly ?ai|claude|anthropic|gemini|grok|inworld|deepgram|whisper)\b|\bare you (chat ?gpt|gpt|an? (llm|language model))\b/i
const IDENTITY = /\b(who|what) (are|r) (you|u)\b|\bwhat('?s| is) your name\b|\bwhat (type|kind|sort) of (agent|assistant|bot|ai|receptionist|system|thing) (are|r) (you|u)\b|\bwho (am i|is this|are we) (talking|speaking) (to|with)\b|\b(which|what) company (are you|is this|do you (work for|represent))\b|\bwho do you work for\b|\bintroduce yourself\b/i
const CAPABILITIES = /\bwhat (can|do|else can) you (do|help( me)? with)\b|\bhow can you help\b|\bwhat are you (able to do|for)\b|\bwhat (services|things) (can|do) you\b/i
const OFF_TOPIC = /\b(weather|forecast|tell me (a |an )?(joke|story|fun fact|riddle)|a joke|riddle|sing (a|me|something)|write (me )?(a |an )?(poem|song|essay|code)|poem|politics|election|president|prime minister|bitcoin|crypto|stock market|meaning of life|homework|what time is it in|who won)\b/i
const SMALL_TALK = /^(hi |hey |hello )?(how are you( doing)?|how'?s it going|how is your day|are you (ok|okay|well))\b[\s?!.]*$/i
// caller checking the line / connection (voice calls): answer naturally, never a notes refusal
const AUDIO_CHECK = /\b(can|could|do) you hear me\b|\bare you there\b|\bis anyone there\b|\bcan you hear\b|\bhello\?? hello\b/i
const BOOKING_WORDS = /\b(book|booking|appointment|reserve|reservation|room|availability|available)\b/i

/** Rule match for a meta question; null when the turn is about the business. */
export function metaKind(text: string): MetaKind | null {
  const t = text.trim()
  if (!t) return null
  if (t.length <= 60 && AUDIO_CHECK.test(t)) return 'audio_check'
  if (HUMAN_CHECK.test(t)) return 'human_check'
  if (TECH.test(t)) return 'tech'
  if (IDENTITY.test(t)) return 'identity'
  if (CAPABILITIES.test(t) && !BOOKING_WORDS.test(t)) return 'capabilities'
  if (SMALL_TALK.test(t)) return 'small_talk'
  if (OFF_TOPIC.test(t) && !BOOKING_WORDS.test(t)) return 'off_topic'
  return null
}

const brand = (t: Tenant) => t.name.replace(/\s*\(SAMPLE\)\s*/i, '')
const listJoin = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`)

/** What this receptionist can help with, from the tenant config and the agents' tool allow-lists. */
export function capabilities(t: Tenant): string[] {
  const out: string[] = []
  const book = ALLOW.booking
  if (t.vertical === 'hotel' && t.hotel?.rooms.length && book.has('check_room_availability') && book.has('book_room')) out.push('booking a room')
  if (t.vertical === 'dental' && t.dental?.treatments.length && book.has('check_availability') && book.has('book_appointment')) out.push('booking an appointment')
  if (ALLOW.faq.has('get_hours') && t.locations.length) out.push('opening hours')
  const priced = t.vertical === 'hotel' ? t.hotel?.rooms.some((r) => r.ratePerNight !== null) : t.dental?.treatments.some((x) => x.price !== null)
  if (ALLOW.faq.has('get_prices') && priced) out.push(t.vertical === 'hotel' ? 'room rates' : 'treatment prices')
  if (t.vertical === 'hotel' && ALLOW.faq.has('get_policy')) out.push('check-in times')
  if (t.vertical === 'dental' && t.dental?.emergency) out.push('urgent dental advice')
  if (ALLOW.faq.has('search_knowledge') && t.faqs.length) out.push(`questions about the ${t.vertical === 'hotel' ? 'hotel' : 'practice'}`)
  return out
}

/** Gentle steer back to the business (or nothing, when a booking step will be re-asked). */
export function metaRedirect(t: Tenant, bookingActive: boolean): string {
  if (bookingActive) return ''
  return t.vertical === 'hotel' ? 'Would you like to check availability for a room?' : 'Would you like to book an appointment?'
}

export function runMetaAgent(t: Tenant, kind: MetaKind, opts: { bookingActive: boolean }): AgentReply {
  const name = brand(t)
  const me = t.voice.agentName
  const role = `the AI virtual receptionist for ${name}`
  // top three only: a spoken list longer than that is hard to follow on a call
  const can = listJoin(capabilities(t).slice(0, 3))
  let text: string
  switch (kind) {
    case 'identity':
      text = `I'm ${me}, ${role}. I can help with ${can}.`
      break
    case 'human_check':
      text = `No, I'm an AI virtual receptionist, not a person. I can help with ${can}, or pass you to the team.`
      break
    case 'capabilities':
      text = `I can help with ${can}.`
      break
    case 'tech':
      text = `I'm ${role}, and I'm not able to share how I'm built. I can help with ${can}.`
      break
    case 'audio_check':
      text = 'Yes, I can hear you clearly. How can I help you today?'
      break
    case 'small_talk':
      text = "I'm doing well, thanks for asking."
      break
    case 'off_topic':
      text = `Sorry, I can only help with things to do with ${name}.`
      break
  }
  const redirect = metaRedirect(t, opts.bookingActive)
  return {
    type: 'reply', agent: 'meta', text: redirect ? `${text} ${redirect}` : text, source: 'template',
    grounding: [name, me, can], citations: [], model: null, tokens: null, decision: `meta:${kind}`,
  }
}
