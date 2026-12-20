import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Area, ComposedChart, Bar, BarChart, CartesianGrid, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { eventsApi } from '../api/endpoints.js';
import { QueryState, Notice } from '../components/QueryState.jsx';
import { PageHeader, StatCard, StatusBadge } from '../components/ui.jsx';
import { ReportExport } from '../components/ReportExport.jsx';
import { useEventChannel } from '../hooks/useEventChannel.js';
import { formatInZone, pct } from '../components/format.js';

function Forecast({ eventId }) {
  const q = useQuery({ queryKey: ['forecast', eventId], queryFn: () => eventsApi.forecast(eventId), retry: false });
  if (q.isPending) return null;
  if (q.isError)
    return <p className="text-sm text-slate-500">{q.error.code === 'NO_FORECAST' ? 'No forecast has been generated for this event yet.' : q.error.message}</p>;
  const f = q.data;
  return (
    <div className="text-sm">
      <p className="text-3xl font-semibold">{f.predicted_attendance}<span className="ml-1 text-base font-normal text-slate-500">expected check-ins</span></p>
      {f.interval ? (
        <p className="text-slate-600">Empirical interval {f.interval[0]}–{f.interval[1]} ({f.interval_method})</p>
      ) : (
        <p className="text-slate-600">No validated interval available.</p>
      )}
      <p className="mt-2 text-xs text-slate-500">
        Model {f.model_version} · as of {new Date(f.as_of).toLocaleString()} · data source: {f.data_source}
        {f.evaluation.test_events ? ` · evaluated on ${f.evaluation.test_events} held-out events (MAE ${f.evaluation.test_mae?.toFixed?.(1)} vs baseline ${f.evaluation.baseline_mae?.toFixed?.(1)})` : ''}
      </p>
      <p className="mt-1 text-xs text-amber-700">{f.limitations}</p>
    </div>
  );
}

export function AnalyticsPage() {
  const { id } = useParams();
  const [liveOccupancy, setLiveOccupancy] = useState(null);
  const q = useQuery({ queryKey: ['analytics', id], queryFn: () => eventsApi.analytics(id) });
  const channel = useEventChannel(id, {
    invalidate: [['analytics', id]],
    onOccupancy: (m) => setLiveOccupancy(m),
    onCheckin: () => q.refetch(),
  });

  return (
    <QueryState query={q}>
      {(a) => {
        const occ = liveOccupancy
          ? { confirmed: liveOccupancy.confirmed, held: liveOccupancy.held, seats_left: liveOccupancy.capacity - liveOccupancy.confirmed - liveOccupancy.held }
          : a.occupancy;
        return (
          <div>
            <PageHeader
              title={`Analytics · ${a.title}`}
              subtitle={<span className="inline-flex items-center gap-2"><StatusBadge status={a.status} /> live updates: {channel}</span>}
              actions={<><Link to={`/organizer/events/${id}/registrations`} className="btn-secondary">Registrations</Link><Link to="/organizer" className="btn-secondary">Dashboard</Link></>}
            />
            <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <StatCard label="Occupancy" value={`${occ.confirmed + occ.held} / ${a.capacity}`} hint={`${occ.seats_left} seats left · ${occ.held} held for offers`} />
              <StatCard label="Registrations" value={a.counts.registrations} hint={`${a.counts.waitlisted} waitlisted · ${a.counts.cancelled} cancelled`} />
              <StatCard label="Checked in" value={a.counts.checked_in} hint={`Capacity utilization ${pct(a.kpis.capacity_utilization)}`} />
              <StatCard label="Waitlist conversion" value={pct(a.kpis.waitlist_conversion)} />
              <StatCard label="Attendance rate" value={pct(a.kpis.attendance_rate)} hint={a.kpis_final ? 'Final' : 'Provisional until the event ends'} />
              <StatCard label="No-show rate" value={pct(a.kpis.no_show_rate)} hint={a.kpis_final ? 'Final' : 'Provisional until the event ends'} />
              <StatCard label="Cancellation rate" value={pct(a.kpis.cancellation_rate)} />
              <StatCard label="Offers outstanding" value={a.counts.offered} />
            </div>

            <div className="grid gap-6 lg:grid-cols-2">
              <section className="card p-5" aria-labelledby="trend-h">
                <h2 id="trend-h" className="font-semibold">Registration trend</h2>
                <p className="text-xs text-slate-500">Daily registrations with missing days filled; 7-day rolling sum.</p>
                <div className="mt-3 h-64">
                  <ResponsiveContainer>
                    <ComposedChart data={a.daily}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                      <XAxis dataKey="metric_date" tick={{ fontSize: 11 }} />
                      <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                      <Tooltip />
                      <Legend />
                      <Area type="monotone" dataKey="registrations" name="Daily" stroke="#0b7a7a" fill="#cdeeee" />
                      <Line type="monotone" dataKey="registrations_7d" name="7-day sum" stroke="#7c3aed" dot={false} />
                      <Area type="monotone" dataKey="cancellations" name="Cancellations" stroke="#e11d48" fill="#ffe4e6" />
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>
              </section>

              <section className="card p-5" aria-labelledby="funnel-h">
                <h2 id="funnel-h" className="font-semibold">Registration funnel</h2>
                <div className="mt-3 h-64">
                  <ResponsiveContainer>
                    <BarChart data={a.funnel} layout="vertical" margin={{ left: 30 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                      <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11 }} />
                      <YAxis type="category" dataKey="stage" width={110} tick={{ fontSize: 11 }} />
                      <Tooltip />
                      <Bar dataKey="count" fill="#119191" radius={[0, 4, 4, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </section>

              <section className="card p-5" aria-labelledby="hourly-h">
                <h2 id="hourly-h" className="font-semibold">Check-ins by hour</h2>
                {a.hourly_checkins.length === 0 ? (
                  <p className="mt-3 text-sm text-slate-500">No check-ins yet.</p>
                ) : (
                  <div className="mt-3 h-56">
                    <ResponsiveContainer>
                      <BarChart data={a.hourly_checkins.map((h) => ({ ...h, label: formatInZone(h.hour, a.timezone, { dateStyle: 'short', timeStyle: 'short' }) }))}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                        <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                        <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                        <Tooltip />
                        <Bar dataKey="checkins" fill="#0b7a7a" />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </section>

              <section className="card p-5" aria-labelledby="forecast-h">
                <h2 id="forecast-h" className="font-semibold">Attendance forecast</h2>
                <div className="mt-3"><Forecast eventId={id} /></div>
              </section>
            </div>

            <section className="card mt-6 p-5" aria-labelledby="export-h">
              <h2 id="export-h" className="mb-3 font-semibold">Export</h2>
              <ReportExport eventId={id} />
            </section>

            <details className="mt-6 text-sm text-slate-600">
              <summary className="cursor-pointer font-medium">Metric definitions</summary>
              <ul className="mt-2 list-disc pl-5">
                {Object.entries(a.definitions).map(([k, v]) => <li key={k}><strong>{k.replace(/_/g, ' ')}:</strong> {v}</li>)}
              </ul>
              {!a.kpis_final && <Notice tone="info">Attendance and no-show rates are provisional until the event has ended.</Notice>}
            </details>
          </div>
        );
      }}
    </QueryState>
  );
}
