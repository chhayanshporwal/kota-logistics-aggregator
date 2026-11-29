import { Router, type Response } from 'express';
import { z } from 'zod';
import { prisma } from '../db/prisma';
import { authenticate, requireRole } from '../middleware/auth';
import {
  getHubParcelOperationalDetail,
  HubError,
  hubParcelsQuerySchema,
  hubPendingInwardQuerySchema,
  inwardScanSchema,
  listHubParcels,
  listHubPendingInward,
  scanParcelInward,
  updateHubBinSchema,
  updateHubShipmentBin,
} from '../services/hub.service';
import {
  cancelCounterBookingSchema,
  cancelHubCounterBooking,
  createHubCounterBooking,
  hubCounterBookingsQuerySchema,
  hubCounterBookingSchema,
  listHubCounterBookings,
} from '../services/hubCounter.service';
import {
  createHubManifest,
  createManifestSchema,
  getHubManifestPdf,
  listHubManifests,
  listManifestsQuerySchema,
  listPendingHandoverParcels,
  pendingHandoverQuerySchema,
} from '../services/manifest.service';
import {
  externalReturnSchema,
  handoverRtoToVendor,
  intakeExternalVendorReturn,
  rtoScanSchema,
  scanRtoInward,
} from '../services/ndrReturn.service';
import { fromPaise, toPaise, WalletError } from '../services/wallet.service';
import { StorageObjectNotFoundError } from '../storage/storage.adapter';
import { wrap } from '../utils/asyncWrap';

const router = Router();
const uuidSchema = z.string().uuid('Invalid manifest ID');

function handleHubError(res: Response, err: unknown): boolean {
  if (err instanceof HubError || err instanceof WalletError) {
    const body: Record<string, unknown> = { error: err.message, code: err.code };
    if (err instanceof HubError && err.details !== undefined) {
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
    res.status(404).json({ error: 'Manifest PDF not found in storage', code: 'MANIFEST_PDF_NOT_FOUND' });
    return true;
  }
  return false;
}

router.use(authenticate, requireRole('HUB_OPERATOR', 'SUPER_ADMIN'));

router.post(
  '/counter/book',
  wrap(async (req, res) => {
    const idempotencyKey = req.header('Idempotency-Key')?.trim();
    if (!idempotencyKey) {
      res.status(400).json({ error: 'Idempotency-Key header is required' });
      return;
    }

    const parsed = hubCounterBookingSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    try {
      const result = await createHubCounterBooking(
        {
          userId: req.user!.userId,
          role: req.user!.role,
          ipAddress: req.ip,
        },
        idempotencyKey,
        parsed.data,
      );
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      if (handleHubError(res, err)) return;
      throw err;
    }
  }),
);

router.get(
  '/counter/bookings',
  wrap(async (req, res) => {
    const parsed = hubCounterBookingsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    const list = await listHubCounterBookings(parsed.data);
    res.json(list);
  }),
);

router.post(
  '/counter/bookings/:id/cancel',
  wrap(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid shipment ID' });
      return;
    }

    const parsed = cancelCounterBookingSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    try {
      const result = await cancelHubCounterBooking(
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
      if (handleHubError(res, err)) return;
      throw err;
    }
  }),
);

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
      if (handleHubError(res, err)) return;
      throw err;
    }
  }),
);

router.get(
  '/pending-inward',
  wrap(async (req, res) => {
    const parsed = hubPendingInwardQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }
    const result = await listHubPendingInward(parsed.data);
    res.json(result);
  }),
);

router.patch(
  '/shipments/:id/bin',
  wrap(async (req, res) => {
    const idCheck = z.string().uuid('Invalid shipment ID').safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid shipment ID' });
      return;
    }

    const parsed = updateHubBinSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    try {
      const result = await updateHubShipmentBin(
        { userId: req.user!.userId, role: req.user!.role, ipAddress: req.ip },
        idCheck.data,
        parsed.data,
      );
      res.json(result);
    } catch (err) {
      if (handleHubError(res, err)) return;
      throw err;
    }
  }),
);

router.get(
  '/parcels',
  wrap(async (req, res) => {
    const parsed = hubParcelsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }
    const result = await listHubParcels(parsed.data);
    res.json(result);
  }),
);

router.get(
  '/parcels/:id',
  wrap(async (req, res) => {
    const idCheck = z.string().uuid('Invalid shipment ID').safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid shipment ID' });
      return;
    }

    try {
      const result = await getHubParcelOperationalDetail(idCheck.data);
      res.json(result);
    } catch (err) {
      if (handleHubError(res, err)) return;
      throw err;
    }
  }),
);

router.get(
  '/pending-handover',
  wrap(async (req, res) => {
    const parsed = pendingHandoverQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }
    const result = await listPendingHandoverParcels(parsed.data);
    res.json(result);
  }),
);

router.get(
  '/manifests',
  wrap(async (req, res) => {
    const parsed = listManifestsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }
    const list = await listHubManifests(parsed.data);
    res.json(list);
  }),
);

router.post(
  '/manifests',
  wrap(async (req, res) => {
    const parsed = createManifestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    try {
      const manifest = await createHubManifest(
        {
          userId: req.user!.userId,
          role: req.user!.role,
          ipAddress: req.ip,
        },
        parsed.data,
      );
      res.status(201).json({ manifest });
    } catch (err) {
      if (handleHubError(res, err)) return;
      throw err;
    }
  }),
);

router.get(
  '/manifests/:id/pdf',
  wrap(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid manifest ID' });
      return;
    }

    try {
      const { filename, pdfBuffer } = await getHubManifestPdf(idCheck.data);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
      res.send(pdfBuffer);
    } catch (err) {
      if (handleHubError(res, err)) return;
      throw err;
    }
  }),
);

router.get(
  '/intake-options',
  wrap(async (_req, res) => {
    const [carriers, vendors] = await Promise.all([
      prisma.carrier.findMany({
        where: { isActive: true },
        include: { config: { select: { hubHandlingFee: true } } },
        orderBy: { name: 'asc' },
      }),
      prisma.user.findMany({
        where: { role: 'VENDOR', isActive: true },
        include: { vendorProfile: { select: { businessName: true } } },
        orderBy: { name: 'asc' },
      }),
    ]);

    res.json({
      carriers: carriers.map((c) => ({
        id: c.id,
        code: c.code,
        name: c.name,
        hubHandlingFeeInr: c.config ? fromPaise(toPaise(c.config.hubHandlingFee)) : '0.00',
      })),
      vendors: vendors.map((v) => ({
        id: v.id,
        name: v.name,
        email: v.email,
        businessName: v.vendorProfile?.businessName ?? null,
      })),
    });
  }),
);

router.post(
  '/scan/rto-inward',
  wrap(async (req, res) => {
    const parsed = rtoScanSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    try {
      const result = await scanRtoInward(
        { userId: req.user!.userId, role: req.user!.role, ipAddress: req.ip },
        parsed.data.identifier,
      );
      res.json(result);
    } catch (err) {
      if (handleHubError(res, err)) return;
      throw err;
    }
  }),
);

router.post(
  '/scan/rto-handover',
  wrap(async (req, res) => {
    const parsed = rtoScanSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    try {
      const result = await handoverRtoToVendor(
        { userId: req.user!.userId, role: req.user!.role, ipAddress: req.ip },
        parsed.data.identifier,
      );
      res.json(result);
    } catch (err) {
      if (handleHubError(res, err)) return;
      throw err;
    }
  }),
);

router.post(
  '/returns/external',
  wrap(async (req, res) => {
    const parsed = externalReturnSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    try {
      const result = await intakeExternalVendorReturn(
        { userId: req.user!.userId, role: req.user!.role, ipAddress: req.ip },
        parsed.data,
      );
      res.status(201).json(result);
    } catch (err) {
      if (handleHubError(res, err)) return;
      throw err;
    }
  }),
);

export { router as hubRouter };
