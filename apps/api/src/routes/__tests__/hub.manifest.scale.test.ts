import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import path from 'path';
import { performance } from 'perf_hooks';
import zlib from 'zlib';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../app';
import { env } from '../../config/env';
import { prisma } from '../../db/prisma';
import { seedDatabase } from '../../db/seedData';
import { closeRedisConnections } from '../../queues/redis';
import { signAccessToken } from '../../utils/jwt';

function decodePdfTextOperators(streamContent: string): string {
  const parts: string[] = [];
  const tjArrayRegex = /\[([^\]]*)\]\s*TJ/g;
  let arrMatch: RegExpExecArray | null;
  while ((arrMatch = tjArrayRegex.exec(streamContent)) !== null) {
    const inner = arrMatch[1];
    const hexRegex = /<([0-9a-fA-F]+)>/g;
    let hexMatch: RegExpExecArray | null;
    let line = '';
    while ((hexMatch = hexRegex.exec(inner)) !== null) {
      line += Buffer.from(hexMatch[1], 'hex').toString('latin1');
    }
    if (line) parts.push(line);
  }
  return parts.join('\n');
}

function extractPdfPageTextAndCount(pdfBuffer: Buffer): {
  pageCount: number;
  text: string;
  compactText: string;
} {
  const latin1 = pdfBuffer.toString('latin1');
  const pageMatches = latin1.match(/\/Type\s*\/Page\b(?!s)/g);
  const pageCount = pageMatches ? pageMatches.length : 0;

  const decodedChunks: string[] = [];
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match: RegExpExecArray | null;
  while ((match = streamRegex.exec(latin1)) !== null) {
    const rawStream = Buffer.from(match[1], 'latin1');
    try {
      const inflated = zlib.inflateSync(rawStream).toString('latin1');
      decodedChunks.push(decodePdfTextOperators(inflated));
    } catch {
      // Non-deflate streams (e.g. embedded barcode images) are skipped safely.
    }
  }

  const text = decodedChunks.join('\n');
  return {
    pageCount,
    text,
    compactText: text.replace(/[\r\n]+/g, ''),
  };
}

describe('High-Volume Hub Manifest Scale & Multi-Page PDF (125+ Parcels)', () => {
  const createdUserIds: string[] = [];
  const createdShipmentIds: string[] = [];
  const createdManifestIds: string[] = [];
  const createdPdfKeys: string[] = [];

  let staffToken = '';
  let vendorId = '';
  let shadowfaxCarrierId = '';
  const uniq = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`.toUpperCase();
  const seededAwbs: string[] = [];
  let expectedWeightMg = 0;

  beforeAll(async () => {
    await seedDatabase(prisma, env.encryptionKey);

    const shadowfax = await prisma.carrier.findUniqueOrThrow({
      where: { code: 'SHADOWFAX' },
    });
    shadowfaxCarrierId = shadowfax.id;

    const staffUser = await prisma.user.findUniqueOrThrow({
      where: { email: 'staff@mca-kota.in' },
    });
    staffToken = signAccessToken(staffUser.id, staffUser.role);

    const pwHash = await bcrypt.hash('Test@1234', 4);
    const vendor = await prisma.user.create({
      data: {
        role: 'VENDOR',
        name: `Scale Manifest Vendor ${uniq}`,
        email: `scale_vendor_${uniq.toLowerCase()}@mca-kota.in`,
        phone: `88${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'APPROVED',
      },
    });
    createdUserIds.push(vendor.id);
    vendorId = vendor.id;

    const baseCreatedMs = Date.now() - 125 * 2000;
    const rows = Array.from({ length: 125 }, (_, i) => {
      const id = randomUUID();
      const awb = `SFX-SCALE-${uniq}-${String(i + 1).padStart(3, '0')}`;
      const weightMg = 1200 + (i % 5) * 150;
      const weightKgStr = (weightMg / 1000).toFixed(3);
      expectedWeightMg += weightMg;
      createdShipmentIds.push(id);
      seededAwbs.push(awb);

      return {
        id,
        orderNumber: `MCA-SCALE-${uniq}-${String(i + 1).padStart(3, '0')}`,
        userId: vendorId,
        carrierId: shadowfaxCarrierId,
        awbNumber: awb,
        direction: 'FORWARD' as const,
        serviceType: 'SURFACE' as const,
        fulfillmentMode: 'HUB_DROP' as const,
        paymentMode: i % 3 === 0 ? ('COD' as const) : ('PREPAID' as const),
        codAmount: i % 3 === 0 ? '999.00' : null,
        declaredValue: '1500.00',
        originJson: { city: 'Kota', state: 'Rajasthan', pincode: '324005' },
        destJson: {
          city: i % 2 === 0 ? 'Jaipur' : 'Mumbai',
          state: i % 2 === 0 ? 'Rajasthan' : 'Maharashtra',
          pincode: i % 2 === 0 ? '302001' : '400001',
        },
        declaredWeightKg: weightKgStr,
        chargeableWeightKg: weightKgStr,
        actualHubWeightKg: weightKgStr,
        hubBinLocation: `RACK-SFX-${(i % 4) + 1}`,
        isFragile: i % 4 === 0,
        isCritical: i % 10 === 0,
        tamperEvidentSealNo: i % 5 === 0 ? `SEAL-${String(i + 1).padStart(4, '0')}` : null,
        carrierCostInr: '72.00',
        customerPriceInr: '108.00',
        gstInr: '16.47',
        canonicalStatus: 'RECEIVED_AT_HUB' as const,
        createdAt: new Date(baseCreatedMs + i * 1000),
      };
    });

    await prisma.shipment.createMany({ data: rows });
  }, 30000);

  afterAll(async () => {
    await closeRedisConnections();

    for (const key of createdPdfKeys) {
      await fs.unlink(path.join(env.storageLocalPath, key)).catch(() => {});
    }

    if (createdManifestIds.length > 0) {
      await prisma.auditLog.deleteMany({
        where: { entityId: { in: createdManifestIds } },
      });
      await prisma.manifestShipment.deleteMany({
        where: { manifestId: { in: createdManifestIds } },
      });
      await prisma.hubManifest.deleteMany({
        where: { id: { in: createdManifestIds } },
      });
    }

    if (createdShipmentIds.length > 0) {
      await prisma.trackingEvent.deleteMany({
        where: { shipmentId: { in: createdShipmentIds } },
      });
      await prisma.shipment.deleteMany({
        where: { id: { in: createdShipmentIds } },
      });
    }

    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }

    await prisma.$disconnect();
  }, 30000);

  it('paginates 125+ parcels across 3 pages, manifests them cleanly, and renders multi-page A4 PDF', async () => {
    const searchPrefix = `SFX-SCALE-${uniq}`;

    const [p1Res, p2Res, p3Res] = await Promise.all([
      request(app)
        .get(
          `/api/v1/hub/pending-handover?carrierId=${shadowfaxCarrierId}&search=${searchPrefix}&page=1&limit=50`,
        )
        .set('Authorization', `Bearer ${staffToken}`),
      request(app)
        .get(
          `/api/v1/hub/pending-handover?carrierId=${shadowfaxCarrierId}&search=${searchPrefix}&page=2&limit=50`,
        )
        .set('Authorization', `Bearer ${staffToken}`),
      request(app)
        .get(
          `/api/v1/hub/pending-handover?carrierId=${shadowfaxCarrierId}&search=${searchPrefix}&page=3&limit=50`,
        )
        .set('Authorization', `Bearer ${staffToken}`),
    ]);

    expect(p1Res.status).toBe(200);
    expect(p2Res.status).toBe(200);
    expect(p3Res.status).toBe(200);

    expect(p1Res.body.pagination).toEqual({ page: 1, limit: 50, total: 125, totalPages: 3 });
    expect(p2Res.body.pagination).toEqual({ page: 2, limit: 50, total: 125, totalPages: 3 });
    expect(p3Res.body.pagination).toEqual({ page: 3, limit: 50, total: 125, totalPages: 3 });

    const page1Shipments = p1Res.body.groups[0]?.shipments ?? [];
    const page2Shipments = p2Res.body.groups[0]?.shipments ?? [];
    const page3Shipments = p3Res.body.groups[0]?.shipments ?? [];

    expect(page1Shipments).toHaveLength(50);
    expect(page2Shipments).toHaveLength(50);
    expect(page3Shipments).toHaveLength(25);

    const combinedIds = [
      ...page1Shipments.map((s: { id: string }) => s.id),
      ...page2Shipments.map((s: { id: string }) => s.id),
      ...page3Shipments.map((s: { id: string }) => s.id),
    ];
    expect(new Set(combinedIds).size).toBe(125);
    expect(p1Res.body.matchingShipmentIds).toHaveLength(125);

    const sfxSummary = p1Res.body.carrierSummary.find(
      (c: { carrierId: string }) => c.carrierId === shadowfaxCarrierId,
    );
    expect(sfxSummary).toBeDefined();
    expect(sfxSummary.parcelCount).toBe(125);

    // Bulk manifest all 125 Shadowfax parcels in a single POST and measure execution time.
    const startedMs = performance.now();
    const createRes = await request(app)
      .post('/api/v1/hub/manifests')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({
        carrierId: shadowfaxCarrierId,
        shipmentIds: p1Res.body.matchingShipmentIds,
      });
    const elapsedMs = Math.round(performance.now() - startedMs);

    expect(createRes.status).toBe(201);
    const manifest = createRes.body.manifest;
    createdManifestIds.push(manifest.id);

    const dbManifest = await prisma.hubManifest.findUniqueOrThrow({
      where: { id: manifest.id },
      select: { manifestPdfUrl: true, parcelCount: true },
    });
    if (dbManifest.manifestPdfUrl) {
      createdPdfKeys.push(dbManifest.manifestPdfUrl);
    }

    expect(manifest.parcelCount).toBe(125);
    expect(dbManifest.parcelCount).toBe(125);

    const [updatedShipmentsCount, manifestLinksCount, trackingEventsCount] = await Promise.all([
      prisma.shipment.count({
        where: { id: { in: createdShipmentIds }, canonicalStatus: 'HANDED_OVER_TO_CARRIER' },
      }),
      prisma.manifestShipment.count({ where: { manifestId: manifest.id } }),
      prisma.trackingEvent.count({
        where: {
          shipmentId: { in: createdShipmentIds },
          canonicalStatus: 'HANDED_OVER_TO_CARRIER',
        },
      }),
    ]);

    expect(updatedShipmentsCount).toBe(125);
    expect(manifestLinksCount).toBe(125);
    expect(trackingEventsCount).toBe(125);

    // Download multi-page A4 PDF and inspect raw + decompressed streams.
    const pdfRes = await request(app)
      .get(`/api/v1/hub/manifests/${manifest.id}/pdf`)
      .set('Authorization', `Bearer ${staffToken}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });

    expect(pdfRes.status).toBe(200);
    const pdfBuffer = pdfRes.body as Buffer;
    expect(pdfBuffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');

    const { pageCount, text, compactText } = extractPdfPageTextAndCount(pdfBuffer);
    expect(pageCount).toBeGreaterThan(1);
    expect(text).toContain(`${(expectedWeightMg / 1000).toFixed(3)} kg`);
    expect(text).toContain(`Page 1 of ${pageCount}`);
    expect(text).toContain(`Page ${pageCount} of ${pageCount}`);

    for (const awb of seededAwbs) {
      expect(compactText).toContain(awb);
    }

    // Queue should now contain zero remaining parcels matching this test batch.
    const afterRes = await request(app)
      .get(
        `/api/v1/hub/pending-handover?carrierId=${shadowfaxCarrierId}&search=${searchPrefix}&page=1&limit=50`,
      )
      .set('Authorization', `Bearer ${staffToken}`);

    expect(afterRes.status).toBe(200);
    expect(afterRes.body.pagination.total).toBe(0);
    expect(afterRes.body.groups).toHaveLength(0);

    console.info(
      `[Scale Test] 125-parcel bulk manifest generated in ${elapsedMs}ms across ${pageCount} A4 PDF pages.`,
    );
  }, 30000);
});
