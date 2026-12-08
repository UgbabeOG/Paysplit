import 'dotenv/config';
import path from 'node:path';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { createDatabase } from './src/server/db/client.ts';
import { createPaySplitApp } from './src/server/app.ts';
import { PaystackProvider } from './src/server/providers/paystack.ts';
import { DojahKycProvider } from './src/server/providers/dojah.ts';
import { NotificationService } from './src/server/providers/resend.ts';
import { logger } from './src/server/utils/logger.ts';

async function startServer() {
  const port = Number(process.env.PORT || 3000);
  const db = await createDatabase();
  const paymentProvider = new PaystackProvider();
  const kycProvider = new DojahKycProvider();
  const notifications = new NotificationService(db);

  const app = createPaySplitApp({
    db,
    paymentProvider,
    kycProvider,
    notifications,
  });

  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = app.listen(port, '0.0.0.0', () => {
    logger.info('paysplit_server_started', {
      port,
      databaseMode: db.mode,
      env: isProd ? 'production' : 'development',
    });
  });

  const shutdown = async (signal: string) => {
    logger.info('paysplit_server_shutting_down', { signal });
    server.close(async () => {
      await db.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

startServer().catch((err) => {
  logger.error('paysplit_server_fatal', {
    message: err instanceof Error ? err.message : 'Startup error',
  });
  process.exit(1);
});
