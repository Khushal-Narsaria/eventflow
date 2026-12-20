import numpy as np
import pandas as pd

from src import features as F

T = lambda s: pd.Timestamp(s, tz="UTC")  # noqa: E731
NAT = pd.Series([pd.NaT] * 5, dtype="datetime64[ns, UTC]")


def tiny_frames():
    events = pd.DataFrame({
        "event_id": [1, 2, 3], "category": ["WORKSHOP"] * 3, "location_type": ["IN_PERSON"] * 3, "capacity": [10] * 3,
        "starts_at": [T("2026-01-10 10:00"), T("2026-01-20 10:00"), T("2026-01-21 10:00")],
        "ends_at": [T("2026-01-10 12:00"), T("2026-01-20 12:00"), T("2026-01-21 12:00")],
        "registration_open_at": [T("2026-01-01")] * 3, "status": ["COMPLETED"] * 3,
    })
    regs = pd.DataFrame({
        "registration_id": [1, 2, 3, 4, 5],
        "event_id": [1, 1, 2, 2, 3],
        "user_id": [1, 2, 1, 2, 1],
        "registered_at": [T("2026-01-02")] * 2 + [T("2026-01-05"), T("2026-01-19 12:00"), T("2026-01-06")],
        "confirmed_at": [T("2026-01-02")] * 2 + [T("2026-01-05"), T("2026-01-19 12:00"), T("2026-01-06")],
        "waitlisted_at": NAT, "offer_accepted_at": NAT,
        "cancelled_at": NAT, "status": ["CHECKED_IN", "CONFIRMED", "CHECKED_IN", "CHECKED_IN", "CHECKED_IN"],
    })
    checkins = pd.DataFrame({"checkin_id": [1, 2, 3, 4], "registration_id": [1, 3, 4, 5], "event_id": [1, 2, 2, 3],
                             "checked_in_at": [T("2026-01-10 10:00"), T("2026-01-20 10:00"), T("2026-01-20 10:00"),
                                               T("2026-01-21 10:00")]})
    return {"events": events, "registrations": regs, "checkins": checkins}


def test_registrations_after_cutoff_are_not_counted():
    f = F.build_event_features(tiny_frames()).set_index("event_id")
    # Event 2's second registration (Jan 19 12:00) arrives after the 24 h cutoff (Jan 19 10:00).
    assert f.loc[2, "confirmed_as_of"] == 1
    assert f.loc[2, "attended"] == 2  # the target still sees every check-in


def test_history_uses_only_events_ended_before_cutoff():
    f = F.build_event_features(tiny_frames()).set_index("event_id")
    assert f.loc[1, "hist_events_category"] == 0
    assert f.loc[1, "hist_show_rate_all"] == F.PRIOR_SHOW_RATE
    assert f.loc[2, "hist_events_category"] == 1         # event 1 only
    assert f.loc[2, "hist_show_rate_all"] == 0.5         # 1 of 2 confirmed attended
    # Event 3's cutoff (Jan 20 10:00) is before event 2 ends (Jan 20 12:00): event 2 is excluded.
    assert f.loc[3, "hist_events_category"] == 1
    assert f.loc[3, "hist_show_rate_all"] == 0.5


def test_outcome_of_the_forecast_event_never_changes_its_features():
    fr = tiny_frames()
    before = F.build_event_features(fr).set_index("event_id").loc[3]
    fr["checkins"] = fr["checkins"][fr["checkins"]["event_id"] != 3]
    after = F.build_event_features(fr).set_index("event_id").loc[3]
    cols = [c for c in F.EVENT_NUMERIC]
    pd.testing.assert_series_equal(before[cols], after[cols])


def test_status_as_of():
    fr = tiny_frames()
    regs = fr["registrations"].copy()
    regs.loc[0, "cancelled_at"] = T("2026-01-04")
    s = F.status_as_of(regs, T("2026-01-03"))
    assert s.iloc[0] == "CONFIRMED"
    assert F.status_as_of(regs, T("2026-01-04")).iloc[0] == "CANCELLED"
    assert F.status_as_of(regs, T("2026-01-01")).iloc[0] == "NOT_YET_REGISTERED"


def test_user_history_is_prior_only():
    r = F.build_registration_features(tiny_frames()).set_index("registration_id")
    assert r.loc[1, "user_prior_events"] == 0
    assert r.loc[3, "user_prior_events"] == 1   # user 1 attended event 1 before event 2's cutoff
    assert r.loc[5, "user_prior_events"] == 1   # event 2 had not ended at event 3's cutoff
    assert set(F.REG_NUMERIC + F.REG_CATEGORICAL).isdisjoint({"user_id", "email", "display_name"})


def test_chronological_split_is_deterministic_and_keeps_events_together(frames):
    f = F.build_event_features(frames)
    s1, s2 = F.chronological_split(f), F.chronological_split(f.sample(frac=1, random_state=1))
    pd.testing.assert_series_equal(s1.sort_index(), s2.sort_index())
    starts = f.set_index("event_id")["starts_at"]
    assert starts[s1[s1 == "train"].index].max() <= starts[s1[s1 == "validation"].index].min()
    assert starts[s1[s1 == "validation"].index].max() <= starts[s1[s1 == "test"].index].min()
    regs = F.build_registration_features(frames)
    assert regs.groupby("event_id")["event_id"].transform(lambda e: e.map(s1)).groupby(regs["event_id"]).nunique().max() == 1
    assert np.isclose((s1 == "train").mean(), 0.70, atol=0.01)
