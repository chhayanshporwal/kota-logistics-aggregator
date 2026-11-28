import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../app';
import { env } from '../../config/env';
import { prisma } from '../../db/prisma';
import { seedDatabase } from '../../db/seedData';
import { closeRedisConnections } from '../../queues/redis';
import { toPaise } from '../../services/wallet.service';
import { encrypt } from '../../utils/crypto';
import { signAccessToken } from '../../utils/jwt';

const ORIGIN_KOTA = {
  name: 'Kota Sender',
  phone: '9829012345',
  line1: 'Shop 12',
  city: 'Kota',
  state: 'Rajasthan',
  pincode: '324005',
};

const DEST_JAIPUR = {
  name: 'Jaipur Receiver',
  phone: '9828012345',
  line1: '45 MI Road',
  city: 'Jaipur',
  state: 'Rajasthan',
  pincode: '302001',
};

describe('Admin Shipments & Per-Carrier Detailed Records API', () => {
  const createdUserIds: string[] = [];
  const createdShipmentIds: string[] = [];
  const createdManifestIds: string[] = [];
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

  let adminToken = '';
  let vendorToken = '';
  let retailToken = '';
  let staffToken = '';
  let vendorId = '';
  let dtdcCarrierId = '';
  let bluedartCarrierId = '';
  let dtdcDeliveredShipmentId = '';
  let dtdcCancelledShipmentId = '';
  let bluedartTransitShipmentId = '';

  beforeAll(async () => {
    await seedDatabase(prisma, env.encryptionKey);
    const pwHash = await bcrypt.hash('Test@1234', 4);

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

    const vendor = await prisma.user.create({
      data: {
        role: 'VENDOR',
        name: `=SUM(1,2) Vendor ${suffix}`,
        email: `adms_v_${suffix}@mca-kota.in`,
        phone: `98${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'APPROVED',
      },
    });
    const retail = await prisma.user.create({
      data: {
        role: 'RETAIL_CUSTOMER',
        name: `Retail ${suffix}`,
        email: `adms_r_${suffix}@mca-kota.in`,
        phone: `97${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'APPROVED',
      },
    });
    createdUserIds.push(vendor.id, retail.id);
    vendorId = vendor.id;
    vendorToken = signAccessToken(vendor.id, vendor.role);
    retailToken = signAccessToken(retail.id, retail.role);

    await prisma.vendorProfile.create({
      data: {
        userId: vendor.id,
        businessName: 'Chambal Shipments Co',
        gstin: '08AABCC1234D1Z5',
        pan: 'AABCC1234D',
        bankAccountEnc: encrypt('123456789012', env.encryptionKey),
        ifsc: 'HDFC0001234',
        pickupAddressJson: { city: 'Kota', state: 'Rajasthan', pincode: '324005' },
      },
    });

    // 1. Delivered DTDC COD shipment with GST invoice, weight discrepancy, manifest & tracking events
    // cust = 118.00, gst = 18.00, cost = 70.00 -> netMargin = 30.00
    const s1 = await prisma.shipment.create({
      data: {
        orderNumber: `MCA-AS-${suffix}-1`,
        userId: vendorId,
        carrierId: dtdcCarrierId,
        awbNumber: `DTDC-AS-${suffix}-1`,
        direction: 'FORWARD',
        serviceType: 'SURFACE',
        fulfillmentMode: 'HUB_DROP',
        paymentMode: 'COD',
        codAmount: '1500.00',
        declaredValue: '1500.00',
        originJson: ORIGIN_KOTA,
        destJson: DEST_JAIPUR,
        declaredWeightKg: '1.000',
        chargeableWeightKg: '1.500',
        actualHubWeightKg: '1.500',
        carrierCostInr: '70.00',
        codFeeInr: '30.00',
        customerPriceInr: '118.00',
        gstInr: '18.00',
        passThroughEdd: '2-3 business days',
        routingCode: 'JAI-302',
        canonicalStatus: 'DELIVERED',
      },
    });
    createdShipmentIds.push(s1.id);
    dtdcDeliveredShipmentId = s1.id;

    await prisma.gstInvoice.create({
      data: {
        invoiceNumber: `INV-AS-${suffix}`,
        shipmentId: s1.id,
        userId: vendorId,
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
        pdfUrl: `invoices/INV-AS-${suffix}.pdf`,
      },
    });

    await prisma.weightDiscrepancy.create({
      data: {
        shipmentId: s1.id,
        userId: vendorId,
        declaredWeightKg: '1.000',
        actualWeightKg: '1.500',
        declaredChargeableKg: '1.000',
        actualChargeableKg: '1.500',
        differentialInr: '35.40',
        status: 'ACCEPTED',
        disputeDeadlineAt: new Date(Date.now() + 86400_000),
      },
    });

    const staffUser = await prisma.user.findUniqueOrThrow({
      where: { email: 'staff@mca-kota.in' },
    });
    const manifest = await prisma.hubManifest.create({
      data: {
        manifestCode: `MAN-AS-${suffix}`,
        carrierId: dtdcCarrierId,
        hubOperatorId: staffUser.id,
        parcelCount: 1,
        pickupToken: `PKP-${suffix}`,
        handedOverAt: new Date(),
      },
    });
    createdManifestIds.push(manifest.id);
    await prisma.manifestShipment.create({
      data: { manifestId: manifest.id, shipmentId: s1.id },
    });

    const tBase = Date.now() - 3600_000;
    await prisma.trackingEvent.createMany({
      data: [
        {
          shipmentId: s1.id,
          canonicalStatus: 'BOOKED',
          rawCarrierStatus: 'BK',
          location: 'Kota',
          eventTimestamp: new Date(tBase),
          source: 'HUB_SCAN',
        },
        {
          shipmentId: s1.id,
          canonicalStatus: 'DELIVERED',
          rawCarrierStatus: 'DLV',
          location: 'Jaipur',
          eventTimestamp: new Date(tBase + 1800_000),
          source: 'WEBHOOK',
        },
      ],
    });

    // 2. Cancelled DTDC PREPAID shipment (must be excluded from revenue/cost/margin sums)
    const s2 = await prisma.shipment.create({
      data: {
        orderNumber: `MCA-AS-${suffix}-2`,
        userId: vendorId,
        carrierId: dtdcCarrierId,
        awbNumber: `DTDC-AS-${suffix}-2`,
        direction: 'FORWARD',
        serviceType: 'SURFACE',
        fulfillmentMode: 'PICKUP',
        paymentMode: 'PREPAID',
        declaredValue: '800.00',
        originJson: ORIGIN_KOTA,
        destJson: DEST_JAIPUR,
        declaredWeightKg: '0.500',
        chargeableWeightKg: '0.500',
        carrierCostInr: '50.00',
        customerPriceInr: '88.50',
        gstInr: '13.50',
        canonicalStatus: 'CANCELLED',
      },
    });
    createdShipmentIds.push(s2.id);
    dtdcCancelledShipmentId = s2.id;

    // 3. Blue Dart IN_TRANSIT PREPAID shipment
    // cust = 236.00, gst = 36.00, cost = 140.00 -> netMargin = 60.00
    const s3 = await prisma.shipment.create({
      data: {
        orderNumber: `MCA-AS-${suffix}-3`,
        userId: vendorId,
        carrierId: bluedartCarrierId,
        awbNumber: `BD-AS-${suffix}-3`,
        direction: 'FORWARD',
        serviceType: 'AIR',
        fulfillmentMode: 'PICKUP',
        paymentMode: 'PREPAID',
        declaredValue: '2500.00',
        originJson: ORIGIN_KOTA,
        destJson: { ...DEST_JAIPUR, pincode: '110001', city: 'New Delhi', state: 'Delhi' },
        declaredWeightKg: '2.000',
        chargeableWeightKg: '2.000',
        carrierCostInr: '140.00',
        customerPriceInr: '236.00',
        gstInr: '36.00',
        canonicalStatus: 'IN_TRANSIT',
      },
    });
    createdShipmentIds.push(s3.id);
    bluedartTransitShipmentId = s3.id;
  });

  afterAll(async () => {
    await closeRedisConnections();

    if (createdShipmentIds.length > 0) {
      await prisma.trackingEvent.deleteMany({
        where: { shipmentId: { in: createdShipmentIds } },
      });
      await prisma.manifestShipment.deleteMany({
        where: { shipmentId: { in: createdShipmentIds } },
      });
      await prisma.weightDiscrepancy.deleteMany({
        where: { shipmentId: { in: createdShipmentIds } },
      });
      await prisma.gstInvoice.deleteMany({
        where: { shipmentId: { in: createdShipmentIds } },
      });
      await prisma.auditLog.deleteMany({
        where: { entityId: { in: createdShipmentIds } },
      });
      await prisma.shipment.deleteMany({
        where: { id: { in: createdShipmentIds } },
      });
    }
    if (createdManifestIds.length > 0) {
      await prisma.hubManifest.deleteMany({ where: { id: { in: createdManifestIds } } });
    }
    if (createdUserIds.length > 0) {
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
      await prisma.vendorProfile.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await prisma.$disconnect();
  });

  it('rejects VENDOR, RETAIL_CUSTOMER, and HUB_OPERATOR with 403', async () => {
    for (const token of [vendorToken, retailToken, staffToken]) {
      const listRes = await request(app)
        .get('/api/v1/admin/shipments')
        .set('Authorization', `Bearer ${token}`);
      expect(listRes.status).toBe(403);

      const exportRes = await request(app)
        .get('/api/v1/admin/shipments/export')
        .set('Authorization', `Bearer ${token}`);
      expect(exportRes.status).toBe(403);
    }
  });

  it('filters by carrierId, status, paymentMode, and search with exact integer-paise summary sums', async () => {
    // 1. Filter by DTDC + unique search tag (covers s1 DELIVERED + s2 CANCELLED, excludes s3 BLUEDART)
    const dtdcRes = await request(app)
      .get(`/api/v1/admin/shipments?carrierId=${dtdcCarrierId}&search=${suffix}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(dtdcRes.status).toBe(200);
    expect(dtdcRes.body.shipments).toHaveLength(2);
    expect(
      dtdcRes.body.shipments.map((s: { id: string }) => s.id),
    ).not.toContain(bluedartTransitShipmentId);

    // CANCELLED s2 is excluded from revenue/cost/margin/COD sums -> only s1 counts
    expect(dtdcRes.body.summary).toEqual({
      totalCount: 2,
      deliveredCount: 1,
      inTransitCount: 0,
      rtoCount: 0,
      cancelledCount: 1,
      grossRevenueInr: '118.00',
      carrierCostInr: '70.00',
      gstInr: '18.00',
      netMarginInr: '30.00',
      codTotalInr: '1500.00',
    });

    // 2. Filter by status + paymentMode across carriers
    const codDelivered = await request(app)
      .get(`/api/v1/admin/shipments?status=DELIVERED&paymentMode=COD&search=${suffix}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(codDelivered.status).toBe(200);
    expect(codDelivered.body.shipments).toHaveLength(1);
    expect(codDelivered.body.shipments[0].id).toBe(dtdcDeliveredShipmentId);
    expect(codDelivered.body.shipments[0].invoiceNumber).toBe(`INV-AS-${suffix}`);
    expect(codDelivered.body.shipments[0].manifestCode).toBe(`MAN-AS-${suffix}`);
    expect(codDelivered.body.shipments[0].discrepancyStatus).toBe('ACCEPTED');

    // 3. Cross-carrier filter: BlueDart only excludes DTDC records
    const bdRes = await request(app)
      .get(`/api/v1/admin/shipments?carrierId=${bluedartCarrierId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(bdRes.status).toBe(200);
    const bdIds = bdRes.body.shipments.map((s: { id: string }) => s.id);
    expect(bdIds).toContain(bluedartTransitShipmentId);
    expect(bdIds).not.toContain(dtdcDeliveredShipmentId);
    expect(bdIds).not.toContain(dtdcCancelledShipmentId);

    // 4. Search by AWB / pincode
    const pinRes = await request(app)
      .get(`/api/v1/admin/shipments?search=BD-AS-${suffix}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(pinRes.status).toBe(200);
    expect(pinRes.body.shipments).toHaveLength(1);
    expect(pinRes.body.shipments[0].id).toBe(bluedartTransitShipmentId);
  });

  it('returns full audit detail on GET /:id and 404 for unknown ID', async () => {
    const detailRes = await request(app)
      .get(`/api/v1/admin/shipments/${dtdcDeliveredShipmentId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(detailRes.status).toBe(200);

    const { shipment } = detailRes.body;
    expect(shipment.orderNumber).toBe(`MCA-AS-${suffix}-1`);
    expect(shipment.owner.vendorProfile.gstin).toBe('08AABCC1234D1Z5');
    expect(shipment.financials).toMatchObject({
      carrierCostInr: '70.00',
      codFeeInr: '30.00',
      markupInr: '0.00',
      gstInr: '18.00',
      customerPriceInr: '118.00',
      netMarginInr: '30.00',
      codAmountInr: '1500.00',
    });
    expect(shipment.gstInvoice.invoiceNumber).toBe(`INV-AS-${suffix}`);
    expect(shipment.weightDiscrepancy.status).toBe('ACCEPTED');
    expect(shipment.manifest.manifestCode).toBe(`MAN-AS-${suffix}`);
    expect(shipment.trackingEvents.map((e: { canonicalStatus: string }) => e.canonicalStatus)).toEqual([
      'BOOKED',
      'DELIVERED',
    ]);

    const notFound = await request(app)
      .get('/api/v1/admin/shipments/00000000-0000-4000-8000-000000000000')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(notFound.status).toBe(404);
  });

  it('exports carrier-filtered CSV with formula-injection neutralization before /:id route match', async () => {
    const exportRes = await request(app)
      .get(`/api/v1/admin/shipments/export?carrierId=${dtdcCarrierId}&search=${suffix}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers['content-type']).toContain('text/csv');
    expect(exportRes.text).toContain('OrderNumber,AWB,Carrier,CarrierCode');
    expect(exportRes.text).toContain(`MCA-AS-${suffix}-1`);
    expect(exportRes.text).toContain(`MCA-AS-${suffix}-2`);
    expect(exportRes.text).not.toContain(`MCA-AS-${suffix}-3`);
    expect(exportRes.text).toContain(`"'=SUM(1,2) Vendor ${suffix}"`);
  });

  it('allows SUPER_ADMIN to cancel unmanifested PORTAL order with open hold, refunds wallet, notifies owner, invalidates /track, and enforces 403/409', async () => {
    // Seed vendor wallet with ₹500.00 balance and ₹45.00 hold from an OPEN weight discrepancy
    await prisma.wallet.create({
      data: { userId: vendorId, balanceInr: '500.00', holdAmountInr: '45.00' },
    });

    const portalHubOrder = await prisma.shipment.create({
      data: {
        orderNumber: `MCA-ADMCAN-${suffix}`,
        userId: vendorId,
        carrierId: dtdcCarrierId,
        awbNumber: `DTDC-ADMCAN-${suffix}`,
        direction: 'FORWARD',
        serviceType: 'SURFACE',
        fulfillmentMode: 'HUB_DROP',
        paymentMode: 'PREPAID',
        declaredValue: '1500.00',
        originJson: ORIGIN_KOTA,
        destJson: DEST_JAIPUR,
        declaredWeightKg: '1.000',
        chargeableWeightKg: '1.000',
        actualHubWeightKg: '1.500',
        carrierCostInr: '75.00',
        customerPriceInr: '140.00',
        gstInr: '21.36',
        canonicalStatus: 'RECEIVED_AT_HUB',
        bookingChannel: 'PORTAL',
      },
    });
    createdShipmentIds.push(portalHubOrder.id);

    await prisma.weightDiscrepancy.create({
      data: {
        shipmentId: portalHubOrder.id,
        userId: vendorId,
        declaredWeightKg: '1.000',
        actualWeightKg: '1.500',
        declaredChargeableKg: '1.000',
        actualChargeableKg: '1.500',
        differentialInr: '45.00',
        status: 'OPEN',
        disputeDeadlineAt: new Date(Date.now() + 86400_000),
      },
    });

    // RBAC: HUB_OPERATOR & VENDOR receive 403 on POST /admin/shipments/:id/cancel
    for (const tok of [staffToken, vendorToken]) {
      const forbid = await request(app)
        .post(`/api/v1/admin/shipments/${portalHubOrder.id}/cancel`)
        .set('Authorization', `Bearer ${tok}`)
        .send({ reason: 'Unauthorized attempt' });
      expect(forbid.status).toBe(403);
    }

    // SUPER_ADMIN cancels unmanifested RECEIVED_AT_HUB order -> refund ₹140.00 + release ₹45.00 hold
    const cancelRes = await request(app)
      .post(`/api/v1/admin/shipments/${portalHubOrder.id}/cancel`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Vendor requested halt prior to linehaul dispatch' });
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.refundedInr).toBe('140.00');
    expect(cancelRes.body.shipment.canonicalStatus).toBe('CANCELLED');
    expect(cancelRes.body.shipment.weightDiscrepancy.status).toBe('RESOLVED_WAIVED');

    // Wallet refunded ₹500 -> ₹640 and hold released ₹45 -> ₹0
    const walletAfter = await prisma.wallet.findUniqueOrThrow({ where: { userId: vendorId } });
    expect(toPaise(walletAfter.balanceInr)).toBe(64000);
    expect(toPaise(walletAfter.holdAmountInr)).toBe(0);

    // AuditLog + owner notification created
    const [audit, notif] = await Promise.all([
      prisma.auditLog.findFirst({
        where: { entityId: portalHubOrder.id, action: 'ADMIN_SHIPMENT_CANCEL' },
      }),
      prisma.notification.findFirst({
        where: { userId: vendorId, referenceId: portalHubOrder.orderNumber },
      }),
    ]);
    expect(audit).not.toBeNull();
    expect(notif).not.toBeNull();
    expect(notif!.message).toContain('₹140.00');

    // Public /track reflects CANCELLED immediately
    const pubTrack = await request(app).get(`/api/v1/track/${portalHubOrder.awbNumber}`);
    expect(pubTrack.status).toBe(200);
    expect(pubTrack.body.canonicalStatus).toBe('CANCELLED');

    // Rejects manifested / IN_TRANSIT / already-cancelled orders with 409
    const doubleCancel = await request(app)
      .post(`/api/v1/admin/shipments/${portalHubOrder.id}/cancel`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Duplicate cancel' });
    expect(doubleCancel.status).toBe(409);

    const inTransitCancel = await request(app)
      .post(`/api/v1/admin/shipments/${bluedartTransitShipmentId}/cancel`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Already in transit' });
    expect(inTransitCancel.status).toBe(409);

    const manifestedCancel = await request(app)
      .post(`/api/v1/admin/shipments/${dtdcDeliveredShipmentId}/cancel`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Manifested and delivered' });
    expect(manifestedCancel.status).toBe(409);
  });
});
