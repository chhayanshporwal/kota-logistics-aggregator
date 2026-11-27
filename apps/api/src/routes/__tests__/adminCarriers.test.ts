import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { app } from '../../app';
import { prisma } from '../../db/prisma';
import { env } from '../../config/env';
import { decrypt } from '../../utils/crypto';
import { seedDatabase } from '../../db/seedData';

describe('Admin Carriers & Rate-Card API', () => {
  let adminToken = '';
  let adminUserId = '';
  let vendorToken = '';
  let targetCarrierId = '';
  const createdAuditIds: string[] = [];

  beforeAll(async () => {
    await seedDatabase(prisma, env.encryptionKey);

    const adminLogin = await request(app).post('/api/v1/auth/login').send({
      identifier: 'admin@mca-kota.in',
      password: 'Admin@123',
    });
    adminToken = adminLogin.body.accessToken;
    adminUserId = adminLogin.body.user.id;

    const vendorLogin = await request(app).post('/api/v1/auth/login').send({
      identifier: 'vendor@mca-kota.in',
      password: 'Vendor@123',
    });
    vendorToken = vendorLogin.body.accessToken;

    const trackon = await prisma.carrier.findUniqueOrThrow({ where: { code: 'TRACKON' } });
    targetCarrierId = trackon.id;
  });

  afterAll(async () => {
    // Restore TRACKON to clean seeded state and clean up test rate cards & audit logs
    if (targetCarrierId) {
      await prisma.rateCard.deleteMany({ where: { carrierId: targetCarrierId } });
      await prisma.carrier.update({
        where: { id: targetCarrierId },
        data: {
          isActive: true,
          integrationMode: 'HYBRID',
          isPresetDefault: true,
          credentialsEnc: null,
        },
      });
      await seedDatabase(prisma, env.encryptionKey);
    }

    if (createdAuditIds.length > 0) {
      await prisma.auditLog.deleteMany({ where: { id: { in: createdAuditIds } } });
    }
    await prisma.$disconnect();
  });

  it('enforces RBAC: 401 unauthenticated and 403 for non-admin roles', async () => {
    const unauth = await request(app).get('/api/v1/admin/carriers');
    expect(unauth.status).toBe(401);

    const vendorGet = await request(app)
      .get('/api/v1/admin/carriers')
      .set('Authorization', `Bearer ${vendorToken}`);
    expect(vendorGet.status).toBe(403);

    const vendorPatch = await request(app)
      .patch(`/api/v1/admin/carriers/${targetCarrierId}/config`)
      .set('Authorization', `Bearer ${vendorToken}`)
      .send({ retailMarkup: 20 });
    expect(vendorPatch.status).toBe(403);

    const vendorPost = await request(app)
      .post(`/api/v1/admin/carriers/${targetCarrierId}/rate-card`)
      .set('Authorization', `Bearer ${vendorToken}`)
      .send({ csv: '' });
    expect(vendorPost.status).toBe(403);
  });

  it('lists all 14 carriers with configs, counts, hasCredentials, and never exposes credentialsEnc', async () => {
    const res = await request(app)
      .get('/api/v1/admin/carriers')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.carriers).toHaveLength(14);
    for (const c of res.body.carriers) {
      expect(c.config).toBeDefined();
      expect(typeof c.hasCredentials).toBe('boolean');
      expect(typeof c.rateCardCount).toBe('number');
      expect(c.credentialsEnc).toBeUndefined();
    }
  });

  it('allows CORS from configured WEB_ORIGIN', async () => {
    const res = await request(app)
      .options('/api/v1/admin/carriers')
      .set('Origin', 'http://localhost:3000')
      .set('Access-Control-Request-Method', 'GET');
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:3000');
  });

  it('updates config, isActive, integrationMode, encrypted credentials, flips isPresetDefault=false, and redacts audit logs', async () => {
    const res = await request(app)
      .patch(`/api/v1/admin/carriers/${targetCarrierId}/config`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        isActive: false,
        integrationMode: 'API',
        volumetricDivisor: 4000,
        retailMarkup: 18.5,
        hubHandlingFee: 22,
        credentials: { apiKey: 'super-secret-trackon-key', clientId: 'kota-hub-01' },
      });

    expect(res.status).toBe(200);
    const updated = res.body.carrier;
    expect(updated.isActive).toBe(false);
    expect(updated.integrationMode).toBe('API');
    expect(updated.isPresetDefault).toBe(false);
    expect(updated.hasCredentials).toBe(true);
    expect(updated.credentialsEnc).toBeUndefined();
    expect(updated.credentials).toBeUndefined();
    expect(updated.config.volumetricDivisor).toBe(4000);
    expect(updated.config.retailMarkup).toBe('18.5');
    expect(updated.config.updatedBy).toBe(adminUserId);

    // Verify DB encrypted credentials decrypt properly
    const dbCarrier = await prisma.carrier.findUniqueOrThrow({ where: { id: targetCarrierId } });
    expect(dbCarrier.credentialsEnc).toBeTruthy();
    const decrypted = JSON.parse(decrypt(dbCarrier.credentialsEnc!, env.encryptionKey));
    expect(decrypted).toEqual({ apiKey: 'super-secret-trackon-key', clientId: 'kota-hub-01' });

    // Verify immutable audit log entry with redacted credentials
    const audit = await prisma.auditLog.findFirst({
      where: { entityType: 'CARRIER_CONFIG', entityId: targetCarrierId, action: 'UPDATE' },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit).toBeTruthy();
    createdAuditIds.push(audit!.id);
    expect(audit!.actorId).toBe(adminUserId);
    const serializedAudit = JSON.stringify(audit);
    expect(serializedAudit).not.toContain('super-secret-trackon-key');
    expect(serializedAudit).not.toContain(dbCarrier.credentialsEnc!);
    expect((audit!.newValueJson as Record<string, unknown>).credentials).toBe('[REDACTED]');
    expect((audit!.newValueJson as Record<string, unknown>).credentialsUpdated).toBe(true);
  });

  it('rejects invalid config values with 400 and unknown/invalid carrier IDs with 404/400', async () => {
    const badDivisor = await request(app)
      .patch(`/api/v1/admin/carriers/${targetCarrierId}/config`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ volumetricDivisor: -50 });
    expect(badDivisor.status).toBe(400);

    const badPct = await request(app)
      .patch(`/api/v1/admin/carriers/${targetCarrierId}/config`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ codFeePct: 150 });
    expect(badPct.status).toBe(400);

    const badMarkupPct = await request(app)
      .patch(`/api/v1/admin/carriers/${targetCarrierId}/config`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ markupType: 'PCT', retailMarkup: 120 });
    expect(badMarkupPct.status).toBe(400);

    const unknownId = await request(app)
      .patch('/api/v1/admin/carriers/00000000-0000-4000-8000-000000000000/config')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ hubHandlingFee: 20 });
    expect(unknownId.status).toBe(404);

    const invalidUuid = await request(app)
      .patch('/api/v1/admin/carriers/not-a-uuid/config')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ hubHandlingFee: 20 });
    expect(invalidUuid.status).toBe(400);
  });

  it('uploads valid CSV rate cards via multipart, records audit log, lists slabs, and rejects invalid CSV without mutating existing slabs', async () => {
    const validCsv = [
      'zone,service_type,base_weight_kg,base_rate_inr,addl_slab_rate_inr,fuel_surcharge_pct,edd_min_days,edd_max_days',
      'LOCAL,SURFACE,0.5,35,15,10,1,2',
      'METRO,AIR,0.5,75,30,12,2,3',
    ].join('\n');

    const uploadRes = await request(app)
      .post(`/api/v1/admin/carriers/${targetCarrierId}/rate-card`)
      .set('Authorization', `Bearer ${adminToken}`)
      .attach('file', Buffer.from(validCsv, 'utf8'), 'trackon-rates.csv');

    expect(uploadRes.status).toBe(200);
    expect(uploadRes.body).toEqual({ carrierId: targetCarrierId, replacedCount: 2 });

    const listRes = await request(app)
      .get(`/api/v1/admin/carriers/${targetCarrierId}/rate-cards`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.rateCards).toHaveLength(2);

    const audit = await prisma.auditLog.findFirst({
      where: {
        entityType: 'CARRIER_RATE_CARD',
        entityId: targetCarrierId,
        action: 'RATE_CARD_UPLOAD',
      },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit).toBeTruthy();
    createdAuditIds.push(audit!.id);
    expect((audit!.newValueJson as Record<string, unknown>).rateCardCount).toBe(2);

    // Invalid CSV must return 400 with row-level errors and preserve existing 2 slabs
    const invalidCsv = [
      'zone,service_type,base_weight_kg,base_rate_inr,addl_slab_rate_inr,fuel_surcharge_pct,edd_min_days,edd_max_days',
      'BAD_ZONE,SURFACE,0.5,35,15,10,1,2',
      'METRO,AIR,0.5,65,30,10,5,2',
    ].join('\n');

    const invalidRes = await request(app)
      .post(`/api/v1/admin/carriers/${targetCarrierId}/rate-card`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ csv: invalidCsv });

    expect(invalidRes.status).toBe(400);
    expect(invalidRes.body.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ row: 2, field: 'zone' }),
        expect.objectContaining({ row: 3, field: 'edd_min_days' }),
      ]),
    );

    const countAfterFail = await prisma.rateCard.count({ where: { carrierId: targetCarrierId } });
    expect(countAfterFail).toBe(2);
  });
});
