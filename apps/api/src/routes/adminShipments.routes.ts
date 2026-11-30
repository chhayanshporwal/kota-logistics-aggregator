import { Router, type Response } from 'express';
import { z } from 'zod';
import { authenticate, requireRole } from '../middleware/auth';
import {
  adminCancelShipmentSchema,
  AdminShipmentError,
  adminShipmentsFilterSchema,
  adminShipmentsListQuerySchema,
  cancelAdminShipment,
  exportAdminShipmentsCsv,
  getAdminShipmentDetail,
  listAdminShipments,
} from '../services/adminShipments.service';
import { PartnerSplitError } from '../services/partnerSplit.service';
import { wrap } from '../utils/asyncWrap';

const uuidSchema = z.string().uuid('Invalid shipment ID');

function handleServiceError(res: Response, err: unknown): boolean {
  if (err instanceof AdminShipmentError || err instanceof PartnerSplitError) {
    res.status(err.statusCode).json({ error: err.message, code: err.code });
    return true;
  }
  return false;
}

const adminShipmentsRouter = Router();
adminShipmentsRouter.use(authenticate, requireRole('SUPER_ADMIN'));

// Registered before `/:id` so "export" is never treated as a shipment ID.
adminShipmentsRouter.get(
  '/export',
  wrap(async (req, res) => {
    const parsed = adminShipmentsFilterSchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    const { filename, csv } = await exportAdminShipmentsCsv(parsed.data);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csv);
  }),
);

adminShipmentsRouter.get(
  '/',
  wrap(async (req, res) => {
    const parsed = adminShipmentsListQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    const result = await listAdminShipments(parsed.data);
    res.json(result);
  }),
);

adminShipmentsRouter.get(
  '/:id',
  wrap(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid shipment ID' });
      return;
    }

    try {
      const shipment = await getAdminShipmentDetail(idCheck.data);
      res.json({ shipment });
    } catch (err) {
      if (handleServiceError(res, err)) return;
      throw err;
    }
  }),
);

adminShipmentsRouter.post(
  '/:id/cancel',
  wrap(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid shipment ID' });
      return;
    }

    const parsed = adminCancelShipmentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    try {
      const result = await cancelAdminShipment(
        {
          userId: req.user!.userId,
          role: req.user!.role,
          ipAddress: req.ip,
        },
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

export { adminShipmentsRouter };
