import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../app';
import { env } from '../../config/env';
import { prisma } from '../../db/prisma';
import { seedDatabase } from '../../db/seedData';
import {
  computePct,
  computeShipmentNetMarginPaise,
  parsePassThroughSlaHours,
} from '../../services/analytics.service';
import { encrypt } from '../../utils/crypto';
import { signAccessToken } from '../../utils/jwt';

const ORIGIN_KOTA = {
  name: 'Kota Vendor',
  phone: '9829012345',
  line1: 'Shop 12',
  city: 'Kota',
  state: 'Rajasthan',
  pincode: '324005',
};

const DEST_DELHI = {
  name: 'Delhi Buyer',
  phone: '9811012345',
  line1: 'CP',
  city: 'New Delhi',
  state: 'Delhi',
  pincode: '110001',
};

describe('Admin Analytics, Exception Queue, KYC Action & CSV Exports (FR-ANL)', () => {
  const createdUserIds: string[] = [];
  const createdShipmentIds: string[] = [];

  let adminToken = '';
  let vendorToken = '';
  let staffToken = '';
  let pendingKycVendorId = '';
  let formulaVendorId = '';
  let dtdcCarrierId = '';
  let bluedartCarrierId = '';

  beforeAll(async () => {
    await seedDatabase(prisma, env.encryptionKey);
    const pwHash = await bcrypt.hash('Test@1234', 4);
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    const [adminLogin, staffLogin] = await Promise.all([
      request(app).post('/api/v1/auth/login').send({
        identifier: 'admin@mca-kota.in',
        password: 'Admin@123',
      }),
      request(app).post('/api/v1/auth/login').send({
        identifier: 'staff@mca-kota.in',
        password: 'Staff@123',
      }),
    ]);
    adminToken = adminLogin.body.accessToken;
    staffToken = staffLogin.body.accessToken;

    const [dtdc, bluedart] = await Promise.all([
      prisma.carrier.findUniqueOrThrow({ where: { code: 'DTDC' } }),
      prisma.carrier.findUniqueOrThrow({ where: { code: 'BLUEDART' } }),
    ]);
    dtdcCarrierId = dtdc.id;
    bluedartCarrierId = bluedart.id;

    // Formula-name vendor for CSV escaping check + non-admin RBAC
    const fVendor = await prisma.user.create({
      data: {
        role: 'VENDOR',
        name: `=SUM(1,2) Vendor ${suffix}`,
        email: `anl_fv_${suffix}@mca-kota.in`,
        phone: `98${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'APPROVED',
      },
    });
    createdUserIds.push(fVendor.id);
    formulaVendorId = fVendor.id;
    vendorToken = signAccessToken(fVendor.id, fVendor.role);

    // Pending KYC vendor
    const kVendor = await prisma.user.create({
      data: {
        role: 'VENDOR',
        name: `Pending KYC ${suffix}`,
        email: `anl_kyc_${suffix}@mca-kota.in`,
        phone: `97${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'KYC_SUBMITTED',
      },
    });
    createdUserIds.push(kVendor.id);
    pendingKycVendorId = kVendor.id;
    await prisma.vendorProfile.create({
      data: {
        userId: kVendor.id,
        businessName: 'Chambal Textiles',
        gstin: '08AABCC1234D1Z5',
        pan: 'AABCC1234D',
        bankAccountEnc: encrypt('1234567890', env.encryptionKey),
        ifsc: 'SBIN0001234',
        pickupAddressJson: { city: 'Kota', state: 'Rajasthan', pincode: '324005' },
      },
    });

    const now = Date.now();
    const hoursAgo = (h: number) => new Date(now - h * 60 * 60 * 1000);
    const daysAgo = (d: number) => new Date(now - d * 24 * 60 * 60 * 1000);

    // 1. Delivered DTDC COD shipment older than vendorPayoutDays (9d) -> Overdue COD
    const sDeliveredCod = await prisma.shipment.create({
      data: {
        orderNumber: `MCA-ANL-1-${suffix}`,
        userId: formulaVendorId,
        carrierId: dtdcCarrierId,
        awbNumber: `DTDC-ANL-1-${suffix}`,
        direction: 'FORWARD',
        serviceType: 'SURFACE',
        fulfillmentMode: 'HUB_DROP',
        paymentMode: 'COD',
        codAmount: '1200.00',
        declaredValue: '1200.00',
        originJson: ORIGIN_KOTA,
        destJson: DEST_DELHI,
        declaredWeightKg: '1.000',
        chargeableWeightKg: '1.000',
        carrierCostInr: '70.00',
        customerPriceInr: '118.00',
        gstInr: '18.00', // net margin = 118 - 18 - 70 = 30.00
        passThroughEdd: '3-4 business days',
        canonicalStatus: 'DELIVERED',
        createdAt: daysAgo(15),
        updatedAt: daysAgo(12),
      },
    });
    createdShipmentIds.push(sDeliveredCod.id);
    await prisma.trackingEvent.create({
      data: {
        shipmentId: sDeliveredCod.id,
        canonicalStatus: 'DELIVERED',
        rawCarrierStatus: 'DLV',
        eventTimestamp: daysAgo(12),
        source: 'WEBHOOK',
      },
    });
    await prisma.gstInvoice.create({
      data: {
        invoiceNumber: `INV-ANL-${suffix}`,
        shipmentId: sDeliveredCod.id,
        userId: formulaVendorId,
        sacCode: '996812',
        sellerGstin: env.sellerGstin,
        buyerGstin: '08AABCC1234D1Z5',
        placeOfSupplyCode: '08',
        isIntraState: true,
        taxableAmountInr: '100.00',
        cgstInr: '9.00',
        sgstInr: '9.00',
        igstInr: '0.00',
        totalAmountInr: '118.00',
        pdfUrl: `invoices/INV-ANL-${suffix}.pdf`,
        issuedAt: daysAgo(14),
      },
    });

    // 2. Active IN_TRANSIT Blue Dart shipment stuck > 48h (72h ago)
    const sStuck = await prisma.shipment.create({
      data: {
        orderNumber: `MCA-ANL-2-${suffix}`,
        userId: formulaVendorId,
        carrierId: bluedartCarrierId,
        awbNumber: `BD-ANL-2-${suffix}`,
        direction: 'FORWARD',
        serviceType: 'AIR',
        fulfillmentMode: 'PICKUP',
        paymentMode: 'PREPAID',
        declaredValue: '2000.00',
        originJson: ORIGIN_KOTA,
        destJson: DEST_DELHI,
        declaredWeightKg: '1.000',
        chargeableWeightKg: '1.000',
        carrierCostInr: '100.00',
        customerPriceInr: '177.00',
        gstInr: '27.00', // net margin = 177 - 27 - 100 = 50.00
        passThroughEdd: '1-2 business days',
        canonicalStatus: 'IN_TRANSIT',
        lastTrackedAt: hoursAgo(72),
        createdAt: daysAgo(4),
      },
    });
    createdShipmentIds.push(sStuck.id);

    // 3. Open Weight Discrepancy + Open NDR on a recent shipment
    const sNdr = await prisma.shipment.create({
      data: {
        orderNumber: `MCA-ANL-3-${suffix}`,
        userId: formulaVendorId,
        carrierId: dtdcCarrierId,
        awbNumber: `DTDC-ANL-3-${suffix}`,
        direction: 'FORWARD',
        serviceType: 'SURFACE',
        fulfillmentMode: 'HUB_DROP',
        paymentMode: 'PREPAID',
        declaredValue: '800.00',
        originJson: ORIGIN_KOTA,
        destJson: DEST_DELHI,
        declaredWeightKg: '0.500',
        chargeableWeightKg: '0.500',
        carrierCostInr: '50.00',
        customerPriceInr: '82.60',
        gstInr: '12.60', // net margin = 82.60 - 12.60 - 50.00 = 20.00
        passThroughEdd: '2-3 business days',
        canonicalStatus: 'NDR_OPEN',
        lastTrackedAt: hoursAgo(4),
        createdAt: hoursAgo(10),
      },
    });
    createdShipmentIds.push(sNdr.id);
    await prisma.ndrCase.create({
      data: {
        shipmentId: sNdr.id,
        reasonCode: 'CUSTOMER_UNAVAILABLE',
        attemptCount: 1,
        actionTaken: 'PENDING',
      },
    });
    await prisma.weightDiscrepancy.create({
      data: {
        shipmentId: sNdr.id,
        userId: formulaVendorId,
        declaredWeightKg: '0.500',
        actualWeightKg: '1.200',
        declaredChargeableKg: '0.500',
        actualChargeableKg: '1.500',
        differentialInr: '45.00',
        status: 'OPEN',
        disputeDeadlineAt: new Date(now + 48 * 60 * 60 * 1000),
      },
    });

    // 4. Cancelled shipment -> excluded from gross revenue & net margin
    const sCancelled = await prisma.shipment.create({
      data: {
        orderNumber: `MCA-ANL-4-${suffix}`,
        userId: formulaVendorId,
        carrierId: dtdcCarrierId,
        direction: 'FORWARD',
        serviceType: 'SURFACE',
        fulfillmentMode: 'HUB_DROP',
        paymentMode: 'PREPAID',
        declaredValue: '500.00',
        originJson: ORIGIN_KOTA,
        destJson: DEST_DELHI,
        declaredWeightKg: '0.500',
        chargeableWeightKg: '0.500',
        carrierCostInr: '50.00',
        customerPriceInr: '90.00',
        gstInr: '13.73',
        canonicalStatus: 'CANCELLED',
        createdAt: hoursAgo(2),
      },
    });
    createdShipmentIds.push(sCancelled.id);
  });

  afterAll(async () => {
    if (createdShipmentIds.length > 0) {
      await prisma.gstInvoice.deleteMany({ where: { shipmentId: { in: createdShipmentIds } } });
      await prisma.weightDiscrepancy.deleteMany({
        where: { shipmentId: { in: createdShipmentIds } },
      });
      await prisma.ndrCase.deleteMany({ where: { shipmentId: { in: createdShipmentIds } } });
      await prisma.trackingEvent.deleteMany({
        where: { shipmentId: { in: createdShipmentIds } },
      });
      await prisma.shipment.deleteMany({ where: { id: { in: createdShipmentIds } } });
    }
    if (createdUserIds.length > 0) {
      await prisma.auditLog.deleteMany({ where: { entityId: { in: createdUserIds } } });
      await prisma.vendorProfile.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await prisma.$disconnect();
  });

  it('computes pure integer-paise margins, zero-division percentages, and SLA hours', () => {
    expect(computePct(0, 0)).toBe(0);
    expect(computePct(2, 3)).toBe(66.67);
    expect(
      computeShipmentNetMarginPaise({
        customerPricePaise: 11800,
        gstPaise: 1800,
        carrierCostPaise: 7000,
      }),
    ).toBe(3000);
    expect(parsePassThroughSlaHours('3-4 business days')).toBe(84);
    expect(parsePassThroughSlaHours('2 days')).toBe(48);
    expect(parsePassThroughSlaHours(null)).toBeNull();
  });

  it('enforces SUPER_ADMIN RBAC on analytics, export, and vendor KYC endpoints', async () => {
    for (const token of [vendorToken, staffToken]) {
      const ov = await request(app)
        .get('/api/v1/admin/analytics/overview')
        .set('Authorization', `Bearer ${token}`);
      expect(ov.status).toBe(403);

      const exp = await request(app)
        .get('/api/v1/admin/analytics/export?type=shipments')
        .set('Authorization', `Bearer ${token}`);
      expect(exp.status).toBe(403);

      const kyc = await request(app)
        .patch(`/api/v1/admin/vendors/${pendingKycVendorId}/kyc`)
        .set('Authorization', `Bearer ${token}`)
        .send({ decision: 'APPROVE' });
      expect(kyc.status).toBe(403);
    }
  });

  it('returns accurate 30d KPIs, 14-carrier matrix, real-time exceptions, KYC approval, and sanitized CSV exports', async () => {
    const res = await request(app)
      .get('/api/v1/admin/analytics/overview?window=30d')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.kpis.window).toBe('30d');
    expect(res.body.kpis.totalShipments).toBeGreaterThanOrEqual(4);
    expect(res.body.kpis.activeInTransitCount).toBeGreaterThanOrEqual(1);
    expect(res.body.kpis.deliveredCount).toBeGreaterThanOrEqual(1);
    expect(res.body.kpis.openNdrCount).toBeGreaterThanOrEqual(1);

    // Carrier matrix includes all 14 seeded carriers
    expect(res.body.carrierMatrix).toHaveLength(14);
    const dtdcRow = (
      res.body.carrierMatrix as Array<{
        carrierCode: string;
        orderVolume: number;
        avgDeliveryHours: number | null;
        avgSlaHours: number | null;
      }>
    ).find((r) => r.carrierCode === 'DTDC');
    expect(dtdcRow).toBeDefined();
    expect(dtdcRow!.orderVolume).toBeGreaterThanOrEqual(3);
    expect(dtdcRow!.avgDeliveryHours).not.toBeNull();
    expect(dtdcRow!.avgSlaHours).not.toBeNull();

    // Exception queue detects stuck >48h, weight dispute, pending KYC, and overdue COD even on "today"
    const todayRes = await request(app)
      .get('/api/v1/admin/analytics/overview?window=today')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(todayRes.status).toBe(200);
    const exc = todayRes.body.exceptions;
    expect(
      (exc.stuckShipments as Array<{ shipmentId?: string; id: string }>).some((s) =>
        createdShipmentIds.includes(s.id),
      ),
    ).toBe(true);
    expect(
      (exc.openWeightDisputes as Array<{ shipmentId: string }>).some((d) =>
        createdShipmentIds.includes(d.shipmentId),
      ),
    ).toBe(true);
    expect(
      (exc.pendingVendorKycs as Array<{ userId: string }>).some(
        (k) => k.userId === pendingKycVendorId,
      ),
    ).toBe(true);
    expect(
      (exc.overdueCodRemittances as Array<{ shipmentId: string }>).some((r) =>
        createdShipmentIds.includes(r.shipmentId),
      ),
    ).toBe(true);

    // Approve Pending KYC -> updates User, writes AuditLog, and clears from Pending KYCs queue
    const kycApprove = await request(app)
      .patch(`/api/v1/admin/vendors/${pendingKycVendorId}/kyc`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'APPROVE', notes: 'Verified GSTIN & bank docs' });
    expect(kycApprove.status).toBe(200);
    expect(kycApprove.body.kycStatus).toBe('APPROVED');

    const kycAudit = await prisma.auditLog.findFirst({
      where: {
        entityType: 'VENDOR_KYC',
        entityId: pendingKycVendorId,
        action: 'ADMIN_KYC_UPDATE',
      },
    });
    expect(kycAudit).not.toBeNull();

    // All 3 CSV exports work and sanitize formula prefixes
    const shipCsv = await request(app)
      .get('/api/v1/admin/analytics/export?type=shipments&window=30d')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(shipCsv.status).toBe(200);
    expect(shipCsv.headers['content-type']).toContain('text/csv');
    expect(shipCsv.text).toContain('orderNumber,awbNumber,carrierCode');
    expect(shipCsv.text).toContain(createdShipmentIds.length ? 'DTDC' : '');

    const recCsv = await request(app)
      .get('/api/v1/admin/analytics/export?type=reconciliation&window=30d')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(recCsv.status).toBe(200);
    expect(recCsv.text).toContain('orderNumber,awbNumber,vendorName,paymentMode');
    expect(recCsv.text).toContain(`"'=SUM(1,2) Vendor`);

    const gstCsv = await request(app)
      .get('/api/v1/admin/analytics/export?type=gst&window=30d')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(gstCsv.status).toBe(200);
    expect(gstCsv.text).toContain('invoiceNumber,issuedAt,orderNumber');
    expect(gstCsv.text).toContain('996812');
  });
});
