import { useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { eventsApi } from '../api/endpoints.js';
import { useAuth } from '../auth/AuthProvider.jsx';
import { QueryState, Notice } from '../components/QueryState.jsx';
import { PageHeader, StatCard, StatusBadge } from '../components/ui.jsx';
import { QrScanner } from '../components/QrScanner.jsx';
import { useEventChannel } from '../hooks/useEventChannel.js';
import { formatInZone } from '../components/format.js';

export function StaffEventsPage() {
  const auth = useAuth();
  const q = useQuery({
    queryKey: ['events', 'staffed'],
    queryFn: async () => {
      // Staff see assigned events; organizers/admins can check in at events they manage.
      const lists = await Promise.all([
        auth.hasRole('STAFF') ? eventsApi.staffed() : { items: [] },
        auth.hasRole('ORGANIZER') || auth.hasRole('ADMIN') ? eventsApi.managed() : { items: [] },
      ]);
      const seen = new Map();
      for (const e of lists.flatMap((l) => l.items)) if (['PUBLISHED', 'CLOSED'].includes(e.status)) seen.set(e.id, e);
      return [...seen.values()];
    },
  });
  return (
    <div>
      <PageHeader title="Check-in" subtitle="Events you are assigned to." />
      <QueryState query={q} empty={(d) => d.length === 0} emptyTitle="You are not assigned to any open events.">
        {(items) => (
          <ul className="grid gap-4 sm:grid-cols-2">
            {items.map((e) => (
              <li key={e.id} className="card p-5">
                <h2 className="font-semibold">{e.title}</h2>
                <p className="text-sm text-slate-600">{formatInZone(e.starts_at, e.timezone)}</p>
                <p className="mt-1 text-sm text-slate-500">{e.checked_in_count ?? 0} checked in · {e.availability?.confirmed ?? 0} confirmed</p>
                <Link to={`/staff/events/${e.id}`} className="btn-primary mt-4">Open check-in console</Link>
              </li>
            ))}
          </ul>
        )}
      </QueryState>
    </div>
  );
}

const RESULT_STYLE = {
  CHECKED_IN: { tone: 'success', title: 'Admitted', body: 'Ticket valid. Check-in recorded.' },
  ALREADY_CHECKED_IN: { tone: 'warning', title: 'Already checked in', body: 'This ticket was already used. Do not admit again without review.' },
  INVALID: { tone: 'error', title: 'Invalid ticket', body: 'This code is not a valid ticket for this event.' },
  REVOKED: { tone: 'error', title: 'Ticket revoked', body: 'The registration was cancelled. Do not admit.' },
};

export function CheckinConsolePage() {
  const { id } = useParams();
  const queryClient = useQueryClient();
  const [manual, setManual] = useState('');
  const [lookup, setLookup] = useState('');
  const [exception, setException] = useState({ registration_id: null, reason: '' });
  const [result, setResult] = useState(null);
  const inputRef = useRef(null);
  const queue = useQuery({ queryKey: ['checkins', id, lookup], queryFn: () => eventsApi.checkinQueue(id, lookup || undefined), placeholderData: (prev) => prev });
  const [live, setLive] = useState(null);
  const channel = useEventChannel(id, {
    invalidate: [['checkins', id]],
    onCheckin: (m) => {
      setLive(m.checked_in_count);
      queryClient.invalidateQueries({ queryKey: ['checkins', id] });
    },
  });

  const scan = useMutation({
    mutationFn: (body) => eventsApi.checkin(id, body),
    onSuccess: (data) => {
      setResult({ kind: data.status, at: data.checked_in_at, method: data.method });
      setManual('');
      setException({ registration_id: null, reason: '' });
      queryClient.invalidateQueries({ queryKey: ['checkins', id] });
    },
    onError: (err) => {
      if (err.code === 'TICKET_INVALID') setResult({ kind: 'INVALID' });
      else if (err.code === 'TICKET_REVOKED') setResult({ kind: 'REVOKED' });
      else setResult({ kind: 'ERROR', message: err.message });
    },
    onSettled: () => inputRef.current?.focus(),
  });
  const submitToken = (token) => {
    const t = token.trim();
    if (t && !scan.isPending) scan.mutate({ ticket_token: t });
  };
  const style = result && (RESULT_STYLE[result.kind] || { tone: 'error', title: 'Could not record check-in', body: result.message });

  return (
    <QueryState query={queue}>
      {(d) => (
        <div>
          <PageHeader
            title={`Check-in · ${d.event.title}`}
            subtitle={<>Live channel: <span className={channel === 'live' ? 'text-emerald-700' : 'text-amber-700'}>{channel}</span></>}
            actions={<Link to="/staff" className="btn-secondary">All events</Link>}
          />
          <div className="mb-6 grid gap-4 sm:grid-cols-3">
            <StatCard label="Checked in" value={live ?? d.checked_in} />
            <StatCard label="Confirmed seats" value={d.confirmed} />
            <StatCard label="Capacity" value={d.capacity} />
          </div>

          <div aria-live="assertive" className="mb-6 min-h-[4rem]">
            {style && (
              <Notice tone={style.tone}>
                <p className="text-lg font-semibold">{style.title}</p>
                <p>{style.body}{result.at ? ` (${formatInZone(result.at, d.event.timezone, { dateStyle: undefined, timeStyle: 'medium' })})` : ''}</p>
              </Notice>
            )}
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <section className="card p-5" aria-labelledby="scan-h">
              <h2 id="scan-h" className="font-semibold">Scan or enter a ticket code</h2>
              <div className="mt-3"><QrScanner onScan={submitToken} paused={scan.isPending} /></div>
              <form className="mt-4 flex gap-2" onSubmit={(e) => { e.preventDefault(); submitToken(manual); }}>
                <label htmlFor="manual-code" className="sr-only">Ticket code</label>
                <input ref={inputRef} id="manual-code" className="input font-mono" autoComplete="off" placeholder="Ticket code" value={manual} onChange={(e) => setManual(e.target.value)} />
                <button type="submit" className="btn-primary" disabled={scan.isPending || !manual.trim()}>{scan.isPending ? 'Checking…' : 'Check in'}</button>
              </form>
            </section>

            <section className="card p-5" aria-labelledby="exception-h">
              <h2 id="exception-h" className="font-semibold">Manual exception</h2>
              <p className="mt-1 text-sm text-slate-600">For a damaged or missing QR. Requires a reason and is recorded in the audit log.</p>
              <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); setLookup(e.target.elements.lookup.value.trim()); }}>
                <label htmlFor="lookup" className="sr-only">Participant name or exact email</label>
                <input id="lookup" name="lookup" className="input" placeholder="Name or exact email" />
                <button type="submit" className="btn-secondary">Find</button>
              </form>
              <ul className="mt-3 divide-y divide-slate-100 text-sm">
                {d.matches.map((m) => (
                  <li key={m.registration_id} className="flex items-center justify-between py-2">
                    <span>{m.display_name} <StatusBadge status={m.status} /></span>
                    {m.status === 'CONFIRMED' && (
                      <button type="button" className="btn-ghost px-2 py-1" onClick={() => setException({ registration_id: m.registration_id, reason: '' })}>Select</button>
                    )}
                  </li>
                ))}
                {lookup && d.matches.length === 0 && <li className="py-2 text-slate-500">No confirmed registrations match.</li>}
              </ul>
              {exception.registration_id && (
                <form className="mt-3 space-y-2" onSubmit={(e) => { e.preventDefault(); scan.mutate({ registration_id: exception.registration_id, exception_reason: exception.reason }); }}>
                  <label htmlFor="reason" className="label">Reason</label>
                  <input id="reason" className="input" minLength={5} required value={exception.reason} onChange={(e) => setException({ ...exception, reason: e.target.value })} placeholder="e.g. Phone battery dead, ID checked" />
                  <button type="submit" className="btn-primary" disabled={scan.isPending || exception.reason.trim().length < 5}>Record exception check-in</button>
                </form>
              )}
            </section>
          </div>

          <section className="card mt-6 p-5" aria-labelledby="recent-h">
            <h2 id="recent-h" className="font-semibold">Recent check-ins</h2>
            <ul className="mt-2 divide-y divide-slate-100 text-sm">
              {d.recent.map((c) => (
                <li key={c.checkin_id} className="flex justify-between py-2">
                  <span>{c.display_name}</span>
                  <span className="text-slate-500">{c.method} · {formatInZone(c.checked_in_at, d.event.timezone, { dateStyle: undefined, timeStyle: 'short' })}</span>
                </li>
              ))}
              {d.recent.length === 0 && <li className="py-2 text-slate-500">No check-ins yet.</li>}
            </ul>
          </section>
        </div>
      )}
    </QueryState>
  );
}
