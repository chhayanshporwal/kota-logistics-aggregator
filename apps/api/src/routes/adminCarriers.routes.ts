import { Router } from 'express';
import multer from 'multer';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { INTEGRATION_MODES, MARKUP_TYPES } from '@mca/shared';
import { prisma } from '../db/prisma';
import { env } from '../config/env';
import { authenticate, requireRole } from '../middleware/auth';
import { wrap } from '../utils/asyncWrap';
import { encrypt } from '../utils/crypto';
import { parseRateCardCsv, replaceCarrierRateCards } from '../carriers/rateCard.service';
import { invalidateActiveCarriersCache } from '../services/rateComparison.service';

const router = Router();

// Protect all admin carrier routes with Super Admin RBAC
router.use(authenticate, requireRole('SUPER_ADMIN'));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 }, // 2 MB cap
});

const uuidSchema = z.string().uuid('Invalid carrier ID');

const updateCarrierConfigSchema = z
  .object({
    isActive: z.boolean().optional(),
    integrationMode: z.enum(INTEGRATION_MODES).optional(),
    credentials: z.record(z.string(), z.unknown()).optional(),
    volumetricDivisor: z.number().int().min(100).max(100000).optional(),
    minWeightKg: z.number().finite().positive().max(10000).optional(),
    weightSlabKg: z.number().finite().positive().max(10000).optional(),
    markupType: z.enum(MARKUP_TYPES).optional(),
    retailMarkup: z.number().finite().nonnegative().max(100000).optional(),
    vendorMarkup: z.number().finite().nonnegative().max(100000).optional(),
    hubHandlingFee: z.number().finite().nonnegative().max(100000).optional(),
    codFeePct: z.number().finite().min(0).max(100).optional(),
    codFeeMin: z.number().finite().nonnegative().max(100000).optional(),
    carrierRemitDays: z.number().int().min(0).max(365).optional(),
    vendorPayoutDays: z.number().int().min(0).max(365).optional(),
    rtoChargePct: z.number().finite().min(0).max(200).optional(),
    liabilityCapInr: z.number().finite().nonnegative().max(10000000).optional(),
    claimWindowDays: z.number().int().min(1).max(365).optional(),
    disputeWindowHrs: z.number().int().min(1).max(720).optional(),
    supportsFragile: z.boolean().optional(),
    supportsCriticalCargo: z.boolean().optional(),
    supportsOtpPod: z.boolean().optional(),
    supportsSignaturePhotoPod: z.boolean().optional(),
    supportsMultiPiece: z.boolean().optional(),
    supportsOda: z.boolean().optional(),
    supportsOversize: z.boolean().optional(),
    maxWeightKg: z.number().finite().positive().max(100000).nullable().optional(),
    fuelSurchargePct: z.number().finite().min(0).max(100).optional(),
    docketFeeInr: z.number().finite().nonnegative().max(100000).optional(),
    odaSurchargeInr: z.number().finite().nonnegative().max(100000).optional(),
    oversizeThresholdCm: z.number().int().min(1).max(10000).optional(),
    oversizeFeeInr: z.number().finite().nonnegative().max(100000).optional(),
    fragileHandlingFeeInr: z.number().finite().nonnegative().max(100000).optional(),
    criticalSecurityFeeInr: z.number().finite().nonnegative().max(100000).optional(),
    otpPodFeeInr: z.number().finite().nonnegative().max(100000).optional(),
    insuranceAvailable: z.boolean().optional(),
    insuranceRatePct: z.number().finite().min(0).max(100).optional(),
    insuranceMinFeeInr: z.number().finite().nonnegative().max(100000).optional(),
    maxInsuredValueInr: z.number().finite().nonnegative().max(100000000).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided to update',
  });

type CarrierWithDetails = Prisma.CarrierGetPayload<{
  include: { config: true; _count: { select: { rateCards: true } } };
}>;

/** Strips encrypted credentials and attaches computed metadata for safe API responses. */
function serializeCarrier(carrier: CarrierWithDetails) {
  return {
    id: carrier.id,
    code: carrier.code,
    name: carrier.name,
    segment: carrier.segment,
    integrationMode: carrier.integrationMode,
    isActive: carrier.isActive,
    isPresetDefault: carrier.isPresetDefault,
    hasCredentials: Boolean(carrier.credentialsEnc),
    createdAt: carrier.createdAt,
    updatedAt: carrier.updatedAt,
    config: carrier.config,
    rateCardCount: carrier._count.rateCards,
  };
}

function snapshotForAudit(carrier: CarrierWithDetails): Prisma.JsonObject {
  const cfg = carrier.config;
  return {
    isActive: carrier.isActive,
    integrationMode: carrier.integrationMode,
    isPresetDefault: carrier.isPresetDefault,
    hasCredentials: Boolean(carrier.credentialsEnc),
    config: cfg
      ? {
          volumetricDivisor: cfg.volumetricDivisor,
          minWeightKg: cfg.minWeightKg.toString(),
          weightSlabKg: cfg.weightSlabKg.toString(),
          markupType: cfg.markupType,
          retailMarkup: cfg.retailMarkup.toString(),
          vendorMarkup: cfg.vendorMarkup.toString(),
          hubHandlingFee: cfg.hubHandlingFee.toString(),
          codFeePct: cfg.codFeePct.toString(),
          codFeeMin: cfg.codFeeMin.toString(),
          carrierRemitDays: cfg.carrierRemitDays,
          vendorPayoutDays: cfg.vendorPayoutDays,
          rtoChargePct: cfg.rtoChargePct.toString(),
          liabilityCapInr: cfg.liabilityCapInr.toString(),
          claimWindowDays: cfg.claimWindowDays,
          disputeWindowHrs: cfg.disputeWindowHrs,
          supportsFragile: cfg.supportsFragile,
          supportsCriticalCargo: cfg.supportsCriticalCargo,
          supportsOtpPod: cfg.supportsOtpPod,
          supportsSignaturePhotoPod: cfg.supportsSignaturePhotoPod,
          supportsMultiPiece: cfg.supportsMultiPiece,
          supportsOda: cfg.supportsOda,
          supportsOversize: cfg.supportsOversize,
          maxWeightKg: cfg.maxWeightKg !== null ? cfg.maxWeightKg.toString() : null,
          fuelSurchargePct: cfg.fuelSurchargePct.toString(),
          docketFeeInr: cfg.docketFeeInr.toString(),
          odaSurchargeInr: cfg.odaSurchargeInr.toString(),
          oversizeThresholdCm: cfg.oversizeThresholdCm,
          oversizeFeeInr: cfg.oversizeFeeInr.toString(),
          fragileHandlingFeeInr: cfg.fragileHandlingFeeInr.toString(),
          criticalSecurityFeeInr: cfg.criticalSecurityFeeInr.toString(),
          otpPodFeeInr: cfg.otpPodFeeInr.toString(),
          insuranceAvailable: cfg.insuranceAvailable,
          insuranceRatePct: cfg.insuranceRatePct.toString(),
          insuranceMinFeeInr: cfg.insuranceMinFeeInr.toString(),
          maxInsuredValueInr: cfg.maxInsuredValueInr.toString(),
        }
      : null,
  };
}

router.get(
  '/',
  wrap(async (_req, res) => {
    const carriers = await prisma.carrier.findMany({
      orderBy: { name: 'asc' },
      include: {
        config: true,
        _count: { select: { rateCards: true } },
      },
    });
    res.json({ carriers: carriers.map(serializeCarrier) });
  }),
);

router.get(
  '/:id/rate-cards',
  wrap(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid carrier ID' });
      return;
    }

    const carrier = await prisma.carrier.findUnique({
      where: { id: idCheck.data },
      select: { id: true, code: true, name: true },
    });
    if (!carrier) {
      res.status(404).json({ error: 'Carrier not found' });
      return;
    }

    const rateCards = await prisma.rateCard.findMany({
      where: { carrierId: carrier.id },
      orderBy: [{ zone: 'asc' }, { serviceType: 'asc' }],
    });

    res.json({ carrierId: carrier.id, rateCards });
  }),
);

const handleUpdateCarrierConfig = wrap(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid carrier ID' });
      return;
    }

    const parsed = updateCarrierConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    const input = parsed.data;
    const carrierId = idCheck.data;

    const outcome = await prisma.$transaction(async (tx) => {
      const existing = await tx.carrier.findUnique({
        where: { id: carrierId },
        include: { config: true, _count: { select: { rateCards: true } } },
      });

      if (!existing || !existing.config) {
        return { kind: 'not_found' as const };
      }

      const effectiveMarkupType = input.markupType ?? existing.config.markupType;
      const effectiveRetail = input.retailMarkup ?? Number(existing.config.retailMarkup);
      const effectiveVendor = input.vendorMarkup ?? Number(existing.config.vendorMarkup);
      if (effectiveMarkupType === 'PCT' && (effectiveRetail > 100 || effectiveVendor > 100)) {
        return {
          kind: 'bad_request' as const,
          error: 'Percentage markup cannot exceed 100%',
        };
      }

      const carrierUpdate: Prisma.CarrierUpdateInput = {
        isPresetDefault: false,
      };
      if (input.isActive !== undefined) carrierUpdate.isActive = input.isActive;
      if (input.integrationMode !== undefined) {
        carrierUpdate.integrationMode = input.integrationMode;
      }
      if (input.credentials !== undefined) {
        carrierUpdate.credentialsEnc = encrypt(JSON.stringify(input.credentials), env.encryptionKey);
      }

      const configUpdate: Prisma.CarrierConfigUncheckedUpdateInput = {
        updatedBy: req.user!.userId,
      };
      if (input.volumetricDivisor !== undefined) {
        configUpdate.volumetricDivisor = input.volumetricDivisor;
      }
      if (input.minWeightKg !== undefined) configUpdate.minWeightKg = input.minWeightKg.toFixed(3);
      if (input.weightSlabKg !== undefined) {
        configUpdate.weightSlabKg = input.weightSlabKg.toFixed(3);
      }
      if (input.markupType !== undefined) configUpdate.markupType = input.markupType;
      if (input.retailMarkup !== undefined) {
        configUpdate.retailMarkup = input.retailMarkup.toFixed(2);
      }
      if (input.vendorMarkup !== undefined) {
        configUpdate.vendorMarkup = input.vendorMarkup.toFixed(2);
      }
      if (input.hubHandlingFee !== undefined) {
        configUpdate.hubHandlingFee = input.hubHandlingFee.toFixed(2);
      }
      if (input.codFeePct !== undefined) configUpdate.codFeePct = input.codFeePct.toFixed(2);
      if (input.codFeeMin !== undefined) configUpdate.codFeeMin = input.codFeeMin.toFixed(2);
      if (input.carrierRemitDays !== undefined) {
        configUpdate.carrierRemitDays = input.carrierRemitDays;
      }
      if (input.vendorPayoutDays !== undefined) {
        configUpdate.vendorPayoutDays = input.vendorPayoutDays;
      }
      if (input.rtoChargePct !== undefined) {
        configUpdate.rtoChargePct = input.rtoChargePct.toFixed(2);
      }
      if (input.liabilityCapInr !== undefined) {
        configUpdate.liabilityCapInr = input.liabilityCapInr.toFixed(2);
      }
      if (input.claimWindowDays !== undefined) {
        configUpdate.claimWindowDays = input.claimWindowDays;
      }
      if (input.disputeWindowHrs !== undefined) {
        configUpdate.disputeWindowHrs = input.disputeWindowHrs;
      }
      if (input.supportsFragile !== undefined) configUpdate.supportsFragile = input.supportsFragile;
      if (input.supportsCriticalCargo !== undefined) {
        configUpdate.supportsCriticalCargo = input.supportsCriticalCargo;
      }
      if (input.supportsOtpPod !== undefined) configUpdate.supportsOtpPod = input.supportsOtpPod;
      if (input.supportsSignaturePhotoPod !== undefined) {
        configUpdate.supportsSignaturePhotoPod = input.supportsSignaturePhotoPod;
      }
      if (input.supportsMultiPiece !== undefined) {
        configUpdate.supportsMultiPiece = input.supportsMultiPiece;
      }
      if (input.supportsOda !== undefined) configUpdate.supportsOda = input.supportsOda;
      if (input.supportsOversize !== undefined) {
        configUpdate.supportsOversize = input.supportsOversize;
      }
      if (input.maxWeightKg !== undefined) {
        configUpdate.maxWeightKg = input.maxWeightKg === null ? null : input.maxWeightKg.toFixed(2);
      }
      if (input.fuelSurchargePct !== undefined) {
        configUpdate.fuelSurchargePct = input.fuelSurchargePct.toFixed(2);
      }
      if (input.docketFeeInr !== undefined) {
        configUpdate.docketFeeInr = input.docketFeeInr.toFixed(2);
      }
      if (input.odaSurchargeInr !== undefined) {
        configUpdate.odaSurchargeInr = input.odaSurchargeInr.toFixed(2);
      }
      if (input.oversizeThresholdCm !== undefined) {
        configUpdate.oversizeThresholdCm = input.oversizeThresholdCm;
      }
      if (input.oversizeFeeInr !== undefined) {
        configUpdate.oversizeFeeInr = input.oversizeFeeInr.toFixed(2);
      }
      if (input.fragileHandlingFeeInr !== undefined) {
        configUpdate.fragileHandlingFeeInr = input.fragileHandlingFeeInr.toFixed(2);
      }
      if (input.criticalSecurityFeeInr !== undefined) {
        configUpdate.criticalSecurityFeeInr = input.criticalSecurityFeeInr.toFixed(2);
      }
      if (input.otpPodFeeInr !== undefined) {
        configUpdate.otpPodFeeInr = input.otpPodFeeInr.toFixed(2);
      }
      if (input.insuranceAvailable !== undefined) {
        configUpdate.insuranceAvailable = input.insuranceAvailable;
      }
      if (input.insuranceRatePct !== undefined) {
        configUpdate.insuranceRatePct = input.insuranceRatePct.toFixed(2);
      }
      if (input.insuranceMinFeeInr !== undefined) {
        configUpdate.insuranceMinFeeInr = input.insuranceMinFeeInr.toFixed(2);
      }
      if (input.maxInsuredValueInr !== undefined) {
        configUpdate.maxInsuredValueInr = input.maxInsuredValueInr.toFixed(2);
      }

      await tx.carrier.update({
        where: { id: carrierId },
        data: carrierUpdate,
      });

      await tx.carrierConfig.update({
        where: { carrierId },
        data: configUpdate,
      });

      const updated = await tx.carrier.findUniqueOrThrow({
        where: { id: carrierId },
        include: { config: true, _count: { select: { rateCards: true } } },
      });

      const newValue = snapshotForAudit(updated);
      if (input.credentials !== undefined) {
        newValue.credentialsUpdated = true;
        newValue.credentials = '[REDACTED]';
      }

      await tx.auditLog.create({
        data: {
          actorId: req.user!.userId,
          entityType: 'CARRIER_CONFIG',
          entityId: carrierId,
          action: 'UPDATE',
          oldValueJson: snapshotForAudit(existing),
          newValueJson: newValue,
          ipAddress: req.ip ?? null,
        },
      });

      return { kind: 'ok' as const, carrier: serializeCarrier(updated) };
    });

    if (outcome.kind === 'not_found') {
      res.status(404).json({ error: 'Carrier not found' });
      return;
    }
    if (outcome.kind === 'bad_request') {
      res.status(400).json({ error: outcome.error });
      return;
    }

    await invalidateActiveCarriersCache();
    res.json({ carrier: outcome.carrier });
});

router.patch('/:id/config', handleUpdateCarrierConfig);
router.put('/:id/config', handleUpdateCarrierConfig);

router.post(
  '/:id/rate-card',
  upload.single('file'),
  wrap(async (req, res) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      res.status(400).json({ error: 'Invalid carrier ID' });
      return;
    }

    const carrierId = idCheck.data;
    const carrier = await prisma.carrier.findUnique({
      where: { id: carrierId },
      select: { id: true },
    });
    if (!carrier) {
      res.status(404).json({ error: 'Carrier not found' });
      return;
    }

    let csvText: string | undefined;
    if (req.file) {
      csvText = req.file.buffer.toString('utf8');
    } else if (typeof req.body === 'string') {
      csvText = req.body;
    } else if (req.body && typeof (req.body as { csv?: unknown }).csv === 'string') {
      csvText = (req.body as { csv: string }).csv;
    }

    if (csvText === undefined) {
      res.status(400).json({
        error: 'CSV content is required (multipart field "file", text/csv body, or JSON { csv })',
      });
      return;
    }

    const { validRows, errors } = parseRateCardCsv(csvText);
    if (errors.length > 0) {
      res.status(400).json({ error: 'CSV validation failed', errors });
      return;
    }

    const replacedCount = await prisma.$transaction(async (tx) => {
      const previousCount = await tx.rateCard.count({ where: { carrierId } });
      const count = await replaceCarrierRateCards(carrierId, validRows, tx);

      await tx.auditLog.create({
        data: {
          actorId: req.user!.userId,
          entityType: 'CARRIER_RATE_CARD',
          entityId: carrierId,
          action: 'RATE_CARD_UPLOAD',
          oldValueJson: { rateCardCount: previousCount },
          newValueJson: { rateCardCount: count },
          ipAddress: req.ip ?? null,
        },
      });

      return count;
    });

    await invalidateActiveCarriersCache();
    res.json({ carrierId, replacedCount });
  }),
);

export { router as adminCarriersRouter };
