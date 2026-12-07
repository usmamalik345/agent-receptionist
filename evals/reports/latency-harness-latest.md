# Latency harness

**Mode: mock.**

mock (no API key in the environment)

This run did **not** call a language-model API. The latencies below are in-process time against the mock responder. Do not quote them as model latency or as accuracy.

| | |
|---|---|
| Measured at | 2026-12-07T12:35:44.800Z |
| Node | v24.22.1 |
| OS | linux 6.12.113+ x64 |
| Pace between model turns | 0 ms |
| Run elapsed (includes pace) | 304 ms |

Wall clock of Platform.turn: caller text in, reply text out, in this process. No HTTP server, speech-to-text, text-to-speech, or phone network. When mode is mock, no model API is called and the mock client adds no artificial delay.

## Platform cases

File: `evals/platform.jsonl`. A case passes when every scripted expectation matches. That is not an accuracy score.

| | |
|---|---|
| Cases passed | 297/297 |
| Turns passed | 737/737 |
| End-to-end turn latency p50 | 0.21 ms (n=737) |
| End-to-end turn latency p95 | 0.61 ms (n=737) |
| Model-turn latency p50 | 0.5 ms (n=46) |
| Model-turn latency p95 | 1.53 ms (n=46) |
| Model turns | 46 |
| LLM time-to-first-token p50 / p95 | 0 ms / 0 ms (n=46) |

Time-to-first-token rounded to 0 ms (nearest 0.01 ms). On a mock run that is the mock client returning immediately, not a network measurement.

## Contributed cases

No `evals/contrib/*.jsonl` files.

