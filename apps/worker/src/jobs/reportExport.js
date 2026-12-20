import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { env } from '@eventflow/api/config/env.js';
import { pool } from '@eventflow/api/config/db.js';
import { query, one } from '@eventflow/api/repositories/base.js';
import { logger } from '../logger.js';

const PAGE = 500;

/** Neutralizes spreadsheet formula injection and quotes CSV cells. */
export function csvCell(value) {
  if (value === null || value === undefined) return '';
  let s = value instanceof Date ? value.toISOString() : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const COLUMNS = {
  REGISTRATIONS_CSV: ['registration_id', 'participant', 'email', 'status', 'registered_at', 'cancelled_at', 'checked_in_at'],
  ATTENDANCE_CSV: ['registration_id', 'participant', 'status', 'checked_in_at', 'method'],
};

/**
 * Streams keyset-paginated rows to a CSV artifact. Re-running a job that already finished
 * is a no-op, so retries are safe.
 */
export async function runReportExport(reportId) {
  const job = await one(pool, 'SELECT * FROM report_jobs WHERE id = ?', [reportId]);
  if (!job || job.status === 'DONE' || job.status === 'EXPIRED') return { skipped: true };
  await query(pool, "UPDATE report_jobs SET status = 'RUNNING', error = NULL WHERE id = ?", [reportId]);
  await fs.promises.mkdir(env.REPORT_STORAGE_PATH, { recursive: true });
  const artifactKey = `rpt_${reportId}_${randomBytes(8).toString('hex')}.csv`;
  const file = path.join(env.REPORT_STORAGE_PATH, artifactKey);
  const out = fs.createWriteStream(file, { encoding: 'utf8' });
  try {
    const cols = COLUMNS[job.type];
    out.write(`${cols.join(',')}\n`);
    let afterId = 0;
    let total = 0;
    const statusFilter = job.type === 'ATTENDANCE_CSV' ? "AND r.status IN ('CONFIRMED','CHECKED_IN')" : '';
    for (;;) {
      const rows = await query(
        pool,
        `SELECT r.id, u.display_name, u.email, r.status, r.created_at, r.cancelled_at, c.checked_in_at, c.method
           FROM registrations r JOIN users u ON u.id = r.user_id
           LEFT JOIN checkins c ON c.registration_id = r.id
          WHERE r.event_id = ? AND r.id > ? ${statusFilter}
          ORDER BY r.id LIMIT ${PAGE}`,
        [job.event_id, afterId],
      );
      for (const r of rows) {
        const record =
          job.type === 'ATTENDANCE_CSV'
            ? [`reg_${r.id}`, r.display_name, r.status, r.checked_in_at, r.method]
            : [`reg_${r.id}`, r.display_name, r.email, r.status, r.created_at, r.cancelled_at, r.checked_in_at];
        if (!out.write(`${record.map(csvCell).join(',')}\n`)) await once(out, 'drain');
      }
      total += rows.length;
      if (rows.length < PAGE) break;
      afterId = rows[rows.length - 1].id;
    }
    out.end();
    await once(out, 'finish');
    await query(
      pool,
      `UPDATE report_jobs SET status = 'DONE', artifact_key = ?, row_count = ?, completed_at = UTC_TIMESTAMP(3),
              expires_at = UTC_TIMESTAMP(3) + INTERVAL ? HOUR WHERE id = ?`,
      [artifactKey, total, env.REPORT_TTL_HOURS, reportId],
    );
    logger.info({ report_id: reportId, rows: total }, 'report exported');
    return { rows: total };
  } catch (err) {
    out.destroy();
    await fs.promises.rm(file, { force: true });
    await query(pool, "UPDATE report_jobs SET status = 'FAILED', error = ? WHERE id = ?", [String(err.message).slice(0, 290), reportId]);
    throw err;
  }
}

/** Deletes expired artifacts and marks their jobs EXPIRED. */
export async function expireReportArtifacts() {
  const rows = await query(pool, "SELECT id, artifact_key FROM report_jobs WHERE status = 'DONE' AND expires_at <= UTC_TIMESTAMP(3)");
  for (const r of rows) {
    if (r.artifact_key) await fs.promises.rm(path.join(env.REPORT_STORAGE_PATH, path.basename(r.artifact_key)), { force: true });
    await query(pool, "UPDATE report_jobs SET status = 'EXPIRED' WHERE id = ? AND status = 'DONE'", [r.id]);
  }
  return { expired: rows.length };
}
