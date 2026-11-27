import { Router, type Response } from 'express';
import { z } from 'zod';
import { authenticate, requireRole } from '../middleware/auth';
import {
  acceptDiscrepancy,
  DiscrepancyError,
  disputeDiscrepancy,
  disputeDiscrepancySchema,
  listDiscrepanciesForActor,
  listDiscrepanciesQuerySchema,
  resolveDiscrepancyByAdmin,
  resolveDiscrepancySchema,
} from '../services/discrepancy.service';
import { WalletError } from '../services/wallet.service';
import { wrap } from '../utils/asyncWrap';

const uuidSchema = z.string().uuid('Invalid discrepancy ID');

function handleDiscrepancyError(res: Response, err: unknown): boolean {
  if (err instanceof DiscrepancyError || err instanceof WalletError) {
    res.status(err.statusCode).json({ error: err.message, code: err.code });
    return true;
  }
  return false;
}

const discrepanciesRouter = Router();
discrepanciesRouter.use(authenticate);

discrepanciesRouter.get(
  '/',
  requireRole('RETAIL_CUSTOMER', 'VENDOR', 'HUB_OPERATOR', 'SUPER_ADMIN'),
  wrap(async (req, res) => {
    const parsed = listDiscrepanciesQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }
    const discrepancies = await listDiscrepanciesForActor(
      { userId: req.user!.userId, role: req.user!.role },
      parsed.data.status,
    );
    res.json({ discrepancies });
  }),
);

discrepanciesRouter.post(
  '/:id/accept',
  requireRole('RETAIL_CUSTOMER', 'VENDOR', 'SUPER_ADMIN'),
  wrap(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid discrepancy ID' });
      return;
    }

    try {
      const result = await acceptDiscrepancy(
        { userId: req.user!.userId, role: req.user!.role, ipAddress: req.ip },
        idCheck.data,
      );
      res.json(result);
    } catch (err) {
      if (handleDiscrepancyError(res, err)) return;
      throw err;
    }
  }),
);

discrepanciesRouter.post(
  '/:id/dispute',
  requireRole('RETAIL_CUSTOMER', 'VENDOR', 'SUPER_ADMIN'),
  wrap(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid discrepancy ID' });
      return;
    }

    const parsed = disputeDiscrepancySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    try {
      const discrepancy = await disputeDiscrepancy(
        { userId: req.user!.userId, role: req.user!.role, ipAddress: req.ip },
        idCheck.data,
        parsed.data.disputeReason,
      );
      res.json({ discrepancy });
    } catch (err) {
      if (handleDiscrepancyError(res, err)) return;
      throw err;
    }
  }),
);

const adminDiscrepanciesRouter = Router();
adminDiscrepanciesRouter.use(authenticate, requireRole('SUPER_ADMIN'));

adminDiscrepanciesRouter.post(
  '/:id/resolve',
  wrap(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid discrepancy ID' });
      return;
    }

    const parsed = resolveDiscrepancySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    try {
      const result = await resolveDiscrepancyByAdmin(
        { userId: req.user!.userId, role: req.user!.role, ipAddress: req.ip },
        idCheck.data,
        parsed.data,
      );
      res.json(result);
    } catch (err) {
      if (handleDiscrepancyError(res, err)) return;
      throw err;
    }
  }),
);

export { adminDiscrepanciesRouter, discrepanciesRouter };
