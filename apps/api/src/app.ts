import express, { type NextFunction, type Request, type Response } from 'express';
import compression from 'compression';
import cors from 'cors';
import helmet from 'helmet';
import multer from 'multer';
import { env } from './config/env';
import { authRouter } from './routes/auth.routes';
import { adminAnalyticsRouter } from './routes/adminAnalytics.routes';
import { adminCarriersRouter } from './routes/adminCarriers.routes';
import { adminClaimsRouter, claimsRouter } from './routes/claims.routes';
import { adminSettlementsRouter } from './routes/adminSettlements.routes';
import { adminShipmentsRouter } from './routes/adminShipments.routes';
import { checkoutRouter } from './routes/checkout.routes';
import {
  adminDiscrepanciesRouter,
  discrepanciesRouter,
} from './routes/discrepancies.routes';
import { hubRouter } from './routes/hub.routes';
import { adminInvoicesRouter, invoicesRouter } from './routes/invoices.routes';
import { ndrRouter } from './routes/ndr.routes';
import { notificationsRouter } from './routes/notifications.routes';
import { partnerRouter } from './routes/partner.routes';
import { ratesRouter } from './routes/rates.routes';
import { adminRemittancesRouter, remittancesRouter } from './routes/remittances.routes';
import { vendorIntegrationsRouter } from './routes/vendorIntegrations.routes';
import { walletRouter } from './routes/wallet.routes';
import { shipmentsRouter } from './routes/shipments.routes';
import { trackRouter } from './routes/track.routes';
import { webhooksRouter, type RequestWithRawBody } from './routes/webhooks.routes';
import { authenticate, requireRole } from './middleware/auth';

const app = express();

app.use(helmet());
app.use(compression());
app.use(
  cors({
    origin: env.webOrigin.split(',').map((o) => o.trim()),
    credentials: true,
  }),
);
app.use(
  express.json({
    limit: '2mb',
    verify: (req, _res, buf) => {
      (req as RequestWithRawBody).rawBody = buf;
    },
  }),
);
app.use(express.text({ type: 'text/csv', limit: '2mb' }));

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

app.use('/api/v1/auth', authRouter);
app.use('/api/v1/admin', adminAnalyticsRouter);
app.use('/api/v1/admin/carriers', adminCarriersRouter);
app.use('/api/v1/admin/claims', adminClaimsRouter);
app.use('/api/v1/admin/discrepancies', adminDiscrepanciesRouter);
app.use('/api/v1/admin/invoices', adminInvoicesRouter);
app.use('/api/v1/admin/remittances', adminRemittancesRouter);
app.use('/api/v1/admin/settlements', adminSettlementsRouter);
app.use('/api/v1/admin/shipments', adminShipmentsRouter);
app.use('/api/v1/checkout', checkoutRouter);
app.use('/api/v1/claims', claimsRouter);
app.use('/api/v1/discrepancies', discrepanciesRouter);
app.use('/api/v1/hub', hubRouter);
app.use('/api/v1/invoices', invoicesRouter);
app.use('/api/v1/ndr', ndrRouter);
app.use('/api/v1/notifications', notificationsRouter);
app.use('/api/v1/partner', partnerRouter);
app.use('/api/v1/rates', ratesRouter);
app.use('/api/v1/remittances', remittancesRouter);
app.use('/api/v1/vendor/integrations', vendorIntegrationsRouter);
app.use('/api/v1/wallet', walletRouter);
app.use('/api/v1/shipments', shipmentsRouter);
app.use('/api/v1/track', trackRouter);
app.use('/api/v1/webhooks', webhooksRouter);

// Admin RBAC smoke-check route
app.get('/api/v1/admin/ping', authenticate, requireRole('SUPER_ADMIN'), (req, res) => {
  res.json({ ok: true, role: req.user!.role });
});

// Global error handler
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({ error: 'Uploaded file exceeds 2 MB limit' });
      return;
    }
    res.status(400).json({ error: err.message });
    return;
  }
  if (err instanceof SyntaxError && 'status' in err && (err as { status?: number }).status === 400) {
    res.status(400).json({ error: 'Invalid JSON payload' });
    return;
  }
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

export { app };
