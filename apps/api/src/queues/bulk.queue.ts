import { Queue, Worker, type Job } from 'bullmq';
import { getBullMqConnectionOptions } from './redis';

export const BULK_BOOKING_QUEUE = 'bulk-booking';

export interface BulkBookingJobData {
  jobId: string;
  userId: string;
}

export interface BulkBookingProcessResult {
  jobId: string;
  status: string;
  successCount: number;
  failureCount: number;
}

let bulkQueue: Queue<BulkBookingJobData> | null = null;
let bulkWorker: Worker<BulkBookingJobData, BulkBookingProcessResult> | null = null;
let registeredProcessor:
  | ((data: BulkBookingJobData) => Promise<BulkBookingProcessResult>)
  | null = null;

/** Registers the Slice 6 bulk booking job processor without creating circular imports. */
export function registerBulkBookingProcessor(
  processor: (data: BulkBookingJobData) => Promise<BulkBookingProcessResult>,
): void {
  registeredProcessor = processor;
}

export function getBulkBookingQueue(): Queue<BulkBookingJobData> {
  if (!bulkQueue) {
    bulkQueue = new Queue<BulkBookingJobData>(BULK_BOOKING_QUEUE, {
      connection: getBullMqConnectionOptions(),
      defaultJobOptions: {
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 2000,
        },
        removeOnComplete: 100,
        removeOnFail: 100,
      },
    });
  }
  return bulkQueue;
}

export async function enqueueBulkBookingJob(
  data: BulkBookingJobData,
  options?: { queue?: Queue<BulkBookingJobData> },
): Promise<Job<BulkBookingJobData>> {
  const queue = options?.queue ?? getBulkBookingQueue();
  return queue.add('process-bulk-booking', data, {
    jobId: `bulk-${data.jobId}`,
  });
}

export function createBulkBookingWorker(options?: {
  queueName?: string;
  processor?: (data: BulkBookingJobData) => Promise<BulkBookingProcessResult>;
}): Worker<BulkBookingJobData, BulkBookingProcessResult> {
  const queueName = options?.queueName ?? BULK_BOOKING_QUEUE;
  const processor =
    options?.processor ??
    (async (data: BulkBookingJobData) => {
      if (!registeredProcessor) {
        throw new Error('Bulk booking processor is not registered');
      }
      return registeredProcessor(data);
    });

  return new Worker<BulkBookingJobData, BulkBookingProcessResult>(
    queueName,
    async (job) => processor(job.data),
    {
      connection: getBullMqConnectionOptions(),
      concurrency: 2,
    },
  );
}

/** Starts the BullMQ bulk-booking worker (call only when `env.enableWorkers` is true). */
export async function startBulkWorkers(): Promise<void> {
  if (!bulkWorker) {
    bulkWorker = createBulkBookingWorker();
  }
}

/** Gracefully closes BullMQ bulk worker and queue so Node/Vitest exits without dangling handles. */
export async function closeBulkQueues(): Promise<void> {
  const workers = [bulkWorker].filter(Boolean) as Worker[];
  bulkWorker = null;
  await Promise.allSettled(workers.map((w) => w.close()));

  const queues = [bulkQueue].filter(Boolean) as Queue[];
  bulkQueue = null;
  await Promise.allSettled(queues.map((q) => q.close()));
}
