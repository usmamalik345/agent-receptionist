# RAG eval (gemini)

GEMINI_API_KEY or GOOGLE_API_KEY is set, so generation uses the Gemini free tier

Questions were written for the tenant files in this repo, including questions with no supporting note. Hit@k and MRR check whether the labelled document was ranked. Citation correctness and refusal check the answer that was shown. This is not an accuracy score on real callers.

Measured 2026-12-07T11:24:05.582Z on linux 6.12.113+ x64, v24.22.1.

| Metric | Result |
|---|---|
| Mode | gemini |
| Model | gemini-3.5-flash-lite |
| Generation | mixed |
| Questions | 42 (32 answerable, 10 unanswerable) |
| Hit@5 | 32/32 |
| MRR | 1 (n=32) |
| Citation correctness | 32/32 |
| Refusal accuracy | 10/10 |

Hit@k and MRR are computed on the ranked chunks before the relevance gate. Citation correctness and refusal use the answer that was shown.

## Per business

| Business | Notes | Chunks | Hit@k | MRR | Citations | Refusals |
|---|---|---|---|---|---|---|
| erth-abu-dhabi | 26 | 26 | 12/12 | 1 | 12/12 | 3/3 |
| mm-dental-care | 13 | 13 | 8/8 | 1 | 8/8 | 3/3 |
| brightsmile-dental | 16 | 16 | 6/6 | 1 | 6/6 | 2/2 |
| thames-court-hotel | 13 | 13 | 6/6 | 1 | 6/6 | 2/2 |

## Misses

None.
