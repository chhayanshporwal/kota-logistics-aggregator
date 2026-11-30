import { randomBytes } from 'crypto';
import { promises as fs } from 'fs';
import path from 'path';
import { env } from '../config/env';
import { prisma } from './prisma';
import { seedDatabase } from './seedData';
import { closeRedisConnections, createManagedRedisClient } from '../queues/redis';
import { encrypt } from '../utils/crypto';

const LOCAL_DB_HOSTS = new Set(['localhost', '127.0.0.1', '::1', 'postgres', 'db']);

const BASE_DEMO_EMAILS = [
  'admin@mca-kota.in',
  'staff@mca-kota.in',
  'vendor@mca-kota.in',
  'customer@mca-kota.in',
  'walkin@mca-kota.in',
];

const ALLEN_PICKUP_ADDRESS = {
  name: 'Allen Career Institute Dispatch',
  phone: '9829012345',
  line1: 'Sankalp Building, CP-6, Indra Vihar',
  city: 'Kota',
  state: 'Rajasthan',
  pincode: '324005',
};

function assertSafeLocalEnvironment(): void {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to run demo:reset when NODE_ENV=production');
  }

  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !dbUrl.trim()) {
    throw new Error('DATABASE_URL environment variable is missing');
  }

  let parsed: URL;
  try {
    parsed = new URL(dbUrl);
  } catch {
    throw new Error('DATABASE_URL is not a valid URL');
  }

  const host = parsed.hostname.toLowerCase();
  if (!LOCAL_DB_HOSTS.has(host)) {
    throw new Error(
      `Refusing to run demo:reset against non-local database host "${parsed.hostname}"`,
    );
  }
}

async function cleanUploadedArtifacts(dirPath: string): Promise<number> {
  let deleted = 0;
  let entries;
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch {
    return 0;
  }

  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      deleted += await cleanUploadedArtifacts(fullPath);
    } else if (entry.isFile() && entry.name !== '.gitkeep') {
      await fs.unlink(fullPath).catch(() => {});
      deleted += 1;
    }
  }
  return deleted;
}

async function flushRedisBestEffort(): Promise<boolean> {
  const client = createManagedRedisClient({
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    lazyConnect: true,
    connectTimeout: 1000,
  });

  try {
    await client.connect();
    await client.flushdb();
    return true;
  } catch {
    return false;
  } finally {
    await closeRedisConnections();
  }
}

export async function runDemoReset(): Promise<void> {
  assertSafeLocalEnvironment();

  await prisma.$transaction(async (tx) => {
    await tx.webhookDeliveryLog.deleteMany({});
    await tx.partnerPaymentSplit.deleteMany({});
    await tx.carrierSettlementBatch.deleteMany({});
    await tx.partnerCheckoutSession.deleteMany({});
    await tx.vendorWebhookConfig.deleteMany({});
    await tx.vendorApiKey.deleteMany({});
    await tx.bulkBookingRow.deleteMany({});
    await tx.bulkBookingJob.deleteMany({});
    await tx.shipmentClaim.deleteMany({});
    await tx.gstInvoice.deleteMany({});
    await tx.weightDiscrepancy.deleteMany({});
    await tx.manifestShipment.deleteMany({});
    await tx.hubManifest.deleteMany({});
    await tx.ndrCase.deleteMany({});
    await tx.trackingEvent.deleteMany({});
    await tx.shipment.deleteMany({});
    await tx.codRemittance.deleteMany({});
    await tx.walletLedger.deleteMany({});
    await tx.notification.deleteMany({});
    await tx.auditLog.deleteMany({});

    // Remove any synthetic test/manual users outside the 5 base demo accounts
    await tx.vendorProfile.deleteMany({
      where: { user: { email: { notIn: BASE_DEMO_EMAILS } } },
    });
    await tx.wallet.deleteMany({
      where: { user: { email: { notIn: BASE_DEMO_EMAILS } } },
    });
    await tx.user.deleteMany({
      where: { email: { notIn: BASE_DEMO_EMAILS } },
    });
  });

  // Ensure all 14 carriers, configs, rate cards, and base demo accounts exist cleanly
  await seedDatabase(prisma, env.encryptionKey);

  // Reset base demo accounts & wallets cleanly and apply Allen Career Institute branding
  const [vendorUser, customerUser, walkinUser] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { email: 'vendor@mca-kota.in' } }),
    prisma.user.findUniqueOrThrow({ where: { email: 'customer@mca-kota.in' } }),
    prisma.user.findUniqueOrThrow({ where: { email: 'walkin@mca-kota.in' } }),
  ]);

  await Promise.all([
    prisma.wallet.update({
      where: { userId: vendorUser.id },
      data: { balanceInr: '10000.00', holdAmountInr: '0.00', creditLimitInr: '5000.00' },
    }),
    prisma.wallet.update({
      where: { userId: customerUser.id },
      data: { balanceInr: '1000.00', holdAmountInr: '0.00', creditLimitInr: '0.00' },
    }),
    prisma.wallet.update({
      where: { userId: walkinUser.id },
      data: { balanceInr: '0.00', holdAmountInr: '0.00', creditLimitInr: '0.00' },
    }),
    prisma.user.update({
      where: { id: vendorUser.id },
      data: { name: 'Allen Dispatch Desk' },
    }),
    prisma.vendorProfile.update({
      where: { userId: vendorUser.id },
      data: {
        businessName: 'Allen Career Institute',
        pgLinkedAccountId: 'acc_allen_kota_01',
        pickupAddressJson: {
          ...ALLEN_PICKUP_ADDRESS,
          stateCode: '08',
        },
      },
    }),
  ]);

  const initialSecret = `whsec_${randomBytes(20).toString('hex')}`;
  await prisma.vendorWebhookConfig.upsert({
    where: { vendorUserId: vendorUser.id },
    create: {
      vendorUserId: vendorUser.id,
      webhookUrl: '',
      signingSecretEnc: encrypt(initialSecret, env.encryptionKey),
      isActive: false,
      defaultPickupAddressJson: ALLEN_PICKUP_ADDRESS,
    },
    update: {
      webhookUrl: '',
      signingSecretEnc: encrypt(initialSecret, env.encryptionKey),
      isActive: false,
      defaultPickupAddressJson: ALLEN_PICKUP_ADDRESS,
    },
  });

  const [redisFlushed, deletedFiles] = await Promise.all([
    flushRedisBestEffort(),
    cleanUploadedArtifacts(env.storageLocalPath),
  ]);

  console.log(
    `[demo:reset] Database reset & branded for Allen Career Institute (vendor@mca-kota.in). ` +
      `Redis FLUSHDB: ${redisFlushed ? 'ok' : 'skipped'}, uploaded files removed: ${deletedFiles}.`,
  );
}

if (require.main === module) {
  runDemoReset()
    .catch((err) => {
      console.error('[demo:reset] Failed:', err instanceof Error ? err.message : err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
