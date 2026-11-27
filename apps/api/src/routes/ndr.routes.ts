import { Router, type Response } from 'express';
import { z } from 'zod';
import { authenticate, requireRole } from '../middleware/auth';
import {
  listNdrCasesForActor,
  listNdrQuerySchema,
  ndrActionSchema,
  NdrError,
  submitNdrAction,
} from '../services/ndrReturn.service';
import { wrap } from '../utils/asyncWrap';

const router = Router();
const uuidSchema = z.string().uuid('Invalid NDR case ID');

function handleNdrError(res: Response, err: unknown): boolean {
  if (err instanceof NdrError) {
    res.status(err.statusCode).json({ error: err.message, code: err.code });
    return true;
  }
  return false;
}

router.use(authenticate);

router.get(
  '/',
  requireRole('RETAIL_CUSTOMER', 'VENDOR', 'HUB_OPERATOR', 'SUPER_ADMIN'),
  wrap(async (req, res) => {
    const parsed = listNdrQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    const ndrCases = await listNdrCasesForActor(
      { userId: req.user!.userId, role: req.user!.role },
      parsed.data.status,
    );
    res.json({ ndrCases });
  }),
);

router.post(
  '/:id/action',
  requireRole('RETAIL_CUSTOMER', 'VENDOR', 'HUB_OPERATOR', 'SUPER_ADMIN'),
  wrap(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid NDR case ID' });
      return;
    }

    const parsed = ndrActionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    try {
      const result = await submitNdrAction(
        { userId: req.user!.userId, role: req.user!.role, ipAddress: req.ip },
        idCheck.data,
        parsed.data,
      );
      res.json(result);
    } catch (err) {
      if (handleNdrError(res, err)) return;
      throw err;
    }
  }),
);

export { router as ndrRouter };
