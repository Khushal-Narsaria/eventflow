import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { EVENT_CATEGORIES, LOCATION_TYPES, EVENT_TRANSITIONS } from '@eventflow/shared';
import { eventsApi } from '../api/endpoints.js';
import { useAuth } from '../auth/AuthProvider.jsx';
import { Loading, ErrorState, Notice } from '../components/QueryState.jsx';
import { Field, ConfirmDialog, PageHeader, StatusBadge } from '../components/ui.jsx';
import { CATEGORY_LABELS, formatRange, utcIsoToZonedLocal, zonedLocalToUtcIso } from '../components/format.js';

const STEPS = ['Details', 'Schedule', 'Capacity & rules', 'Review'];
const LOCKED_AFTER_PUBLISH = ['category', 'location_type', 'timezone', 'starts_at', 'ends_at', 'registration_open_at', 'eligible_email_domain'];
const TIMEZONES = ['Asia/Kolkata', 'UTC', 'Europe/London', 'America/New_York', 'America/Los_Angeles', 'Asia/Singapore', 'Australia/Sydney'];

const emptyForm = (orgId) => ({
  org_id: orgId || '',
  title: '',
  description: '',
  category: 'WORKSHOP',
  location: '',
  location_type: 'IN_PERSON',
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  starts_at: '',
  ends_at: '',
  registration_open_at: '',
  registration_close_at: '',
  capacity: 100,
  cancellation_cutoff_hours: 24,
  eligible_email_domain: '',
});

function toForm(e) {
  const tz = e.timezone;
  return {
    ...emptyForm(e.org_id),
    ...e,
    description: e.description || '',
    location: e.location || '',
    eligible_email_domain: e.eligible_email_domain || '',
    starts_at: utcIsoToZonedLocal(e.starts_at, tz),
    ends_at: utcIsoToZonedLocal(e.ends_at, tz),
    registration_open_at: utcIsoToZonedLocal(e.registration_open_at, tz),
    registration_close_at: utcIsoToZonedLocal(e.registration_close_at, tz),
  };
}

/** Client-side validation mirrors the API rules (the API remains authoritative). */
function validateStep(step, f) {
  const e = {};
  if (step === 0) {
    if (!f.org_id) e.org_id = 'Choose an organization';
    if (f.title.trim().length < 3) e.title = 'Title must be at least 3 characters';
  }
  if (step === 1) {
    for (const k of ['starts_at', 'ends_at', 'registration_open_at', 'registration_close_at']) if (!f[k]) e[k] = 'Required';
    if (f.starts_at && f.ends_at && f.ends_at <= f.starts_at) e.ends_at = 'Must be after the start';
    if (f.registration_open_at && f.registration_close_at && f.registration_close_at <= f.registration_open_at)
      e.registration_close_at = 'Must be after registration opens';
    if (f.registration_close_at && f.starts_at && f.registration_close_at > f.starts_at) e.registration_close_at = 'Must close by the event start';
  }
  if (step === 2) {
    if (!(Number(f.capacity) >= 1)) e.capacity = 'Capacity must be at least 1';
    if (Number(f.cancellation_cutoff_hours) < 0) e.cancellation_cutoff_hours = 'Cannot be negative';
    if (f.eligible_email_domain && !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(f.eligible_email_domain)) e.eligible_email_domain = 'Use a domain like example.edu';
  }
  return e;
}

function payloadFrom(f, original) {
  const tz = f.timezone;
  const full = {
    title: f.title.trim(),
    description: f.description.trim() || null,
    category: f.category,
    location: f.location.trim() || null,
    location_type: f.location_type,
    timezone: tz,
    starts_at: zonedLocalToUtcIso(f.starts_at, tz),
    ends_at: zonedLocalToUtcIso(f.ends_at, tz),
    registration_open_at: zonedLocalToUtcIso(f.registration_open_at, tz),
    registration_close_at: zonedLocalToUtcIso(f.registration_close_at, tz),
    capacity: Number(f.capacity),
    cancellation_cutoff_hours: Number(f.cancellation_cutoff_hours),
    eligible_email_domain: f.eligible_email_domain.trim() || null,
  };
  if (!original) return { org_id: f.org_id, ...full };
  // PATCH only fields that changed, plus the version for optimistic concurrency.
  const changed = Object.fromEntries(
    Object.entries(full).filter(([k, v]) => {
      const before = original[k];
      if (k.endsWith('_at')) return new Date(before).getTime() !== new Date(v).getTime();
      return (before ?? null) !== v;
    }),
  );
  return { version: original.version, ...changed };
}

function LifecycleActions({ event }) {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(null);
  const [reason, setReason] = useState('');
  const act = useMutation({
    mutationFn: ({ action, body }) => eventsApi.transition(event.id, action, body),
    onSuccess: () => {
      setPending(null);
      queryClient.invalidateQueries({ queryKey: ['event', event.id] });
      queryClient.invalidateQueries({ queryKey: ['events'] });
    },
  });
  const next = EVENT_TRANSITIONS[event.status];
  const labels = { PUBLISHED: 'Publish', CLOSED: 'Close registration', COMPLETED: 'Mark completed', ARCHIVED: 'Archive', CANCELLED: 'Cancel event' };
  const actions = { PUBLISHED: 'publish', CLOSED: 'close', COMPLETED: 'complete', ARCHIVED: 'archive', CANCELLED: 'cancel' };
  if (!next.length) return <p className="text-sm text-slate-500">No further lifecycle actions.</p>;
  return (
    <div className="flex flex-wrap gap-2">
      {act.isError && <div className="w-full"><Notice tone="error">{act.error.message}{Array.isArray(act.error.details) && `: ${act.error.details.join('; ')}`}</Notice></div>}
      {next.map((to) => (
        <button key={to} type="button" className={to === 'CANCELLED' ? 'btn-danger' : to === 'PUBLISHED' ? 'btn-primary' : 'btn-secondary'} onClick={() => setPending(to)}>
          {labels[to]}
        </button>
      ))}
      <ConfirmDialog
        open={Boolean(pending)}
        title={pending ? `${labels[pending]}?` : ''}
        tone={pending === 'CANCELLED' ? 'danger' : 'primary'}
        confirmLabel={pending ? labels[pending] : ''}
        busy={act.isPending}
        onClose={() => setPending(null)}
        onConfirm={() => {
          if (pending === 'CANCELLED' && reason.trim().length < 5) return;
          act.mutate({ action: actions[pending], body: pending === 'CANCELLED' ? { version: event.version, reason } : { version: event.version } });
        }}
      >
        {pending === 'PUBLISHED' && 'The event becomes visible in the public catalog and registration opens on schedule.'}
        {pending === 'CLOSED' && 'New registrations stop. Existing tickets stay valid.'}
        {pending === 'COMPLETED' && 'Marks the event as finished for reporting.'}
        {pending === 'ARCHIVED' && 'Archived events are read-only.'}
        {pending === 'CANCELLED' && (
          <div>
            <p>All tickets are revoked and every registrant is notified. This cannot be undone.</p>
            <label htmlFor="cancel-reason" className="label mt-3">Reason (shared with registrants)</label>
            <textarea id="cancel-reason" className="input" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
        )}
      </ConfirmDialog>
    </div>
  );
}

function SessionsAndStaff({ event }) {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['event', event.id] });
  const [session, setSession] = useState({ title: '', starts_at: '', ends_at: '', location: '' });
  const [email, setEmail] = useState('');
  const addSession = useMutation({
    mutationFn: () =>
      eventsApi.addSession(event.id, {
        title: session.title,
        starts_at: zonedLocalToUtcIso(session.starts_at, event.timezone),
        ends_at: zonedLocalToUtcIso(session.ends_at, event.timezone),
        location: session.location || null,
      }),
    onSuccess: () => {
      setSession({ title: '', starts_at: '', ends_at: '', location: '' });
      refresh();
    },
  });
  const removeSession = useMutation({ mutationFn: (sid) => eventsApi.removeSession(event.id, sid), onSuccess: refresh });
  const assign = useMutation({ mutationFn: () => eventsApi.assignStaff(event.id, email), onSuccess: () => { setEmail(''); refresh(); } });
  const unassign = useMutation({ mutationFn: (uid) => eventsApi.unassignStaff(event.id, uid), onSuccess: refresh });

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <section className="card p-5" aria-labelledby="sessions-h">
        <h2 id="sessions-h" className="font-semibold">Sessions</h2>
        <ul className="mt-2 divide-y divide-slate-100 text-sm">
          {event.sessions.map((s) => (
            <li key={s.id} className="flex items-center justify-between py-2">
              <span>{s.title}<span className="block text-xs text-slate-500">{formatRange(s.starts_at, s.ends_at, event.timezone)}</span></span>
              <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => removeSession.mutate(s.id)}>Remove</button>
            </li>
          ))}
          {event.sessions.length === 0 && <li className="py-2 text-slate-500">No sessions yet.</li>}
        </ul>
        <form className="mt-3 grid gap-2 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); addSession.mutate(); }}>
          <input aria-label="Session title" className="input sm:col-span-2" placeholder="Session title" required value={session.title} onChange={(e) => setSession({ ...session, title: e.target.value })} />
          <input aria-label="Session start" type="datetime-local" className="input" required value={session.starts_at} onChange={(e) => setSession({ ...session, starts_at: e.target.value })} />
          <input aria-label="Session end" type="datetime-local" className="input" required value={session.ends_at} onChange={(e) => setSession({ ...session, ends_at: e.target.value })} />
          <input aria-label="Session location" className="input sm:col-span-2" placeholder="Room (optional)" value={session.location} onChange={(e) => setSession({ ...session, location: e.target.value })} />
          {addSession.isError && <div className="sm:col-span-2"><Notice tone="error">{addSession.error.message}</Notice></div>}
          <button type="submit" className="btn-secondary sm:col-span-2" disabled={addSession.isPending}>Add session</button>
        </form>
      </section>
      <section className="card p-5" aria-labelledby="staff-h">
        <h2 id="staff-h" className="font-semibold">Check-in staff</h2>
        <ul className="mt-2 divide-y divide-slate-100 text-sm">
          {(event.staff || []).map((s) => (
            <li key={s.user_id} className="flex items-center justify-between py-2">
              <span>{s.display_name}<span className="block text-xs text-slate-500">{s.email}</span></span>
              <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => unassign.mutate(s.user_id)}>Unassign</button>
            </li>
          ))}
          {(event.staff || []).length === 0 && <li className="py-2 text-slate-500">No staff assigned.</li>}
        </ul>
        <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); assign.mutate(); }}>
          <input aria-label="Staff email" type="email" className="input" placeholder="staff@organization" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <button type="submit" className="btn-secondary" disabled={assign.isPending}>Assign</button>
        </form>
        {assign.isError && <div className="mt-2"><Notice tone="error">{assign.error.message}</Notice></div>}
      </section>
    </div>
  );
}

export function EventEditorPage() {
  const { id } = useParams();
  const isEdit = Boolean(id);
  const auth = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const organizerOrgs = useMemo(() => auth.memberships.filter((m) => m.role === 'ORGANIZER'), [auth.memberships]);
  const q = useQuery({ queryKey: ['event', id], queryFn: () => eventsApi.get(id), enabled: isEdit });
  const [form, setForm] = useState(() => emptyForm(organizerOrgs[0]?.org_id));
  const [step, setStep] = useState(0);
  const [errors, setErrors] = useState({});
  const original = isEdit ? q.data : null;

  useEffect(() => {
    if (original) setForm(toForm(original));
  }, [original]);

  const save = useMutation({
    mutationFn: () => (isEdit ? eventsApi.update(id, payloadFrom(form, original)) : eventsApi.create(payloadFrom(form))),
    onSuccess: (event) => {
      queryClient.invalidateQueries({ queryKey: ['events'] });
      queryClient.setQueryData(['event', event.id], (old) => (old ? { ...old, ...event } : old));
      if (!isEdit) navigate(`/organizer/events/${event.id}/edit`, { replace: true });
      else queryClient.invalidateQueries({ queryKey: ['event', id] });
    },
  });

  if (isEdit && q.isPending) return <Loading label="Loading event" />;
  if (isEdit && q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;

  const published = original && original.status !== 'DRAFT';
  const locked = (k) => Boolean(published && LOCKED_AFTER_PUBLISH.includes(k));
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const next = () => {
    const e = validateStep(step, form);
    setErrors(e);
    if (Object.keys(e).length === 0) setStep((s) => Math.min(STEPS.length - 1, s + 1));
  };

  return (
    <div>
      <PageHeader
        title={isEdit ? `Edit: ${original.title}` : 'New event'}
        subtitle={isEdit ? <span className="inline-flex items-center gap-2">Status <StatusBadge status={original.status} /> · version {original.version}</span> : 'Create a draft, then publish when the schedule is final.'}
        actions={isEdit && (
          <>
            <Link className="btn-secondary" to={`/organizer/events/${id}/registrations`}>Registrations</Link>
            <Link className="btn-secondary" to={`/organizer/events/${id}/analytics`}>Analytics</Link>
            <Link className="btn-secondary" to={`/events/${id}`}>Public page</Link>
          </>
        )}
      />

      {isEdit && (
        <section className="card mb-6 p-5" aria-label="Lifecycle">
          <h2 className="mb-3 font-semibold">Lifecycle</h2>
          {original.status === 'CANCELLED' && <Notice tone="warning">Cancelled: {original.cancel_reason}</Notice>}
          <LifecycleActions event={original} />
        </section>
      )}

      <ol className="mb-4 flex flex-wrap gap-2" aria-label="Steps">
        {STEPS.map((s, i) => (
          <li key={s}>
            <button
              type="button"
              aria-current={i === step ? 'step' : undefined}
              onClick={() => i < step && setStep(i)}
              className={`rounded-full px-3 py-1 text-sm ${i === step ? 'bg-brand-600 text-white' : i < step ? 'bg-brand-100 text-brand-900' : 'bg-slate-100 text-slate-500'}`}
            >
              {i + 1}. {s}
            </button>
          </li>
        ))}
      </ol>

      <form
        className="card space-y-4 p-6"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (step < STEPS.length - 1) return next();
          const all = [0, 1, 2].reduce((acc, s) => ({ ...acc, ...validateStep(s, form) }), {});
          setErrors(all);
          if (Object.keys(all).length === 0 && !save.isPending) save.mutate();
        }}
      >
        {step === 0 && (
          <div className="grid gap-4 sm:grid-cols-2">
            {!isEdit && (
              <Field label="Organization" error={errors.org_id}>
                {(p) => (
                  <select {...p} className="input" value={form.org_id} onChange={set('org_id')}>
                    {organizerOrgs.map((m) => <option key={m.org_id} value={m.org_id}>{m.org_name}</option>)}
                  </select>
                )}
              </Field>
            )}
            <Field label="Title" error={errors.title}>{(p) => <input {...p} className="input" value={form.title} onChange={set('title')} />}</Field>
            <Field label="Category">
              {(p) => (
                <select {...p} className="input" disabled={locked('category')} value={form.category} onChange={set('category')}>
                  {EVENT_CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
                </select>
              )}
            </Field>
            <Field label="Venue type">
              {(p) => (
                <select {...p} className="input" disabled={locked('location_type')} value={form.location_type} onChange={set('location_type')}>
                  {LOCATION_TYPES.map((c) => <option key={c} value={c}>{c.replace('_', ' ').toLowerCase()}</option>)}
                </select>
              )}
            </Field>
            <Field label="Location">{(p) => <input {...p} className="input" value={form.location} onChange={set('location')} />}</Field>
            <div className="sm:col-span-2">
              <Field label="Description" hint="Plain text. HTML is shown as text, never executed.">
                {(p) => <textarea {...p} rows={5} className="input" value={form.description} onChange={set('description')} />}
              </Field>
            </div>
          </div>
        )}

        {step === 1 && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Event time zone" hint="Times below are entered in this zone and stored in UTC.">
              {(p) => (
                <select {...p} className="input" disabled={locked('timezone')} value={form.timezone} onChange={set('timezone')}>
                  {[...new Set([form.timezone, ...TIMEZONES])].map((tz) => <option key={tz} value={tz}>{tz}</option>)}
                </select>
              )}
            </Field>
            <div />
            <Field label="Starts" error={errors.starts_at}>{(p) => <input {...p} type="datetime-local" className="input" disabled={locked('starts_at')} value={form.starts_at} onChange={set('starts_at')} />}</Field>
            <Field label="Ends" error={errors.ends_at}>{(p) => <input {...p} type="datetime-local" className="input" disabled={locked('ends_at')} value={form.ends_at} onChange={set('ends_at')} />}</Field>
            <Field label="Registration opens" error={errors.registration_open_at}>{(p) => <input {...p} type="datetime-local" className="input" disabled={locked('registration_open_at')} value={form.registration_open_at} onChange={set('registration_open_at')} />}</Field>
            <Field label="Registration closes" error={errors.registration_close_at}>{(p) => <input {...p} type="datetime-local" className="input" value={form.registration_close_at} onChange={set('registration_close_at')} />}</Field>
          </div>
        )}

        {step === 2 && (
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Capacity" error={errors.capacity} hint={published ? 'Cannot go below confirmed + held seats.' : undefined}>
              {(p) => <input {...p} type="number" min={1} className="input" value={form.capacity} onChange={set('capacity')} />}
            </Field>
            <Field label="Cancellation cutoff (hours before start)" error={errors.cancellation_cutoff_hours}>
              {(p) => <input {...p} type="number" min={0} className="input" value={form.cancellation_cutoff_hours} onChange={set('cancellation_cutoff_hours')} />}
            </Field>
            <Field label="Restrict to email domain (optional)" error={errors.eligible_email_domain}>
              {(p) => <input {...p} className="input" placeholder="university.edu" disabled={locked('eligible_email_domain')} value={form.eligible_email_domain} onChange={set('eligible_email_domain')} />}
            </Field>
          </div>
        )}

        {step === 3 && (
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <div><dt className="font-medium">Title</dt><dd>{form.title}</dd></div>
            <div><dt className="font-medium">Category</dt><dd>{CATEGORY_LABELS[form.category]} · {form.location_type.replace('_', ' ').toLowerCase()}</dd></div>
            <div><dt className="font-medium">When</dt><dd>{form.starts_at && form.ends_at ? formatRange(zonedLocalToUtcIso(form.starts_at, form.timezone), zonedLocalToUtcIso(form.ends_at, form.timezone), form.timezone) : '—'}</dd></div>
            <div><dt className="font-medium">Registration</dt><dd>{form.registration_open_at.replace('T', ' ')} → {form.registration_close_at.replace('T', ' ')} ({form.timezone})</dd></div>
            <div><dt className="font-medium">Capacity</dt><dd>{form.capacity} seats · cancel until {form.cancellation_cutoff_hours}h before</dd></div>
            <div><dt className="font-medium">Eligibility</dt><dd>{form.eligible_email_domain ? `@${form.eligible_email_domain} only` : 'Anyone with an account'}</dd></div>
          </dl>
        )}

        {save.isError && (
          <Notice tone="error">
            {save.error.message}
            {Array.isArray(save.error.details) && (
              <ul className="mt-1 list-disc pl-5">{save.error.details.map((d, i) => <li key={i}>{d.path ? `${d.path}: ${d.message}` : String(d)}</li>)}</ul>
            )}
            {save.error.code === 'VERSION_CONFLICT' && (
              <button type="button" className="btn-secondary mt-2" onClick={() => q.refetch()}>Reload latest version</button>
            )}
          </Notice>
        )}
        {save.isSuccess && <Notice tone="success">Saved.</Notice>}

        <div className="flex justify-between pt-2">
          <button type="button" className="btn-ghost" disabled={step === 0} onClick={() => setStep((s) => s - 1)}>Back</button>
          {step < STEPS.length - 1 ? (
            <button type="submit" className="btn-primary">Next</button>
          ) : (
            <button type="submit" className="btn-primary" disabled={save.isPending}>{save.isPending ? 'Saving…' : isEdit ? 'Save changes' : 'Create draft'}</button>
          )}
        </div>
      </form>

      {isEdit && <div className="mt-6"><SessionsAndStaff event={original} /></div>}
    </div>
  );
}
