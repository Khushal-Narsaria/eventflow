import express from 'express';
import cookieParser from 'cookie-parser';
import { corsMiddleware, helmetMiddleware } from './middleware/security.js';
import { requestId, httpLogger, timing } from './middleware/requestContext.js';
import { errorHandler, notFoundHandler } from './middleware/errors.js';
import { buildRouter } from './routes/index.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // behind one reverse proxy / load balancer in deployment

  app.use(requestId);
  app.use(httpLogger);
  app.use(timing);
  app.use(helmetMiddleware);
  app.use(corsMiddleware);
  app.use(express.json({ limit: '32kb' })); // oversized payloads -> 413
  app.use(cookieParser());

  app.use(buildRouter());

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
