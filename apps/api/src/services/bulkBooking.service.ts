import { Prisma, type BulkBookingJob, type BulkBookingRow, type BulkJobStatus, type UserRole } from '@prisma/client';
import type {
  BulkBookingJobDetailDto,
  BulkBookingJobDto,
  BulkBookingJobListResponseDto,
  BulkBookingRowDto,
  FulfillmentMode,
  PaymentMode,
  ServiceType,
  ShipmentType,
} from '@mca/shared';
import type { Queue } from 'bullmq';
import { z } from 'zod';
import { prisma } from '../db/prisma';
import {
  enqueueBulkBookingJob,
  type BulkBookingJobData,
  type BulkBookingProcessResult,
} from '../queues/bulk.queue';
import { parseCsvRecords, serializeCsv } from '../utils/csv';
import {
  createShipmentBooking,
  createShipmentSchema,
  type ShipmentServiceDeps,
} from './shipment.service';

export class BulkBookingError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'BulkBookingError';
  }
}

export const BULK_CSV_HEADERS = [
  'carrierCode',
  'serviceType',
  'fulfillmentMode',
  'paymentMode',
  'shipmentType',
  'deadWeightKg',
  'lengthCm',
  'widthCm',
  'heightCm',
  'declaredValueInr',
  'codAmountInr',
  'ewayBillNumber',
  'senderName',
  'senderPhone',
  'senderAddressLine1',
  'senderCity',
  'senderState',
  'senderPincode',
  'receiverName',
  'receiverPhone',
  'receiverAddressLine1',
  'receiverCity',
  'receiverState',
  'receiverPincode',
] as const;

const REQUIRED_BULK_HEADERS = [
  'carrierCode',
  'serviceType',
  'fulfillmentMode',
  'paymentMode',
  'shipmentType',
  'deadWeightKg',
  'declaredValueInr',
  'senderName',
  'senderPhone',
  'senderAddressLine1',
  'senderCity',
  'senderState',
  'senderPincode',
  'receiverName',
  'receiverPhone',
  'receiverAddressLine1',
  'receiverCity',
  'receiverState',
  'receiverPincode',
] as const;

const MAX_BULK_ROWS = 200;

export const listBulkJobsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export function serializeBulkJob(job: BulkBookingJob): BulkBookingJobDto {
  return {
    id: job.id,
    userId: job.userId,
    filename: job.filename,
    status: job.status,
    totalRows: job.totalRows,
    processedRows: job.processedRows,
    successCount: job.successCount,
    failureCount: job.failureCount,
    createdAt: job.createdAt.toISOString(),
    completedAt: job.completedAt ? job.completedAt.toISOString() : null,
  };
}

export function serializeBulkRow(row: BulkBookingRow): BulkBookingRowDto {
  return {
    id: row.id,
    rowIndex: row.rowIndex,
    status: row.status,
    shipmentId: row.shipmentId,
    orderNumber: row.orderNumber,
    awbNumber: row.awbNumber,
    errorMessage: row.errorMessage,
  };
}

/** Returns an RFC-4180 bulk booking CSV template with 1 Kota Hub example row. */
export function getBulkBookingCsvTemplate(): string {
  const exampleRow = [
    'DTDC',
    'SURFACE',
    'HUB_DROP',
    'PREPAID',
    'PARCEL',
    '1.0',
    '20',
    '15',
    '10',
    '1500',
    '',
    '',
    'Kota Traders Pvt Ltd',
    '9829012345',
    'Shop 12 Vigyan Nagar',
    'Kota',
    'Rajasthan',
    '324005',
    'Amit Verma',
    '9811012345',
    '42 Connaught Place',
    'New Delhi',
    'Delhi',
    '110001',
  ];
  return serializeCsv(BULK_CSV_HEADERS, [exampleRow]);
}

function normalizeRowKeys(raw: Record<string, string>): Record<string, string> {
  const map: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    map[k.trim().toLowerCase()] = v.trim();
  }
  return map;
}

/**
 * Parses and validates CSV structure (`1..200` rows), persists `BulkBookingJob`
 * and `BulkBookingRow`s idempotently, and enqueues onto BullMQ `bulk-booking`.
 */
export async function createBulkBookingJob(
  actor: { userId: string; role: UserRole },
  rawIdempotencyKey: string,
  fileBuffer: Buffer,
  filename: string,
  options?: { queue?: Queue<BulkBookingJobData> },
): Promise<{ job: BulkBookingJobDto; idempotentReplay: boolean }> {
  const idempotencyKey = rawIdempotencyKey.trim();
  if (!idempotencyKey) {
    throw new BulkBookingError(400, 'MISSING_IDEMPOTENCY_KEY', 'Idempotency-Key header is required');
  }

  const existingReplay = await prisma.bulkBookingJob.findUnique({
    where: {
      userId_idempotencyKey: { userId: actor.userId, idempotencyKey },
    },
  });
  if (existingReplay) {
    return { job: serializeBulkJob(existingReplay), idempotentReplay: true };
  }

  const csvText = fileBuffer.toString('utf8');
  const { headers, records } = parseCsvRecords(csvText);

  if (headers.length === 0 || records.length === 0) {
    throw new BulkBookingError(
      400,
      'EMPTY_CSV',
      'CSV file must contain a header row and at least 1 data row',
    );
  }
  if (records.length > MAX_BULK_ROWS) {
    throw new BulkBookingError(
      400,
      'TOO_MANY_ROWS',
      `Bulk CSV exceeds maximum limit of ${MAX_BULK_ROWS} rows per batch`,
    );
  }

  const lowerHeaders = new Set(headers.map((h) => h.trim().toLowerCase()));
  const missingHeaders = REQUIRED_BULK_HEADERS.filter(
    (col) => !lowerHeaders.has(col.toLowerCase()),
  );
  if (missingHeaders.length > 0) {
    throw new BulkBookingError(
      400,
      'MISSING_CSV_HEADERS',
      `Missing required CSV columns: ${missingHeaders.join(', ')}`,
    );
  }

  const created = await prisma.$transaction(async (tx) => {
    const concurrentExisting = await tx.bulkBookingJob.findUnique({
      where: {
        userId_idempotencyKey: { userId: actor.userId, idempotencyKey },
      },
    });
    if (concurrentExisting) {
      return { record: concurrentExisting, replayed: true };
    }

    const job = await tx.bulkBookingJob.create({
      data: {
        userId: actor.userId,
        idempotencyKey,
        filename: filename.slice(0, 180) || 'bulk-orders.csv',
        status: 'QUEUED',
        totalRows: records.length,
      },
    });

    await tx.bulkBookingRow.createMany({
      data: records.map((rec, idx) => ({
        jobId: job.id,
        rowIndex: idx + 1,
        rawInputJson: normalizeRowKeys(rec.data) as Prisma.InputJsonValue,
        status: 'PENDING',
      })),
    });

    return { record: job, replayed: false };
  });

  if (created.replayed) {
    return { job: serializeBulkJob(created.record), idempotentReplay: true };
  }

  await enqueueBulkBookingJob(
    { jobId: created.record.id, userId: actor.userId },
    { queue: options?.queue },
  );

  return { job: serializeBulkJob(created.record), idempotentReplay: false };
}

function buildBookingInputFromCsvRow(raw: Record<string, string>) {
  const get = (key: string): string => (raw[key.toLowerCase()] ?? '').trim();

  const len = get('lengthCm');
  const wid = get('widthCm');
  const hgt = get('heightCm');
  const hasAnyDim = Boolean(len || wid || hgt);
  if (hasAnyDim && (!len || !wid || !hgt)) {
    throw new Error('Provide all three dimensions (lengthCm, widthCm, heightCm) or leave all blank');
  }

  const codRaw = get('codAmountInr');
  const ewayRaw = get('ewayBillNumber');
  const parseBool = (val: string) => ['true', '1', 'yes', 'y'].includes(val.toLowerCase());
  const pieceRaw = get('pieceCount');
  const fragileRaw = get('isFragile');
  const criticalRaw = get('isCritical');
  const odaRaw = get('isOdaPincode');
  const podRaw = get('deliveryVerificationMode');
  const insRaw = get('insuranceOpted');
  const notesRaw = get('specialHandlingNotes');

  const candidate = {
    carrierCode: get('carrierCode').toUpperCase(),
    serviceType: get('serviceType').toUpperCase() as ServiceType,
    fulfillmentMode: get('fulfillmentMode').toUpperCase() as FulfillmentMode,
    paymentMode: get('paymentMode').toUpperCase() as PaymentMode,
    shipmentType: get('shipmentType').toUpperCase() as ShipmentType,
    weightKg: get('deadWeightKg'),
    ...(hasAnyDim ? { dimensionsCm: { length: len, width: wid, height: hgt } } : {}),
    declaredValueInr: get('declaredValueInr'),
    ...(codRaw ? { codAmountInr: codRaw } : {}),
    ...(ewayRaw ? { ewayBillNo: ewayRaw } : {}),
    ...(pieceRaw ? { pieceCount: pieceRaw } : {}),
    ...(fragileRaw ? { isFragile: parseBool(fragileRaw) } : {}),
    ...(criticalRaw ? { isCritical: parseBool(criticalRaw) } : {}),
    ...(odaRaw ? { isOdaPincode: parseBool(odaRaw) } : {}),
    ...(podRaw ? { deliveryVerificationMode: podRaw.toUpperCase() } : {}),
    ...(insRaw ? { insuranceOpted: parseBool(insRaw) } : {}),
    ...(notesRaw ? { specialHandlingNotes: notesRaw } : {}),
    origin: {
      name: get('senderName'),
      phone: get('senderPhone'),
      line1: get('senderAddressLine1'),
      city: get('senderCity'),
      state: get('senderState'),
      pincode: get('senderPincode'),
    },
    destination: {
      name: get('receiverName'),
      phone: get('receiverPhone'),
      line1: get('receiverAddressLine1'),
      city: get('receiverCity'),
      state: get('receiverState'),
      pincode: get('receiverPincode'),
    },
  };

  const parsed = createShipmentSchema.safeParse(candidate);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const pathLabel = first?.path.length ? `${first.path.join('.')}: ` : '';
    throw new Error(`${pathLabel}${first?.message ?? 'Invalid row payload'}`);
  }
  return parsed.data;
}

/**
 * Processes a queued bulk booking job row-by-row with strict row isolation and
 * deterministic per-row idempotency (`bulk:<jobId>:row:<rowIndex>`).
 */
export async function processBulkBookingJob(
  jobId: string,
  deps: ShipmentServiceDeps = {},
): Promise<BulkBookingProcessResult> {
  const job = await prisma.bulkBookingJob.findUnique({
    where: { id: jobId },
    include: {
      user: { select: { id: true, role: true } },
      rows: { orderBy: { rowIndex: 'asc' } },
    },
  });

  if (!job) {
    throw new BulkBookingError(404, 'BULK_JOB_NOT_FOUND', 'Bulk booking job not found');
  }

  if (
    job.status === 'COMPLETED' ||
    job.status === 'PARTIAL_FAILURE' ||
    job.status === 'FAILED'
  ) {
    return {
      jobId: job.id,
      status: job.status,
      successCount: job.successCount,
      failureCount: job.failureCount,
    };
  }

  await prisma.bulkBookingJob.update({
    where: { id: job.id },
    data: { status: 'PROCESSING' },
  });

  for (const row of job.rows) {
    if (row.status === 'BOOKED' || row.status === 'FAILED') {
      continue;
    }

    try {
      const bookingInput = buildBookingInputFromCsvRow(row.rawInputJson as Record<string, string>);
      const result = await createShipmentBooking(
        { userId: job.user.id, role: job.user.role },
        `bulk:${job.id}:row:${row.rowIndex}`,
        bookingInput,
        { ...deps, bookingChannel: 'BULK_CSV' },
      );

      await prisma.bulkBookingRow.update({
        where: { id: row.id },
        data: {
          status: 'BOOKED',
          shipmentId: result.shipment.id,
          orderNumber: result.shipment.orderNumber,
          awbNumber: result.shipment.awbNumber,
          errorMessage: null,
        },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Row booking failed';
      await prisma.bulkBookingRow.update({
        where: { id: row.id },
        data: {
          status: 'FAILED',
          errorMessage: message.slice(0, 500),
        },
      });
    }

    // Update incremental progress counters safely
    const counts = await prisma.bulkBookingRow.groupBy({
      by: ['status'],
      where: { jobId: job.id },
      _count: { _all: true },
    });
    const booked = counts.find((c) => c.status === 'BOOKED')?._count._all ?? 0;
    const failed = counts.find((c) => c.status === 'FAILED')?._count._all ?? 0;
    await prisma.bulkBookingJob.update({
      where: { id: job.id },
      data: {
        processedRows: booked + failed,
        successCount: booked,
        failureCount: failed,
      },
    });
  }

  const finalCounts = await prisma.bulkBookingRow.groupBy({
    by: ['status'],
    where: { jobId: job.id },
    _count: { _all: true },
  });
  const successCount = finalCounts.find((c) => c.status === 'BOOKED')?._count._all ?? 0;
  const failureCount = finalCounts.find((c) => c.status === 'FAILED')?._count._all ?? 0;
  const processedRows = successCount + failureCount;

  const finalStatus: BulkJobStatus =
    failureCount === 0
      ? 'COMPLETED'
      : successCount > 0
        ? 'PARTIAL_FAILURE'
        : 'FAILED';

  await prisma.$transaction(async (tx) => {
    await tx.bulkBookingJob.update({
      where: { id: job.id },
      data: {
        status: finalStatus,
        processedRows,
        successCount,
        failureCount,
        completedAt: new Date(),
      },
    });

    await tx.auditLog.create({
      data: {
        actorId: job.userId,
        entityType: 'BULK_BOOKING_JOB',
        entityId: job.id,
        action: 'BULK_BOOKING_COMPLETED',
        newValueJson: {
          status: finalStatus,
          totalRows: job.totalRows,
          successCount,
          failureCount,
        },
      },
    });

    await tx.notification.create({
      data: {
        userId: job.userId,
        type: 'BULK_BOOKING_DONE',
        title: `Bulk CSV Booking ${finalStatus}`,
        message: `Processed ${processedRows}/${job.totalRows} rows from ${job.filename}: ${successCount} booked, ${failureCount} failed.`,
        referenceId: job.id,
      },
    });
  });

  return {
    jobId: job.id,
    status: finalStatus,
    successCount,
    failureCount,
  };
}

export async function listBulkBookingJobs(
  actor: { userId: string; role: UserRole },
  query: { page: number; limit: number },
): Promise<BulkBookingJobListResponseDto> {
  const where: Prisma.BulkBookingJobWhereInput =
    actor.role === 'SUPER_ADMIN' ? {} : { userId: actor.userId };
  const skip = (query.page - 1) * query.limit;

  const [total, jobs] = await Promise.all([
    prisma.bulkBookingJob.count({ where }),
    prisma.bulkBookingJob.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip,
      take: query.limit,
    }),
  ]);

  return {
    jobs: jobs.map(serializeBulkJob),
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
    },
  };
}

export async function getBulkBookingJobDetail(
  actor: { userId: string; role: UserRole },
  jobId: string,
): Promise<BulkBookingJobDetailDto> {
  const job = await prisma.bulkBookingJob.findUnique({
    where: { id: jobId },
    include: { rows: { orderBy: { rowIndex: 'asc' } } },
  });

  if (!job) {
    throw new BulkBookingError(404, 'BULK_JOB_NOT_FOUND', 'Bulk booking job not found');
  }

  if (actor.role !== 'SUPER_ADMIN' && job.userId !== actor.userId) {
    throw new BulkBookingError(403, 'FORBIDDEN', 'You do not have permission to view this bulk job');
  }

  return {
    ...serializeBulkJob(job),
    rows: job.rows.map(serializeBulkRow),
  };
}
