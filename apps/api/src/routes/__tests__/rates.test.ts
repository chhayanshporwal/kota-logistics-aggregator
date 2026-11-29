import type { CarrierConfig } from '@prisma/client';
import type { ICarrierAdapter, RateCompareResponseDto } from '@mca/shared';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../../app';
import { MockCarrierAdapter } from '../../carriers/adapters/mock.adapter';
import { CarrierRegistry } from '../../carriers/carrier.registry';
import { env } from '../../config/env';
import { prisma } from '../../db/prisma';
import { seedDatabase } from '../../db/seedData';
import { ratesRateLimiter } from '../rates.routes';
import {
  compareRates,
  computeDynamicCarrierPricing,
  evaluateCarrierCapabilities,
  invalidateActiveCarriersCache,
  withCarrierTimeout,
} from '../../services/rateComparison.service';

describe('Rate Comparison Engine (POST /api/v1/rates/compare)', () => {
  let adminToken = '';
  let vendorToken = '';
  let customerToken = '';
  let dtdcId = '';
  let trackonId = '';
  let professionalId = '';

  beforeAll(async () => {
    await seedDatabase(prisma, env.encryptionKey);

    const [adminRes, vendorRes, customerRes] = await Promise.all([
      request(app).post('/api/v1/auth/login').send({
        identifier: 'admin@mca-kota.in',
        password: 'Admin@123',
      }),
      request(app).post('/api/v1/auth/login').send({
        identifier: 'vendor@mca-kota.in',
        password: 'Vendor@123',
      }),
      request(app).post('/api/v1/auth/login').send({
        identifier: 'customer@mca-kota.in',
        password: 'Customer@123',
      }),
    ]);

    adminToken = adminRes.body.accessToken;
    vendorToken = vendorRes.body.accessToken;
    customerToken = customerRes.body.accessToken;

    const [dtdc, trackon, professional] = await Promise.all([
      prisma.carrier.findUniqueOrThrow({ where: { code: 'DTDC' } }),
      prisma.carrier.findUniqueOrThrow({ where: { code: 'TRACKON' } }),
      prisma.carrier.findUniqueOrThrow({ where: { code: 'PROFESSIONAL' } }),
    ]);

    dtdcId = dtdc.id;
    trackonId = trackon.id;
    professionalId = professional.id;
  });

  beforeEach(async () => {
    ratesRateLimiter.configure({ windowMs: 60_000, maxRequests: 60 });
    ratesRateLimiter.reset();
    await invalidateActiveCarriersCache();
  });

  afterAll(async () => {
    ratesRateLimiter.configure({ windowMs: 60_000, maxRequests: 60 });
    ratesRateLimiter.reset();

    // Restore any carriers touched by tests back to clean seeded state
    await prisma.rateCard.deleteMany({
      where: { carrierId: { in: [trackonId, professionalId] } },
    });
    await prisma.carrier.update({
      where: { id: dtdcId },
      data: { isActive: true, integrationMode: 'API', isPresetDefault: true },
    });
    await prisma.carrier.update({
      where: { id: trackonId },
      data: { isActive: true, integrationMode: 'HYBRID', isPresetDefault: true },
    });
    await prisma.carrier.update({
      where: { id: professionalId },
      data: { isActive: true, integrationMode: 'HYBRID', isPresetDefault: true },
    });
    await prisma.auditLog.deleteMany({
      where: { entityId: { in: [dtdcId, trackonId, professionalId] } },
    });
    await seedDatabase(prisma, env.encryptionKey);
    await invalidateActiveCarriersCache();
    await prisma.$disconnect();
  });

  describe('Dynamic Pricing & Timeout Helpers (Unit)', () => {
    it('computes FLAT vs PCT markups, COD min/pct floor, and 18% GST in integer paise', () => {
      const baseConfig = {
        markupType: 'PCT',
        retailMarkup: '20.00',
        vendorMarkup: '10.00',
        hubHandlingFee: '25.00',
        codFeePct: '2.00',
        codFeeMin: '40.00',
      } as unknown as CarrierConfig;

      // Carrier cost = 100 + 10 = 110; VENDOR 10% markup = 11; COD = max(40, 2% of 5000=100) = 100
      // Subtotal = 110 + 100 + 25 + 11 = 246; GST 18% = 44.28; Final = 290.28
      const vendorCod = computeDynamicCarrierPricing(
        { baseFreightInr: 100, fuelSurchargeInr: 10 },
        baseConfig,
        { userRole: 'VENDOR', paymentMode: 'COD', codAmountInr: 5000, gstRatePct: 18 },
      );
      expect(vendorCod).toMatchObject({
        pricingTier: 'VENDOR',
        carrierCostInr: 110,
        codFeeInr: 100,
        hubHandlingFeeInr: 25,
        platformMarkupInr: 11,
        subtotalInr: 246,
        gstInr: 44.28,
        finalPriceInr: 290.28,
      });

      // Retail COD with small order (1000 * 2% = 20 < min 40 -> uses 40) and FLAT markup
      const flatConfig = {
        ...baseConfig,
        markupType: 'FLAT',
        retailMarkup: '30.00',
      } as unknown as CarrierConfig;

      const retailFlat = computeDynamicCarrierPricing(
        { baseFreightInr: 100, fuelSurchargeInr: 10 },
        flatConfig,
        { userRole: 'RETAIL_CUSTOMER', paymentMode: 'COD', codAmountInr: 1000, gstRatePct: 18 },
      );
      // Subtotal = 110 + 40 + 25 + 30 = 205; GST = 36.90; Final = 241.90
      expect(retailFlat).toMatchObject({
        pricingTier: 'RETAIL',
        codFeeInr: 40,
        platformMarkupInr: 30,
        subtotalInr: 205,
        gstInr: 36.9,
        finalPriceInr: 241.9,
      });
    });

    it('always calls clearTimeout() when a carrier promise settles or times out', async () => {
      const clearSpy = vi.spyOn(globalThis, 'clearTimeout');

      const fast = await withCarrierTimeout(Promise.resolve('ok'), 200, 'FAST');
      expect(fast).toBe('ok');
      expect(clearSpy).toHaveBeenCalled();

      clearSpy.mockClear();
      let pendingTimer: ReturnType<typeof setTimeout> | undefined;
      const slow = new Promise<string>((resolve) => {
        pendingTimer = setTimeout(() => resolve('late'), 500);
      });

      await expect(withCarrierTimeout(slow, 20, 'SLOW')).rejects.toThrow(
        'SLOW timed out after 20ms',
      );
      expect(clearSpy).toHaveBeenCalled();

      if (pendingTimer) clearTimeout(pendingTimer);
      clearSpy.mockRestore();
    });

    it('isolates timed-out API carriers and falls back to DB rate_cards in HYBRID mode', async () => {
      // Seed a fallback rate card for TRACKON (HYBRID) for METRO zone (324005 -> 400001)
      await prisma.rateCard.deleteMany({ where: { carrierId: trackonId } });
      await prisma.rateCard.create({
        data: {
          carrierId: trackonId,
          zone: 'METRO',
          serviceType: 'SURFACE',
          baseWeightKg: '0.500',
          baseRateInr: '55.00',
          addlSlabRateInr: '20.00',
          fuelSurchargePct: '10.00',
          eddMinDays: 3,
          eddMaxDays: 4,
        },
      });
      await invalidateActiveCarriersCache();

      // Registry where DTDC (API) and TRACKON (HYBRID) both hang past 30ms
      const registry = new CarrierRegistry();
      const timers: ReturnType<typeof setTimeout>[] = [];
      const makeHungAdapter = (code: string): ICarrierAdapter => {
        const base = new MockCarrierAdapter({
          carrierCode: code,
          segment: 'PARCEL',
          rules: { volumetricDivisor: 5000, minWeightKg: 0.5, weightSlabKg: 0.5 },
        });
        return {
          carrierCode: code,
          checkServiceability: () =>
            new Promise((resolve) => {
              timers.push(
                setTimeout(
                  () =>
                    resolve({
                      serviceable: true,
                      carrierCode: code,
                      zone: 'METRO',
                      codAvailable: true,
                    }),
                  300,
                ),
              );
            }),
          getRates: (req) => base.getRates(req),
          createShipment: (p) => base.createShipment(p),
          cancelShipment: (a) => base.cancelShipment(a),
          schedulePickup: (m, a) => base.schedulePickup(m, a),
          trackShipment: (a) => base.trackShipment(a),
          createReversePickup: (p) => base.createReversePickup(p),
          parseWebhook: (h, b) => base.parseWebhook(h, b),
        };
      };

      registry.register(makeHungAdapter('DTDC'));
      registry.register(makeHungAdapter('TRACKON'));

      try {
        const res = await compareRates(
          {
            originPincode: '324005',
            destinationPincode: '400001',
            weightKg: 1.0,
            paymentMode: 'PREPAID',
            declaredValueInr: 1500,
            shipmentType: 'PARCEL',
          },
          { registry, timeoutMs: 30, now: new Date('2026-01-05T00:00:00Z') },
        );

        // DTDC (API) should be skipped with timeout reason
        expect(res.skippedCarriers).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              carrierCode: 'DTDC',
              reason: expect.stringContaining('timed out'),
            }),
          ]),
        );

        // TRACKON (HYBRID) should fall back to DB rate card
        const trackonOption = res.options.find((o) => o.carrierCode === 'TRACKON');
        expect(trackonOption).toBeDefined();
        expect(trackonOption!.source).toBe('RATE_CARD');
        expect(trackonOption!.baseFreightInr).toBe(75); // 55 + 1 extra 0.5kg slab * 20
        expect(res.warnings.some((w) => w.includes('TRACKON'))).toBe(true);

        // Other 12 healthy carriers still returned quotes
        expect(res.options.length).toBeGreaterThan(15);
      } finally {
        for (const t of timers) clearTimeout(t);
      }
    });
  });

  describe('HTTP Endpoint (POST /api/v1/rates/compare)', () => {
    it('allows Guest access with Kota default origin, smart tags, and pass-through EDDs', async () => {
      const res = await request(app).post('/api/v1/rates/compare').send({
        destinationPincode: '400001',
        weightKg: 1.2,
        lengthCm: 30,
        widthCm: 20,
        heightCm: 15,
        paymentMode: 'PREPAID',
        declaredValueInr: 2500,
        shipmentType: 'PARCEL',
      });

      expect(res.status).toBe(200);
      const body = res.body as RateCompareResponseDto;
      expect(body.pricingTier).toBe('RETAIL');
      expect(body.originPincode).toBe('324005');
      expect(body.destinationPincode).toBe('400001');
      expect(body.zone).toBe('METRO');
      expect(body.options.length).toBeGreaterThan(0);

      // Sorted by finalPriceInr ascending
      for (let i = 1; i < body.options.length; i++) {
        expect(body.options[i].finalPriceInr).toBeGreaterThanOrEqual(
          body.options[i - 1].finalPriceInr,
        );
      }

      // Smart tags assigned
      const allTags = body.options.flatMap((o) => o.tags);
      expect(allTags).toContain('CHEAPEST');
      expect(allTags).toContain('FASTEST');
      expect(allTags).toContain('RECOMMENDED');

      // Pass-through EDD format
      expect(body.options[0].eddMinDays).toBeGreaterThanOrEqual(1);
      expect(body.options[0].eddMaxDays).toBeGreaterThanOrEqual(body.options[0].eddMinDays);
      expect(body.options[0].passThroughEdd).toMatch(/^\d+-\d+ business days$/);
      expect(body.options[0].estimatedDeliveryDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });

    it('prices VENDOR lower than RETAIL_CUSTOMER/Guest using live carrier_configs', async () => {
      const payload = {
        originPincode: '324005',
        destinationPincode: '110001',
        weightKg: 1.0,
        paymentMode: 'PREPAID',
        declaredValueInr: 2000,
        shipmentType: 'PARCEL',
      };

      const [guestRes, customerRes, vendorRes] = await Promise.all([
        request(app).post('/api/v1/rates/compare').send(payload),
        request(app)
          .post('/api/v1/rates/compare')
          .set('Authorization', `Bearer ${customerToken}`)
          .send(payload),
        request(app)
          .post('/api/v1/rates/compare')
          .set('Authorization', `Bearer ${vendorToken}`)
          .send(payload),
      ]);

      expect(guestRes.status).toBe(200);
      expect(customerRes.status).toBe(200);
      expect(vendorRes.status).toBe(200);

      expect(guestRes.body.pricingTier).toBe('RETAIL');
      expect(customerRes.body.pricingTier).toBe('RETAIL');
      expect(vendorRes.body.pricingTier).toBe('VENDOR');

      const retailDtdc = (customerRes.body as RateCompareResponseDto).options.find(
        (o) => o.carrierCode === 'DTDC' && o.serviceType === 'SURFACE',
      )!;
      const vendorDtdc = (vendorRes.body as RateCompareResponseDto).options.find(
        (o) => o.carrierCode === 'DTDC' && o.serviceType === 'SURFACE',
      )!;

      expect(vendorDtdc.platformMarkupInr).toBeLessThan(retailDtdc.platformMarkupInr);
      expect(vendorDtdc.finalPriceInr).toBeLessThan(retailDtdc.finalPriceInr);
    });

    it('reflects Admin carrier_configs updates immediately on the next /rates/compare call', async () => {
      const payload = {
        originPincode: '324005',
        destinationPincode: '400001',
        weightKg: 0.5,
        lengthCm: 40,
        widthCm: 25,
        heightCm: 20, // volume = 20,000 cm^3 -> 4 kg @ 5000 vs 5 kg @ 4000
        paymentMode: 'PREPAID',
        declaredValueInr: 3000,
        shipmentType: 'PARCEL',
      };

      const beforeRes = await request(app).post('/api/v1/rates/compare').send(payload);
      const beforeDtdc = (beforeRes.body as RateCompareResponseDto).options.find(
        (o) => o.carrierCode === 'DTDC' && o.serviceType === 'SURFACE',
      )!;
      expect(beforeDtdc.chargeableWeightKg).toBe(4);

      const patchRes = await request(app)
        .patch(`/api/v1/admin/carriers/${dtdcId}/config`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          volumetricDivisor: 4000,
          markupType: 'FLAT',
          retailMarkup: 50,
        });
      expect(patchRes.status).toBe(200);

      const afterRes = await request(app).post('/api/v1/rates/compare').send(payload);
      const afterDtdc = (afterRes.body as RateCompareResponseDto).options.find(
        (o) => o.carrierCode === 'DTDC' && o.serviceType === 'SURFACE',
      )!;
      expect(afterDtdc.chargeableWeightKg).toBe(5);
      expect(afterDtdc.platformMarkupInr).toBe(50);
      expect(afterDtdc.finalPriceInr).toBeGreaterThan(beforeDtdc.finalPriceInr);
    });

    it('supports RATE_CARD mode directly from PostgreSQL rate_cards and skips COD on INTL', async () => {
      await prisma.rateCard.deleteMany({ where: { carrierId: professionalId } });
      await prisma.rateCard.create({
        data: {
          carrierId: professionalId,
          zone: 'LOCAL',
          serviceType: 'SURFACE',
          baseWeightKg: '0.250',
          baseRateInr: '28.00',
          addlSlabRateInr: '10.00',
          fuelSurchargePct: '5.00',
          eddMinDays: 1,
          eddMaxDays: 2,
        },
      });
      await prisma.carrier.update({
        where: { id: professionalId },
        data: { integrationMode: 'RATE_CARD' },
      });
      await invalidateActiveCarriersCache();

      const res = await request(app).post('/api/v1/rates/compare').send({
        originPincode: '324005',
        destinationPincode: '324001', // LOCAL zone
        weightKg: 0.5,
        paymentMode: 'COD',
        declaredValueInr: 1200, // codAmountInr defaults to 1200
        shipmentType: 'PARCEL',
      });

      expect(res.status).toBe(200);
      const body = res.body as RateCompareResponseDto;
      const prof = body.options.find((o) => o.carrierCode === 'PROFESSIONAL');
      expect(prof).toBeDefined();
      expect(prof!.source).toBe('RATE_CARD');
      expect(prof!.baseFreightInr).toBe(38); // 28 + 1 slab * 10
      expect(prof!.codFeeInr).toBeGreaterThan(0);

      // INTL (FEDEX) should be skipped for COD
      expect(body.skippedCarriers).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            carrierCode: 'FEDEX',
            reason: expect.stringContaining('COD'),
          }),
        ]),
      );
    });

    it('returns 400 on invalid inputs, 401 on invalid/expired Bearer token, and 429 on rate limit', async () => {
      const badPin = await request(app).post('/api/v1/rates/compare').send({
        destinationPincode: '1234',
        weightKg: 1,
        paymentMode: 'PREPAID',
        declaredValueInr: 500,
        shipmentType: 'PARCEL',
      });
      expect(badPin.status).toBe(400);

      const partialDims = await request(app).post('/api/v1/rates/compare').send({
        destinationPincode: '400001',
        weightKg: 1,
        lengthCm: 10,
        paymentMode: 'PREPAID',
        declaredValueInr: 500,
        shipmentType: 'PARCEL',
      });
      expect(partialDims.status).toBe(400);

      const codOnPrepaid = await request(app).post('/api/v1/rates/compare').send({
        destinationPincode: '400001',
        weightKg: 1,
        paymentMode: 'PREPAID',
        declaredValueInr: 500,
        codAmountInr: 500,
        shipmentType: 'PARCEL',
      });
      expect(codOnPrepaid.status).toBe(400);

      // Expired Bearer token must fail with 401 rather than silently falling back to Guest
      const expiredToken = jwt.sign(
        { sub: '00000000-0000-4000-8000-000000000001', role: 'VENDOR', type: 'access' },
        env.jwtSecret,
        { expiresIn: -10 },
      );
      const expiredRes = await request(app)
        .post('/api/v1/rates/compare')
        .set('Authorization', `Bearer ${expiredToken}`)
        .send({
          destinationPincode: '400001',
          weightKg: 1,
          paymentMode: 'PREPAID',
          declaredValueInr: 500,
          shipmentType: 'PARCEL',
        });
      expect(expiredRes.status).toBe(401);

      // Rate limiter 429 check
      ratesRateLimiter.configure({ windowMs: 60_000, maxRequests: 2 });
      const validPayload = {
        destinationPincode: '400001',
        weightKg: 1,
        paymentMode: 'PREPAID',
        declaredValueInr: 500,
        shipmentType: 'PARCEL',
      };
      expect((await request(app).post('/api/v1/rates/compare').send(validPayload)).status).toBe(200);
      expect((await request(app).post('/api/v1/rates/compare').send(validPayload)).status).toBe(200);
      const limited = await request(app).post('/api/v1/rates/compare').send(validPayload);
      expect(limited.status).toBe(429);
      expect(limited.headers['retry-after']).toBeDefined();
    });

    it('pre-filters ineligible carriers before adapter calls, computes surcharges/FOV in paise, and invalidates Redis config cache on PUT', async () => {
      // 1. Pre-filter: FEDEX (no OTP POD) and PROFESSIONAL (no fragile/critical/FOV/OTP) must NEVER have getRates() called
      const spyRegistry = new CarrierRegistry();
      const fedexGetRatesSpy = vi.fn();
      const fedexCheckSpy = vi.fn();
      const dtdcBase = new MockCarrierAdapter({
        carrierCode: 'DTDC',
        segment: 'PARCEL',
        rules: { volumetricDivisor: 5000, minWeightKg: 0.5, weightSlabKg: 0.5 },
      });

      const fedexBase = new MockCarrierAdapter({
        carrierCode: 'FEDEX',
        segment: 'INTL',
        rules: { volumetricDivisor: 5000, minWeightKg: 0.5, weightSlabKg: 0.5 },
      });

      spyRegistry.register({
        carrierCode: 'FEDEX',
        checkServiceability: fedexCheckSpy,
        getRates: fedexGetRatesSpy,
        createShipment: (p) => fedexBase.createShipment(p),
        trackShipment: (awb) => fedexBase.trackShipment(awb),
        schedulePickup: (m, a) => fedexBase.schedulePickup(m, a),
        cancelShipment: (awb) => fedexBase.cancelShipment(awb),
        createReversePickup: (p) => fedexBase.createReversePickup(p),
        parseWebhook: (h, r) => fedexBase.parseWebhook(h, r),
      });
      spyRegistry.register(dtdcBase);

      const preFiltered = await compareRates(
        {
          originPincode: '324005',
          destinationPincode: '400001',
          weightKg: 2,
          paymentMode: 'PREPAID',
          declaredValueInr: 12000,
          shipmentType: 'PARCEL',
          isFragile: true,
          isCritical: true,
          deliveryVerificationMode: 'OTP_VERIFIED',
          insuranceOpted: true,
        },
        { registry: spyRegistry },
      );

      expect(fedexCheckSpy).not.toHaveBeenCalled();
      expect(fedexGetRatesSpy).not.toHaveBeenCalled();

      // Eligible options contain DTDC / BLUEDART / DELHIVERY (support Critical + OTP POD + FOV + Fragile)
      expect(preFiltered.options.some((o) => o.carrierCode === 'DTDC')).toBe(true);
      expect(preFiltered.options.some((o) => o.carrierCode === 'FEDEX')).toBe(false);

      // Deduplicated ineligibleCarriers: 1 entry per ineligible carrier
      const ineligible = preFiltered.ineligibleCarriers ?? [];
      const fedexEntry = ineligible.find((c) => c.carrierCode === 'FEDEX');
      const profEntry = ineligible.find((c) => c.carrierCode === 'PROFESSIONAL');
      expect(fedexEntry).toBeDefined();
      expect(fedexEntry!.missingCapabilities.some((g) => g.code === 'OTP_POD_UNSUPPORTED')).toBe(true);
      expect(profEntry).toBeDefined();
      expect(ineligible.filter((c) => c.carrierCode === 'DTDC')).toHaveLength(0);
      expect(ineligible.filter((c) => c.carrierCode === 'FEDEX')).toHaveLength(1);

      // 2. Integer-paise surcharges & FOV math check
      const surchargeBreakdown = computeDynamicCarrierPricing(
        { baseFreightInr: 100, fuelSurchargeInr: 10 },
        {
          volumetricDivisor: 5000,
          minWeightKg: '0.5',
          weightSlabKg: '0.5',
          markupType: 'PCT',
          retailMarkup: '10.00',
          vendorMarkup: '10.00',
          hubHandlingFee: '15.00',
          codFeePct: '2.00',
          codFeeMin: '30.00',
          fuelSurchargePct: '0.00',
          docketFeeInr: '20.00',
          odaSurchargeInr: '150.00',
          oversizeThresholdCm: 120,
          oversizeFeeInr: '200.00',
          fragileHandlingFeeInr: '50.00',
          criticalSecurityFeeInr: '150.00',
          otpPodFeeInr: '15.00',
          insuranceAvailable: true,
          insuranceRatePct: '1.00',
          insuranceMinFeeInr: '50.00',
          maxInsuredValueInr: '100000.00',
          liabilityCapInr: '1500.00',
          supportsFragile: true,
          supportsCriticalCargo: true,
          supportsOtpPod: true,
          supportsSignaturePhotoPod: true,
          supportsMultiPiece: true,
          supportsOda: true,
          supportsOversize: true,
          maxWeightKg: '50.00',
        } as unknown as CarrierConfig,
        {
          userRole: 'RETAIL_CUSTOMER',
          paymentMode: 'PREPAID',
          codAmountInr: 0,
          gstRatePct: 18,
          declaredValueInr: 10000,
          dimensionsCm: { length: 130, width: 20, height: 20 },
          isFragile: true,
          isCritical: true,
          isOdaPincode: true,
          deliveryVerificationMode: 'OTP_VERIFIED',
          insuranceOpted: true,
        },
      );
      // docket=20, oda=150, oversize=200 -> carrierCost = 110 + 370 = 480
      // handlingSecurity = 50 + 150 + 15 = 215; insurance = max(50, 1% of 10000 = 100) = 100
      // markup = 10% of 110 = 11; hubHandling = 15
      // subtotal = 480 + 215 + 100 + 15 + 11 = 821; gst 18% = 147.78; final = 968.78
      expect(surchargeBreakdown.docketFeeInr).toBe(20);
      expect(surchargeBreakdown.odaFeeInr).toBe(150);
      expect(surchargeBreakdown.oversizeFeeInr).toBe(200);
      expect(surchargeBreakdown.handlingSecurityFeeInr).toBe(215);
      expect(surchargeBreakdown.insuranceFeeInr).toBe(100);
      expect(surchargeBreakdown.effectiveCoverageCapInr).toBe(10000);
      expect(surchargeBreakdown.subtotalInr).toBe(821);
      expect(surchargeBreakdown.gstInr).toBe(147.78);
      expect(surchargeBreakdown.finalPriceInr).toBe(968.78);

      expect(
        evaluateCarrierCapabilities(
          {
            supportsFragile: true,
            supportsCriticalCargo: false,
            supportsOtpPod: false,
            supportsSignaturePhotoPod: true,
            supportsMultiPiece: false,
            supportsOda: true,
            supportsOversize: false,
            oversizeThresholdCm: 100,
            maxWeightKg: '10.00',
            insuranceAvailable: false,
            maxInsuredValueInr: '0.00',
          } as unknown as CarrierConfig,
          { weightKg: 12, lengthCm: 110, declaredValueInr: 1000, pieceCount: 2, isCritical: true },
        ).map((g) => g.code),
      ).toEqual([
        'CRITICAL_UNSUPPORTED',
        'MULTI_PIECE_UNSUPPORTED',
        'OVERSIZE_UNSUPPORTED',
        'MAX_WEIGHT_EXCEEDED',
      ]);

      // 3. Redis config cache population & invalidation on PUT /api/v1/admin/carriers/:id/config
      const prime = await request(app).post('/api/v1/rates/compare').send({
        destinationPincode: '400001',
        weightKg: 1,
        paymentMode: 'PREPAID',
        declaredValueInr: 500,
        shipmentType: 'PARCEL',
      });
      expect(prime.status).toBe(200);

      const putRes = await request(app)
        .put(`/api/v1/admin/carriers/${dtdcId}/config`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ docketFeeInr: 45 });
      expect(putRes.status).toBe(200);

      const afterPut = await request(app).post('/api/v1/rates/compare').send({
        destinationPincode: '400001',
        weightKg: 1,
        paymentMode: 'PREPAID',
        declaredValueInr: 500,
        shipmentType: 'PARCEL',
      });
      const updatedDtdc = (afterPut.body as RateCompareResponseDto).options.find(
        (o) => o.carrierCode === 'DTDC',
      )!;
      expect(updatedDtdc.docketFeeInr).toBe(45);
    });
  });
});
