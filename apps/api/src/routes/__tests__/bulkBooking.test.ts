import { promises as fs } from 'fs';
import path from 'path';
import bcrypt from 'bcryptjs';
import { Queue } from 'bullmq';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../app';
import { env } from '../../config/env';
import { prisma } from '../../db/prisma';
import { seedDatabase } from '../../db/seedData';
import {
  closeBulkQueues,
  createBulkBookingWorker,
  getBulkBookingQueue,
  type BulkBookingJobData,
} from '../../queues/bulk.queue';
import { closeRedisConnections, getBullMqConnectionOptions } from '../../queues/redis';
import {
  BULK_CSV_HEADERS,
  createBulkBookingJob,
  processBulkBookingJob,
} from '../../services/bulkBooking.service';
import { signAccessToken } from '../../utils/jwt';

async function waitForCondition(
  check: () => Promise<boolean>,
  timeoutMs = 8000,
  intervalMs = 50,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

describe('Bulk CSV Booking Queue (POST /api/v1/shipments/bulk)', () => {
  const createdUserIds: string[] = [];
  const queuesToClose: Queue[] = [];
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

  let vendor1Id = '';
  let vendor1Token = '';
  let vendor2Id = '';
  let vendor2Token = '';
  let retailToken = '';
  let staffToken = '';
  let httpJobId = '';

  beforeAll(async () => {
    await seedDatabase(prisma, env.encryptionKey);
    const pwHash = await bcrypt.hash('Test@1234', 4);

    const staffLogin = await request(app).post('/api/v1/auth/login').send({
      identifier: 'staff@mca-kota.in',
      password: 'Staff@123',
    });
    staffToken = staffLogin.body.accessToken;

    const v1 = await prisma.user.create({
      data: {
        role: 'VENDOR',
        name: `Bulk Vendor 1 ${suffix}`,
        email: `bulk_v1_${suffix}@mca-kota.in`,
        phone: `98${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'APPROVED',
      },
    });
    createdUserIds.push(v1.id);
    vendor1Id = v1.id;
    vendor1Token = signAccessToken(v1.id, v1.role);
    await prisma.wallet.create({ data: { userId: v1.id, balanceInr: '5000.00' } });

    const v2 = await prisma.user.create({
      data: {
        role: 'VENDOR',
        name: `Bulk Vendor 2 ${suffix}`,
        email: `bulk_v2_${suffix}@mca-kota.in`,
        phone: `97${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'APPROVED',
      },
    });
    createdUserIds.push(v2.id);
    vendor2Id = v2.id;
    vendor2Token = signAccessToken(v2.id, v2.role);
    await prisma.wallet.create({ data: { userId: v2.id, balanceInr: '1000.00' } });

    const retail = await prisma.user.create({
      data: {
        role: 'RETAIL_CUSTOMER',
        name: `Bulk Retail ${suffix}`,
        email: `bulk_ret_${suffix}@mca-kota.in`,
        phone: `96${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'UNVERIFIED',
      },
    });
    createdUserIds.push(retail.id);
    retailToken = signAccessToken(retail.id, retail.role);
  });

  afterAll(async () => {
    for (const q of queuesToClose) {
      await q.obliterate({ force: true }).catch(() => undefined);
      await q.close().catch(() => undefined);
    }
    if (httpJobId) {
      await getBulkBookingQueue()
        .remove(`bulk-${httpJobId}`)
        .catch(() => undefined);
    }
    await closeBulkQueues();
    await closeRedisConnections();

    if (createdUserIds.length > 0) {
      const shipments = await prisma.shipment.findMany({
        where: { userId: { in: createdUserIds } },
        select: { id: true, labelUrl: true },
      });
      const invoices = await prisma.gstInvoice.findMany({
        where: { userId: { in: createdUserIds } },
        select: { pdfUrl: true },
      });
      for (const s of shipments) {
        if (s.labelUrl) {
          await fs
            .rm(path.join(env.storageLocalPath, s.labelUrl), { force: true })
            .catch(() => undefined);
        }
      }
      for (const inv of invoices) {
        await fs
          .rm(path.join(env.storageLocalPath, inv.pdfUrl), { force: true })
          .catch(() => undefined);
      }

      const shipmentIds = shipments.map((s) => s.id);
      await prisma.gstInvoice.deleteMany({ where: { userId: { in: createdUserIds } } });
      if (shipmentIds.length > 0) {
        await prisma.trackingEvent.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
        await prisma.shipment.deleteMany({ where: { id: { in: shipmentIds } } });
      }

      const jobs = await prisma.bulkBookingJob.findMany({
        where: { userId: { in: createdUserIds } },
        select: { id: true },
      });
      const jobIds = jobs.map((j) => j.id);
      if (jobIds.length > 0) {
        await prisma.auditLog.deleteMany({ where: { entityId: { in: jobIds } } });
        await prisma.bulkBookingRow.deleteMany({ where: { jobId: { in: jobIds } } });
        await prisma.bulkBookingJob.deleteMany({ where: { id: { in: jobIds } } });
      }

      await prisma.notification.deleteMany({ where: { userId: { in: createdUserIds } } });
      const wallets = await prisma.wallet.findMany({
        where: { userId: { in: createdUserIds } },
        select: { id: true },
      });
      const walletIds = wallets.map((w) => w.id);
      if (walletIds.length > 0) {
        await prisma.walletLedger.deleteMany({ where: { walletId: { in: walletIds } } });
        await prisma.wallet.deleteMany({ where: { id: { in: walletIds } } });
      }
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await prisma.$disconnect();
  });

  it('serves CSV template and enforces RBAC + Idempotency-Key + 1..200 row bounds', async () => {
    // Non-vendor/admin roles blocked (403)
    for (const token of [retailToken, staffToken]) {
      const tpl = await request(app)
        .get('/api/v1/shipments/bulk/template')
        .set('Authorization', `Bearer ${token}`);
      expect(tpl.status).toBe(403);

      const post = await request(app)
        .post('/api/v1/shipments/bulk')
        .set('Authorization', `Bearer ${token}`)
        .set('Idempotency-Key', 'x');
      expect(post.status).toBe(403);
    }

    // Template CSV headers
    const tplRes = await request(app)
      .get('/api/v1/shipments/bulk/template')
      .set('Authorization', `Bearer ${vendor1Token}`);
    expect(tplRes.status).toBe(200);
    expect(tplRes.headers['content-type']).toContain('text/csv');
    expect(tplRes.text).toContain(BULK_CSV_HEADERS.join(','));

    // Missing Idempotency-Key -> 400
    const noKey = await request(app)
      .post('/api/v1/shipments/bulk')
      .set('Authorization', `Bearer ${vendor1Token}`)
      .attach('file', Buffer.from(tplRes.text, 'utf8'), 'orders.csv');
    expect(noKey.status).toBe(400);

    // Empty CSV (header only) -> 400
    const emptyCsv = `${BULK_CSV_HEADERS.join(',')}\n`;
    const emptyRes = await request(app)
      .post('/api/v1/shipments/bulk')
      .set('Authorization', `Bearer ${vendor1Token}`)
      .set('Idempotency-Key', `empty-${suffix}`)
      .attach('file', Buffer.from(emptyCsv, 'utf8'), 'empty.csv');
    expect(emptyRes.status).toBe(400);

    // >200 rows -> 400
    const dataRow = tplRes.text.split(/\r?\n/)[1];
    const tooManyCsv = [BULK_CSV_HEADERS.join(','), ...Array(201).fill(dataRow)].join('\n');
    const tooManyRes = await request(app)
      .post('/api/v1/shipments/bulk')
      .set('Authorization', `Bearer ${vendor1Token}`)
      .set('Idempotency-Key', `many-${suffix}`)
      .attach('file', Buffer.from(tooManyCsv, 'utf8'), 'many.csv');
    expect(tooManyRes.status).toBe(400);
  });

  it('queues HTTP POST /bulk idempotently (202 -> 200 replay) and isolates jobs per vendor', async () => {
    const header = BULK_CSV_HEADERS.join(',');
    const validRow =
      'DTDC,SURFACE,HUB_DROP,PREPAID,PARCEL,1.0,20,15,10,1500,,,Kota Traders,9829012345,Shop 12 Vigyan Nagar,Kota,Rajasthan,324005,Amit Verma,9811012345,42 CP,New Delhi,Delhi,110001';
    const csv = `${header}\n${validRow}\n`;
    const key = `http-bulk-${suffix}`;

    const first = await request(app)
      .post('/api/v1/shipments/bulk')
      .set('Authorization', `Bearer ${vendor2Token}`)
      .set('Idempotency-Key', key)
      .attach('file', Buffer.from(csv, 'utf8'), 'batch1.csv');
    expect(first.status).toBe(202);
    expect(first.body.idempotentReplay).toBe(false);
    expect(first.body.job.status).toBe('QUEUED');
    expect(first.body.job.totalRows).toBe(1);
    expect(first.body.job.userId).toBe(vendor2Id);

    const jobId = first.body.job.id as string;
    httpJobId = jobId;

    // Replay returns 200 without creating a second job
    const replay = await request(app)
      .post('/api/v1/shipments/bulk')
      .set('Authorization', `Bearer ${vendor2Token}`)
      .set('Idempotency-Key', key)
      .attach('file', Buffer.from(csv, 'utf8'), 'batch1.csv');
    expect(replay.status).toBe(200);
    expect(replay.body.idempotentReplay).toBe(true);
    expect(replay.body.job.id).toBe(jobId);

    // Other vendor blocked (403)
    const forbidden = await request(app)
      .get(`/api/v1/shipments/bulk/${jobId}`)
      .set('Authorization', `Bearer ${vendor1Token}`);
    expect(forbidden.status).toBe(403);

    // Owner list & detail work
    const listRes = await request(app)
      .get('/api/v1/shipments/bulk')
      .set('Authorization', `Bearer ${vendor2Token}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.jobs.some((j: { id: string }) => j.id === jobId)).toBe(true);
  });

  it('processes mixed valid/invalid/eway-missing CSV live via BullMQ worker with PARTIAL_FAILURE and single debit', async () => {
    const header = BULK_CSV_HEADERS.join(',');
    const row1Valid =
      'DTDC,SURFACE,HUB_DROP,PREPAID,PARCEL,1.0,20,15,10,1500,,,Kota Traders,9829012345,Shop 12 Vigyan Nagar,Kota,Rajasthan,324005,Amit Verma,9811012345,42 CP,New Delhi,Delhi,110001';
    const row2MissingEway =
      'DTDC,SURFACE,HUB_DROP,PREPAID,PARCEL,1.0,20,15,10,60000,,,Kota Traders,9829012345,Shop 12 Vigyan Nagar,Kota,Rajasthan,324005,Amit Verma,9811012345,42 CP,New Delhi,Delhi,110001';
    const row3BadCarrierPin =
      'BADCARRIER,SURFACE,HUB_DROP,PREPAID,PARCEL,1.0,20,15,10,1500,,,Kota Traders,9829012345,Shop 12 Vigyan Nagar,Kota,Rajasthan,324005,Amit Verma,9811012345,42 CP,New Delhi,Delhi,123';

    const csv = `${header}\n${row1Valid}\n${row2MissingEway}\n${row3BadCarrierPin}\n`;
    const testQueueName = `bulk-booking-test-${suffix}`;
    const testQueue = new Queue<BulkBookingJobData>(testQueueName, {
      connection: getBullMqConnectionOptions(),
    });
    queuesToClose.push(testQueue);

    const worker = createBulkBookingWorker({
      queueName: testQueueName,
      processor: async (data) => processBulkBookingJob(data.jobId),
    });

    try {
      const beforeWallet = await prisma.wallet.findUniqueOrThrow({ where: { userId: vendor1Id } });
      const created = await createBulkBookingJob(
        { userId: vendor1Id, role: 'VENDOR' },
        `live-worker-${suffix}`,
        Buffer.from(csv, 'utf8'),
        'mixed-3-rows.csv',
        { queue: testQueue },
      );

      await waitForCondition(async () => {
        const j = await prisma.bulkBookingJob.findUnique({ where: { id: created.job.id } });
        return j?.status === 'PARTIAL_FAILURE';
      });

      const detailRes = await request(app)
        .get(`/api/v1/shipments/bulk/${created.job.id}`)
        .set('Authorization', `Bearer ${vendor1Token}`);
      expect(detailRes.status).toBe(200);
      const job = detailRes.body.job;
      expect(job.status).toBe('PARTIAL_FAILURE');
      expect(job.totalRows).toBe(3);
      expect(job.processedRows).toBe(3);
      expect(job.successCount).toBe(1);
      expect(job.failureCount).toBe(2);

      expect(job.rows[0].status).toBe('BOOKED');
      expect(job.rows[0].awbNumber).toBeTruthy();
      expect(job.rows[1].status).toBe('FAILED');
      expect(job.rows[1].errorMessage).toContain('e-Way Bill');
      expect(job.rows[2].status).toBe('FAILED');
      expect(job.rows[2].errorMessage).toBeTruthy();

      // Valid shipment has label + GST invoice, and wallet was debited strictly once
      const bookedShipmentId = job.rows[0].shipmentId as string;
      const bookedShipment = await prisma.shipment.findUniqueOrThrow({
        where: { id: bookedShipmentId },
        include: { gstInvoice: true },
      });
      expect(bookedShipment.labelUrl).toBeTruthy();
      expect(bookedShipment.gstInvoice).not.toBeNull();

      const afterWallet = await prisma.wallet.findUniqueOrThrow({ where: { userId: vendor1Id } });
      const expectedBalance =
        Number(beforeWallet.balanceInr) - Number(bookedShipment.customerPriceInr);
      expect(afterWallet.balanceInr.toFixed(2)).toBe(expectedBalance.toFixed(2));

      // Notification emitted
      const notif = await prisma.notification.findFirst({
        where: { userId: vendor1Id, type: 'BULK_BOOKING_DONE', referenceId: created.job.id },
      });
      expect(notif).not.toBeNull();

      // Re-running processor is a clean no-op
      const rerun = await processBulkBookingJob(created.job.id);
      expect(rerun.status).toBe('PARTIAL_FAILURE');
      const walletAfterRerun = await prisma.wallet.findUniqueOrThrow({ where: { userId: vendor1Id } });
      expect(walletAfterRerun.balanceInr.toFixed(2)).toBe(expectedBalance.toFixed(2));
    } finally {
      await worker.close();
    }
  });
});
