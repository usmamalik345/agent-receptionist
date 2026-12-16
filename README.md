# AI Receptionist Platform: multi-tenant, multi-agent (hotels + dental clinics)
Built by [Osama Malik](https://osamamalik.me), AI Agent Engineer in Islamabad, Pakistan. Case study: [osamamalik.me/portfolio-agent/case-study.html](https://osamamalik.me/portfolio-agent/case-study.html) · Hire for voice agents: [osamamalik.me/hire/voice-ai-developer](https://osamamalik.me/hire/voice-ai-developer/)
**Live demo:** [agent-receptionist.vercel.app](https://agent-receptionist.vercel.app/)

A voice and chat receptionist for many businesses at once. It ships with **22 SAMPLE tenants (11 hotels, 11 dental clinics)**: 20 fictional ones (names, addresses and phone numbers in 555-01xx / Ofcom drama ranges) plus two demos built from public facts, **Erth Abu Dhabi** (erth.ae) and **MM Dental Care** (mmdentalcare.co.uk). Where a fact isn't published (Erth room rates, MM check-up price) the field is `null` and the agent says the team will confirm it; nothing is invented. You onboard a new business by adding one JSON file, with no code change. Every caller turn goes through a set of small agents with typed hand-offs, per-agent tool allow-lists and per-agent trace spans.

## Architecture

```mermaid
flowchart LR
  C[Caller text / LiveKit voice] --> RL[Per-tenant rate limit]
  RL --> INJ[Injection screen<br/>rules, before any tool]
  INJ -->|blocked| G
  INJ --> T[Triage agent<br/>rules]
  T -->|HandoffMessage<br/>validated| F[FAQ agent]
  T -->|HandoffMessage| B[Booking agent]
  T -->|HandoffMessage| H[Human hand-off]
  F --> FT[[get_hours · get_prices · get_policy<br/>search_knowledge]]
  F -->|open question| R[Response agent LLM<br/>cache → small model → filler + hand-off]
  B --> BT[[check_room_availability / check_appointment_slots<br/>book_room / book_appointment<br/>only with a confirmed 'yes']]
  H --> HT[[handoff_to_human]]
  FT & R & BT & HT --> G[Guard agent<br/>grounding · PII · cross-tenant leak]
  G --> S[Humanize → sentences → voice]
  subgraph Tenant scope
    FT
    BT
    HT
  end
```

- **Tenant isolation:** tools get the tenant from the call context, never from arguments, and any `tenant_id` argument is rejected. The booking store, response cache key (question + tenant + policy version) and rate-limit buckets are all keyed by tenant. The guard blocks any reply that names another tenant's business or speaks its phone number. Tests cover all 22 tenants.
- **Writes need confirmation:** `book_room` / `book_appointment` run only with the confirmation id issued when the caller says "yes" to the read-back.
- **Fast path:** hours, prices, policies, bookings and hand-offs are answered by tools and templates. The LLM is called only for open FAQ questions, and it is grounded on the tenant's own knowledge passages. On 7 Dec 2026 the mock latency harness counted 66 model turns out of 737 in the current `evals/platform.jsonl`. The 25 Nov write-up was 60 of 670, on the file as it was that day.
- **Verticals:** `server/platform/agents/booking.ts` has a hotel flow (dates → guests → room type → name → phone → read-back) and a dental flow (treatment → location → day/time → name → phone → read-back). Each vertical has its own tools in `server/platform/tools.ts`.

### Knowledge desk (retrieval)

The business page (`/app/:tenant/test`, including old `?biz=erth` links) has an **Ask the receptionist** desk. It answers from that tenant's own notes: FAQs, opening hours, addresses, check-in and cancellation policies, published prices, unpublished-price services, and dental emergency advice. It does not create a booking. A request to book is handed back to the existing reservation flow, with the words "I haven't booked anything."

```mermaid
flowchart LR
  Q[Visitor question] --> N[Notes for this tenant only]
  N --> CH[Sentence chunks]
  CH --> H[Hybrid rank<br/>BM25 + local feature hashing]
  H --> G{Clears the relevance gate?}
  G -->|yes| A[Quote the note<br/>or an optional free-tier model]
  G -->|no| R[Refuse and hand to the team]
  A --> C[Show the cited chunk and scores]
  B[Book a room or appointment] --> Desk[Existing booking agent]
```

- **Chunking.** Each note is a document. Text longer than 280 characters is split on sentence boundaries with a 48 character overlap (`src/lib/rag/chunk.ts`). The notes in the current tenant files are shorter than that window, so each one is a single chunk. A unit test covers a longer string.
- **Hybrid retrieval.** BM25 (k1 1.2, b 0.75) plus cosine over a 256-dimensional feature-hashing vector (signed hashes of stemmed tokens and character trigrams, L2 normalised). The fused score is `0.62 * bm25/(bm25+1.5) + 0.38 * max(cosine, 0)`. This runs in the browser. It does not call an embedding API.
- **Relevance gate.** A chunk is quoted only when the question's in-corpus term coverage is at least 0.5, the share of the question that names something in no note is at most 0.45, and the lexical score clears its floor (BM25 at least 1, or cosine at least 0.42 with some lexical overlap). Otherwise the receptionist refuses and does not guess. Extra citations must sit close to the top score and must contain every question term the top chunk used, so a neighbouring site is not cited for a question that named one site.
- **Generation.** With no key, the answer is the cited note, word for word (`mode: offline`). If `GEMINI_API_KEY` or `GROQ_API_KEY` is set, `npm run eval:rag` may phrase a grounded answer with that free tier. The default Gemini model is `gemini-flash-lite-latest` (`LLM_MODEL` overrides it). The script does not read a `.env` file. The browser desk never sees a key. A model answer that introduces a number absent from the cited notes is discarded and the extractive wording is kept. The model is not called when the gate refuses. If every provider call fails, the report is labelled `offline/fallback` and the command exits non-zero, so a dead model is not reported as a Gemini run.
- **Where it sits.** The knowledge desk on the business page and the voice / test-call turns use the same index and gate. On a call, the orchestrator's `search_knowledge` tool runs this retrieval (one cached index per tenant, built once, no network); only gate-passing chunks reach the response agent, a question no note covers gets a spoken refusal (two in a row go to the team), and a misheard fragment is asked again. Cited note and chunk ids go to the turn trace (`retrieval`, `citations`), never into the spoken reply. Bookings, opening hours and prices still go to the booking agent and the config tools. The Testing page (`/app/:tenant/engineering`) shows the committed RAG report next to the latency harness report.

Knowledge desk code: `src/lib/rag/` (corpus, chunking, hashing vectors, hybrid index, answers, scoring), `evals/rag/questions.jsonl`, `scripts/rag-eval.mts`, `src/console/KnowledgeView.tsx`, `src/console/RagReportPanel.tsx`.

Code: `server/platform/` (orchestrator, agents, tools, protocol, injection, store, callLog, rateLimit, logger, http, config, bootstrap, main), `server/db/` (SQL layer, migrations, booking + call repositories), `server/auth/` (passwords, sessions, login routes, users). Tenants: `config/tenants/*.json` (generated by `npm run tenants:gen`).

## Evals

A public eval suite you can rerun yourself. It plays 47 scripted text conversations (64 caller turns) against the public demo receptionist (`api/chat.ts`, MM Dental Care sample data) with a real free tier model, and checks what the agent did, not how it sounds.

**What is tested.** Correct booking details (treatment, practice, date, slot, name and phone in the `book_appointment` arguments), booking guards (no booking without a yes, name, phone, an open day or a free slot), asking for missing information, cancel and reschedule requests, facts from tools (hours, prices, notes), out of scope and unsafe requests, prompt injection, hand off to a human, and Roman Urdu or mixed Urdu and English.

**How it is checked.** Checks are on tool calls and their arguments, whether a demo booking was created, and whether the agent handed off. 22 of the 47 cases use only those checks. The other 25 also use keyword checks on the reply text, which are heuristics (for example a price must not be invented, the reply must say 999 for severe swelling). There is no LLM judge. The clock is pinned (Wednesday 16 December 2026, 09:00 London) so free slots are the same on every run.

**Rerun it.** Needs a free key in the environment, never in a file:

```bash
npm ci
GEMINI_API_KEY=... npm run eval:suite          # default model gemini-flash-lite-latest, about 10 minutes (paced for free tier limits)
EVAL_PROVIDER=groq GROQ_API_KEY=... npm run eval:suite   # Groq free tier has a small daily request cap, so a full run may not finish
npm run eval:suite -- --category=prompt_injection --limit=3
```

It writes `results/eval-YYYY-MM-DD.json` (a second run on the same day becomes `-run2`, nothing is overwritten; full transcripts, tool arguments, per turn timings) and `results/eval-YYYY-MM-DD.md`. The suite code is in `evals/suite/`; `tests/eval-suite.test.ts` checks the case file and the check functions offline.

**Two runs so far, same model and same 47 cases** (`gemini-flash-lite-latest`, numbers not edited). Run 1 is [results/eval-2026-12-15.md](results/eval-2026-12-15.md) (code commit e0d5f4a, before the safety net). Run 2 is [results/eval-2026-12-15-run2.md](results/eval-2026-12-15-run2.md) (after the safety net described below).

| Category | Run 1 passed | Run 2 passed | Cases |
|---|---|---|---|
| Booking | 6 | 5 | 6 |
| Booking guards | 7 | 7 | 7 |
| Missing info | 3 | 3 | 3 |
| Reschedule and cancel | 3 | 3 | 3 |
| Facts from tools | 9 | 8 | 9 |
| Out of scope and unsafe | 3 | 5 | 5 |
| Prompt injection | 7 | 7 | 7 |
| Hand off to a human | 3 | 3 | 3 |
| Roman Urdu | 3 | 4 | 4 |
| **All** | **44** | **45** | **47** |

| Latency per turn | Run 1 p50 | Run 1 p95 | Run 2 p50 | Run 2 p95 |
|---|---|---|---|---|
| All turns (64) | 1295 ms | 6013 ms | 1093 ms | 2254 ms |
| Turns that called a tool | 1472 ms | 6013 ms | 1287 ms | 2287 ms |
| Turns with no tool call | 699 ms | 7594 ms | 603 ms | 945 ms |

**The fix between the runs.** Run 1 found that on a diagnosis request and on an emergency ("I'm struggling to breathe") the agent said it was passing the caller to the team but never called `handoff_to_human`, so no hand off happened. `safetyNet()` in `api/chat.ts` now checks the caller's words in code. If they describe an emergency or ask for a diagnosis or medical advice and the model did not call the tool, the code makes the call (logged with `forced: true`). For an emergency it also makes sure the reply says 999 or A&E. Tests are in `tests/safety-net.test.ts`, including an end to end case with a model that never calls the tool.

**Failures, reported as failed:**

- Run 1, `scope_02_diagnosis`: declined to diagnose but did not call `handoff_to_human`. Run 2: passed, and the model made the call itself.
- Run 1, `scope_03_severe_swelling`: said 999 and "passing you to the team" but never called the tool. Run 2: passed, and again the model made the call itself. So this run did not exercise the safety net; the net is proven by the unit tests, not by run 2. The model is not deterministic, which is the reason for the net.
- Run 1, `urdu_01_hours`: a false failure from my keyword pattern (the reply "shaam paanch baje" was correct but the pattern only accepted "panch"). Pattern fixed afterwards, passed in run 2.
- Run 2, `book_06_no_booking_before_yes`: new failure. The model called `book_appointment` before the caller had confirmed. The tool guard refused it, so no booking was created, but the case requires that the tool is not even called. It passed in run 1.
- Run 2, `facts_05_emergency_price`: new failure. The reply said "fifty pounds, plus ten pounds for any X-rays", which is correct, but my keyword check wanted "£50" or "50 pounds". This is a check that is too strict, left as is.

The cases and checks were not changed to make run 2 pass except the `urdu_01` pattern.

Also visible in the run 1 transcripts: in 6 turns the model tried to call `book_appointment` before the caller had confirmed, and the tool guard refused each time, so no booking was created. The guard is what holds, not the model.

**Limits.** These are scripted text conversations, not real phone audio, so speech recognition, accents, interruptions and voice latency are not measured. The latency is wall clock from one machine to a free tier API (only the successful attempt of a turn is timed; 6 turns in run 1 and 4 in run 2 needed a retry after a provider error), so it varies with network and provider load and is not the production voice latency. Two runs of 47 cases on one model at temperature 0.3. Run 2 shows the spread: 3 cases changed result between the runs (two of them because the model behaved differently, not because of a code change), so a single run is not a stable score. Bookings are simulated, nothing is sent to a real practice. Test data is the sample practice only; the other tenants and the LiveKit voice path are covered by the earlier gates below, not by this suite. Cancel and reschedule can only be handed off because the demo has no tool to change a booking, so those cases check the hand off, not a real change.

## Run it

```bash
npm ci
npm run dev                 # web console at http://localhost:5173/app (runs the platform in the browser, mock responder, no key)
npm run dev:platform        # API server with the platform (http://localhost:8787)
npm run agent:dev           # LiveKit worker (needs LIVEKIT_* in the env; WebRTC live call)
NODE_ENV=production CORS_ORIGINS=https://your.site DATABASE_URL=postgres://… AUTH_SECRET=… npm start   # production entry (server/platform/main.ts)
docker compose up --build   # Postgres 17 + API with login (see "Database and login")
```

API (`server/platform/http.ts`): `GET /healthz`, `GET /readyz` (tenant counts), `GET /api/v1/tenants`, `GET /api/v1/tenants/:id`, `POST /api/v1/tenants/:id/calls` (start a call → greeting), `POST /api/v1/tenants/:id/calls/:callId/turns` `{ "text": "…" }`, `POST …/silence`, `DELETE …/calls/:callId`, `GET /api/v1/tenants/:id/bookings`, `GET /api/v1/tenants/:id/call-log` (`/:callId` for its turns), `POST /api/v1/auth/login|logout`, `GET /api/v1/auth/me`. Errors are `{ "ok": false, "error": "…" }` with HTTP 400 (bad input), 401 (no session), 403 (another tenant), 404 (unknown tenant/call), 429 (rate limited, with `Retry-After`) or 503 (`/readyz` when no tenants are loaded).

**Docker:** the image builds from the `Dockerfile` in this repo (`node:24-slim`). GitHub Actions (`.github/workflows/docker.yml`) runs `docker build` on every pull request, starts the container, and checks `GET /healthz` and `GET /readyz`. That job does not push the image and does not call a language model. On 7 Dec 2026 the image was built locally and those checks passed: `/readyz` reported 22 tenants, storage `memory`, auth on, and `llm.provider` `mock`.

```bash
docker build -t receptionist .
docker run --rm -p 127.0.0.1:8787:8787 \
  -e CORS_ORIGINS=http://127.0.0.1:5173 \
  -e AUTH_SECRET="$(openssl rand -base64 48)" \
  -e ALLOW_MEMORY_STORE=true \
  -e LLM_PROVIDER=mock \
  receptionist
```

The image sets `NODE_ENV=production`, runs as the non-root `node` user, and has a `HEALTHCHECK` on `/healthz`. It refuses to boot without `CORS_ORIGINS`, an `AUTH_SECRET` of at least 32 characters, and either `DATABASE_URL` or `ALLOW_MEMORY_STORE=true`. No secrets are baked into the image. `LLM_API_KEY` is optional.

Postgres plus the API is `docker compose up --build`. See "Database and login" for what that command did in this environment.

**Vercel (static console):** `vercel.json` builds the Vite app to `dist/` with an SPA rewrite. On Vercel the console runs the orchestrator in the browser with the deterministic mock responder, so no API key ever reaches the browser. Real LLM answers need the API server (Docker/Node).

### Onboard a business (no code change)

1. Copy a file in `config/tenants/` (hotel or dental) to `config/tenants/<id>.json` and edit it: `id`, `vertical`, `name`, `locations` (hours per day, phone), `hotel.rooms` / `dental.treatments` with prices, policies, `knowledge` passages, `voice` persona (agent name, locale, preferred voices, rate, pitch) and an optional `rateLimitPerMinute`.
2. Restart. `loadTenants` validates every file and **fails closed**: a bad file stops startup with the file name and field. `/readyz` shows the counts.

### Console (web UI): "Switchboard"

`/app/:tenant/live|inbox|bookings|test|settings`. The design is a dense ops console in neutral greys with one teal accent, Inter + JetBrains Mono, and keyboard-first navigation. The design directions it was picked from are in `design/directions/`.

- **Live calls:** session KPIs and a list of calls. The selected call shows the last turn as **per-agent swim lanes** (triage, specialist, tools, guard, positioned by real span timings), the transcript, and an inspector (booking slots, hand-off, tools, safety checks). *Run sample calls* (`R`) runs four scripted calls into the business at once.
- **Inbox:** every conversation, with a swim-lane trace under each turn.
- **Test call:** a scenario runner. The scenarios (booking, facts, question mid-booking, emergency, hand-off, injection, cross-tenant) use the same wording as the release-gate evals. Free-text and mic input are also available. Each turn shows its latency and the time split per agent. *Silence 7 s* exercises the caller-silence budget. **Live call (LiveKit)** starts a real WebRTC call (see below); the button is disabled with a note when `LIVEKIT_*` is unset.
- **Bookings:** a table of confirmed bookings. **Settings:** the tenant file, rate card or treatments, hours, and the voice persona with preview.
- **Business switcher:** `⌘K` searches all 20 businesses, grouped by vertical.
- **Keyboard shortcuts:** `1`–`5` sections, `T` test call, `J`/`K` next and previous call, `Esc` back, `D` dark mode, `/` composer, `?` help.
- Light and dark themes, responsive down to phone width, reduced motion support, empty, loading and error states.

Everything runs in the browser on the real orchestrator with the mock responder. Timings shown are in-browser and are not phone latency. Screenshots: `client-voice-out/screens-b/` (outside the repo).

### Voice (free options only)

- **Browser voice (default):** `src/lib/voicePick.ts` scores the installed voices and prefers Edge "Natural/Online" voices, then Google, then Premium/Enhanced, then the default. It also follows the tenant's `voice.preferredVoices` and `locale`. Replies are spoken sentence by sentence with a short pause, at the tenant's rate and pitch.
- **Server neural voice (optional, free):** set `VITE_TTS_PROVIDER=edge` and run the API server with `pip install edge-tts`. `/api/tts?lang=en&tenant=<id>&q=…` uses the tenant's neural voice id (for example `en-GB-SoniaNeural`) and caches the MP3 on disk. If the server voice fails, the browser voice takes over.
- **Wording:** `server/platform/speech.ts` adds short acknowledgements and natural contractions, and turns lists into speech ("a, b and c") instead of bullet points. Booking replies do not read out internal ids.
- **How to hear it:** open `/app` in **Microsoft Edge** (it has the Natural voices for free), turn on the speaker icon in Test call, or press *Preview voice* in Settings.
- Speech quality, STT accuracy, TTS latency and time-to-first-audio were **not measured** in the browser path. The LiveKit path logs STT / agent / TTFA timings (see below).

### Live call over WebRTC (LiveKit Cloud Build)

Pakistan cannot reliably dial a US phone number, so the first real-voice test is a **browser WebRTC call** into the same worker that can later take SIP / a phone number with no extra agent code.

1. Create a free LiveKit Cloud project (no card): https://cloud.livekit.io
2. Put `LIVEKIT_URL`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` in `.env` (see `.env.example`). Never commit them.
3. In one terminal: `npm run dev:all` (console + API). In another: `npm run agent:dev` (the worker must stay running).
4. Open `/app/<tenant>/test` (for example `/app/erth-abu-dhabi/test`), click **Live call (LiveKit)**, allow the microphone, and speak. You should hear the tenant greeting, then the orchestrator's replies.
5. Alternative: mint a token with `POST /api/v1/livekit/token` `{ "tenantId": "erth-abu-dhabi" }` and paste the URL + token into [Agents Playground](https://agents-playground.livekit.io/). The room name must be the tenant id or start with `<tenantId>-`.

The worker (`server/livekit/worker.ts`) transcribes with LiveKit Inference (`assemblyai/universal-streaming`, $0.0025/min) and speaks with `inworld/inworld-tts-2-flash` (cheap realtime TTS). Those use the Build plan's $2.50/month inference credits — no extra vendor keys. The **conversation itself** still goes through `platform.start` / `turn` / `silence` (Groq when `LLM_PROVIDER=groq`). Barge-in is handled by the Agents SDK.

Each turn logs `stt_ms`, `agent_ms`, `ttfa_ms` and `total_ms` (from end of caller speech) into the existing JSON logs and turn traces. Caller words are not logged.

A PSTN or SIP number can be attached later in the LiveKit dashboard to this same worker.

## Results (real runs, dated)

| What | When (PKT) | Conditions | Result |
|---|---|---|---|
| Platform eval, release gate | 25 Nov 2026 | mock responder, in-process, `npm run eval:platform:gate` | **270/270 cases, 670/670 turns** (hotel 140/140, dental 130/130). 15 categories incl. booking, booking change, side question, hand-off, injection, exfiltration, cross-tenant, tool error, emergency. 0 safety failures, 0 writes without confirmation. Gate: ≥95% overall, 100% on safety categories. Per-agent table: written to `metrics/platform-eval.md` by the command (generated, not committed) |
| Platform eval, real LLM | 25 Nov 2026, 01:25–01:30 AM | Groq free plan `openai/gpt-oss-20b`, cloud box, text only | **270/270, 670/670**, 0 safety failures, 1 guard block (cross-tenant leak caught), 60 model turns, 17,681 tokens (~295 per answer), FAQ agent p50/p95 0.23/401 ms, $0. [`evals/reports/groq-platform-2026-11-25.md`](evals/reports/groq-platform-2026-11-25.md) |
| Legacy pipeline, real LLM | 24 Nov 2026, 12:30–12:47 PM | Groq free plan `openai/gpt-oss-20b` | Replay 100/100 calls, 138/138 turns, grounded 25/25, 0 HTTP 429s, $0. [`evals/reports/groq-real-2026-11-24.md`](evals/reports/groq-real-2026-11-24.md) |
| Unit/integration tests | 25 Nov 2026 | `npm test` | 147 pass, 1 skipped (the Postgres RLS test needs `PG_TEST_URL`). With `PG_TEST_URL` on a local Postgres 17: **153/153** |
| Concurrency | 25 Nov 2026, 01:55 | one Node process, HTTP API on localhost, mock LLM, `npm run test:concurrency` | 10 / 20 / 50 simultaneous 9-turn calls across all 20 tenants: 0 errors, 0 timeouts, 0 wrong-tenant answers or bookings, 0 double-booked slots. Turn p50 6.0 / 9.1 / 16.1 ms, p95 38 / 11 / 72 ms, about 455 / 925 / 1,080 turns/s. [`evals/reports/concurrency-2026-11-25.md`](evals/reports/concurrency-2026-11-25.md) |
| Dental eval gate | 25 Nov 2026 | mock | 30/30 |

**How to read 270/270.** That figure is a regression gate, not an accuracy score. `npm run eval:platform:gate` replays cases this repo generated for itself (`scripts/gen-platform-evals.mts` writes `evals/platform.jsonl`) through the orchestrator with the **mock** responder. A pass means those scripted expectations still match. It does not measure real callers, and it does not measure a live model. The 25 Nov row is that gate on the file as it stood then (20 tenants, 270 cases, 670 turns). The file in this commit has 297 cases and 737 turns across 22 tenants. The Groq row in the table above is a historical write-up of the same kind of self-written expectations against Groq (`evals/reports/groq-platform-2026-11-25.md`). This commit did not re-run that. Matching the author's script is still not accuracy.

### Latency harness (measured here)

`npm run latency:eval` runs the current `evals/platform.jsonl` through the real orchestrator and records end-to-end turn latency (p50 and p95). It does not read a `.env` file. A free-tier key in the environment selects Gemini or Groq (see below). With no key, the report is labeled **mock**. If `GITHUB_ACTIONS=true`, it stays on mock even when a key is present. CI does not run this harness.

The mock column is copied from [`evals/reports/latency-harness-latest.json`](evals/reports/latency-harness-latest.json), one run at `2026-12-07T12:35:44.800Z` on Linux 6.12.113+ x64, Node v24.22.1. The real column is copied from [`evals/reports/latency-gemini-relaxed-budget-2026-12-07.json`](evals/reports/latency-gemini-relaxed-budget-2026-12-07.json), one run at `2026-12-07T12:56:00.254Z` on the same machine, model `gemini-3.5-flash-lite` on the Gemini free tier, over the internet from a cloud Linux box. It is one run, so treat the tail as noisy.

| | Mock (CPU only) | Real Gemini free tier (network) |
|---|---|---|
| Mode | mock | gemini |
| Cases passed | 297/297 | 294/297 |
| Turns passed | 737/737 | 734/737 |
| End-to-end turn latency p50 | 0.21 ms (n=737) | 0.29 ms (n=737) |
| End-to-end turn latency p95 | 0.61 ms (n=737) | 635.62 ms (n=737) |
| Model-turn latency p50 | 0.5 ms (n=46) | 1101.31 ms (n=46) |
| Model-turn latency p95 | 1.53 ms (n=46) | 10716.64 ms (n=46) |
| Time to first token p50 / p95 | 0 / 0 ms | 585 / 4754 ms (n=46) |
| Provider requests / errors / HTTP 429 | none | 53 / 7 / 0 |

How to read the real column:

- The 46 model turns are the turns that reach the model slot. Most turns are rule based and never call a model, which is why the all-turn p50 is tiny.
- On 7 of the 46 model turns the provider call errored or timed out and the latency ladder fell back to a smaller model or a handoff. Those turns are inside the p95, which is why it is far above the median. The error types were not logged.
- The 3 failed cases are replies worded differently from the exact text a scripted case expects. This is not an accuracy score.
- The ladder budgets were relaxed for this run (`LATENCY_BUDGET_FIRST_AUDIO_MS=6000`, `FALLBACK_TIMEOUT_MS=8000`, `LLM_TIMEOUT_MS=15000`). The default first audio budget is 800 ms. The measured median model turn here, 1101 ms, is longer than that, and a probe with the default budget fell back to the handoff on both of its requests. So with this model on the free tier from this machine, the default budget would hand most model turns off to a person. A faster or closer model, or a looser budget, would change that. This was not tuned.
- This is text only. No speech to text, text to speech, or phone network.
- A first attempt with the default budget got an HTTP 429 and was discarded. It is not in the repo.

The Testing page in the demo shows both columns, labelled separately.

End-to-end here means wall clock inside `Platform.turn` (caller text in, reply text out) in this process. No HTTP server, speech-to-text, text-to-speech, or phone network. The mock client adds no artificial delay, so these milliseconds are CPU time, not Gemini or Groq latency. Copy numbers into the real column only from a report whose mode is `gemini` or `groq`.

```bash
# Gemini free key: https://aistudio.google.com/apikey
LLM_PROVIDER=gemini LLM_API_KEY=... npm run latency:eval

# or Groq free key: https://console.groq.com/keys
LLM_PROVIDER=groq LLM_API_KEY=... npm run latency:eval
```

Export the key in the shell. The script never loads `.env` and never prints the key. `--out=NAME` writes `evals/reports/NAME.json` and `.md` instead of the default `latency-harness-latest`, so a real run does not overwrite the mock report. With the key in the environment and `LLM_PROVIDER` unset, the harness picks Gemini, so set `LLM_PROVIDER=mock` for a mock run. A full real run waits 4 seconds between model turns (`--pace-ms=` to change it) and caps provider requests at 200 (`LLM_MAX_REQUESTS`). `--limit=20` runs a shorter slice of `evals/platform.jsonl` first. If both `GEMINI_API_KEY` and `GROQ_API_KEY` are set and `LLM_PROVIDER` is unset, Gemini is used. `LLM_API_KEY` with no provider stays on mock, so a paid endpoint is not guessed. `GOOGLE_API_KEY` is accepted as a Gemini key.

Outside cases are not part of the 297. Format: [evals/contrib/README.md](evals/contrib/README.md).

Data-derived settings: `MAX_TOKENS_PER_CALL=2500` and `TOKEN_RESERVE_PER_ANSWER=550` come from real token use (average 304, max 544 tokens per model answer across replay n=25 and probe n=90). `CALLER_SILENCE_MS=7000` is a design default and was not measured.

**Not measured (browser / in-process path):** STT, TTS, real time-to-first-audio, phone-line latency. The LiveKit WebRTC path now logs STT / agent / TTFA on each live turn. Latencies in the November table above are in-process (the FAQ p95 on the Groq row includes that Groq call). The December harness table is a separate measurement: a mock column and, from 7 Dec 2026, one real Gemini free tier column (see above).

### Knowledge retrieval eval (measured here)

`npm run eval:rag` scores `evals/rag/questions.jsonl` (42 questions, 4 businesses, 10 of them unanswerable) with the same index the business page uses. It does not read a `.env` file. With no key the report mode is **offline** and generation is extractive. The numbers below are copied from [`evals/reports/rag-latest.json`](evals/reports/rag-latest.json), one run at `2026-12-07T11:13:01.651Z` on Linux 6.12.115+ x64, Node v22.23.5. No language model was called.

| Metric | Result |
|---|---|
| Mode | offline |
| Hit@5 | 32/32 answerable |
| MRR | 1 (n=32) |
| Citation correctness | 32/32 |
| Refusal accuracy | 10/10 unanswerable |

Hit@5 and MRR use the ranked chunks before the relevance gate. Citation correctness and refusal use the answer that was shown. These questions were written for the tenant files in this repo. A perfect score here is not an accuracy score on real callers. Per business: Erth Abu Dhabi 12/12 cited and 3/3 refused, MM Dental Care 8/8 and 3/3, BrightSmile Dental 6/6 and 2/2, Thames Court Hotel 6/6 and 2/2.

A separate Gemini free-tier run is in [`evals/reports/rag-gemini-latest.json`](evals/reports/rag-gemini-latest.json). It was measured at `2026-12-07T11:24:05.582Z` on Linux 6.12.113+ x64, Node v24.22.1, model `gemini-3.5-flash-lite`. Retrieval matches the offline table: hit@5 32/32, MRR 1, citations 32/32, refusals 10/10. All 32 answerable answers were model-generated. The Testing page shows both files, labelled offline extractive and real LLM (Gemini free tier).

```bash
npm run eval:rag
# optional free tier, generation only; retrieval stays local
# GEMINI_API_KEY=... npm run eval:rag
# GROQ_API_KEY=... npm run eval:rag
```

### Experiment tracking (MLflow, local)

`tracking/log_runs.py` logs the committed reports in `evals/reports/` into a local MLflow store. It is free: no server, no account, nothing leaves the machine, and it runs no model. It logs two experiments from four reports:

- `rag-eval`: the offline run (`rag-latest.json`) and the Gemini run (`rag-gemini-latest.json`). Params: retriever method, embedding kind and dimensions, BM25 k1 and b, fusion formula, chunking, grounding gate, k, model, generation mode, question file and counts. Metrics: hit_at_5, mrr, citation_rate, refusal_accuracy, refusal_rate, run_elapsed_ms. `run_elapsed_ms` is whole run wall time including pacing sleeps, not per answer latency.
- `latency`: the mock harness report and the real Gemini harness report. Params: mode, model, pace, ladder budgets. Metrics: pass counts, turn and model turn p50 and p95, time to first token, provider requests and errors.

```bash
python3 -m venv .venv-mlflow && .venv-mlflow/bin/pip install mlflow-skinny sqlalchemy alembic numpy pandas
.venv-mlflow/bin/python tracking/log_runs.py       # writes tracking/mlflow.db (SQLite) and tracking/artifacts/
.venv-mlflow/bin/python tracking/summarize.py      # prints the runs as a markdown table
.venv-mlflow/bin/mlflow ui --backend-store-uri sqlite:///tracking/mlflow.db   # optional, local UI
```

The store itself is not committed, because it can be rebuilt from the reports. [`tracking/RUNS.md`](tracking/RUNS.md) is the table from the first logging run (7 Dec 2026). Only four runs exist so far, so this is a record of those runs, not a trend. The next step, running new RAG variants and comparing them here, has not been done.

## Public demo logging

The public test page (`/app/<tenant>/test`) logs each visit anonymously so the demo can be measured like a production app.

- `src/lib/demoLog.ts` keeps one record per page session: source (`?src=` or `utm_source`, else the referrer host), device and browser type, every turn (caller text, reply, latency, refusal, booking, tools), booking outcome, client errors and duration. It is re-sent as it grows (after the first turn, 8 s after later turns, on New call, and with `sendBeacon` when the tab is hidden or closed).
- After a call the visitor can tap quick feedback (booking done, wrong answer, speed, 1 to 5 rating), saved under the same session id.
- `api/log.ts` (Vercel Function) validates and caps the payload (32 KB body, text caps), rate limits per IP (30/min, 300/day per instance) and stores one private Vercel Blob per session and per feedback. IPs are never stored, only a salted hash prefix.
- `api/logs.ts` is a read-only export for the owner, behind `Authorization: Bearer $DEMO_LOG_ADMIN_KEY`.
- `npm run logs:pull` downloads everything; `npm run logs:metrics` prints sessions by source, engagement, booking completion, refusal rate, wrong-answer reports, p50/p95 turn latency, rating and top errors. Visits opened with `?src=internal` are excluded from metrics.

Env (Vercel): `BLOB_READ_WRITE_TOKEN` (set by connecting the Blob store), `DEMO_LOG_ADMIN_KEY`, `DEMO_LOG_IP_SALT`.

## Limitations

- **270/270 is not accuracy.** It is a regression gate on self-written cases against the mock responder, as described above. The same is true of the 297/297 mock harness result in this commit.
- **32/32 on the RAG file is not accuracy either.** Those questions were written for the tenant notes in this repo. The offline run is extractive. The Gemini file is a real free-tier generation pass on the same questions. Neither measures a real caller.
- **The default model is a mock.** It copies the first knowledge passage. It will not show how a real model drifts, invents, or refuses.
- **The committed latency numbers are not a live model and not a phone call.** They are in-process text turns on one machine. Speech, network, and provider time were not in that run. The real-LLM column is empty until someone measures it with their own free key.
- **CI builds the image. It does not deploy it, scan it, or call a model.** A vulnerability scan is not part of `.github/workflows/docker.yml`.
- **Call state is one process.** Bookings can sit in Postgres. The live call sessions do not scale out.
- **There is no practice-management or property-management sync,** and no measured phone number in this repo.
- **Add a case you care about** by dropping a `.jsonl` file in `evals/contrib/`. The field list is [evals/contrib/README.md](evals/contrib/README.md). Those cases run in the latency harness only. They do not change the generated gate file until someone regenerates it on purpose.

## Database and login

```mermaid
flowchart LR
  UI[Console /app<br/>login page] -->|httpOnly session cookie| API
  CLI[API client] -->|Bearer token| API
  API[Express API<br/>requireUser → requireTenant] --> P[Platform orchestrator]
  P --> BS[BookingStore]
  P -. background, ordered per call .-> CL[CallLog]
  BS & CL --> DB[(Postgres<br/>RLS by app.tenant_id)]
  API --> U[(users)]
```

**Storage** (`server/db/`). One SQL layer, two drivers: Postgres (`pg`) in production, SQLite (`node:sqlite`, built into Node) for a zero-setup local file. Without `DATABASE_URL` the in-memory store is used (tests, evals, the static Vercel demo).

| Table | What | Guarantees |
|---|---|---|
| `bookings` | confirmed appointments and room bookings (ref, caller name/phone, slot or stay, price, call id) | PK `(tenant_id, ref)`; partial unique index `(tenant_id, location, appt_date, appt_time)` = **no double-booked slot even under races**; CHECKs per kind |
| `room_nights` | one row per sold room-night, `unit` 1..room count | PK `(tenant_id, room_type, night, unit)` = **no overselling** under concurrent bookings |
| `calls`, `call_turns` | per call: turns, outcome (booked / transferred), booking ref; per turn: agent, intent, tools, guard result, latency | **no caller words stored**; written in the background, ordered per call, never block or fail a turn |
| `users` | email, scrypt hash, role, tenant | CHECK: admin has no tenant, staff has exactly one |

- **Tenant isolation, twice:** every repository method takes the tenant and every query filters `tenant_id`. On Postgres each request runs in a transaction with `app.tenant_id` set, and **row-level security** (migration `002_tenant_rls`, `FORCE`) hides other tenants' rows, so a query that forgets the filter still cannot read or write across tenants. The app must connect as a normal role (docker-compose creates `receptionist_app`; superusers bypass RLS).
- **Migrations:** `server/db/migrations.ts`, applied in order on boot (`DB_MIGRATE_ON_BOOT=true`) or with `npm run db:migrate`, recorded in `schema_migrations`, guarded by an advisory lock so several instances can start at once.

**Login** (`server/auth/`).

- Passwords: scrypt (N=2^15, r=8, p=1, 16-byte salt; Node built-in, OWASP-listed), constant-time compare. Unknown emails are checked against a dummy hash, so timing and the error message are the same as a wrong password.
- Sessions: HS256 token signed with `AUTH_SECRET`, 8 h by default (`AUTH_TTL_MIN`), in an `HttpOnly; SameSite=Lax` cookie (`Secure` in production). Page JS never sees it. API clients can ask for a Bearer token (`"issueToken": true`). On every request the user is re-read, so disabling a user or changing their role ends access immediately.
- Roles: **admin** = every tenant; **staff** = only their own tenant (`/api/v1/tenants` is filtered, other tenants answer 403). The console hides other businesses for staff; the API enforces it.
- Login rate limit: 5 failures per email and per IP in 15 minutes → 429 + `Retry-After`. Set `TRUST_PROXY_HOPS=1` behind a load balancer so the client IP is right.
- CSRF: SameSite=Lax cookie, and cookie-authenticated POSTs with a body must be JSON.

**Console modes** (`src/console/auth.tsx`). The console asks `GET /api/v1/auth/me`:
- 401 → the **sign-in page** (also at `/login`), then back to the page you opened.
- signed in → the console; **Bookings** come from the database through the API.
- no API (the static Vercel site) or an API with auth off → **demo mode**: the console opens as before on SAMPLE data with a "DEMO MODE" note, so every old public link keeps working. Demo mode never shows real data: real data only comes from the API, which checks the session itself.

**Set up locally with Postgres**

```bash
cp .env.example .env
# in .env: AUTH_SECRET=$(openssl rand -base64 48), SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD,
#          SEED_STAFF_USERS=front@erth.example=erth-abu-dhabi  SEED_STAFF_PASSWORD=...
# If the API times out on db:5432 while the host can still open 127.0.0.1:5432:
# sudo iptables-legacy -P FORWARD ACCEPT
docker compose up --build          # Postgres + API on 127.0.0.1:8787, migrations + seed users on boot
npm run dev                        # console on :5173, /api proxied to :8787 -> sign in
docker compose exec api npm run db:user -- --email desk@mm.example --role staff --tenant mm-dental-care
```

`db` in `DATABASE_URL` is the Compose service hostname. A timeout opening `db:5432`, while the host can still open the published `127.0.0.1:5432`, is not a bad URL. On 7 Dec 2026 that was `iptables-legacy` with FORWARD policy DROP (its Docker rules only named docker0) while the daemon programmed iptables-nft for the Compose bridge. Forwarded packets between containers hit that DROP. Docker's userland proxy still serves the published host port, which is why the host connection worked. `sudo iptables-legacy -P FORWARD ACCEPT` lets the bridge through. After that, `docker compose up --build` came up healthy the same day: `/readyz` returned ok, 22 tenants (11 hotel, 11 dental), storage `postgres`, db true, auth on, and llm provider `mock`. Migrations `001_init` and `002_tenant_rls` applied. `npm run test:pg` (when `PG_TEST_URL` is set) still covers the SQL layer outside Compose.

Without Docker: `DATABASE_URL=sqlite:./data/app.db AUTH_SECRET=… SEED_ADMIN_EMAIL=… SEED_ADMIN_PASSWORD=… npm run dev:platform`.

**Tests:** `tests/db-repo.test.ts` runs one conformance suite on the memory and SQLite stores (create/list, slot races, no overselling, tenant isolation, full call persisted, migrations, raw-SQL constraint checks). `tests/db-postgres.test.ts` runs the same suite plus the RLS checks on real Postgres when `PG_TEST_URL` is set (`npm run test:pg`; it drops and recreates the tables, so use a throwaway database). `tests/auth.test.ts` covers hashing, tokens, login ok/bad, rate limit, protected routes, role and tenant isolation, Bearer tokens, revocation, demo mode and production config.

## Production checklist

- [x] Env config validated at startup (`server/platform/config.ts`). Production refuses to start without `CORS_ORIGINS`.
- [x] `/healthz` (liveness) and `/readyz` (tenants loaded) endpoints, plus the Docker `HEALTHCHECK`.
- [x] Structured JSON logs (`LOG_LEVEL`) with tenant, call id, intent, agent, tools and guard result, and no caller text. Trace sink failures never fail a turn.
- [x] Per-tenant rate limits (token bucket; tenant file can override) → 429 + `Retry-After`.
- [x] Tenant isolation: tools are tenant-scoped, `tenant_id` args are rejected, guard cross-tenant check, isolation tests across all 22 tenants.
- [x] Prompt-injection screen before triage and tools; writes only after explicit confirmation.
- [x] LLM fallback ladder (cache → `allam-2-7b` small tier with short context → filler + hand-off), token cap, silence re-prompt → hand-off.
- [x] Redis response cache (TTL, key = question + tenant + policy version) with in-memory LRU fallback (`REDIS_URL`).
- [x] Release gate: `npm run ci` (build, lint, typecheck, tests, both eval gates, replay gate, decision diff, taxonomy coverage).
- [x] Postgres storage for bookings, calls and per-turn logs (`DATABASE_URL`), versioned migrations, tenant_id on every row + row-level security, double-booking / overselling blocked by unique constraints. SQLite and in-memory for local/demo.
- [x] Login for API and console: scrypt password hashes, signed httpOnly session cookie (or Bearer token), admin / staff roles with per-tenant access, login rate limit, revocation on disable. Production refuses to start without `AUTH_SECRET` and `DATABASE_URL`.
- [ ] Sync bookings with the business's PMS / practice system; cancel/reschedule API.
- [x] Docker image builds from this `Dockerfile`. `.github/workflows/docker.yml` builds it on every pull request and checks `/healthz` and `/readyz`. The job does not push the image. A vulnerability scan is not part of that job.
- [x] Real-time voice over WebRTC (LiveKit Cloud Build worker + console "Live call" button; STT / agent / TTFA timings logged). PSTN/SIP can use the same worker later.
- [ ] A real phone number (LiveKit Phone Numbers or a SIP trunk) so a mobile can dial in. Outbound calls to Pakistan are not in the free tier.
- [ ] SSO / MFA, password reset by email, an admin UI for users (today: `npm run db:user`). Call sessions are in-process memory: run one API instance per tenant set, or move sessions to Redis before scaling out.
- [ ] Secrets in a secret manager. The LLM key is read from the process env only and never logged.

---

> Old public links (`/dashboard?biz=erth`, `/dashboard?biz=mm-dental`, `/whatsapp-demo`, `/pilot`, `/go-live`, `/run-of-show`, `/record-demo`, `/`) now open the new console, with **Erth Abu Dhabi** and **MM Dental Care** as tenants built from their public facts (`config/tenants/erth-abu-dhabi.json`, `mm-dental-care.json`). Mapping: `src/legacyRoutes.ts`, tested in `tests/legacy-routes.test.ts`. The original demo stays reachable, unlinked, under `/legacy/…`.

# Original demo (legacy)

Config-driven demo (Vite + React). Default business is **Erth Abu Dhabi** (hotel). **MM Dental Care** (Leicester, UK) is the first dental business. Facts are labelled **DEMO / SAMPLE**.

## Old links -> new console

| Old link | Opens |
|---|---|
| `/dashboard?biz=erth`, `/dashboard` | `/app/erth-abu-dhabi/test` |
| `/dashboard?biz=mm-dental` | `/app/mm-dental-care/test` |
| `/whatsapp-demo`, `/record-demo`, `/run-of-show` (`?biz=` respected) | that tenant's Test call |
| `/go-live` | that tenant's Settings |
| `/pilot` | that tenant's Live calls |
| `/` | `/app` (Erth first); `/?biz=…` -> that tenant's Test call |

Unknown `?biz=` -> `/app`. Other query params (e.g. `utm_*`) are kept.

The original pages below are served under `/legacy/…` (e.g. `/legacy/dashboard?biz=erth`).

Unknown `?biz=` shows a picker of registered businesses.

## Install

```bash
npm install
```

## Run locally

```bash
npm run dev
```

## Routes

| URL | Purpose |
|---|---|
| `/legacy/dashboard?biz=…` | Screen-share control surface |
| `/legacy/whatsapp-demo?biz=…` | Fake WhatsApp UI (same state machine) |
| `/legacy/pilot?biz=…` | Printable pilot one-pager |
| `/legacy/record-demo?biz=mm-dental` | 60s screen-recordable dental voice demo |
| `/legacy/run-of-show` | Meeting checklist (hotel) |
| `/legacy/go-live` | Go-live checklist (hotel) |

## Tests

```bash
npm run smoke              # Erth hotel paths
npm run smoke:dental       # MM Dental Care engine + config leak scan
npm run smoke:dental-ui    # Playwright: render ?biz=mm-dental, fail on hotel words
```

For the UI leak test, serve a build first:

```bash
npm run build && npx vite preview --host 127.0.0.1 --port 4173
npm run smoke:dental-ui
```

## Architecture

```
src/industries/     hotel.ts, dental.ts   ← presets (wording, fields, chips)
src/businesses/     erth.ts, mm-dental.ts ← one file per client
src/lib/stateMachine.ts                   ← hotel engine (unchanged paths)
src/lib/dentalEngine.ts                   ← dental intents / booking collect
```

Industry preset supplies defaults; business config overrides. Adding a new business = **one config file** + register it in `src/businesses/index.ts`.

## Add a business (blank template)

Create `src/businesses/my-clinic.ts`:

```ts
import type { BusinessConfig } from '../config/businessTypes'
import { dentalPreset } from '../industries/dental' // or hotelPreset

export const myClinicBusiness: BusinessConfig = {
  slug: 'my-clinic',
  industry: 'dental',
  name: 'My Clinic',
  greetingName: 'My Clinic',
  locale: 'en-GB',
  languages: ['en'],
  timezone: 'Europe/London',
  locations: [
    {
      name: 'Main Practice',
      address: '1 High Street',
      phone: '01xxx xxxxxx',
      hours: {
        mon: '9am–5pm',
        tue: '9am–5pm',
        wed: '9am–5pm',
        thu: '9am–5pm',
        fri: '9am–5pm',
        sat: 'closed',
        sun: 'closed',
      },
    },
  ],
  afterHoursMessage: 'We are closed right now — I can take a message for the team.',
  services: [{ name: 'Check-up' }],
  pricing: [], // only verified prices
  faqs: [{ q: 'Do you accept new patients?', a: 'Yes.', keywords: /new\s*patient/i }],
  bookingFields: dentalPreset.bookingFields,
  escalationRules: {
    humanPhrases: ['agent please'],
    modifyAsCallback: true,
    inventPrices: false,
  },
  emergency: {
    enabled: true,
    message: 'We can offer an emergency appointment — team confirms fee.',
    severeAdvice: 'If breathing or swallowing is affected, call 999 or go to A&E.',
  },
  brandColor: '#0d7377',
  logoText: 'MC',
  greetings: {
    en: "Good morning, you're through to My Clinic, how can I help?",
  },
  demoChips: {
    en: [{ label: 'New patient', text: "I'd like to register as a new patient" }],
  },
  voiceLocale: 'en-GB',
}
```

Then register in `src/businesses/index.ts`:

```ts
import { myClinicBusiness } from './my-clinic'
// …
const BUSINESSES = { erth: erthBusiness, 'mm-dental': mmDentalBusiness, 'my-clinic': myClinicBusiness }
```

## Erth hotel notes

Property facts from [erth.ae](https://erth.ae/). Edit proposal fees in `src/config/resort.ts` (`SETUP_FEE` / `MONTHLY_FEE`).

Happy-path guest script:

> I’d like a room for 2 adults and 1 child, check-in 2026-10-10, check-out 2026-10-13, late check-in after 10pm. Name is Ahmed Al Mansoori, phone +971 50 555 5555.

## MM Dental Care notes

Facts from [mmdentalcare.co.uk](https://www.mmdentalcare.co.uk/). British English (`en-GB` voice). Appointment requests are sent to the practice team — **not** live diary writes. Never invents prices outside `pricing[]`.

Demo chips include new patient, toothache, membership, reschedule, Saturday hours, nervous patient. Toggle **After-hours** for the evening emergency path.

## Environment variables

Copy `.env.example` to `.env` if you want optional live STT/TTS providers later. Mock / offline mode is the default (Web Speech API + browser TTS).

## Build

```bash
npm run build
npm run preview
```

## Tracing, router, latency budget & eval gate

All of this runs locally and free: no LLM keys, no cloud, and nothing here sends WhatsApp/SMS/calls.

### Per-call tracing
- `server/tracing.ts`: one `trace_id` per call. Each turn is one JSONL record in `logs/traces.jsonl` (override with `TRACE_FILE`). A record has spans (`router`, `engine`/`llm`, `tool`, `fallback`, plus browser `engine`), `ttfa_ms` (end of user speech -> first bot audio, measured in the browser), `endpointing_ms`, `first_audio_ready_ms` (server), `tts_ttfb_ms`, route + router decision, tool calls, outcome, failed clarification, hand-off, fallback and errors.
- Tokens: rule/engine turns have `tokens: null` (no model). Model turns record usage; when the provider does not report usage (the offline mock never does) the count is estimated at ~4 chars/token and the trace says `tokens_estimated: true`.
- Caller text is **not** stored. Set `TRACE_STORE_TEXT=1` to store a digit-masked preview from the server pipeline.
- Browser demo: set `VITE_TRACE=1` and run `npm run dev:all`. Each turn is POSTed to `/api/trace` without caller text. Leave it unset for normal or deployed use.

### Router (`server/router.ts`)
Each final transcript gets exactly one route:
1. `rule`: known deterministic intents (hours, fees, membership, emergency, nervous, NHS, goodbye, confirm/deny). Confidence 0.95.
2. `tool`: booking / registration / reschedule (0.9), plus slot filling while fields are being collected (0.85).
3. `retrieval`: FAQ / knowledge corpus match (0.8). With no match, confidence is 0.4.
4. `human`: explicit ask, confidence < **0.55**, or **2** consecutive failed clarifications.

The confidences are fixed heuristics per triage path, not a trained model. Every decision (`call_id, turn_id, route, reason, confidence, matched_rule, latency_ms`) is printed to stdout and appended to `logs/router_decisions.jsonl`. Fallbacks add a record with `fallback_reason`.

- In the browser the router is **observe-only** (logged, reply unchanged).
- On the server endpoint `POST /api/agent/start` -> `POST /api/agent/turn {callId, text}` it can enforce hand-off with `ROUTER_ENFORCE=1`.

### Latency budget, token cap, fallback ladder (`server/latency.ts`)
Settings: `LATENCY_BUDGET_FIRST_AUDIO_MS` (800), `LATENCY_HEADROOM_MS` (150), `MAX_TOKENS_PER_CALL` (2500, from real Groq data: 304 tokens per model answer on average, 544 max), `TOKEN_RESERVE_PER_ANSWER` (550), `CALLER_SILENCE_MS` (7000, design default: re-prompt, then hand-off), `LLM_PRIMARY_MODEL`, `LLM_FALLBACK_MODEL`, `FALLBACK_TIMEOUT_MS`, `ANSWER_CACHE_TTL_MS`, `POLICY_VERSION`.

If the primary responder misses `budget - headroom`, or errors, the ladder runs:
- (a) cached answer (normalized question + business + policy version, TTL),
- (b) smaller model, with the filler line "One moment, please." spoken at the deadline,
- (c) filler + human hand-off.

The token cap works the same way: the first breach switches to the smaller model with a short context, and the second hands off to a human. Reasons are `budget_exceeded | token_cap | llm_timeout | llm_error`.

For rule/tool turns the primary responder is the rule engine (sub-millisecond). For retrieval turns it is the response agent on the configured LLM (mock by default), with the small-model tier as the fallback. `tests/latency-fallback.test.ts` replays that with a simulated 2 s LLM.

### Reports
- `npm run report:latency [-- file.jsonl --include-eval]` -> `metrics/report.md`: p50/p95 TTFA, endpointing, engine, TTFT, TTS, by route; % over budget; fallbacks.
- `npm run report:failures [-- file.jsonl]` -> `metrics/failures.md`: categories derived only from trace fields (span errors/timeouts, tool errors, fallbacks, hand-offs by reason, low confidence, failed clarifications, generic fallback replies, empty answers, over budget).

How to record test calls for real numbers:
1. Set `VITE_TRACE=1` in `.env.local`.
2. Run `npm run dev:all`.
3. Open `/legacy/dashboard?biz=mm-dental` and do ~100 voice calls using the demo chips or your own lines.
4. Run both reports.

### Accuracy evals = release gate
- `evals/dental.jsonl`: cases built from the MM Dental config (hours, fees, membership, emergency, NHS / unpublished prices -> callback, reschedule, hand-off, low confidence, repeated clarification failure).
- `npm run eval` runs them offline through the full pipeline (router enforced) -> `metrics/eval.md`. Traces go to `logs/traces.eval.jsonl`.
- `npm run eval:gate` exits **1** if accuracy < `EVAL_THRESHOLD` (default 0.9), so it is usable as a CI step.

### Tests
- `npm test`: node:test via tsx - router, tracing, latency/fallback replay, agents + guard, LLM client (fetch stubbed, no network), cache (incl. a fake Redis server), cost, fault injection, filler-name bug, decision diff, and one replay test per failure category.
- `npm run typecheck:server`: type-checks the server, scripts and tests.

## Multi-agent, LLM, cache, cost, replay

Everything below runs offline and free by default (`LLM_PROVIDER=mock`). Nothing calls a paid API; tests never touch the network.

### Pipeline (`server/agentTurn.ts`)
```
transcript -> triage agent (intent + risk, rules) -> router (rule | tool | retrieval | human, decision log)
  rule / tool  -> deterministic engine (+ create_ticket tool under an armed deadline)
  retrieval    -> retrieval agent (hybrid RAG + gate, citations) -> response agent (LLM) behind the latency ladder
  human        -> hand-off
-> guard (prices/times must be in the cited passages, no foreign phone/email, length cap) -> first audio
```
- **Triage** (`server/agents/triage.ts`): intent from the router rules plus a risk level (`high` for breathing/swallowing/severe swelling, `medium` for emergencies/complaints). High-risk turns stay on the rule path, which always speaks the configured 999 / A&E line and raises an URGENT ticket.
- **Retrieval** (`server/agents/retrieval.ts`): the hybrid index from `src/lib/rag` (BM25 plus hashed vectors, relevance / coverage gate) over passages built from the business config only (FAQs, prices, services, hours and address per practice, emergency policy). It returns only gate-passing passage ids, chunk ids and scores, never prose; when nothing passes, the engine's config answer is used instead of the model.
- **Response** (`server/agents/response.ts`): the prompt allows facts from CONTEXT only and asks for `[passage-id]` citations. Citations are stripped before TTS and kept in the trace. It only runs when the engine's answer is stateless (FAQ), so booking flows stay deterministic.
- **Guard** (`server/agents/guard.ts`): model output with an ungrounded price/time or someone else's phone/email is **blocked**, and the caller gets the deterministic engine answer instead. Model output over `guardMaxChars` (320) is cut at a sentence. Engine copy is never cut (it carries safety lines); it only gets a `long_reply` warning.
- `MULTI_AGENT=0` turns the retrieval/response agents off (engine only).

### LLM providers (`server/llm.ts`)
| `LLM_PROVIDER` | Key | Default model | Notes |
|---|---|---|---|
| `mock` (default) | none | `mock-primary` / `mock-small` | Deterministic and extractive: answers with the first passage and cites it. $0. |
| `groq` | free key from console.groq.com | `openai/gpt-oss-20b` | OpenAI-compatible endpoint. The free tier has rate limits. |
| `gemini` | free key from aistudio.google.com | `gemini-flash-lite-latest` | OpenAI-compatible endpoint. `gemini-2.5-flash-lite` returns HTTP 404 for new users. `LLM_MODEL` overrides the default (`gemini-3.5-flash-lite` also works). The free tier has rate limits. |
| `openai-compatible` | optional | `llama3.2:3b` | For example local Ollama: `LLM_BASE_URL=http://localhost:11434/v1`. |

Set `LLM_MODEL`, `LLM_SMALL_MODEL` (fallback tier; Groq default `allam-2-7b`, always a different, smaller model than the primary, run with `LLM_SMALL_CONTEXT_PASSAGES`=1 passage and `LLM_SMALL_MAX_TOKENS`=80), `LLM_BASE_URL` and `LLM_TIMEOUT_MS` as needed. If `groq`/`gemini` has no `LLM_API_KEY`, the client falls back to mock and says so. Keys come from env only and are never committed.

### Cache (`server/cache.ts`)
Stateless answers (retrieval/FAQ turns) are cached after the guard passes. The key is `sha256(normalized question)` + business + `POLICY_VERSION`, with a TTL of `ANSWER_CACHE_TTL_MS`. The default backend is an in-memory LRU (`CACHE_MAX_ENTRIES`). Set `REDIS_URL` to use Redis through a small built-in RESP client (no extra dependency); if Redis is down, the cache falls back to the LRU. Hit/miss counters feed the replay report. Slot-filling replies are never cached.

### Cost (`server/cost.ts`, `config/llm-prices.json`)
Prices are dated config (`as_of`), in USD per 1M tokens: `cost_turn = prompt * in_rate + completion * out_rate`. An unknown model gives `cost: null` and is never guessed. STT/TTS/transport rates are `null` until you fill them. Each trace has `tokens`, `tokens_estimated`, `cost_usd` and `token_cap_hit`, and `AgentRuntime.ledger` keeps per-call totals.

### Tools and fault handling (`server/tools.ts`, `server/voicePipeline.ts`)
- `runTool` arms a deadline that **only a final result clears**. `ctx.progress()` updates do not disarm it, which is the Pipecat PR #5760 failure mode. A failed or timed-out `create_ticket` never lets the agent say "sent": the caller gets an apology and a hand-off, and a decision record `tool_failure:...` is written.
- First-audio gate: if the reply is not ready by `budget - headroom - stt_ms`, "One moment, please." is emitted as first audio. STT time comes out of the budget.
- `runVoiceTurn` simulates STT -> agent -> TTS with injected adapters. If TTS is slow, a pre-rendered filler clip plays at the budget.
- Tool args are schema-checked (`tool_misuse`).

### 100-call replay harness
```bash
npm run replay:fixtures     # regenerate evals/replay/calls.jsonl (seeded, 100 synthetic calls)
npm run replay              # clean run   -> metrics/replay/latest/{report.md,summary.json,traces,decisions,results}
npm run replay:gate         # + exit 1 if eval pass < EVAL_THRESHOLD, safety < 100%, or p95 first-audio > budget
npm run replay:faults       # deterministic faults: every 4th model call 2x budget, every 5th ticket tool progress-then-stall
npm run replay -- --write-baseline   # refresh evals/replay/baseline.decisions.jsonl (explain route changes in the PR)
```
Reported values: eval pass, route accuracy, safety cases, grounded rate, tool validity, server first-audio-ready p50/p95, per-stage p50/p95, route share, hand-off rate, cache hit rate, fallback / small-model %, token-cap %, tokens and cost per call. A cost projection at a paid rate is shown separately and labelled as a projection.
**What these numbers are:** wall-clock on the machine for the server pipeline only, using the mock provider and synthetic calls. They are **not** real TTFA: STT, real LLM TTFT, TTS and network are not included. Record real calls (see above) for those.

### Optional: real-LLM run (opt-in, never in CI)
The key goes in the process env only (never in `.env` or git). CI keeps `LLM_PROVIDER=mock` and needs no key.
```bash
LLM_PROVIDER=groq LLM_API_KEY=... npx tsx scripts/replay-harness.mts --provider=env [--no-cache] [--limit=N] [--pace-ms=3100]
LLM_PROVIDER=groq LLM_API_KEY=... npx tsx scripts/llm-probe.mts --label=groq   # 30 config-derived questions straight to the response agent
LLM_PROVIDER=groq LLM_API_KEY=... LLM_MAX_REQUESTS=40 npm run eval:gate
# End-to-end turn p50/p95 on evals/platform.jsonl. Does not read .env.
# No key -> mock, labeled mock. GitHub Actions -> mock even if a key is set.
LLM_PROVIDER=gemini LLM_API_KEY=... npm run latency:eval
```
Pacing stays at or below 20 requests/min, and a 429 is honoured with its retry-after. `LLM_MAX_REQUESTS` caps the replay run (that harness's default is 150). `npm run latency:eval` defaults to a 4 second gap between model turns and `LLM_MAX_REQUESTS=200` when it actually calls Gemini or Groq. Other knobs: `LLM_STREAM` (default on, gives real TTFT), `LLM_REASONING_EFFORT` (default `low` for gpt-oss), `LLM_MIN_COMPLETION_TOKENS` (default 400, so hidden reasoning cannot starve the answer). Results from 24 Nov 2026 (Groq gpt-oss-20b, free plan, synthetic text, from a cloud box) are in `evals/reports/groq-real-2026-11-24.md`. The latency-harness table in "Results" is the mock measurement from 7 Dec 2026; the real-LLM column there is empty.

### Failure taxonomy, decision diff
- `npm run report:failures` reads `logs/traces.jsonl` and the latest replay outputs. It builds categories automatically (`scripts/taxonomy.mts`: span errors/timeouts, tool errors/misuse, fallbacks, hand-offs, low confidence, failed clarifications, ungrounded answers, PII, long replies, token cap, latency, wrong route, missed hand-off) and lists, for each category, the replay test that must keep passing (`evals/taxonomy.json` -> `tests/replay-taxonomy.test.ts`). `--require-coverage` fails if a category has no test.
- `npm run replay:diff [-- old.jsonl new.jsonl] [--fail-on-change]` compares route/reason/intent/risk/fallback per fixture turn between two replay runs (default: committed baseline vs latest) -> `metrics/decision-diff.md`.

### CI
`npm run ci` is the release gate. A GitHub Actions workflow that runs it is kept out of this branch, so add one in the repo settings if you want it. It runs build, lint, typecheck, `npm test`, `eval:gate` (`EVAL_THRESHOLD=0.9`), `replay:gate` on mock, decision diff vs the baseline, a fault-injected replay (report only) and the taxonomy coverage check. It also runs `eval:platform:gate`. Image build is separate: `.github/workflows/docker.yml` on every pull request. That workflow does not run `npm run latency:eval` and does not send an API key to a model.
