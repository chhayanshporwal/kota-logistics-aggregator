import { randomBytes } from 'crypto';
import type {
  AddressInfo,
  CheckoutPaymentFlow,
  CheckoutSessionCreatedDto,
  VendorApiKeyDto,
  VendorIntegrationsOverviewDto,
  WebhookDeliveryLogDto,
} from '@mca/shared';
import { z } from 'zod';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { hashApiKey } from '../middleware/partnerAuth';
import { decrypt, encrypt } from '../utils/crypto';
import { assertAllowedOriginPincode } from '../utils/originGuard';
import { createPartnerCheckoutSession } from './partnerCheckout.service';
import { addressSchema } from './shipment.service';

export class VendorIntegrationError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'VendorIntegrationError';
  }
}

export const createApiKeySchema = z.object({
  name: z.string().trim().min(2, 'Key name must be at least 2 characters').max(80),
});

export const updateWebhookConfigSchema = z.object({
  webhookUrl: z
    .string()
    .trim()
    .max(500)
    .url('Webhook URL must be a valid http(s) URL')
    .refine((u) => /^https?:\/\//i.test(u), 'Webhook URL must use http:// or https://')
    .or(z.literal('')),
  isActive: z.boolean().default(true),
  rotateSecret: z.boolean().default(false),
  signingSecret: z.string().trim().min(12).max(128).optional(),
  pgLinkedAccountId: z.string().trim().max(120).optional(),
  defaultPickupAddress: addressSchema.optional(),
});

export const simulateCheckoutSchema = z.object({
  billingMode: z.enum(['PREPAID_SPLIT', 'COD_SPLIT', 'VENDOR_WALLET']).default('PREPAID_SPLIT'),
  allowCod: z.boolean().default(true),
  allowPrepaid: z.boolean().default(true),
  itemsSummary: z
    .string()
    .trim()
    .min(2)
    .max(500)
    .default('Allen JEE Nurture Module Set (12 Books)'),
  goodsAmountInr: z.coerce.number().finite().positive().max(1_000_000).default(4500),
  deadWeightKg: z.coerce.number().finite().positive().max(1000).default(4.5),
  customerPincode: z.string().trim().regex(/^\d{6}$/).default('302001'),
  customerCity: z.string().trim().min(2).max(80).default('Jaipur'),
  customerState: z.string().trim().min(2).max(80).default('Rajasthan'),
  isFragile: z.boolean().default(false),
  deliveryVerificationMode: z
    .enum(['STANDARD', 'OTP_VERIFIED', 'SIGNATURE_PHOTO_POD'])
    .default('OTP_VERIFIED'),
});

function maskSecret(enc: string | null | undefined): { masked: string | null; hasSecret: boolean } {
  if (!enc) return { masked: null, hasSecret: false };
  try {
    const plain = decrypt(enc, env.encryptionKey);
    if (plain.length <= 8) return { masked: 'whsec_****', hasSecret: true };
    return {
      masked: `${plain.slice(0, 6)}...${plain.slice(-4)}`,
      hasSecret: true,
    };
  } catch {
    return { masked: null, hasSecret: false };
  }
}

export async function getVendorIntegrationsOverview(
  vendorUserId: string,
): Promise<VendorIntegrationsOverviewDto> {
  const [keys, webhookCfg, profile, logs] = await Promise.all([
    prisma.vendorApiKey.findMany({
      where: { vendorUserId },
      orderBy: [{ createdAt: 'desc' }],
    }),
    prisma.vendorWebhookConfig.findUnique({ where: { vendorUserId } }),
    prisma.vendorProfile.findUnique({
      where: { userId: vendorUserId },
      select: { pgLinkedAccountId: true, pickupAddressJson: true },
    }),
    prisma.webhookDeliveryLog.findMany({
      where: { vendorUserId },
      orderBy: [{ createdAt: 'desc' }],
      take: 20,
    }),
  ]);

  const { masked, hasSecret } = maskSecret(webhookCfg?.signingSecretEnc);

  const apiKeys: VendorApiKeyDto[] = keys.map((k) => ({
    id: k.id,
    name: k.name,
    keyPrefix: k.keyPrefix,
    isActive: k.isActive,
    lastUsedAt: k.lastUsedAt ? k.lastUsedAt.toISOString() : null,
    revokedAt: k.revokedAt ? k.revokedAt.toISOString() : null,
    createdAt: k.createdAt.toISOString(),
  }));

  const recentLogs: WebhookDeliveryLogDto[] = logs.map((l) => ({
    id: l.id,
    eventId: l.eventId,
    eventType: l.eventType,
    targetUrl: l.targetUrl,
    statusCode: l.statusCode,
    responseBody: l.responseBody,
    attemptCount: l.attemptCount,
    deliveredAt: l.deliveredAt ? l.deliveredAt.toISOString() : null,
    failedAt: l.failedAt ? l.failedAt.toISOString() : null,
    createdAt: l.createdAt.toISOString(),
  }));

  const defaultPickup =
    (webhookCfg?.defaultPickupAddressJson as unknown as AddressInfo | null) ??
    (profile?.pickupAddressJson as unknown as AddressInfo | null) ??
    null;

  return {
    apiKeys,
    webhookConfig: {
      webhookUrl: webhookCfg?.webhookUrl ?? '',
      isActive: webhookCfg?.isActive ?? false,
      maskedSecret: masked,
      hasSecret,
      pgLinkedAccountId: profile?.pgLinkedAccountId ?? null,
      defaultPickupAddress: defaultPickup,
      updatedAt: webhookCfg?.updatedAt ? webhookCfg.updatedAt.toISOString() : null,
    },
    recentLogs,
    allowedOriginPincodePrefixes: env.allowedOriginPincodePrefixes,
  };
}

export async function createVendorApiKey(
  vendorUserId: string,
  rawInput: z.input<typeof createApiKeySchema>,
): Promise<{ apiKey: VendorApiKeyDto; rawKey: string }> {
  const input = createApiKeySchema.parse(rawInput);

  const user = await prisma.user.findUnique({
    where: { id: vendorUserId },
    select: { role: true, kycStatus: true, isActive: true },
  });
  if (!user || !user.isActive) {
    throw new VendorIntegrationError(404, 'USER_NOT_FOUND', 'Vendor account not found');
  }
  if (user.role === 'VENDOR' && user.kycStatus !== 'APPROVED') {
    throw new VendorIntegrationError(
      403,
      'KYC_REQUIRED',
      'Vendor KYC must be approved before issuing Partner API keys',
    );
  }

  const rawSecret = randomBytes(24).toString('hex');
  const rawKey = `mca_live_${rawSecret}`;
  const keyPrefix = rawKey.slice(0, 16);
  const keyHash = hashApiKey(rawKey);

  const created = await prisma.vendorApiKey.create({
    data: {
      vendorUserId,
      name: input.name,
      keyPrefix,
      keyHash,
      isActive: true,
    },
  });

  return {
    apiKey: {
      id: created.id,
      name: created.name,
      keyPrefix: created.keyPrefix,
      isActive: created.isActive,
      lastUsedAt: null,
      revokedAt: null,
      createdAt: created.createdAt.toISOString(),
    },
    rawKey,
  };
}

export async function revokeVendorApiKey(
  vendorUserId: string,
  keyId: string,
): Promise<{ revoked: true; id: string }> {
  const existing = await prisma.vendorApiKey.findFirst({
    where: { id: keyId, vendorUserId },
  });
  if (!existing) {
    throw new VendorIntegrationError(404, 'API_KEY_NOT_FOUND', 'API key not found');
  }

  await prisma.vendorApiKey.update({
    where: { id: existing.id },
    data: {
      isActive: false,
      revokedAt: existing.revokedAt ?? new Date(),
    },
  });

  return { revoked: true, id: existing.id };
}

export async function updateVendorWebhookConfig(
  vendorUserId: string,
  rawInput: z.input<typeof updateWebhookConfigSchema>,
): Promise<{
  webhookConfig: VendorIntegrationsOverviewDto['webhookConfig'];
  revealedSecret: string | null;
}> {
  const input = updateWebhookConfigSchema.parse(rawInput);

  if (input.defaultPickupAddress) {
    assertAllowedOriginPincode(input.defaultPickupAddress.pincode);
  }

  const existing = await prisma.vendorWebhookConfig.findUnique({
    where: { vendorUserId },
  });

  let revealedSecret: string | null = null;
  let signingSecretEnc = existing?.signingSecretEnc;

  if (input.signingSecret) {
    const nextSecret = input.signingSecret;
    revealedSecret = nextSecret;
    signingSecretEnc = encrypt(nextSecret, env.encryptionKey);
  } else if (!signingSecretEnc || input.rotateSecret) {
    const generatedSecret = `whsec_${randomBytes(20).toString('hex')}`;
    revealedSecret = generatedSecret;
    signingSecretEnc = encrypt(generatedSecret, env.encryptionKey);
  }

  const saved = await prisma.vendorWebhookConfig.upsert({
    where: { vendorUserId },
    update: {
      webhookUrl: input.webhookUrl,
      isActive: input.webhookUrl.trim().length > 0 ? input.isActive : false,
      signingSecretEnc,
      ...(input.defaultPickupAddress
        ? { defaultPickupAddressJson: JSON.parse(JSON.stringify(input.defaultPickupAddress)) }
        : {}),
    },
    create: {
      vendorUserId,
      webhookUrl: input.webhookUrl,
      isActive: input.webhookUrl.trim().length > 0 ? input.isActive : false,
      signingSecretEnc,
      ...(input.defaultPickupAddress
        ? { defaultPickupAddressJson: JSON.parse(JSON.stringify(input.defaultPickupAddress)) }
        : {}),
    },
  });

  if (input.pgLinkedAccountId !== undefined) {
    const profile = await prisma.vendorProfile.findUnique({ where: { userId: vendorUserId } });
    if (profile) {
      await prisma.vendorProfile.update({
        where: { userId: vendorUserId },
        data: { pgLinkedAccountId: input.pgLinkedAccountId.trim() || null },
      });
    }
  }

  const overview = await getVendorIntegrationsOverview(vendorUserId);
  return {
    webhookConfig: {
      ...overview.webhookConfig,
      updatedAt: saved.updatedAt.toISOString(),
    },
    revealedSecret,
  };
}

export async function simulateVendorCheckoutSession(
  vendorUserId: string,
  rawInput: z.input<typeof simulateCheckoutSchema>,
): Promise<CheckoutSessionCreatedDto> {
  const input = simulateCheckoutSchema.parse(rawInput);

  const [user, webhookCfg, profile] = await Promise.all([
    prisma.user.findUnique({
      where: { id: vendorUserId },
      select: { name: true, phone: true },
    }),
    prisma.vendorWebhookConfig.findUnique({
      where: { vendorUserId },
      select: { defaultPickupAddressJson: true },
    }),
    prisma.vendorProfile.findUnique({
      where: { userId: vendorUserId },
      select: { businessName: true, pickupAddressJson: true },
    }),
  ]);

  const savedPickup =
    (webhookCfg?.defaultPickupAddressJson as unknown as AddressInfo | null) ??
    (profile?.pickupAddressJson as unknown as AddressInfo | null);

  const pickupAddress: AddressInfo =
    savedPickup && savedPickup.pincode && savedPickup.pincode.startsWith('324')
      ? savedPickup
      : {
          name: profile?.businessName ?? user?.name ?? 'Allen Dispatch Desk',
          phone: user?.phone ?? '9829012345',
          line1: 'Sankalp Building, CP-6, Indra Vihar',
          city: 'Kota',
          state: 'Rajasthan',
          pincode: '324005',
        };

  const billingMode: CheckoutPaymentFlow = input.billingMode;
  const externalOrderId = `ALLEN-SIM-${Date.now().toString(36).toUpperCase()}-${randomBytes(2)
    .toString('hex')
    .toUpperCase()}`;

  return createPartnerCheckoutSession(vendorUserId, {
    externalOrderId,
    itemsSummary: input.itemsSummary,
    goodsAmountInr: input.goodsAmountInr,
    pickupAddress,
    customerAddress: {
      name: 'Aarav Sharma (Student)',
      phone: '9829098765',
      line1: 'Flat 304, Saraswati Hostel, Gopalpura Bypass',
      city: input.customerCity,
      state: input.customerState,
      pincode: input.customerPincode,
    },
    deadWeightKg: input.deadWeightKg,
    lengthCm: 36,
    widthCm: 28,
    heightCm: 24,
    pieceCount: 1,
    declaredValueInr: input.goodsAmountInr,
    isFragile: input.isFragile,
    isCritical: false,
    isOdaPincode: false,
    deliveryVerificationMode: input.deliveryVerificationMode,
    insuranceOpted: false,
    allowCustomerOptionChanges: true,
    allowPrepaid: billingMode === 'VENDOR_WALLET' ? true : input.allowPrepaid,
    allowCod: billingMode === 'VENDOR_WALLET' ? false : input.allowCod,
    billingMode,
    returnUrl: `${env.webOrigin.split(',')[0].trim().replace(/\/$/, '')}/portal?tab=integrations`,
    cancelUrl: `${env.webOrigin.split(',')[0].trim().replace(/\/$/, '')}/portal?tab=integrations`,
  });
}
