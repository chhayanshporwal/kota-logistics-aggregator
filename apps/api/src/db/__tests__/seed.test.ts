import bcrypt from 'bcryptjs';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../prisma';
import {
  CARRIER_PRESETS,
  DEV_ACCOUNTS,
  SAMPLE_VENDOR_BANK_ACCOUNT,
  seedDatabase,
} from '../seedData';
import { decrypt, generateEncryptionKey } from '../../utils/crypto';

describe('Database Seeder', () => {
  const encryptionKey = process.env.ENCRYPTION_KEY || generateEncryptionKey();
  let customizedCodes = new Set<string>();

  beforeAll(async () => {
    const preExisting = await prisma.carrier.findMany({
      where: { isPresetDefault: false },
      select: { code: true },
    });
    customizedCodes = new Set(preExisting.map((c) => c.code));
    await seedDatabase(prisma, encryptionKey);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('defines all 14 verified carriers from SRS Section 4', () => {
    expect(CARRIER_PRESETS).toHaveLength(14);
    const codes = CARRIER_PRESETS.map((c) => c.code);
    expect(codes).toEqual([
      'DTDC',
      'BLUEDART',
      'DELHIVERY',
      'FEDEX',
      'TRACKON',
      'SHADOWFAX',
      'XPRESSBEES',
      'ECOM_EXPRESS',
      'GATI',
      'SAFEXPRESS',
      'PROFESSIONAL',
      'VRL',
      'TCI_XPS',
      'RIVIGO',
    ]);
  });

  it('persists all 14 carriers with exact SRS preset configs and isPresetDefault = true', async () => {
    const carriers = await prisma.carrier.findMany({
      include: { config: true },
    });
    expect(carriers).toHaveLength(14);

    for (const preset of CARRIER_PRESETS) {
      const dbCarrier = carriers.find((c) => c.code === preset.code);
      expect(dbCarrier, `Missing carrier ${preset.code}`).toBeDefined();
      expect(dbCarrier!.name).toBe(preset.name);
      expect(dbCarrier!.segment).toBe(preset.segment);

      const cfg = dbCarrier!.config;
      expect(cfg, `Missing config for ${preset.code}`).toBeDefined();

      // Only assert unmodified preset values on carriers that were not customized before test run
      if (!customizedCodes.has(preset.code)) {
        expect(dbCarrier!.integrationMode).toBe(preset.integrationMode);
        expect(dbCarrier!.isActive).toBe(true);
        expect(dbCarrier!.isPresetDefault).toBe(true);
        expect(cfg!.volumetricDivisor).toBe(preset.volumetricDivisor);
        expect(cfg!.minWeightKg.toFixed(3)).toBe(preset.minWeightKg);
        expect(cfg!.weightSlabKg.toFixed(3)).toBe(preset.weightSlabKg);
        expect(cfg!.carrierRemitDays).toBe(preset.carrierRemitDays);
        expect(cfg!.rtoChargePct.toFixed(2)).toBe(preset.rtoChargePct);
        expect(cfg!.liabilityCapInr.toFixed(2)).toBe(preset.liabilityCapInr);
        expect(Number(cfg!.retailMarkup)).toBeGreaterThan(0);
        expect(Number(cfg!.vendorMarkup)).toBeGreaterThan(0);
        expect(Number(cfg!.hubHandlingFee)).toBeGreaterThan(0);
        expect(Number(cfg!.codFeePct)).toBeGreaterThan(0);
        expect(Number(cfg!.codFeeMin)).toBeGreaterThan(0);
        expect(cfg!.vendorPayoutDays).toBeGreaterThan(0);
        expect(cfg!.claimWindowDays).toBeGreaterThan(0);
        expect(cfg!.disputeWindowHrs).toBeGreaterThan(0);
      }
    }
  });

  it('seeds all 4 dev accounts with valid bcrypt hashes, 2 wallets, and encrypted vendor bank account', async () => {
    for (const acct of DEV_ACCOUNTS) {
      const user = await prisma.user.findUnique({
        where: { email: acct.email },
        include: { wallet: true, vendorProfile: true },
      });
      expect(user, `Missing user ${acct.email}`).toBeDefined();
      expect(user!.role).toBe(acct.role);
      expect(user!.kycStatus).toBe(acct.kycStatus);
      expect(await bcrypt.compare(acct.password, user!.passwordHash)).toBe(true);

      if (acct.role === 'RETAIL_CUSTOMER' || acct.role === 'VENDOR') {
        expect(user!.wallet).toBeDefined();
      }
      if (acct.role === 'VENDOR') {
        expect(user!.vendorProfile).toBeDefined();
        expect(user!.vendorProfile!.verifiedBy).toBeTruthy();
        expect(decrypt(user!.vendorProfile!.bankAccountEnc, encryptionKey)).toBe(
          SAMPLE_VENDOR_BANK_ACCOUNT,
        );
      }
    }
  });

  it('is idempotent on consecutive runs and does not overwrite custom configs (isPresetDefault = false)', async () => {
    // Run seed a second time — no duplicates or errors
    await seedDatabase(prisma, encryptionKey);
    expect(await prisma.carrier.count()).toBe(14);
    expect(await prisma.carrierConfig.count()).toBe(14);
    expect(
      await prisma.user.count({
        where: { email: { in: DEV_ACCOUNTS.map((a) => a.email) } },
      }),
    ).toBe(4);

    // Simulate admin customizing DTDC (isPresetDefault = false)
    const dtdc = await prisma.carrier.findUniqueOrThrow({ where: { code: 'DTDC' } });
    await prisma.carrier.update({
      where: { id: dtdc.id },
      data: { isPresetDefault: false },
    });
    await prisma.carrierConfig.update({
      where: { carrierId: dtdc.id },
      data: { retailMarkup: '22.50' },
    });

    try {
      await seedDatabase(prisma, encryptionKey);
      const after = await prisma.carrier.findUniqueOrThrow({
        where: { id: dtdc.id },
        include: { config: true },
      });
      expect(after.isPresetDefault).toBe(false);
      expect(after.config!.retailMarkup.toFixed(2)).toBe('22.50');
    } finally {
      // Restore preset state so local dev DB remains clean
      await prisma.carrier.update({
        where: { id: dtdc.id },
        data: { isPresetDefault: true },
      });
      await seedDatabase(prisma, encryptionKey);
    }
  });

  it('has gst_invoice_seq PostgreSQL sequence provisioned by M4 migration', async () => {
    const rows = await prisma.$queryRaw<Array<{ relname: string }>>`
      SELECT relname FROM pg_class WHERE relkind = 'S' AND relname = 'gst_invoice_seq'
    `;
    expect(rows).toHaveLength(1);
    expect(rows[0].relname).toBe('gst_invoice_seq');
  });
});
