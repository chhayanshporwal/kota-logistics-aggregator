import { Router, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { authenticate, requireRole } from '../middleware/auth';
import {
  createCodRemittanceBatch,
  createRemittanceSchema,
  exportRemittanceNeftCsv,
  importCarrierCodSettlement,
  importSettlementJsonSchema,
  listRemittancesForActor,
  listRemittancesQuerySchema,
  parseCarrierSettlementCsv,
  previewEligibleCodRemittances,
  RemittanceError,
  settleCodRemittanceBatch,
  settleRemittanceSchema,
} from '../services/remittance.service';
import { WalletError } from '../services/wallet.service';
import { wrap } from '../utils/asyncWrap';

const uuidSchema = z.string().uuid('Invalid remittance batch ID');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 }, // 2 MB cap
});

function handleServiceError(res: Response, err: unknown): boolean {
  if (err instanceof RemittanceError || err instanceof WalletError) {
    res.status(err.statusCode).json({ error: err.message, code: err.code });
    return true;
  }
  return false;
}

const remittancesRouter = Router();
remittancesRouter.use(authenticate, requireRole('VENDOR', 'SUPER_ADMIN'));

remittancesRouter.get(
  '/',
  wrap(async (req, res) => {
    const parsed = listRemittancesQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    const result = await listRemittancesForActor(
      { userId: req.user!.userId, role: req.user!.role },
      parsed.data,
    );
    res.json(result);
  }),
);

const adminRemittancesRouter = Router();
adminRemittancesRouter.use(authenticate, requireRole('SUPER_ADMIN'));

adminRemittancesRouter.get(
  '/preview',
  wrap(async (_req, res) => {
    const previews = await previewEligibleCodRemittances();
    res.json({ previews });
  }),
);

adminRemittancesRouter.post(
  '/import',
  upload.single('file'),
  wrap(async (req, res) => {
    try {
      let rows;
      if (req.file) {
        rows = parseCarrierSettlementCsv(req.file.buffer.toString('utf8'));
      } else if (typeof req.body === 'string' && req.body.trim().length > 0) {
        rows = parseCarrierSettlementCsv(req.body);
      } else {
        const parsed = importSettlementJsonSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
          return;
        }
        rows = parsed.data.settlements;
      }

      const result = await importCarrierCodSettlement(
        { userId: req.user!.userId, ipAddress: req.ip },
        rows,
      );
      res.json(result);
    } catch (err) {
      if (handleServiceError(res, err)) return;
      throw err;
    }
  }),
);

adminRemittancesRouter.get(
  '/',
  wrap(async (req, res) => {
    const parsed = listRemittancesQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    const result = await listRemittancesForActor(
      { userId: req.user!.userId, role: req.user!.role },
      parsed.data,
    );
    res.json(result);
  }),
);

adminRemittancesRouter.post(
  '/',
  wrap(async (req, res) => {
    const idempotencyKey = req.header('Idempotency-Key')?.trim();
    if (!idempotencyKey) {
      res.status(400).json({ error: 'Idempotency-Key header is required' });
      return;
    }

    const parsed = createRemittanceSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    try {
      const result = await createCodRemittanceBatch(
        { userId: req.user!.userId, ipAddress: req.ip },
        {
          vendorUserId: parsed.data.vendorUserId,
          shipmentIds: parsed.data.shipmentIds,
          idempotencyKey,
          notes: parsed.data.notes,
        },
      );
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      if (handleServiceError(res, err)) return;
      throw err;
    }
  }),
);

adminRemittancesRouter.post(
  '/:id/settle',
  wrap(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid remittance batch ID' });
      return;
    }

    const parsed = settleRemittanceSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    try {
      const result = await settleCodRemittanceBatch(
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

adminRemittancesRouter.get(
  '/:id/neft-csv',
  wrap(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid remittance batch ID' });
      return;
    }

    try {
      const { filename, csv } = await exportRemittanceNeftCsv(idCheck.data);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(csv);
    } catch (err) {
      if (handleServiceError(res, err)) return;
      throw err;
    }
  }),
);

export { remittancesRouter, adminRemittancesRouter };
