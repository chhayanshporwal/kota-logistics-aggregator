import { promises as fs } from 'fs';
import path from 'path';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../app';
import { env } from '../../config/env';
import { prisma } from '../../db/prisma';
import { seedDatabase } from '../../db/seedData';
import { closeRedisConnections, getCacheRedisClient } from '../../queues/redis';
import { signAccessToken } from '../../utils/jwt';

describe('Kota Hub Consolidation & Handover Manifests (/api/v1/hub/manifests)', () => {
  const createdUserIds: string[] = [];
  const createdShipmentIds: string[] = [];
  const createdManifestIds: string[] = [];
  const createdPdfKeys: string[] = [];

  let staffToken = '';
  let vendorId = '';
  let vendorToken = '';
  let dtdcCarrierId = '';
  let blueDartCarrierId = '';

  beforeAll(async () => {
    await seedDatabase(prisma, env.encryptionKey);

    const [dtdc, bluedart] = await Promise.all([
      prisma.carrier.findUniqueOrThrow({ where: { code: 'DTDC' } }),
      prisma.carrier.findUniqueOrThrow({ where: { code: 'BLUEDART' } }),
    ]);
    dtdcCarrierId = dtdc.id;
    blueDartCarrierId = bluedart.id;

    const staffLogin = await request(app).post('/api/v1/auth/login').send({
      identifier: 'staff@mca-kota.in',
      password: 'Staff@123',
    });
    staffToken = staffLogin.body.accessToken;

    const pwHash = await bcrypt.hash('Test@1234', 4);
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    const vendor = await prisma.user.create({
      data: {
        role: 'VENDOR',
        name: `Manifest Vendor ${suffix}`,
        email: `man_vendor_${suffix}@mca-kota.in`,
        phone: `87${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'APPROVED',
      },
    });
    createdUserIds.push(vendor.id);
    vendorId = vendor.id;
    vendorToken = signAccessToken(vendor.id, vendor.role);
  });

  afterAll(async () => {
    await closeRedisConnections();

    for (const key of createdPdfKeys) {
      await fs.unlink(path.join(env.storageLocalPath, key)).catch(() => {});
    }

    if (createdManifestIds.length > 0) {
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
  });

  async function seedHubShipment(opts: {
    carrierId: string;
    awbPrefix: string;
    canonicalStatus: 'RECEIVED_AT_HUB' | 'LABEL_GENERATED';
  }) {
    const uniq = `${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    const s = await prisma.shipment.create({
      data: {
        orderNumber: `MCA-MAN-${uniq}`,
        userId: vendorId,
        carrierId: opts.carrierId,
        awbNumber: `${opts.awbPrefix}-${uniq}`,
        direction: 'FORWARD',
        serviceType: 'SURFACE',
        fulfillmentMode: 'HUB_DROP',
        paymentMode: 'PREPAID',
        declaredValue: '1500.00',
        originJson: { city: 'Kota', state: 'Rajasthan', pincode: '324005' },
        destJson: { city: 'Mumbai', state: 'Maharashtra', pincode: '400001' },
        declaredWeightKg: '1.000',
        chargeableWeightKg: '1.000',
        actualHubWeightKg: opts.canonicalStatus === 'RECEIVED_AT_HUB' ? '1.000' : null,
        carrierCostInr: '75.00',
        customerPriceInr: '110.00',
        gstInr: '16.78',
        canonicalStatus: opts.canonicalStatus,
      },
    });
    createdShipmentIds.push(s.id);
    return s;
  }

  it('enforces RBAC: rejects non-hub roles with 403', async () => {
    expect(
      (
        await request(app)
          .get('/api/v1/hub/pending-handover')
          .set('Authorization', `Bearer ${vendorToken}`)
      ).status,
    ).toBe(403);

    expect(
      (
        await request(app)
          .post('/api/v1/hub/manifests')
          .set('Authorization', `Bearer ${vendorToken}`)
          .send({ carrierId: dtdcCarrierId, shipmentIds: [] })
      ).status,
    ).toBe(403);
  });

  it('rejects mixed-carrier manifests (400) and non-RECEIVED_AT_HUB shipments (409)', async () => {
    const sDtdc = await seedHubShipment({
      carrierId: dtdcCarrierId,
      awbPrefix: 'DTDC',
      canonicalStatus: 'RECEIVED_AT_HUB',
    });
    const sBlueDart = await seedHubShipment({
      carrierId: blueDartCarrierId,
      awbPrefix: 'BLUEDART',
      canonicalStatus: 'RECEIVED_AT_HUB',
    });
    const sNotInward = await seedHubShipment({
      carrierId: dtdcCarrierId,
      awbPrefix: 'DTDC',
      canonicalStatus: 'LABEL_GENERATED',
    });

    const mixedRes = await request(app)
      .post('/api/v1/hub/manifests')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ carrierId: dtdcCarrierId, shipmentIds: [sDtdc.id, sBlueDart.id] });
    expect(mixedRes.status).toBe(400);
    expect(mixedRes.body.code).toBe('MIXED_CARRIER_MANIFEST');

    const statusRes = await request(app)
      .post('/api/v1/hub/manifests')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ carrierId: dtdcCarrierId, shipmentIds: [sDtdc.id, sNotInward.id] });
    expect(statusRes.status).toBe(409);
    expect(statusRes.body.code).toBe('INVALID_MANIFEST_STATUS');
  });

  it('creates manifest PDF, stores pickupToken, transitions to HANDED_OVER_TO_CARRIER, evicts /track cache, and handles concurrent double-manifest', async () => {
    const s1 = await seedHubShipment({
      carrierId: dtdcCarrierId,
      awbPrefix: 'DTDC',
      canonicalStatus: 'RECEIVED_AT_HUB',
    });
    const s2 = await seedHubShipment({
      carrierId: dtdcCarrierId,
      awbPrefix: 'DTDC',
      canonicalStatus: 'RECEIVED_AT_HUB',
    });

    // Prime Redis /track cache for s1
    await request(app).get(`/api/v1/track/${s1.awbNumber!}`);
    const redis = getCacheRedisClient();
    if (redis.status === 'wait') await redis.connect();
    expect(await redis.get(`track:${s1.awbNumber!.toUpperCase()}`)).not.toBeNull();

    const pendingRes = await request(app)
      .get('/api/v1/hub/pending-handover')
      .set('Authorization', `Bearer ${staffToken}`);
    expect(pendingRes.status).toBe(200);
    const dtdcGroup = pendingRes.body.groups.find(
      (g: { carrierId: string }) => g.carrierId === dtdcCarrierId,
    );
    expect(dtdcGroup).toBeDefined();
    expect(dtdcGroup.parcelCount).toBeGreaterThanOrEqual(2);

    // Concurrent race on the exact same shipmentIds -> 1 succeeds (201), 1 fails (409)
    const [resA, resB] = await Promise.all([
      request(app)
        .post('/api/v1/hub/manifests')
        .set('Authorization', `Bearer ${staffToken}`)
        .send({ carrierId: dtdcCarrierId, shipmentIds: [s1.id, s2.id] }),
      request(app)
        .post('/api/v1/hub/manifests')
        .set('Authorization', `Bearer ${staffToken}`)
        .send({ carrierId: dtdcCarrierId, shipmentIds: [s1.id, s2.id] }),
    ]);

    expect([resA.status, resB.status].sort()).toEqual([201, 409]);

    const createdRes = resA.status === 201 ? resA : resB;
    const manifest = createdRes.body.manifest;
    createdManifestIds.push(manifest.id);
    createdPdfKeys.push(`manifests/${manifest.manifestCode}.pdf`);

    expect(manifest.manifestCode).toMatch(/^MAN-\d{8}-[A-F0-9]{6}$/);
    expect(manifest.parcelCount).toBe(2);
    expect(manifest.pickupToken).toMatch(/^PKP-DTDC-/);

    const [dbS1, dbS2] = await Promise.all([
      prisma.shipment.findUniqueOrThrow({ where: { id: s1.id } }),
      prisma.shipment.findUniqueOrThrow({ where: { id: s2.id } }),
    ]);
    expect(dbS1.canonicalStatus).toBe('HANDED_OVER_TO_CARRIER');
    expect(dbS2.canonicalStatus).toBe('HANDED_OVER_TO_CARRIER');

    // /track cache evicted
    expect(await redis.get(`track:${s1.awbNumber!.toUpperCase()}`)).toBeNull();

    // Download generated A4 PDF
    const pdfRes = await request(app)
      .get(`/api/v1/hub/manifests/${manifest.id}/pdf`)
      .set('Authorization', `Bearer ${staffToken}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });

    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers['content-type']).toContain('application/pdf');
    expect((pdfRes.body as Buffer).subarray(0, 5).toString('ascii')).toBe('%PDF-');

    const listRes = await request(app)
      .get('/api/v1/hub/manifests')
      .set('Authorization', `Bearer ${staffToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.manifests.some((m: { id: string }) => m.id === manifest.id)).toBe(true);
  });
});
