"""Evaluation, statistical comparison, explainability and monitoring for the EventFlow models.

    python -m src.evaluate      # rebuilds reports/evaluation.md and reports/metrics.json from the saved models

Regression: MAE, RMSE, WAPE (only when total actual attendance is non-zero), compared with the
historical-rate baseline. Paired per-event errors with bootstrap intervals that resample EVENTS.
Classification: precision, recall, F1, PR-AUC, Brier score and a calibration table; the decision
threshold is selected on validation data only. Explainability: permutation importance on the
test window and standardized Ridge coefficients (associations, not causal effects).
Monitoring: error by category and month, and feature drift (PSI) between training and test.
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.inspection import permutation_importance
from sklearn.metrics import average_precision_score, brier_score_loss, f1_score, precision_score, recall_score

ROOT = Path(__file__).resolve().parents[1]
REPORTS_DIR = ROOT / "reports"
FIG_DIR = REPORTS_DIR / "figures"
BOOTSTRAP_SEED = 7
N_BOOT = 2000


# ----------------------------------------------------------------------------- metrics
def regression_metrics(y, p) -> dict:
    y, p = np.asarray(y, float), np.asarray(p, float)
    err = p - y
    total = y.sum()
    return {
        "mae": float(np.mean(np.abs(err))),
        "rmse": float(np.sqrt(np.mean(err ** 2))),
        "wape": float(np.abs(err).sum() / total) if total > 0 else None,
        "bias": float(np.mean(err)),
        "n_events": int(len(y)),
    }


def bootstrap_paired(y, p_model, p_base, n_boot: int = N_BOOT, seed: int = BOOTSTRAP_SEED) -> dict:
    """Paired comparison with events as the sampling unit. Positive = model has lower absolute error."""
    y = np.asarray(y, float)
    d = np.abs(np.asarray(p_base) - y) - np.abs(np.asarray(p_model) - y)
    model_abs = np.abs(np.asarray(p_model) - y)
    rng = np.random.default_rng(seed)
    idx = rng.integers(0, len(y), size=(n_boot, len(y)))
    boot_d = d[idx].mean(axis=1)
    boot_mae = model_abs[idx].mean(axis=1)
    return {
        "mean_mae_improvement": float(d.mean()),
        "improvement_ci95": [float(np.percentile(boot_d, 2.5)), float(np.percentile(boot_d, 97.5))],
        "model_mae_ci95": [float(np.percentile(boot_mae, 2.5)), float(np.percentile(boot_mae, 97.5))],
        "events_better": int((d > 0).sum()), "events_worse": int((d < 0).sum()), "events_tied": int((d == 0).sum()),
        "n_boot": n_boot,
    }


def select_threshold(y_val, p_val) -> float:
    """Threshold maximizing F1 on validation data."""
    grid = np.unique(np.round(np.quantile(p_val, np.linspace(0.02, 0.98, 97)), 4))
    scores = [f1_score(y_val, (p_val >= t).astype(int), zero_division=0) for t in grid]
    return float(grid[int(np.argmax(scores))])


def calibration_table(y, p, bins: int = 10) -> list[dict]:
    df = pd.DataFrame({"y": np.asarray(y), "p": np.asarray(p)})
    df["bin"] = pd.qcut(df["p"], q=bins, duplicates="drop")
    g = df.groupby("bin", observed=True).agg(mean_predicted=("p", "mean"), observed_rate=("y", "mean"), n=("y", "size"))
    return [{k: (float(v) if k != "n" else int(v)) for k, v in row.items()} for row in g.to_dict("records")]


def classification_metrics(y, p, threshold: float) -> dict:
    y, p = np.asarray(y), np.asarray(p)
    yhat = (p >= threshold).astype(int)
    return {
        "threshold": float(threshold),
        "precision": float(precision_score(y, yhat, zero_division=0)),
        "recall": float(recall_score(y, yhat, zero_division=0)),
        "f1": float(f1_score(y, yhat, zero_division=0)),
        "pr_auc": float(average_precision_score(y, p)),
        "brier": float(brier_score_loss(y, p)),
        "base_rate": float(y.mean()),
        "n": int(len(y)),
    }


def psi(expected, actual, bins: int = 10) -> float:
    """Population stability index of `actual` against the `expected` (training) distribution."""
    expected, actual = np.asarray(expected, float), np.asarray(actual, float)
    edges = np.unique(np.quantile(expected, np.linspace(0, 1, bins + 1)))
    if len(edges) < 3:
        return 0.0
    edges[0], edges[-1] = -np.inf, np.inf
    e = np.histogram(expected, edges)[0] / len(expected)
    a = np.histogram(actual, edges)[0] / len(actual)
    e, a = np.clip(e, 1e-4, None), np.clip(a, 1e-4, None)
    return float(np.sum((a - e) * np.log(a / e)))


# ----------------------------------------------------------------------------- explainability
def ridge_coefficients(pipeline) -> list[dict]:
    names = pipeline.named_steps["prep"].get_feature_names_out()
    coefs = pipeline.named_steps["model"].coef_
    rows = sorted(zip(names, coefs), key=lambda t: -abs(t[1]))
    return [{"feature": n.split("__", 1)[1], "coefficient": float(c)} for n, c in rows]


def permutation_table(pipeline, X, y, seed: int = 0) -> list[dict]:
    r = permutation_importance(pipeline, X, y, scoring="neg_mean_absolute_error", n_repeats=20, random_state=seed, n_jobs=1)
    rows = sorted(zip(X.columns, r.importances_mean, r.importances_std), key=lambda t: -t[1])
    return [{"feature": f, "mae_increase": float(m), "std": float(s)} for f, m, s in rows]


# ----------------------------------------------------------------------------- figures
def _figures(preds: pd.DataFrame, by_cat: pd.DataFrame, perm: list[dict], calib: list[dict], selected: str):
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    FIG_DIR.mkdir(parents=True, exist_ok=True)
    fig, ax = plt.subplots(figsize=(6, 5))
    hi = max(preds["attended"].max(), preds["selected"].max()) * 1.05
    ax.plot([0, hi], [0, hi], color="#9ca3af", lw=1, ls="--", label="perfect forecast")
    ax.errorbar(preds["attended"], preds["selected"], yerr=[preds["selected"] - preds["lower"], preds["upper"] - preds["selected"]],
                fmt="o", ms=3, color="#0f766e", ecolor="#99f6e4", elinewidth=1, alpha=0.8, label=f"{selected} (80% interval)")
    ax.set(xlabel="Actual unique check-ins", ylabel="Forecast at 24 h cutoff", title="Test events: forecast vs actual")
    ax.legend(frameon=False)
    fig.tight_layout(); fig.savefig(FIG_DIR / "forecast_vs_actual.png", dpi=120); plt.close(fig)

    fig, ax = plt.subplots(figsize=(7, 4))
    x = np.arange(len(by_cat))
    ax.bar(x - 0.2, by_cat["baseline_mae"], 0.4, label="baseline", color="#cbd5e1")
    ax.bar(x + 0.2, by_cat["model_mae"], 0.4, label=selected, color="#0f766e")
    ax.set_xticks(x, by_cat.index, rotation=30, ha="right")
    ax.set(ylabel="MAE (check-ins)", title="Test MAE by event category")
    ax.legend(frameon=False)
    fig.tight_layout(); fig.savefig(FIG_DIR / "mae_by_category.png", dpi=120); plt.close(fig)

    top = perm[:10][::-1]
    fig, ax = plt.subplots(figsize=(7, 4.5))
    ax.barh([t["feature"] for t in top], [t["mae_increase"] for t in top], xerr=[t["std"] for t in top], color="#0f766e")
    ax.set(xlabel="MAE increase when shuffled", title="Permutation importance (test window)")
    fig.tight_layout(); fig.savefig(FIG_DIR / "permutation_importance.png", dpi=120); plt.close(fig)

    fig, ax = plt.subplots(figsize=(5, 5))
    ax.plot([0, 1], [0, 1], color="#9ca3af", lw=1, ls="--")
    ax.plot([c["mean_predicted"] for c in calib], [c["observed_rate"] for c in calib], "o-", color="#0f766e")
    ax.set(xlabel="Mean predicted no-show probability", ylabel="Observed no-show rate", title="Task B calibration (test)")
    fig.tight_layout(); fig.savefig(FIG_DIR / "noshow_calibration.png", dpi=120); plt.close(fig)


# ----------------------------------------------------------------------------- report
def evaluate_all(feats, preds, info_a, preds_b, info_b, bundle, manifest, version) -> dict:
    from . import features as F

    selected = info_a["selected_model"]
    model_cols = ["baseline", "ridge", "random_forest"]
    test = {k: regression_metrics(preds["attended"], preds[k]) for k in model_cols}
    paired = {k: bootstrap_paired(preds["attended"], preds[k], preds["baseline"]) for k in ("ridge", "random_forest")}

    te = feats[feats["split"] == "test"]
    trva = feats[feats["split"] != "test"]
    X_te = te[F.EVENT_NUMERIC + F.EVENT_CATEGORICAL]
    perm = permutation_table(bundle["pipeline"], X_te, te["attended"])
    coefs = ridge_coefficients(bundle["pipelines"]["ridge"])

    p = preds.assign(abs_base=(preds["baseline"] - preds["attended"]).abs(),
                     abs_model=(preds["selected"] - preds["attended"]).abs(),
                     err_model=preds["selected"] - preds["attended"],
                     month=pd.to_datetime(preds["starts_at"], utc=True).dt.strftime("%Y-%m"))
    by_cat = p.groupby("category").agg(n=("event_id", "size"), baseline_mae=("abs_base", "mean"),
                                       model_mae=("abs_model", "mean"), model_bias=("err_model", "mean"))
    by_month = p.groupby("month").agg(n=("event_id", "size"), model_mae=("abs_model", "mean"), model_bias=("err_model", "mean"))
    drift = {c: psi(trva[c], te[c]) for c in F.EVENT_NUMERIC}

    best_b = max(info_b["models"], key=lambda k: info_b["models"][k]["validation"]["pr_auc"])
    task_b = {"rows": info_b["rows"], "selected_model": best_b, "models": {}}
    for k, m in info_b["models"].items():
        task_b["models"][k] = {"validation": m["validation"],
                               "test": classification_metrics(preds_b["no_show"], preds_b[k], m["threshold"])}
    calib = calibration_table(preds_b["no_show"], preds_b[best_b])
    task_b["calibration_test"] = calib
    ev_agg = preds_b.groupby("event_id").agg(actual=("no_show", "sum"), expected=(best_b, "sum"))
    task_b["event_level_no_show"] = regression_metrics(ev_agg["actual"], ev_agg["expected"])

    report = {
        "version": version,
        "dataset_version": manifest["dataset_version"],
        "data_source": manifest["data_source"],
        "cutoff_hours": manifest["cutoff_hours"],
        "data_quality": manifest["quality"],
        "task_a": {
            "selected_model": selected,
            "train_events": info_a["train_events"], "validation_events": info_a["validation_events"],
            "test_events": info_a["test_events"], "training_cutoff": info_a["training_cutoff"],
            "purged_before_validation": info_a["purged_before_validation"],
            "purged_before_test": info_a["purged_before_test"],
            "best_params": info_a["best_params"], "validation_mae": info_a["validation_mae"],
            "test": test, "paired_vs_baseline": paired, "interval": info_a["interval"],
            "permutation_importance": perm, "ridge_coefficients": coefs[:15],
            "monitoring": {"by_category": by_cat.round(3).reset_index().to_dict("records"),
                           "by_month": by_month.round(3).reset_index().to_dict("records"),
                           "feature_drift_psi": {k: round(v, 4) for k, v in drift.items()}},
        },
        "task_b": task_b,
    }
    REPORTS_DIR.mkdir(exist_ok=True)
    (REPORTS_DIR / "metrics.json").write_text(json.dumps(report, indent=2, default=str) + "\n")
    _figures(preds, by_cat, perm, calib, selected)
    (REPORTS_DIR / "evaluation.md").write_text(render_markdown(report))
    return report


def _f(v, d=2):
    return "—" if v is None else f"{v:.{d}f}"


def render_markdown(r: dict) -> str:
    a, b = r["task_a"], r["task_b"]
    sel = a["selected_model"]
    lines = [
        "# EventFlow model evaluation",
        "",
        f"Generated by `python -m src.train` (model version `{r['version']}`, dataset `{r['dataset_version']}`, "
        f"data source **{r['data_source']}**). All numbers below are measured on seeded synthetic data and "
        "demonstrate the evaluation workflow; they are **not** evidence of real-world attendance accuracy.",
        "",
        "## Task A: attendance forecast at the 24-hour cutoff",
        "",
        f"Chronological split by event start: {a['train_events']} train, {a['validation_events']} validation, "
        f"{a['test_events']} test events (newest events held out; capacity-typo events excluded). "
        f"Events whose outcome was not yet known at the window's first forecast cutoff are purged from training "
        f"({a['purged_before_validation']} before validation, {a['purged_before_test']} before test). "
        f"Training cutoff: {a['training_cutoff']}. Selected on validation MAE: **{sel}**.",
        "",
        "| Model (test window) | MAE | RMSE | WAPE | Bias |",
        "|---|---|---|---|---|",
    ]
    for k in ("baseline", "ridge", "random_forest"):
        t = a["test"][k]
        lines.append(f"| {k}{' (selected)' if k == sel else ''} | {_f(t['mae'])} | {_f(t['rmse'])} | "
                     f"{_f(t['wape'] * 100 if t['wape'] is not None else None, 1)}% | {_f(t['bias'])} |")
    lines += ["", "Baseline = confirmed registrations at the cutoff x show-up rate of earlier completed events in the "
              "same category (shrunk towards the overall rate).", "", "### Paired comparison with the baseline", "",
              f"Bootstrap with events as sampling units ({a['paired_vs_baseline'][sel]['n_boot']} resamples).", "",
              "| Model | Mean MAE improvement | 95% CI | Events better / worse |", "|---|---|---|---|"]
    for k, v in a["paired_vs_baseline"].items():
        lines.append(f"| {k} | {_f(v['mean_mae_improvement'])} | [{_f(v['improvement_ci95'][0])}, "
                     f"{_f(v['improvement_ci95'][1])}] | {v['events_better']} / {v['events_worse']} |")
    verdicts = []
    for k, v in a["paired_vs_baseline"].items():
        lo, hi = v["improvement_ci95"]
        verdicts.append(f"`{k}` " + ("is better than the baseline (interval above 0)" if lo > 0 else
                                     "is worse than the baseline (interval below 0)" if hi < 0 else
                                     "is not distinguishable from the baseline (interval includes 0)"))
    lines += ["", "Reading: " + "; ".join(verdicts) + "."]
    i = a["interval"]
    lines += ["", "### Uncertainty", "",
              f"Method: {i['method']}. Measured test coverage: **{i['test_coverage'] * 100:.1f}%** "
              f"(target {i['nominal'] * 100:.0f}%). "
              + ("Coverage is within ±10 points, so the interval is published with forecasts."
                 if i["validated"] else "Coverage is outside ±10 points, so no interval is published."),
              "", "### Explainability (associations, not causal effects)", "",
              "Permutation importance on the test window (MAE increase when a feature is shuffled):", "",
              "| Feature | MAE increase | Std |", "|---|---|---|"]
    for p in a["permutation_importance"][:8]:
        lines.append(f"| {p['feature']} | {_f(p['mae_increase'])} | {_f(p['std'])} |")
    lines += ["", "Largest standardized Ridge coefficients:", "", "| Feature | Coefficient |", "|---|---|"]
    for c in a["ridge_coefficients"][:8]:
        lines.append(f"| {c['feature']} | {_f(c['coefficient'])} |")
    lines += ["", "### Monitoring", "", "Test error by category:", "",
              "| Category | Events | Baseline MAE | Model MAE | Model bias |", "|---|---|---|---|---|"]
    for row in a["monitoring"]["by_category"]:
        lines.append(f"| {row['category']} | {row['n']} | {_f(row['baseline_mae'])} | {_f(row['model_mae'])} | {_f(row['model_bias'])} |")
    psi_all = a["monitoring"]["feature_drift_psi"]
    drift = sorted(((k, v) for k, v in psi_all.items() if not k.startswith("hist_")), key=lambda kv: -kv[1])[:5]
    lines += ["", "Feature drift between training and test windows (PSI; > 0.2 would warrant review): "
              + ", ".join(f"`{k}` {v:.3f}" for k, v in drift) + ". The `hist_*` features are expanding-window "
              "history and shift by construction as more events complete (PSI "
              + ", ".join(f"`{k}` {v:.2f}" for k, v in psi_all.items() if k.startswith("hist_")) + ").",
              "", "In production the same report is re-run as actual check-ins arrive: compare forecasts with realized "
              "attendance by category and month, track PSI per feature, and retrain when error or drift rises.",
              "", "![Forecast vs actual](figures/forecast_vs_actual.png)", "", "![MAE by category](figures/mae_by_category.png)",
              "", "![Permutation importance](figures/permutation_importance.png)", "",
              "## Task B (optional): no-show classification", "",
              "For aggregate capacity planning only. Scores never deny a registration or change eligibility. Inputs are "
              "registration timing and non-sensitive event context; no names, demographics or protected attributes. "
              f"Rows: {b['rows']['train']} train / {b['rows']['validation']} validation / {b['rows']['test']} test "
              "registrations (split by event, same windows as Task A). Thresholds are chosen on validation F1.", "",
              "| Model (test) | Threshold | Precision | Recall | F1 | PR-AUC | Brier |", "|---|---|---|---|---|---|---|"]
    for k, m in b["models"].items():
        t = m["test"]
        lines.append(f"| {k}{' (selected)' if k == b['selected_model'] else ''} | {_f(t['threshold'], 3)} | {_f(t['precision'])} | "
                     f"{_f(t['recall'])} | {_f(t['f1'])} | {_f(t['pr_auc'])} | {_f(t['brier'], 3)} |")
    base = next(iter(b["models"].values()))["test"]["base_rate"]
    e = b["event_level_no_show"]
    lines += ["", f"Test no-show base rate: {base * 100:.1f}% (PR-AUC of a random model equals this rate). "
              f"Summed per event, expected vs actual no-shows: MAE {_f(e['mae'])}, bias {_f(e['bias'])}.", "",
              "![Calibration](figures/noshow_calibration.png)", "",
              "## Limitations", "",
              "- Synthetic data: the generator's assumptions (see `data/raw/manifest.json`) shape every result.",
              "- One fixed 24-hour cutoff; forecasts scored earlier than that are provisional.",
              f"- Small test window ({a['test_events']} events); see the bootstrap intervals before reading small differences.",
              "- Forecasts are advisory and never alter the transactional capacity rule.", ""]
    return "\n".join(lines)


def main():
    import joblib

    from . import train

    frames, manifest, feats = train.prepare()
    bundle = joblib.load(train.MODELS_DIR / "attendance-demo-v1.joblib")
    preds = pd.read_csv(REPORTS_DIR / "predictions_test.csv")
    preds_b = pd.read_csv(REPORTS_DIR / "predictions_noshow_test.csv")
    nb = joblib.load(train.MODELS_DIR / "noshow-demo-v1.joblib")
    info_a = bundle["info"]
    report = evaluate_all(feats, preds, info_a, preds_b, nb["info"], bundle, manifest, bundle["version"])
    print(json.dumps(report["task_a"]["test"], indent=2))


if __name__ == "__main__":
    main()
