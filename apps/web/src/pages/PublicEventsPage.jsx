import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useInfiniteQuery } from '@tanstack/react-query';
import { EVENT_CATEGORIES } from '@eventflow/shared';
import { eventsApi } from '../api/endpoints.js';
import { Loading, ErrorState, Empty } from '../components/QueryState.jsx';
import { PageHeader } from '../components/ui.jsx';
import { formatInZone, CATEGORY_LABELS } from '../components/format.js';

function Availability({ event }) {
  const a = event.availability;
  if (!a) return null;
  if (a.seats_left > 0)
    return <span className="text-sm font-medium text-emerald-700">{a.seats_left} of {event.capacity} seats left</span>;
  return <span className="text-sm font-medium text-amber-700">Full · {a.waitlist} on waitlist</span>;
}

function EligibilityHint({ eligibility }) {
  if (!eligibility) return null;
  return eligibility.eligible ? (
    <span className="text-xs text-slate-500">Registration open</span>
  ) : (
    <span className="text-xs text-rose-700">{eligibility.message}</span>
  );
}

export function PublicEventsPage() {
  const [form, setForm] = useState({ q: '', category: '', from: '', to: '' });
  const [filters, setFilters] = useState(form);
  const params = {
    q: filters.q || undefined,
    category: filters.category || undefined,
    from: filters.from ? new Date(`${filters.from}T00:00:00`).toISOString() : undefined,
    to: filters.to ? new Date(`${filters.to}T23:59:59`).toISOString() : undefined,
    limit: 12,
  };
  const query = useInfiniteQuery({
    queryKey: ['events', 'public', params],
    queryFn: ({ pageParam }) => eventsApi.list({ ...params, cursor: pageParam }),
    initialPageParam: undefined,
    getNextPageParam: (last) => last.next_cursor || undefined,
  });
  const events = query.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <div>
      <div className="event-intro"><PageHeader title="Upcoming events" subtitle="Filter by date or category, then check how many seats are left." /></div>
      <form
        className="card mb-6 grid gap-3 p-4 sm:grid-cols-5"
        onSubmit={(e) => {
          e.preventDefault();
          setFilters(form);
        }}
        role="search"
      >
        <div className="sm:col-span-2">
          <label htmlFor="q" className="label">Search</label>
          <input id="q" className="input" placeholder="Title or venue" value={form.q} onChange={(e) => setForm({ ...form, q: e.target.value })} />
        </div>
        <div>
          <label htmlFor="category" className="label">Category</label>
          <select id="category" className="input" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
            <option value="">All</option>
            {EVENT_CATEGORIES.map((c) => (
              <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="from" className="label">From</label>
          <input id="from" type="date" className="input" value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })} />
        </div>
        <div>
          <label htmlFor="to" className="label">To</label>
          <input id="to" type="date" className="input" value={form.to} onChange={(e) => setForm({ ...form, to: e.target.value })} />
        </div>
        <div className="flex gap-2 sm:col-span-5">
          <button type="submit" className="btn-primary">Apply filters</button>
          <button
            type="button"
            className="btn-ghost"
            onClick={() => {
              const empty = { q: '', category: '', from: '', to: '' };
              setForm(empty);
              setFilters(empty);
            }}
          >
            Reset
          </button>
        </div>
      </form>

      {query.isPending ? (
        <Loading label="Loading events" />
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => query.refetch()} />
      ) : events.length === 0 ? (
        <Empty title="No events match these filters">Try a different category or date range.</Empty>
      ) : (
        <>
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {events.map((e) => (
              <li key={e.id} className="event-card card flex flex-col p-5">
                <span className="text-xs font-semibold uppercase tracking-wide text-brand-700">{CATEGORY_LABELS[e.category]}</span>
                <h2 className="mt-1 text-lg font-semibold">
                  <Link to={`/events/${e.id}`} className="hover:underline">{e.title}</Link>
                </h2>
                <time className="event-date" dateTime={e.starts_at}>{formatInZone(e.starts_at, e.timezone)}</time>
                <p className="text-sm text-slate-500">{e.location || e.location_type.replace('_', ' ').toLowerCase()}</p>
                <p className="mt-1 text-xs text-slate-600">{e.org_name}</p>
                <div className="mt-auto flex items-end justify-between pt-4">
                  <div className="flex flex-col">
                    <Availability event={e} />
                    <EligibilityHint eligibility={e.eligibility} />
                  </div>
                  <Link to={`/events/${e.id}`} className="btn-secondary">Details</Link>
                </div>
              </li>
            ))}
          </ul>
          {query.hasNextPage && (
            <div className="mt-6 text-center">
              <button type="button" className="btn-secondary" onClick={() => query.fetchNextPage()} disabled={query.isFetchingNextPage}>
                {query.isFetchingNextPage ? 'Loading…' : 'Load more'}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
