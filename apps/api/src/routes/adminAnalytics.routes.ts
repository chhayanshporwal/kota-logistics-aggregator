import { Router, type Response } from 'express';
import { z } from 'zod';
import { authenticate, requireRole } from '../middleware/auth';
import {
  AnalyticsError,
  analyticsExportQuerySchema,
  analyticsOverviewQuerySchema,
  exportAdminCsv,
  getAdminAnalyticsOverview,
  updateVendorKycStatus,
  vendorKycUpdateSchema,
} from '../services/analytics.service';
import { wrap } from '../utils/asyncWrap';

const uuidSchema = z.string().uuid('Invalid vendor user ID');

function handleServiceError(res: Response, err: unknown): boolean {
  if (err instanceof AnalyticsError) {
    res.status(err.statusCode).json({ error: err.message, code: err.code });
    return true;
  }
  return false;
}

const adminAnalyticsRouter = Router();
adminAnalyticsRouter.use(authenticate, requireRole('SUPER_ADMIN'));

adminAnalyticsRouter.get(
  '/analytics/overview',
  wrap(async (req, res) => {
    const parsed = analyticsOverviewQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    const overview = await getAdminAnalyticsOverview(parsed.data.window);
    res.json(overview);
  }),
);

adminAnalyticsRouter.get(
  '/analytics/export',
  wrap(async (req, res) => {
    const parsed = analyticsExportQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    const { filename, csv } = await exportAdminCsv(parsed.data.type, parsed.data.window);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csv);
  }),
);

adminAnalyticsRouter.patch(
  '/vendors/:id/kyc',
  wrap(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid vendor user ID' });
      return;
    }

    const parsed = vendorKycUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    try {
      const result = await updateVendorKycStatus(
        { userId: req.user!.userId, ipAddress: req.ip },
        idCheck.data,
        parsed.data,
      );
      res.json(result);
    } catch (err) {
      if (handleServiceError(res, err)) return;
      throw err;
    }
  }),
);

export { adminAnalyticsRouter };
