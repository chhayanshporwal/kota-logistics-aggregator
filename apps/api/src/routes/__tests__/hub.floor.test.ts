import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../app';
import { env } from '../../config/env';
import { prisma } from '../../db/prisma';
import { seedDatabase } from '../../db/seedData';
import { createStorageAdapter } from '../../storage/storage.adapter';
import { createShipmentBooking } from '../../services/shipment.service';

const ORIGIN_KOTA = {
  name: 'Kota Hub Sender',
  phone: '9829012345',
  line1: 'Shop 4, Vigyan Nagar',
  city: 'Kota',
  state: 'Rajasthan',
  pincode: '324005',
};

const DEST_MUMBAI = {
  name: 'Rohan Receiver',
  phone: '9820099887',
  line1: '18 Andheri West',
  city: 'Mumbai',
  state: 'Maharashtra',
  pincode: '400053',
};

describe('Kota Hub Floor Upgrades (Slice 8A)', () => {
  let staffToken = '';
  let vendorToken = '';
  let vendorId = '';
  let dtdcId = '';
  let bluedartId = '';

  const createdShipmentIds: string[] = [];
  const createdStorageKeys: string[] = [];

  beforeAll(async () => {
    await seedDatabase(prisma, env.encryptionKey);

    const [staffLogin, vendorLogin, dtdc, bluedart] = await Promise.all([
      request(app).post('/api/v1/auth/login').send({
        identifier: 'staff@mca-kota.in',
        password: 'Staff@123',
      }),
      request(app).post('/api/v1/auth/login').send({
        identifier: 'vendor@mca-kota.in',
        password: 'Vendor@123',
      }),
      prisma.carrier.findUniqueOrThrow({ where: { code: 'DTDC' } }),
      prisma.carrier.findUniqueOrThrow({ where: { code: 'BLUEDART' } }),
    ]);

    staffToken = staffLogin.body.accessToken;
    vendorToken = vendorLogin.body.accessToken;
    vendorId = vendorLogin.body.user.id;
    dtdcId = dtdc.id;
    bluedartId = bluedart.id;
  });

  afterAll(async () => {
    const storage = createStorageAdapter();
    for (const k of createdStorageKeys) {
      await storage.deleteObject(k).catch(() => {});
    }
    if (createdShipmentIds.length > 0) {
      await prisma.auditLog.deleteMany({
        where: { entityId: { in: createdShipmentIds } },
      });
      await prisma.trackingEvent.deleteMany({
        where: { shipmentId: { in: createdShipmentIds } },
      });
      await prisma.weightDiscrepancy.deleteMany({
        where: { shipmentId: { in: createdShipmentIds } },
      });
      await prisma.gstInvoice.deleteMany({
        where: { shipmentId: { in: createdShipmentIds } },
      });
      await prisma.shipment.deleteMany({
        where: { id: { in: createdShipmentIds } },
      });
    }
    await prisma.$disconnect();
  });

  it('supports HUB_OPERATOR 4x6 label printing on non-cancelled portal shipments, 409 on cancelled, 403 on online invoices, pending-inward, auto-bin, PATCH bin, parcels lookup, and pending-handover filtering', async () => {
    const storage = createStorageAdapter();
    const booked = await createShipmentBooking(
      { userId: vendorId, role: 'VENDOR' },
      `hub-floor-1-${Date.now()}`,
      {
        carrierCode: 'DTDC',
        serviceType: 'SURFACE',
        fulfillmentMode: 'PICKUP',
        paymentMode: 'PREPAID',
        declaredValueInr: 2500,
        weightKg: 1.0,
        shipmentType: 'PARCEL',
        isFragile: true,
        isCritical: true,
        deliveryVerificationMode: 'OTP_VERIFIED',
        insuranceOpted: true,
        specialHandlingNotes: 'Glass vial handle carefully',
        origin: ORIGIN_KOTA,
        destination: DEST_MUMBAI,
      },
      { storage },
    );
    const shipId = booked.shipment.id;
    createdShipmentIds.push(shipId);
    if (booked.shipment.awbNumber) {
      createdStorageKeys.push(`labels/${booked.shipment.awbNumber}.pdf`);
    }

    // Cancelled portal shipment for 409 label guard
    const cancelledBooked = await createShipmentBooking(
      { userId: vendorId, role: 'VENDOR' },
      `hub-floor-cancel-${Date.now()}`,
      {
        carrierCode: 'BLUEDART',
        serviceType: 'SURFACE',
        fulfillmentMode: 'HUB_DROP',
        paymentMode: 'PREPAID',
        declaredValueInr: 1000,
        weightKg: 0.5,
        shipmentType: 'PARCEL',
        origin: ORIGIN_KOTA,
        destination: DEST_MUMBAI,
      },
      { storage },
    );
    createdShipmentIds.push(cancelledBooked.shipment.id);
    if (cancelledBooked.shipment.awbNumber) {
      createdStorageKeys.push(`labels/${cancelledBooked.shipment.awbNumber}.pdf`);
    }
    await prisma.shipment.update({
      where: { id: cancelledBooked.shipment.id },
      data: { canonicalStatus: 'CANCELLED' },
    });

    // 1. HUB_OPERATOR can print 4x6 label on non-cancelled PORTAL booking (200), gets 409 on CANCELLED, 403 on online invoice
    const [okLabel, cancelLabel, denyInv] = await Promise.all([
      request(app)
        .get(`/api/v1/shipments/${shipId}/label`)
        .set('Authorization', `Bearer ${staffToken}`)
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => cb(null, Buffer.concat(chunks)));
        }),
      request(app)
        .get(`/api/v1/shipments/${cancelledBooked.shipment.id}/label`)
        .set('Authorization', `Bearer ${staffToken}`),
      request(app)
        .get(`/api/v1/shipments/${shipId}/invoice`)
        .set('Authorization', `Bearer ${staffToken}`),
    ]);
    expect(okLabel.status).toBe(200);
    expect((okLabel.body as Buffer).subarray(0, 5).toString('utf8')).toBe('%PDF-');
    expect(cancelLabel.status).toBe(409);
    expect(denyInv.status).toBe(403);

    // 2. Pending inward lists booked portal shipment with zero financials
    const pendingInward = await request(app)
      .get(`/api/v1/hub/pending-inward?search=${encodeURIComponent(booked.shipment.awbNumber!)}&carrierId=${dtdcId}`)
      .set('Authorization', `Bearer ${staffToken}`);
    expect(pendingInward.status).toBe(200);
    const matchingInward = pendingInward.body.items.find(
      (i: { id: string }) => i.id === shipId,
    );
    expect(matchingInward).toBeDefined();
    expect(matchingInward.isFragile).toBe(true);
    expect(matchingInward.isCritical).toBe(true);
    expect(matchingInward.customerPriceInr).toBeUndefined();
    expect(matchingInward.carrierCostInr).toBeUndefined();

    // 3. Inward scan auto-defaults hubBinLocation to BAY-DTDC & saves seal; then PATCH /bin updates it
    const scanRes = await request(app)
      .post('/api/v1/hub/scan/inward')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({
        identifier: booked.shipment.awbNumber,
        actualWeightKg: 1.0,
        tamperEvidentSealNo: 'SEAL-TEST-99',
      });
    expect(scanRes.status).toBe(200);
    expect(scanRes.body.shipment.hubBinLocation).toBe('BAY-DTDC');
    expect(scanRes.body.shipment.tamperEvidentSealNo).toBe('SEAL-TEST-99');

    const patchBin = await request(app)
      .patch(`/api/v1/hub/shipments/${shipId}/bin`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ hubBinLocation: 'RACK-B12' });
    expect(patchBin.status).toBe(200);
    expect(patchBin.body.shipment.hubBinLocation).toBe('RACK-B12');

    // PATCH bin rejects CANCELLED shipment with 409
    const patchCancelledBin = await request(app)
      .patch(`/api/v1/hub/shipments/${cancelledBooked.shipment.id}/bin`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ hubBinLocation: 'RACK-X1' });
    expect(patchCancelledBin.status).toBe(409);

    // 4. Operational Parcel Lookup omits financials and blocks VENDOR with 403
    const [vendorDeny, parcelSearch, parcelDetail] = await Promise.all([
      request(app).get('/api/v1/hub/parcels').set('Authorization', `Bearer ${vendorToken}`),
      request(app)
        .get('/api/v1/hub/parcels?search=Rohan%20Receiver')
        .set('Authorization', `Bearer ${staffToken}`),
      request(app)
        .get(`/api/v1/hub/parcels/${shipId}`)
        .set('Authorization', `Bearer ${staffToken}`),
    ]);
    expect(vendorDeny.status).toBe(403);
    expect(parcelSearch.status).toBe(200);
    expect(parcelSearch.body.parcels.some((p: { id: string }) => p.id === shipId)).toBe(true);
    expect(parcelDetail.status).toBe(200);
    expect(parcelDetail.body.shipment.hubBinLocation).toBe('RACK-B12');
    expect(parcelDetail.body.shipment.customerPriceInr).toBeUndefined();
    expect(parcelDetail.body.shipment.carrierCostInr).toBeUndefined();
    expect(parcelDetail.body.shipment.financials).toBeUndefined();

    // 5. Pending handover supports carrierId & from/to filtering and returns carrierSummary
    const futureFrom = new Date(Date.now() + 3_600_000).toISOString();
    const pastFrom = new Date(Date.now() - 3_600_000).toISOString();
    const nowTo = new Date(Date.now() + 60_000).toISOString();

    const [inWindow, outOfWindow, wrongCarrier] = await Promise.all([
      request(app)
        .get(`/api/v1/hub/pending-handover?carrierId=${dtdcId}&from=${encodeURIComponent(pastFrom)}&to=${encodeURIComponent(nowTo)}&search=RACK-B12`)
        .set('Authorization', `Bearer ${staffToken}`),
      request(app)
        .get(`/api/v1/hub/pending-handover?from=${encodeURIComponent(futureFrom)}`)
        .set('Authorization', `Bearer ${staffToken}`),
      request(app)
        .get(`/api/v1/hub/pending-handover?carrierId=${bluedartId}&search=${encodeURIComponent(booked.shipment.awbNumber!)}`)
        .set('Authorization', `Bearer ${staffToken}`),
    ]);

    expect(inWindow.status).toBe(200);
    expect(Array.isArray(inWindow.body.carrierSummary)).toBe(true);
    expect(inWindow.body.groups).toHaveLength(1);
    expect(inWindow.body.groups[0].shipments[0].hubBinLocation).toBe('RACK-B12');
    expect(outOfWindow.body.groups).toHaveLength(0);
    expect(wrongCarrier.body.groups).toHaveLength(0);
  });
});
