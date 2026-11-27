import type { ICarrierAdapter } from '@mca/shared';
import bcrypt from 'bcryptjs';
import { Queue } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MockCarrierAdapter } from '../../carriers/adapters/mock.adapter';
import { CarrierRegistry } from '../../carriers/carrier.registry';
import { env } from '../../config/env';
import { prisma } from '../../db/prisma';
import { seedDatabase } from '../../db/seedData';
import { closeRedisConnections, getBullMqConnectionOptions } from '../redis';
import {
  createWebhookWorker,
  enqueueCarrierWebhook,
  type CarrierWebhookDlqData,
  type CarrierWebhookJobData,
} from '../tracking.queue';
import { pollStaleShipments } from '../../services/tracking.service';

async function waitForCondition(
  check: () => Promise<boolean>,
  timeoutMs = 5000,
  intervalMs = 50,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

describe('BullMQ Webhook Worker, DLQ & Polling Fallback', () => {
  const createdUserIds: string[] = [];
  const createdShipmentIds: string[] = [];
  const createdAuditIds: string[] = [];
  const queuesToClose: Queue[] = [];

  let vendorId = '';
  let dtdcCarrierId = '';
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const testQueueName = `carrier-webhooks-test-${suffix}`;
  const testDlqName = `carrier-webhooks-dlq-test-${suffix}`;

  beforeAll(async () => {
    await seedDatabase(prisma, env.encryptionKey);
    const dtdc = await prisma.carrier.findUniqueOrThrow({ where: { code: 'DTDC' } });
    dtdcCarrierId = dtdc.id;

    const pwHash = await bcrypt.hash('Test@1234', 4);
    const vendor = await prisma.user.create({
      data: {
        role: 'VENDOR',
        name: `Queue Vendor ${suffix}`,
        email: `q_vendor_${suffix}@mca-kota.in`,
        phone: `93${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'APPROVED',
      },
    });
    createdUserIds.push(vendor.id);
    vendorId = vendor.id;
    await prisma.wallet.create({ data: { userId: vendor.id, balanceInr: '500.00' } });
  });

  afterAll(async () => {
    for (const q of queuesToClose) {
      try {
        await q.obliterate({ force: true });
      } catch {
        // ignore
      }
      await q.close();
    }
    await closeRedisConnections();

    if (createdAuditIds.length > 0) {
      await prisma.auditLog.deleteMany({ where: { id: { in: createdAuditIds } } });
    }
    if (createdShipmentIds.length > 0) {
      await prisma.trackingEvent.deleteMany({
        where: { shipmentId: { in: createdShipmentIds } },
      });
      await prisma.shipment.deleteMany({ where: { id: { in: createdShipmentIds } } });
    }
    if (createdUserIds.length > 0) {
      await prisma.notification.deleteMany({
        where: { OR: [{ userId: { in: createdUserIds } }, { targetRole: 'SUPER_ADMIN' }] },
      });
      await prisma.wallet.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await prisma.$disconnect();
  });

  it('processes queued carrier webhook job live via BullMQ worker and updates DB', async () => {
    const awb = `DTDC-BULLMQ-${Date.now()}`;
    const orderNumber = `MCA-BULL-${Date.now()}`;
    const shipment = await prisma.shipment.create({
      data: {
        orderNumber,
        userId: vendorId,
        carrierId: dtdcCarrierId,
        awbNumber: awb,
        direction: 'FORWARD',
        serviceType: 'SURFACE',
        fulfillmentMode: 'HUB_DROP',
        paymentMode: 'PREPAID',
        declaredValue: '1000.00',
        originJson: { city: 'Kota', state: 'Rajasthan', pincode: '324005' },
        destJson: { city: 'Delhi', state: 'Delhi', pincode: '110001' },
        declaredWeightKg: '1.000',
        chargeableWeightKg: '1.000',
        carrierCostInr: '80.00',
        customerPriceInr: '110.00',
        gstInr: '16.78',
        canonicalStatus: 'LABEL_GENERATED',
      },
    });
    createdShipmentIds.push(shipment.id);

    const queue = new Queue<CarrierWebhookJobData>(testQueueName, {
      connection: getBullMqConnectionOptions(),
    });
    const dlq = new Queue<CarrierWebhookDlqData>(testDlqName, {
      connection: getBullMqConnectionOptions(),
    });
    queuesToClose.push(queue, dlq);

    const worker = createWebhookWorker({ queueName: testQueueName, dlq });
    try {
      await enqueueCarrierWebhook(
        {
          carrierCode: 'DTDC',
          carrierId: dtdcCarrierId,
          event: {
            awbNumber: awb,
            canonicalStatus: 'IN_TRANSIT',
            rawCarrierStatus: 'IT',
            location: 'Jaipur Transit Hub',
            remarks: 'Processed via BullMQ worker',
            eventTimestamp: '2026-01-15T10:00:00.000Z',
          },
        },
        { queue },
      );

      await waitForCondition(async () => {
        const s = await prisma.shipment.findUnique({ where: { id: shipment.id } });
        return s?.canonicalStatus === 'IN_TRANSIT';
      });

      const events = await prisma.trackingEvent.findMany({ where: { shipmentId: shipment.id } });
      expect(events).toHaveLength(1);
      expect(events[0].source).toBe('WEBHOOK');
    } finally {
      await worker.close();
    }
  });

  it('retries failed job 5 times with exponential backoff, moves to DLQ, logs AuditLog & admin Notification', async () => {
    const dlqQueueName = `${testQueueName}-dlqcase`;
    const dlqTargetName = `${testDlqName}-dlqcase`;
    const failAwb = `DTDC-FAIL-${Date.now()}`;

    const queue = new Queue<CarrierWebhookJobData>(dlqQueueName, {
      connection: getBullMqConnectionOptions(),
    });
    const dlq = new Queue<CarrierWebhookDlqData>(dlqTargetName, {
      connection: getBullMqConnectionOptions(),
    });
    queuesToClose.push(queue, dlq);

    let attemptsObserved = 0;
    const worker = createWebhookWorker({
      queueName: dlqQueueName,
      dlq,
      processor: async () => {
        attemptsObserved += 1;
        throw new Error('Simulated persistent DB failure');
      },
    });

    try {
      await enqueueCarrierWebhook(
        {
          carrierCode: 'DTDC',
          carrierId: dtdcCarrierId,
          event: {
            awbNumber: failAwb,
            canonicalStatus: 'IN_TRANSIT',
            rawCarrierStatus: 'IT',
            eventTimestamp: '2026-01-15T11:00:00.000Z',
          },
        },
        { queue, attempts: 5, backoffDelayMs: 20 },
      );

      await waitForCondition(async () => {
        const audit = await prisma.auditLog.findFirst({
          where: { entityType: 'CARRIER_WEBHOOK', entityId: failAwb, action: 'WEBHOOK_DLQ' },
        });
        return Boolean(audit);
      }, 8000);

      expect(attemptsObserved).toBe(5);
      expect(await dlq.getWaitingCount()).toBe(1);

      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { entityType: 'CARRIER_WEBHOOK', entityId: failAwb, action: 'WEBHOOK_DLQ' },
      });
      createdAuditIds.push(audit.id);

      const adminNotif = await prisma.notification.findFirstOrThrow({
        where: { targetRole: 'SUPER_ADMIN', type: 'WEBHOOK_DLQ', referenceId: failAwb },
      });
      expect(adminNotif.message).toContain('failed after 5 attempts');
    } finally {
      await worker.close();
    }
  });

  it('pollStaleShipments polls only active non-terminal shipments stale >12h', async () => {
    const now = new Date('2026-01-20T12:00:00.000Z');
    const staleDate = new Date('2026-01-19T20:00:00.000Z'); // 16h ago
    const freshDate = new Date('2026-01-20T10:00:00.000Z'); // 2h ago

    const staleAwb = `DTDC-STALE-${Date.now()}`;
    const freshAwb = `DTDC-FRESH-${Date.now()}`;
    const terminalAwb = `DTDC-TERM-${Date.now()}`;

    const baseData = {
      userId: vendorId,
      carrierId: dtdcCarrierId,
      direction: 'FORWARD' as const,
      serviceType: 'SURFACE' as const,
      fulfillmentMode: 'HUB_DROP' as const,
      paymentMode: 'PREPAID' as const,
      declaredValue: '1000.00',
      originJson: { city: 'Kota', state: 'Rajasthan', pincode: '324005' },
      destJson: { city: 'Mumbai', state: 'Maharashtra', pincode: '400001' },
      declaredWeightKg: '1.000',
      chargeableWeightKg: '1.000',
      carrierCostInr: '80.00',
      customerPriceInr: '110.00',
      gstInr: '16.78',
    };

    const [staleShip, freshShip, termShip] = await Promise.all([
      prisma.shipment.create({
        data: {
          ...baseData,
          orderNumber: `MCA-STALE-${Date.now()}`,
          awbNumber: staleAwb,
          canonicalStatus: 'LABEL_GENERATED',
          lastTrackedAt: staleDate,
        },
      }),
      prisma.shipment.create({
        data: {
          ...baseData,
          orderNumber: `MCA-FRESH-${Date.now()}`,
          awbNumber: freshAwb,
          canonicalStatus: 'IN_TRANSIT',
          lastTrackedAt: freshDate,
        },
      }),
      prisma.shipment.create({
        data: {
          ...baseData,
          orderNumber: `MCA-TERM-${Date.now()}`,
          awbNumber: terminalAwb,
          canonicalStatus: 'DELIVERED',
          lastTrackedAt: staleDate,
        },
      }),
    ]);
    createdShipmentIds.push(staleShip.id, freshShip.id, termShip.id);

    const polledAwbs: string[] = [];
    const baseMock = new MockCarrierAdapter({
      carrierCode: 'DTDC',
      segment: 'PARCEL',
      rules: { volumetricDivisor: 5000, minWeightKg: 0.5, weightSlabKg: 0.5 },
    });
    const spyAdapter: ICarrierAdapter = {
      carrierCode: 'DTDC',
      checkServiceability: (...args) => baseMock.checkServiceability(...args),
      getRates: (...args) => baseMock.getRates(...args),
      createShipment: (...args) => baseMock.createShipment(...args),
      cancelShipment: (...args) => baseMock.cancelShipment(...args),
      schedulePickup: (...args) => baseMock.schedulePickup(...args),
      createReversePickup: (...args) => baseMock.createReversePickup(...args),
      parseWebhook: (...args) => baseMock.parseWebhook(...args),
      trackShipment: async (awb) => {
        polledAwbs.push(awb);
        return baseMock.trackShipment(awb);
      },
    };
    const registry = new CarrierRegistry();
    registry.register(spyAdapter);

    const pollRes = await pollStaleShipments({ registry, staleHours: 12, now });
    expect(pollRes.errors).toHaveLength(0);
    expect(polledAwbs).toContain(staleAwb);
    expect(polledAwbs).not.toContain(freshAwb);
    expect(polledAwbs).not.toContain(terminalAwb);

    const updatedStale = await prisma.shipment.findUniqueOrThrow({ where: { id: staleShip.id } });
    expect(updatedStale.canonicalStatus).toBe('IN_TRANSIT');
  });
});
