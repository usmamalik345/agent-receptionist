"""Log the committed eval reports into a local MLflow store (free, file based, no server, no account).

    python3 -m venv .venv-mlflow && .venv-mlflow/bin/pip install mlflow-skinny sqlalchemy alembic
    .venv-mlflow/bin/python tracking/log_runs.py
    .venv-mlflow/bin/mlflow ui --backend-store-uri sqlite:///tracking/mlflow.db   # optional, local only

It only reads evals/reports/*.json. It runs no model and needs no key. Re-running adds new runs
(one per report); delete tracking/mlflow.db and tracking/artifacts to start clean. The store is not committed, the reports are.
"""
import json
import os
from pathlib import Path

import mlflow

ROOT = Path(__file__).resolve().parent.parent
REPORTS = ROOT / "evals" / "reports"
STORE = ROOT / "tracking" / "mlflow.db"
ARTIFACTS = ROOT / "tracking" / "artifacts"

RAG_REPORTS = ["rag-latest.json", "rag-gemini-latest.json"]
LATENCY_REPORTS = ["latency-harness-latest.json", "latency-gemini-relaxed-budget-2026-12-07.json"]


def load(name):
    return json.loads((REPORTS / name).read_text())


def rag_run(name):
    d = load(name)
    r = d["retrieval"]
    cases = d["cases"]
    refused = sum(1 for c in cases if c.get("refused"))
    params = {
        "report_file": name,
        "mode": d["mode"],
        "generation": d["generation"],
        "model": d.get("model") or "none (offline extractive)",
        "provider": d.get("provider") or "none",
        "retriever": r["method"],
        "embedding_kind": r["embeddings"]["kind"],
        "embedding_dimensions": r["embeddings"]["dimensions"],
        "bm25_k1": r["bm25"]["k1"],
        "bm25_b": r["bm25"]["b"],
        "fusion": r["fusion"],
        "chunking": r["chunking"],
        "grounding_gate": r["grounding"],
        "k": d["k"],
        "questions_file": d["questions_file"],
        "questions": d["questions"],
        "answerable": d["answerable"],
        "unanswerable": d["unanswerable"],
    }
    metrics = {
        "hit_at_5": d["hit_at_k"]["rate"],
        "mrr": d["mrr"]["value"],
        "citation_rate": d["citation_correct"]["rate"],
        "refusal_accuracy": d["refusal_accuracy"]["rate"],
        "refusal_rate": refused / len(cases),
        "run_elapsed_ms": d["run_elapsed_ms"],
    }
    tags = {
        "measured_at": d["measured_at"],
        "calls_provider": str(d["calls_provider"]),
        "note": "run_elapsed_ms is wall time for the whole eval, including pacing sleeps on a provider run. It is not per-answer latency. See the latency experiment.",
    }
    with mlflow.start_run(run_name=f"rag-{d['mode']}-{d['measured_at'][:10]}"):
        mlflow.log_params({k: str(v)[:500] for k, v in params.items()})
        mlflow.log_metrics(metrics)
        mlflow.set_tags(tags)
        mlflow.log_artifact(str(REPORTS / name))


def latency_run(name):
    d = load(name)
    p = d["platform"]
    ps = d.get("provider_stats") or {}
    lc = d.get("ladder_config") or {}
    params = {
        "report_file": name,
        "mode": d["mode"],
        "provider": d["provider"],
        "model": d["model"] if d["mode"] != "mock" else "mock client",
        "pace_ms": d["pace_ms"],
        "cases": p["cases"],
        "turns": p["turns"],
        "first_audio_budget_ms": lc.get("first_audio_budget_ms", "default"),
        "fallback_timeout_ms": lc.get("fallback_timeout_ms", "default"),
    }
    metrics = {
        "scripted_cases_passed": p["cases_passed"],
        "scripted_turns_passed": p["turns_passed"],
        "turn_latency_p50_ms": p["turn_latency_ms"]["p50"],
        "turn_latency_p95_ms": p["turn_latency_ms"]["p95"],
        "model_turns": p["model_turns"],
    }
    if p["model_turn_latency_ms"]["n"]:
        metrics["model_turn_latency_p50_ms"] = p["model_turn_latency_ms"]["p50"]
        metrics["model_turn_latency_p95_ms"] = p["model_turn_latency_ms"]["p95"]
    if p["llm_ttft_ms"]["n"]:
        metrics["ttft_p50_ms"] = p["llm_ttft_ms"]["p50"]
        metrics["ttft_p95_ms"] = p["llm_ttft_ms"]["p95"]
    if ps:
        metrics["provider_requests"] = ps["requests"]
        metrics["provider_errors"] = ps["errors"]
        metrics["provider_http429"] = ps["http429"]
    if "ladder_fallback_turns" in p:
        metrics["ladder_fallback_turns"] = p["ladder_fallback_turns"]
    tags = {
        "measured_at": d["measured_at"],
        "calls_provider": str(d["calls_provider"]),
        "kind": "mock CPU benchmark, not model latency" if d["mode"] == "mock" else "real provider network latency, text only",
    }
    with mlflow.start_run(run_name=f"latency-{d['mode']}-{d['measured_at'][:10]}"):
        mlflow.log_params({k: str(v)[:500] for k, v in params.items()})
        mlflow.log_metrics(metrics)
        mlflow.set_tags(tags)
        mlflow.log_artifact(str(REPORTS / name))


def main():
    os.environ.setdefault("MLFLOW_DISABLE_AGENT_HINT", "1")
    mlflow.set_tracking_uri(f"sqlite:///{STORE}")
    for exp in ("rag-eval", "latency"):
        if mlflow.get_experiment_by_name(exp) is None:
            mlflow.create_experiment(exp, artifact_location=(ARTIFACTS / exp).as_uri())
    mlflow.set_experiment("rag-eval")
    for n in RAG_REPORTS:
        rag_run(n)
    mlflow.set_experiment("latency")
    for n in LATENCY_REPORTS:
        latency_run(n)
    print(f"logged {len(RAG_REPORTS)} rag runs and {len(LATENCY_REPORTS)} latency runs to {STORE}")


if __name__ == "__main__":
    main()
