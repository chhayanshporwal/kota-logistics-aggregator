import { createHmac, randomBytes } from 'crypto';
import type { Prisma } from '@prisma/client';
import type { PartnerWebhookEventType } from '@mca/shared';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { decrypt } from '../utils/crypto';

export function signPartnerWebhookPayload(rawBody: string, plainSecret: string): string {
  return createHmac('sha256', plainSecret).update(rawBody).digest('hex');
}

export async function dispatchPartnerWebhook(params: {
  vendorUserId: string;
  eventType: PartnerWebhookEventType;
  data: Record<string, unknown>;
}): Promise<{ eventId: string; statusCode: number | null; delivered: boolean } | null> {
  const config = await prisma.vendorWebhookConfig.findUnique({
    where: { vendorUserId: params.vendorUserId },
  });

  if (!config || !config.isActive || !config.webhookUrl.trim()) {
    return null;
  }

  let plainSecret = '';
  try {
    plainSecret = decrypt(config.signingSecretEnc, env.encryptionKey);
  } catch {
    return null;
  }

  const eventId = `evt_${randomBytes(12).toString('hex')}`;
  const envelope = {
    eventId,
    eventType: params.eventType,
    timestamp: new Date().toISOString(),
    data: params.data,
  };
  const rawBody = JSON.stringify(envelope);
  const signature = signPartnerWebhookPayload(rawBody, plainSecret);

  let statusCode: number | null = null;
  let responseBody: string | null = null;
  let delivered = false;

  try {
    const res = await fetch(config.webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-MCA-Signature': `sha256=${signature}`,
        'X-MCA-Event-Id': eventId,
        'X-MCA-Event-Type': params.eventType,
      },
      body: rawBody,
      signal: AbortSignal.timeout(3000),
    });
    statusCode = res.status;
    responseBody = (await res.text()).slice(0, 1000);
    delivered = res.ok;
  } catch (err) {
    responseBody = err instanceof Error ? err.message.slice(0, 1000) : 'Webhook delivery error';
  }

  const now = new Date();
  await prisma.webhookDeliveryLog
    .create({
      data: {
        vendorUserId: params.vendorUserId,
        eventId,
        eventType: params.eventType,
        targetUrl: config.webhookUrl,
        payloadJson: envelope as unknown as Prisma.InputJsonValue,
        statusCode,
        responseBody,
        attemptCount: 1,
        deliveredAt: delivered ? now : null,
        failedAt: delivered ? null : now,
      },
    })
    .catch(() => {});

  return { eventId, statusCode, delivered };
}

/**
 * Emits a signed webhook non-blockingly in production and deterministically
 * (with fail-open try/catch) under test/mock execution so integration assertions observe logs.
 */
export async function emitPartnerWebhookBestEffort(params: {
  vendorUserId: string;
  eventType: PartnerWebhookEventType;
  data: Record<string, unknown>;
}): Promise<void> {
  if (process.env.NODE_ENV === 'test' || env.mockMode) {
    try {
      await dispatchPartnerWebhook(params);
    } catch {
      // Fail-open: webhook failure must never break booking/hub transactions
    }
    return;
  }

  void dispatchPartnerWebhook(params).catch(() => {});
}
