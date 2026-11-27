import { describe, it, expect, afterAll } from 'vitest';
import { CANONICAL_STATUSES, type ICarrierAdapter } from '@mca/shared';
import { prisma } from '../../db/prisma';
import { CARRIER_PRESETS } from '../../db/seedData';
import { env } from '../../config/env';
import {
  CarrierRegistry,
  createPresetMockRegistry,
  loadCarrierRegistryFromDb,
} from '../carrier.registry';
import {
  MockCarrierAdapter,
  mapCarrierStatusToCanonical,
  signMockWebhookPayload,
} from '../adapters/mock.adapter';
import {
  calculateRateCardPrice,
  computeChargeableWeight,
  parseRateCardCsv,
  replaceCarrierRateCards,
  resolveZone,
} from '../rateCard.service';

describe('CarrierRegistry', () => {
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('resolves all 14 seeded carriers and throws for unknown codes', () => {
    const registry = createPresetMockRegistry();
    expect(registry.listCodes()).toHaveLength(14);
    for (const preset of CARRIER_PRESETS) {
      expect(registry.has(preset.code)).toBe(true);
      expect(registry.get(preset.code).carrierCode).toBe(preset.code);
    }
    expect(() => registry.get('UNKNOWN_CARRIER')).toThrow('No adapter registered');
  });

  it('supports registering a 15th+ carrier plugin dynamically at runtime', async () => {
    const registry = new CarrierRegistry();
    const indiaPostAdapter: ICarrierAdapter = new MockCarrierAdapter({
      carrierCode: 'INDIA_POST',
      segment: 'PARCEL',
      rules: { volumetricDivisor: 5000, minWeightKg: 0.5, weightSlabKg: 0.5 },
    });

    registry.register(indiaPostAdapter);
    expect(registry.has('india_post')).toBe(true);
    const quotes = await registry.get('INDIA_POST').getRates({
      originPin: '324005',
      destPin: '302001',
      deadWeightKg: 0.5,
      paymentMode: 'PREPAID',
      declaredValueInr: 500,
      shipmentType: 'PARCEL',
    });
    expect(quotes[0].carrierCode).toBe('INDIA_POST');
  });

  it('loads active carrier configs dynamically from PostgreSQL', async () => {
    const registry = await loadCarrierRegistryFromDb(prisma);
    expect(registry.listCodes()).toHaveLength(14);
    expect(registry.has('DELHIVERY')).toBe(true);
  });
});

describe('MockCarrierAdapter & Env', () => {
  const registry = createPresetMockRegistry();

  it('reads MOCK_MODE from env (defaulting true)', () => {
    const prev = process.env.MOCK_MODE;
    try {
      delete process.env.MOCK_MODE;
      expect(env.mockMode).toBe(true);
      process.env.MOCK_MODE = 'false';
      expect(env.mockMode).toBe(false);
      process.env.MOCK_MODE = 'true';
      expect(env.mockMode).toBe(true);
    } finally {
      if (prev === undefined) delete process.env.MOCK_MODE;
      else process.env.MOCK_MODE = prev;
    }
  });

  it('produces 100% deterministic quotes, AWBs, pickups, and tracking across PARCEL, B2B, and INTL', async () => {
    const dtdc = registry.get('DTDC'); // PARCEL
    const vrl = registry.get('VRL'); // B2B
    const fedex = registry.get('FEDEX'); // INTL

    const req = {
      originPin: '324005',
      destPin: '400001',
      deadWeightKg: 2.3,
      dimensionsCm: { length: 30, width: 20, height: 15 },
      paymentMode: 'PREPAID' as const,
      declaredValueInr: 2500,
      shipmentType: 'PARCEL' as const,
    };

    const q1 = await dtdc.getRates(req);
    const q2 = await dtdc.getRates(req);
    expect(q1).toEqual(q2);
    expect(q1.map((q) => q.serviceType)).toEqual(['SURFACE', 'AIR']);

    const vrlQuotes = await vrl.getRates({ ...req, shipmentType: 'B2B_FREIGHT' });
    expect(vrlQuotes).toHaveLength(1);
    expect(vrlQuotes[0].serviceType).toBe('SURFACE');
    expect(vrlQuotes[0].chargeableWeightKg).toBe(10); // VRL minWeightKg = 10

    const fedexCod = await fedex.checkServiceability('324005', '400001', 'COD');
    expect(fedexCod.serviceable).toBe(false);
    expect(fedexCod.codAvailable).toBe(false);

    const fedexPrepaid = await fedex.checkServiceability('324005', '400001', 'PREPAID');
    expect(fedexPrepaid.serviceable).toBe(true);

    const bookingPayload = {
      orderNumber: 'ORD-KOTA-1001',
      fulfillmentMode: 'HUB_DROP' as const,
      paymentMode: 'PREPAID' as const,
      declaredValueInr: 1200,
      weightKg: 1.0,
      serviceType: 'SURFACE' as const,
      origin: {
        name: 'Sender',
        phone: '9876543210',
        line1: 'Vigyan Nagar',
        city: 'Kota',
        state: 'Rajasthan',
        pincode: '324005',
      },
      destination: {
        name: 'Receiver',
        phone: '9876543211',
        line1: 'Andheri West',
        city: 'Mumbai',
        state: 'Maharashtra',
        pincode: '400053',
      },
    };

    const ship1 = await dtdc.createShipment(bookingPayload);
    const ship2 = await dtdc.createShipment(bookingPayload);
    expect(ship1).toEqual(ship2);
    expect(ship1.awbNumber).toMatch(/^DTDC-\d{10}$/);

    const rev = await dtdc.createReversePickup({
      parentOrderNumber: 'ORD-KOTA-1001',
      parentAwbNumber: ship1.awbNumber,
      weightKg: 1.0,
      declaredValueInr: 1200,
      pickupFrom: bookingPayload.destination,
      returnTo: bookingPayload.origin,
    });
    expect(rev.awbNumber).toMatch(/^REV-DTDC-\d{10}$/);

    const pickup = await dtdc.schedulePickup('MAN-001', [ship1.awbNumber]);
    expect(pickup.success).toBe(true);

    const trackEvents = await dtdc.trackShipment(ship1.awbNumber);
    expect(trackEvents.length).toBeGreaterThanOrEqual(3);
    for (const ev of trackEvents) {
      expect(CANONICAL_STATUSES).toContain(ev.canonicalStatus);
    }

    const cancel = await dtdc.cancelShipment(ship1.awbNumber);
    expect(cancel.success).toBe(true);
  });

  it('verifies HMAC webhook signatures and maps proprietary statuses strictly into the 15 canonical states', async () => {
    const adapter = registry.get('DELHIVERY');
    const payload = {
      awb: 'DELHIVERY-1234567890',
      status: 'DLV',
      location: 'Mumbai Hub',
      remarks: 'Delivered to consignee',
      timestamp: '2026-01-02T14:30:00.000Z',
    };
    const sig = signMockWebhookPayload(payload);

    const event = await adapter.parseWebhook({ 'x-carrier-signature': sig }, payload);
    expect(event.canonicalStatus).toBe('DELIVERED');
    expect(event.awbNumber).toBe(payload.awb);
    expect(event.rawCarrierStatus).toBe('DLV');

    // Missing / invalid / tampered signature rejections
    await expect(adapter.parseWebhook({}, payload)).rejects.toThrow('Missing webhook signature');
    await expect(
      adapter.parseWebhook({ 'x-carrier-signature': '0'.repeat(sig.length) }, payload),
    ).rejects.toThrow('Invalid webhook signature');
    await expect(
      adapter.parseWebhook({ 'x-carrier-signature': sig }, { ...payload, status: 'OFD' }),
    ).rejects.toThrow('Invalid webhook signature');

    // Canonical mapping coverage
    expect(mapCarrierStatusToCanonical('ORDER_CREATED')).toBe('BOOKED');
    expect(mapCarrierStatusToCanonical('OFD')).toBe('OUT_FOR_DELIVERY');
    expect(mapCarrierStatusToCanonical('UNDELIVERED')).toBe('NDR_OPEN');
    expect(mapCarrierStatusToCanonical('RTO_IT')).toBe('RTO_IN_TRANSIT');
    expect(mapCarrierStatusToCanonical('RTO_DELIVERED')).toBe('RTO_DELIVERED_TO_VENDOR');
    expect(() => mapCarrierStatusToCanonical('UNKNOWN_WEIRD_STATUS')).toThrow();
  });
});

describe('Zone Resolver, Chargeable Weight & Rate-Card Calculator', () => {
  it('resolves Indian pincodes into LOCAL, ZONAL, METRO, SPECIAL, and ROI', () => {
    expect(resolveZone('324005', '324001')).toBe('LOCAL');
    expect(resolveZone('324005', '302001')).toBe('ZONAL'); // Kota -> Jaipur
    expect(resolveZone('324005', '400001')).toBe('METRO'); // Kota -> Mumbai
    expect(resolveZone('324005', '110001')).toBe('METRO'); // Kota -> Delhi
    expect(resolveZone('324005', '781001')).toBe('SPECIAL'); // Kota -> Guwahati
    expect(resolveZone('324005', '190001')).toBe('SPECIAL'); // Kota -> Srinagar
    expect(resolveZone('324005', '452001')).toBe('ROI'); // Kota -> Indore
    expect(() => resolveZone('32405', '400001')).toThrow();
  });

  it('computes chargeable weight using dynamic carrier rules without float drift', () => {
    const parcelRules = { volumetricDivisor: 5000, minWeightKg: 0.5, weightSlabKg: 0.5 };
    expect(computeChargeableWeight(0.2, undefined, parcelRules)).toBe(0.5);
    expect(computeChargeableWeight(0.5, undefined, parcelRules)).toBe(0.5);
    expect(computeChargeableWeight(0.501, undefined, parcelRules)).toBe(1.0);
    // Volumetric overrides dead weight: 30*20*15 / 5000 = 1.8 -> 2.0 kg
    expect(computeChargeableWeight(1.0, { length: 30, width: 20, height: 15 }, parcelRules)).toBe(2.0);
    // Exact boundary: 25*20*10 / 5000 = 1.0 kg exact
    expect(computeChargeableWeight(0.5, { length: 25, width: 20, height: 10 }, parcelRules)).toBe(1.0);

    // B2B VRL rules (divisor 4500, min 10kg, slab 5kg)
    const vrlRules = { volumetricDivisor: 4500, minWeightKg: 10, weightSlabKg: 5 };
    expect(computeChargeableWeight(4.0, undefined, vrlRules)).toBe(10);
    expect(computeChargeableWeight(12.0, undefined, vrlRules)).toBe(15);

    // IEEE-754 float drift test: 0.1 + 0.2 = 0.30000000000000004
    const smallSlab = { volumetricDivisor: 5000, minWeightKg: 0.1, weightSlabKg: 0.1 };
    expect(computeChargeableWeight(0.1 + 0.2, undefined, smallSlab)).toBe(0.3);
  });

  it('calculates base freight, additional slabs, and fuel surcharge in exact paise', () => {
    const breakdown = calculateRateCardPrice(
      {
        baseWeightKg: 0.5,
        baseRateInr: 45,
        addlSlabRateInr: 22,
        fuelSurchargePct: 10,
      },
      1.5,
      0.5,
    );
    // 0.5 base (45) + 2 addl 0.5kg slabs (44) = 89; 10% fuel = 8.90; total = 97.90
    expect(breakdown).toEqual({
      baseFreightInr: 89,
      fuelSurchargeInr: 8.9,
      totalCarrierCostInr: 97.9,
    });
  });
});

describe('CSV Rate-Card Parser & Transactional Replacement', () => {
  it('parses valid CSV rate-card rows accurately', () => {
    const csv = [
      'zone,service_type,base_weight_kg,base_rate_inr,addl_slab_rate_inr,fuel_surcharge_pct,edd_min_days,edd_max_days',
      'LOCAL,SURFACE,0.5,35,15,10,1,2',
      'METRO,AIR,0.5,65,30,12.5,2,3',
    ].join('\n');

    const result = parseRateCardCsv(csv);
    expect(result.errors).toEqual([]);
    expect(result.validRows).toEqual([
      {
        zone: 'LOCAL',
        serviceType: 'SURFACE',
        baseWeightKg: 0.5,
        baseRateInr: 35,
        addlSlabRateInr: 15,
        fuelSurchargePct: 10,
        eddMinDays: 1,
        eddMaxDays: 2,
      },
      {
        zone: 'METRO',
        serviceType: 'AIR',
        baseWeightKg: 0.5,
        baseRateInr: 65,
        addlSlabRateInr: 30,
        fuelSurchargePct: 12.5,
        eddMinDays: 2,
        eddMaxDays: 3,
      },
    ]);
  });

  it('returns structured row-level errors for invalid CSV rows', () => {
    const csv = [
      'zone,service_type,base_weight_kg,base_rate_inr,addl_slab_rate_inr,fuel_surcharge_pct,edd_min_days,edd_max_days',
      'INVALID_ZONE,SURFACE,0.5,35,15,10,1,2',
      'METRO,AIR,0.5,-10,30,10,4,2',
    ].join('\n');

    const result = parseRateCardCsv(csv);
    expect(result.validRows).toHaveLength(0);
    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ row: 2, field: 'zone' }),
        expect.objectContaining({ row: 3, field: 'base_rate_inr' }),
        expect.objectContaining({ row: 3, field: 'edd_min_days' }),
      ]),
    );
  });

  it('replaces carrier rate cards transactionally in PostgreSQL', async () => {
    const trackon = await prisma.carrier.findUniqueOrThrow({ where: { code: 'TRACKON' } });
    try {
      const inserted = await replaceCarrierRateCards(trackon.id, [
        {
          zone: 'LOCAL',
          serviceType: 'SURFACE',
          baseWeightKg: 0.5,
          baseRateInr: 35,
          addlSlabRateInr: 15,
          fuelSurchargePct: 10,
          eddMinDays: 1,
          eddMaxDays: 2,
        },
      ]);
      expect(inserted).toBe(1);
      const count = await prisma.rateCard.count({ where: { carrierId: trackon.id } });
      expect(count).toBe(1);
    } finally {
      await prisma.rateCard.deleteMany({ where: { carrierId: trackon.id } });
    }
  });
});
