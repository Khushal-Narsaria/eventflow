import http from 'node:http';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { closePool } from './config/db.js';
import { closeRedis } from './config/redis.js';
import { createApp } from './app.js';
import { attachRealtime, closeRealtime } from './services/realtime.service.js';

const app = createApp();
const server = http.createServer(app);
attachRealtime(server);

server.listen(env.API_PORT, () => {
  logger.info({ port: env.API_PORT, origins: env.WEB_ORIGINS }, 'EventFlow API listening');
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  server.close();
  await closeRealtime();
  await Promise.allSettled([closePool(), closeRedis()]);
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
