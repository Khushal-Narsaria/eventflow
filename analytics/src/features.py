"""Feature engineering at a fixed forecast cutoff (default: 24 hours before the event starts).

Leakage rules enforced here (and tested in tests/test_features.py):
  * every registration-level input is evaluated "as of" the cutoff (status_as_of);
  * historical show-up rates use only events that had already ENDED at the cutoff;
  * check-ins of the event being forecast are used only as the target.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

DAY = pd.Timedelta(days=1)
PRIOR_SHOW_RATE = 0.70  # used only before any history exists
SHRINK_SEATS = 200      # category rates are shrunk towards the overall rate with this many pseudo-seats

EVENT_NUMERIC = [
    "confirmed_as_of", "waitlisted_as_of", "registrations_as_of", "cancelled_as_of", "regs_last_7d",
    "registration_velocity_7d", "median_lead_days", "capacity", "fill_ratio", "days_open", "start_hour",
    "is_weekend", "hist_show_rate_category", "hist_show_rate_all", "hist_events_category", "expected_from_history",
]
EVENT_CATEGORICAL = ["category", "location_type", "day_of_week"]
REG_NUMERIC = ["lead_days", "promoted_from_waitlist", "user_prior_events", "user_prior_show_rate", "fill_ratio",
               "start_hour", "is_weekend", "hist_show_rate_category"]
REG_CATEGORICAL = ["category", "location_type"]


def status_as_of(regs: pd.DataFrame, t) -> pd.Series:
    """Registration status known at time t (scalar or per-row Series)."""
    t = pd.Series(t, index=regs.index) if not np.isscalar(t) and not isinstance(t, pd.Timestamp) else t
    s = pd.Series("NOT_YET_REGISTERED", index=regs.index, dtype=object)
    registered = regs["registered_at"] <= t
    s[registered] = "REQUESTED"
    s[registered & (regs["waitlisted_at"] <= t)] = "WAITLISTED"
    s[registered & (regs["confirmed_at"] <= t)] = "CONFIRMED"
    s[registered & (regs["cancelled_at"] <= t)] = "CANCELLED"
    return s


def event_outcomes(frames: dict[str, pd.DataFrame]) -> pd.DataFrame:
    """Realized outcome per event: seats confirmed at the start and unique check-ins."""
    ev, regs, ci = frames["events"], frames["registrations"], frames["checkins"]
    r = regs.merge(ev[["event_id", "starts_at"]], on="event_id")
    r["confirmed_at_start"] = status_as_of(r, r["starts_at"]) == "CONFIRMED"
    conf = r.groupby("event_id")["confirmed_at_start"].sum()
    att = ci.groupby("event_id")["registration_id"].nunique()
    out = ev[["event_id", "category", "ends_at", "starts_at", "capacity"]].set_index("event_id")
    out["confirmed_at_start"] = conf.reindex(out.index).fillna(0).astype(int)
    out["attended"] = att.reindex(out.index).fillna(0).astype(int)
    return out.reset_index()


def _expanding_rate(ends: np.ndarray, conf: np.ndarray, att: np.ndarray, at: np.ndarray):
    order = np.argsort(ends, kind="stable")
    ends, conf, att = ends[order], np.cumsum(conf[order]), np.cumsum(att[order])
    idx = np.searchsorted(ends, at, side="right")  # events that ended at or before `at`
    n = idx.astype(int)
    c = np.where(n > 0, conf[np.maximum(n - 1, 0)], 0)
    a = np.where(n > 0, att[np.maximum(n - 1, 0)], 0)
    return a, c, n


def historical_rates(targets: pd.DataFrame, history: pd.DataFrame) -> pd.DataFrame:
    """Show-up rates from earlier completed events only (ends_at <= target as_of)."""
    out = pd.DataFrame(index=targets.index)
    at = targets["as_of"].to_numpy(dtype="datetime64[ns]")
    h_end = history["ends_at"].to_numpy(dtype="datetime64[ns]")
    a, c, _ = _expanding_rate(h_end, history["confirmed_at_start"].to_numpy(), history["attended"].to_numpy(), at)
    overall = np.where(c > 0, a / np.maximum(c, 1), PRIOR_SHOW_RATE)
    out["hist_show_rate_all"] = overall
    cat_rate = np.empty(len(targets))
    cat_n = np.zeros(len(targets), dtype=int)
    for cat, idx in targets.groupby("category").indices.items():
        h = history[history["category"] == cat]
        ca, cc, cn = _expanding_rate(h["ends_at"].to_numpy(dtype="datetime64[ns]"), h["confirmed_at_start"].to_numpy(),
                                     h["attended"].to_numpy(), at[idx])
        cat_rate[idx] = (ca + SHRINK_SEATS * overall[idx]) / (cc + SHRINK_SEATS)
        cat_n[idx] = cn
    out["hist_show_rate_category"] = cat_rate
    out["hist_events_category"] = cat_n
    return out


def build_event_features(frames: dict[str, pd.DataFrame], history: pd.DataFrame | None = None,
                         cutoff_hours: int = 24, as_of=None) -> pd.DataFrame:
    """One row per event with features known at `as_of` (default: starts_at - cutoff_hours).

    `history` holds realized outcomes used for historical rates; defaults to these same events
    (each event only sees events that ended before its own cutoff).
    """
    ev = frames["events"].copy()
    ev["as_of"] = ev["starts_at"] - pd.Timedelta(hours=cutoff_hours) if as_of is None else pd.Timestamp(as_of)
    regs = frames["registrations"].merge(ev[["event_id", "as_of", "starts_at"]], on="event_id")
    st = status_as_of(regs, regs["as_of"])
    regs = regs.assign(
        status_as_of=st,
        lead_days=(regs["starts_at"] - regs["registered_at"]).dt.total_seconds() / 86400,
        recent=(regs["registered_at"] > regs["as_of"] - 7 * DAY) & (regs["registered_at"] <= regs["as_of"]),
    )
    g = regs.groupby("event_id")
    agg = pd.DataFrame({
        "confirmed_as_of": g["status_as_of"].apply(lambda s: int((s == "CONFIRMED").sum())),
        "waitlisted_as_of": g["status_as_of"].apply(lambda s: int((s == "WAITLISTED").sum())),
        "cancelled_as_of": g["status_as_of"].apply(lambda s: int((s == "CANCELLED").sum())),
        "registrations_as_of": g["status_as_of"].apply(lambda s: int((s != "NOT_YET_REGISTERED").sum())),
        "regs_last_7d": g["recent"].sum().astype(int),
    })
    conf = regs[regs["status_as_of"] == "CONFIRMED"]
    agg["median_lead_days"] = conf.groupby("event_id")["lead_days"].median()
    f = ev.merge(agg, left_on="event_id", right_index=True, how="left")
    for c in ("confirmed_as_of", "waitlisted_as_of", "cancelled_as_of", "registrations_as_of", "regs_last_7d"):
        f[c] = f[c].fillna(0).astype(int)
    f["registration_velocity_7d"] = f["regs_last_7d"] / 7.0
    f["fill_ratio"] = f["confirmed_as_of"] / f["capacity"]
    f["days_open"] = ((f["as_of"] - f["registration_open_at"]).dt.total_seconds() / 86400).clip(lower=0)
    f["days_until_event"] = (f["starts_at"] - f["as_of"]).dt.total_seconds() / 86400  # descriptive; fixed at the cutoff
    f["day_of_week"] = f["starts_at"].dt.day_name()
    f["start_hour"] = f["starts_at"].dt.hour
    f["is_weekend"] = (f["starts_at"].dt.dayofweek >= 5).astype(int)
    hist = event_outcomes(frames) if history is None else history
    f = f.join(historical_rates(f[["category", "as_of"]], hist))
    f["expected_from_history"] = f["confirmed_as_of"] * f["hist_show_rate_category"]
    # Target: unique check-ins (only available for events that already happened).
    att = frames["checkins"].groupby("event_id")["registration_id"].nunique()
    f["attended"] = f["event_id"].map(att).fillna(0).astype(int)
    return f.sort_values(["starts_at", "event_id"]).reset_index(drop=True)


def build_registration_features(frames: dict[str, pd.DataFrame], cutoff_hours: int = 24) -> pd.DataFrame:
    """Task B rows: registrations confirmed at the cutoff; label = no-show. No personal attributes."""
    ev = frames["events"].copy()
    ev["as_of"] = ev["starts_at"] - pd.Timedelta(hours=cutoff_hours)
    r = frames["registrations"].merge(
        ev[["event_id", "as_of", "starts_at", "ends_at", "category", "location_type", "capacity"]], on="event_id")
    r = r[status_as_of(r, r["as_of"]) == "CONFIRMED"].copy()
    attended = set(frames["checkins"]["registration_id"])
    r["no_show"] = (~r["registration_id"].isin(attended)).astype(int)
    r["lead_days"] = (r["starts_at"] - r["registered_at"]).dt.total_seconds() / 86400
    r["promoted_from_waitlist"] = (r["offer_accepted_at"].notna() & (r["offer_accepted_at"] <= r["as_of"])).astype(int)
    r["start_hour"] = r["starts_at"].dt.hour
    r["is_weekend"] = (r["starts_at"].dt.dayofweek >= 5).astype(int)
    fill = r.groupby("event_id")["registration_id"].transform("count") / r["capacity"]
    r["fill_ratio"] = fill

    # Participant history from earlier completed events only.
    hist = r[["user_id", "ends_at", "no_show"]].sort_values("ends_at").copy()
    hist["att"] = 1 - hist["no_show"]
    hist["cum_events"] = hist.groupby("user_id").cumcount() + 1
    hist["cum_att"] = hist.groupby("user_id")["att"].cumsum()
    q = r[["registration_id", "user_id", "as_of"]].sort_values("as_of")
    m = pd.merge_asof(q, hist[["user_id", "ends_at", "cum_events", "cum_att"]], left_on="as_of", right_on="ends_at",
                      by="user_id", direction="backward", allow_exact_matches=True)
    m = m.set_index("registration_id")
    r["user_prior_events"] = r["registration_id"].map(m["cum_events"]).fillna(0).astype(int)
    prior_att = r["registration_id"].map(m["cum_att"]).fillna(0)
    rates = historical_rates(r[["category", "as_of"]], event_outcomes(frames))
    r["hist_show_rate_category"] = rates["hist_show_rate_category"]
    r["user_prior_show_rate"] = (prior_att + 2 * r["hist_show_rate_category"]) / (r["user_prior_events"] + 2)
    return r.sort_values(["starts_at", "event_id", "registration_id"]).reset_index(drop=True)


def chronological_split(events: pd.DataFrame, fractions=(0.70, 0.15, 0.15)) -> pd.Series:
    """Deterministic split by event start time; newer events are held out. Returns event_id -> split."""
    order = events.sort_values(["starts_at", "event_id"])["event_id"].to_numpy()
    n = len(order)
    n_train = int(round(fractions[0] * n))
    n_val = int(round(fractions[1] * n))
    labels = np.array(["train"] * n_train + ["validation"] * n_val + ["test"] * (n - n_train - n_val))
    return pd.Series(labels, index=order, name="split")
