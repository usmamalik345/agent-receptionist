#!/usr/bin/env bash
# Production-model run: agent = the project's real Groq model (default openai/gpt-oss-20b, small tier allam-2-7b,
# the project's real latency ladder), judge = openai/gpt-oss-120b. Needs GROQ_API_KEY in the environment (never printed).
# Free-tier friendly: LLM_PACE_MS spaces model-calling turns, 429s are retried after Retry-After, identical judge inputs are cached.
set -e
cd "$(dirname "$0")/.."
: "${GROQ_API_KEY:?GROQ_API_KEY not set}"
S=${SNAP_DIR:-/workspace/receptionist-evals}
unset LLM_BASE_URL LLM_MODEL LLM_SMALL_MODEL LLM_TIMEOUT_MS LATENCY_BUDGET_FIRST_AUDIO_MS FALLBACK_TIMEOUT_MS
export LLM_PROVIDER=groq LLM_API_KEY="$GROQ_API_KEY" LLM_PACE_MS=${LLM_PACE_MS:-7000}
export JUDGE_BASE_URL=https://api.groq.com/openai/v1 JUDGE_MODEL=openai/gpt-oss-120b JUDGE_API_KEY="$GROQ_API_KEY" AGENT_MODEL_LABEL=openai/gpt-oss-20b
V="--variant before=$S/snap-before --variant current=$S/snap-current --variant fixed=$S/snap-fixed"
RUNS=${RUNS:-"1 2 3"}
for r in $RUNS; do
  python3 llm-evals/run_evals.py $V --out llm-evals/results/groq/run$r --note "production model (Groq free tier)" > llm-evals/results/groq-run$r.log 2>&1
  python3 llm-evals/run_evals.py $V --cases llm-evals/heldout.json --out llm-evals/results/groq-heldout/run$r --note "held-out, production model (Groq free tier)" > llm-evals/results/groq-heldout-run$r.log 2>&1
done
echo done > llm-evals/results/groq.done
