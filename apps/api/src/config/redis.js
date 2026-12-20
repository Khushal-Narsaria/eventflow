import { Redis } from 'ioredis';
import { Queue } from 'bullmq';
import { env } from './env.js';

export const QUEUE_NAME = 'eventflow-jobs';

let client;
export function getRedis() {
  if (!client) {
    client = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2, enableOfflineQueue: true, lazyConnect: false });
    client.on('error', () => {
      /* surfaced through /health/ready; avoid log spam */
    });
  }
  return client;
}

/** BullMQ requires maxRetriesPerRequest = null on its own connections. */
export function createBullConnection() {
  return new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
}

let queue;
export function getQueue() {
  if (!queue) queue = new Queue(QUEUE_NAME, { connection: createBullConnection() });
  return queue;
}

export async function closeRedis() {
  if (queue) await queue.close();
  if (client) await client.quit();
  queue = undefined;
  client = undefined;
}
