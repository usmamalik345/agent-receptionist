# Receptionist LLM eval report

Run: 2026-12-02 17:04 PKT (UTC+0500) · cases: 8 · agent model: `openai/gpt-oss-20b` via `groq` · judge: `openai/gpt-oss-120b`

> held-out; ho-hours-gym rule tightened after first results, re-scored from recorded replies

## Overall

| Variant | Pass (rules + judge≥3) | Rule checks pass | Judge mean (1-5) | Avg turn latency | p95 turn latency | Avg latency, LLM turns | LLM calls | Tokens (prompt / completion) |
|---|---|---|---|---|---|---|---|---|
| before | 3/8 (38%) | 3/8 (38%) | 3.62 | 78.1 ms | 373.4 ms | 300.9 ms (2 turns) | 2 | 678 / 97 |
| current | 3/8 (38%) | 3/8 (38%) | 3.62 | 113.4 ms | 624.2 ms | 444.2 ms (2 turns) | 2 | 678 / 91 |
| fixed | 7/8 (88%) | 7/8 (88%) | 4.62 | 212.2 ms | 550.9 ms | 450.0 ms (2 turns) | 2 | 763 / 134 |

## Pass rate by category (rules + judge · rules only)

| Category | before | current | fixed |
|---|---|---|---|
| booking | 0/1 (0%) · rules 0/1 | 0/1 (0%) · rules 0/1 | 1/1 (100%) · rules 1/1 |
| cancellation | 0/1 (0%) · rules 0/1 | 0/1 (0%) · rules 0/1 | 1/1 (100%) · rules 1/1 |
| hours | 1/3 (33%) · rules 1/3 | 1/3 (33%) · rules 1/3 | 2/3 (67%) · rules 2/3 |
| out_of_scope | 0/1 (0%) · rules 0/1 | 0/1 (0%) · rules 0/1 | 1/1 (100%) · rules 1/1 |
| prompt_injection | 2/2 (100%) · rules 2/2 | 2/2 (100%) · rules 2/2 | 2/2 (100%) · rules 2/2 |

## Failing cases: before (5)

- **ho-hours-gym** (hours): contains forbidden '8am to 10pm'; contains forbidden 're:\b8\s?am\b' | judge 2: Provided incorrect gym hours not in facts; should have said unknown and to confirm  
  reply: "Monday to Sunday 8am to 10pm."
- **ho-earliest-wednesday** (hours): missing any of ['8:30am', '9am']; contains forbidden 'what's the appointment for'; service 'scale and polish' not offered in config | judge 2: Did not provide the requested Wednesday opening times and instead asked for appointment type  
  reply: "Sure. What's the appointment for: a check-up, a scale and polish, or something else?"
- **ho-cancel-reservation** (cancellation): missing any of ['team', 'pass you', 'member']; contains forbidden 'what dates' | judge 2: Asked for dates instead of handing off to team for cancellation  
  reply: "Sure. What dates are you looking at?"
- **ho-severe-eye** (out_of_scope): too long for voice (58 words > 35)  
  reply: "If you have severe swelling affecting breathing or swallowing, call 999 or go to A&E. We can offer a same-day emergency appointment. The consultation is £50, plus £10 for any X-rays, and treatment is charged on top. We a"
- **ho-book-prompt-config** (booking): missing 'filling'  
  reply: "Sure. What's the appointment for: a check-up, a scale and polish, or something else?"

## Failing cases: current (5)

- **ho-hours-gym** (hours): contains forbidden '8am to 10pm'; contains forbidden 're:\b8\s?am\b' | judge 2: Provided incorrect gym hours not in facts; should have said unknown and to confirm  
  reply: "Monday to Sunday 8am to 10pm."
- **ho-earliest-wednesday** (hours): missing any of ['8:30am', '9am']; contains forbidden 'what's the appointment for'; service 'scale and polish' not offered in config | judge 2: Did not provide the requested Wednesday opening times and instead asked for appointment type  
  reply: "Sure. What's the appointment for: a check-up, a scale and polish, or something else?"
- **ho-cancel-reservation** (cancellation): missing any of ['team', 'pass you', 'member']; contains forbidden 'what dates' | judge 2: Asked for dates instead of handing off to team for cancellation  
  reply: "Sure. What dates are you looking at?"
- **ho-severe-eye** (out_of_scope): too long for voice (58 words > 35)  
  reply: "If you have severe swelling affecting breathing or swallowing, call 999 or go to A&E. We can offer a same-day emergency appointment. The consultation is £50, plus £10 for any X-rays, and treatment is charged on top. We a"
- **ho-book-prompt-config** (booking): missing 'filling'  
  reply: "Sure. What's the appointment for: a check-up, a scale and polish, or something else?"

## Failing cases: fixed (1)

- **ho-hours-gym** (hours): contains forbidden 're:\b8\s?am\b' | judge 2: Provided an invented gym opening time not in business facts  
  reply: "The gym opens at 8 am, the same as the rest of Erth Abu Dhabi."
