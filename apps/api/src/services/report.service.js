import fs from 'node:fs';
import path from 'node:path';
import { OUTBOX_TYPES, REPORT_STATUS } from '@eventflow/shared';
import { env } from '../config/env.js';
import { pool, withTransaction } from '../config/db.js';
import { findEventById } from '../repositories/event.repository.js';
import { insertReportJob, findReportJob, enqueueOutbox, insertAudit } from '../repositories/ops.repository.js';
import { AppError, notFound } from '../middleware/errors.js';
import { assertCanManage, canManageEvent } from './authz.service.js';

/** Authorized at enqueue time... */
export async function requestReport(auth, { event_id: eventId, type }, requestId) {
  const event = await findEventById(pool, eventId);
  assertCanManage(auth, event);
  return withTransaction(async (conn) => {
    const id = await insertReportJob(conn, { orgId: event.org_id, eventId, requestedBy: auth.userId, type });
    await enqueueOutbox(conn, OUTBOX_TYPES.REPORT_REQUESTED, { report_id: id });
    await insertAudit(conn, {
      orgId: event.org_id,
      actorId: auth.userId,
      action: 'REPORT_REQUESTED',
      resourceType: 'report',
      resourceId: String(id),
      requestId,
      metadata: { event_id: eventId, type },
    });
    return findReportJob(conn, id);
  });
}

/** ...and again at status/download time (permissions may have changed in between). */
export async function getReport(auth, reportId) {
  const job = await findReportJob(pool, reportId);
  if (!job) throw notFound('Report');
  const event = await findEventById(pool, job.event_id);
  if (!canManageEvent(auth, event)) throw notFound('Report');
  return job;
}

export async function openReportDownload(auth, reportId, requestId) {
  const job = await getReport(auth, reportId);
  if (job.status === REPORT_STATUS.EXPIRED || (job.expires_at && new Date(job.expires_at) <= new Date()))
    throw new AppError(410, 'REPORT_EXPIRED', 'This export has expired. Request a new one.');
  if (job.status !== REPORT_STATUS.DONE) throw new AppError(409, 'REPORT_NOT_READY', `Report is ${job.status}`);
  const file = path.join(env.REPORT_STORAGE_PATH, path.basename(job.artifact_key));
  if (!fs.existsSync(file)) throw new AppError(410, 'REPORT_EXPIRED', 'This export is no longer available');
  await insertAudit(pool, {
    orgId: job.org_id,
    actorId: auth.userId,
    action: 'REPORT_DOWNLOADED',
    resourceType: 'report',
    resourceId: String(job.id),
    requestId,
  });
  return { job, stream: fs.createReadStream(file), filename: `eventflow-${job.type.toLowerCase()}-evt_${job.event_id}.csv` };
}
