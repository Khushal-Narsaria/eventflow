import numpy as np
import pandas as pd
import pytest

from src import evaluate as ev
from src import features as F
from src import train


@pytest.fixture(scope="module")
def feats(frames):
    f = F.build_event_features(frames)
    f = f[~f["capacity"].gt(2000)].reset_index(drop=True)
    f["split"] = f["event_id"].map(F.chronological_split(f))
    return f


def test_baseline_is_confirmed_times_historical_rate(feats):
    b = train.baseline_predict(feats)
    np.testing.assert_allclose(b, feats["confirmed_as_of"] * feats["hist_show_rate_category"])
    np.testing.assert_allclose(b, train.baseline_predict(feats.copy()))  # reproducible


def test_preprocessing_is_fit_on_training_rows_only(feats):
    tr = feats[feats["split"] == "train"]
    pipe = train.make_regressor("ridge").fit(tr[F.EVENT_NUMERIC + F.EVENT_CATEGORICAL], tr["attended"])
    scaler = pipe.named_steps["prep"].named_transformers_["num"].named_steps["scale"]
    np.testing.assert_allclose(scaler.mean_, tr[F.EVENT_NUMERIC].median().where(tr[F.EVENT_NUMERIC].isna().any(), tr[F.EVENT_NUMERIC].mean()), rtol=1e-9)


def test_task_a_output_contract(feats):
    final, preds, info, _ = train.train_task_a(feats)
    assert set(final) == {"ridge", "random_forest"}
    assert info["selected_model"] in final
    assert (preds["lower"] <= preds["selected"]).all() and (preds["selected"] <= preds["upper"]).all()
    assert (preds["lower"] >= 0).all()
    assert 0 <= info["interval"]["test_coverage"] <= 1
    # Every training outcome was known before the earliest test forecast cutoff.
    assert pd.Timestamp(info["training_cutoff"]) <= feats.loc[feats["split"] == "test", "as_of"].min()


def test_regression_metrics_and_wape_guard():
    m = ev.regression_metrics([10, 20], [12, 18])
    assert m["mae"] == 2 and m["rmse"] == 2 and m["wape"] == pytest.approx(4 / 30)
    assert ev.regression_metrics([0, 0], [1, 1])["wape"] is None


def test_bootstrap_uses_events_as_units_and_is_seeded():
    y = np.arange(50, dtype=float)
    a = ev.bootstrap_paired(y, y + 1, y + 3, n_boot=200)
    b = ev.bootstrap_paired(y, y + 1, y + 3, n_boot=200)
    assert a == b
    assert a["mean_mae_improvement"] == pytest.approx(2.0)
    assert a["improvement_ci95"] == [pytest.approx(2.0), pytest.approx(2.0)]


def test_threshold_and_classification_metrics():
    rng = np.random.default_rng(0)
    y = rng.integers(0, 2, 500)
    p = np.clip(y * 0.4 + rng.random(500) * 0.6, 0, 1)
    t = ev.select_threshold(y, p)
    m = ev.classification_metrics(y, p, t)
    assert 0 < m["precision"] <= 1 and 0 < m["recall"] <= 1 and m["pr_auc"] > y.mean()
    assert sum(r["n"] for r in ev.calibration_table(y, p)) == 500


def test_psi_detects_shift():
    rng = np.random.default_rng(1)
    base = rng.normal(size=2000)
    assert ev.psi(base, rng.normal(size=2000)) < 0.05
    assert ev.psi(base, rng.normal(1.5, 1, size=2000)) > 0.2
