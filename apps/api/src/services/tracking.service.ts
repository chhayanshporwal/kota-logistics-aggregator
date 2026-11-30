import { Prisma, type BookingChannel, type CanonicalStatus, type TrackingSource } from '@prisma/client';
import type { CarrierRegistry } from '../carriers/carrier.registry';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { getCacheRedisClient } from '../queues/redis';
import { handlePartnerSplitOnDelivery, handlePartnerSplitOnRto } from './partnerSplit.service';
import { emitPartnerWebhookBestEffort } from './partnerWebhook.service';
import { resolveCarrierAdapter } from './rateComparison.service';
import { evaluateStatusTransition, TERMINAL_STATUSES } from './trackingTransition';
import { debitWallet, toPaise } from './wallet.service';

export interface TrackingEventInput {
  awbNumber: string;
  canonicalStatus: CanonicalStatus;
  rawCarrierStatus: string;
  location?: string | null;
  remarks?: string | null;
  eventTimestamp: Date | string;
  source: TrackingSource;
  rawPayload?: unknown;
}

export interface TrackingProcessResult {
  awbNumber: string;
  shipmentId: string | null;
  orderNumber: string | null;
  ignoredUnknownAwb: boolean;
  insertedCount: number;
  skippedDuplicates: number;
  finalStatus: CanonicalStatus | null;
  ndrTriggered: boolean;
  rtoDebitedInr: string | null;
}

interface LockedShipmentForTracking {
  id: string;
  order_number: string;
  user_id: string;
  carrier_id: string;
  awb_number: string | null;
  canonical_status: CanonicalStatus;
  booking_channel: BookingChannel;
  external_order_id: string | null;
  customer_price_inr: Prisma.Decimal;
  cod_fee_inr: Prisma.Decimal | null;
  last_tracked_at: Date | null;
}

/**
 * Computes RTO freight charge in integer paise using `carrier_configs.rtoChargePct`
 * applied to forward shipping charges excluding COD fee (when `codFeeInr` is stored).
 */
export function computeRtoChargeInr(
  customerPriceInr: Prisma.Decimal | string | number,
  codFeeInr: Prisma.Decimal | string | number | null,
  rtoChargePct: Prisma.Decimal | string | number,
): number {
  const customerPricePaise = toPaise(customerPriceInr);
  const codFeePaise = codFeeInr !== null && codFeeInr !== undefined ? toPaise(codFeeInr) : 0;
  const rtoBasisPaise = Math.max(0, customerPricePaise - codFeePaise);
  const rtoPctBps = Math.round(Number(rtoChargePct) * 100);
  const rtoChargePaise = Math.round((rtoBasisPaise * rtoPctBps) / 10000);
  return rtoChargePaise / 100;
}

/**
 * Idempotently debits forward-failure RTO freight (`rto:${shipment.id}`) inside a caller transaction
 * and emits an `RTO_CHARGED` notification only on the first debit.
 */
export async function applyRtoDebitIfApplicable(
  tx: Prisma.TransactionClient,
  shipment: {
    id: string;
    orderNumber: string;
    userId: string;
    awbNumber: string | null;
    customerPriceInr: Prisma.Decimal | string | number;
    codFeeInr: Prisma.Decimal | string | number | null;
  },
  rtoChargePct: Prisma.Decimal | string | number,
): Promise<string | null> {
  const rtoCharge = computeRtoChargeInr(
    shipment.customerPriceInr,
    shipment.codFeeInr,
    rtoChargePct,
  );
  if (rtoCharge <= 0) return null;

  const debitRes = await debitWallet({
    userId: shipment.userId,
    amountInr: rtoCharge,
    category: 'RTO_CHARGE',
    idempotencyKey: `rto:${shipment.id}`,
    referenceId: shipment.orderNumber,
    allowNegative: true,
    tx,
  });

  if (!debitRes.idempotentReplay) {
    await tx.notification.create({
      data: {
        userId: shipment.userId,
        type: 'RTO_CHARGED',
        title: `RTO Freight Charged — ${shipment.orderNumber}`,
        message: `RTO parcel ${shipment.awbNumber ?? shipment.orderNumber} received at Kota Hub. ₹${rtoCharge.toFixed(2)} debited per carrier RTO terms (${Number(rtoChargePct).toFixed(2)}%).`,
        referenceId: shipment.orderNumber,
      },
    });
  }

  return rtoCharge.toFixed(2);
}

/** Best-effort fail-open invalidation of Redis public tracking cache keys. */
export async function invalidateTrackingCache(
  identifiers: Array<string | null | undefined>,
): Promise<void> {
  const keys = Array.from(
    new Set(
      identifiers
        .filter((id): id is string => Boolean(id && id.trim().length > 0))
        .map((id) => `track:${id.trim().toUpperCase()}`),
    ),
  );
  if (keys.length === 0) return;

  try {
    const client = getCacheRedisClient();
    if (client.status === 'wait') {
      await client.connect();
    }
    await client.del(...keys);
  } catch {
    // Fail-open: cache invalidation must never abort tracking writes
  }
}

/**
 * Processes normalized tracking events idempotently inside a PostgreSQL transaction:
 * - Locks shipment row via `SELECT ... FOR UPDATE`
 * - Deduplicates `tracking_events` via `(shipment_id, raw_carrier_status, event_timestamp)`
 * - Preserves historical late events while guarding against backward/terminal state regressions
 * - Executes `NDR_OPEN` and `RTO_RECEIVED_AT_HUB` financial/notification side effects atomically
 */
export async function processTrackingEvents(
  rawEvents: TrackingEventInput[],
): Promise<TrackingProcessResult[]> {
  if (rawEvents.length === 0) return [];

  // Group by AWB and sort chronologically within each AWB
  const byAwb = new Map<string, TrackingEventInput[]>();
  for (const ev of rawEvents) {
    const awb = ev.awbNumber.trim();
    if (!awb) continue;
    const list = byAwb.get(awb) ?? [];
    list.push({ ...ev, awbNumber: awb });
    byAwb.set(awb, list);
  }

  const results: TrackingProcessResult[] = [];

  for (const [awbNumber, events] of byAwb.entries()) {
    events.sort(
      (a, b) => new Date(a.eventTimestamp).getTime() - new Date(b.eventTimestamp).getTime(),
    );

    const outcome = await prisma.$transaction(async (tx) => {
      const lockedRows = await tx.$queryRaw<LockedShipmentForTracking[]>`
        SELECT id, order_number, user_id, carrier_id, awb_number, canonical_status,
               booking_channel, external_order_id, customer_price_inr, cod_fee_inr, last_tracked_at
        FROM shipments
        WHERE awb_number = ${awbNumber}
        FOR UPDATE
      `;

      if (lockedRows.length === 0) {
        return {
          awbNumber,
          shipmentId: null,
          orderNumber: null,
          ignoredUnknownAwb: true,
          insertedCount: 0,
          skippedDuplicates: 0,
          finalStatus: null,
          ndrTriggered: false,
          rtoDebitedInr: null,
          webhookMeta: null,
        };
      }

      const row = lockedRows[0];
      let currentStatus = row.canonical_status;
      let latestEventTs = row.last_tracked_at;
      let insertedCount = 0;
      let skippedDuplicates = 0;
      let ndrTriggered = false;
      let rtoDebitedInr: string | null = null;
      let splitUpdatedStatus: string | null = null;

      let cachedCarrierConfig: Awaited<ReturnType<typeof tx.carrierConfig.findUnique>> | undefined;
      const getCarrierConfig = async () => {
        if (cachedCarrierConfig === undefined) {
          cachedCarrierConfig = await tx.carrierConfig.findUnique({
            where: { carrierId: row.carrier_id },
          });
        }
        return cachedCarrierConfig;
      };

      for (const ev of events) {
        const eventTimestamp = new Date(ev.eventTimestamp);
        if (Number.isNaN(eventTimestamp.getTime())) {
          throw new Error(`Invalid tracking event timestamp for AWB ${awbNumber}`);
        }

        const existing = await tx.trackingEvent.findUnique({
          where: {
            tracking_event_idempotency: {
              shipmentId: row.id,
              rawCarrierStatus: ev.rawCarrierStatus,
              eventTimestamp,
            },
          },
          select: { id: true },
        });

        if (existing) {
          skippedDuplicates += 1;
          continue;
        }

        await tx.trackingEvent.create({
          data: {
            shipmentId: row.id,
            canonicalStatus: ev.canonicalStatus,
            rawCarrierStatus: ev.rawCarrierStatus,
            location: ev.location ?? null,
            remarks: ev.remarks ?? null,
            eventTimestamp,
            source: ev.source,
            rawPayload:
              ev.rawPayload !== undefined
                ? (ev.rawPayload as Prisma.InputJsonValue)
                : Prisma.JsonNull,
          },
        });
        insertedCount += 1;

        if (!latestEventTs || eventTimestamp > latestEventTs) {
          latestEventTs = eventTimestamp;
        }

        const transition = evaluateStatusTransition(currentStatus, ev.canonicalStatus);
        if (transition.shouldUpdateShipmentStatus) {
          currentStatus = transition.nextStatus;

          if (currentStatus === 'NDR_OPEN') {
            ndrTriggered = true;
            const reasonCode = (ev.remarks || ev.rawCarrierStatus).slice(0, 200);
            const openNdr = await tx.ndrCase.findFirst({
              where: { shipmentId: row.id, actionTaken: 'PENDING' },
              orderBy: { createdAt: 'desc' },
            });

            if (openNdr) {
              await tx.ndrCase.update({
                where: { id: openNdr.id },
                data: {
                  attemptCount: { increment: 1 },
                  reasonCode,
                },
              });
            } else {
              await tx.ndrCase.create({
                data: {
                  shipmentId: row.id,
                  reasonCode,
                  attemptCount: 1,
                  actionTaken: 'PENDING',
                },
              });
            }

            await tx.notification.createMany({
              data: [
                {
                  userId: row.user_id,
                  type: 'NDR_OPEN',
                  title: `Delivery Exception (NDR) — ${row.order_number}`,
                  message: `Shipment ${awbNumber} (${row.order_number}) reported NDR: ${reasonCode}. Choose Reattempt or RTO.`,
                  referenceId: row.order_number,
                },
                {
                  targetRole: 'SUPER_ADMIN',
                  type: 'NDR_OPEN',
                  title: `NDR Opened — ${row.order_number}`,
                  message: `AWB ${awbNumber} entered NDR_OPEN (${reasonCode}).`,
                  referenceId: row.order_number,
                },
              ],
            });
          }

          if (currentStatus === 'DELIVERED') {
            const deliveredSplit = await handlePartnerSplitOnDelivery(tx, row.id);
            if (deliveredSplit) {
              splitUpdatedStatus = deliveredSplit.splitStatus;
            }
          }

          if (currentStatus === 'RTO_INITIATED' || currentStatus === 'RTO_RECEIVED_AT_HUB') {
            const config = await getCarrierConfig();
            const rtoPct = config ? config.rtoChargePct : 0;
            const codSplitRto = await handlePartnerSplitOnRto(tx, {
              shipmentId: row.id,
              orderNumber: row.order_number,
              userId: row.user_id,
              awbNumber: row.awb_number,
              customerPriceInr: row.customer_price_inr,
              codFeeInr: row.cod_fee_inr,
              rtoChargePct: rtoPct,
            });
            if (codSplitRto?.handledCodSplit) {
              rtoDebitedInr = codSplitRto.recoveryInr;
              if (codSplitRto.justCharged) {
                splitUpdatedStatus = 'RTO_CHARGED';
              }
            } else if (currentStatus === 'RTO_RECEIVED_AT_HUB' && config) {
              rtoDebitedInr = await applyRtoDebitIfApplicable(
                tx,
                {
                  id: row.id,
                  orderNumber: row.order_number,
                  userId: row.user_id,
                  awbNumber: row.awb_number,
                  customerPriceInr: row.customer_price_inr,
                  codFeeInr: row.cod_fee_inr,
                },
                config.rtoChargePct,
              );
            }
          }
        }
      }

      if (
        currentStatus !== row.canonical_status ||
        latestEventTs !== row.last_tracked_at ||
        insertedCount > 0
      ) {
        await tx.shipment.update({
          where: { id: row.id },
          data: {
            canonicalStatus: currentStatus,
            lastTrackedAt: latestEventTs ?? new Date(),
          },
        });
      }

      return {
        awbNumber,
        shipmentId: row.id,
        orderNumber: row.order_number,
        ignoredUnknownAwb: false,
        insertedCount,
        skippedDuplicates,
        finalStatus: currentStatus,
        ndrTriggered,
        rtoDebitedInr,
        webhookMeta:
          currentStatus !== row.canonical_status && row.booking_channel === 'PARTNER_API'
            ? {
                vendorUserId: row.user_id,
                externalOrderId: row.external_order_id,
                splitUpdatedStatus,
              }
            : splitUpdatedStatus
              ? {
                  vendorUserId: row.user_id,
                  externalOrderId: row.external_order_id,
                  splitUpdatedStatus,
                }
              : null,
      };
    });

    if (!outcome.ignoredUnknownAwb && outcome.insertedCount > 0) {
      await invalidateTrackingCache([outcome.orderNumber, outcome.awbNumber]);
    }

    if (outcome.webhookMeta && outcome.finalStatus) {
      const eventType =
        outcome.finalStatus === 'DELIVERED'
          ? 'shipment.delivered'
          : outcome.finalStatus === 'RTO_INITIATED' ||
              outcome.finalStatus === 'RTO_RECEIVED_AT_HUB'
            ? 'shipment.rto'
            : outcome.finalStatus === 'CANCELLED'
              ? 'shipment.cancelled'
              : null;

      if (eventType && outcome.shipmentId && outcome.orderNumber) {
        await emitPartnerWebhookBestEffort({
          vendorUserId: outcome.webhookMeta.vendorUserId,
          eventType,
          data: {
            shipmentId: outcome.shipmentId,
            externalOrderId: outcome.webhookMeta.externalOrderId,
            orderNumber: outcome.orderNumber,
            awbNumber: outcome.awbNumber,
            canonicalStatus: outcome.finalStatus,
            rtoDebitedInr: outcome.rtoDebitedInr,
          },
        });
      }

      if (outcome.webhookMeta.splitUpdatedStatus && outcome.shipmentId && outcome.orderNumber) {
        await emitPartnerWebhookBestEffort({
          vendorUserId: outcome.webhookMeta.vendorUserId,
          eventType: 'settlement.split_updated',
          data: {
            shipmentId: outcome.shipmentId,
            externalOrderId: outcome.webhookMeta.externalOrderId,
            orderNumber: outcome.orderNumber,
            awbNumber: outcome.awbNumber,
            splitStatus: outcome.webhookMeta.splitUpdatedStatus,
            rtoRecoveryChargedInr: outcome.rtoDebitedInr,
          },
        });
      }
    }

    results.push({
      awbNumber: outcome.awbNumber,
      shipmentId: outcome.shipmentId,
      orderNumber: outcome.orderNumber,
      ignoredUnknownAwb: outcome.ignoredUnknownAwb,
      insertedCount: outcome.insertedCount,
      skippedDuplicates: outcome.skippedDuplicates,
      finalStatus: outcome.finalStatus,
      ndrTriggered: outcome.ndrTriggered,
      rtoDebitedInr: outcome.rtoDebitedInr,
    });
  }

  return results;
}

export interface PollStaleShipmentsResult {
  polledCount: number;
  updatedEventsCount: number;
  errors: Array<{ awbNumber: string; error: string }>;
}

/**
 * Fallback polling job: queries active non-terminal shipments whose `lastTrackedAt`
 * (or `createdAt` when never tracked) is older than `staleHours` and syncs via `adapter.trackShipment()`.
 */
export async function pollStaleShipments(deps?: {
  registry?: CarrierRegistry;
  staleHours?: number;
  now?: Date;
}): Promise<PollStaleShipmentsResult> {
  const staleHours = deps?.staleHours ?? env.trackingStaleHours;
  const now = deps?.now ?? new Date();
  const cutoff = new Date(now.getTime() - staleHours * 3_600_000);

  const staleShipments = await prisma.shipment.findMany({
    where: {
      awbNumber: { not: null },
      canonicalStatus: { notIn: Array.from(TERMINAL_STATUSES) },
      OR: [
        { lastTrackedAt: { lt: cutoff } },
        { lastTrackedAt: null, createdAt: { lt: cutoff } },
      ],
    },
    include: {
      carrier: { include: { config: true } },
    },
    orderBy: [{ lastTrackedAt: 'asc' }, { createdAt: 'asc' }],
    take: 100,
  });

  let polledCount = 0;
  let updatedEventsCount = 0;
  const errors: Array<{ awbNumber: string; error: string }> = [];

  for (const shipment of staleShipments) {
    if (!shipment.awbNumber || !shipment.carrier.config) continue;
    const adapter = resolveCarrierAdapter(shipment.carrier, deps?.registry);
    if (!adapter) continue;

    try {
      polledCount += 1;
      const carrierEvents = await adapter.trackShipment(shipment.awbNumber);
      const processed = await processTrackingEvents(
        carrierEvents.map((ev) => ({
          awbNumber: ev.awbNumber,
          canonicalStatus: ev.canonicalStatus,
          rawCarrierStatus: ev.rawCarrierStatus,
          location: ev.location,
          remarks: ev.remarks,
          eventTimestamp: ev.eventTimestamp,
          source: 'POLL' as const,
          rawPayload: ev.rawPayload,
        })),
      );
      for (const r of processed) {
        updatedEventsCount += r.insertedCount;
      }
    } catch (err) {
      errors.push({
        awbNumber: shipment.awbNumber,
        error: err instanceof Error ? err.message : 'Polling failed',
      });
    }
  }

  return { polledCount, updatedEventsCount, errors };
}
