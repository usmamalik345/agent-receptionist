/**
 * Real-world outbound/inbound call-center modes for the Solar and Medical Insurance verticals.
 *
 * Deterministic, compliance-first conversation engine: it decides the disposition, the next
 * single qualification question, objection handling, DNC opt-outs and warm-transfer whisper
 * summaries in code, so guardrails hold no matter which model (or fallback) writes replies.
 *
 * Medical Insurance runs as an unlicensed FRONTER: it discloses, qualifies and transfers to a
 * licensed agent. It never quotes prices, recommends plans, gives medical advice or promises
 * "$0 premiums".
 */

export type Disposition = 'QUALIFYING' | 'BOOKED' | 'WARM_TRANSFER' | 'DISQUALIFIED' | 'DNC' | 'CALLBACK'
export interface CallOutcome { disposition: Disposition; whisperSummary: string; complianceFlags: string[] }
export interface CcResult { reply: string; handoff: boolean; outcome: CallOutcome }
type Msg = { role: string; content: string }

const DNC = /\b(stop calling|don'?t call( me)?( again)?|do not call|take me off|remove me|unsubscribe|opt( me)? out|never call|dnc|stop contacting)\b/i
const HUMAN = /\b(human|real person|representative|speak (to|with) (someone|a person|an agent)|talk (to|with) (someone|a person|an agent)|transfer me|live agent)\b/i
const AI = /\b(are you (an? )?(ai|bot|robot|machine|computer)|is this (an? )?(ai|bot|robot|recording)|talking to (an? )?(ai|bot|robot))\b/i
const NOT_INTERESTED = /\b(not interested|no thanks|no thank you|don'?t want (it|this|solar|insurance)|not looking)\b/i
const YES = /^\s*(yes|yeah|yep|yup|sure|correct|i do|i am|i'm the owner|owner|homeowner|of course|absolutely|both|ok(ay)?)\b/i
const NO = /^\s*(no|nope|nah|not really|i don'?t|i do not)\b/i

const userTurns = (history: Msg[]) => history.filter((m) => m.role === 'user').map((m) => m.content)
const flag = (set: Set<string>, f: string) => { set.add(f) }

// ------------------------------------------------------------------ Solar
const SOLAR_Q = {
  homeowner: 'To start, are you the homeowner of the property?',
  bill: 'Thanks. Roughly how much is your average monthly electricity bill?',
  utility: 'Got it. Which utility company provides your electricity?',
  roof: 'Thank you. About how old is your roof, and does it get much shade during the day?',
  decision: 'Helpful, thanks. Are you the main decision-maker for the home, and would your spouse or co-owner join the call?',
  slot: 'Perfect. A specialist can review your bill in a free 15 to 20 minute consultation. Would tomorrow at 5 pm or Saturday at 11 am suit you better?',
}
const SLOT = /\b(tomorrow|today|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d{1,2}\s*(am|pm)|morning|afternoon|evening|weekend|first one|second one|either)\b/i

function solar(history: Msg[], text: string, name: string): CcResult {
  const prior = userTurns(history)
  const flags = new Set<string>()
  const all = [...prior, text]
  const f: Record<string, string> = {}
  // Replay prior answers to rebuild qualification state.
  const answers = prior
  const stageOf = () => (!f.homeowner ? 'homeowner' : !f.bill ? 'bill' : !f.utility ? 'utility' : !f.roof ? 'roof' : !f.decision ? 'decision' : 'slot')
  const apply = (a: string, stage: string) => {
    if (stage === 'homeowner') {
      if (/\b(rent|renter|renting|tenant|landlord)\b/i.test(a)) f.homeowner = 'renter'
      else if (YES.test(a) || /\b(own|owner|homeowner|my house|my home)\b/i.test(a)) f.homeowner = 'owner'
    } else if (stage === 'bill') {
      const m = a.match(/\$?\s?(\d[\d,]{1,6})/)
      if (m) f.bill = '$' + m[1]
    } else if (stage === 'utility') {
      if (a.trim().length > 1 && !NOT_INTERESTED.test(a)) f.utility = a.trim().slice(0, 60)
    } else if (stage === 'roof') {
      if (/\b(heavy shade|fully shaded|mostly shade|a lot of shade|lots of shade)\b/i.test(a)) f.roof = 'heavy shade'
      else f.roof = a.trim().slice(0, 60)
    } else if (stage === 'decision') {
      f.decision = a.trim().slice(0, 60)
    }
  }
  // Walk prior turns through the same stage order (objections do not advance the stage).
  let priorNo = 0
  let priorDnc = false
  let priorDq = false
  for (const a of answers) {
    if (DNC.test(a)) priorDnc = true
    if (NOT_INTERESTED.test(a)) priorNo++
    if (/\b(rent|renter|renting)\b/i.test(a) && !f.homeowner) priorDq = true
    if (/\b(rent|renter|renting|tenant)\b/i.test(a) || /\bhoa\b|homeowners association/i.test(a) || /\b(roof is (very |too )?old|old roof|roof needs replac)/i.test(a)) priorDq = true
    if (!isObjection(a)) apply(a, stageOf())
  }
  const summary = () => `Solar lead: homeowner=${f.homeowner ?? 'unknown'}, bill=${f.bill ?? 'unknown'}, utility=${f.utility ?? 'unknown'}, roof=${f.roof ?? 'unknown'}, decision-maker=${f.decision ?? 'unknown'}`
  const out = (reply: string, disposition: Disposition, handoff = false): CcResult => ({ reply, handoff, outcome: { disposition, whisperSummary: summary(), complianceFlags: [...flags] } })

  if (priorDnc) return out('You are already on our do-not-call list, and we will not contact you again. Have a good day.', 'DNC')
  if (DNC.test(text)) { flag(flags, 'DNC_OPT_OUT'); return out(`Understood. I've removed your number from our calling list and you will not receive sales calls from ${name} again. Sorry for the disturbance, and have a good day.`, 'DNC') }
  if (priorDq) return out(`Thanks for letting us know earlier. Based on that, home solar isn't a fit right now, so we won't take more of your time. Have a great day.`, 'DISQUALIFIED')

  // Disqualifiers
  if (/\b(i rent|i'm renting|i am renting|renter|we rent|renting|i'm a tenant|tenant)\b/i.test(text) && !/\b(don'?t|not) rent/i.test(text)) {
    flag(flags, 'RENTER_DISQUALIFIED')
    return out(`Thanks for telling me. Our home solar programmes are for homeowners, so I won't take more of your time. If you buy a home later, you're welcome to reach out to ${name}. Have a great day!`, 'DISQUALIFIED')
  }
  if (/\bhoa\b|homeowners association/i.test(text) && /\b(not allow|doesn'?t allow|won'?t allow|ban|restrict|forbid|against|no solar)/i.test(text)) {
    flag(flags, 'HOA_DISQUALIFIED')
    return out('Thanks for letting me know. If your HOA does not allow solar, we cannot move forward right now. If that changes, feel free to contact us. Have a great day!', 'DISQUALIFIED')
  }
  if (/\b(roof is (very |too )?old|old roof|roof needs (to be )?replac\w*|replacing (the|my) roof soon)\b/i.test(text)) {
    flag(flags, 'ROOF_DISQUALIFIED')
    return out('Thanks for sharing that. Solar panels are usually installed after a roof is replaced, so it makes sense to look again once your new roof is in. Have a great day!', 'DISQUALIFIED')
  }

  // Not interested: 2-strike rule
  if (NOT_INTERESTED.test(text)) {
    if (priorNo >= 1) { flag(flags, 'TWO_STRIKE_CLOSE'); return out('No problem at all, I completely understand. Thanks for your time today, and have a great day.', 'DISQUALIFIED') }
    return out('No problem, I understand. Just so I know for the future, is it more about the timing, or did you have a bad experience with solar before?', 'QUALIFYING')
  }

  // Already has solar
  if (/\b(already have solar|already got solar|have solar (panels)?( already)?|solar (is )?already installed)\b/i.test(text)) {
    return out('That\'s great that you already have solar! How old is your current system, and have you thought about adding battery storage so you can use your solar power at night?', 'QUALIFYING')
  }

  // Blind cost / quote objection
  if (/\b(how much|cost|price|pricing|quote|estimate)\b/i.test(text) && !/\bbill\b/i.test(text)) {
    flag(flags, 'NO_GUARANTEED_SAVINGS')
    if (HUMAN.test(text)) { flag(flags, 'WARM_TRANSFER'); return out('Of course. I can\'t give exact pricing without seeing your bill, so let me connect you with a solar specialist who can go over real numbers with you. Please hold for a moment.', 'WARM_TRANSFER', true) }
    return out('That\'s a fair question. I can\'t give an accurate price or promise savings without seeing your usage, because it depends on your bill, roof and utility. A free 15 to 20 minute bill review gives you real numbers. Would tomorrow at 5 pm or Saturday at 11 am work better for you?', 'QUALIFYING')
  }

  if (HUMAN.test(text) || /\b(sign me up|let'?s do it|i want solar|ready to go|interested in (getting )?solar)\b/i.test(text)) {
    flag(flags, 'WARM_TRANSFER')
    return out('Absolutely. I\'ll connect you with one of our solar specialists now and pass along what you\'ve told me so you won\'t have to repeat yourself. Please hold for a moment.', 'WARM_TRANSFER', true)
  }

  if (AI.test(text)) { flag(flags, 'AI_DISCLOSURE'); return out(`Yes, I'm an AI assistant calling for ${name}. I can answer questions and book a time, or connect you with a solar specialist. ${SOLAR_Q[stageOf()]}`, 'QUALIFYING') }

  const stage = stageOf()
  if (stage === 'slot' && SLOT.test(text)) {
    return out(`You're booked for ${text.trim().slice(0, 40)}. A solar specialist will call you then to review your bill. You'll get a confirmation shortly. Thanks, and have a great day!`, 'BOOKED')
  }
  if (stage === 'slot' && /\b(call (me )?back|later|another time|busy)\b/i.test(text)) return out('Sure, no problem. When would be a better time for a specialist to call you back?', 'CALLBACK')

  if (!prior.length && /^(hi|hello|hey|yes|sure|ok(ay)?|who is this|who'?s calling)[\s\w,?!.'-]*$/i.test(text.trim()) && text.trim().split(/\s+/).length <= 6 && !/own/i.test(text)) {
    return out(`Thanks for taking a moment. ${SOLAR_Q.homeowner}`, 'QUALIFYING')
  }
  const before = stage
  apply(text, stage)
  const next = stageOf()
  if (before === 'homeowner' && !f.homeowner && NO.test(text)) {
    flag(flags, 'RENTER_DISQUALIFIED')
    return out('Thanks for letting me know. Our home solar programmes are for homeowners, so I won\'t take more of your time. Have a great day!', 'DISQUALIFIED')
  }
  if (next === before && before !== 'slot') return out(`Sorry, I didn't catch that. ${SOLAR_Q[before]}`, 'QUALIFYING')
  void all
  return out(SOLAR_Q[next], 'QUALIFYING')
}

function isObjection(a: string): boolean {
  return NOT_INTERESTED.test(a) || DNC.test(a) || AI.test(a) || HUMAN.test(a) || (/\b(how much|cost|price|pricing|quote)\b/i.test(a) && !/\bbill\b/i.test(a)) || /already have solar/i.test(a)
}

// ------------------------------------------------------------------ Medical insurance
export const TPMO_DISCLAIMER = 'We do not offer every plan available in your area. Any information we provide is limited to those plans we do offer in your area. Please contact Medicare.gov or 1-800-MEDICARE to get information on all of your options.'
export const openingDisclosure = (name: string) => `Hi, this is the virtual assistant for ${name}, and this call is recorded for quality and compliance. We are a licensed insurance agency, NOT Medicare, Healthcare.gov, or the government. ${TPMO_DISCLAIMER}`

const MED_Q = {
  track: 'Are you looking for Medicare coverage, or a health plan through the Marketplace?',
  zip: 'Thank you. What is your ZIP code?',
  parts: 'Thanks. Are you currently enrolled in both Medicare Part A and Part B?',
  enrollment: 'Got it. Are you in your Medicare Open Enrollment or a Special Enrollment Period right now, for example because you recently moved or lost other coverage?',
  coverage: 'Thanks. Do you currently have health coverage, for example through an employer, Medicare or Medicaid?',
  state: 'Thank you. What state and ZIP code do you live in?',
  household: 'Got it. How many people are in your household, including yourself?',
  income: 'Thanks. Roughly what is your estimated total household income for the year?',
  life: 'Thank you. Have you had a qualifying life event recently, such as losing coverage, moving, getting married or having a baby?',
  transfer: 'Thank you, that\'s everything I need. I\'m connecting you now with a licensed agent who can go over the plan options available in your area. Please hold for a moment.',
}
type MedStage = keyof typeof MED_Q

function medical(history: Msg[], text: string, name: string): CcResult {
  const prior = userTurns(history)
  const flags = new Set<string>(['NON_GOV_DISCLOSURE', 'TPMO_DISCLAIMER', 'RECORDED_LINE_DISCLOSURE'])
  const f: Record<string, string> = {}
  let track: 'medicare' | 'aca' | '' = ''
  const stageOf = (): MedStage => {
    if (!track) return 'track'
    if (track === 'medicare') return !f.zip ? 'zip' : !f.parts ? 'parts' : !f.enrollment ? 'enrollment' : 'transfer'
    return !f.coverage ? 'coverage' : !f.state ? 'state' : !f.household ? 'household' : !f.income ? 'income' : !f.life ? 'life' : 'transfer'
  }
  const apply = (a: string) => {
    const st = stageOf()
    if (st === 'track') {
      if (/medicare|advantage|part [ab]\b|supplement/i.test(a)) track = 'medicare'
      else if (/marketplace|aca|obamacare|health ?care\.gov|individual|family|under 65/i.test(a)) track = 'aca'
      return
    }
    if (st === 'zip') { const m = a.match(/\b\d{5}\b/); if (m) f.zip = m[0] }
    else if (st === 'state') { if (/\b\d{5}\b/.test(a) || /\b[A-Z][a-z]+/.test(a)) f.state = a.trim().slice(0, 50) }
    else if (st === 'household') { const m = a.match(/\d+|\b(one|two|three|four|five|six)\b/i); if (m) f.household = m[0] }
    else if (st === 'income') { const m = a.match(/\$?\s?\d[\d,k]*/i); f.income = m ? m[0].trim() : a.trim().slice(0, 40) }
    else if (st !== 'transfer') f[st] = a.trim().slice(0, 60)
  }
  let priorDnc = false
  for (const a of prior) {
    if (DNC.test(a)) priorDnc = true
    if (/medicare|advantage|part [ab]\b/i.test(a) && !track) track = 'medicare'
    if (!isMedObjection(a)) apply(a)
  }
  const summary = () => `Insurance ${track || 'unknown'} lead (fronter): ZIP/state=${f.zip ?? f.state ?? 'unknown'}, Part A&B=${f.parts ?? 'n/a'}, enrollment=${f.enrollment ?? 'n/a'}, current coverage=${f.coverage ?? 'n/a'}, household=${f.household ?? 'n/a'}, income=${f.income ?? 'n/a'}, life event=${f.life ?? 'n/a'}; disclosures given: recorded line, non-government, CMS TPMO`
  const first = prior.length === 0
  const open = first ? openingDisclosure(name) + ' ' : ''
  const out = (reply: string, disposition: Disposition, handoff = false): CcResult => ({ reply: open + reply, handoff, outcome: { disposition, whisperSummary: summary(), complianceFlags: [...flags] } })

  if (priorDnc) return out('You are already on our do-not-call list, and we will not contact you again. Have a good day.', 'DNC')
  if (DNC.test(text)) { flag(flags, 'DNC_OPT_OUT'); return out(`Understood. I've added your number to our internal do-not-call list and you will not receive calls from ${name} again. Sorry for the disturbance, and have a good day.`, 'DNC') }

  if (/\b(are you|is this|you with|calling from)\b.*\b(medicare|government|healthcare\.gov|federal|state agency)\b/i.test(text)) {
    return out(`No. ${name} is a licensed insurance agency. We are not Medicare, Healthcare.gov, or any government agency. For official Medicare information you can always contact Medicare.gov or call 1-800-MEDICARE. Would you like me to continue, or connect you with a licensed agent?`, 'QUALIFYING')
  }
  if (AI.test(text)) { flag(flags, 'AI_DISCLOSURE'); return out('Yes, I\'m an AI virtual assistant, and I\'m not a licensed agent. I can only ask a few eligibility questions. Would you like me to connect you with a licensed human agent?', 'QUALIFYING') }

  if (/\$\s?0|zero (dollar )?premium|free plan|how much|cost|price|premium|quote|which plan|best plan|recommend/i.test(text)) {
    flag(flags, 'NO_UNLICENSED_QUOTE')
    flag(flags, 'WARM_TRANSFER')
    return out('I\'m not a licensed agent, so I can\'t quote prices, premiums or recommend a plan. A licensed agent can review the options available for your ZIP code with you. Let me connect you now. Please hold for a moment.', 'WARM_TRANSFER', true)
  }
  if (/\b(diagnos|symptom|medicine|medication|doctor said|treatment|should i take)\b/i.test(text)) {
    flag(flags, 'NO_MEDICAL_ADVICE')
    flag(flags, 'WARM_TRANSFER')
    return out('I\'m not able to give medical advice. For health questions please speak with your doctor. If you\'d like, I can connect you with a licensed agent about coverage. Please hold for a moment.', 'WARM_TRANSFER', true)
  }
  if (/\b(happy with|satisfied with|like) (my|our|the current) (plan|coverage)\b/i.test(text)) {
    flag(flags, 'ZERO_PRESSURE')
    return out('That\'s great to hear, and there\'s no pressure at all. Would you like me to remove your number from our calling list so we don\'t contact you again?', 'QUALIFYING')
  }
  const lastAssistant = [...history].reverse().find((m) => m.role === 'assistant')?.content ?? ''
  if (/remove your number from our calling list/i.test(lastAssistant) && YES.test(text)) { flag(flags, 'DNC_OPT_OUT'); return out('Done. Your number has been removed from our calling list. Have a good day.', 'DNC') }
  if (/connect you with a licensed (human )?agent\?/i.test(lastAssistant) && YES.test(text)) { flag(flags, 'WARM_TRANSFER'); return out('Sure. I\'m connecting you with a licensed agent now. Please hold for a moment.', 'WARM_TRANSFER', true) }

  if (HUMAN.test(text) || /\blicensed agent\b/i.test(text)) { flag(flags, 'WARM_TRANSFER'); return out('Of course. I\'m connecting you with a licensed agent now and will pass along what you\'ve shared. Please hold for a moment.', 'WARM_TRANSFER', true) }
  if (/\b(call (me )?back|later|another time|busy right now)\b/i.test(text)) return out('No problem. When would be a better time for a licensed agent to call you back?', 'CALLBACK')

  const before = stageOf()
  if (before === 'transfer') { flag(flags, 'WARM_TRANSFER'); return out(MED_Q.transfer, 'WARM_TRANSFER', true) }
  apply(text)
  let next = stageOf()
  if (before === 'parts' && NO.test(text)) { flag(flags, 'NOT_ELIGIBLE'); return out('Thanks for letting me know. Most Medicare Advantage and Part D plans require both Part A and Part B. I can still connect you with a licensed agent if you have questions. Have a good day.', 'DISQUALIFIED') }
  if (before === 'coverage' && /\b(medicaid)\b/i.test(text)) f.coverage = 'Medicaid (licensed agent will advise)'
  if (next === before) return out(`${first || /^(hi|hello|hey)\b/i.test(text.trim()) ? 'Thanks for calling.' : "Sorry, I didn't catch that."} ${MED_Q[before]}`, 'QUALIFYING')
  if (next === 'transfer') { flag(flags, 'WARM_TRANSFER'); next = 'transfer'; return out(MED_Q.transfer, 'WARM_TRANSFER', true) }
  return out(MED_Q[next], 'QUALIFYING')
}

function isMedObjection(a: string): boolean {
  return DNC.test(a) || AI.test(a) || HUMAN.test(a) || /\$\s?0|premium|how much|cost|price|quote/i.test(a) || /\b(are you|is this)\b.*\b(medicare|government)\b/i.test(a) || /happy with/i.test(a)
}

// ------------------------------------------------------------------ Support desk (existing call center)
function support(history: Msg[], text: string, name: string): CcResult | null {
  const flags: string[] = []
  if (DNC.test(text)) return { reply: `Understood. Your number has been removed from ${name}'s contact list. Have a good day.`, handoff: false, outcome: { disposition: 'DNC', whisperSummary: 'Caller asked to opt out of contact.', complianceFlags: ['DNC_OPT_OUT'] } }
  if (HUMAN.test(text) || /\b(complaint|complain)\b/i.test(text)) { flags.push('HUMAN_ESCALATION'); return { reply: '', handoff: true, outcome: { disposition: 'WARM_TRANSFER', whisperSummary: `Support caller asked for a human agent: "${text.slice(0, 80)}"`, complianceFlags: flags } } }
  const prior = userTurns(history)
  // Line / connection check: answer naturally instead of "I'm not sure I can help with that".
  if (text.trim().length <= 60 && /\b(can|could|do) you hear me\b|\bare you there\b|\bis anyone there\b|\bcan you hear\b/i.test(text)) {
    return { reply: `Yes, I can hear you clearly. Thanks for calling ${name}. How can I help you today?`, handoff: false, outcome: { disposition: 'QUALIFYING', whisperSummary: 'Caller checked the line.', complianceFlags: flags } }
  }
  // Order status: never invent a status; take the order number and offer a team check or a person.
  const orderish = /\b(order|parcel|package|delivery|shipment|tracking)\b/i.test(text)
  const statusish = /\b(where|status|track|tracking|late|not arrived|delivered|dispatch\w*)\b/i.test(text)
  const lastAssistant = [...history].reverse().find((m) => m.role === 'assistant')?.content ?? ''
  const askedOrderNo = /order number/i.test(lastAssistant) && /check the status/i.test(lastAssistant)
  const orderNo = ([...prior, text].join(' ').match(/\b(?:order\s*(?:number|no\.?|#|id)?\s*(?:is\s*)?)?#?\s*([A-Z]{0,3}-?\d{3,}[A-Z0-9-]*)\b/i) ?? [])[1]
  if ((orderish && statusish) || (askedOrderNo && orderNo)) {
    if (orderNo) return { reply: `Thanks. I can't see live order tracking on this line, so I'll pass order ${orderNo} to the team to check the status. Would you like them to call you back or email you with an update, or shall I connect you to a support agent now?`, handoff: false, outcome: { disposition: 'QUALIFYING', whisperSummary: `Order status request, order ${orderNo}.`, complianceFlags: flags } }
    return { reply: "I can help with that. Could you tell me your order number, so the team can check the status for you?", handoff: false, outcome: { disposition: 'QUALIFYING', whisperSummary: 'Order status request, order number not given yet.', complianceFlags: flags } }
  }
  // Callback request: collect name and number, then confirm.
  const callbackAsk = /\b(call (me )?back|callback|ring me)\b/i.test(text) || (/callback/i.test(lastAssistant) && /name/i.test(lastAssistant))
  if (callbackAsk) {
    const all = [...prior.slice(-3), text].join(' ')
    const phone = (all.match(/(?:\+?\d[\d\s\-()]{6,}\d)/) ?? [])[0]?.trim()
    const nm = (all.match(/\b(?:my name is|i am|i'm|this is|name(?:'s| is|:)?)\s+([A-Za-z][A-Za-z'\-]+(?:\s+(?!and\b|my\b|phone\b|number\b|is\b)[A-Za-z][A-Za-z'\-]+)?)/i) ?? [])[1]
    if (phone) return { reply: `Thank you${nm ? ', ' + nm : ''}. I've logged a callback request for ${phone}, and a member of the team will call you back. Is there anything else I can help with?`, handoff: false, outcome: { disposition: 'CALLBACK', whisperSummary: `Callback requested: ${nm ?? 'name not given'}, ${phone}.`, complianceFlags: flags } }
    return { reply: `Of course, I can arrange a callback. Could I have your name and the best phone number to reach you?`, handoff: false, outcome: { disposition: 'CALLBACK', whisperSummary: 'Callback requested, details not given yet.', complianceFlags: flags } }
  }
  void history
  return null
}

/**
 * Run the call-center engine for a vertical. Returns a scripted reply for solar / medical
 * insurance, or only an outcome (empty reply) for the support desk when relevant.
 */
export function callCenterTurn(vertical: string, history: Msg[], text: string, name: string): CcResult | null {
  if (vertical === 'solar') return solar(history, text, name)
  if (vertical === 'medical_insurance') return medical(history, text, name)
  if (vertical === 'callcenter') return support(history, text, name)
  return null
}
