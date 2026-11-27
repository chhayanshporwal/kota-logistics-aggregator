import { promises as fs } from 'fs';
import path from 'path';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../app';
import { env } from '../../config/env';
import { prisma } from '../../db/prisma';
import { seedDatabase } from '../../db/seedData';
import {
  computeGstSplitPaise,
  ensureInvoiceForShipment,
  formatIndianFyInvoiceNumber,
} from '../../services/invoice.service';
import { encrypt } from '../../utils/crypto';
import { sanitizeCsvCell, serializeCsv } from '../../utils/csv';
import { signAccessToken } from '../../utils/jwt';

const ORIGIN_KOTA = {
  name: 'Kota Sender',
  phone: '9829012345',
  line1: 'Shop 12, Vigyan Nagar',
  city: 'Kota',
  state: 'Rajasthan',
  pincode: '324005',
};

const DEST_MUMBAI = {
  name: 'Mumbai Receiver',
  phone: '9820012345',
  line1: '42 Lower Parel West',
  city: 'Mumbai',
  state: 'Maharashtra',
  pincode: '400001',
};

describe('GST Tax Invoicing (FR-FIN-03) & CSV Sanitizer', () => {
  const createdUserIds: string[] = [];
  const createdPdfPaths: string[] = [];

  let adminToken = '';
  let rajasthanVendorId = '';
  let rajasthanVendorToken = '';
  let maharashtraVendorId = '';
  let maharashtraVendorToken = '';
  let retailUserId = '';
  let retailToken = '';
  let dtdcCarrierId = '';

  beforeAll(async () => {
    await seedDatabase(prisma, env.encryptionKey);
    const pwHash = await bcrypt.hash('Test@1234', 4);
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    const adminLogin = await request(app).post('/api/v1/auth/login').send({
      identifier: 'admin@mca-kota.in',
      password: 'Admin@123',
    });
    adminToken = adminLogin.body.accessToken;

    const dtdc = await prisma.carrier.findUniqueOrThrow({ where: { code: 'DTDC' } });
    dtdcCarrierId = dtdc.id;

    // 1. Rajasthan B2B Vendor (GSTIN prefix 08 -> intra-state CGST + SGST)
    const rjVendor = await prisma.user.create({
      data: {
        role: 'VENDOR',
        name: `RJ Vendor ${suffix}`,
        email: `inv_rj_${suffix}@mca-kota.in`,
        phone: `98${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'APPROVED',
      },
    });
    createdUserIds.push(rjVendor.id);
    rajasthanVendorId = rjVendor.id;
    rajasthanVendorToken = signAccessToken(rjVendor.id, rjVendor.role);
    await prisma.wallet.create({ data: { userId: rjVendor.id, balanceInr: '5000.00' } });
    await prisma.vendorProfile.create({
      data: {
        userId: rjVendor.id,
        businessName: 'Kota Gems Pvt Ltd',
        gstin: '08AABCU9603R1ZM',
        pan: 'AABCU9603R',
        bankAccountEnc: encrypt('112233445566', env.encryptionKey),
        ifsc: 'HDFC0001234',
        pickupAddressJson: { city: 'Kota', state: 'Rajasthan', pincode: '324005' },
      },
    });

    // 2. Maharashtra B2B Vendor (GSTIN prefix 27 -> inter-state IGST)
    const mhVendor = await prisma.user.create({
      data: {
        role: 'VENDOR',
        name: `MH Vendor ${suffix}`,
        email: `inv_mh_${suffix}@mca-kota.in`,
        phone: `97${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'APPROVED',
      },
    });
    createdUserIds.push(mhVendor.id);
    maharashtraVendorId = mhVendor.id;
    maharashtraVendorToken = signAccessToken(mhVendor.id, mhVendor.role);
    await prisma.wallet.create({ data: { userId: mhVendor.id, balanceInr: '5000.00' } });
    await prisma.vendorProfile.create({
      data: {
        userId: mhVendor.id,
        businessName: 'Mumbai Apparel LLP',
        gstin: '27AABCM1234F1Z2',
        pan: 'AABCM1234F',
        bankAccountEnc: encrypt('998877665544', env.encryptionKey),
        ifsc: 'ICIC0001234',
        pickupAddressJson: { city: 'Mumbai', state: 'Maharashtra', pincode: '400001' },
      },
    });

    // 3. Unregistered Retail user (B2C -> Kota Hub 08 -> intra-state CGST + SGST)
    const retail = await prisma.user.create({
      data: {
        role: 'RETAIL_CUSTOMER',
        name: `Retail User ${suffix}`,
        email: `inv_ret_${suffix}@mca-kota.in`,
        phone: `96${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'UNVERIFIED',
      },
    });
    createdUserIds.push(retail.id);
    retailUserId = retail.id;
    retailToken = signAccessToken(retail.id, retail.role);
    await prisma.wallet.create({ data: { userId: retail.id, balanceInr: '1000.00' } });
  });

  afterAll(async () => {
    for (const rel of createdPdfPaths) {
      await fs.rm(path.join(env.storageLocalPath, rel), { force: true }).catch(() => undefined);
    }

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
      await prisma.vendorProfile.deleteMany({ where: { userId: { in: createdUserIds } } });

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

  // ── Unit Tests ────────────────────────────────────────

  it('computes exact integer-paise GST splits for intra-state 08, inter-state 27, B2C, and odd-paise amounts', () => {
    // Intra-state (08 Rajasthan) with odd GST paise (1865 -> 932 + 933)
    const intraOdd = computeGstSplitPaise({
      customerPricePaise: 12225,
      gstPaise: 1865,
      buyerGstin: '08AABCU9603R1ZM',
      sellerStateCode: '08',
    });
    expect(intraOdd.isIntraState).toBe(true);
    expect(intraOdd.placeOfSupplyCode).toBe('08');
    expect(intraOdd.taxableAmountPaise).toBe(10360);
    expect(intraOdd.cgstPaise).toBe(932);
    expect(intraOdd.sgstPaise).toBe(933);
    expect(intraOdd.igstPaise).toBe(0);
    expect(intraOdd.cgstPaise + intraOdd.sgstPaise + intraOdd.igstPaise).toBe(1865);

    // Inter-state (27 Maharashtra) -> IGST only
    const inter = computeGstSplitPaise({
      customerPricePaise: 11800,
      gstPaise: 1800,
      buyerGstin: '27AABCM1234F1Z2',
      sellerStateCode: '08',
    });
    expect(inter.isIntraState).toBe(false);
    expect(inter.placeOfSupplyCode).toBe('27');
    expect(inter.placeOfSupplyName).toBe('Maharashtra');
    expect(inter.taxableAmountPaise).toBe(10000);
    expect(inter.cgstPaise).toBe(0);
    expect(inter.sgstPaise).toBe(0);
    expect(inter.igstPaise).toBe(1800);

    // B2C unregistered fallback -> Kota Hub 08 (intra-state)
    const b2c = computeGstSplitPaise({
      customerPricePaise: 11800,
      gstPaise: 1800,
      buyerGstin: null,
      sellerStateCode: '08',
    });
    expect(b2c.isIntraState).toBe(true);
    expect(b2c.placeOfSupplyCode).toBe('08');
    expect(b2c.buyerGstin).toBeNull();
    expect(b2c.cgstPaise).toBe(900);
    expect(b2c.sgstPaise).toBe(900);
    expect(b2c.igstPaise).toBe(0);

    // FY formatting across Apr-Mar boundary
    expect(formatIndianFyInvoiceNumber(42, new Date('2026-11-28T00:00:00Z'))).toBe(
      'INV-FY2627-000042',
    );
    expect(formatIndianFyInvoiceNumber(7, new Date('2027-02-15T00:00:00Z'))).toBe(
      'INV-FY2627-000007',
    );
  });

  it('neutralizes CSV formula injection (=, +, -, @, tab, CR) and handles RFC-4180 quoting', () => {
    expect(sanitizeCsvCell('=CMD("calc")')).toBe(`"'=CMD(""calc"")"`);
    expect(sanitizeCsvCell('=1+1')).toBe("'=1+1");
    expect(sanitizeCsvCell('+SUM(A1:A2)')).toBe("'+SUM(A1:A2)");
    expect(sanitizeCsvCell('-100')).toBe("'-100");
    expect(sanitizeCsvCell('@HYPERLINK')).toBe("'@HYPERLINK");
    expect(sanitizeCsvCell('\tcmd')).toBe("'\tcmd");
    expect(sanitizeCsvCell('\rcmd')).toBe(`"'\rcmd"`);
    expect(sanitizeCsvCell('Kota, Rajasthan')).toBe('"Kota, Rajasthan"');

    const csv = serializeCsv(['col1', 'col2'], [['=evil()', 'normal']]);
    expect(csv).toBe("col1,col2\r\n'=evil(),normal\r\n");
  });

  // ── Integration Tests ─────────────────────────────────

  it('auto-generates GST invoice on booking (SAC 996812), streams A4 PDF, and enforces RBAC', async () => {
    const bookRes = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${rajasthanVendorToken}`)
      .set('Idempotency-Key', `inv-auto-book-${Date.now()}`)
      .send({
        carrierCode: 'DTDC',
        serviceType: 'SURFACE',
        fulfillmentMode: 'HUB_DROP',
        paymentMode: 'PREPAID',
        declaredValueInr: 2000,
        weightKg: 1.0,
        shipmentType: 'PARCEL',
        origin: ORIGIN_KOTA,
        destination: DEST_MUMBAI,
      });
    expect(bookRes.status).toBe(201);
    const shipmentId = bookRes.body.shipment.id as string;

    const invRecord = await prisma.gstInvoice.findUnique({ where: { shipmentId } });
    expect(invRecord).not.toBeNull();
    expect(invRecord!.sacCode).toBe('996812');
    expect(invRecord!.invoiceNumber).toMatch(/^INV-FY\d{4}-\d{6}$/);
    expect(invRecord!.isIntraState).toBe(true);
    expect(invRecord!.placeOfSupplyCode).toBe('08');
    expect(Number(invRecord!.igstInr)).toBe(0);
    expect(
      Math.round(Number(invRecord!.cgstInr) * 100) + Math.round(Number(invRecord!.sgstInr) * 100),
    ).toBe(Math.round(Number(bookRes.body.shipment.gstInr) * 100));

    // Owner downloads PDF
    const pdfRes = await request(app)
      .get(`/api/v1/shipments/${shipmentId}/invoice`)
      .set('Authorization', `Bearer ${rajasthanVendorToken}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });

    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers['content-type']).toContain('application/pdf');
    expect(pdfRes.headers['content-disposition']).toContain(
      `attachment; filename="invoice-${invRecord!.invoiceNumber}.pdf"`,
    );
    const pdfBuf = pdfRes.body as Buffer;
    expect(pdfBuf.subarray(0, 5).toString('utf8')).toBe('%PDF-');

    // Cross-user forbidden (403); Super Admin allowed (200)
    const forbidden = await request(app)
      .get(`/api/v1/shipments/${shipmentId}/invoice`)
      .set('Authorization', `Bearer ${retailToken}`);
    expect(forbidden.status).toBe(403);

    const adminDownload = await request(app)
      .get(`/api/v1/shipments/${shipmentId}/invoice`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminDownload.status).toBe(200);
  });

  it('lazily generates inter-state IGST invoice for pre-existing shipments, regenerates missing PDFs, and returns 409 for uninvoiced CANCELLED shipments', async () => {
    const legacyInterShipment = await prisma.shipment.create({
      data: {
        orderNumber: `MCA-LEGACY-IGST-${Date.now()}`,
        userId: maharashtraVendorId,
        carrierId: dtdcCarrierId,
        awbNumber: `DTDC-IGST-${Date.now()}`,
        direction: 'FORWARD',
        serviceType: 'SURFACE',
        fulfillmentMode: 'PICKUP',
        paymentMode: 'PREPAID',
        declaredValue: '3000.00',
        originJson: ORIGIN_KOTA,
        destJson: DEST_MUMBAI,
        declaredWeightKg: '1.000',
        chargeableWeightKg: '1.000',
        carrierCostInr: '80.00',
        customerPriceInr: '118.00',
        gstInr: '18.00',
        canonicalStatus: 'DELIVERED',
      },
    });

    const firstDownload = await request(app)
      .get(`/api/v1/shipments/${legacyInterShipment.id}/invoice`)
      .set('Authorization', `Bearer ${maharashtraVendorToken}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(firstDownload.status).toBe(200);
    expect((firstDownload.body as Buffer).subarray(0, 5).toString('utf8')).toBe('%PDF-');

    const inv = await prisma.gstInvoice.findUniqueOrThrow({
      where: { shipmentId: legacyInterShipment.id },
    });
    expect(inv.isIntraState).toBe(false);
    expect(inv.placeOfSupplyCode).toBe('27');
    expect(inv.taxableAmountInr.toFixed(2)).toBe('100.00');
    expect(inv.cgstInr.toFixed(2)).toBe('0.00');
    expect(inv.sgstInr.toFixed(2)).toBe('0.00');
    expect(inv.igstInr.toFixed(2)).toBe('18.00');
    expect(inv.totalAmountInr.toFixed(2)).toBe('118.00');

    // Remove PDF on disk -> subsequent ensure/download regenerates without creating a duplicate DB row
    await fs.rm(path.join(env.storageLocalPath, inv.pdfUrl), { force: true });
    const ensured = await ensureInvoiceForShipment(legacyInterShipment.id);
    expect(ensured.invoice.invoiceNumber).toBe(inv.invoiceNumber);
    expect(ensured.pdfBuffer?.subarray(0, 5).toString('utf8')).toBe('%PDF-');

    // Uninvoiced CANCELLED shipment -> 409
    const cancelledShipment = await prisma.shipment.create({
      data: {
        orderNumber: `MCA-CANC-INV-${Date.now()}`,
        userId: retailUserId,
        carrierId: dtdcCarrierId,
        direction: 'FORWARD',
        serviceType: 'SURFACE',
        fulfillmentMode: 'HUB_DROP',
        paymentMode: 'PREPAID',
        declaredValue: '500.00',
        originJson: ORIGIN_KOTA,
        destJson: DEST_MUMBAI,
        declaredWeightKg: '0.500',
        chargeableWeightKg: '0.500',
        carrierCostInr: '50.00',
        customerPriceInr: '70.80',
        gstInr: '10.80',
        canonicalStatus: 'CANCELLED',
      },
    });
    const cancelledRes = await request(app)
      .get(`/api/v1/shipments/${cancelledShipment.id}/invoice`)
      .set('Authorization', `Bearer ${retailToken}`);
    expect(cancelledRes.status).toBe(409);
  });

  it('scopes GET /api/v1/invoices by role and exports sanitized GST CSV for SUPER_ADMIN only', async () => {
    const mhList = await request(app)
      .get('/api/v1/invoices')
      .set('Authorization', `Bearer ${maharashtraVendorToken}`);
    expect(mhList.status).toBe(200);
    expect(mhList.body.invoices.length).toBeGreaterThanOrEqual(1);
    for (const inv of mhList.body.invoices as Array<{ userId: string }>) {
      expect(inv.userId).toBe(maharashtraVendorId);
    }

    const adminList = await request(app)
      .get('/api/v1/invoices?limit=50')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminList.status).toBe(200);
    const returnedUsers = new Set(
      (adminList.body.invoices as Array<{ userId: string }>).map((i) => i.userId),
    );
    expect(returnedUsers.has(rajasthanVendorId)).toBe(true);
    expect(returnedUsers.has(maharashtraVendorId)).toBe(true);

    // Non-admin blocked from admin export
    const nonAdminExport = await request(app)
      .get('/api/v1/admin/invoices/export')
      .set('Authorization', `Bearer ${rajasthanVendorToken}`);
    expect(nonAdminExport.status).toBe(403);

    const exportRes = await request(app)
      .get('/api/v1/admin/invoices/export')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers['content-type']).toContain('text/csv');
    expect(exportRes.text).toContain(
      'invoiceNumber,issuedAt,orderNumber,awbNumber,sacCode,buyerGstin,placeOfSupplyCode,taxableAmountInr,cgstInr,sgstInr,igstInr,totalAmountInr',
    );
    expect(exportRes.text).toContain('996812');
    expect(exportRes.text).toContain('27AABCM1234F1Z2');
  });
});
