// Dates are stored in UTC and rendered in the event's own time zone.
export function formatInZone(iso, timeZone = 'UTC', opts = {}) {
  if (!iso) return '—';
  return new Intl.DateTimeFormat(undefined, {
    timeZone,
    dateStyle: 'medium',
    timeStyle: 'short',
    ...opts,
  }).format(new Date(iso));
}

export function formatRange(startIso, endIso, timeZone) {
  const start = formatInZone(startIso, timeZone);
  const end = formatInZone(endIso, timeZone, { dateStyle: undefined, timeStyle: 'short' });
  return `${start} – ${end} (${timeZone})`;
}

export const pct = (v) => (v === null || v === undefined ? '—' : `${(v * 100).toFixed(1)}%`);

/** Offset (ms) of a time zone at a given instant. */
function zoneOffset(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(date);
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - date.getTime();
}

/** "2027-01-10T09:30" wall time in `timeZone` -> UTC ISO string. */
export function zonedLocalToUtcIso(local, timeZone) {
  if (!local) return null;
  const [d, t] = local.split('T');
  const [y, m, day] = d.split('-').map(Number);
  const [hh, mm] = t.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, day, hh, mm);
  let ts = guess - zoneOffset(new Date(guess), timeZone);
  ts = guess - zoneOffset(new Date(ts), timeZone); // second pass handles DST boundaries
  return new Date(ts).toISOString();
}

/** UTC ISO -> "YYYY-MM-DDTHH:mm" wall time in `timeZone` for datetime-local inputs. */
export function utcIsoToZonedLocal(iso, timeZone) {
  if (!iso) return '';
  const date = new Date(iso);
  const shifted = new Date(date.getTime() + zoneOffset(date, timeZone));
  return shifted.toISOString().slice(0, 16);
}

export const CATEGORY_LABELS = {
  CONFERENCE: 'Conference',
  WORKSHOP: 'Workshop',
  SEMINAR: 'Seminar',
  MEETUP: 'Meetup',
  CULTURAL: 'Cultural',
  SPORTS: 'Sports',
  CAREER_FAIR: 'Career fair',
};
