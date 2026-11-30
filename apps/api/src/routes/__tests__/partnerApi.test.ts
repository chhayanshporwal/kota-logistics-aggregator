import { createHash, createHmac } from 'crypto';
import { promises as fs } from 'fs';
import http from 'http';
import type { AddressInfo } from 'net';
import path from 'path';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../app';
import { signMockWebhookPayload } from '../../carriers/adapters/mock.adapter';
import { env } from '../../config/env';
import { prisma } from '../../db/prisma';
import { seedDatabase } from '../../db/seedData';
import { closeRedisConnections } from '../../queues/redis';
import { processTrackingEvents } from '../../services/tracking.service';
import { signAccessToken } from '../../utils/jwt';

interface ReceivedWebhook {
  headers: http.IncomingHttpHeaders;
  rawBody: string;
  body: {
    eventId: string;
    eventType: string;
    data: Record<string, unknown>;
  };
}

describe('Slice 8B: Partner API, Hosted Checkout, 4-Way Split Settlement & Webhooks', () => {
  const createdUserIds: string[] = [];
  const createdFileKeys: string[] = [];
  const receivedWebhooks: ReceivedWebhook[] = [];

  let webhookServer: http.Server;
  let webhookUrl = '';
  let webhookSecret = '';

  let vendorId = '';
  let vendorToken = '';
  let adminToken = '';
  let staffToken = '';
  let partnerApiKey = '';
  let partnerApiKeyId = '';
  let bluedartId = '';

  const uniq = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`.toUpperCase();

  const kotaPickup = {
    name: 'Allen Career Institute Dispatch',
    phone: '9829012345',
    line1: 'Sankalp Building, CP-6, Indra Vihar',
    city: 'Kota',
    state: 'Rajasthan',
    pincode: '324005',
  };

  const studentDest = {
    name: 'Aarav Sharma',
    phone: '9829098765',
    line1: 'Flat 304, Saraswati Hostel, Gopalpura',
    city: 'Jaipur',
    state: 'Rajasthan',
    pincode: '302001',
  };

  beforeAll(async () => {
    await seedDatabase(prisma, env.encryptionKey);

    webhookServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const rawBody = Buffer.concat(chunks).toString('utf8');
        receivedWebhooks.push({
          headers: req.headers,
          rawBody,
          body: JSON.parse(rawBody),
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ received: true }));
      });
    });

    await new Promise<void>((resolve) => {
      webhookServer.listen(0, '127.0.0.1', () => {
        const addr = webhookServer.address() as AddressInfo;
        webhookUrl = `http://127.0.0.1:${addr.port}/webhook`;
        resolve();
      });
    });

    const [bluedart, admin, staff] = await Promise.all([
      prisma.carrier.findUniqueOrThrow({ where: { code: 'BLUEDART' } }),
      prisma.user.findUniqueOrThrow({ where: { email: 'admin@mca-kota.in' } }),
      prisma.user.findUniqueOrThrow({ where: { email: 'staff@mca-kota.in' } }),
    ]);
    bluedartId = bluedart.id;
    adminToken = signAccessToken(admin.id, admin.role);
    staffToken = signAccessToken(staff.id, staff.role);

    const pwHash = await bcrypt.hash('Test@1234', 4);
    const vendor = await prisma.user.create({
      data: {
        role: 'VENDOR',
        name: `Allen Kota Partner ${uniq}`,
        email: `allen_partner_${uniq.toLowerCase()}@mca-kota.in`,
        phone: `97${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        passwordHash: pwHash,
        kycStatus: 'APPROVED',
      },
    });
    createdUserIds.push(vendor.id);
    vendorId = vendor.id;
    vendorToken = signAccessToken(vendor.id, vendor.role);

    await prisma.vendorProfile.create({
      data: {
        userId: vendor.id,
        businessName: 'Allen Kota Modules Store',
        pan: 'AABCA1234F',
        bankAccountEnc: 'iv:tag:cipher',
        ifsc: 'HDFC0001234',
        pickupAddressJson: kotaPickup,
      },
    });

    await prisma.wallet.create({
      data: {
        userId: vendor.id,
        balanceInr: '0.00',
        holdAmountInr: '0.00',
        creditLimitInr: '0.00',
      },
    });
  }, 30000);

  afterAll(async () => {
    await new Promise<void>((resolve) => webhookServer.close(() => resolve()));
    await closeRedisConnections();

    if (createdUserIds.length > 0) {
      const shipments = await prisma.shipment.findMany({
        where: { userId: { in: createdUserIds } },
        select: { id: true, labelUrl: true, codRemittanceId: true, gstInvoice: { select: { pdfUrl: true } } },
      });
      const shipmentIds = shipments.map((s) => s.id);
      const remIds = Array.from(
        new Set(shipments.map((s) => s.codRemittanceId).filter((x): x is string => Boolean(x))),
      );

      for (const s of shipments) {
        if (s.labelUrl) createdFileKeys.push(s.labelUrl);
        if (s.gstInvoice?.pdfUrl) createdFileKeys.push(s.gstInvoice.pdfUrl);
      }

      for (const key of createdFileKeys) {
        await fs.unlink(path.join(env.storageLocalPath, key)).catch(() => {});
      }

      const splitRows = await prisma.partnerPaymentSplit.findMany({
        where: { vendorUserId: { in: createdUserIds } },
        select: { id: true, carrierSettlementBatchId: true },
      });
      const batchIds = Array.from(
        new Set(
          splitRows
            .map((r) => r.carrierSettlementBatchId)
            .filter((x): x is string => Boolean(x)),
        ),
      );

      await prisma.webhookDeliveryLog.deleteMany({
        where: { vendorUserId: { in: createdUserIds } },
      });
      await prisma.partnerPaymentSplit.deleteMany({
        where: { vendorUserId: { in: createdUserIds } },
      });
      if (batchIds.length > 0) {
        await prisma.carrierSettlementBatch.deleteMany({
          where: { id: { in: batchIds } },
        });
      }
      await prisma.partnerCheckoutSession.deleteMany({
        where: { vendorUserId: { in: createdUserIds } },
      });
      if (shipmentIds.length > 0) {
        await prisma.gstInvoice.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
        await prisma.trackingEvent.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
        await prisma.ndrCase.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
        await prisma.shipment.deleteMany({ where: { id: { in: shipmentIds } } });
      }
      if (remIds.length > 0) {
        await prisma.codRemittance.deleteMany({ where: { id: { in: remIds } } });
      }

      await prisma.notification.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.vendorWebhookConfig.deleteMany({ where: { vendorUserId: { in: createdUserIds } } });
      await prisma.vendorApiKey.deleteMany({ where: { vendorUserId: { in: createdUserIds } } });
      await prisma.walletLedger.deleteMany({
        where: { wallet: { userId: { in: createdUserIds } } },
      });
      await prisma.wallet.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.vendorProfile.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }

    await prisma.$disconnect();
  }, 30000);

  it('issues Partner API key (SHA-256 stored), configures webhook + Kota pickup, and enforces X-API-Key & Kota origin guard', async () => {
    const keyRes = await request(app)
      .post('/api/v1/vendor/integrations/keys')
      .set('Authorization', `Bearer ${vendorToken}`)
      .send({ name: 'Allen Production Server' });

    expect(keyRes.status).toBe(201);
    expect(keyRes.body.rawKey).toMatch(/^mca_live_/);
    partnerApiKey = keyRes.body.rawKey;
    partnerApiKeyId = keyRes.body.apiKey.id;

    const storedKey = await prisma.vendorApiKey.findUniqueOrThrow({
      where: { id: partnerApiKeyId },
    });
    expect(storedKey.keyHash).toBe(createHash('sha256').update(partnerApiKey).digest('hex'));

    const whRes = await request(app)
      .put('/api/v1/vendor/integrations/webhook')
      .set('Authorization', `Bearer ${vendorToken}`)
      .send({
        webhookUrl,
        isActive: true,
        rotateSecret: true,
        pgLinkedAccountId: 'acc_AllenKota001',
        defaultPickupAddress: kotaPickup,
      });

    expect(whRes.status).toBe(200);
    expect(whRes.body.revealedSecret).toMatch(/^whsec_/);
    webhookSecret = whRes.body.revealedSecret;

    const noKeyRes = await request(app).post('/api/v1/partner/checkout-sessions').send({});
    expect(noKeyRes.status).toBe(401);

    const badKeyRes = await request(app)
      .post('/api/v1/partner/checkout-sessions')
      .set('X-API-Key', 'mca_live_invalid_key_123')
      .send({});
    expect(badKeyRes.status).toBe(401);

    // Non-Kota origin pincode (Mumbai 400001) rejected
    const badOriginRes = await request(app)
      .post('/api/v1/partner/checkout-sessions')
      .set('X-API-Key', partnerApiKey)
      .send({
        externalOrderId: `BAD-PIN-${uniq}`,
        itemsSummary: 'Book Set',
        goodsAmountInr: 1200,
        deadWeightKg: 1.5,
        pickupAddress: { ...kotaPickup, city: 'Mumbai', state: 'Maharashtra', pincode: '400001' },
        customerAddress: studentDest,
      });
    expect(badOriginRes.status).toBe(400);
    expect(badOriginRes.body.error).toContain('Kota (324xxx)');
  });

  it('executes PREPAID_SPLIT checkout with exact 4-way split, double-entry ledger, HMAC webhook, hub visibility, and idempotent replay', async () => {
    const extOrderId = `ALLEN-PREPAID-${uniq}`;
    const createRes = await request(app)
      .post('/api/v1/partner/checkout-sessions')
      .set('X-API-Key', partnerApiKey)
      .send({
        externalOrderId: extOrderId,
        itemsSummary: 'Allen JEE Nurture Module Set (12 Books)',
        goodsAmountInr: 4500,
        deadWeightKg: 4.5,
        lengthCm: 36,
        widthCm: 28,
        heightCm: 24,
        pickupAddress: kotaPickup,
        customerAddress: studentDest,
        billingMode: 'PREPAID_SPLIT',
        returnUrl: 'https://store.allen-kota.in/thank-you',
      });

    expect(createRes.status).toBe(201);
    const sessionToken = createRes.body.sessionToken as string;

    // Public GET checkout session (zero cost/margin/wallet data)
    const getRes = await request(app).get(`/api/v1/checkout/${sessionToken}`);
    expect(getRes.status).toBe(200);
    expect(getRes.body.session.vendorBusinessName).toBe('Allen Kota Modules Store');
    expect(JSON.stringify(getRes.body)).not.toContain('carrierCostInr');
    expect(JSON.stringify(getRes.body)).not.toContain('mcaNetMarginInr');

    const ratesRes = await request(app)
      .post(`/api/v1/checkout/${sessionToken}/rates`)
      .send({ paymentMode: 'PREPAID', isFragile: false });
    expect(ratesRes.status).toBe(200);
    expect(ratesRes.body.options.length).toBeGreaterThan(0);
    expect(ratesRes.body.options[0].carrierCostInr).toBeUndefined();
    expect(ratesRes.body.options[0].platformMarkupInr).toBeUndefined();

    const chosen = ratesRes.body.options[0];
    const whBefore = receivedWebhooks.length;

    const confirmRes = await request(app)
      .post(`/api/v1/checkout/${sessionToken}/confirm`)
      .send({
        carrierCode: chosen.carrierCode,
        serviceType: chosen.serviceType,
        paymentMode: 'PREPAID',
      });

    expect(confirmRes.status).toBe(200);
    expect(confirmRes.body.paymentFlow).toBe('PREPAID_SPLIT');
    expect(confirmRes.body.pgVendorTransferRef).toMatch(/^trf_route_vnd_/);
    expect(confirmRes.body.returnUrlWithParams).toContain(`awbNumber=${confirmRes.body.awbNumber}`);

    const split = await prisma.partnerPaymentSplit.findFirstOrThrow({
      where: { shipment: { orderNumber: confirmRes.body.orderNumber } },
      include: { shipment: { include: { gstInvoice: true } } },
    });

    expect(split.splitStatus).toBe('SETTLED_VIA_PG_SPLIT');
    expect(split.carrierPayableStatus).toBe('ACCRUED');
    expect(Number(split.goodsAmountInr)).toBe(4500);
    expect(Number(split.totalCollectedInr)).toBeCloseTo(4500 + Number(split.deliveryFeeInr), 2);
    expect(Number(split.vendorNetPayableInr)).toBe(4500);

    // Exact integer-paise invariant: carrierShare + gstReserve + mcaNetMargin === deliveryFee
    const deliveryPaise = Math.round(Number(split.deliveryFeeInr) * 100);
    const partsPaise =
      Math.round(Number(split.carrierShareInr) * 100) +
      Math.round(Number(split.gstReserveInr) * 100) +
      Math.round(Number(split.mcaNetMarginInr) * 100);
    expect(partsPaise).toBe(deliveryPaise);

    // Wallet remains balanced at 0.00 (self-balancing double-entry ledger)
    const walletAfter = await prisma.wallet.findUniqueOrThrow({ where: { userId: vendorId } });
    expect(Number(walletAfter.balanceInr)).toBe(0);

    // Label + GST invoice created
    expect(split.shipment.labelUrl).toBeTruthy();
    expect(split.shipment.gstInvoice?.sacCode).toBe('996812');

    // HMAC-SHA256 webhook delivered & cryptographically verified
    expect(receivedWebhooks.length).toBe(whBefore + 1);
    const hook = receivedWebhooks[receivedWebhooks.length - 1];
    expect(hook.headers['x-mca-event-type']).toBe('shipment.booked');
    const expectedSig = `sha256=${createHmac('sha256', webhookSecret).update(hook.rawBody).digest('hex')}`;
    expect(hook.headers['x-mca-signature']).toBe(expectedSig);

    // Appears in Hub Pending Inward Queue with externalOrderId & Kota pickup
    const inwardRes = await request(app)
      .get(`/api/v1/hub/pending-inward?search=${extOrderId}`)
      .set('Authorization', `Bearer ${staffToken}`);
    expect(inwardRes.status).toBe(200);
    expect(inwardRes.body.items.length).toBe(1);
    expect(inwardRes.body.items[0].bookingChannel).toBe('PARTNER_API');
    expect(inwardRes.body.items[0].pickupAddress.pincode).toBe('324005');

    // Idempotent replay on second confirm
    const replayRes = await request(app)
      .post(`/api/v1/checkout/${sessionToken}/confirm`)
      .send({
        carrierCode: chosen.carrierCode,
        serviceType: chosen.serviceType,
        paymentMode: 'PREPAID',
      });
    expect(replayRes.status).toBe(200);
    expect(replayRes.body.idempotentReplay).toBe(true);
    expect(replayRes.body.orderNumber).toBe(confirmRes.body.orderNumber);
  });

  it('executes COD_SPLIT delivery + vendor COD remittance (goodsAmountInr only) AND COD_SPLIT RTO recovery', async () => {
    // 1. Delivered + Remitted COD_SPLIT order
    const extDeliv = `ALLEN-COD-DELIV-${uniq}`;
    const s1 = await request(app)
      .post('/api/v1/partner/checkout-sessions')
      .set('X-API-Key', partnerApiKey)
      .send({
        externalOrderId: extDeliv,
        itemsSummary: 'Allen Physics Package',
        goodsAmountInr: 3000,
        deadWeightKg: 2.0,
        pickupAddress: kotaPickup,
        customerAddress: studentDest,
        billingMode: 'COD_SPLIT',
      });
    const r1 = await request(app)
      .post(`/api/v1/checkout/${s1.body.sessionToken}/rates`)
      .send({ paymentMode: 'COD' });
    const c1 = await request(app)
      .post(`/api/v1/checkout/${s1.body.sessionToken}/confirm`)
      .send({
        carrierCode: 'BLUEDART',
        serviceType: r1.body.options.find((o: { carrierCode: string }) => o.carrierCode === 'BLUEDART')
          ?.serviceType ?? r1.body.options[0].serviceType,
        paymentMode: 'COD',
      });

    expect(c1.status).toBe(200);
    const delivShipment = await prisma.shipment.findUniqueOrThrow({
      where: { orderNumber: c1.body.orderNumber },
      include: { partnerPaymentSplit: true },
    });
    expect(Number(delivShipment.codAmount)).toBeCloseTo(
      3000 + Number(delivShipment.partnerPaymentSplit!.deliveryFeeInr),
      2,
    );
    expect(delivShipment.partnerPaymentSplit!.splitStatus).toBe('PENDING_DELIVERY');

    // Simulate carrier DELIVERED webhook + tracking processor
    const delivRawBody = JSON.stringify({
      awb: delivShipment.awbNumber,
      status: 'DELIVERED',
      location: 'Jaipur, RJ',
      remarks: 'Delivered to student',
      timestamp: new Date().toISOString(),
    });
    const whDeliv = await request(app)
      .post('/api/v1/webhooks/carrier/BLUEDART')
      .set('x-carrier-signature', signMockWebhookPayload(delivRawBody, env.mockWebhookSecret))
      .set('Content-Type', 'application/json')
      .send(delivRawBody);
    expect(whDeliv.status).toBe(200);

    const t0 = Date.now() - 10_000;
    await processTrackingEvents([
      {
        awbNumber: delivShipment.awbNumber!,
        canonicalStatus: 'IN_TRANSIT',
        rawCarrierStatus: 'IN_TRANSIT',
        location: 'Kota Hub, RJ',
        remarks: 'Dispatched from hub',
        eventTimestamp: new Date(t0),
        source: 'WEBHOOK',
      },
      {
        awbNumber: delivShipment.awbNumber!,
        canonicalStatus: 'DELIVERED',
        rawCarrierStatus: 'DELIVERED',
        location: 'Jaipur, RJ',
        remarks: 'Delivered to student',
        eventTimestamp: new Date(t0 + 5000),
        source: 'WEBHOOK',
      },
    ]);

    const afterDelivSplit = await prisma.partnerPaymentSplit.findUniqueOrThrow({
      where: { shipmentId: delivShipment.id },
    });
    expect(afterDelivSplit.splitStatus).toBe('READY_FOR_REMITTANCE');

    // Preview & create COD Remittance Batch -> must remit 3000 (goodsAmount), NOT totalCollected
    const previewRes = await request(app)
      .get('/api/v1/admin/remittances/preview')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(previewRes.status).toBe(200);
    const vendorPreview = previewRes.body.previews.find(
      (p: { vendorId: string }) => p.vendorId === vendorId,
    );
    expect(vendorPreview).toBeDefined();
    expect(Number(vendorPreview.totalCodInr)).toBe(3000);

    const remCreate = await request(app)
      .post('/api/v1/admin/remittances')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Idempotency-Key', `rem-cod-split-${uniq}`)
      .send({ vendorUserId: vendorId, shipmentIds: [delivShipment.id] });
    expect(remCreate.status).toBe(201);
    expect(Number(remCreate.body.remittance.netPayableInr)).toBe(3000);

    const remSettle = await request(app)
      .post(`/api/v1/admin/remittances/${remCreate.body.remittance.id}/settle`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ payoutMethod: 'BANK_NEFT', utrNumber: `UTR-SPLIT-${uniq}` });
    expect(remSettle.status).toBe(200);

    const remittedSplit = await prisma.partnerPaymentSplit.findUniqueOrThrow({
      where: { shipmentId: delivShipment.id },
    });
    expect(remittedSplit.splitStatus).toBe('REMITTED');

    // 2. COD_SPLIT RTO order -> debits forwardDelivery + rtoCharge to Vendor wallet
    const extRto = `ALLEN-COD-RTO-${uniq}`;
    const s2 = await request(app)
      .post('/api/v1/partner/checkout-sessions')
      .set('X-API-Key', partnerApiKey)
      .send({
        externalOrderId: extRto,
        itemsSummary: 'Allen Chemistry Set',
        goodsAmountInr: 2000,
        deadWeightKg: 1.5,
        pickupAddress: kotaPickup,
        customerAddress: studentDest,
        billingMode: 'COD_SPLIT',
      });
    const r2 = await request(app)
      .post(`/api/v1/checkout/${s2.body.sessionToken}/rates`)
      .send({ paymentMode: 'COD' });
    const opt2 = r2.body.options[0];
    const c2 = await request(app)
      .post(`/api/v1/checkout/${s2.body.sessionToken}/confirm`)
      .send({
        carrierCode: opt2.carrierCode,
        serviceType: opt2.serviceType,
        paymentMode: 'COD',
      });
    expect(c2.status).toBe(200);

    const rtoShipment = await prisma.shipment.findUniqueOrThrow({
      where: { orderNumber: c2.body.orderNumber },
      include: { partnerPaymentSplit: true },
    });

    const rtoRawBody = JSON.stringify({
      awb: rtoShipment.awbNumber,
      status: 'RTO_RECEIVED_AT_HUB',
      location: 'Kota Hub, RJ',
      remarks: 'Student unavailable',
      timestamp: new Date().toISOString(),
    });
    const whRto = await request(app)
      .post(`/api/v1/webhooks/carrier/${opt2.carrierCode}`)
      .set('x-carrier-signature', signMockWebhookPayload(rtoRawBody, env.mockWebhookSecret))
      .set('Content-Type', 'application/json')
      .send(rtoRawBody);
    expect(whRto.status).toBe(200);

    const tRto = Date.now() - 10_000;
    await processTrackingEvents([
      {
        awbNumber: rtoShipment.awbNumber!,
        canonicalStatus: 'IN_TRANSIT',
        rawCarrierStatus: 'IN_TRANSIT',
        location: 'Kota Hub, RJ',
        remarks: 'Dispatched',
        eventTimestamp: new Date(tRto),
        source: 'WEBHOOK',
      },
      {
        awbNumber: rtoShipment.awbNumber!,
        canonicalStatus: 'RTO_INITIATED',
        rawCarrierStatus: 'RTO_INITIATED',
        location: 'Jaipur, RJ',
        remarks: 'Student unavailable',
        eventTimestamp: new Date(tRto + 3000),
        source: 'WEBHOOK',
      },
      {
        awbNumber: rtoShipment.awbNumber!,
        canonicalStatus: 'RTO_RECEIVED_AT_HUB',
        rawCarrierStatus: 'RTO_RECEIVED_AT_HUB',
        location: 'Kota Hub, RJ',
        remarks: 'Returned to hub',
        eventTimestamp: new Date(tRto + 6000),
        source: 'WEBHOOK',
      },
    ]);

    const rtoSplitAfter = await prisma.partnerPaymentSplit.findUniqueOrThrow({
      where: { shipmentId: rtoShipment.id },
    });
    expect(rtoSplitAfter.splitStatus).toBe('RTO_CHARGED');
    expect(Number(rtoSplitAfter.vendorNetPayableInr)).toBe(0);
    expect(Number(rtoSplitAfter.rtoRecoveryChargedInr)).toBeGreaterThan(
      Number(rtoSplitAfter.deliveryFeeInr),
    );

    const walletAfterRto = await prisma.wallet.findUniqueOrThrow({ where: { userId: vendorId } });
    expect(Number(walletAfterRto.balanceInr)).toBeCloseTo(
      -Number(rtoSplitAfter.rtoRecoveryChargedInr),
      2,
    );
  });

  it('executes Enterprise VENDOR_WALLET checkout + headless Partner API, enforces vendor privacy, and handles concurrent carrier settlement', async () => {
    // 1. VENDOR_WALLET checkout fails with 402 when spendable balance is insufficient
    const extWallet = `ALLEN-WALLET-${uniq}`;
    const sWallet = await request(app)
      .post('/api/v1/partner/checkout-sessions')
      .set('X-API-Key', partnerApiKey)
      .send({
        externalOrderId: extWallet,
        itemsSummary: 'Allen Offline Test Series',
        goodsAmountInr: 6000,
        deadWeightKg: 3.0,
        pickupAddress: kotaPickup,
        customerAddress: studentDest,
        billingMode: 'VENDOR_WALLET',
        allowCod: false,
      });

    expect(sWallet.status).toBe(201);
    const ratesWallet = await request(app)
      .post(`/api/v1/checkout/${sWallet.body.sessionToken}/rates`)
      .send({});
    const optW = ratesWallet.body.options[0];

    const failWalletConfirm = await request(app)
      .post(`/api/v1/checkout/${sWallet.body.sessionToken}/confirm`)
      .send({ carrierCode: optW.carrierCode, serviceType: optW.serviceType });
    expect(failWalletConfirm.status).toBe(402);

    // Fund vendor wallet cleanly via topup/initiate + topup
    const initPay = await request(app)
      .post('/api/v1/wallet/topup/initiate')
      .set('Authorization', `Bearer ${vendorToken}`)
      .send({ amountInr: 5000 });
    expect(initPay.status).toBe(201);
    const topupRes = await request(app)
      .post('/api/v1/wallet/topup')
      .set('Authorization', `Bearer ${vendorToken}`)
      .set('Idempotency-Key', `topup-${uniq}`)
      .send({
        amountInr: 5000,
        gatewayOrderId: initPay.body.gatewayOrderId,
        gatewayPaymentId: initPay.body.stubConfirmation.gatewayPaymentId,
        gatewaySignature: initPay.body.stubConfirmation.gatewaySignature,
      });
    expect(topupRes.status).toBe(201);

    const okWalletConfirm = await request(app)
      .post(`/api/v1/checkout/${sWallet.body.sessionToken}/confirm`)
      .send({ carrierCode: optW.carrierCode, serviceType: optW.serviceType });
    expect(okWalletConfirm.status).toBe(200);
    expect(okWalletConfirm.body.paymentFlow).toBe('VENDOR_WALLET');
    expect(Number(okWalletConfirm.body.totalCollectedInr)).toBeCloseTo(
      Number(okWalletConfirm.body.deliveryFeeInr),
      2,
    );

    const wSplit = await prisma.partnerPaymentSplit.findFirstOrThrow({
      where: { shipment: { orderNumber: okWalletConfirm.body.orderNumber } },
    });
    expect(wSplit.splitStatus).toBe('SETTLED_VIA_VENDOR_WALLET');
    expect(Number(wSplit.vendorNetPayableInr)).toBe(0);

    // 2. Headless Partner API: /rates, /shipments, /shipments/:externalOrderId
    const pRates = await request(app)
      .post('/api/v1/partner/rates')
      .set('X-API-Key', partnerApiKey)
      .send({
        originPincode: '324005',
        destinationPincode: '302001',
        weightKg: 2.0,
        paymentMode: 'PREPAID',
        declaredValueInr: 2500,
        shipmentType: 'PARCEL',
      });
    expect(pRates.status).toBe(200);
    expect(pRates.body.pricingTier).toBe('VENDOR');

    const directExt = `ALLEN-DIRECT-${uniq}`;
    const pShip = await request(app)
      .post('/api/v1/partner/shipments')
      .set('X-API-Key', partnerApiKey)
      .set('Idempotency-Key', `dir-${uniq}`)
      .send({
        externalOrderId: directExt,
        carrierCode: 'BLUEDART',
        serviceType: 'SURFACE',
        paymentMode: 'PREPAID',
        declaredValueInr: 2500,
        weightKg: 2.0,
        origin: kotaPickup,
        destination: studentDest,
      });
    expect(pShip.status).toBe(201);
    expect(pShip.body.awbNumber).toBeTruthy();

    const pLookup = await request(app)
      .get(`/api/v1/partner/shipments/${directExt}`)
      .set('X-API-Key', partnerApiKey);
    expect(pLookup.status).toBe(200);
    expect(pLookup.body.orderNumber).toBe(pShip.body.orderNumber);

    // 3. Vendor Splits Statement strictly omits carrierShareInr & mcaNetMarginInr
    const vendorSplitsRes = await request(app)
      .get('/api/v1/vendor/integrations/splits')
      .set('Authorization', `Bearer ${vendorToken}`);
    expect(vendorSplitsRes.status).toBe(200);
    expect(vendorSplitsRes.body.splits.length).toBeGreaterThanOrEqual(4);
    for (const row of vendorSplitsRes.body.splits) {
      expect(row.carrierShareInr).toBeUndefined();
      expect(row.mcaNetMarginInr).toBeUndefined();
    }

    // 4. Admin 4-way splits RBAC + CSV export + concurrent carrier batch settlement
    expect(
      (
        await request(app)
          .get('/api/v1/admin/settlements/splits')
          .set('Authorization', `Bearer ${vendorToken}`)
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .get('/api/v1/admin/settlements/splits')
          .set('Authorization', `Bearer ${staffToken}`)
      ).status,
    ).toBe(403);

    const adminSplitsRes = await request(app)
      .get('/api/v1/admin/settlements/splits')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminSplitsRes.status).toBe(200);
    expect(Number(adminSplitsRes.body.summary.totalMcaNetMarginInr)).toBeGreaterThan(0);

    const csvRes = await request(app)
      .get('/api/v1/admin/settlements/splits/export')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers['content-type']).toContain('text/csv');
    expect(csvRes.text).toContain('MCA Net Margin (INR)');

    // Two concurrent requests for BLUEDART with distinct Idempotency-Keys -> exactly one succeeds (201), other 409
    const [b1, b2] = await Promise.all([
      request(app)
        .post('/api/v1/admin/settlements/carrier-batches')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Idempotency-Key', `csb-race-1-${uniq}`)
        .send({
          carrierId: bluedartId,
          settlementMode: 'CARRIER_WALLET_AUTO',
          paymentReference: `UTR-BD-${uniq}-1`,
        }),
      request(app)
        .post('/api/v1/admin/settlements/carrier-batches')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Idempotency-Key', `csb-race-2-${uniq}`)
        .send({
          carrierId: bluedartId,
          settlementMode: 'CARRIER_WALLET_AUTO',
          paymentReference: `UTR-BD-${uniq}-2`,
        }),
    ]);

    const statuses = [b1.status, b2.status].sort();
    expect(statuses).toEqual([201, 409]);

    // Revoking API key immediately blocks Partner API
    const revRes = await request(app)
      .delete(`/api/v1/vendor/integrations/keys/${partnerApiKeyId}`)
      .set('Authorization', `Bearer ${vendorToken}`);
    expect(revRes.status).toBe(200);

    const afterRevokeRes = await request(app)
      .get(`/api/v1/partner/shipments/${directExt}`)
      .set('X-API-Key', partnerApiKey);
    expect(afterRevokeRes.status).toBe(401);
  });

  it('reverses PartnerPaymentSplit cleanly on pre-handover cancellation for PREPAID_SPLIT, COD_SPLIT, and VENDOR_WALLET and excludes cancelled rows from KPIs and carrier batches', async () => {
    const freshKeyRes = await request(app)
      .post('/api/v1/vendor/integrations/keys')
      .set('Authorization', `Bearer ${vendorToken}`)
      .send({ name: 'Cancel Sync Key' });
    expect(freshKeyRes.status).toBe(201);
    const activeKey = freshKeyRes.body.rawKey as string;

    const dtdc = await prisma.carrier.findUniqueOrThrow({ where: { code: 'DTDC' } });

    const [vendorBefore, adminBefore] = await Promise.all([
      request(app)
        .get('/api/v1/vendor/integrations/splits')
        .set('Authorization', `Bearer ${vendorToken}`),
      request(app)
        .get('/api/v1/admin/settlements/splits')
        .set('Authorization', `Bearer ${adminToken}`),
    ]);
    expect(vendorBefore.status).toBe(200);
    expect(adminBefore.status).toBe(200);

    // Helper to create & confirm a checkout session with DTDC SURFACE
    const bookSession = async (
      suffix: string,
      billingMode: 'PREPAID_SPLIT' | 'COD_SPLIT' | 'VENDOR_WALLET',
    ) => {
      const extId = `CANCEL-${billingMode}-${suffix}-${uniq}`;
      const cs = await request(app)
        .post('/api/v1/partner/checkout-sessions')
        .set('X-API-Key', activeKey)
        .send({
          externalOrderId: extId,
          itemsSummary: `Allen Cancel Test (${billingMode})`,
          goodsAmountInr: 1800,
          deadWeightKg: 1.5,
          pickupAddress: kotaPickup,
          customerAddress: studentDest,
          billingMode,
          allowCod: billingMode !== 'VENDOR_WALLET',
        });
      expect(cs.status).toBe(201);

      const confirmRes = await request(app)
        .post(`/api/v1/checkout/${cs.body.sessionToken}/confirm`)
        .send({
          carrierCode: 'DTDC',
          serviceType: 'SURFACE',
          ...(billingMode === 'COD_SPLIT'
            ? { paymentMode: 'COD' }
            : billingMode === 'PREPAID_SPLIT'
              ? { paymentMode: 'PREPAID' }
              : {}),
        });
      expect(confirmRes.status).toBe(200);
      return prisma.shipment.findUniqueOrThrow({
        where: { orderNumber: confirmRes.body.orderNumber },
        include: { partnerPaymentSplit: true },
      });
    };

    const sPrepaid = await bookSession('1', 'PREPAID_SPLIT');
    const sCod = await bookSession('2', 'COD_SPLIT');
    const sWallet = await bookSession('3', 'VENDOR_WALLET');

    const walletBalBeforeCancels = Number(
      (await prisma.wallet.findUniqueOrThrow({ where: { userId: vendorId } })).balanceInr,
    );
    const walletOrderFee = Number(sWallet.customerPriceInr);

    // 1. Cancel PREPAID_SPLIT via Admin -> wallet MUST NOT be credited
    const cancelPrepaidRes = await request(app)
      .post(`/api/v1/admin/shipments/${sPrepaid.id}/cancel`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Student cancelled prepaid order before dispatch' });
    expect(cancelPrepaidRes.status).toBe(200);
    expect(Number(cancelPrepaidRes.body.refundedInr)).toBe(0);

    const balAfterPrepaidCancel = Number(
      (await prisma.wallet.findUniqueOrThrow({ where: { userId: vendorId } })).balanceInr,
    );
    expect(balAfterPrepaidCancel).toBeCloseTo(walletBalBeforeCancels, 2);

    const splitPrepaidAfter = await prisma.partnerPaymentSplit.findUniqueOrThrow({
      where: { shipmentId: sPrepaid.id },
    });
    expect(splitPrepaidAfter.splitStatus).toBe('CANCELLED_REFUNDED');
    expect(splitPrepaidAfter.carrierPayableStatus).toBe('REVERSED');
    expect(Number(splitPrepaidAfter.vendorNetPayableInr)).toBe(0);
    expect(splitPrepaidAfter.carrierSettlementRef).toMatch(/^rfnd_split_/);

    // 2. Cancel COD_SPLIT via Vendor endpoint -> wallet MUST NOT be credited
    const cancelCodRes = await request(app)
      .post(`/api/v1/shipments/${sCod.id}/cancel`)
      .set('Authorization', `Bearer ${vendorToken}`);
    expect(cancelCodRes.status).toBe(200);
    expect(Number(cancelCodRes.body.refundedInr)).toBe(0);

    const balAfterCodCancel = Number(
      (await prisma.wallet.findUniqueOrThrow({ where: { userId: vendorId } })).balanceInr,
    );
    expect(balAfterCodCancel).toBeCloseTo(walletBalBeforeCancels, 2);

    const splitCodAfter = await prisma.partnerPaymentSplit.findUniqueOrThrow({
      where: { shipmentId: sCod.id },
    });
    expect(splitCodAfter.splitStatus).toBe('CANCELLED_REFUNDED');
    expect(splitCodAfter.carrierPayableStatus).toBe('REVERSED');
    expect(Number(splitCodAfter.vendorNetPayableInr)).toBe(0);

    // 3. Cancel VENDOR_WALLET via Admin -> wallet MUST be refunded by exact delivery fee
    const cancelWalletRes = await request(app)
      .post(`/api/v1/admin/shipments/${sWallet.id}/cancel`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Vendor requested cancellation prior to pickup' });
    expect(cancelWalletRes.status).toBe(200);
    expect(Number(cancelWalletRes.body.refundedInr)).toBeCloseTo(walletOrderFee, 2);

    const balAfterWalletCancel = Number(
      (await prisma.wallet.findUniqueOrThrow({ where: { userId: vendorId } })).balanceInr,
    );
    expect(balAfterWalletCancel).toBeCloseTo(walletBalBeforeCancels + walletOrderFee, 2);

    const splitWalletAfter = await prisma.partnerPaymentSplit.findUniqueOrThrow({
      where: { shipmentId: sWallet.id },
    });
    expect(splitWalletAfter.splitStatus).toBe('CANCELLED_REFUNDED');
    expect(splitWalletAfter.carrierPayableStatus).toBe('REVERSED');
    expect(Number(splitWalletAfter.vendorNetPayableInr)).toBe(0);

    // 4. Vendor & Admin active KPIs must strictly exclude all 3 cancelled splits
    const [vendorAfter, adminAfter] = await Promise.all([
      request(app)
        .get('/api/v1/vendor/integrations/splits')
        .set('Authorization', `Bearer ${vendorToken}`),
      request(app)
        .get('/api/v1/admin/settlements/splits')
        .set('Authorization', `Bearer ${adminToken}`),
    ]);

    expect(vendorAfter.body.summary).toEqual(vendorBefore.body.summary);
    expect(adminAfter.body.summary.totalCollectedInr).toBe(
      adminBefore.body.summary.totalCollectedInr,
    );
    expect(adminAfter.body.summary.totalVendorShareInr).toBe(
      adminBefore.body.summary.totalVendorShareInr,
    );
    expect(adminAfter.body.summary.totalCarrierPayableAccruedInr).toBe(
      adminBefore.body.summary.totalCarrierPayableAccruedInr,
    );
    expect(adminAfter.body.summary.totalGstReserveInr).toBe(
      adminBefore.body.summary.totalGstReserveInr,
    );
    expect(adminAfter.body.summary.totalMcaNetMarginInr).toBe(
      adminBefore.body.summary.totalMcaNetMarginInr,
    );
    expect(adminAfter.body.summary.cancelledCount).toBeGreaterThanOrEqual(3);

    const dtdcRollupBefore =
      adminBefore.body.carrierRollups.find((r: { carrierId: string }) => r.carrierId === dtdc.id)
        ?.accruedPayableInr ?? '0.00';
    const dtdcRollupAfter =
      adminAfter.body.carrierRollups.find((r: { carrierId: string }) => r.carrierId === dtdc.id)
        ?.accruedPayableInr ?? '0.00';
    expect(dtdcRollupAfter).toBe(dtdcRollupBefore);

    // 5. Carrier settlement batch skips cancelled parcels cleanly
    const dtdcBatchRes = await request(app)
      .post('/api/v1/admin/settlements/carrier-batches')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Idempotency-Key', `csb-cancelled-check-${uniq}`)
      .send({
        carrierId: dtdc.id,
        settlementMode: 'BANK_NEFT',
        paymentReference: `UTR-DTDC-${uniq}`,
      });
    if (dtdcRollupBefore === '0.00') {
      expect(dtdcBatchRes.status).toBe(409);
    }

    const cancelledSplitsInDb = await prisma.partnerPaymentSplit.findMany({
      where: { shipmentId: { in: [sPrepaid.id, sCod.id, sWallet.id] } },
      select: { carrierSettlementBatchId: true, carrierPayableStatus: true, splitStatus: true },
    });
    for (const sp of cancelledSplitsInDb) {
      expect(sp.carrierSettlementBatchId).toBeNull();
      expect(sp.carrierPayableStatus).toBe('REVERSED');
      expect(sp.splitStatus).toBe('CANCELLED_REFUNDED');
    }

    // 6. Verify signed shipment.cancelled WebhookDeliveryLogs were recorded for all 3 cancelled orders
    const cancelWebhookLogs = await prisma.webhookDeliveryLog.findMany({
      where: {
        vendorUserId: vendorId,
        eventType: 'shipment.cancelled',
      },
    });
    const cancelledOrdersLogged = new Set(
      cancelWebhookLogs.map((l) => ((l.payloadJson as { data?: { orderNumber?: string } }).data?.orderNumber ?? '')),
    );
    expect(cancelledOrdersLogged.has(sPrepaid.orderNumber)).toBe(true);
    expect(cancelledOrdersLogged.has(sCod.orderNumber)).toBe(true);
    expect(cancelledOrdersLogged.has(sWallet.orderNumber)).toBe(true);
  });
});
