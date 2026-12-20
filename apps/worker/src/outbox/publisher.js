import { pool } from '@eventflow/api/config/db.js';
import { query } from '@eventflow/api/repositories/base.js';
import { logger } from '../logger.js';

export const JOB_OPTIONS = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 2000 },
  removeOnComplete: { age: 24 * 3600, count: 5000 },
  removeOnFail: { age: 7 * 24 * 3600 },
};

/**
 * Polls unpublished outbox rows and enqueues them with the outbox id as the stable job id.
 * If the process dies between add() and the published_at update, the next poll re-adds the
 * same job id, which BullMQ deduplicates; handlers are idempotent regardless (at-least-once).
 */
export async function publishPending(queue, { batchSize = 100 } = {}) {
  const rows = await query(
    pool,
    `SELECT id, type, payload_json FROM outbox_events WHERE published_at IS NULL ORDER BY id LIMIT ${Number(batchSize) | 0}`,
  );
  for (const row of rows) {
    await queue.add(row.type, { outbox_id: row.id, ...row.payload_json }, { ...JOB_OPTIONS, jobId: `outbox-${row.id}` });
    await query(pool, 'UPDATE outbox_events SET published_at = UTC_TIMESTAMP(3) WHERE id = ? AND published_at IS NULL', [row.id]);
  }
  if (rows.length) logger.debug({ count: rows.length }, 'outbox published');
  return rows.length;
}

export function startOutboxPublisher(queue, { intervalMs = 500 } = {}) {
  let running = false;
  let stopped = false;
  const tick = async () => {
    if (running || stopped) return;
    running = true;
    try {
      while ((await publishPending(queue)) > 0 && !stopped) {
        /* drain backlog */
      }
    } catch (err) {
      logger.error({ err: err.message }, 'outbox publish failed');
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, intervalMs);
  tick();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
