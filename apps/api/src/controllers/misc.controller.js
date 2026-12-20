import { encodeId } from '@eventflow/shared';
import { pool, poolStats } from '../config/db.js';
import { getRedis, getQueue } from '../config/redis.js';
import * as registrationService from '../services/registration.service.js';
import * as checkinService from '../services/checkin.service.js';
import * as reportService from '../services/report.service.js';
import * as adminService from '../services/admin.service.js';
import { listNotifications, markNotificationRead, countPendingOutbox } from '../repositories/ops.repository.js';
import { registry, dbPoolInUse, queueDepth, outboxPending } from '../services/metrics.service.js';
import { notFound } from '../middleware/errors.js';
import {
  serializeMyRegistration,
  serializeRegistration,
  serializeHistory,
  serializeNotification,
  serializeReport,
  serializeUser,
  serializeMembership,
  serializeAudit,
} from './serializers.js';

// ---------- /me ----------
export async function myRegistrations(req, res) {
  res.json({ items: (await registrationService.listMyRegistrations(req.auth)).map(serializeMyRegistration) });
}

export async function myNotifications(req, res) {
  res.json({ items: (await listNotifications(pool, req.auth.userId)).map(serializeNotification) });
}

export async function readNotification(req, res) {
  if (!(await markNotificationRead(pool, req.params.id, req.auth.userId))) throw notFound('Notification');
  res.status(204).end();
}

// ---------- /registrations ----------
export async function cancelRegistration(req, res) {
  const r = await registrationService.cancelRegistration({
    auth: req.auth,
    registrationId: req.params.id,
    reason: req.body.reason,
    requestId: req.id,
  });
  res.json(serializeRegistration(r.registration));
}

export async function acceptOffer(req, res) {
  const r = await registrationService.acceptOffer({ auth: req.auth, registrationId: req.params.id });
  res.json(serializeRegistration(r.registration));
}

export async function ticket(req, res) {
  const t = await checkinService.getTicket({ auth: req.auth, registrationId: req.params.id });
  res.set('Cache-Control', 'no-store');
  res.json({
    ticket_id: encodeId('ticket', t.ticket.id),
    registration_id: encodeId('registration', t.registration.id),
    status: t.ticket.status,
    issued_at: t.ticket.issued_at,
    revoked_at: t.ticket.revoked_at,
    event: { id: encodeId('event', t.event.id), title: t.event.title, starts_at: t.event.starts_at, timezone: t.event.timezone, location: t.event.location },
    ticket_token: t.token, // bearer credential, only for the owner of an active ticket
  });
}

export async function history(req, res) {
  res.json({ items: (await registrationService.registrationHistory(req.auth, req.params.id)).map(serializeHistory) });
}

// ---------- /reports ----------
export async function createReport(req, res) {
  const job = await reportService.requestReport(req.auth, req.body, req.id);
  res.status(201).location(`/reports/${encodeId('report', job.id)}`).json(serializeReport(job));
}

export async function getReport(req, res) {
  if (req.validatedQuery.download) {
    const { stream, filename } = await reportService.openReportDownload(req.auth, req.params.id, req.id);
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="${filename}"`);
    res.set('Cache-Control', 'no-store');
    return stream.pipe(res);
  }
  res.json(serializeReport(await reportService.getReport(req.auth, req.params.id)));
}

// ---------- /admin ----------
export async function adminUsers(req, res) {
  const r = await adminService.listUsers(req.auth, req.validatedQuery);
  res.json({
    items: r.items.map(serializeUser),
    next_cursor: r.next_cursor,
    organizations: r.organizations.map((o) => ({ id: encodeId('organization', o.id), name: o.name })),
  });
}

export async function grantRole(req, res) {
  const m = await adminService.grantRole(req.auth, req.params.id, req.body, req.id);
  res.status(201).json(serializeMembership(m));
}

export async function revokeRole(req, res) {
  await adminService.revokeRole(req.auth, req.params.id, req.id);
  res.status(204).end();
}

export async function setUserStatus(req, res) {
  res.json(serializeUser(await adminService.setUserStatus(req.auth, req.params.id, req.body.status, req.id)));
}

export async function auditLogs(req, res) {
  const r = await adminService.auditLog(req.auth, req.validatedQuery);
  res.json({ items: r.items.map(serializeAudit), next_cursor: r.next_cursor });
}

export async function exceptions(req, res) {
  const r = await adminService.exceptions(req.auth);
  res.json({
    manual_checkins: r.manual_checkins.map((c) => ({
      checkin_id: encodeId('checkin', c.id),
      registration_id: encodeId('registration', c.registration_id),
      event_id: encodeId('event', c.event_id),
      event_title: c.event_title,
      staff: c.staff_name,
      reason: c.exception_reason,
      checked_in_at: c.checked_in_at,
    })),
    failed_reports: r.failed_reports.map(serializeReport),
    pending_outbox: Number(r.pending_outbox),
  });
}

// ---------- health & metrics ----------
export function liveness(_req, res) {
  res.json({ status: 'ok', uptime_s: Math.round(process.uptime()) });
}

export async function readiness(_req, res) {
  const checks = {};
  try {
    await pool.query('SELECT 1');
    checks.mysql = 'ok';
  } catch {
    checks.mysql = 'unavailable';
  }
  try {
    checks.redis = (await getRedis().ping()) === 'PONG' ? 'ok' : 'unavailable';
  } catch {
    checks.redis = 'unavailable';
  }
  const ready = Object.values(checks).every((v) => v === 'ok');
  res.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'not_ready', checks });
}

export async function metrics(_req, res) {
  dbPoolInUse.set(poolStats().in_use);
  try {
    const counts = await getQueue().getJobCounts('waiting', 'active', 'delayed', 'failed');
    for (const [state, value] of Object.entries(counts)) queueDepth.labels(state).set(value);
    outboxPending.set(Number(await countPendingOutbox(pool)));
  } catch {
    /* metrics stay at last value if dependencies are down */
  }
  res.set('Content-Type', registry.contentType);
  res.send(await registry.metrics());
}
