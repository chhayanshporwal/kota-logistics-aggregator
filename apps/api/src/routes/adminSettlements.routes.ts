import { Router, type NextFunction, type Request, type Response } from 'express';
import { ZodError } from 'zod';
import { authenticate, requireRole } from '../middleware/auth';
import {
  adminSplitsFilterSchema,
  createCarrierSettlementBatch,
  createCarrierSettlementBatchSchema,
  exportAdminPartnerSplitsCsv,
  listAdminPartnerSplits,
  PartnerSplitError,
} from '../services/partnerSplit.service';

const router = Router();

router.use(authenticate, requireRole('SUPER_ADMIN'));

function handleError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof ZodError) {
    res.status(400).json({
      error: err.issues[0]?.message || 'Validation failed',
      issues: err.issues,
    });
    return;
  }
  if (err instanceof PartnerSplitError) {
    res.status(err.statusCode).json({ error: err.message, code: err.code });
    return;
  }
  next(err);
}

router.get('/splits/export', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const filters = adminSplitsFilterSchema.parse(req.query);
    const csv = await exportAdminPartnerSplitsCsv(filters);
    const dateStamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="mca-partner-splits-${dateStamp}.csv"`,
    );
    res.send(csv);
  } catch (err) {
    handleError(err, res, next);
  }
});

router.get('/splits', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const filters = adminSplitsFilterSchema.parse(req.query);
    const result = await listAdminPartnerSplits(filters);
    res.json(result);
  } catch (err) {
    handleError(err, res, next);
  }
});

router.post('/carrier-batches', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const idempotencyKey = req.header('idempotency-key') || '';
    const body = createCarrierSettlementBatchSchema.parse(req.body);
    const result = await createCarrierSettlementBatch(
      { userId: req.user!.userId, role: req.user!.role, ipAddress: req.ip },
      idempotencyKey,
      body,
    );
    res.status(result.idempotentReplay ? 200 : 201).json(result);
  } catch (err) {
    handleError(err, res, next);
  }
});

export { router as adminSettlementsRouter };
