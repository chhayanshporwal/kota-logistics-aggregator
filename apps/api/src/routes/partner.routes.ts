import { Router, type NextFunction, type Request, type Response } from 'express';
import { ZodError } from 'zod';
import { authenticatePartnerApiKey } from '../middleware/partnerAuth';
import {
  CheckoutError,
  comparePartnerRates,
  createPartnerCheckoutSession,
  createPartnerCheckoutSessionSchema,
  createPartnerDirectShipment,
  getPartnerShipmentByExternalOrderId,
  partnerDirectShipmentSchema,
} from '../services/partnerCheckout.service';
import { rateCompareSchema } from '../services/rateComparison.service';
import { ShipmentError } from '../services/shipment.service';
import { WalletError } from '../services/wallet.service';
import { OriginRegionError } from '../utils/originGuard';

const router = Router();

router.use(authenticatePartnerApiKey);

function handleError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof ZodError) {
    res.status(400).json({
      error: err.issues[0]?.message || 'Validation failed',
      issues: err.issues,
    });
    return;
  }
  if (
    err instanceof CheckoutError ||
    err instanceof OriginRegionError ||
    err instanceof ShipmentError ||
    err instanceof WalletError
  ) {
    res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
      ...('details' in err && err.details ? { details: err.details } : {}),
    });
    return;
  }
  next(err);
}

router.post('/checkout-sessions', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = createPartnerCheckoutSessionSchema.parse(req.body);
    const result = await createPartnerCheckoutSession(req.partnerVendor!.userId, body);
    res.status(result.idempotentReplay ? 200 : 201).json(result);
  } catch (err) {
    handleError(err, res, next);
  }
});

router.post('/rates', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = rateCompareSchema.parse(req.body);
    const result = await comparePartnerRates(body);
    res.json(result);
  } catch (err) {
    handleError(err, res, next);
  }
});

router.post('/shipments', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const idempotencyKey = req.header('idempotency-key') || '';
    const body = partnerDirectShipmentSchema.parse(req.body);
    const result = await createPartnerDirectShipment(
      req.partnerVendor!.userId,
      idempotencyKey,
      body,
    );
    res.status(result.idempotentReplay ? 200 : 201).json(result);
  } catch (err) {
    handleError(err, res, next);
  }
});

router.get('/shipments/:externalOrderId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await getPartnerShipmentByExternalOrderId(
      req.partnerVendor!.userId,
      String(req.params.externalOrderId),
    );
    res.json(result);
  } catch (err) {
    handleError(err, res, next);
  }
});

export { router as partnerRouter };
