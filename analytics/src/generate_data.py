"""Seeded synthetic EventFlow dataset (fictional organizations, events and participants).

Everything here is demonstration data. The generator, seed and assumptions live in the
repository so the dataset is reproducible byte-for-byte:

    python -m src.generate_data --seed 42 --months 18 --out data/raw

Assumptions (also written to manifest.json):
  * 18 months of events (default), 6 fictional organizations, 7 categories.
  * Demand ~ Poisson(capacity x popularity); popularity is log-normal, so some events overflow
    into the waitlist and others stay under capacity.
  * Registrations arrive over a 14-45 day window, skewed towards the event start.
  * Confirmed participants may cancel until 24 hours before the start; waitlisted participants
    may leave the queue. Freed seats are offered FIFO; offers are held for up to 24 hours.
  * Show-up depends on category, venue type, lead time, weekday, exam-season months, a latent
    per-participant reliability (never exported) and an event-level shock (weather, clashes).
  * Check-ins cluster in the 60 minutes around the start time.

Deliberate data-quality issues, so the ETL has something real to do (documented in the EDA):
  * ~4% of events are missing location_type (legacy import).
  * 3 events carry a capacity typo (x100) -- outliers.
  * ~0.5% of check-in rows are exported twice (scanner retry).
  * ~1% of timestamps are written with a +05:30 offset instead of Z (same instant).
  * a few registrations have cancelled_at before registered_at (invalid transition).
  * a few orphan check-ins reference registrations that do not exist.
No names, demographics or other personal attributes are generated.
"""
from __future__ import annotations

import argparse
import hashlib
import heapq
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import pandas as pd

GENERATOR_VERSION = "1.0.0"
CATEGORIES = ["CONFERENCE", "WORKSHOP", "SEMINAR", "MEETUP", "CULTURAL", "SPORTS", "CAREER_FAIR"]
CATEGORY_WEIGHTS = [0.12, 0.26, 0.18, 0.16, 0.10, 0.08, 0.10]
BASE_SHOW = {"CONFERENCE": 0.74, "WORKSHOP": 0.82, "SEMINAR": 0.66, "MEETUP": 0.60,
             "CULTURAL": 0.72, "SPORTS": 0.77, "CAREER_FAIR": 0.69}
START_HOURS = {"CONFERENCE": [9, 10], "WORKSHOP": [10, 14, 16], "SEMINAR": [11, 15, 17], "MEETUP": [18, 19],
               "CULTURAL": [18, 19, 20], "SPORTS": [7, 8, 16], "CAREER_FAIR": [10, 11]}
CAPACITIES = {"CONFERENCE": [150, 200, 300, 400], "WORKSHOP": [25, 30, 40, 60], "SEMINAR": [50, 80, 120],
              "MEETUP": [40, 60, 80], "CULTURAL": [150, 250, 350], "SPORTS": [60, 100, 150], "CAREER_FAIR": [200, 300, 400]}
DURATION_H = {"CONFERENCE": 8, "WORKSHOP": 3, "SEMINAR": 2, "MEETUP": 2, "CULTURAL": 4, "SPORTS": 3, "CAREER_FAIR": 5}
LOCATION_TYPES = ["IN_PERSON", "ONLINE", "HYBRID"]
LOCATION_EFFECT = {"IN_PERSON": 0.0, "ONLINE": -0.65, "HYBRID": -0.25}
OFFER_HOLD = timedelta(hours=24)
CUTOFF = timedelta(hours=24)


def _logit(p: float) -> float:
    return float(np.log(p / (1 - p)))


def _sigmoid(x):
    return 1 / (1 + np.exp(-x))


def simulate_event(rng, ev, users_rel, user_pool):
    """Discrete-event simulation of one event's registration lifecycle. Returns registration rows."""
    start, open_at = ev["starts_at"], ev["registration_open_at"]
    window = (start - timedelta(hours=2) - open_at).total_seconds()
    demand = int(rng.poisson(ev["capacity"] * ev["popularity"]))
    demand = max(1, min(demand, len(user_pool) // 2))
    users = rng.choice(user_pool, size=demand, replace=False)
    arrivals = np.sort(rng.beta(2.0, 1.25, size=demand)) * window

    regs = []
    heap = []  # (time, seq, kind, idx)
    seq = 0
    for i, (u, a) in enumerate(zip(users, arrivals)):
        t = open_at + timedelta(seconds=float(a))
        regs.append({"user_id": int(u), "registered_at": t, "confirmed_at": None, "waitlisted_at": None,
                     "offered_at": None, "offer_accepted_at": None, "cancelled_at": None, "state": "NEW"})
        heapq.heappush(heap, (t, seq, "reg", i)); seq += 1

    confirmed = held = 0
    queue: list[int] = []
    last_offer_time = start - timedelta(hours=2)

    def promote(now):
        nonlocal confirmed, held, seq
        while queue and confirmed + held < ev["capacity"] and now < last_offer_time:
            j = queue.pop(0)
            r = regs[j]
            r["state"], r["offered_at"] = "OFFERED", now
            held += 1
            if rng.random() < 0.72:
                delay = timedelta(hours=float(min(rng.exponential(5.0), 23.5)))
                heapq.heappush(heap, (now + delay, seq, "accept", j))
            else:
                heapq.heappush(heap, (now + OFFER_HOLD, seq, "expire", j))
            seq += 1

    while heap:
        now, _, kind, i = heapq.heappop(heap)
        r = regs[i]
        if kind == "reg":
            lead_days = (start - now).total_seconds() / 86400
            if confirmed + held < ev["capacity"]:
                r["state"], r["confirmed_at"] = "CONFIRMED", now
                confirmed += 1
                p_cancel = 0.06 + 0.004 * min(lead_days, 30)
                latest = start - CUTOFF
            else:
                r["state"], r["waitlisted_at"] = "WAITLISTED", now
                queue.append(i)
                p_cancel = 0.18
                latest = start - timedelta(hours=2)
            if rng.random() < p_cancel and latest > now:
                when = now + (latest - now) * float(rng.beta(1.2, 2.0))
                heapq.heappush(heap, (when, seq, "cancel", i)); seq += 1
        elif kind == "cancel":
            if r["state"] == "CONFIRMED" and now <= start - CUTOFF:
                r["state"], r["cancelled_at"] = "CANCELLED", now
                confirmed -= 1
                promote(now)
            elif r["state"] == "WAITLISTED":
                r["state"], r["cancelled_at"] = "CANCELLED", now
                queue.remove(i)
            elif r["state"] == "OFFERED":  # declines the offer
                r["state"], r["cancelled_at"] = "CANCELLED", now
                held -= 1
                promote(now)
        elif kind == "accept" and r["state"] == "OFFERED":
            r["state"], r["confirmed_at"], r["offer_accepted_at"] = "CONFIRMED", now, now
            held -= 1
            confirmed += 1
        elif kind == "expire" and r["state"] == "OFFERED":
            r["state"] = "EXPIRED"
            held -= 1
            promote(now)
    # Offers still pending at the start time lapse.
    for r in regs:
        if r["state"] == "OFFERED":
            r["state"] = "EXPIRED"

    # Attendance for seats confirmed at the start.
    shock = rng.normal(0, 0.30)
    month = start.month
    season = -0.35 if month in (5, 12) else (0.1 if month in (9, 10) else 0.0)
    weekend = start.weekday() >= 5
    weekend_eff = 0.2 if (weekend and ev["category"] == "SPORTS") else (-0.12 if weekend else 0.0)
    base = _logit(BASE_SHOW[ev["category"]]) + LOCATION_EFFECT[ev["location_type"]] + season + weekend_eff + shock
    for r in regs:
        r["checked_in_at"] = None
        if r["state"] != "CONFIRMED":
            continue
        lead_days = (start - r["registered_at"]).total_seconds() / 86400
        promoted = r["offer_accepted_at"] is not None
        x = base + 3.0 * (users_rel[r["user_id"]] - 0.76) - 0.018 * lead_days + (0.35 if promoted else 0.0)
        if rng.random() < _sigmoid(x):
            minutes = float(np.clip(rng.gamma(2.2, 14.0) - 45.0, -90, 150))
            r["checked_in_at"] = start + timedelta(minutes=minutes)
            r["state"] = "CHECKED_IN"
    return regs


def generate(seed: int = 42, months: int = 18, end: datetime | None = None, n_users: int = 4000):
    rng = np.random.default_rng(seed)
    end = end or datetime(2026, 11, 30, tzinfo=timezone.utc)
    start = end - timedelta(days=int(months * 30.44))
    users_rel = rng.beta(7.0, 2.2, size=n_users + 1)
    user_created = [start - timedelta(days=int(d)) for d in rng.integers(0, 720, size=n_users + 1)]
    user_pool = np.arange(1, n_users + 1)

    n_events = int(months * 36)
    events, registrations = [], []
    reg_id = 0
    for e_id in range(1, n_events + 1):
        cat = rng.choice(CATEGORIES, p=CATEGORY_WEIGHTS)
        day = start + timedelta(days=int(rng.integers(20, (end - start).days)))
        hour = int(rng.choice(START_HOURS[cat]))
        starts_at = day.replace(hour=hour, minute=0, second=0, microsecond=0)
        loc = rng.choice(LOCATION_TYPES, p=[0.72, 0.14, 0.14])
        ev = {
            "event_id": e_id,
            "org_id": int(rng.integers(1, 7)),
            "category": cat,
            "location_type": loc,
            "capacity": int(rng.choice(CAPACITIES[cat])),
            "starts_at": starts_at,
            "ends_at": starts_at + timedelta(hours=DURATION_H[cat]),
            "registration_open_at": starts_at - timedelta(days=int(rng.integers(14, 46))),
            "popularity": float(np.clip(rng.lognormal(np.log(0.9), 0.42), 0.15, 3.0)),
        }
        regs = simulate_event(rng, ev, users_rel, user_pool)
        for r in regs:
            reg_id += 1
            registrations.append({
                "registration_id": reg_id, "event_id": e_id, "user_id": r["user_id"],
                "registered_at": r["registered_at"], "confirmed_at": r["confirmed_at"],
                "waitlisted_at": r["waitlisted_at"], "offer_accepted_at": r["offer_accepted_at"],
                "cancelled_at": r["cancelled_at"], "status": r["state"], "checked_in_at": r["checked_in_at"],
            })
        events.append({k: v for k, v in ev.items() if k != "popularity"} | {"status": "COMPLETED", "timezone": "UTC"})

    ev_df = pd.DataFrame(events)
    reg_df = pd.DataFrame(registrations)
    ci = reg_df.loc[reg_df["checked_in_at"].notna(), ["registration_id", "event_id", "checked_in_at"]].copy()
    ci.insert(0, "checkin_id", np.arange(1, len(ci) + 1))
    reg_df = reg_df.drop(columns=["checked_in_at"])
    users = pd.DataFrame({"user_id": user_pool, "created_at": [user_created[i] for i in user_pool]})

    # ---- deliberate data-quality issues ----
    miss = rng.choice(ev_df.index, size=max(1, int(0.04 * len(ev_df))), replace=False)
    ev_df.loc[miss, "location_type"] = None
    typo = rng.choice(ev_df.index, size=3, replace=False)
    ev_df.loc[typo, "capacity"] = ev_df.loc[typo, "capacity"] * 100
    dup = ci.sample(frac=0.005, random_state=seed).copy()
    dup["checked_in_at"] = dup["checked_in_at"] + pd.Timedelta(seconds=3)
    ci = pd.concat([ci, dup]).sort_values("checkin_id", kind="stable").reset_index(drop=True)
    orphans = pd.DataFrame({"checkin_id": np.arange(10_000_001, 10_000_006), "registration_id": reg_id + np.arange(1, 6),
                            "event_id": 1, "checked_in_at": ev_df.loc[0, "starts_at"]})
    ci = pd.concat([ci, orphans], ignore_index=True)
    cancelled = reg_df.index[reg_df["cancelled_at"].notna()]
    bad = rng.choice(cancelled, size=min(6, len(cancelled)), replace=False)
    reg_df.loc[bad, "cancelled_at"] = reg_df.loc[bad, "registered_at"] - pd.Timedelta(hours=5)
    offset_rows = set(rng.choice(reg_df.index, size=int(0.01 * len(reg_df)), replace=False).tolist())
    return ev_df, reg_df, ci, users, offset_rows


def _iso(v, offset=False):
    if v is None or (isinstance(v, float) and np.isnan(v)) or pd.isna(v):
        return ""
    ts = pd.Timestamp(v).floor("ms")
    if offset:
        return ts.tz_convert("Asia/Kolkata").isoformat()
    return ts.tz_convert("UTC").strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def write(out: Path, seed: int, months: int):
    ev, regs, ci, users, offset_rows = generate(seed=seed, months=months)
    out.mkdir(parents=True, exist_ok=True)
    ts_cols = {"events": ["starts_at", "ends_at", "registration_open_at"],
               "registrations": ["registered_at", "confirmed_at", "waitlisted_at", "offer_accepted_at", "cancelled_at"],
               "checkins": ["checked_in_at"], "users": ["created_at"]}
    frames = {"events": ev, "registrations": regs, "checkins": ci, "users": users}
    hashes = {}
    for name, df in frames.items():
        df = df.copy()
        for c in ts_cols[name]:
            if name == "registrations" and c == "registered_at":
                df[c] = [_iso(v, i in offset_rows) for i, v in zip(df.index, df[c])]
            else:
                df[c] = [_iso(v) for v in df[c]]
        path = out / f"{name}.csv"
        df.to_csv(path, index=False, lineterminator="\n")
        hashes[name] = hashlib.sha256(path.read_bytes()).hexdigest()
    manifest = {
        "generator_version": GENERATOR_VERSION,
        "seed": seed,
        "months": months,
        "data_source": "synthetic",
        "period_end": "2026-11-30T00:00:00Z",
        "rows": {k: int(len(v)) for k, v in frames.items()},
        "sha256": hashes,
        "assumptions": __doc__.split("Assumptions (also written to manifest.json):")[1].split("Deliberate")[0].strip(),
        "injected_issues": [
            "location_type missing for ~4% of events",
            "3 capacity typos (x100)",
            "~0.5% duplicated check-in rows",
            "~1% of registered_at written with +05:30 offset",
            "6 registrations with cancelled_at before registered_at",
            "5 orphan check-ins",
        ],
    }
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    return manifest


def main():
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--seed", type=int, default=42)
    p.add_argument("--months", type=int, default=18, help="12-24 months of history")
    p.add_argument("--out", type=Path, default=Path(__file__).resolve().parents[1] / "data" / "raw")
    a = p.parse_args()
    if not 12 <= a.months <= 24:
        p.error("--months must be between 12 and 24")
    m = write(a.out, a.seed, a.months)
    print(json.dumps(m["rows"]))


if __name__ == "__main__":
    main()
