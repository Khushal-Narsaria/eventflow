"""ETL: extract (documented CSV or MySQL snapshot) -> validate -> clean -> transform -> load.

    python -m src.etl --source csv            # data/raw/*.csv from generate_data.py
    python -m src.etl --source mysql          # read-only snapshot of the EventFlow database

Both sources are mapped to one canonical schema so features and models never depend on where
the data came from:

  events:        event_id, org_id, category, location_type, capacity, starts_at, ends_at,
                 registration_open_at, status
  registrations: registration_id, event_id, user_id, registered_at, confirmed_at, waitlisted_at,
                 offer_accepted_at, cancelled_at, status
  checkins:      checkin_id, registration_id, event_id, checked_in_at

All timestamps are converted to timezone-aware UTC. Outputs go to data/processed/ (derived
tables are kept separate from raw inputs) together with a manifest holding the dataset version
and forecast cutoff.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
RAW_DIR = ROOT / "data" / "raw"
PROCESSED_DIR = ROOT / "data" / "processed"
REPORTS_DIR = ROOT / "reports"
CUTOFF_HOURS = 24

SCHEMA = {
    "events": ["event_id", "org_id", "category", "location_type", "capacity", "starts_at", "ends_at",
               "registration_open_at", "status"],
    "registrations": ["registration_id", "event_id", "user_id", "registered_at", "confirmed_at", "waitlisted_at",
                      "offer_accepted_at", "cancelled_at", "status"],
    "checkins": ["checkin_id", "registration_id", "event_id", "checked_in_at"],
}
TIMESTAMPS = {
    "events": ["starts_at", "ends_at", "registration_open_at"],
    "registrations": ["registered_at", "confirmed_at", "waitlisted_at", "offer_accepted_at", "cancelled_at"],
    "checkins": ["checked_in_at"],
}
CATEGORIES = {"CONFERENCE", "WORKSHOP", "SEMINAR", "MEETUP", "CULTURAL", "SPORTS", "CAREER_FAIR"}
LOCATION_TYPES = {"IN_PERSON", "ONLINE", "HYBRID"}
REG_STATUSES = {"REQUESTED", "CONFIRMED", "WAITLISTED", "OFFERED", "EXPIRED", "CANCELLED", "CHECKED_IN"}
CAPACITY_OUTLIER = 2000  # no fictional venue in this project seats more; larger values are entry errors


class SchemaError(ValueError):
    pass


# ----------------------------------------------------------------------------- extract
def load_csv(raw_dir: Path = RAW_DIR) -> dict[str, pd.DataFrame]:
    frames = {}
    for name in SCHEMA:
        path = Path(raw_dir) / f"{name}.csv"
        if not path.exists():
            raise FileNotFoundError(f"{path} not found; run `python -m src.generate_data` first")
        frames[name] = pd.read_csv(path, dtype={"location_type": "string", "category": "string", "status": "string"})
    return frames


def mysql_settings(env_file: Path | None = None) -> dict:
    """Reads DATABASE_* from the environment, falling back to the repository .env file."""
    values = {}
    env_file = env_file or ROOT.parent / ".env"
    if env_file.exists():
        for line in env_file.read_text().splitlines():
            if "=" in line and not line.lstrip().startswith("#"):
                k, v = line.split("=", 1)
                values[k.strip()] = v.strip()
    values.update({k: v for k, v in os.environ.items() if k.startswith("DATABASE_")})
    return {
        "host": values.get("DATABASE_HOST", "127.0.0.1"),
        "port": int(values.get("DATABASE_PORT", 3306)),
        "user": values.get("DATABASE_USER", "eventflow"),
        "password": values.get("DATABASE_PASSWORD", ""),
        "database": values.get("DATABASE_NAME", "eventflow"),
    }


MYSQL_QUERIES = {
    "events": """
        SELECT id AS event_id, org_id, category, location_type, capacity, starts_at, ends_at,
               registration_open_at, status
          FROM events WHERE status <> 'DRAFT'""",
    "registrations": """
        SELECT r.id AS registration_id, r.event_id, r.user_id, r.created_at AS registered_at,
               MIN(CASE WHEN h.new_status = 'CONFIRMED' THEN h.occurred_at END) AS confirmed_at,
               MIN(CASE WHEN h.new_status = 'WAITLISTED' THEN h.occurred_at END) AS waitlisted_at,
               MIN(CASE WHEN h.old_status = 'OFFERED' AND h.new_status = 'CONFIRMED' THEN h.occurred_at END)
                 AS offer_accepted_at,
               r.cancelled_at, r.status
          FROM registrations r
          JOIN events e ON e.id = r.event_id AND e.status <> 'DRAFT'
          LEFT JOIN registration_history h ON h.registration_id = r.id
         GROUP BY r.id""",
    "checkins": """
        SELECT c.id AS checkin_id, c.registration_id, r.event_id, c.checked_in_at
          FROM checkins c JOIN registrations r ON r.id = c.registration_id""",
}


def load_mysql(settings: dict | None = None) -> dict[str, pd.DataFrame]:
    """Read-only snapshot in one REPEATABLE READ transaction (DATETIME columns are stored in UTC)."""
    import pymysql

    conn = pymysql.connect(**(settings or mysql_settings()), cursorclass=pymysql.cursors.DictCursor,
                           read_timeout=60)
    try:
        with conn.cursor() as cur:
            cur.execute("SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ")
            cur.execute("START TRANSACTION READ ONLY")
            frames = {}
            for name, sql in MYSQL_QUERIES.items():
                cur.execute(sql)
                frames[name] = pd.DataFrame(cur.fetchall(), columns=SCHEMA[name])
            cur.execute("COMMIT")
    finally:
        conn.close()
    for name, cols in TIMESTAMPS.items():  # naive UTC from MySQL -> aware UTC
        for c in cols:
            frames[name][c] = pd.to_datetime(frames[name][c]).dt.tz_localize("UTC")
    return frames


# ----------------------------------------------------------------------------- validate
def validate(frames: dict[str, pd.DataFrame]) -> dict[str, pd.DataFrame]:
    """Checks required columns and converts every timestamp to aware UTC (any offset accepted)."""
    out = {}
    for name, cols in SCHEMA.items():
        df = frames[name]
        missing = [c for c in cols if c not in df.columns]
        if missing:
            raise SchemaError(f"{name}: missing columns {missing}")
        df = df[cols].copy()
        for c in TIMESTAMPS[name]:
            df[c] = pd.to_datetime(df[c], utc=True, format="ISO8601")
        out[name] = df
    ev = out["events"]
    if ev["event_id"].duplicated().any():
        raise SchemaError("events: duplicate event_id")
    unknown = set(ev["category"].dropna()) - CATEGORIES
    if unknown:
        raise SchemaError(f"events: unknown categories {sorted(unknown)}")
    if (ev["capacity"] <= 0).any():
        raise SchemaError("events: capacity must be positive")
    bad_status = set(out["registrations"]["status"].dropna()) - REG_STATUSES
    if bad_status:
        raise SchemaError(f"registrations: unknown statuses {sorted(bad_status)}")
    for name in ("events", "registrations"):
        for c in ("event_id", "registration_id", "user_id", "org_id", "capacity"):
            if c in out[name]:
                out[name][c] = out[name][c].astype("int64")
    return out


# ----------------------------------------------------------------------------- clean
def clean(frames: dict[str, pd.DataFrame]) -> tuple[dict[str, pd.DataFrame], dict]:
    ev, regs, ci = (frames[k].copy() for k in ("events", "registrations", "checkins"))
    q: dict[str, int | float] = {}

    # Missing values: unknown venue type kept as its own level rather than imputed.
    q["events_missing_location_type"] = int(ev["location_type"].isna().sum())
    ev["location_type"] = ev["location_type"].fillna("UNKNOWN").astype(str)
    # Outliers: implausible capacities are flagged (excluded from modeling, kept for audit).
    ev["capacity_suspect"] = ev["capacity"] > CAPACITY_OUTLIER
    q["events_capacity_suspect"] = int(ev["capacity_suspect"].sum())

    # Duplicates.
    n = len(regs)
    regs = regs.drop_duplicates("registration_id")
    q["registrations_duplicates_removed"] = n - len(regs)
    n = len(ci)
    ci = ci.sort_values(["registration_id", "checked_in_at"]).drop_duplicates("registration_id", keep="first")
    q["checkins_duplicates_removed"] = n - len(ci)

    # Referential integrity.
    n = len(regs)
    regs = regs[regs["event_id"].isin(ev["event_id"])]
    q["registrations_orphans_removed"] = n - len(regs)
    n = len(ci)
    ci = ci[ci["registration_id"].isin(regs["registration_id"])]
    ci = ci.drop(columns="event_id").merge(regs[["registration_id", "event_id"]], on="registration_id")
    q["checkins_orphans_removed"] = n - len(ci)

    # Valid state transitions (timestamps must follow the lifecycle order).
    invalid = (
        (regs["cancelled_at"].notna() & (regs["cancelled_at"] < regs["registered_at"]))
        | (regs["confirmed_at"].notna() & (regs["confirmed_at"] < regs["registered_at"]))
        | (regs["offer_accepted_at"].notna() & regs["waitlisted_at"].isna())
        | ((regs["status"] == "CHECKED_IN") & regs["confirmed_at"].isna())
    )
    q["registrations_invalid_transitions_removed"] = int(invalid.sum())
    regs = regs[~invalid]
    n = len(ci)
    ok = ci.merge(regs[["registration_id", "confirmed_at", "cancelled_at"]], on="registration_id")
    ok = ok[ok["confirmed_at"].notna() & ok["cancelled_at"].isna()]
    ci = ci[ci["registration_id"].isin(ok["registration_id"])]
    q["checkins_invalid_removed"] = n - len(ci)

    for k in ("events", "registrations", "checkins"):
        q[f"{k}_rows"] = int(len({"events": ev, "registrations": regs, "checkins": ci}[k]))
    return {"events": ev.reset_index(drop=True), "registrations": regs.reset_index(drop=True),
            "checkins": ci[SCHEMA["checkins"]].reset_index(drop=True)}, q


# ----------------------------------------------------------------------------- transform
def event_day_aggregates(frames: dict[str, pd.DataFrame]) -> pd.DataFrame:
    """One row per event per calendar day from registration open to event day, gaps filled with 0."""
    ev, regs, ci = frames["events"], frames["registrations"], frames["checkins"]
    parts = [
        regs.assign(metric_date=regs["registered_at"].dt.floor("D"), registrations=1)[["event_id", "metric_date", "registrations"]],
        regs[regs["cancelled_at"].notna()].assign(metric_date=lambda d: d["cancelled_at"].dt.floor("D"), cancellations=1)[
            ["event_id", "metric_date", "cancellations"]],
        ci.assign(metric_date=ci["checked_in_at"].dt.floor("D"), checkins=1)[["event_id", "metric_date", "checkins"]],
    ]
    long = pd.concat(parts).fillna(0).groupby(["event_id", "metric_date"]).sum().reset_index()
    rows = []
    for e in ev.itertuples():
        days = pd.date_range(e.registration_open_at.floor("D"), e.ends_at.floor("D"), freq="D")
        rows.append(pd.DataFrame({"event_id": e.event_id, "metric_date": days}))
    cal = pd.concat(rows, ignore_index=True)
    out = cal.merge(long, on=["event_id", "metric_date"], how="left").fillna(0)
    for c in ("registrations", "cancellations", "checkins"):
        out[c] = out[c].astype(int)
    out["registrations_7d"] = out.groupby("event_id")["registrations"].transform(lambda s: s.rolling(7, min_periods=1).sum()).astype(int)
    return out


def registration_level(frames: dict[str, pd.DataFrame], cutoff_hours: int = CUTOFF_HOURS) -> pd.DataFrame:
    """Registration-level table with lead time and the state known at the forecast cutoff."""
    from .features import status_as_of

    ev = frames["events"][["event_id", "category", "location_type", "starts_at"]]
    r = frames["registrations"].merge(ev, on="event_id")
    r = r.merge(frames["checkins"][["registration_id", "checked_in_at"]], on="registration_id", how="left")
    r["lead_days"] = (r["starts_at"] - r["registered_at"]).dt.total_seconds() / 86400
    r["registration_status_as_of"] = status_as_of(r, r["starts_at"] - pd.Timedelta(hours=cutoff_hours))
    return r


def dataset_version(frames: dict[str, pd.DataFrame]) -> str:
    h = hashlib.sha256()
    for name in SCHEMA:
        h.update(pd.util.hash_pandas_object(frames[name], index=False).values.tobytes())
    return h.hexdigest()[:12]


def run(source: str = "csv", raw_dir: Path = RAW_DIR, out_dir: Path = PROCESSED_DIR) -> tuple[dict, dict]:
    raw = load_csv(raw_dir) if source == "csv" else load_mysql()
    frames, quality = clean(validate(raw))
    out_dir.mkdir(parents=True, exist_ok=True)
    for name, df in frames.items():
        df.to_csv(out_dir / f"{name}.csv", index=False)
    event_day_aggregates(frames).to_csv(out_dir / "event_daily_metrics.csv", index=False)
    registration_level(frames).to_csv(out_dir / "registration_level.csv", index=False)
    source_manifest = {}
    if source == "csv" and (Path(raw_dir) / "manifest.json").exists():
        source_manifest = json.loads((Path(raw_dir) / "manifest.json").read_text())
    manifest = {
        "dataset_version": dataset_version(frames),
        "source": source,
        "data_source": source_manifest.get("data_source", "live" if source == "mysql" else "csv"),
        "generator_seed": source_manifest.get("seed"),
        "cutoff_hours": CUTOFF_HOURS,
        "extracted_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "max_event_end": frames["events"]["ends_at"].max().isoformat(),
        "quality": quality,
    }
    (out_dir / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    REPORTS_DIR.mkdir(exist_ok=True)
    if source == "csv":
        (REPORTS_DIR / "data_quality.json").write_text(json.dumps(
            {k: manifest[k] for k in ("dataset_version", "data_source", "generator_seed", "cutoff_hours", "quality")},
            indent=2) + "\n")
    return frames, manifest


def load_processed(processed_dir: Path = PROCESSED_DIR) -> tuple[dict[str, pd.DataFrame], dict]:
    """Loads cleaned tables (running the CSV ETL first if needed)."""
    if not (processed_dir / "manifest.json").exists():
        return run("csv", out_dir=processed_dir)
    frames = {}
    for name in SCHEMA:
        df = pd.read_csv(processed_dir / f"{name}.csv")
        for c in TIMESTAMPS[name]:
            df[c] = pd.to_datetime(df[c], utc=True, format="ISO8601")
        frames[name] = df
    frames["events"]["location_type"] = frames["events"]["location_type"].astype(str)
    return frames, json.loads((processed_dir / "manifest.json").read_text())


def main():
    p = argparse.ArgumentParser(description="EventFlow ETL")
    p.add_argument("--source", choices=["csv", "mysql"], default="csv")
    p.add_argument("--raw", type=Path, default=RAW_DIR)
    p.add_argument("--out", type=Path, default=None)
    a = p.parse_args()
    out = a.out or (PROCESSED_DIR if a.source == "csv" else ROOT / "data" / "processed_live")
    _, manifest = run(a.source, a.raw, out)
    print(json.dumps(manifest, indent=2))


if __name__ == "__main__":
    np.seterr(all="ignore")
    main()
