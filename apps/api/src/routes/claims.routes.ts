import { Router, type Response } from 'express';
import { z } from 'zod';
import { authenticate, requireRole } from '../middleware/auth';
import {
  adjudicateClaim,
  adjudicateClaimSchema,
  ClaimError,
  createClaimSchema,
  listClaimsForActor,
  listClaimsQuerySchema,
  submitShipmentClaim,
} from '../services/claim.service';
import { WalletError } from '../services/wallet.service';
import { wrap } from '../utils/asyncWrap';

const uuidSchema = z.string().uuid('Invalid claim ID');

function handleServiceError(res: Response, err: unknown): boolean {
  if (err instanceof ClaimError || err instanceof WalletError) {
    res.status(err.statusCode).json({ error: err.message, code: err.code });
    return true;
  }
  return false;
}

const claimsRouter = Router();
claimsRouter.use(authenticate, requireRole('RETAIL_CUSTOMER', 'VENDOR', 'SUPER_ADMIN'));

claimsRouter.post(
  '/',
  wrap(async (req, res) => {
    const idempotencyKey = req.header('Idempotency-Key')?.trim();
    if (!idempotencyKey) {
      res.status(400).json({ error: 'Idempotency-Key header is required' });
      return;
    }

    const parsed = createClaimSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    try {
      const result = await submitShipmentClaim(
        { userId: req.user!.userId, role: req.user!.role, ipAddress: req.ip },
        idempotencyKey,
        parsed.data,
      );
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      if (handleServiceError(res, err)) return;
      throw err;
    }
  }),
);

claimsRouter.get(
  '/',
  wrap(async (req, res) => {
    const parsed = listClaimsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    const result = await listClaimsForActor(
      { userId: req.user!.userId, role: req.user!.role },
      parsed.data,
    );
    res.json(result);
  }),
);

const adminClaimsRouter = Router();
adminClaimsRouter.use(authenticate, requireRole('SUPER_ADMIN'));

adminClaimsRouter.get(
  '/',
  wrap(async (req, res) => {
    const parsed = listClaimsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    const result = await listClaimsForActor(
      { userId: req.user!.userId, role: req.user!.role },
      parsed.data,
    );
    res.json(result);
  }),
);

adminClaimsRouter.post(
  '/:id/adjudicate',
  wrap(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid claim ID' });
      return;
    }

    const parsed = adjudicateClaimSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    try {
      const result = await adjudicateClaim(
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

export { claimsRouter, adminClaimsRouter };
