import { Router, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { authenticate, requireRole } from '../middleware/auth';
import {
  BulkBookingError,
  createBulkBookingJob,
  getBulkBookingCsvTemplate,
  getBulkBookingJobDetail,
  listBulkBookingJobs,
  listBulkJobsQuerySchema,
} from '../services/bulkBooking.service';
import {
  cancelShipmentBooking,
  createShipmentBooking,
  createShipmentSchema,
  getShipmentDetailForActor,
  getShipmentLabelPdfForActor,
  listShipmentsForActor,
  listShipmentsQuerySchema,
  ShipmentError,
} from '../services/shipment.service';
import {
  getShipmentInvoicePdfForActor,
  InvoiceError,
} from '../services/invoice.service';
import { PartnerSplitError } from '../services/partnerSplit.service';
import {
  createReversePickupBooking,
  reverseReturnSchema,
} from '../services/ndrReturn.service';
import { WalletError } from '../services/wallet.service';
import { StorageObjectNotFoundError } from '../storage/storage.adapter';
import { wrap } from '../utils/asyncWrap';

const router = Router();
const uuidSchema = z.string().uuid('Invalid shipment ID');
const bulkUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
});

function handleServiceError(res: Response, err: unknown): boolean {
  if (
    err instanceof ShipmentError ||
    err instanceof WalletError ||
    err instanceof InvoiceError ||
    err instanceof BulkBookingError ||
    err instanceof PartnerSplitError
  ) {
    const body: Record<string, unknown> = { error: err.message, code: err.code };
    if (err instanceof ShipmentError && err.details !== undefined) {
      body.details = err.details;
      if (
        err.details &&
        typeof err.details === 'object' &&
        'missingCapabilities' in err.details
      ) {
        body.missingCapabilities = (err.details as { missingCapabilities: unknown }).missingCapabilities;
      }
    }
    res.status(err.statusCode).json(body);
    return true;
  }
  if (err instanceof StorageObjectNotFoundError) {
    res.status(404).json({ error: 'Shipping label file not found in storage', code: 'LABEL_NOT_FOUND' });
    return true;
  }
  return false;
}

router.use(authenticate);

router.post(
  '/',
  requireRole('RETAIL_CUSTOMER', 'VENDOR', 'SUPER_ADMIN'),
  wrap(async (req, res) => {
    const idempotencyKey = req.header('Idempotency-Key')?.trim();
    if (!idempotencyKey) {
      res.status(400).json({ error: 'Idempotency-Key header is required' });
      return;
    }

    const parsed = createShipmentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    try {
      const result = await createShipmentBooking(
        { userId: req.user!.userId, role: req.user!.role },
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

router.get(
  '/',
  requireRole('RETAIL_CUSTOMER', 'VENDOR', 'SUPER_ADMIN', 'HUB_OPERATOR'),
  wrap(async (req, res) => {
    const parsed = listShipmentsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    const list = await listShipmentsForActor(
      { userId: req.user!.userId, role: req.user!.role },
      parsed.data,
    );
    res.json(list);
  }),
);

// ── Bulk CSV Booking routes (must precede /:id routes) ─

router.get(
  '/bulk/template',
  requireRole('VENDOR', 'SUPER_ADMIN'),
  wrap(async (_req, res) => {
    const csv = getBulkBookingCsvTemplate();
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="mca-bulk-booking-template.csv"');
    res.send(csv);
  }),
);

router.post(
  '/bulk',
  requireRole('VENDOR', 'SUPER_ADMIN'),
  bulkUpload.single('file'),
  wrap(async (req, res) => {
    const idempotencyKey = req.header('Idempotency-Key')?.trim();
    if (!idempotencyKey) {
      res.status(400).json({ error: 'Idempotency-Key header is required' });
      return;
    }

    if (!req.file) {
      res.status(400).json({ error: 'CSV file is required under field "file"' });
      return;
    }

    try {
      const result = await createBulkBookingJob(
        { userId: req.user!.userId, role: req.user!.role },
        idempotencyKey,
        req.file.buffer,
        req.file.originalname,
      );
      res.status(result.idempotentReplay ? 200 : 202).json(result);
    } catch (err) {
      if (handleServiceError(res, err)) return;
      throw err;
    }
  }),
);

router.get(
  '/bulk',
  requireRole('VENDOR', 'SUPER_ADMIN'),
  wrap(async (req, res) => {
    const parsed = listBulkJobsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    const result = await listBulkBookingJobs(
      { userId: req.user!.userId, role: req.user!.role },
      parsed.data,
    );
    res.json(result);
  }),
);

router.get(
  '/bulk/:jobId',
  requireRole('VENDOR', 'SUPER_ADMIN'),
  wrap(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.jobId);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid bulk job ID' });
      return;
    }

    try {
      const job = await getBulkBookingJobDetail(
        { userId: req.user!.userId, role: req.user!.role },
        idCheck.data,
      );
      res.json({ job });
    } catch (err) {
      if (handleServiceError(res, err)) return;
      throw err;
    }
  }),
);

router.get(
  '/:id',
  requireRole('RETAIL_CUSTOMER', 'VENDOR', 'SUPER_ADMIN', 'HUB_OPERATOR'),
  wrap(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid shipment ID' });
      return;
    }

    try {
      const shipment = await getShipmentDetailForActor(
        { userId: req.user!.userId, role: req.user!.role },
        idCheck.data,
      );
      res.json({ shipment });
    } catch (err) {
      if (handleServiceError(res, err)) return;
      throw err;
    }
  }),
);

router.get(
  '/:id/label',
  requireRole('RETAIL_CUSTOMER', 'VENDOR', 'SUPER_ADMIN', 'HUB_OPERATOR'),
  wrap(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid shipment ID' });
      return;
    }

    try {
      const { filename, pdfBuffer } = await getShipmentLabelPdfForActor(
        { userId: req.user!.userId, role: req.user!.role },
        idCheck.data,
      );
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
      res.send(pdfBuffer);
    } catch (err) {
      if (handleServiceError(res, err)) return;
      throw err;
    }
  }),
);

router.get(
  '/:id/invoice',
  requireRole('RETAIL_CUSTOMER', 'VENDOR', 'SUPER_ADMIN', 'HUB_OPERATOR'),
  wrap(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid shipment ID' });
      return;
    }

    try {
      const { filename, pdfBuffer } = await getShipmentInvoicePdfForActor(
        { userId: req.user!.userId, role: req.user!.role },
        idCheck.data,
      );
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(pdfBuffer);
    } catch (err) {
      if (handleServiceError(res, err)) return;
      throw err;
    }
  }),
);

router.post(
  '/:id/cancel',
  requireRole('RETAIL_CUSTOMER', 'VENDOR', 'SUPER_ADMIN'),
  wrap(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid shipment ID' });
      return;
    }

    try {
      const result = await cancelShipmentBooking(
        { userId: req.user!.userId, role: req.user!.role },
        idCheck.data,
      );
      res.json(result);
    } catch (err) {
      if (handleServiceError(res, err)) return;
      throw err;
    }
  }),
);

router.post(
  '/:id/return',
  requireRole('RETAIL_CUSTOMER', 'VENDOR', 'SUPER_ADMIN'),
  wrap(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid shipment ID' });
      return;
    }

    const idempotencyKey = req.header('Idempotency-Key')?.trim();
    if (!idempotencyKey) {
      res.status(400).json({ error: 'Idempotency-Key header is required' });
      return;
    }

    const parsed = reverseReturnSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    try {
      const result = await createReversePickupBooking(
        { userId: req.user!.userId, role: req.user!.role },
        idCheck.data,
        idempotencyKey,
        parsed.data.reason,
      );
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      if (handleServiceError(res, err)) return;
      throw err;
    }
  }),
);

export { router as shipmentsRouter };
