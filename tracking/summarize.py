"""Print the logged MLflow runs as a markdown table (reads tracking/mlflow.db)."""
import os
from pathlib import Path

os.environ.setdefault("MLFLOW_DISABLE_AGENT_HINT", "1")
import mlflow

ROOT = Path(__file__).resolve().parent.parent
mlflow.set_tracking_uri(f"sqlite:///{ROOT / 'tracking' / 'mlflow.db'}")
for exp in ("rag-eval", "latency"):
    e = mlflow.get_experiment_by_name(exp)
    runs = mlflow.search_runs([e.experiment_id], order_by=["start_time ASC"])
    cols = [c for c in runs.columns if c.startswith("metrics.")]
    print(f"\n### {exp}\n")
    names = [c.replace("metrics.", "") for c in cols if runs[c].notna().any()]
    print("| run | model | " + " | ".join(names) + " |")
    print("|---|---|" + "---|" * len(names))
    for _, r in runs.iterrows():
        vals = [("" if r[f"metrics.{n}"] != r[f"metrics.{n}"] else f"{r[f'metrics.{n}']:g}") for n in names]
        print(f"| {r['tags.mlflow.runName']} | {r['params.model']} | " + " | ".join(vals) + " |")
