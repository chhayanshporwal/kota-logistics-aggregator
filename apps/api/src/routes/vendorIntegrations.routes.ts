import { Router, type NextFunction, type Request, type Response } from 'express';
import { ZodError } from 'zod';
import { authenticate, requireRole } from '../middleware/auth';
import { listVendorPartnerSplits, listVendorSplitsQuerySchema } from '../services/partnerSplit.service';
import {
  createApiKeySchema,
  createVendorApiKey,
  getVendorIntegrationsOverview,
  revokeVendorApiKey,
  simulateCheckoutSchema,
  simulateVendorCheckoutSession,
  updateVendorWebhookConfig,
  updateWebhookConfigSchema,
  VendorIntegrationError,
} from '../services/vendorIntegrations.service';
import { OriginRegionError } from '../utils/originGuard';

const router = Router();

router.use(authenticate, requireRole('VENDOR', 'SUPER_ADMIN'));

function handleError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof ZodError) {
    res.status(400).json({
      error: err.issues[0]?.message || 'Validation failed',
      issues: err.issues,
    });
    return;
  }
  if (err instanceof VendorIntegrationError || err instanceof OriginRegionError) {
    res.status(err.statusCode).json({ error: err.message, code: err.code });
    return;
  }
  next(err);
}

router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const overview = await getVendorIntegrationsOverview(req.user!.userId);
    res.json(overview);
  } catch (err) {
    handleError(err, res, next);
  }
});

router.post('/keys', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = createApiKeySchema.parse(req.body);
    const created = await createVendorApiKey(req.user!.userId, body);
    res.status(201).json(created);
  } catch (err) {
    handleError(err, res, next);
  }
});

router.delete('/keys/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const result = await revokeVendorApiKey(req.user!.userId, id);
    res.json(result);
  } catch (err) {
    handleError(err, res, next);
  }
});

router.put('/webhook', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = updateWebhookConfigSchema.parse(req.body);
    const updated = await updateVendorWebhookConfig(req.user!.userId, body);
    res.json(updated);
  } catch (err) {
    handleError(err, res, next);
  }
});

router.get('/splits', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const query = listVendorSplitsQuerySchema.parse(req.query);
    const result = await listVendorPartnerSplits(req.user!.userId, query);
    res.json(result);
  } catch (err) {
    handleError(err, res, next);
  }
});

router.post('/simulate-checkout', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = simulateCheckoutSchema.parse(req.body ?? {});
    const result = await simulateVendorCheckoutSession(req.user!.userId, body);
    res.status(201).json(result);
  } catch (err) {
    handleError(err, res, next);
  }
});

export { router as vendorIntegrationsRouter };
