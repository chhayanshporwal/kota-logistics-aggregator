import { Prisma, type GstInvoice, type UserRole } from '@prisma/client';
import type { AddressInfo, GstInvoiceDto, GstInvoiceListResponseDto } from '@mca/shared';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import {
  createStorageAdapter,
  StorageObjectNotFoundError,
  type IStorageAdapter,
} from '../storage/storage.adapter';
import { serializeCsv } from '../utils/csv';
import { fromPaise, toPaise } from './wallet.service';

export class InvoiceError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'InvoiceError';
  }
}

export const INDIAN_GST_STATE_CODES: Readonly<Record<string, string>> = {
  '01': 'Jammu & Kashmir',
  '02': 'Himachal Pradesh',
  '03': 'Punjab',
  '04': 'Chandigarh',
  '05': 'Uttarakhand',
  '06': 'Haryana',
  '07': 'Delhi',
  '08': 'Rajasthan',
  '09': 'Uttar Pradesh',
  '10': 'Bihar',
  '11': 'Sikkim',
  '12': 'Arunachal Pradesh',
  '13': 'Nagaland',
  '14': 'Manipur',
  '15': 'Mizoram',
  '16': 'Tripura',
  '17': 'Meghalaya',
  '18': 'Assam',
  '19': 'West Bengal',
  '20': 'Jharkhand',
  '21': 'Odisha',
  '22': 'Chhattisgarh',
  '23': 'Madhya Pradesh',
  '24': 'Gujarat',
  '25': 'Daman & Diu',
  '26': 'Dadra & Nagar Haveli and Daman & Diu',
  '27': 'Maharashtra',
  '28': 'Andhra Pradesh (Pre-2014)',
  '29': 'Karnataka',
  '30': 'Goa',
  '31': 'Lakshadweep',
  '32': 'Kerala',
  '33': 'Tamil Nadu',
  '34': 'Puducherry',
  '35': 'Andaman & Nicobar Islands',
  '36': 'Telangana',
  '37': 'Andhra Pradesh',
  '38': 'Ladakh',
};

const INDIAN_GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export interface GstSplitInput {
  customerPricePaise: number;
  gstPaise: number;
  buyerGstin?: string | null;
  sellerStateCode?: string;
}

export interface GstSplitResult {
  buyerGstin: string | null;
  placeOfSupplyCode: string;
  placeOfSupplyName: string;
  isIntraState: boolean;
  taxableAmountPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalAmountPaise: number;
}

/**
 * Computes exact integer-paise GST split per Indian GST rules:
 * - B2B with valid 15-char buyer GSTIN uses the GSTIN's 2-digit state prefix
 * - Unregistered B2C defaults to `sellerStateCode` (`08` Rajasthan per IGST Act Sec 12(8))
 * - Intra-state splits odd-paise GST deterministically (`cgst = floor(gst/2)`, `sgst = gst - cgst`)
 */
export function computeGstSplitPaise(input: GstSplitInput): GstSplitResult {
  const sellerStateCode = (input.sellerStateCode ?? env.sellerStateCode).trim();
  const normalizedGstin = input.buyerGstin ? input.buyerGstin.trim().toUpperCase() : null;
  const hasValidGstin = Boolean(
    normalizedGstin &&
      INDIAN_GSTIN_REGEX.test(normalizedGstin) &&
      INDIAN_GST_STATE_CODES[normalizedGstin.slice(0, 2)],
  );

  const placeOfSupplyCode = hasValidGstin ? normalizedGstin!.slice(0, 2) : sellerStateCode;
  const placeOfSupplyName = INDIAN_GST_STATE_CODES[placeOfSupplyCode] ?? 'Rajasthan';
  const isIntraState = placeOfSupplyCode === sellerStateCode;

  const totalAmountPaise = Math.max(0, Math.round(input.customerPricePaise));
  const gstPaise = Math.max(0, Math.min(totalAmountPaise, Math.round(input.gstPaise)));
  const taxableAmountPaise = totalAmountPaise - gstPaise;

  let cgstPaise = 0;
  let sgstPaise = 0;
  let igstPaise = 0;

  if (isIntraState) {
    cgstPaise = Math.floor(gstPaise / 2);
    sgstPaise = gstPaise - cgstPaise;
  } else {
    igstPaise = gstPaise;
  }

  return {
    buyerGstin: hasValidGstin ? normalizedGstin : null,
    placeOfSupplyCode,
    placeOfSupplyName,
    isIntraState,
    taxableAmountPaise,
    cgstPaise,
    sgstPaise,
    igstPaise,
    totalAmountPaise,
  };
}

/** Formats an Indian Financial Year (Apr–Mar) sequential invoice number (`INV-FY2627-000001`). */
export function formatIndianFyInvoiceNumber(seqVal: number, date: Date = new Date()): string {
  // Shift to IST (+05:30) so March 31 / April 1 FY boundaries follow Indian calendar dates
  const ist = new Date(date.getTime() + 330 * 60 * 1000);
  const year = ist.getUTCFullYear();
  const month = ist.getUTCMonth() + 1;
  const startYear = month >= 4 ? year : year - 1;
  const fyCode = `${String(startYear % 100).padStart(2, '0')}${String((startYear + 1) % 100).padStart(2, '0')}`;
  return `INV-FY${fyCode}-${String(seqVal).padStart(6, '0')}`;
}

export const listInvoicesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const exportInvoicesQuerySchema = z.object({
  from: z
    .string()
    .trim()
    .optional()
    .refine((v) => !v || !Number.isNaN(new Date(v).getTime()), 'Invalid from date'),
  to: z
    .string()
    .trim()
    .optional()
    .refine((v) => !v || !Number.isNaN(new Date(v).getTime()), 'Invalid to date'),
});

type InvoiceWithShipment = GstInvoice & {
  shipment: { orderNumber: string; awbNumber: string | null };
};

export function serializeGstInvoice(inv: InvoiceWithShipment): GstInvoiceDto {
  return {
    id: inv.id,
    invoiceNumber: inv.invoiceNumber,
    shipmentId: inv.shipmentId,
    orderNumber: inv.shipment.orderNumber,
    awbNumber: inv.shipment.awbNumber,
    userId: inv.userId,
    sacCode: inv.sacCode,
    sellerGstin: inv.sellerGstin,
    buyerGstin: inv.buyerGstin,
    placeOfSupplyCode: inv.placeOfSupplyCode,
    isIntraState: inv.isIntraState,
    taxableAmountInr: fromPaise(toPaise(inv.taxableAmountInr)),
    cgstInr: fromPaise(toPaise(inv.cgstInr)),
    sgstInr: fromPaise(toPaise(inv.sgstInr)),
    igstInr: fromPaise(toPaise(inv.igstInr)),
    totalAmountInr: fromPaise(toPaise(inv.totalAmountInr)),
    pdfUrl: `/api/v1/shipments/${inv.shipmentId}/invoice`,
    issuedAt: inv.issuedAt.toISOString(),
  };
}

interface InvoicePdfInput {
  invoiceNumber: string;
  issuedAt: Date;
  sacCode: string;
  sellerLegalName: string;
  sellerGstin: string;
  sellerAddress: string;
  sellerStateCode: string;
  buyerName: string;
  buyerGstin: string | null;
  placeOfSupplyCode: string;
  placeOfSupplyName: string;
  isIntraState: boolean;
  orderNumber: string;
  awbNumber: string | null;
  carrierName: string;
  serviceType: string;
  originCity: string;
  originState: string;
  destCity: string;
  destState: string;
  taxableAmountInr: string;
  cgstInr: string;
  sgstInr: string;
  igstInr: string;
  totalAmountInr: string;
}

async function renderInvoicePdfBuffer(input: InvoicePdfInput): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 40,
      info: {
        Title: `Tax Invoice ${input.invoiceNumber}`,
        Author: input.sellerLegalName,
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const left = 40;
    const width = 595.28 - 80;

    // Header
    doc.font('Helvetica-Bold').fontSize(16).text('TAX INVOICE', left, 40);
    doc
      .font('Helvetica')
      .fontSize(9)
      .text(`Invoice No: ${input.invoiceNumber}`, left + 300, 40, { width: 215, align: 'right' })
      .text(`Issue Date: ${input.issuedAt.toISOString().slice(0, 10)}`, left + 300, 54, {
        width: 215,
        align: 'right',
      })
      .text(`SAC Code: ${input.sacCode} (Courier Services)`, left + 300, 68, {
        width: 215,
        align: 'right',
      });

    // Supplier block
    doc.font('Helvetica-Bold').fontSize(10).text(input.sellerLegalName, left, 66);
    doc
      .font('Helvetica')
      .fontSize(8.5)
      .text(`GSTIN: ${input.sellerGstin}`, left, 80)
      .text(input.sellerAddress, left, 93, { width: 280 })
      .text(`State: Rajasthan (Code ${input.sellerStateCode})`, left, 118);

    doc.moveTo(left, 138).lineTo(left + width, 138).stroke();

    // Buyer & Shipment boxes
    doc.font('Helvetica-Bold').fontSize(9).text('BILLED TO (RECIPIENT)', left, 148);
    doc
      .font('Helvetica')
      .fontSize(8.5)
      .text(input.buyerName, left, 162, { width: 245 })
      .text(
        `GSTIN: ${input.buyerGstin ?? 'Unregistered / B2C'}`,
        left,
        175,
        { width: 245 },
      )
      .text(
        `Place of Supply: ${input.placeOfSupplyName} (${input.placeOfSupplyCode})`,
        left,
        188,
        { width: 245 },
      )
      .text(
        `Supply Type: ${input.isIntraState ? 'Intra-State (CGST 9% + SGST 9%)' : 'Inter-State (IGST 18%)'}`,
        left,
        201,
        { width: 245 },
      );

    const shipX = left + 265;
    doc.font('Helvetica-Bold').fontSize(9).text('SHIPMENT DETAILS', shipX, 148);
    doc
      .font('Helvetica')
      .fontSize(8.5)
      .text(`Order Number: ${input.orderNumber}`, shipX, 162, { width: 250 })
      .text(`AWB Number: ${input.awbNumber ?? 'Pending'}`, shipX, 175, { width: 250 })
      .text(`Carrier: ${input.carrierName} (${input.serviceType})`, shipX, 188, { width: 250 })
      .text(
        `Route: ${input.originCity}, ${input.originState} -> ${input.destCity}, ${input.destState}`,
        shipX,
        201,
        { width: 250 },
      );

    // Line-item table
    let y = 236;
    doc.rect(left, y, width, 22).fill('#F3F4F6');
    doc.fillColor('#111827').font('Helvetica-Bold').fontSize(8.5);
    doc.text('Description', left + 8, y + 7);
    doc.text('SAC', left + 230, y + 7);
    doc.text('Taxable (Rs.)', left + 280, y + 7, { width: 70, align: 'right' });
    doc.text('Tax Split (Rs.)', left + 355, y + 7, { width: 85, align: 'right' });
    doc.text('Total (Rs.)', left + 445, y + 7, { width: 65, align: 'right' });

    y += 28;
    const taxDesc = input.isIntraState
      ? `CGST 9%: ${input.cgstInr}\nSGST 9%: ${input.sgstInr}`
      : `IGST 18%: ${input.igstInr}`;

    doc.font('Helvetica').fontSize(8.5).fillColor('#111827');
    doc.text(
      `Multi-carrier courier & logistics service\n(${input.carrierName} - ${input.serviceType})`,
      left + 8,
      y,
      { width: 215 },
    );
    doc.text(input.sacCode, left + 230, y);
    doc.text(`Rs. ${input.taxableAmountInr}`, left + 280, y, { width: 70, align: 'right' });
    doc.text(taxDesc, left + 355, y, { width: 85, align: 'right' });
    doc.text(`Rs. ${input.totalAmountInr}`, left + 445, y, { width: 65, align: 'right' });

    y += 44;
    doc.moveTo(left, y).lineTo(left + width, y).stroke();

    // Summary Totals
    y += 14;
    const sumLabelX = left + 310;
    const sumValX = left + 425;
    const sumValW = 85;

    const addTotalRow = (label: string, val: string, bold = false) => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 10 : 9);
      doc.text(label, sumLabelX, y, { width: 110, align: 'right' });
      doc.text(`Rs. ${val}`, sumValX, y, { width: sumValW, align: 'right' });
      y += bold ? 18 : 15;
    };

    addTotalRow('Taxable Value:', input.taxableAmountInr);
    if (input.isIntraState) {
      addTotalRow('CGST (9%):', input.cgstInr);
      addTotalRow('SGST (9%):', input.sgstInr);
    } else {
      addTotalRow('IGST (18%):', input.igstInr);
    }
    doc.moveTo(sumLabelX, y - 2).lineTo(left + width, y - 2).stroke();
    y += 4;
    addTotalRow('Grand Total:', input.totalAmountInr, true);

    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor('#6B7280')
      .text(
        'This is a computer-generated GST Tax Invoice issued by MCA Kota Hub under SAC 996812.',
        left,
        760,
        { width, align: 'center' },
      );

    doc.end();
  });
}

async function buildAndStorePdfForInvoice(
  invoice: GstInvoice,
  shipment: {
    orderNumber: string;
    awbNumber: string | null;
    serviceType: string;
    originJson: Prisma.JsonValue;
    destJson: Prisma.JsonValue;
    carrier: { name: string };
    user: { name: string; vendorProfile: { businessName: string } | null };
  },
  storage: IStorageAdapter,
): Promise<{ storageKey: string; pdfBuffer: Buffer }> {
  const origin = shipment.originJson as unknown as AddressInfo;
  const dest = shipment.destJson as unknown as AddressInfo;
  const buyerName = shipment.user.vendorProfile?.businessName ?? shipment.user.name;
  const placeOfSupplyName = INDIAN_GST_STATE_CODES[invoice.placeOfSupplyCode] ?? 'Rajasthan';

  const pdfBuffer = await renderInvoicePdfBuffer({
    invoiceNumber: invoice.invoiceNumber,
    issuedAt: invoice.issuedAt,
    sacCode: invoice.sacCode,
    sellerLegalName: env.sellerLegalName,
    sellerGstin: invoice.sellerGstin,
    sellerAddress: env.sellerAddress,
    sellerStateCode: env.sellerStateCode,
    buyerName,
    buyerGstin: invoice.buyerGstin,
    placeOfSupplyCode: invoice.placeOfSupplyCode,
    placeOfSupplyName,
    isIntraState: invoice.isIntraState,
    orderNumber: shipment.orderNumber,
    awbNumber: shipment.awbNumber,
    carrierName: shipment.carrier.name,
    serviceType: shipment.serviceType,
    originCity: origin.city,
    originState: origin.state,
    destCity: dest.city,
    destState: dest.state,
    taxableAmountInr: fromPaise(toPaise(invoice.taxableAmountInr)),
    cgstInr: fromPaise(toPaise(invoice.cgstInr)),
    sgstInr: fromPaise(toPaise(invoice.sgstInr)),
    igstInr: fromPaise(toPaise(invoice.igstInr)),
    totalAmountInr: fromPaise(toPaise(invoice.totalAmountInr)),
  });

  const key = invoice.pdfUrl || `invoices/${invoice.invoiceNumber}.pdf`;
  const storageKey = await storage.putObject(key, pdfBuffer, 'application/pdf');
  return { storageKey, pdfBuffer };
}

/**
 * Idempotently issues or retrieves a GST Tax Invoice (`SAC 996812`) for a shipment.
 * Rejects uninvoiced `CANCELLED` shipments with `409`.
 */
export async function ensureInvoiceForShipment(
  shipmentId: string,
  storage: IStorageAdapter = createStorageAdapter(),
): Promise<{ invoice: GstInvoiceDto; pdfBuffer?: Buffer }> {
  const existing = await prisma.gstInvoice.findUnique({
    where: { shipmentId },
    include: {
      shipment: {
        include: {
          carrier: { select: { name: true } },
          user: { select: { name: true, vendorProfile: { select: { businessName: true } } } },
        },
      },
    },
  });

  if (existing) {
    try {
      const pdfBuffer = await storage.getObject(existing.pdfUrl);
      return { invoice: serializeGstInvoice(existing), pdfBuffer };
    } catch (err) {
      if (err instanceof StorageObjectNotFoundError) {
        const { pdfBuffer } = await buildAndStorePdfForInvoice(existing, existing.shipment, storage);
        return { invoice: serializeGstInvoice(existing), pdfBuffer };
      }
      throw err;
    }
  }

  let uploadedStorageKey: string | null = null;
  let generatedPdf: Buffer | undefined;

  try {
    const created = await prisma.$transaction(async (tx) => {
      // Lock shipment row to serialize concurrent first-time invoice generation
      const locked = await tx.$queryRaw<Array<{ id: string; canonical_status: string }>>`
        SELECT id, canonical_status FROM shipments WHERE id = ${shipmentId}::uuid FOR UPDATE
      `;
      if (locked.length === 0) {
        throw new InvoiceError(404, 'SHIPMENT_NOT_FOUND', 'Shipment not found');
      }

      const again = await tx.gstInvoice.findUnique({
        where: { shipmentId },
        include: {
          shipment: {
            include: {
              carrier: { select: { name: true } },
              user: { select: { name: true, vendorProfile: { select: { businessName: true } } } },
            },
          },
        },
      });
      if (again) {
        return { record: again, alreadyExisted: true };
      }

      if (locked[0].canonical_status === 'CANCELLED') {
        throw new InvoiceError(
          409,
          'SHIPMENT_CANCELLED',
          'Cannot generate a GST tax invoice for a cancelled shipment',
        );
      }

      const shipment = await tx.shipment.findUniqueOrThrow({
        where: { id: shipmentId },
        include: {
          carrier: { select: { name: true } },
          user: {
            select: {
              name: true,
              vendorProfile: { select: { businessName: true, gstin: true } },
            },
          },
        },
      });

      const seqRows = await tx.$queryRaw<Array<{ seq: bigint }>>`
        SELECT nextval('gst_invoice_seq') AS seq
      `;
      const issuedAt = new Date();
      const invoiceNumber = formatIndianFyInvoiceNumber(Number(seqRows[0].seq), issuedAt);

      const split = computeGstSplitPaise({
        customerPricePaise: toPaise(shipment.customerPriceInr),
        gstPaise: toPaise(shipment.gstInr),
        buyerGstin: shipment.user.vendorProfile?.gstin ?? null,
        sellerStateCode: env.sellerStateCode,
      });

      const pdfKey = `invoices/${invoiceNumber}.pdf`;
      const tempInvoice: GstInvoice = {
        id: 'pending',
        invoiceNumber,
        shipmentId: shipment.id,
        userId: shipment.userId,
        sacCode: '996812',
        sellerGstin: env.sellerGstin,
        buyerGstin: split.buyerGstin,
        placeOfSupplyCode: split.placeOfSupplyCode,
        isIntraState: split.isIntraState,
        taxableAmountInr: new Prisma.Decimal(fromPaise(split.taxableAmountPaise)),
        cgstInr: new Prisma.Decimal(fromPaise(split.cgstPaise)),
        sgstInr: new Prisma.Decimal(fromPaise(split.sgstPaise)),
        igstInr: new Prisma.Decimal(fromPaise(split.igstPaise)),
        totalAmountInr: new Prisma.Decimal(fromPaise(split.totalAmountPaise)),
        pdfUrl: pdfKey,
        issuedAt,
      };

      const { storageKey, pdfBuffer } = await buildAndStorePdfForInvoice(
        tempInvoice,
        shipment,
        storage,
      );
      uploadedStorageKey = storageKey;
      generatedPdf = pdfBuffer;

      const saved = await tx.gstInvoice.create({
        data: {
          invoiceNumber,
          shipmentId: shipment.id,
          userId: shipment.userId,
          sacCode: '996812',
          sellerGstin: env.sellerGstin,
          buyerGstin: split.buyerGstin,
          placeOfSupplyCode: split.placeOfSupplyCode,
          isIntraState: split.isIntraState,
          taxableAmountInr: fromPaise(split.taxableAmountPaise),
          cgstInr: fromPaise(split.cgstPaise),
          sgstInr: fromPaise(split.sgstPaise),
          igstInr: fromPaise(split.igstPaise),
          totalAmountInr: fromPaise(split.totalAmountPaise),
          pdfUrl: storageKey,
          issuedAt,
        },
        include: {
          shipment: {
            include: {
              carrier: { select: { name: true } },
              user: { select: { name: true, vendorProfile: { select: { businessName: true } } } },
            },
          },
        },
      });

      return { record: saved, alreadyExisted: false };
    });

    if (created.alreadyExisted && !generatedPdf) {
      try {
        generatedPdf = await storage.getObject(created.record.pdfUrl);
      } catch (err) {
        if (err instanceof StorageObjectNotFoundError) {
          const rebuilt = await buildAndStorePdfForInvoice(
            created.record,
            created.record.shipment,
            storage,
          );
          generatedPdf = rebuilt.pdfBuffer;
        } else {
          throw err;
        }
      }
    }

    return {
      invoice: serializeGstInvoice(created.record),
      pdfBuffer: generatedPdf,
    };
  } catch (err) {
    if (uploadedStorageKey) {
      await storage.deleteObject(uploadedStorageKey).catch(() => undefined);
    }
    throw err;
  }
}

export async function getShipmentInvoicePdfForActor(
  actor: { userId: string; role: UserRole },
  shipmentId: string,
  storage: IStorageAdapter = createStorageAdapter(),
): Promise<{ invoice: GstInvoiceDto; filename: string; pdfBuffer: Buffer }> {
  const shipment = await prisma.shipment.findUnique({
    where: { id: shipmentId },
    select: { id: true, userId: true, bookingChannel: true },
  });
  if (!shipment) {
    throw new InvoiceError(404, 'SHIPMENT_NOT_FOUND', 'Shipment not found');
  }

  const canAccess =
    actor.role === 'SUPER_ADMIN' ||
    (actor.role === 'HUB_OPERATOR' && shipment.bookingChannel === 'HUB_COUNTER') ||
    shipment.userId === actor.userId;
  if (!canAccess) {
    throw new InvoiceError(403, 'FORBIDDEN', 'You do not have permission to access this invoice');
  }

  const { invoice, pdfBuffer } = await ensureInvoiceForShipment(shipmentId, storage);
  const resolvedBuffer =
    pdfBuffer ?? (await storage.getObject(`invoices/${invoice.invoiceNumber}.pdf`));
  return {
    invoice,
    filename: `invoice-${invoice.invoiceNumber}.pdf`,
    pdfBuffer: resolvedBuffer,
  };
}

export async function listInvoicesForActor(
  actor: { userId: string; role: UserRole },
  query: { page: number; limit: number },
): Promise<GstInvoiceListResponseDto> {
  const where: Prisma.GstInvoiceWhereInput =
    actor.role === 'SUPER_ADMIN' ? {} : { userId: actor.userId };
  const skip = (query.page - 1) * query.limit;

  const [total, rows] = await Promise.all([
    prisma.gstInvoice.count({ where }),
    prisma.gstInvoice.findMany({
      where,
      include: { shipment: { select: { orderNumber: true, awbNumber: true } } },
      orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }],
      skip,
      take: query.limit,
    }),
  ]);

  return {
    invoices: rows.map(serializeGstInvoice),
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
    },
  };
}

export async function exportAdminInvoicesCsv(filters: {
  from?: string;
  to?: string;
}): Promise<string> {
  const issuedAtFilter: Prisma.DateTimeFilter = {};
  if (filters.from) {
    issuedAtFilter.gte = new Date(filters.from);
  }
  if (filters.to) {
    issuedAtFilter.lte = new Date(filters.to);
  }

  const invoices = await prisma.gstInvoice.findMany({
    where: filters.from || filters.to ? { issuedAt: issuedAtFilter } : {},
    include: { shipment: { select: { orderNumber: true, awbNumber: true } } },
    orderBy: [{ issuedAt: 'asc' }, { invoiceNumber: 'asc' }],
  });

  const headers = [
    'invoiceNumber',
    'issuedAt',
    'orderNumber',
    'awbNumber',
    'sacCode',
    'buyerGstin',
    'placeOfSupplyCode',
    'taxableAmountInr',
    'cgstInr',
    'sgstInr',
    'igstInr',
    'totalAmountInr',
  ] as const;

  const rows = invoices.map((inv) => [
    inv.invoiceNumber,
    inv.issuedAt.toISOString(),
    inv.shipment.orderNumber,
    inv.shipment.awbNumber ?? '',
    inv.sacCode,
    inv.buyerGstin ?? 'UNREGISTERED',
    inv.placeOfSupplyCode,
    fromPaise(toPaise(inv.taxableAmountInr)),
    fromPaise(toPaise(inv.cgstInr)),
    fromPaise(toPaise(inv.sgstInr)),
    fromPaise(toPaise(inv.igstInr)),
    fromPaise(toPaise(inv.totalAmountInr)),
  ]);

  return serializeCsv(headers, rows);
}
