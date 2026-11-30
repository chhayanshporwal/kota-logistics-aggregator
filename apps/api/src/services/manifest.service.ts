import { randomBytes } from 'crypto';
import { Prisma, type BookingChannel, type CanonicalStatus, type UserRole } from '@prisma/client';
import type {
  AddressInfo,
  HubManifestDto,
  HubManifestListResponseDto,
  HubPendingHandoverCarrierSummaryDto,
  HubPendingHandoverResponseDto,
  PendingHandoverShipmentDto,
} from '@mca/shared';
import bwipjs from 'bwip-js';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import type { CarrierRegistry } from '../carriers/carrier.registry';
import { prisma } from '../db/prisma';
import { createStorageAdapter, type IStorageAdapter } from '../storage/storage.adapter';
import { HubError } from './hub.service';
import { emitPartnerWebhookBestEffort } from './partnerWebhook.service';
import { resolveCarrierAdapter, type CarrierWithConfig } from './rateComparison.service';
import { serializeShipment } from './shipment.service';
import { invalidateTrackingCache } from './tracking.service';
import { fromPaise, toPaise } from './wallet.service';

const emptyToUndefined = (val: unknown) =>
  typeof val === 'string' && val.trim() === '' ? undefined : val;

const isoDatetimeOptional = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .trim()
    .refine((v) => !Number.isNaN(new Date(v).getTime()), 'Invalid ISO datetime')
    .optional(),
);

export const pendingHandoverQuerySchema = z.object({
  carrierId: z.preprocess(emptyToUndefined, z.string().uuid('Invalid carrierId').optional()),
  from: isoDatetimeOptional,
  to: isoDatetimeOptional,
  paymentMode: z.preprocess(emptyToUndefined, z.enum(['PREPAID', 'COD']).optional()),
  search: z.preprocess(emptyToUndefined, z.string().trim().max(120).optional()),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const createManifestSchema = z.object({
  carrierId: z.string().uuid('Valid carrierId is required'),
  shipmentIds: z
    .array(z.string().uuid('Each shipmentId must be a valid UUID'))
    .min(1, 'Select at least one shipment to manifest')
    .max(500),
});

export const listManifestsQuerySchema = z.object({
  carrierId: z.preprocess(emptyToUndefined, z.string().uuid('Invalid carrierId').optional()),
  from: isoDatetimeOptional,
  to: isoDatetimeOptional,
  search: z.preprocess(emptyToUndefined, z.string().trim().max(120).optional()),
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

export async function listPendingHandoverParcels(query: {
  carrierId?: string;
  from?: string;
  to?: string;
  paymentMode?: 'PREPAID' | 'COD';
  search?: string;
  page?: number;
  limit?: number;
} = {}): Promise<HubPendingHandoverResponseDto> {
  const page = Math.max(1, query.page ?? 1);
  const limit = Math.min(200, Math.max(1, query.limit ?? 50));

  const baseWhere: Prisma.ShipmentWhereInput = {
    canonicalStatus: 'RECEIVED_AT_HUB',
    ...(query.paymentMode ? { paymentMode: query.paymentMode } : {}),
  };

  const shipments = await prisma.shipment.findMany({
    where: baseWhere,
    include: {
      carrier: { select: { id: true, code: true, name: true } },
      trackingEvents: {
        where: { canonicalStatus: 'RECEIVED_AT_HUB' },
        orderBy: [{ eventTimestamp: 'desc' }],
        take: 1,
        select: { eventTimestamp: true },
      },
    },
    orderBy: [{ carrier: { name: 'asc' } }, { createdAt: 'asc' }, { id: 'asc' }],
  });

  const fromDate = query.from ? new Date(query.from) : null;
  const toDate = query.to ? new Date(query.to) : null;
  const term = query.search?.trim().toLowerCase() ?? '';

  const filtered = shipments.filter((s) => {
    const inwardAt = s.trackingEvents[0]?.eventTimestamp ?? s.createdAt;
    if (fromDate && inwardAt < fromDate) return false;
    if (toDate && inwardAt > toDate) return false;
    if (term) {
      const dest = (s.destJson ?? {}) as Partial<AddressInfo>;
      const hay = [
        s.orderNumber,
        s.awbNumber ?? '',
        s.hubBinLocation ?? '',
        dest.pincode ?? '',
        dest.name ?? '',
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(term)) return false;
    }
    return true;
  });

  const summaryMap = new Map<
    string,
    { carrierId: string; carrierCode: string; carrierName: string; count: number; totalMg: number }
  >();

  for (const s of filtered) {
    const weightMg = Math.round(Number(s.actualHubWeightKg ?? s.chargeableWeightKg) * 1000);
    const sumBucket = summaryMap.get(s.carrierId);
    if (sumBucket) {
      sumBucket.count += 1;
      sumBucket.totalMg += weightMg;
    } else {
      summaryMap.set(s.carrierId, {
        carrierId: s.carrierId,
        carrierCode: s.carrier.code,
        carrierName: s.carrier.name,
        count: 1,
        totalMg: weightMg,
      });
    }
  }

  const carrierFiltered = query.carrierId
    ? filtered.filter((s) => s.carrierId === query.carrierId)
    : filtered;

  const total = carrierFiltered.length;
  const totalPages = total === 0 ? 0 : Math.ceil(total / limit);
  const skip = (page - 1) * limit;
  const pageSlice = carrierFiltered.slice(skip, skip + limit);
  const matchingShipmentIds = query.carrierId
    ? carrierFiltered.slice(0, 500).map((s) => s.id)
    : [];

  const groups = new Map<
    string,
    {
      carrierId: string;
      carrierCode: string;
      carrierName: string;
      shipments: PendingHandoverShipmentDto[];
    }
  >();

  for (const s of pageSlice) {
    const { trackingEvents: inwardEvents, ...shipmentWithoutEvents } = s;
    const inwardAt = inwardEvents[0]?.eventTimestamp ?? s.createdAt;
    const dto: PendingHandoverShipmentDto = {
      ...serializeShipment(shipmentWithoutEvents),
      inwardScannedAt: inwardAt.toISOString(),
    };

    const existing = groups.get(s.carrierId);
    if (existing) {
      existing.shipments.push(dto);
    } else {
      groups.set(s.carrierId, {
        carrierId: s.carrierId,
        carrierCode: s.carrier.code,
        carrierName: s.carrier.name,
        shipments: [dto],
      });
    }
  }

  const carrierSummary: HubPendingHandoverCarrierSummaryDto[] = Array.from(summaryMap.values()).map(
    (s) => ({
      carrierId: s.carrierId,
      carrierCode: s.carrierCode,
      carrierName: s.carrierName,
      parcelCount: s.count,
      totalWeightKg: (s.totalMg / 1000).toFixed(3),
    }),
  );

  return {
    groups: Array.from(groups.values()).map((g) => {
      const carrierTotals = summaryMap.get(g.carrierId);
      return {
        carrierId: g.carrierId,
        carrierCode: g.carrierCode,
        carrierName: g.carrierName,
        parcelCount: carrierTotals ? carrierTotals.count : g.shipments.length,
        totalWeightKg: carrierTotals ? (carrierTotals.totalMg / 1000).toFixed(3) : '0.000',
        shipments: g.shipments,
      };
    }),
    carrierSummary,
    pagination: {
      page,
      limit,
      total,
      totalPages,
    },
    matchingShipmentIds,
  };
}

export async function listHubManifests(query: {
  carrierId?: string;
  from?: string;
  to?: string;
  search?: string;
  page: number;
  limit: number;
}): Promise<HubManifestListResponseDto> {
  const fromDate = query.from ? new Date(query.from) : undefined;
  const toDate = query.to ? new Date(query.to) : undefined;
  const term = query.search?.trim();

  const where: Prisma.HubManifestWhereInput = {
    ...(query.carrierId ? { carrierId: query.carrierId } : {}),
    ...(fromDate || toDate
      ? {
          createdAt: {
            ...(fromDate ? { gte: fromDate } : {}),
            ...(toDate ? { lte: toDate } : {}),
          },
        }
      : {}),
    ...(term
      ? {
          OR: [
            { manifestCode: { contains: term, mode: 'insensitive' } },
            { pickupToken: { contains: term, mode: 'insensitive' } },
            {
              shipments: {
                some: {
                  shipment: {
                    OR: [
                      { awbNumber: { contains: term, mode: 'insensitive' } },
                      { orderNumber: { contains: term, mode: 'insensitive' } },
                    ],
                  },
                },
              },
            },
          ],
        }
      : {}),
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
  binLocation: string;
  pieceCount: number;
  handlingSummary: string;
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
      bufferPages: true,
      info: {
        Title: `Handover Manifest ${input.manifestCode}`,
        Author: 'MCA Kota Hub',
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const left = doc.page.margins.left;
    const rowHeight = 16;
    const bottomLimit = doc.page.height - doc.page.margins.bottom - 40;
    let currentPage = 1;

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
      awb: left + 22,
      order: left + 120,
      pin: left + 215,
      bin: left + 260,
      pcs: left + 315,
      weight: left + 340,
      pay: left + 392,
      handling: left + 448,
    };

    const drawContinuationHeader = (pageNumber: number) => {
      doc
        .font('Helvetica-Bold')
        .fontSize(9)
        .text(
          `${input.manifestCode}  ·  ${input.carrierName} (${input.carrierCode})  ·  Page ${pageNumber}`,
          left,
          36,
          { lineBreak: false },
        );
      return 54;
    };

    const drawTableHeader = (rowY: number) => {
      doc.font('Helvetica-Bold').fontSize(8);
      doc.text('#', cols.idx, rowY, { lineBreak: false });
      doc.text('AWB', cols.awb, rowY, { lineBreak: false });
      doc.text('Order #', cols.order, rowY, { lineBreak: false });
      doc.text('Pin', cols.pin, rowY, { lineBreak: false });
      doc.text('Bin', cols.bin, rowY, { lineBreak: false });
      doc.text('Pcs', cols.pcs, rowY, { lineBreak: false });
      doc.text('Wt', cols.weight, rowY, { lineBreak: false });
      doc.text('Pay', cols.pay, rowY, { lineBreak: false });
      doc.text('Handling / Seal', cols.handling, rowY, { lineBreak: false });
      doc.moveTo(left, rowY + 12).lineTo(left + pageWidth, rowY + 12).stroke();
      return rowY + 17;
    };

    y = drawTableHeader(y);
    doc.font('Helvetica').fontSize(7.5);

    input.items.forEach((item, index) => {
      if (y + rowHeight > bottomLimit) {
        doc.addPage();
        currentPage += 1;
        const contY = drawContinuationHeader(currentPage);
        y = drawTableHeader(contY);
        doc.font('Helvetica').fontSize(7.5);
      }
      doc.text(String(index + 1), cols.idx, y, { lineBreak: false });
      doc.text(item.awbNumber, cols.awb, y, { width: 92, ellipsis: true, lineBreak: false });
      doc.text(item.orderNumber, cols.order, y, { width: 90, ellipsis: true, lineBreak: false });
      doc.text(item.destPincode, cols.pin, y, { lineBreak: false });
      doc.text(item.binLocation, cols.bin, y, { width: 52, ellipsis: true, lineBreak: false });
      doc.text(String(item.pieceCount), cols.pcs, y, { lineBreak: false });
      doc.text(`${item.weightKg}`, cols.weight, y, { lineBreak: false });
      doc.text(item.paymentLabel, cols.pay, y, { width: 52, ellipsis: true, lineBreak: false });
      doc.text(item.handlingSummary, cols.handling, y, {
        width: 75,
        ellipsis: true,
        lineBreak: false,
      });
      y += rowHeight;
    });

    // Signature block — verify >= 90pt vertical room remains before bottom margin
    const remainingSpace = doc.page.height - doc.page.margins.bottom - y;
    let finalSigY: number;
    if (remainingSpace < 90) {
      doc.addPage();
      currentPage += 1;
      const contY = drawContinuationHeader(currentPage);
      finalSigY = contY + 32;
    } else {
      finalSigY = Math.max(y + 32, doc.page.height - doc.page.margins.bottom - 58);
    }

    doc.moveTo(left, finalSigY).lineTo(left + 200, finalSigY).stroke();
    doc.moveTo(left + 300, finalSigY).lineTo(left + 500, finalSigY).stroke();
    doc.font('Helvetica').fontSize(8.5);
    doc.text('Kota Hub Operator Signature', left, finalSigY + 6, { lineBreak: false });
    doc.text(`${input.carrierName} Pickup Executive Signature`, left + 300, finalSigY + 6, {
      lineBreak: false,
    });

    // Stamp "Page X of Y" footers cleanly across all buffered pages
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      const footerY = doc.page.height - doc.page.margins.bottom - 14;
      doc
        .font('Helvetica')
        .fontSize(7.5)
        .text(`Page ${i - range.start + 1} of ${range.count}`, left, footerY, {
          width: pageWidth,
          align: 'right',
          lineBreak: false,
        });
    }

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
  user_id: string;
  carrier_id: string;
  awb_number: string | null;
  booking_channel: BookingChannel;
  external_order_id: string | null;
  payment_mode: 'PREPAID' | 'COD';
  cod_amount: Prisma.Decimal | null;
  dest_json: Prisma.JsonValue;
  actual_hub_weight_kg: Prisma.Decimal | null;
  chargeable_weight_kg: Prisma.Decimal;
  canonical_status: CanonicalStatus;
  hub_bin_location: string | null;
  piece_count: number;
  is_fragile: boolean;
  is_critical: boolean;
  insurance_opted: boolean;
  tamper_evident_seal_no: string | null;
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

  const txOutcome = await prisma.$transaction(
    async (tx) => {
      const carrier = await tx.carrier.findUnique({
        where: { id: input.carrierId },
        include: { config: true },
      });
      if (!carrier || !carrier.config) {
        throw new HubError(404, 'CARRIER_NOT_FOUND', 'Carrier not found');
      }

      const lockedRows = await tx.$queryRaw<LockedShipmentForManifest[]>`
        SELECT id, order_number, user_id, carrier_id, awb_number, booking_channel, external_order_id,
               payment_mode, cod_amount, dest_json, actual_hub_weight_kg, chargeable_weight_kg,
               canonical_status, hub_bin_location, piece_count, is_fragile, is_critical,
               insurance_opted, tamper_evident_seal_no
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
        const handlingTags: string[] = [];
        if (r.is_critical) handlingTags.push('CRITICAL');
        if (r.is_fragile) handlingTags.push('FRAGILE');
        if (r.insurance_opted) handlingTags.push('FOV');
        if (r.tamper_evident_seal_no) handlingTags.push(`SEAL:${r.tamper_evident_seal_no}`);
        return {
          awbNumber: r.awb_number ?? 'N/A',
          orderNumber: r.order_number,
          destPincode: dest.pincode ?? '—',
          weightKg: wNum.toFixed(3),
          paymentLabel,
          binLocation: r.hub_bin_location ?? `BAY-${carrier.code}`,
          pieceCount: r.piece_count ?? 1,
          handlingSummary: handlingTags.length > 0 ? handlingTags.join(' ') : 'STD',
        };
      });

      const expectedPdfKey = `manifests/${manifestCode}.pdf`;
      const createdManifest = await tx.hubManifest.create({
        data: {
          manifestCode,
          carrierId: carrier.id,
          hubOperatorId: actor.userId,
          parcelCount: lockedRows.length,
          pickupToken: pickupRes.pickupToken ?? null,
          manifestPdfUrl: expectedPdfKey,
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

      const cacheIdentifiers = lockedRows.flatMap((r) =>
        r.awb_number ? [r.order_number, r.awb_number] : [r.order_number],
      );

      const partnerHandoverEvents = lockedRows
        .filter((r) => r.booking_channel === 'PARTNER_API')
        .map((r) => ({
          vendorUserId: r.user_id,
          shipmentId: r.id,
          externalOrderId: r.external_order_id,
          orderNumber: r.order_number,
          awbNumber: r.awb_number,
          manifestCode,
          pickupToken: pickupRes.pickupToken ?? null,
        }));

      return {
        createdManifest,
        pdfInput: {
          manifestCode,
          carrierName: carrier.name,
          carrierCode: carrier.code,
          pickupToken: pickupRes.pickupToken ?? null,
          handedOverAt: now,
          totalWeightKg: (totalMg / 1000).toFixed(3),
          items: pdfItems,
        },
        cacheIdentifiers,
        partnerHandoverEvents,
      };
    },
    { maxWait: 5000, timeout: 15000 },
  );

  // Render & upload multi-page A4 PDF outside the DB transaction so CPU/IO work never holds PG row locks
  let finalManifest = txOutcome.createdManifest;
  try {
    const { storageKey } = await generateAndStoreManifestPdf(txOutcome.pdfInput, storage);
    uploadedPdfKey = storageKey;
    if (storageKey !== txOutcome.createdManifest.manifestPdfUrl) {
      finalManifest = await prisma.hubManifest.update({
        where: { id: txOutcome.createdManifest.id },
        data: { manifestPdfUrl: storageKey },
        include: { carrier: { select: { code: true, name: true } } },
      });
    }
  } catch (err) {
    if (uploadedPdfKey) {
      await storage.deleteObject(uploadedPdfKey).catch(() => {});
    }
    throw err;
  }

  await invalidateTrackingCache(txOutcome.cacheIdentifiers);
  for (const ev of txOutcome.partnerHandoverEvents) {
    await emitPartnerWebhookBestEffort({
      vendorUserId: ev.vendorUserId,
      eventType: 'shipment.handed_over',
      data: {
        shipmentId: ev.shipmentId,
        externalOrderId: ev.externalOrderId,
        orderNumber: ev.orderNumber,
        awbNumber: ev.awbNumber,
        manifestCode: ev.manifestCode,
        pickupToken: ev.pickupToken,
        canonicalStatus: 'HANDED_OVER_TO_CARRIER',
      },
    });
  }
  return serializeManifest(finalManifest);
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
