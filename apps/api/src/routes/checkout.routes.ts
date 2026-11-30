import { Router, type NextFunction, type Request, type Response } from 'express';
import { ZodError } from 'zod';
import { createIpRateLimiter } from '../middleware/rateLimit';
import {
  CheckoutError,
  comparePublicCheckoutRates,
  confirmPublicCheckoutSchema,
  confirmPublicCheckoutSession,
  getPublicCheckoutSession,
  publicCheckoutRatesSchema,
} from '../services/partnerCheckout.service';
import { WalletError } from '../services/wallet.service';
import { OriginRegionError } from '../utils/originGuard';

const router = Router();

const checkoutRateLimiter = createIpRateLimiter({
  windowMs: 60_000,
  maxRequests: 120,
  keyPrefix: 'checkout',
});

router.use(checkoutRateLimiter.middleware);

function handleError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof ZodError) {
    res.status(400).json({
      error: err.issues[0]?.message || 'Validation failed',
      issues: err.issues,
    });
    return;
  }
  if (err instanceof CheckoutError || err instanceof OriginRegionError || err instanceof WalletError) {
    res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
      ...('details' in err && err.details ? { details: err.details } : {}),
    });
    return;
  }
  next(err);
}

router.get('/:token', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const session = await getPublicCheckoutSession(String(req.params.token));
    res.json({ session });
  } catch (err) {
    handleError(err, res, next);
  }
});

router.post('/:token/rates', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = publicCheckoutRatesSchema.parse(req.body ?? {});
    const result = await comparePublicCheckoutRates(String(req.params.token), body);
    res.json(result);
  } catch (err) {
    handleError(err, res, next);
  }
});

router.post('/:token/confirm', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = confirmPublicCheckoutSchema.parse(req.body);
    const receipt = await confirmPublicCheckoutSession(String(req.params.token), body);
    res.json(receipt);
  } catch (err) {
    handleError(err, res, next);
  }
});

export { router as checkoutRouter };
