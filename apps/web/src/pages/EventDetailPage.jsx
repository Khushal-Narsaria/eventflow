import { useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { eventsApi } from '../api/endpoints.js';
import { newIdempotencyKey } from '../api/client.js';
import { useAuth } from '../auth/AuthProvider.jsx';
import { QueryState, Notice } from '../components/QueryState.jsx';
import { StatusBadge } from '../components/ui.jsx';
import { formatInZone, formatRange, CATEGORY_LABELS } from '../components/format.js';

const OUTCOME = {
  CONFIRMED: { tone: 'success', text: 'You are registered. Your QR ticket is ready in My tickets.' },
  WAITLISTED: { tone: 'warning', text: 'The event is full, so you joined the waitlist. We will notify you if a seat opens.' },
  OFFERED: { tone: 'info', text: 'A seat is being held for you. Accept it in My tickets before it expires.' },
  CHECKED_IN: { tone: 'success', text: 'You are already checked in for this event.' },
  CANCELLED: { tone: 'info', text: 'Your earlier registration for this event was cancelled.' },
  EXPIRED: { tone: 'info', text: 'Your earlier waitlist offer for this event expired.' },
};

export function EventDetailPage() {
  const { id } = useParams();
  const auth = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [accepted, setAccepted] = useState(false);
  // One idempotency key per registration intent; retries of the same click reuse it.
  const keyRef = useRef(newIdempotencyKey());
  const query = useQuery({ queryKey: ['event', id], queryFn: () => eventsApi.get(id) });

  const register = useMutation({
    mutationFn: () => eventsApi.register(id, keyRef.current),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['event', id] });
      queryClient.invalidateQueries({ queryKey: ['events'] });
      queryClient.invalidateQueries({ queryKey: ['me', 'registrations'] });
    },
  });

  return (
    <QueryState query={query}>
      {(e) => (
        <article className="grid gap-6 lg:grid-cols-3">
          <div className="lg:col-span-2">
            <Link to="/" className="text-sm text-brand-700 hover:underline">← All events</Link>
            <p className="mt-3 text-xs font-semibold uppercase tracking-wide text-brand-700">{CATEGORY_LABELS[e.category]} · {e.org_name}</p>
            <h1 className="mt-1 text-3xl font-bold tracking-tight">{e.title}</h1>
            <div className="mt-2 flex items-center gap-2"><StatusBadge status={e.status} /></div>
            <dl className="mt-4 grid gap-2 text-sm text-slate-700 sm:grid-cols-2">
              <div><dt className="font-medium">When</dt><dd>{formatRange(e.starts_at, e.ends_at, e.timezone)}</dd></div>
              <div><dt className="font-medium">Where</dt><dd>{e.location || '—'} ({e.location_type.replace('_', ' ').toLowerCase()})</dd></div>
              <div><dt className="font-medium">Registration window</dt><dd>{formatInZone(e.registration_open_at, e.timezone)} → {formatInZone(e.registration_close_at, e.timezone)}</dd></div>
              <div><dt className="font-medium">Cancellation policy</dt><dd>Until {e.cancellation_cutoff_hours} hours before start</dd></div>
            </dl>
            {/* Rendered as plain text: React escapes it, so HTML in descriptions is never executed. */}
            <p className="mt-6 whitespace-pre-line text-slate-700">{e.description}</p>
            {e.sessions.length > 0 && (
              <section className="mt-8">
                <h2 className="text-lg font-semibold">Sessions</h2>
                <ul className="mt-2 divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white">
                  {e.sessions.map((s) => (
                    <li key={s.id} className="px-4 py-3 text-sm">
                      <span className="font-medium">{s.title}</span>
                      <span className="block text-slate-500">{formatRange(s.starts_at, s.ends_at, e.timezone)}{s.location ? ` · ${s.location}` : ''}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>

          <aside className="card h-fit p-5" aria-labelledby="register-heading">
            <h2 id="register-heading" className="text-lg font-semibold">Registration</h2>
            {e.availability && (
              <p className="mt-2 text-sm text-slate-700">
                {e.availability.seats_left > 0
                  ? `${e.availability.seats_left} of ${e.capacity} seats available`
                  : `Full — ${e.availability.waitlist} waiting. New registrations join the waitlist.`}
              </p>
            )}
            {e.eligible_email_domain && <p className="mt-1 text-xs text-slate-500">Restricted to @{e.eligible_email_domain} accounts.</p>}

            <div className="mt-4 space-y-3">
              {register.isSuccess && (
                <Notice tone={OUTCOME[register.data.status]?.tone}>{OUTCOME[register.data.status]?.text}</Notice>
              )}
              {register.isError && (
                <Notice tone="error">
                  {register.error.message}
                  {register.error.status === 0 && ' Your click was not lost: retrying uses the same request key.'}
                </Notice>
              )}
              {auth.status !== 'authenticated' ? (
                <button type="button" className="btn-primary w-full" onClick={() => navigate('/login', { state: { from: `/events/${id}` } })}>
                  Sign in to register
                </button>
              ) : !e.eligibility.eligible ? (
                <Notice tone="warning">{e.eligibility.message}</Notice>
              ) : register.isSuccess ? (
                <Link to="/me" className="btn-primary w-full">Go to My tickets</Link>
              ) : (
                <form
                  onSubmit={(ev) => {
                    ev.preventDefault();
                    if (!register.isPending) register.mutate();
                  }}
                >
                  <label className="flex items-start gap-2 text-sm text-slate-700">
                    <input type="checkbox" className="mt-1" checked={accepted} onChange={(ev) => setAccepted(ev.target.checked)} />
                    <span>I accept the event terms and the cancellation policy.</span>
                  </label>
                  <button type="submit" className="btn-primary mt-3 w-full" disabled={!accepted || register.isPending}>
                    {register.isPending ? 'Registering…' : e.availability?.seats_left > 0 ? 'Register' : 'Join waitlist'}
                  </button>
                </form>
              )}
              {e.can_manage && (
                <Link to={`/organizer/events/${e.id}/edit`} className="btn-secondary w-full">Manage event</Link>
              )}
            </div>
          </aside>
        </article>
      )}
    </QueryState>
  );
}
