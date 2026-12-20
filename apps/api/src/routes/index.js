import { Router } from 'express';
import { ROLES } from '@eventflow/shared';
import { asyncHandler as h } from '../middleware/errors.js';
import { authenticate, optionalAuth, requireAnyRole } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { requireCsrf, loginLimiter, signupLimiter, registrationLimiter, scanLimiter } from '../middleware/security.js';
import * as s from '../validation/schemas.js';
import * as auth from '../controllers/auth.controller.js';
import * as ev from '../controllers/event.controller.js';
import * as misc from '../controllers/misc.controller.js';

export function buildRouter() {
  const r = Router();

  // ---- health ----
  r.get('/health', misc.liveness);
  r.get('/health/ready', h(misc.readiness));
  r.get('/metrics', h(misc.metrics));

  // ---- auth ----
  r.post('/auth/register', signupLimiter, validate({ body: s.registerAccountBody }), h(auth.register));
  r.post('/auth/login', loginLimiter, validate({ body: s.loginBody }), h(auth.login));
  r.post('/auth/refresh', requireCsrf, h(auth.refresh));
  r.post('/auth/logout', requireCsrf, h(auth.logout));
  r.get('/auth/me', h(authenticate), auth.me);

  // ---- events: public catalog ----
  r.get('/events', h(optionalAuth), validate({ query: s.listEventsQuery }), h(ev.list));

  // ---- events: role-scoped lists (declared before /events/:id) ----
  r.get('/organizer/events', h(authenticate), requireAnyRole(ROLES.ORGANIZER, ROLES.ADMIN), h(ev.managed));
  r.get('/staff/events', h(authenticate), requireAnyRole(ROLES.STAFF), h(ev.staffed));

  r.get('/events/:id', h(optionalAuth), validate({ params: s.eventIdParams }), h(ev.get));
  r.post('/events', h(authenticate), requireAnyRole(ROLES.ORGANIZER), validate({ body: s.createEventBody }), h(ev.create));
  r.patch('/events/:id', h(authenticate), validate({ params: s.eventIdParams, body: s.updateEventBody }), h(ev.update));
  r.post('/events/:id/publish', h(authenticate), validate({ params: s.eventIdParams, body: s.versionBody }), h(ev.publish));
  r.post('/events/:id/close', h(authenticate), validate({ params: s.eventIdParams, body: s.versionBody }), h(ev.close));
  r.post('/events/:id/complete', h(authenticate), validate({ params: s.eventIdParams, body: s.versionBody }), h(ev.complete));
  r.post('/events/:id/archive', h(authenticate), validate({ params: s.eventIdParams, body: s.versionBody }), h(ev.archive));
  r.post('/events/:id/cancel', h(authenticate), validate({ params: s.eventIdParams, body: s.cancelEventBody }), h(ev.cancel));

  r.post('/events/:id/sessions', h(authenticate), validate({ params: s.eventIdParams, body: s.sessionBody }), h(ev.addSession));
  r.delete('/events/:id/sessions/:sessionId', h(authenticate), validate({ params: s.sessionParams }), h(ev.removeSession));
  r.post('/events/:id/staff', h(authenticate), validate({ params: s.eventIdParams, body: s.staffBody }), h(ev.assignStaff));
  r.delete('/events/:id/staff/:userId', h(authenticate), validate({ params: s.staffParams }), h(ev.unassignStaff));

  // ---- registration ----
  r.post(
    '/events/:id/register',
    h(authenticate),
    registrationLimiter,
    validate({ params: s.eventIdParams, body: s.registerBody }),
    h(ev.register),
  );
  r.get(
    '/events/:id/registrations',
    h(authenticate),
    validate({ params: s.eventIdParams, query: s.listRegistrationsQuery }),
    h(ev.registrations),
  );
  r.get('/me/registrations', h(authenticate), h(misc.myRegistrations));
  r.get('/me/notifications', h(authenticate), h(misc.myNotifications));
  r.post('/me/notifications/:id/read', h(authenticate), validate({ params: s.notificationIdParams }), h(misc.readNotification));
  r.post(
    '/registrations/:id/cancel',
    h(authenticate),
    validate({ params: s.registrationIdParams, body: s.cancelRegistrationBody }),
    h(misc.cancelRegistration),
  );
  r.post('/registrations/:id/accept', h(authenticate), validate({ params: s.registrationIdParams }), h(misc.acceptOffer));
  r.get('/registrations/:id/ticket', h(authenticate), validate({ params: s.registrationIdParams }), h(misc.ticket));
  r.get('/registrations/:id/history', h(authenticate), validate({ params: s.registrationIdParams }), h(misc.history));

  // ---- check-in ----
  r.post(
    '/events/:id/checkins',
    h(authenticate),
    scanLimiter,
    validate({ params: s.eventIdParams, body: s.checkinBody }),
    h(ev.checkin),
  );
  r.get('/events/:id/checkins', h(authenticate), validate({ params: s.eventIdParams, query: s.checkinQueueQuery }), h(ev.checkinQueue));

  // ---- analytics & forecast ----
  r.get('/events/:id/analytics', h(authenticate), validate({ params: s.eventIdParams }), h(ev.analytics));
  r.get('/events/:id/forecast', h(authenticate), validate({ params: s.eventIdParams }), h(ev.forecast));

  // ---- reports ----
  r.post('/reports', h(authenticate), validate({ body: s.createReportBody }), h(misc.createReport));
  r.get('/reports/:id', h(authenticate), validate({ params: s.reportIdParams, query: s.reportQuery }), h(misc.getReport));

  // ---- admin ----
  const admin = [h(authenticate), requireAnyRole(ROLES.ADMIN)];
  r.get('/admin/users', ...admin, validate({ query: s.adminUsersQuery }), h(misc.adminUsers));
  r.post('/admin/users/:id/memberships', ...admin, validate({ params: s.userIdParams, body: s.membershipBody }), h(misc.grantRole));
  r.patch('/admin/users/:id', ...admin, validate({ params: s.userIdParams, body: s.userStatusBody }), h(misc.setUserStatus));
  r.delete('/admin/memberships/:id', ...admin, validate({ params: s.membershipIdParams }), h(misc.revokeRole));
  r.get('/admin/audit-logs', ...admin, validate({ query: s.auditQuery }), h(misc.auditLogs));
  r.get('/admin/exceptions', ...admin, h(misc.exceptions));

  return r;
}
