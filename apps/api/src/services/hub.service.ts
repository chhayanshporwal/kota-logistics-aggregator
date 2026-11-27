import { Prisma, type CanonicalStatus, type UserRole } from '@prisma/client';
import type {
  AddressInfo,
  DimensionsCm,
  ShipmentDto,
  WalletDto,
  WeightDiscrepancyDto,
} from '@mca/shared';
import { z } from 'zod';
import type { CarrierRegistry } from '../carriers/carrier.registry';
import { computeChargeableWeight } from '../carriers/rateCard.service';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { serializeDiscrepancy } from './discrepancy.service';
import {
  buildWeightRules,
  quoteCarrierServiceForShipment,
  type CarrierWithConfigAndCards,
} from './rateComparison.service';
import { serializeShipment } from './shipment.service';
import { invalidateTrackingCache } from './tracking.service';
import { getWalletSummary, holdWalletAmount, toPaise } from './wallet.service';

export class HubError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'HubError';
  }
}

export const inwardScanSchema = z
  .object({
    identifier: z.string().trim().min(2, 'AWB or Order Number is required').max(80),
    actualWeightKg: z.coerce
      .number()
      .finite()
      .positive('Actual weight must be greater than 0')
      .max(50000),
    lengthCm: z.coerce.number().finite().positive().max(1000).optional(),
    widthCm: z.coerce.number().finite().positive().max(1000).optional(),
    heightCm: z.coerce.number().finite().positive().max(1000).optional(),
  })
  .refine(
    (d) => {
      const provided = [d.lengthCm, d.widthCm, d.heightCm].filter((v) => v !== undefined).length;
      return provided === 0 || provided === 3;
    },
    {
      message: 'Provide all three dimensions (lengthCm, widthCm, heightCm) or omit all three',
      path: ['lengthCm'],
    },
  );

export type ValidatedInwardScanInput = z.infer<typeof inwardScanSchema>;

interface LockedShipmentForHubScan {
  id: string;
  order_number: string;
  user_id: string;
  carrier_id: string;
  awb_number: string | null;
  service_type: 'AIR' | 'SURFACE';
  payment_mode: 'PREPAID' | 'COD';
  cod_amount: Prisma.Decimal | null;
  declared_value: Prisma.Decimal;
  origin_json: Prisma.JsonValue;
  dest_json: Prisma.JsonValue;
  declared_weight_kg: Prisma.Decimal;
  chargeable_weight_kg: Prisma.Decimal;
  customer_price_inr: Prisma.Decimal;
  canonical_status: CanonicalStatus;
}

export interface InwardScanResponseDto {
  shipment: ShipmentDto;
  actualChargeableKg: string;
  discrepancy: WeightDiscrepancyDto | null;
  wallet: WalletDto | null;
}

/**
 * Kota Hub inward barcode scan & actual weight/dimension audit:
 * - Locks shipment row (`SELECT ... FOR UPDATE`), allows only `BOOKED` / `LABEL_GENERATED`
 * - Computes actual chargeable weight via live `carrier_configs`
 * - Flags `WeightDiscrepancy` + places atomic `Wallet.holdAmountInr` hold when overweight beyond tolerance
 */
export async function scanParcelInward(
  actor: { userId: string; role: UserRole; ipAddress?: string | null },
  input: ValidatedInwardScanInput,
  deps: { registry?: CarrierRegistry } = {},
): Promise<InwardScanResponseDto> {
  const identifier = input.identifier.trim();
  const dimensionsCm: DimensionsCm | undefined =
    input.lengthCm !== undefined && input.widthCm !== undefined && input.heightCm !== undefined
      ? { length: input.lengthCm, width: input.widthCm, height: input.heightCm }
      : undefined;

  const outcome = await prisma.$transaction(async (tx) => {
    const lockedRows = await tx.$queryRaw<LockedShipmentForHubScan[]>`
      SELECT id, order_number, user_id, carrier_id, awb_number, service_type,
             payment_mode, cod_amount, declared_value, origin_json, dest_json,
             declared_weight_kg, chargeable_weight_kg, customer_price_inr, canonical_status
      FROM shipments
      WHERE LOWER(awb_number) = LOWER(${identifier})
         OR LOWER(order_number) = LOWER(${identifier})
      FOR UPDATE
    `;

    if (lockedRows.length === 0) {
      throw new HubError(404, 'SHIPMENT_NOT_FOUND', `No shipment found for "${identifier}"`);
    }

    const row = lockedRows[0];

    if (row.canonical_status !== 'BOOKED' && row.canonical_status !== 'LABEL_GENERATED') {
      throw new HubError(
        409,
        'INVALID_HUB_INWARD_STATUS',
        `Shipment ${row.awb_number ?? row.order_number} cannot be scanned inward in ${row.canonical_status} status`,
      );
    }

    const [carrier, owner] = await Promise.all([
      tx.carrier.findUnique({
        where: { id: row.carrier_id },
        include: { config: true, rateCards: true },
      }),
      tx.user.findUnique({
        where: { id: row.user_id },
        select: { id: true, role: true },
      }),
    ]);

    if (!carrier || !carrier.config || !owner) {
      throw new HubError(500, 'CARRIER_CONFIG_MISSING', 'Shipment carrier configuration missing');
    }

    const rules = buildWeightRules(carrier as CarrierWithConfigAndCards);
    const actualChargeableKg = computeChargeableWeight(input.actualWeightKg, dimensionsCm, rules);
    const declaredChargeableKg = Number(row.chargeable_weight_kg);

    const actualChargeableMg = Math.round(actualChargeableKg * 1000);
    const declaredChargeableMg = Math.round(declaredChargeableKg * 1000);
    const toleranceMg = Math.round(env.weightDiscrepancyToleranceKg * 1000);

    const now = new Date();
    let createdDiscrepancy: WeightDiscrepancyDto | null = null;
    let updatedWallet: WalletDto | null = null;

    if (actualChargeableMg - declaredChargeableMg > toleranceMg) {
      const origin = row.origin_json as unknown as AddressInfo;
      const dest = row.dest_json as unknown as AddressInfo;

      const recomputed = await quoteCarrierServiceForShipment({
        carrier: carrier as CarrierWithConfigAndCards,
        serviceType: row.service_type,
        originPincode: origin.pincode,
        destinationPincode: dest.pincode,
        weightKg: input.actualWeightKg,
        dimensionsCm,
        paymentMode: row.payment_mode,
        declaredValueInr: Number(row.declared_value),
        codAmountInr: row.cod_amount ? Number(row.cod_amount) : 0,
        userRole: owner.role,
        registry: deps.registry,
      });

      const actualPricePaise = toPaise(recomputed.pricing.finalPriceInr);
      const declaredPricePaise = toPaise(row.customer_price_inr);
      const diffPaise = Math.max(0, actualPricePaise - declaredPricePaise);

      if (diffPaise > 0) {
        const differentialInr = diffPaise / 100;
        updatedWallet = await holdWalletAmount({
          userId: row.user_id,
          amountInr: differentialInr,
          tx,
        });

        const disputeDeadlineAt = new Date(
          now.getTime() + carrier.config.disputeWindowHrs * 3_600_000,
        );

        const wd = await tx.weightDiscrepancy.create({
          data: {
            shipmentId: row.id,
            userId: row.user_id,
            declaredWeightKg: Number(row.declared_weight_kg).toFixed(3),
            actualWeightKg: input.actualWeightKg.toFixed(3),
            declaredChargeableKg: declaredChargeableKg.toFixed(3),
            actualChargeableKg: actualChargeableKg.toFixed(3),
            differentialInr: differentialInr.toFixed(2),
            status: 'OPEN',
            disputeDeadlineAt,
          },
          include: {
            shipment: { select: { orderNumber: true, awbNumber: true } },
          },
        });
        createdDiscrepancy = serializeDiscrepancy(wd);

        await tx.notification.createMany({
          data: [
            {
              userId: row.user_id,
              type: 'WEIGHT_DISCREPANCY',
              title: `Weight Discrepancy Hold — ${row.order_number}`,
              message: `Kota Hub measured ${actualChargeableKg.toFixed(3)} kg vs declared ${declaredChargeableKg.toFixed(3)} kg. ₹${differentialInr.toFixed(2)} placed on wallet hold. Accept or dispute within ${carrier.config.disputeWindowHrs}h.`,
              referenceId: row.order_number,
            },
            {
              targetRole: 'SUPER_ADMIN',
              type: 'WEIGHT_DISCREPANCY',
              title: `Weight Discrepancy Flagged — ${row.order_number}`,
              message: `AWB ${row.awb_number ?? row.order_number}: declared ${declaredChargeableKg.toFixed(3)} kg, actual ${actualChargeableKg.toFixed(3)} kg (+₹${differentialInr.toFixed(2)} hold).`,
              referenceId: row.order_number,
            },
          ],
        });
      }
    }

    const updatedShipment = await tx.shipment.update({
      where: { id: row.id },
      data: {
        actualHubWeightKg: input.actualWeightKg.toFixed(3),
        canonicalStatus: 'RECEIVED_AT_HUB',
        lastTrackedAt: now,
      },
      include: { carrier: { select: { code: true, name: true } } },
    });

    await tx.trackingEvent.create({
      data: {
        shipmentId: row.id,
        canonicalStatus: 'RECEIVED_AT_HUB',
        rawCarrierStatus: 'HUB_INWARD',
        location: 'Kota Hub, RJ',
        remarks: createdDiscrepancy
          ? `Received at Kota Hub (${input.actualWeightKg.toFixed(3)} kg). Weight discrepancy flagged: +₹${createdDiscrepancy.differentialInr} hold.`
          : `Received at Kota Hub (${input.actualWeightKg.toFixed(3)} kg). Weight verified.`,
        eventTimestamp: now,
        source: 'HUB_SCAN',
      },
    });

    await tx.auditLog.create({
      data: {
        actorId: actor.userId,
        entityType: 'HUB_SCAN',
        entityId: row.id,
        action: 'INWARD_SCAN',
        oldValueJson: {
          canonicalStatus: row.canonical_status,
          declaredChargeableKg,
        },
        newValueJson: {
          canonicalStatus: 'RECEIVED_AT_HUB',
          actualWeightKg: input.actualWeightKg,
          actualChargeableKg,
          discrepancyId: createdDiscrepancy?.id ?? null,
          differentialInr: createdDiscrepancy?.differentialInr ?? null,
        },
        ipAddress: actor.ipAddress ?? null,
      },
    });

    if (!updatedWallet) {
      try {
        updatedWallet = await getWalletSummary(row.user_id);
      } catch {
        updatedWallet = null;
      }
    }

    return {
      shipment: serializeShipment(updatedShipment),
      actualChargeableKg: actualChargeableKg.toFixed(3),
      discrepancy: createdDiscrepancy,
      wallet: updatedWallet,
    };
  });

  await invalidateTrackingCache([outcome.shipment.orderNumber, outcome.shipment.awbNumber]);
  return outcome;
}
