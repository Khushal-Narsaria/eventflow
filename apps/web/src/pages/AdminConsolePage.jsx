import { useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MEMBERSHIP_ROLES } from '@eventflow/shared';
import { adminApi } from '../api/endpoints.js';
import { QueryState, Notice, Loading, ErrorState } from '../components/QueryState.jsx';
import { PageHeader, StatusBadge } from '../components/ui.jsx';

const TABS = ['Users & roles', 'Audit log', 'Exceptions'];

function UsersTab() {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [grant, setGrant] = useState({});
  const users = useInfiniteQuery({
    queryKey: ['admin', 'users', q],
    queryFn: ({ pageParam }) => adminApi.users({ q: q || undefined, cursor: pageParam }),
    initialPageParam: undefined,
    getNextPageParam: (last) => last.next_cursor || undefined,
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['admin'] });
  const grantM = useMutation({ mutationFn: ({ userId, body }) => adminApi.grant(userId, body), onSuccess: refresh });
  const revokeM = useMutation({ mutationFn: adminApi.revoke, onSuccess: refresh });
  const statusM = useMutation({ mutationFn: ({ userId, status }) => adminApi.setStatus(userId, status), onSuccess: refresh });
  const orgs = users.data?.pages[0]?.organizations ?? [];
  const items = users.data?.pages.flatMap((p) => p.items) ?? [];
  const err = grantM.error || revokeM.error || statusM.error;

  return (
    <div>
      <form className="mb-4 flex gap-2" onSubmit={(e) => { e.preventDefault(); setQ(search); }} role="search">
        <label htmlFor="user-search" className="sr-only">Search users</label>
        <input id="user-search" className="input max-w-sm" placeholder="Search name or email" value={search} onChange={(e) => setSearch(e.target.value)} />
        <button type="submit" className="btn-primary">Search</button>
      </form>
      {err && <div className="mb-3"><Notice tone="error">{err.message}</Notice></div>}
      {users.isPending ? <Loading /> : users.isError ? <ErrorState error={users.error} /> : (
        <div className="card overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200">
            <thead className="bg-slate-50">
              <tr>
                <th scope="col" className="table-th">User</th>
                <th scope="col" className="table-th">Status</th>
                <th scope="col" className="table-th">Roles in your organizations</th>
                <th scope="col" className="table-th">Grant role</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((u) => {
                const g = grant[u.id] || { org_id: orgs[0]?.id, role: 'STAFF' };
                return (
                  <tr key={u.id}>
                    <td className="table-td">{u.display_name}<span className="block text-xs text-slate-500">{u.email}</span></td>
                    <td className="table-td">
                      <div className="flex items-center gap-2">
                        <StatusBadge status={u.status} />
                        <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => statusM.mutate({ userId: u.id, status: u.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE' })}>
                          {u.status === 'ACTIVE' ? 'Disable' : 'Enable'}
                        </button>
                      </div>
                    </td>
                    <td className="table-td">
                      <div className="flex flex-wrap gap-1">
                        {u.memberships.length === 0 && <span className="text-xs text-slate-400">Participant only</span>}
                        {u.memberships.map((m) => (
                          <span key={m.id} className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-xs">
                            {m.role} · {m.org_name}
                            <button type="button" aria-label={`Remove ${m.role} role`} className="text-rose-600 hover:text-rose-800" onClick={() => revokeM.mutate(m.id)}>×</button>
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="table-td">
                      <div className="flex gap-1">
                        <select aria-label="Organization" className="input w-auto py-1 text-xs" value={g.org_id} onChange={(e) => setGrant({ ...grant, [u.id]: { ...g, org_id: e.target.value } })}>
                          {orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                        </select>
                        <select aria-label="Role" className="input w-auto py-1 text-xs" value={g.role} onChange={(e) => setGrant({ ...grant, [u.id]: { ...g, role: e.target.value } })}>
                          {MEMBERSHIP_ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                        </select>
                        <button type="button" className="btn-secondary px-2 py-1 text-xs" onClick={() => grantM.mutate({ userId: u.id, body: g })}>Grant</button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {users.hasNextPage && (
            <div className="border-t p-3 text-center"><button type="button" className="btn-secondary" onClick={() => users.fetchNextPage()}>Load more</button></div>
          )}
        </div>
      )}
    </div>
  );
}

function AuditTab() {
  const [action, setAction] = useState('');
  const logs = useInfiniteQuery({
    queryKey: ['admin', 'audit', action],
    queryFn: ({ pageParam }) => adminApi.audit({ action: action || undefined, cursor: pageParam }),
    initialPageParam: undefined,
    getNextPageParam: (last) => last.next_cursor || undefined,
  });
  const items = logs.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <div>
      <div className="mb-4 max-w-xs">
        <label htmlFor="action" className="label">Action</label>
        <select id="action" className="input" value={action} onChange={(e) => setAction(e.target.value)}>
          <option value="">All actions</option>
          {['EVENT_CREATED', 'EVENT_UPDATED', 'EVENT_PUBLISHED', 'EVENT_CANCELLED', 'STAFF_ASSIGNED', 'ROLE_GRANTED', 'ROLE_REVOKED', 'USER_DISABLED', 'CHECKIN_MANUAL_EXCEPTION', 'REGISTRATION_CANCELLED_BY_ORGANIZER', 'REPORT_REQUESTED', 'REPORT_DOWNLOADED'].map((a) => <option key={a} value={a}>{a}</option>)}
        </select>
      </div>
      {logs.isPending ? <Loading /> : logs.isError ? <ErrorState error={logs.error} /> : (
        <div className="card overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50">
              <tr>
                <th scope="col" className="table-th">Time (UTC)</th>
                <th scope="col" className="table-th">Actor</th>
                <th scope="col" className="table-th">Action</th>
                <th scope="col" className="table-th">Resource</th>
                <th scope="col" className="table-th">Request</th>
                <th scope="col" className="table-th">Metadata (redacted)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((l) => (
                <tr key={l.id}>
                  <td className="table-td whitespace-nowrap">{l.timestamp.replace('T', ' ').slice(0, 19)}</td>
                  <td className="table-td">{l.actor || 'system'}</td>
                  <td className="table-td font-mono text-xs">{l.action}</td>
                  <td className="table-td">{l.resource_type}:{l.resource_id}</td>
                  <td className="table-td font-mono text-xs">{l.request_id?.slice(0, 8)}</td>
                  <td className="table-td max-w-xs truncate font-mono text-xs" title={JSON.stringify(l.metadata)}>{l.metadata ? JSON.stringify(l.metadata) : ''}</td>
                </tr>
              ))}
              {items.length === 0 && <tr><td colSpan={6} className="table-td text-center text-slate-500">No audit records.</td></tr>}
            </tbody>
          </table>
          {logs.hasNextPage && <div className="border-t p-3 text-center"><button type="button" className="btn-secondary" onClick={() => logs.fetchNextPage()}>Load more</button></div>}
        </div>
      )}
    </div>
  );
}

function ExceptionsTab() {
  const q = useQuery({ queryKey: ['admin', 'exceptions'], queryFn: adminApi.exceptions, refetchInterval: 30_000 });
  return (
    <QueryState query={q}>
      {(d) => (
        <div className="space-y-6">
          <Notice tone={d.pending_outbox > 50 ? 'warning' : 'info'}>Outbox events waiting for the worker: {d.pending_outbox}</Notice>
          <section className="card p-5">
            <h2 className="font-semibold">Manual check-in exceptions</h2>
            <ul className="mt-2 divide-y divide-slate-100 text-sm">
              {d.manual_checkins.map((c) => (
                <li key={c.checkin_id} className="py-2">
                  <span className="font-medium">{c.event_title}</span> · {c.registration_id} · by {c.staff} · {new Date(c.checked_in_at).toLocaleString()}
                  <span className="block text-slate-600">Reason: {c.reason}</span>
                </li>
              ))}
              {d.manual_checkins.length === 0 && <li className="py-2 text-slate-500">None.</li>}
            </ul>
          </section>
          <section className="card p-5">
            <h2 className="font-semibold">Failed report exports</h2>
            <ul className="mt-2 divide-y divide-slate-100 text-sm">
              {d.failed_reports.map((r) => <li key={r.id} className="py-2">{r.id} · {r.type} · {r.error}</li>)}
              {d.failed_reports.length === 0 && <li className="py-2 text-slate-500">None.</li>}
            </ul>
          </section>
        </div>
      )}
    </QueryState>
  );
}

export function AdminConsolePage() {
  const [tab, setTab] = useState(0);
  return (
    <div>
      <PageHeader title="Admin console" subtitle="Users and roles, the append-only audit log and operational exceptions." />
      <div role="tablist" aria-label="Admin sections" className="mb-6 flex gap-1 border-b border-slate-200">
        {TABS.map((t, i) => (
          <button
            key={t}
            role="tab"
            type="button"
            aria-selected={tab === i}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium ${tab === i ? 'border-brand-600 text-brand-700' : 'border-transparent text-slate-500 hover:text-slate-700'}`}
            onClick={() => setTab(i)}
          >
            {t}
          </button>
        ))}
      </div>
      <div role="tabpanel">{tab === 0 ? <UsersTab /> : tab === 1 ? <AuditTab /> : <ExceptionsTab />}</div>
    </div>
  );
}
