#!/usr/bin/env bash
# Local stand-in run: agent = Qwen2.5-3B (llama.cpp on :8091), judge = Qwen2.5-7B (:8092). Same settings as the first run.
set -e
cd "$(dirname "$0")/.."
S=/workspace/receptionist-evals
export LLM_PROVIDER=openai-compatible LLM_BASE_URL=http://127.0.0.1:8091/v1 LLM_MODEL=qwen2.5-3b-instruct-q4_k_m LLM_SMALL_MODEL=qwen2.5-3b-instruct-q4_k_m
export LLM_TIMEOUT_MS=60000 LATENCY_BUDGET_FIRST_AUDIO_MS=60000 FALLBACK_TIMEOUT_MS=60000 LLM_API_KEY=
export JUDGE_BASE_URL=http://127.0.0.1:8092/v1 JUDGE_MODEL=qwen2.5-7b-instruct-q4_k_m JUDGE_API_KEY= AGENT_MODEL_LABEL=qwen2.5-3b-instruct-q4_k_m
V="--variant before=$S/snap-before --variant current=$S/snap-current --variant fixed=$S/snap-fixed"
for r in 1 2 3; do
  python3 llm-evals/run_evals.py $V --out llm-evals/results/local/run$r --note "local stand-in models" > llm-evals/results/local-run$r.log 2>&1
  python3 llm-evals/run_evals.py $V --cases llm-evals/heldout.json --out llm-evals/results/local-heldout/run$r --note "held-out, local stand-in models" > llm-evals/results/local-heldout-run$r.log 2>&1
done
echo done > llm-evals/results/local.done
