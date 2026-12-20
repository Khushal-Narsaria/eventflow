import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { eventsApi } from '../api/endpoints.js';
import { useAuth } from '../auth/AuthProvider.jsx';
import { QueryState } from '../components/QueryState.jsx';
import { PageHeader, StatusBadge, StatCard } from '../components/ui.jsx';
import { formatInZone } from '../components/format.js';

export function OrganizerDashboardPage() {
  const auth = useAuth();
  const q = useQuery({ queryKey: ['events', 'managed'], queryFn: eventsApi.managed, refetchInterval: 30_000 });
  return (
    <div>
      <PageHeader
        title="Organizer dashboard"
        subtitle="Your events, capacity, pending offers and attendance."
        actions={auth.hasRole('ORGANIZER') && <Link to="/organizer/events/new" className="btn-primary">New event</Link>}
      />
      <QueryState query={q} empty={(d) => d.items.length === 0} emptyTitle="No events yet — create your first draft.">
        {(d) => {
          const live = d.items.filter((e) => ['PUBLISHED', 'CLOSED'].includes(e.status));
          const totals = live.reduce(
            (acc, e) => ({
              confirmed: acc.confirmed + e.availability.confirmed,
              capacity: acc.capacity + e.capacity,
              offers: acc.offers + e.pending_offers,
              waitlist: acc.waitlist + e.availability.waitlist,
              checkedIn: acc.checkedIn + e.checked_in_count,
            }),
            { confirmed: 0, capacity: 0, offers: 0, waitlist: 0, checkedIn: 0 },
          );
          return (
            <>
              <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
                <StatCard label="Live events" value={live.length} />
                <StatCard label="Seats confirmed" value={`${totals.confirmed} / ${totals.capacity}`} />
                <StatCard label="Waitlisted" value={totals.waitlist} />
                <StatCard label="Pending offers" value={totals.offers} />
                <StatCard label="Checked in" value={totals.checkedIn} />
              </div>
              <div className="card overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-200">
                  <thead className="bg-slate-50">
                    <tr>
                      <th scope="col" className="table-th">Event</th>
                      <th scope="col" className="table-th">Status</th>
                      <th scope="col" className="table-th">Starts</th>
                      <th scope="col" className="table-th">Occupancy</th>
                      <th scope="col" className="table-th">Waitlist / offers</th>
                      <th scope="col" className="table-th">Checked in</th>
                      <th scope="col" className="table-th"><span className="sr-only">Actions</span></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {d.items.map((e) => {
                      const used = e.availability.confirmed + e.availability.held;
                      return (
                        <tr key={e.id}>
                          <td className="table-td font-medium">{e.title}<span className="block text-xs font-normal text-slate-500">{e.org_name}</span></td>
                          <td className="table-td"><StatusBadge status={e.status} /></td>
                          <td className="table-td whitespace-nowrap">{formatInZone(e.starts_at, e.timezone)}</td>
                          <td className="table-td">
                            <div className="w-32">
                              <div className="h-2 rounded-full bg-slate-100" role="progressbar" aria-valuenow={used} aria-valuemin={0} aria-valuemax={e.capacity} aria-label={`${used} of ${e.capacity} seats`}>
                                <div className="h-2 rounded-full bg-brand-500" style={{ width: `${Math.min(100, (used / e.capacity) * 100)}%` }} />
                              </div>
                              <span className="text-xs text-slate-500">{used} / {e.capacity}</span>
                            </div>
                          </td>
                          <td className="table-td">{e.availability.waitlist} / {e.pending_offers}</td>
                          <td className="table-td">{e.checked_in_count}</td>
                          <td className="table-td">
                            <div className="flex flex-wrap justify-end gap-1">
                              <Link className="btn-ghost px-2 py-1" to={`/organizer/events/${e.id}/edit`}>Edit</Link>
                              <Link className="btn-ghost px-2 py-1" to={`/organizer/events/${e.id}/registrations`}>Registrations</Link>
                              <Link className="btn-ghost px-2 py-1" to={`/organizer/events/${e.id}/analytics`}>Analytics</Link>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          );
        }}
      </QueryState>
    </div>
  );
}
