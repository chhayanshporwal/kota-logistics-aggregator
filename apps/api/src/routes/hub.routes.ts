import { Router } from 'express';
import { authenticate, requireRole } from '../middleware/auth';
import { HubError, inwardScanSchema, scanParcelInward } from '../services/hub.service';
import { wrap } from '../utils/asyncWrap';

const router = Router();

router.use(authenticate, requireRole('HUB_OPERATOR', 'SUPER_ADMIN'));

router.post(
  '/scan/inward',
  wrap(async (req, res) => {
    const parsed = inwardScanSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    try {
      const result = await scanParcelInward(
        {
          userId: req.user!.userId,
          role: req.user!.role,
          ipAddress: req.ip,
        },
        parsed.data,
      );
      res.json(result);
    } catch (err) {
      if (err instanceof HubError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      throw err;
    }
  }),
);

export { router as hubRouter };
