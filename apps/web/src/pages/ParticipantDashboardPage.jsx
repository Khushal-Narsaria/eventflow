import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { QRCodeSVG } from 'qrcode.react';
import { meApi, registrationsApi } from '../api/endpoints.js';
import { QueryState, Notice, Loading, ErrorState } from '../components/QueryState.jsx';
import { StatusBadge, ConfirmDialog, PageHeader } from '../components/ui.jsx';
import { formatInZone } from '../components/format.js';

function TicketPanel({ registrationId }) {
  const q = useQuery({ queryKey: ['ticket', registrationId], queryFn: () => registrationsApi.ticket(registrationId), staleTime: 60_000 });
  if (q.isPending) return <Loading label="Loading ticket" />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const t = q.data;
  if (!t.ticket_token) return <Notice tone="info">Ticket status: {t.status.toLowerCase()}.</Notice>;
  return (
    <div className="flex flex-col items-center gap-3 rounded-lg bg-slate-50 p-4 sm:flex-row sm:items-start">
      <div className="rounded-lg bg-white p-3 shadow-sm">
        <QRCodeSVG value={t.ticket_token} size={176} level="M" title={`Ticket QR for ${t.event.title}`} />
      </div>
      <div className="text-sm">
        <p className="font-medium">Show this QR code at the entrance.</p>
        <p className="mt-1 text-slate-600">If scanning fails, staff can type this code:</p>
        <code data-testid="ticket-code" className="mt-1 block break-all rounded bg-white px-2 py-1 font-mono text-xs">{t.ticket_token}</code>
        <p className="mt-2 text-xs text-slate-500">This code admits one person once. Do not share it.</p>
      </div>
    </div>
  );
}

function RegistrationCard({ r }) {
  const queryClient = useQueryClient();
  const [showTicket, setShowTicket] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['me'] });
    queryClient.invalidateQueries({ queryKey: ['events'] });
    queryClient.invalidateQueries({ queryKey: ['event', r.event.id] });
    queryClient.invalidateQueries({ queryKey: ['ticket', r.registration_id] });
  };
  const cancel = useMutation({ mutationFn: () => registrationsApi.cancel(r.registration_id), onSuccess: () => { setConfirmCancel(false); refresh(); } });
  const accept = useMutation({ mutationFn: () => registrationsApi.accept(r.registration_id), onSuccess: refresh });
  const cutoff = new Date(new Date(r.event.starts_at).getTime() - r.event.cancellation_cutoff_hours * 3600_000);
  const canCancel =
    ['WAITLISTED', 'OFFERED'].includes(r.status) || (r.status === 'CONFIRMED' && new Date() < cutoff && r.event.status !== 'CANCELLED');

  return (
    <li className="card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">
            <Link to={`/events/${r.event.id}`} className="hover:underline">{r.event.title}</Link>
          </h2>
          <p className="text-sm text-slate-600">{formatInZone(r.event.starts_at, r.event.timezone)} · {r.event.location || 'Online'}</p>
          {r.event.status === 'CANCELLED' && <p className="mt-1 text-sm font-medium text-rose-700">This event was cancelled by the organizer.</p>}
        </div>
        <StatusBadge status={r.status} />
      </div>

      {r.status === 'WAITLISTED' && r.waitlist?.position && (
        <p className="mt-3 text-sm text-amber-800">You are number {r.waitlist.position} on the waitlist.</p>
      )}
      {r.status === 'OFFERED' && (
        <div className="mt-3 rounded-lg border border-violet-200 bg-violet-50 p-3 text-sm text-violet-900">
          A seat is held for you until <strong>{formatInZone(r.waitlist?.offer_expires_at, r.event.timezone)}</strong>.
          <div className="mt-2">
            <button type="button" className="btn-primary" onClick={() => accept.mutate()} disabled={accept.isPending}>
              {accept.isPending ? 'Accepting…' : 'Accept seat'}
            </button>
          </div>
        </div>
      )}
      {r.status === 'CHECKED_IN' && <p className="mt-3 text-sm text-brand-700">Checked in {formatInZone(r.checked_in_at, r.event.timezone)}.</p>}
      {accept.isError && <div className="mt-3"><Notice tone="error">{accept.error.message}</Notice></div>}
      {cancel.isError && <div className="mt-3"><Notice tone="error">{cancel.error.message}</Notice></div>}

      <div className="mt-4 flex flex-wrap gap-2">
        {r.status === 'CONFIRMED' && r.ticket?.status === 'ACTIVE' && (
          <button type="button" className="btn-secondary" aria-expanded={showTicket} onClick={() => setShowTicket((s) => !s)}>
            {showTicket ? 'Hide ticket' : 'Show QR ticket'}
          </button>
        )}
        {canCancel && (
          <button type="button" className="btn-ghost text-rose-700" onClick={() => setConfirmCancel(true)}>
            {r.status === 'CONFIRMED' ? 'Cancel registration' : r.status === 'OFFERED' ? 'Decline offer' : 'Leave waitlist'}
          </button>
        )}
        {r.status === 'CONFIRMED' && !canCancel && r.event.status !== 'CANCELLED' && (
          <span className="self-center text-xs text-slate-500">Cancellation closed {r.event.cancellation_cutoff_hours}h before start.</span>
        )}
      </div>
      {showTicket && <div className="mt-4"><TicketPanel registrationId={r.registration_id} /></div>}

      <ConfirmDialog
        open={confirmCancel}
        title="Cancel this registration?"
        tone="danger"
        confirmLabel="Yes, cancel"
        busy={cancel.isPending}
        onClose={() => setConfirmCancel(false)}
        onConfirm={() => cancel.mutate()}
      >
        {r.status === 'CONFIRMED'
          ? 'Your ticket will be revoked and the seat offered to the next person on the waitlist.'
          : 'You will lose your place in the queue.'}
      </ConfirmDialog>
    </li>
  );
}

function Notifications() {
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: ['me', 'notifications'], queryFn: meApi.notifications, refetchInterval: 30_000 });
  const read = useMutation({
    mutationFn: meApi.readNotification,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['me', 'notifications'] }),
  });
  return (
    <section aria-labelledby="notif-heading" className="card p-5">
      <h2 id="notif-heading" className="text-lg font-semibold">Notifications</h2>
      <QueryState query={q} empty={(d) => d.items.length === 0} emptyTitle="No notifications yet">
        {(d) => (
          <ul className="mt-3 divide-y divide-slate-100">
            {d.items.map((n) => (
              <li key={n.id} className="flex items-start justify-between gap-2 py-2 text-sm">
                <div>
                  <p className={n.read_at ? 'text-slate-500' : 'font-medium'}>{n.type.replace(/_/g, ' ').toLowerCase()} · {n.payload.event_title}</p>
                  <p className="text-xs text-slate-400">{new Date(n.created_at).toLocaleString()}</p>
                </div>
                {!n.read_at && (
                  <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => read.mutate(n.id)}>Mark read</button>
                )}
              </li>
            ))}
          </ul>
        )}
      </QueryState>
    </section>
  );
}

export function ParticipantDashboardPage() {
  const q = useQuery({ queryKey: ['me', 'registrations'], queryFn: meApi.registrations, refetchInterval: 30_000 });
  return (
    <div>
      <PageHeader title="My tickets" subtitle="Your registrations, tickets, waitlist positions and offers." />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <QueryState query={q} empty={(d) => d.items.length === 0} emptyTitle="You have not registered for any events yet">
            {(d) => (
              <ul className="space-y-4">
                {d.items.map((r) => <RegistrationCard key={r.registration_id} r={r} />)}
              </ul>
            )}
          </QueryState>
        </div>
        <Notifications />
      </div>
    </div>
  );
}
