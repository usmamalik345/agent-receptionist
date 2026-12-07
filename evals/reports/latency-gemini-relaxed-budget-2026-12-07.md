# Latency harness

**Mode: gemini.**

LLM_PROVIDER=gemini. Client: LLM_PROVIDER=gemini

This run called `gemini` model `gemini-3.5-flash-lite`. Latencies include that provider's response time. They are still text-only: no speech-to-text, text-to-speech, or phone.

| | |
|---|---|
| Measured at | 2026-12-07T12:56:00.254Z |
| Node | v24.22.1 |
| OS | linux 6.12.113+ x64 |
| Pace between model turns | 3000 ms |
| Run elapsed (includes pace) | 265846 ms |
| Provider requests / errors / HTTP 429 | 53 / 7 / 0 |
| Latency ladder first audio budget / fallback timeout | 6000 ms / 8000 ms |

Wall clock of Platform.turn: caller text in, reply text out, in this process. No HTTP server, speech-to-text, text-to-speech, or phone network. When mode is mock, no model API is called and the mock client adds no artificial delay.

## Platform cases

File: `evals/platform.jsonl`. A case passes when every scripted expectation matches. That is not an accuracy score.

| | |
|---|---|
| Cases passed | 294/297 |
| Turns passed | 734/737 |
| End-to-end turn latency p50 | 0.29 ms (n=737) |
| End-to-end turn latency p95 | 635.62 ms (n=737) |
| Model-turn latency p50 | 1101.31 ms (n=46) |
| Model-turn latency p95 | 10716.64 ms (n=46) |
| Model turns | 46 |
| Turns where the latency ladder fell back from the primary model | 7 |
| LLM time-to-first-token p50 / p95 | 585 ms / 4754 ms (n=46) |

### Failures

- **mm-dental-care:faq**
  - t1 "Is there parking?": missing /Parking details aren't in my notes/ -> "I don't have the parking details in my notes, so I'll ask the team to confirm the best place to park."
- **oakwood-family-dental:faq**
  - t1 "Is there parking?": missing /There's free parking behind the practice\./ -> "Yes, there's free parking available behind the practice."
- **parkside-dental-care:faq**
  - t1 "Is there parking?": missing /There's free parking behind the practice\./ -> "Yes, there's free parking available behind the practice."

## Contributed cases

No `evals/contrib/*.jsonl` files.

