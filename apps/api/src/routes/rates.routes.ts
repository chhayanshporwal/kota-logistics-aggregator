import { Router } from 'express';
import { optionalAuthenticate } from '../middleware/auth';
import { createIpRateLimiter } from '../middleware/rateLimit';
import { compareRates, rateCompareSchema } from '../services/rateComparison.service';
import { wrap } from '../utils/asyncWrap';

export const ratesRateLimiter = createIpRateLimiter({
  windowMs: 60_000,
  maxRequests: 60,
  keyPrefix: 'rates_compare',
});

const router = Router();

router.post(
  '/compare',
  ratesRateLimiter.middleware,
  optionalAuthenticate,
  wrap(async (req, res) => {
    const parsed = rateCompareSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    const result = await compareRates(parsed.data, {
      userRole: req.user?.role,
    });

    res.json(result);
  }),
);

export { router as ratesRouter };
