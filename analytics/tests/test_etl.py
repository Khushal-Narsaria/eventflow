import hashlib

import pandas as pd
import pytest

from src import etl, generate_data


def test_generator_is_deterministic(tmp_path, raw_dir):
    generate_data.write(tmp_path, seed=42, months=12)
    for name in ("events", "registrations", "checkins", "users"):
        a = hashlib.sha256((tmp_path / f"{name}.csv").read_bytes()).hexdigest()
        b = hashlib.sha256((raw_dir / f"{name}.csv").read_bytes()).hexdigest()
        assert a == b, name


def test_generator_rejects_out_of_range_history(monkeypatch):
    monkeypatch.setattr("sys.argv", ["generate_data", "--months", "6"])
    with pytest.raises(SystemExit):
        generate_data.main()


def test_schema_validation_rejects_missing_columns(raw_dir):
    raw = etl.load_csv(raw_dir)
    raw["events"] = raw["events"].drop(columns=["capacity"])
    with pytest.raises(etl.SchemaError):
        etl.validate(raw)


def test_timestamps_are_utc_and_offsets_normalized(raw_dir, frames):
    regs = frames["registrations"]
    assert str(regs["registered_at"].dt.tz) == "UTC"
    raw = pd.read_csv(raw_dir / "registrations.csv")
    offset_row = raw[raw["registered_at"].str.contains(r"\+05:30", na=False)].iloc[0]
    parsed = regs.set_index("registration_id").loc[offset_row["registration_id"], "registered_at"]
    assert parsed == pd.Timestamp(offset_row["registered_at"]).tz_convert("UTC")


def test_cleaning_removes_injected_issues(frames):
    q = frames["_quality"]
    assert q["checkins_orphans_removed"] == 5
    assert q["registrations_invalid_transitions_removed"] == 6
    assert q["checkins_duplicates_removed"] > 0
    assert q["events_capacity_suspect"] == 3
    ci, regs = frames["checkins"], frames["registrations"]
    assert ci["registration_id"].is_unique
    assert ci["registration_id"].isin(regs["registration_id"]).all()
    assert not (regs["cancelled_at"] < regs["registered_at"]).any()
    assert "UNKNOWN" in set(frames["events"]["location_type"])
    assert not frames["events"]["location_type"].isna().any()


def test_event_day_aggregates_fill_missing_days(frames):
    daily = etl.event_day_aggregates(frames)
    for _, g in daily.groupby("event_id"):
        days = g["metric_date"].sort_values()
        assert (days.diff().dropna() == pd.Timedelta(days=1)).all()
    assert daily["registrations"].sum() == len(frames["registrations"])
    first = daily.groupby("event_id").head(7)
    assert (first["registrations_7d"] >= first["registrations"]).all()
