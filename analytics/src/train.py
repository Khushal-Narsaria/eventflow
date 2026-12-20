"""Task A (attendance forecast at the 24 h cutoff) and optional Task B (no-show classification).

    python -m src.train                       # train, evaluate, persist pipeline + reports
    python -m src.train --publish-mysql       # also register the model and write live forecasts

Models (Task A): historical-rate baseline, Ridge regression, Random Forest. Hyper-parameters
are chosen on the validation window; the chosen model is refit on train+validation and scored
once on the newest (test) events. Preprocessing lives inside the sklearn Pipeline, so encoders
and scalers are fit on training rows only and persisted together with the model.

The interval is split-conformal on time-ordered data: residuals of the train-fitted model on the
later validation window calibrate an 80% band, whose coverage is then checked on the test window.
It is reported only if the measured test coverage is within +/-10 points of the target.
"""
from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path

import joblib
import numpy as np
import pandas as pd
from sklearn.compose import ColumnTransformer
from sklearn.ensemble import HistGradientBoostingClassifier, RandomForestRegressor
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression, Ridge
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler

from . import etl
from . import evaluate as ev
from . import features as F

ROOT = Path(__file__).resolve().parents[1]
MODELS_DIR = ROOT / "models"
REPORTS_DIR = ROOT / "reports"
SEED = 42
INTERVAL_LEVEL = 0.80
LIMITATIONS = ("Trained and evaluated on seeded synthetic data; demonstrates the modeling workflow, not real-world "
               "attendance accuracy. Forecasts are advisory and never change the transactional capacity rule.")


def preprocessor(numeric, categorical):
    return ColumnTransformer([
        ("num", Pipeline([("impute", SimpleImputer(strategy="median")), ("scale", StandardScaler())]), numeric),
        ("cat", OneHotEncoder(handle_unknown="ignore", sparse_output=False), categorical),
    ])


def make_regressor(kind: str, **params) -> Pipeline:
    if kind == "ridge":
        model = Ridge(alpha=params.get("alpha", 1.0))
    elif kind == "random_forest":
        model = RandomForestRegressor(n_estimators=300, min_samples_leaf=params.get("min_samples_leaf", 3),
                                      max_features=params.get("max_features", 0.5), random_state=SEED, n_jobs=-1)
    else:
        raise ValueError(kind)
    return Pipeline([("prep", preprocessor(F.EVENT_NUMERIC, F.EVENT_CATEGORICAL)), ("model", model)])


GRIDS = {
    "ridge": [{"alpha": a} for a in (0.1, 1.0, 10.0, 100.0)],
    "random_forest": [{"min_samples_leaf": l, "max_features": m} for l in (1, 3, 5) for m in (0.5, 1.0)],
}


def baseline_predict(df: pd.DataFrame) -> np.ndarray:
    """Confirmed registrations x historical show-up rate of comparable (same-category) earlier events."""
    return df["expected_from_history"].to_numpy()


def prepare():
    frames, manifest = etl.load_processed()
    feats = F.build_event_features(frames)
    suspect = frames["events"].set_index("event_id")["capacity_suspect"].astype(bool)
    feats = feats[~feats["event_id"].map(suspect).fillna(False).astype(bool)].reset_index(drop=True)
    split = F.chronological_split(feats)
    feats["split"] = feats["event_id"].map(split)
    return frames, manifest, feats


def conformal_q(y, pred, level=INTERVAL_LEVEL):
    scores = np.abs(y - pred) / np.sqrt(np.maximum(pred, 0) + 1)
    n = len(scores)
    k = min(n, int(np.ceil((n + 1) * level)))
    return float(np.sort(scores)[k - 1])


def interval(pred, q):
    half = q * np.sqrt(np.maximum(pred, 0) + 1)
    return np.maximum(pred - half, 0), pred + half


def train_task_a(feats: pd.DataFrame):
    tr, va, te = (feats[feats["split"] == s] for s in ("train", "validation", "test"))
    # Purge: a model scored on a window may only learn from events that had ended before the
    # earliest forecast cutoff in that window (outcomes must be known at forecast time).
    tr_for_val = tr[tr["ends_at"] <= va["as_of"].min()]
    trva = pd.concat([tr, va])
    trva = trva[trva["ends_at"] <= te["as_of"].min()]
    X = lambda d: d[F.EVENT_NUMERIC + F.EVENT_CATEGORICAL]  # noqa: E731
    search, best = [], {}
    for kind, grid in GRIDS.items():
        for params in grid:
            m = make_regressor(kind, **params).fit(X(tr_for_val), tr_for_val["attended"])
            mae = float(np.mean(np.abs(m.predict(X(va)) - va["attended"])))
            search.append({"model": kind, "params": params, "validation_mae": mae})
            if kind not in best or mae < best[kind]["validation_mae"]:
                best[kind] = {"params": params, "validation_mae": mae}
    base_val_mae = float(np.mean(np.abs(baseline_predict(va) - va["attended"])))
    selected = min(best, key=lambda k: best[k]["validation_mae"])

    # Time-aware calibration: train-fitted model, residuals on the later validation window.
    calib = make_regressor(selected, **best[selected]["params"]).fit(X(tr_for_val), tr_for_val["attended"])
    q = conformal_q(va["attended"].to_numpy(), calib.predict(X(va)))

    final = {k: make_regressor(k, **best[k]["params"]).fit(X(trva), trva["attended"]) for k in best}
    preds = te[["event_id", "starts_at", "category", "location_type", "capacity", "confirmed_as_of", "attended"]].copy()
    preds["baseline"] = baseline_predict(te)
    for k, m in final.items():
        preds[k] = m.predict(X(te))
    preds["selected"] = preds[selected]
    preds["lower"], preds["upper"] = interval(preds["selected"].to_numpy(), q)
    coverage = float(np.mean((preds["attended"] >= preds["lower"]) & (preds["attended"] <= preds["upper"])))
    info = {
        "selected_model": selected,
        "search": search,
        "best_params": {k: v["params"] for k, v in best.items()},
        "validation_mae": {k: v["validation_mae"] for k, v in best.items()} | {"baseline": base_val_mae},
        "interval": {"method": f"split-conformal {int(INTERVAL_LEVEL * 100)}% (time-ordered validation residuals, "
                               "scaled by sqrt(prediction+1))",
                     "nominal": INTERVAL_LEVEL, "q": q, "test_coverage": coverage,
                     "validated": abs(coverage - INTERVAL_LEVEL) <= 0.10},
        "train_events": int(len(tr)), "validation_events": int(len(va)), "test_events": int(len(te)),
        "purged_before_validation": int(len(tr) - len(tr_for_val)),
        "purged_before_test": int(len(tr) + len(va) - len(trva)),
        "training_cutoff": trva["ends_at"].max().isoformat(),
    }
    return final, preds, info, (tr, va, te)


def make_classifier(kind: str) -> Pipeline:
    if kind == "logistic":
        model = LogisticRegression(max_iter=2000, C=1.0)
    elif kind == "gradient_boosting":
        model = HistGradientBoostingClassifier(max_iter=250, learning_rate=0.05, max_leaf_nodes=15,
                                               l2_regularization=1.0, random_state=SEED)
    else:
        raise ValueError(kind)
    return Pipeline([("prep", preprocessor(F.REG_NUMERIC, F.REG_CATEGORICAL)), ("model", model)])


def train_task_b(frames, split: pd.Series):
    r = F.build_registration_features(frames)
    r["split"] = r["event_id"].map(split)
    r = r[r["split"].notna()]
    tr, va, te = (r[r["split"] == s] for s in ("train", "validation", "test"))
    X = lambda d: d[F.REG_NUMERIC + F.REG_CATEGORICAL]  # noqa: E731
    out = te[["registration_id", "event_id", "category", "no_show"]].copy()
    info = {"rows": {"train": int(len(tr)), "validation": int(len(va)), "test": int(len(te))}, "models": {}}
    fitted = {}
    for kind in ("logistic", "gradient_boosting"):
        m = make_classifier(kind).fit(X(tr), tr["no_show"])
        p_val = m.predict_proba(X(va))[:, 1]
        threshold = ev.select_threshold(va["no_show"].to_numpy(), p_val)
        out[kind] = m.predict_proba(X(te))[:, 1]
        info["models"][kind] = {"threshold": threshold, "validation": ev.classification_metrics(va["no_show"], p_val, threshold)}
        fitted[kind] = m
    return fitted, out, info


def run(version: str = "demo-v1"):
    frames, manifest, feats = prepare()
    final, preds, info_a, _ = train_task_a(feats)
    split = feats.set_index("event_id")["split"]
    clf, preds_b, info_b = train_task_b(frames, split)

    MODELS_DIR.mkdir(exist_ok=True)
    REPORTS_DIR.mkdir(exist_ok=True)
    history = F.event_outcomes(frames)
    history = history[history["event_id"].isin(feats.loc[feats["split"] != "test", "event_id"])]
    bundle = {
        "model_name": info_a["selected_model"], "version": version, "pipeline": final[info_a["selected_model"]],
        "pipelines": final, "features": F.EVENT_NUMERIC + F.EVENT_CATEGORICAL,
        "training_cutoff": info_a["training_cutoff"], "interval": info_a["interval"], "info": info_a,
        "history": history, "dataset_version": manifest["dataset_version"], "data_source": manifest["data_source"],
        "trained_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
    joblib.dump(bundle, MODELS_DIR / f"attendance-{version}.joblib")
    joblib.dump({"version": version, "pipelines": clf, "info": info_b}, MODELS_DIR / f"noshow-{version}.joblib")
    preds.to_csv(REPORTS_DIR / "predictions_test.csv", index=False)
    preds_b.drop(columns=["registration_id"]).to_csv(REPORTS_DIR / "predictions_noshow_test.csv", index=False)
    report = ev.evaluate_all(feats, preds, info_a, preds_b, info_b, bundle, manifest, version)
    return bundle, report


# ----------------------------------------------------------------------------- batch scoring
def registry_metrics(report: dict) -> dict:
    a = report["task_a"]
    sel = a["selected_model"]
    return {
        "test_mae": round(a["test"][sel]["mae"], 3),
        "baseline_mae": round(a["test"]["baseline"]["mae"], 3),
        "test_wape": a["test"][sel]["wape"],
        "test_events": a["test_events"],
        "train_events": a["train_events"] + a["validation_events"],
        "interval_method": a["interval"]["method"] if a["interval"]["validated"] else None,
        "interval_test_coverage": round(a["interval"]["test_coverage"], 3),
        "dataset_version": report["dataset_version"],
        "data_source": report["data_source"],
        "limitations": LIMITATIONS,
    }


def publish_mysql(bundle: dict, report: dict, as_of: datetime | None = None) -> int:
    """Registers the model and writes forecasts for upcoming events (batch scoring)."""
    import pymysql

    as_of = pd.Timestamp(as_of or datetime.now(timezone.utc)).floor("s")
    live = etl.clean(etl.validate(etl.load_mysql()))[0]
    upcoming = live["events"][live["events"]["status"].isin(["PUBLISHED", "CLOSED"]) & (live["events"]["starts_at"] > as_of)]
    if upcoming.empty:
        print("no upcoming events to score")
        return 0
    live_hist = F.event_outcomes(live)
    live_hist = live_hist[live_hist["event_id"].isin(live["events"].loc[live["events"]["status"].isin(["COMPLETED", "ARCHIVED"]), "event_id"])]
    history = pd.concat([bundle["history"], live_hist], ignore_index=True)
    frames = {"events": upcoming, "registrations": live["registrations"], "checkins": live["checkins"]}
    # Features as of now; before the 24 h cutoff the forecast is provisional and refreshed on re-run.
    feats = F.build_event_features(frames, history=history, as_of=as_of)
    pred = np.maximum(bundle["pipeline"].predict(feats[bundle["features"]]), 0)
    lo, hi = interval(pred, bundle["interval"]["q"])
    validated = bundle["interval"]["validated"]
    conn = pymysql.connect(**etl.mysql_settings(), autocommit=False)
    try:
        with conn.cursor() as cur:
            cur.execute(
                """INSERT INTO model_registry (model_name, version, training_cutoff, artifact_path, metrics_json)
                   VALUES (%s, %s, %s, %s, %s)
                   ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id), metrics_json = VALUES(metrics_json)""",
                (bundle["model_name"], bundle["version"],
                 pd.Timestamp(bundle["training_cutoff"]).tz_convert("UTC").tz_localize(None).to_pydatetime(),
                 f"analytics/models/attendance-{bundle['version']}.joblib", json.dumps(registry_metrics(report))))
            model_id = cur.lastrowid
            rows = [(int(e), as_of.tz_localize(None).to_pydatetime(), model_id, int(round(p)),
                     int(round(lo_)) if validated else None, int(round(hi_)) if validated else None, "live")
                    for e, p, lo_, hi_ in zip(feats["event_id"], pred, lo, hi)]
            cur.executemany(
                """INSERT INTO attendance_forecasts
                     (event_id, as_of, model_id, predicted_count, lower_bound, upper_bound, data_source)
                   VALUES (%s, %s, %s, %s, %s, %s, %s)""", rows)
        conn.commit()
    finally:
        conn.close()
    print(f"published {len(rows)} forecasts with model {bundle['model_name']}-{bundle['version']}")
    return len(rows)


def main():
    p = argparse.ArgumentParser(description="Train EventFlow attendance models")
    p.add_argument("--version", default="demo-v1")
    p.add_argument("--publish-mysql", action="store_true", help="register the model and score upcoming events")
    a = p.parse_args()
    bundle, report = run(a.version)
    t = report["task_a"]
    print(json.dumps({"selected": t["selected_model"], "test": t["test"], "interval": t["interval"]}, indent=2, default=str))
    if a.publish_mysql:
        publish_mysql(bundle, report)


if __name__ == "__main__":
    main()
