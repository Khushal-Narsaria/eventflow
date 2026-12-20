import { Fragment, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { REGISTRATION_STATUS } from '@eventflow/shared';
import { eventsApi, registrationsApi } from '../api/endpoints.js';
import { Loading, ErrorState, Empty, Notice } from '../components/QueryState.jsx';
import { ConfirmDialog, PageHeader, StatusBadge } from '../components/ui.jsx';
import { ReportExport } from '../components/ReportExport.jsx';
import { formatInZone } from '../components/format.js';

function History({ registrationId, timeZone }) {
  const q = useQuery({ queryKey: ['history', registrationId], queryFn: () => registrationsApi.history(registrationId) });
  if (q.isPending) return <Loading label="Loading history" />;
  if (q.isError) return <ErrorState error={q.error} />;
  return (
    <ol className="space-y-1 text-xs text-slate-600">
      {q.data.items.map((h, i) => (
        <li key={i}>
          {formatInZone(h.occurred_at, timeZone)} — {h.old_status ? `${h.old_status} → ` : ''}<strong>{h.new_status}</strong>
          {h.reason ? ` (${h.reason})` : ''} · by {h.actor}
        </li>
      ))}
    </ol>
  );
}

export function RegistrationManagerPage() {
  const { id } = useParams();
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ status: '', q: '' });
  const [filters, setFilters] = useState(form);
  const [expanded, setExpanded] = useState(null);
  const [toCancel, setToCancel] = useState(null);
  const event = useQuery({ queryKey: ['event', id], queryFn: () => eventsApi.get(id) });
  const params = { status: filters.status || undefined, q: filters.q || undefined, limit: 25 };
  const list = useInfiniteQuery({
    queryKey: ['registrations', id, params],
    queryFn: ({ pageParam }) => eventsApi.registrations(id, { ...params, cursor: pageParam }),
    initialPageParam: undefined,
    getNextPageParam: (last) => last.next_cursor || undefined,
  });
  const cancel = useMutation({
    mutationFn: (regId) => registrationsApi.cancel(regId, 'Cancelled by organizer'),
    onSuccess: () => {
      setToCancel(null);
      queryClient.invalidateQueries({ queryKey: ['registrations', id] });
      queryClient.invalidateQueries({ queryKey: ['event', id] });
    },
  });
  const tz = event.data?.timezone || 'UTC';
  const rows = list.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <div>
      <PageHeader
        title={event.data ? `Registrations · ${event.data.title}` : 'Registrations'}
        subtitle="Server-side filters and cursor pagination. Every action is authorized and audited by the API."
        actions={<Link to={`/organizer/events/${id}/edit`} className="btn-secondary">Back to event</Link>}
      />
      <div className="card mb-4 flex flex-col gap-3 p-4 lg:flex-row lg:items-end lg:justify-between">
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setFilters(form);
          }}
        >
          <div>
            <label htmlFor="status" className="label">Status</label>
            <select id="status" className="input" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
              <option value="">All</option>
              {Object.values(REGISTRATION_STATUS).filter((s) => s !== 'REQUESTED').map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="search" className="label">Participant</label>
            <input id="search" className="input" placeholder="Name or email" value={form.q} onChange={(e) => setForm({ ...form, q: e.target.value })} />
          </div>
          <button type="submit" className="btn-primary">Filter</button>
        </form>
        <ReportExport eventId={id} />
      </div>
      {cancel.isError && <div className="mb-3"><Notice tone="error">{cancel.error.message}</Notice></div>}

      {list.isPending ? (
        <Loading label="Loading registrations" />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : rows.length === 0 ? (
        <Empty title="No registrations match" />
      ) : (
        <div className="card overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200">
            <thead className="bg-slate-50">
              <tr>
                <th scope="col" className="table-th">Participant</th>
                <th scope="col" className="table-th">Status</th>
                <th scope="col" className="table-th">Registered</th>
                <th scope="col" className="table-th">Ticket</th>
                <th scope="col" className="table-th">Checked in</th>
                <th scope="col" className="table-th"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((r) => (
                <Fragment key={r.registration_id}>
                  <tr>
                    <td className="table-td">{r.participant.display_name}<span className="block text-xs text-slate-500">{r.participant.email}</span></td>
                    <td className="table-td"><StatusBadge status={r.status} /></td>
                    <td className="table-td whitespace-nowrap">{formatInZone(r.created_at, tz)}</td>
                    <td className="table-td">{r.ticket_status ? <StatusBadge status={r.ticket_status} /> : '—'}</td>
                    <td className="table-td whitespace-nowrap">{r.checked_in_at ? formatInZone(r.checked_in_at, tz) : '—'}</td>
                    <td className="table-td">
                      <div className="flex justify-end gap-1">
                        <button type="button" className="btn-ghost px-2 py-1" aria-expanded={expanded === r.registration_id} onClick={() => setExpanded(expanded === r.registration_id ? null : r.registration_id)}>
                          History
                        </button>
                        {['CONFIRMED', 'WAITLISTED', 'OFFERED'].includes(r.status) && (
                          <button type="button" className="btn-ghost px-2 py-1 text-rose-700" onClick={() => setToCancel(r)}>Cancel</button>
                        )}
                      </div>
                    </td>
                  </tr>
                  {expanded === r.registration_id && (
                    <tr>
                      <td colSpan={6} className="bg-slate-50 px-6 py-3"><History registrationId={r.registration_id} timeZone={tz} /></td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
          {list.hasNextPage && (
            <div className="border-t border-slate-200 p-3 text-center">
              <button type="button" className="btn-secondary" onClick={() => list.fetchNextPage()} disabled={list.isFetchingNextPage}>
                {list.isFetchingNextPage ? 'Loading…' : 'Load more'}
              </button>
            </div>
          )}
        </div>
      )}
      <ConfirmDialog
        open={Boolean(toCancel)}
        title="Cancel this registration?"
        tone="danger"
        confirmLabel="Cancel registration"
        busy={cancel.isPending}
        onClose={() => setToCancel(null)}
        onConfirm={() => cancel.mutate(toCancel.registration_id)}
      >
        {toCancel && `${toCancel.participant.display_name} will be notified. Their ticket is revoked and a released seat goes to the waitlist.`}
      </ConfirmDialog>
    </div>
  );
}
