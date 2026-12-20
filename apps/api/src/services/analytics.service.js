import { computeKpis, encodeId } from '@eventflow/shared';
import { pool } from '../config/db.js';
import * as analytics from '../repositories/analytics.repository.js';
import { query } from '../repositories/base.js';
import { AppError } from '../middleware/errors.js';
import { loadManaged } from './event.service.js';

const n = (v) => Number(v || 0);
const isoDay = (d) => new Date(d).toISOString().slice(0, 10);

export async function eventAnalytics(auth, eventId) {
  const event = await loadManaged(auth, eventId);
  const [counter] = await query(pool, 'SELECT capacity, confirmed_count, held_count FROM capacity_counters WHERE event_id = ?', [eventId]);
  const c = await analytics.eventCounts(pool, eventId);
  const counts = {
    registrations: n(c.registrations),
    confirmed: n(c.confirmed_active),
    checked_in: n(c.checked_in),
    waitlisted: n(c.waitlisted),
    offered: n(c.offered),
    cancelled: n(c.cancelled),
    expired: n(c.expired),
  };
  const kpis = computeKpis({
    capacity: counter.capacity,
    registrations: counts.registrations,
    cancelled: counts.cancelled,
    confirmedActive: counts.confirmed,
    checkedIn: counts.checked_in,
    waitlistedEver: n(c.waitlisted_ever),
    waitlistConverted: n(c.waitlist_converted),
  });

  const bounds = await analytics.activityBounds(pool, eventId);
  const from = isoDay(bounds.first_at || event.registration_open_at);
  const lastActivity = bounds.last_at ? new Date(bounds.last_at) : new Date(event.registration_open_at);
  const to = isoDay(new Date(Math.max(lastActivity.getTime(), Math.min(Date.now(), new Date(event.ends_at).getTime()))));
  const daily = from <= to ? await analytics.dailySeries(pool, eventId, from, to) : [];
  const hourly = await analytics.hourlyCheckins(pool, eventId);

  const eventEnded = new Date(event.ends_at) <= new Date();
  return {
    event_id: encodeId('event', eventId),
    title: event.title,
    status: event.status,
    timezone: event.timezone,
    capacity: counter.capacity,
    occupancy: {
      confirmed: counter.confirmed_count,
      held: counter.held_count,
      seats_left: counter.capacity - counter.confirmed_count - counter.held_count,
      occupancy_pct: counter.capacity ? Math.round((10000 * (counter.confirmed_count + counter.held_count)) / counter.capacity) / 100 : null,
    },
    counts,
    funnel: [
      { stage: 'Registered', count: counts.registrations },
      { stage: 'Confirmed (ever)', count: n(c.confirmed_ever) },
      { stage: 'Checked in', count: counts.checked_in },
    ],
    kpis,
    kpis_final: eventEnded, // attendance & no-show rates are only final after the event ends
    daily: daily.map((d) => ({
      metric_date: d.metric_date,
      registrations: n(d.registrations),
      cancellations: n(d.cancellations),
      checkins: n(d.checkins),
      registrations_7d: n(d.registrations_7d),
      registrations_cumulative: n(d.registrations_cumulative),
    })),
    hourly_checkins: hourly.map((h) => ({ hour: h.hour, checkins: n(h.checkins) })),
    definitions: {
      attendance_rate: 'checked-in / (confirmed + checked-in) registrations',
      capacity_utilization: 'unique check-ins / capacity',
      cancellation_rate: 'cancelled / registrations created (event lifetime)',
      waitlist_conversion: 'waitlisted registrants later confirmed / waitlisted registrants',
      no_show_rate: 'confirmed without check-in / (confirmed + checked-in)',
    },
  };
}

/** Latest stored batch forecast. Forecasts never influence the capacity rule. */
export async function eventForecast(auth, eventId) {
  await loadManaged(auth, eventId);
  const f = await analytics.latestForecast(pool, eventId);
  if (!f) throw new AppError(404, 'NO_FORECAST', 'No forecast has been generated for this event');
  const metrics = f.metrics_json || {};
  return {
    as_of: f.as_of,
    predicted_attendance: f.predicted_count,
    interval: f.lower_bound !== null && f.upper_bound !== null ? [f.lower_bound, f.upper_bound] : null,
    interval_method: metrics.interval_method || null,
    model_version: `${f.model_name}-${f.version}`,
    training_cutoff: f.training_cutoff,
    data_source: f.data_source,
    evaluation: {
      test_mae: metrics.test_mae ?? null,
      baseline_mae: metrics.baseline_mae ?? null,
      test_events: metrics.test_events ?? null,
      train_events: metrics.train_events ?? null,
    },
    limitations: metrics.limitations || 'Model trained on synthetic data; demonstration only. Forecasts are advisory and never change the capacity rule.',
  };
}
