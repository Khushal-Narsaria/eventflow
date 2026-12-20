import { Worker } from 'bullmq';
import { QUEUE_NAME, createBullConnection, getQueue, closeRedis } from '@eventflow/api/config/redis.js';
import { closePool } from '@eventflow/api/config/db.js';
import { processJob } from './jobs/handlers.js';
import { startOutboxPublisher } from './outbox/publisher.js';
import { logger } from './logger.js';

const queue = getQueue();

// Repeatable maintenance jobs (bounded retries via default options).
await queue.upsertJobScheduler('expire-offers', { every: 30_000 }, { name: 'expire-offers' });
await queue.upsertJobScheduler('promote-sweep', { every: 60_000 }, { name: 'promote-sweep' });
await queue.upsertJobScheduler('refresh-metrics', { every: 10 * 60_000 }, { name: 'refresh-metrics' });
await queue.upsertJobScheduler('expire-reports', { every: 60 * 60_000 }, { name: 'expire-reports' });

const worker = new Worker(QUEUE_NAME, processJob, {
  connection: createBullConnection(),
  concurrency: 8,
});

worker.on('failed', (job, err) => {
  logger.warn({ job_id: job?.id, job: job?.name, attempts: job?.attemptsMade, err: err.message }, 'job failed');
});
worker.on('error', (err) => logger.error({ err: err.message }, 'worker error'));

const stopPublisher = startOutboxPublisher(queue);
logger.info({ queue: QUEUE_NAME }, 'EventFlow worker started');

async function shutdown(signal) {
  logger.info({ signal }, 'worker shutting down');
  stopPublisher();
  await worker.close();
  await Promise.allSettled([closeRedis(), closePool()]);
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
