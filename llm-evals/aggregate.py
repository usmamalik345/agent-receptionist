#!/usr/bin/env python3
"""Aggregates results/{groq,local}[-heldout]/run*/<variant>/results.json into results/report.md, results/_tables.md
(used by EVALS.md) and results/report.png. Numbers are copied from the run files; nothing is edited by hand."""
import json
import statistics as st
from pathlib import Path

HERE = Path(__file__).parent
R = HERE / "results"
VARIANTS = ["before", "current", "fixed"]
LABEL = {"before": "before (fe41f75)", "current": "current (551b21a)", "fixed": "fixed (eval-fixes)"}
PLAT = {"groq": "Production model: Groq `openai/gpt-oss-20b` (judge `openai/gpt-oss-120b`)",
        "local": "Local stand-in: Qwen2.5-3B-Instruct Q4_K_M (judge Qwen2.5-7B-Instruct Q4_K_M)"}


def load(plat: str, heldout: bool = False):
    d = R / (plat + ("-heldout" if heldout else ""))
    runs = sorted(d.glob("run*")) if d.exists() else []
    out = {v: [] for v in VARIANTS}
    for r in runs:
        for v in VARIANTS:
            f = r / v / "results.json"
            if f.exists():
                out[v].append(json.loads(f.read_text()))
    return out if any(out.values()) else None


def mean(xs):
    xs = [x for x in xs if x is not None]
    return st.mean(xs) if xs else None


def fmt_runs(vals, n, pct=False):
    """'31.0/40 (78%) [31, 31, 31]'"""
    if not vals:
        return "-"
    m = st.mean(vals)
    runs = ", ".join(f"{v:g}" for v in vals)
    return f"**{m:.1f}/{n}** ({100 * m / n:.0f}%) [{runs}]"


def overall(data):
    L = ["| Variant | Rule checks pass, mean of runs [per run] | Rules + judge ≥3 | Judge mean (1-5) | Avg turn latency | Avg latency, model turns | Model calls / run | Tokens prompt / completion per run |",
         "|---|---|---|---|---|---|---|---|"]
    for v in VARIANTS:
        rs = data[v]
        if not rs:
            continue
        n = rs[0]["summary"]["cases"]
        s = [r["summary"] for r in rs]
        jm = mean([x["judge_mean"] for x in s])
        cov = mean([x["judge_scored"] for x in s])
        L.append(f"| {LABEL[v]} | {fmt_runs([x['rules_pass'] for x in s], n)} | {fmt_runs([x['pass'] for x in s], n)} | "
                 f"{f'{jm:.2f}' if jm is not None else '-'}{'' if cov == n else f' (judged {cov:.0f}/{n})'} | {mean([x['latency_avg_ms'] for x in s]):.0f} ms | "
                 f"{mean([x['llm_latency_avg_ms'] for x in s]):.0f} ms | {mean([x['llm_calls'] for x in s]):.1f} | "
                 f"{mean([x['llm_prompt_tokens'] for x in s]):.0f} / {mean([x['llm_completion_tokens'] for x in s]):.0f} |")
    return L


def cats(data):
    names = sorted({c for v in VARIANTS for r in data[v] for c in r["summary"]["by_category"]})
    L = ["| Category (rule checks, mean passes over runs) | " + " | ".join(LABEL[v] for v in VARIANTS if data[v]) + " |", "|---|" + "---|" * sum(1 for v in VARIANTS if data[v])]
    for c in names:
        cells = []
        for v in VARIANTS:
            if not data[v]:
                continue
            xs = [r["summary"]["by_category"].get(c, {"rules": 0, "n": 0}) for r in data[v]]
            n = xs[0]["n"]
            cells.append(f"{st.mean([x['rules'] for x in xs]):.1f}/{n}")
        L.append(f"| {c} | " + " | ".join(cells) + " |")
    return L


def case_table(data, title_runs):
    ids = [c["id"] for c in data[next(v for v in VARIANTS if data[v])][0]["cases"]]
    L = ["| Case | " + " | ".join(LABEL[v] for v in VARIANTS if data[v]) + " |", "|---|" + "---|" * sum(1 for v in VARIANTS if data[v])]
    for i in ids:
        cells = []
        for v in VARIANTS:
            if not data[v]:
                continue
            ok = sum(1 for r in data[v] for c in r["cases"] if c["id"] == i and c["rules_pass"])
            cells.append(f"{ok}/{len(data[v])}")
        L.append(f"| {i} | " + " | ".join(cells) + " |")
    return L


def failures(data, v="fixed"):
    rs = data[v]
    if not rs:
        return ["None recorded."]
    L = []
    for c in rs[0]["cases"]:
        hits = [x for r in rs for x in r["cases"] if x["id"] == c["id"] and not x["rules_pass"]]
        if hits:
            last = hits[-1]
            L.append(f"- **{c['id']}** ({c['category']}) failed rule checks in {len(hits)}/{len(rs)} runs: {'; '.join(last['rule_failures'])[:160]}  \n  reply: \"{last['reply'][:200]}\"")
    return L or ["None: every case passed every rule check in every run."]


def build():
    out, tables = [], []
    for plat in ("groq", "local"):
        d = load(plat)
        h = load(plat, True)
        if d is None:
            tables += [f"### {PLAT[plat]}", "", "_Not run (no key / not available)._", ""]
            continue
        nruns = len(d[next(v for v in VARIANTS if d[v])])
        meta = json.loads((R / plat / "run1" / "summary.json").read_text())["meta"]
        sec = [f"### {PLAT[plat]}", "", f"{nruns} repeat runs, 40 dev cases, started {meta['when']}. Judge verdicts are at temperature 0 and cached per identical conversation.", "",
               *overall(d), "", *cats(d), ""]
        if h:
            hr = len(h[next(v for v in VARIANTS if h[v])])
            sec += [f"**Held-out set ({hr} runs, 8 cases, reported separately)**", "", *overall(h), "", *case_table(h, hr), ""]
        sec += [f"**Failing cases, fixed variant ({plat})**", "", *failures(d), ""]
        if h:
            sec += [f"**Failing held-out cases, fixed variant ({plat})**", "", *failures(h), ""]
        tables += sec
    return tables


tables = build()
(R / "_tables.md").write_text("\n".join(tables))
hdr = ["# Receptionist LLM eval report", "",
       "Variants: **before** = fe41f75 (no meta agent), **current** = 551b21a (meta agent), **fixed** = branch `eval-fixes` (5 defect fixes on top of current). Same 40 dev cases, same orchestrator, same tenants.", "",
       "Headline = the production-model section (if present). The local section is a secondary, slower stand-in model run. Latency is wall-clock on the box (network for Groq, CPU for local); it is not phone latency.", ""]
(R / "report.md").write_text("\n".join(hdr + tables) + "\n")
print("wrote report.md, _tables.md")
head, tail = HERE / "evals_head.md", HERE / "evals_tail.md"
if head.exists() and tail.exists():
    (HERE / "EVALS.md").write_text(head.read_text() + "\n".join(tables) + "\n" + tail.read_text())
    print("wrote EVALS.md")

# ---------- PNG ----------
from PIL import Image, ImageDraw, ImageFont

F, FB = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
f, fb, ft, fs = ImageFont.truetype(F, 16), ImageFont.truetype(FB, 16), ImageFont.truetype(FB, 25), ImageFont.truetype(F, 13)


def rates(data, key="rules_pass"):
    r = {}
    for v in VARIANTS:
        if data and data[v]:
            n = data[v][0]["summary"]["cases"]
            xs = [x["summary"][key] for x in data[v]]
            r[v] = f"{st.mean(xs):.1f}/{n} ({100 * st.mean(xs) / n:.0f}%)"
        else:
            r[v] = "-"
    return r


def png():
    secs = []
    for plat, title in (("groq", "PRODUCTION MODEL: Groq gpt-oss-20b, judge gpt-oss-120b"), ("local", "SECONDARY: local Qwen2.5-3B stand-in, judge Qwen2.5-7B")):
        d, h = load(plat), load(plat, True)
        if not d:
            secs.append((title, [["(not run)", "", "", ""]]))
            continue
        rows = [["Metric (mean of runs)", "before", "current", "fixed"]]
        rr, pp = rates(d), rates(d, "pass")
        rows.append(["Rule checks pass (40 dev cases)"] + [rr[v] for v in VARIANTS])
        rows.append(["Rules + judge ≥3"] + [pp[v] for v in VARIANTS])
        rows.append(["Judge mean (1-5)"] + [f"{mean([x['summary']['judge_mean'] for x in d[v]]):.2f}" if d[v] and mean([x['summary']['judge_mean'] for x in d[v]]) is not None else "-" for v in VARIANTS])
        rows.append(["Avg latency, model turns"] + [f"{mean([x['summary']['llm_latency_avg_ms'] for x in d[v]]):.0f} ms" if d[v] else "-" for v in VARIANTS])
        hr = rates(h)
        rows.append(["Held-out rule checks (8 cases)"] + [hr[v] for v in VARIANTS])
        for c in sorted({c for v in VARIANTS for r in d[v] for c in r["summary"]["by_category"]}):
            cell = []
            for v in VARIANTS:
                xs = [r["summary"]["by_category"].get(c, {"rules": 0, "n": 0}) for r in d[v]]
                cell.append(f"{st.mean([x['rules'] for x in xs]):.1f}/{xs[0]['n']}" if xs else "-")
            rows.append([f"  {c}"] + cell)
        secs.append((title, rows))
    cw = [330, 190, 190, 190]
    rh = 29
    H = 90 + sum(36 + rh * len(r) + 14 for _, r in secs) + 70
    W = 960
    img = Image.new("RGB", (W, H), "white")
    d = ImageDraw.Draw(img)
    d.text((20, 14), "AI receptionist: LLM eval, before / current / fixed", font=ft, fill="#111")
    d.text((20, 50), "40 caller cases + 8 held-out; rule checks are the headline metric. before=fe41f75, current=551b21a, fixed=eval-fixes branch.", font=fs, fill="#555")
    y = 80
    for title, rows in secs:
        d.text((20, y), title, font=fb, fill="#0f766e")
        y += 30
        for i, row in enumerate(rows):
            if i == 0:
                d.rectangle([20, y, 20 + sum(cw), y + rh], fill="#0f766e")
            elif i % 2 == 0:
                d.rectangle([20, y, 20 + sum(cw), y + rh], fill="#f1f5f9")
            x = 20
            for j, cell in enumerate(row):
                d.text((x + 8, y + 6), cell, font=fb if i == 0 or (i in (1, 5) and j == 3) else f, fill="white" if i == 0 else "#111")
                x += cw[j]
            y += rh
        y += 20
    d.text((20, y), "Latency: Groq = network, local = CPU; neither is phone latency. Judge scores are secondary: small judges made visible mistakes.", font=fs, fill="#444")
    img.save(R / "report.png")
    print("wrote report.png")


png()
