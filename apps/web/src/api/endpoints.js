import { api, setSession } from './client.js';

const qs = (params) => {
  const s = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== ''));
  const str = s.toString();
  return str ? `?${str}` : '';
};

export const authApi = {
  login: async (body) => {
    const s = await api('/auth/login', { method: 'POST', body });
    setSession(s);
    return s;
  },
  register: async (body) => {
    const s = await api('/auth/register', { method: 'POST', body });
    setSession(s);
    return s;
  },
  logout: async (csrf) => {
    try {
      await api('/auth/logout', { method: 'POST', headers: { 'X-CSRF-Token': csrf || '' } });
    } finally {
      setSession(null);
    }
  },
  me: () => api('/auth/me'),
};

export const eventsApi = {
  list: (params) => api(`/events${qs(params)}`),
  get: (id) => api(`/events/${id}`),
  create: (body) => api('/events', { method: 'POST', body }),
  update: (id, body) => api(`/events/${id}`, { method: 'PATCH', body }),
  transition: (id, action, body) => api(`/events/${id}/${action}`, { method: 'POST', body }),
  managed: () => api('/organizer/events'),
  staffed: () => api('/staff/events'),
  register: (id, key) => api(`/events/${id}/register`, { method: 'POST', body: { accept_terms: true }, headers: { 'Idempotency-Key': key } }),
  registrations: (id, params) => api(`/events/${id}/registrations${qs(params)}`),
  analytics: (id) => api(`/events/${id}/analytics`),
  forecast: (id) => api(`/events/${id}/forecast`),
  checkin: (id, body) => api(`/events/${id}/checkins`, { method: 'POST', body }),
  checkinQueue: (id, q) => api(`/events/${id}/checkins${qs({ q })}`),
  addSession: (id, body) => api(`/events/${id}/sessions`, { method: 'POST', body }),
  removeSession: (id, sessionId) => api(`/events/${id}/sessions/${sessionId}`, { method: 'DELETE' }),
  assignStaff: (id, email) => api(`/events/${id}/staff`, { method: 'POST', body: { email } }),
  unassignStaff: (id, userId) => api(`/events/${id}/staff/${userId}`, { method: 'DELETE' }),
};

export const meApi = {
  registrations: () => api('/me/registrations'),
  notifications: () => api('/me/notifications'),
  readNotification: (id) => api(`/me/notifications/${id}/read`, { method: 'POST' }),
};

export const registrationsApi = {
  cancel: (id, reason) => api(`/registrations/${id}/cancel`, { method: 'POST', body: reason ? { reason } : {} }),
  accept: (id) => api(`/registrations/${id}/accept`, { method: 'POST' }),
  ticket: (id) => api(`/registrations/${id}/ticket`),
  history: (id) => api(`/registrations/${id}/history`),
};

export const reportsApi = {
  create: (body) => api('/reports', { method: 'POST', body }),
  get: (id) => api(`/reports/${id}`),
  download: (id) => api(`/reports/${id}?download=1`, { raw: true }),
};

export const adminApi = {
  users: (params) => api(`/admin/users${qs(params)}`),
  grant: (userId, body) => api(`/admin/users/${userId}/memberships`, { method: 'POST', body }),
  revoke: (membershipId) => api(`/admin/memberships/${membershipId}`, { method: 'DELETE' }),
  setStatus: (userId, status) => api(`/admin/users/${userId}`, { method: 'PATCH', body: { status } }),
  audit: (params) => api(`/admin/audit-logs${qs(params)}`),
  exceptions: () => api('/admin/exceptions'),
};
