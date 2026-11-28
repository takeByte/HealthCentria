import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import morgan from 'morgan';
import { env } from './config/env.js';
import { API_BASE } from './hypermedia/link.js';
import { hypermedia, skipUploadThing } from './hypermedia/middleware.js';
import { dbGate } from './middleware/dbGate.js';
import { apiLimiter } from './middleware/rateLimit.js';
import { errorHandler } from './middleware/errorHandler.js';
import { notFound } from './middleware/notFound.js';
import { requestContext } from './middleware/requestContext.js';
import { apiRouter } from './routes/index.js';
import { uploadthingHandler } from './uploadthing/handler.js';

export function createApp() {
  const app = express();

  // BUSINESS LOGIC: every JSON response carries the next-step links. Mounted
  // first so that errors raised by anything below are linked too.
  app.use(skipUploadThing(hypermedia));

  // Only meaningful when this server renders HTML; the SPA is served by Vite.
  // Kept in sync so an eventual single-origin deploy can load the widget.
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          ...helmet.contentSecurityPolicy.getDefaultDirectives(),
          'script-src': [
            "'self'",
            'https://www.google.com/recaptcha/',
            'https://www.gstatic.com/recaptcha/',
          ],
          'frame-src': ["'self'", 'https://www.google.com/recaptcha/'],
        },
      },
    }),
  );
  // Required behind Nginx/Render/Railway: without it rate limits and activity
  // logs see the proxy's IP instead of the client's.
  if (env.TRUST_PROXY > 0) app.set('trust proxy', env.TRUST_PROXY);
  app.use(cors({ origin: env.CLIENT_URL, exposedHeaders: ['Content-Disposition'] }));
  app.use(express.json());
  app.use(morgan(env.NODE_ENV === 'production' ? 'combined' : 'dev'));
  // Client IP + user agent for every activity entry written downstream.
  app.use(requestContext);

  // Catch-all rate limit. Before dbGate so a flood is refused without waiting on the database.
  app.use(API_BASE, apiLimiter);

  // Requests that need the database wait briefly for the initial connection
  // instead of failing during the ~1 s handshake. Health and navigation are exempt.
  app.use(API_BASE, dbGate);

  // UploadThing handshake + completion webhook. Auth lives in the file router.
  app.use(`${API_BASE}/uploadthing`, uploadthingHandler);

  // The whole REST API is versioned: <host>/api/v1/<endpoint>.
  app.use(API_BASE, apiRouter);

  app.use(notFound);
  app.use(errorHandler);

  return app;
}
