
import express from 'express';
import pool from './src/config/db.js';
import { apiRouter } from './src/routes.js';
import { pathToFileURL } from 'node:url';
import {podPageRouter} from './src/podRoutes.js';
import {startOverdueNotifier} from './src/services/overdueNotifications.js';
import {createAuthFailureLimiter} from './src/middleware/rateLimit.js';

export function createApp(database = pool, insightService, limiterOptions) {
const app = express();
const PORT = Number(process.env.PORT) || 3001;
const authLimiter = createAuthFailureLimiter(limiterOptions);

app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(self), geolocation=(self), microphone=()',
  });
  if (req.secure || process.env.NODE_ENV === 'production' || process.env.PUBLIC_BASE_URL?.startsWith('https://')) {
    res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});
app.use(authLimiter);
app.use(express.json({limit: '64kb'}));

// Existing health check
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'DeliverFlow API'
  });
});

// Development-only database health check
if (process.env.NODE_ENV !== 'production') {
  app.get('/api/db-health', async (req, res) => {
    try {
      await database.query('SELECT 1');

      res.json({
        status: 'ok',
        database: 'connected'
      });
    } catch (error) {
      console.error('Database health check failed:', error);

      res.status(503).json({
        status: 'error',
        database: 'unavailable'
      });
    }
  });
}

app.use('/pod',podPageRouter(database));
app.use('/api', apiRouter(database, insightService));
app.use((req, res) => res.status(404).json({error: 'Endpoint not found'}));
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  let status = error.status ?? 500;
  let message = error.message;
  if (error.code === '23505') { status = 409; message = 'Duplicate record or decision'; }
  if (['23503', '23514', '22P02', '22003', '22007', '22008'].includes(error.code)) { status = 400; message = 'Invalid data or reference'; }
  if (['40P01', '40001', '55P03', '57014'].includes(error.code)) { status = 409; message = 'Operation conflicted or timed out; retry'; }
  if (status >= 500) {
    console.error('API operation failed:', error.code ?? error.name);
    message = 'Internal server error';
  }
  res.status(status).json({error: message});
});
return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
const app = createApp();
const PORT = Number(process.env.PORT) || 3001;
const server = app.listen(PORT, '127.0.0.1', () => {
  console.log(`DeliverFlow API: http://127.0.0.1:${PORT}`);
});
const stopOverdue=startOverdueNotifier(pool);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  server.close(() => stopOverdue().then(()=>pool.end()).then(() => process.exit(0)));
});
}
