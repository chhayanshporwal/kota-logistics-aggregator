import { randomBytes } from 'crypto';
import { Prisma, type CanonicalStatus, type UserRole } from '@prisma/client';
import type {
  AddressInfo,
  HubManifestDto,
  HubManifestListResponseDto,
  PendingHandoverGroupDto,
  ShipmentDto,
} from '@mca/shared';
import bwipjs from 'bwip-js';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import type { CarrierRegistry } from '../carriers/carrier.registry';
import { prisma } from '../db/prisma';
import { createStorageAdapter, type IStorageAdapter } from '../storage/storage.adapter';
import { HubError } from './hub.service';
import { resolveCarrierAdapter, type CarrierWithConfig } from './rateComparison.service';
import { serializeShipment } from './shipment.service';
import { invalidateTrackingCache } from './tracking.service';
import { fromPaise, toPaise } from './wallet.service';

export const createManifestSchema = z.object({
  carrierId: z.string().uuid('Valid carrierId is required'),
  shipmentIds: z
    .array(z.string().uuid('Each shipmentId must be a valid UUID'))
    .min(1, 'Select at least one shipment to manifest')
    .max(200),
});

export const listManifestsQuerySchema = z.object({
  carrierId: z.string().uuid('Invalid carrierId').optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

type ManifestWithCarrier = Prisma.HubManifestGetPayload<{
  include: { carrier: { select: { code: true; name: true } } };
}>;

export function serializeManifest(m: ManifestWithCarrier): HubManifestDto {
  return {
    id: m.id,
    manifestCode: m.manifestCode,
    carrierId: m.carrierId,
    carrierCode: m.carrier.code,
    carrierName: m.carrier.name,
    hubOperatorId: m.hubOperatorId,
    parcelCount: m.parcelCount,
    pickupToken: m.pickupToken,
    manifestPdfUrl: m.manifestPdfUrl ? `/api/v1/hub/manifests/${m.id}/pdf` : null,
    handedOverAt: m.handedOverAt ? m.handedOverAt.toISOString() : null,
    createdAt: m.createdAt.toISOString(),
  };
}

function generateManifestCode(): string {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randPart = randomBytes(3).toString('hex').toUpperCase();
  return `MAN-${datePart}-${randPart}`;
}

export async function listPendingHandoverParcels(): Promise<PendingHandoverGroupDto[]> {
  const shipments = await prisma.shipment.findMany({
    where: { canonicalStatus: 'RECEIVED_AT_HUB' },
    include: { carrier: { select: { id: true, code: true, name: true } } },
    orderBy: [{ carrier: { name: 'asc' } }, { createdAt: 'asc' }],
  });

  const groups = new Map<
    string,
    {
      carrierId: string;
      carrierCode: string;
      carrierName: string;
      totalMg: number;
      shipments: ShipmentDto[];
    }
  >();

  for (const s of shipments) {
    const existing = groups.get(s.carrierId);
    const weightMg = Math.round(Number(s.actualHubWeightKg ?? s.chargeableWeightKg) * 1000);
    const dto = serializeShipment(s);

    if (existing) {
      existing.totalMg += weightMg;
      existing.shipments.push(dto);
    } else {
      groups.set(s.carrierId, {
        carrierId: s.carrierId,
        carrierCode: s.carrier.code,
        carrierName: s.carrier.name,
        totalMg: weightMg,
        shipments: [dto],
      });
    }
  }

  return Array.from(groups.values()).map((g) => ({
    carrierId: g.carrierId,
    carrierCode: g.carrierCode,
    carrierName: g.carrierName,
    parcelCount: g.shipments.length,
    totalWeightKg: (g.totalMg / 1000).toFixed(3),
    shipments: g.shipments,
  }));
}

export async function listHubManifests(query: {
  carrierId?: string;
  page: number;
  limit: number;
}): Promise<HubManifestListResponseDto> {
  const where: Prisma.HubManifestWhereInput = {
    ...(query.carrierId ? { carrierId: query.carrierId } : {}),
  };
  const skip = (query.page - 1) * query.limit;

  const [total, manifests] = await Promise.all([
    prisma.hubManifest.count({ where }),
    prisma.hubManifest.findMany({
      where,
      include: { carrier: { select: { code: true, name: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip,
      take: query.limit,
    }),
  ]);

  return {
    manifests: manifests.map(serializeManifest),
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
    },
  };
}

interface ManifestPdfLineItem {
  awbNumber: string;
  orderNumber: string;
  destPincode: string;
  weightKg: string;
  paymentLabel: string;
}

async function generateAndStoreManifestPdf(
  input: {
    manifestCode: string;
    carrierName: string;
    carrierCode: string;
    pickupToken: string | null;
    handedOverAt: Date;
    totalWeightKg: string;
    items: ManifestPdfLineItem[];
  },
  storage: IStorageAdapter,
): Promise<{ storageKey: string; pdfBuffer: Buffer }> {
  const barcodePng = await bwipjs.toBuffer({
    bcid: 'code128',
    text: input.manifestCode,
    scale: 2,
    height: 10,
    includetext: true,
    textxalign: 'center',
  });

  const pdfBuffer = await new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 36,
      info: {
        Title: `Handover Manifest ${input.manifestCode}`,
        Author: 'MCA Kota Hub',
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const pageWidth = 595.28 - 72; // A4 width minus margins
    const left = 36;

    // Header
    doc.font('Helvetica-Bold').fontSize(15).text('MCA KOTA HUB - CARRIER HANDOVER MANIFEST', left, 36);
    doc
      .font('Helvetica')
      .fontSize(9)
      .text(
        `Manifest: ${input.manifestCode}   |   Carrier: ${input.carrierName} (${input.carrierCode})`,
        left,
        56,
      );
    doc.text(
      `Pickup Token: ${input.pickupToken ?? 'N/A'}   |   Handed Over: ${input.handedOverAt.toISOString()}`,
      left,
      70,
    );
    doc.text(
      `Total Parcels: ${input.items.length}   |   Total Weight: ${input.totalWeightKg} kg`,
      left,
      84,
    );

    // Code128 Barcode on top-right
    doc.image(barcodePng, left + pageWidth - 170, 36, { fit: [170, 50], align: 'right' });

    let y = 108;
    doc.moveTo(left, y).lineTo(left + pageWidth, y).stroke();
    y += 8;

    // Table Header
    const cols = {
      idx: left,
      awb: left + 28,
      order: left + 165,
      pin: left + 310,
      weight: left + 380,
      pay: left + 445,
    };

    const drawTableHeader = (rowY: number) => {
      doc.font('Helvetica-Bold').fontSize(8.5);
      doc.text('#', cols.idx, rowY);
      doc.text('AWB Number', cols.awb, rowY);
      doc.text('Order Number', cols.order, rowY);
      doc.text('Dest Pin', cols.pin, rowY);
      doc.text('Weight', cols.weight, rowY);
      doc.text('Payment', cols.pay, rowY);
      doc.moveTo(left, rowY + 13).lineTo(left + pageWidth, rowY + 13).stroke();
      return rowY + 18;
    };

    y = drawTableHeader(y);
    doc.font('Helvetica').fontSize(8.5);

    input.items.forEach((item, index) => {
      if (y > 720) {
        doc.addPage();
        y = drawTableHeader(36);
        doc.font('Helvetica').fontSize(8.5);
      }
      doc.text(String(index + 1), cols.idx, y);
      doc.text(item.awbNumber, cols.awb, y, { width: 132, ellipsis: true });
      doc.text(item.orderNumber, cols.order, y, { width: 140, ellipsis: true });
      doc.text(item.destPincode, cols.pin, y);
      doc.text(`${item.weightKg} kg`, cols.weight, y);
      doc.text(item.paymentLabel, cols.pay, y, { width: 80, ellipsis: true });
      y += 16;
    });

    // Signature block
    const sigY = Math.max(y + 24, 700);
    if (sigY > 750) {
      doc.addPage();
    }
    const finalSigY = sigY > 750 ? 60 : sigY;
    doc.moveTo(left, finalSigY).lineTo(left + 200, finalSigY).stroke();
    doc.moveTo(left + 300, finalSigY).lineTo(left + 500, finalSigY).stroke();
    doc.font('Helvetica').fontSize(8.5);
    doc.text('Kota Hub Operator Signature', left, finalSigY + 6);
    doc.text(`${input.carrierName} Pickup Executive Signature`, left + 300, finalSigY + 6);

    doc.end();
  });

  const storageKey = await storage.putObject(
    `manifests/${input.manifestCode}.pdf`,
    pdfBuffer,
    'application/pdf',
  );
  return { storageKey, pdfBuffer };
}

interface LockedShipmentForManifest {
  id: string;
  order_number: string;
  carrier_id: string;
  awb_number: string | null;
  payment_mode: 'PREPAID' | 'COD';
  cod_amount: Prisma.Decimal | null;
  dest_json: Prisma.JsonValue;
  actual_hub_weight_kg: Prisma.Decimal | null;
  chargeable_weight_kg: Prisma.Decimal;
  canonical_status: CanonicalStatus;
}

/**
 * Bundles `RECEIVED_AT_HUB` shipments for a single carrier into a handover manifest:
 * locks shipments in deterministic ID order, calls `adapter.schedulePickup()`, writes
 * an A4 Handover Manifest PDF, and transitions shipments to `HANDED_OVER_TO_CARRIER`.
 */
export async function createHubManifest(
  actor: { userId: string; role: UserRole; ipAddress?: string | null },
  input: { carrierId: string; shipmentIds: string[] },
  deps: { registry?: CarrierRegistry; storage?: IStorageAdapter } = {},
): Promise<HubManifestDto> {
  const uniqueIds = Array.from(new Set(input.shipmentIds)).sort();
  if (uniqueIds.length === 0) {
    throw new HubError(400, 'EMPTY_MANIFEST', 'Select at least one shipment to manifest');
  }

  const storage = deps.storage ?? createStorageAdapter();
  let uploadedPdfKey: string | null = null;
  let cacheIdentifiers: string[] = [];

  try {
    const manifest = await prisma.$transaction(async (tx) => {
      const carrier = await tx.carrier.findUnique({
        where: { id: input.carrierId },
        include: { config: true },
      });
      if (!carrier || !carrier.config) {
        throw new HubError(404, 'CARRIER_NOT_FOUND', 'Carrier not found');
      }

      const lockedRows = await tx.$queryRaw<LockedShipmentForManifest[]>`
        SELECT id, order_number, carrier_id, awb_number, payment_mode, cod_amount,
               dest_json, actual_hub_weight_kg, chargeable_weight_kg, canonical_status
        FROM shipments
        WHERE id = ANY(${uniqueIds}::uuid[])
        ORDER BY id
        FOR UPDATE
      `;

      if (lockedRows.length !== uniqueIds.length) {
        throw new HubError(
          404,
          'SHIPMENT_NOT_FOUND',
          'One or more selected shipments could not be found',
        );
      }

      for (const row of lockedRows) {
        if (row.carrier_id !== input.carrierId) {
          throw new HubError(
            400,
            'MIXED_CARRIER_MANIFEST',
            'All parcels in a handover manifest must belong to the same carrier',
          );
        }
        if (row.canonical_status !== 'RECEIVED_AT_HUB') {
          throw new HubError(
            409,
            'INVALID_MANIFEST_STATUS',
            `Shipment ${row.awb_number ?? row.order_number} is in ${row.canonical_status} status (expected RECEIVED_AT_HUB)`,
          );
        }
      }

      const alreadyManifested = await tx.manifestShipment.findFirst({
        where: { shipmentId: { in: uniqueIds } },
        select: { shipmentId: true },
      });
      if (alreadyManifested) {
        throw new HubError(
          409,
          'ALREADY_MANIFESTED',
          'One or more selected shipments are already included in a manifest',
        );
      }

      const manifestCode = generateManifestCode();
      const awbs = lockedRows.map((r) => r.awb_number ?? r.order_number);
      const adapter = resolveCarrierAdapter(carrier as CarrierWithConfig, deps.registry);
      const pickupRes = adapter
        ? await adapter.schedulePickup(manifestCode, awbs)
        : { success: true, manifestId: manifestCode, pickupToken: null, scheduledAt: '' };

      const now = new Date();
      let totalMg = 0;
      const pdfItems: ManifestPdfLineItem[] = lockedRows.map((r) => {
        const dest = r.dest_json as unknown as AddressInfo;
        const wNum = Number(r.actual_hub_weight_kg ?? r.chargeable_weight_kg);
        totalMg += Math.round(wNum * 1000);
        const paymentLabel =
          r.payment_mode === 'COD'
            ? `COD Rs.${r.cod_amount ? fromPaise(toPaise(r.cod_amount)) : '0.00'}`
            : 'PREPAID';
        return {
          awbNumber: r.awb_number ?? 'N/A',
          orderNumber: r.order_number,
          destPincode: dest.pincode ?? '—',
          weightKg: wNum.toFixed(3),
          paymentLabel,
        };
      });

      const { storageKey } = await generateAndStoreManifestPdf(
        {
          manifestCode,
          carrierName: carrier.name,
          carrierCode: carrier.code,
          pickupToken: pickupRes.pickupToken ?? null,
          handedOverAt: now,
          totalWeightKg: (totalMg / 1000).toFixed(3),
          items: pdfItems,
        },
        storage,
      );
      uploadedPdfKey = storageKey;

      const createdManifest = await tx.hubManifest.create({
        data: {
          manifestCode,
          carrierId: carrier.id,
          hubOperatorId: actor.userId,
          parcelCount: lockedRows.length,
          pickupToken: pickupRes.pickupToken ?? null,
          manifestPdfUrl: storageKey,
          handedOverAt: now,
        },
        include: { carrier: { select: { code: true, name: true } } },
      });

      await tx.manifestShipment.createMany({
        data: lockedRows.map((r) => ({
          manifestId: createdManifest.id,
          shipmentId: r.id,
        })),
      });

      await tx.shipment.updateMany({
        where: { id: { in: uniqueIds } },
        data: {
          canonicalStatus: 'HANDED_OVER_TO_CARRIER',
          lastTrackedAt: now,
        },
      });

      await tx.trackingEvent.createMany({
        data: lockedRows.map((r) => ({
          shipmentId: r.id,
          canonicalStatus: 'HANDED_OVER_TO_CARRIER',
          rawCarrierStatus: 'HANDED_OVER_TO_CARRIER',
          location: 'Kota Hub, RJ',
          remarks: `Handed over to ${carrier.name} under manifest ${manifestCode}`,
          eventTimestamp: now,
          source: 'HUB_SCAN',
        })),
      });

      await tx.auditLog.create({
        data: {
          actorId: actor.userId,
          entityType: 'HUB_MANIFEST',
          entityId: createdManifest.id,
          action: 'CREATE',
          newValueJson: {
            manifestCode,
            carrierCode: carrier.code,
            parcelCount: lockedRows.length,
            pickupToken: pickupRes.pickupToken ?? null,
            shipmentIds: uniqueIds,
          },
          ipAddress: actor.ipAddress ?? null,
        },
      });

      cacheIdentifiers = lockedRows.flatMap((r) =>
        r.awb_number ? [r.order_number, r.awb_number] : [r.order_number],
      );

      return serializeManifest(createdManifest);
    });

    await invalidateTrackingCache(cacheIdentifiers);
    return manifest;
  } catch (err) {
    if (uploadedPdfKey) {
      await storage.deleteObject(uploadedPdfKey).catch(() => {});
    }
    throw err;
  }
}

export async function getHubManifestPdf(
  manifestId: string,
  storage: IStorageAdapter = createStorageAdapter(),
): Promise<{ filename: string; pdfBuffer: Buffer }> {
  const manifest = await prisma.hubManifest.findUnique({
    where: { id: manifestId },
    select: { id: true, manifestCode: true, manifestPdfUrl: true },
  });

  if (!manifest || !manifest.manifestPdfUrl) {
    throw new HubError(404, 'MANIFEST_NOT_FOUND', 'Handover manifest PDF not found');
  }

  const pdfBuffer = await storage.getObject(manifest.manifestPdfUrl);
  return {
    filename: `${manifest.manifestCode}.pdf`,
    pdfBuffer,
  };
}
