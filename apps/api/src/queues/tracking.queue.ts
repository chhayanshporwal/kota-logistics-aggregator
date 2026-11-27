import type { CanonicalStatus, Prisma } from '@prisma/client';
import { Queue, Worker, type Job } from 'bullmq';
import { prisma } from '../db/prisma';
import {
  pollStaleShipments,
  processTrackingEvents,
  type TrackingProcessResult,
} from '../services/tracking.service';
import { getBullMqConnectionOptions } from './redis';

export const CARRIER_WEBHOOKS_QUEUE = 'carrier-webhooks';
export const CARRIER_WEBHOOKS_DLQ = 'carrier-webhooks-dlq';
export const TRACKING_POLL_QUEUE = 'tracking-poll';

export interface CarrierWebhookJobData {
  carrierCode: string;
  carrierId: string;
  event: {
    awbNumber: string;
    canonicalStatus: CanonicalStatus;
    rawCarrierStatus: string;
    location?: string;
    remarks?: string;
    eventTimestamp: string;
    rawPayload?: unknown;
  };
}

export interface CarrierWebhookDlqData {
  originalJobId?: string;
  carrierCode: string;
  carrierId: string;
  attemptsMade: number;
  errorMessage: string;
  failedAt: string;
  event: CarrierWebhookJobData['event'];
}

let webhookQueue: Queue<CarrierWebhookJobData> | null = null;
let webhookDlq: Queue<CarrierWebhookDlqData> | null = null;
let pollQueue: Queue<Record<string, never>> | null = null;

let webhookWorker: Worker<CarrierWebhookJobData, TrackingProcessResult[]> | null = null;
let pollWorker: Worker<Record<string, never>> | null = null;

export function getCarrierWebhooksQueue(): Queue<CarrierWebhookJobData> {
  if (!webhookQueue) {
    webhookQueue = new Queue<CarrierWebhookJobData>(CARRIER_WEBHOOKS_QUEUE, {
      connection: getBullMqConnectionOptions(),
      defaultJobOptions: {
        attempts: 5,
        backoff: {
          type: 'exponential',
          delay: 2000,
        },
        removeOnComplete: 200,
        removeOnFail: 200,
      },
    });
  }
  return webhookQueue;
}

export function getCarrierWebhooksDlq(): Queue<CarrierWebhookDlqData> {
  if (!webhookDlq) {
    webhookDlq = new Queue<CarrierWebhookDlqData>(CARRIER_WEBHOOKS_DLQ, {
      connection: getBullMqConnectionOptions(),
      defaultJobOptions: {
        removeOnComplete: 500,
        removeOnFail: 500,
      },
    });
  }
  return webhookDlq;
}

export function getTrackingPollQueue(): Queue<Record<string, never>> {
  if (!pollQueue) {
    pollQueue = new Queue<Record<string, never>>(TRACKING_POLL_QUEUE, {
      connection: getBullMqConnectionOptions(),
      defaultJobOptions: {
        removeOnComplete: 50,
        removeOnFail: 50,
      },
    });
  }
  return pollQueue;
}

export async function enqueueCarrierWebhook(
  data: CarrierWebhookJobData,
  options?: {
    attempts?: number;
    backoffDelayMs?: number;
    queue?: Queue<CarrierWebhookJobData>;
  },
): Promise<Job<CarrierWebhookJobData>> {
  const queue = options?.queue ?? getCarrierWebhooksQueue();
  return queue.add('process-carrier-webhook', data, {
    ...(options?.attempts !== undefined ? { attempts: options.attempts } : {}),
    ...(options?.backoffDelayMs !== undefined
      ? { backoff: { type: 'exponential', delay: options.backoffDelayMs } }
      : {}),
  });
}

/**
 * Escalates an exhausted webhook job to the Dead Letter Queue, writes an
 * immutable `AuditLog`, and creates a `SUPER_ADMIN` `Notification`.
 */
export async function handleWebhookDeadLetter(
  jobData: CarrierWebhookJobData,
  errorMessage: string,
  attemptsMade: number,
  options?: { originalJobId?: string; dlq?: Queue<CarrierWebhookDlqData> },
): Promise<void> {
  const dlq = options?.dlq ?? getCarrierWebhooksDlq();
  const dlqPayload: CarrierWebhookDlqData = {
    originalJobId: options?.originalJobId,
    carrierCode: jobData.carrierCode,
    carrierId: jobData.carrierId,
    attemptsMade,
    errorMessage,
    failedAt: new Date().toISOString(),
    event: jobData.event,
  };

  await dlq.add('dead-letter-webhook', dlqPayload);

  const entityId = jobData.event.awbNumber || jobData.carrierCode;
  await prisma.$transaction(async (tx) => {
    await tx.auditLog.create({
      data: {
        actorId: 'SYSTEM_WORKER',
        entityType: 'CARRIER_WEBHOOK',
        entityId,
        action: 'WEBHOOK_DLQ',
        newValueJson: dlqPayload as unknown as Prisma.InputJsonValue,
      },
    });

    await tx.notification.create({
      data: {
        targetRole: 'SUPER_ADMIN',
        type: 'WEBHOOK_DLQ',
        title: `Webhook DLQ Alert — ${jobData.carrierCode}`,
        message: `Webhook for AWB ${entityId} failed after ${attemptsMade} attempts and was moved to DLQ: ${errorMessage}`,
        referenceId: entityId,
      },
    });
  });
}

export function createWebhookWorker(options?: {
  queueName?: string;
  dlq?: Queue<CarrierWebhookDlqData>;
  processor?: (data: CarrierWebhookJobData) => Promise<TrackingProcessResult[]>;
}): Worker<CarrierWebhookJobData, TrackingProcessResult[]> {
  const queueName = options?.queueName ?? CARRIER_WEBHOOKS_QUEUE;
  const processor =
    options?.processor ??
    (async (data: CarrierWebhookJobData) =>
      processTrackingEvents([
        {
          awbNumber: data.event.awbNumber,
          canonicalStatus: data.event.canonicalStatus,
          rawCarrierStatus: data.event.rawCarrierStatus,
          location: data.event.location,
          remarks: data.event.remarks,
          eventTimestamp: data.event.eventTimestamp,
          source: 'WEBHOOK',
          rawPayload: data.event.rawPayload,
        },
      ]));

  const worker = new Worker<CarrierWebhookJobData, TrackingProcessResult[]>(
    queueName,
    async (job) => processor(job.data),
    {
      connection: getBullMqConnectionOptions(),
      concurrency: 5,
    },
  );

  worker.on('failed', (job, err) => {
    if (!job) return;
    const maxAttempts = job.opts.attempts ?? 5;
    if (job.attemptsMade >= maxAttempts) {
      void handleWebhookDeadLetter(job.data, err.message, job.attemptsMade, {
        originalJobId: job.id,
        dlq: options?.dlq,
      });
    }
  });

  return worker;
}

/** Starts BullMQ webhook & polling fallback workers (call only when `env.enableWorkers` is true). */
export async function startTrackingWorkers(): Promise<void> {
  if (!webhookWorker) {
    webhookWorker = createWebhookWorker();
  }

  if (!pollWorker) {
    pollWorker = new Worker<Record<string, never>>(
      TRACKING_POLL_QUEUE,
      async () => pollStaleShipments(),
      {
        connection: getBullMqConnectionOptions(),
        concurrency: 1,
      },
    );
  }

  const pQueue = getTrackingPollQueue();
  await pQueue.upsertJobScheduler(
    'poll-stale-shipments',
    { every: 2 * 60 * 60 * 1000 }, // every 2 hours per SRS FR-TRK-02
    { name: 'poll-stale-shipments', data: {} },
  );
}

/** Gracefully closes BullMQ workers and queues so Node/Vitest exits without dangling handles. */
export async function closeTrackingQueues(): Promise<void> {
  const workers = [webhookWorker, pollWorker].filter(Boolean) as Worker[];
  webhookWorker = null;
  pollWorker = null;

  await Promise.allSettled(workers.map((w) => w.close()));

  const queues = [webhookQueue, webhookDlq, pollQueue].filter(Boolean) as Queue[];
  webhookQueue = null;
  webhookDlq = null;
  pollQueue = null;

  await Promise.allSettled(queues.map((q) => q.close()));
}
