import type {
  AddressInfo,
  DeliveryVerificationMode,
  FulfillmentMode,
  PaymentMode,
  ServiceType,
} from '@mca/shared';
import bwipjs from 'bwip-js';
import PDFDocument from 'pdfkit';
import type { IStorageAdapter } from '../storage/storage.adapter';
import { createStorageAdapter } from '../storage/storage.adapter';

export interface ShippingLabelInput {
  orderNumber: string;
  awbNumber: string;
  carrierName: string;
  carrierCode: string;
  serviceType: ServiceType;
  fulfillmentMode: FulfillmentMode;
  paymentMode: PaymentMode;
  codAmountInr: string | null;
  declaredValueInr: string;
  ewayBillNo: string | null;
  declaredWeightKg: string;
  chargeableWeightKg: string;
  routingCode: string | null;
  origin: AddressInfo;
  destination: AddressInfo;
  pieceCount?: number;
  isFragile?: boolean;
  isCritical?: boolean;
  isOdaPincode?: boolean;
  deliveryVerificationMode?: DeliveryVerificationMode;
  specialHandlingNotes?: string | null;
  tamperEvidentSealNo?: string | null;
  insuranceOpted?: boolean;
}

function formatAddressLines(addr: AddressInfo): string {
  const street = addr.line2 ? `${addr.line1}, ${addr.line2}` : addr.line1;
  return `${addr.name}\n${street}\n${addr.city}, ${addr.state} - ${addr.pincode}\nPh: ${addr.phone}`;
}

/**
 * Renders a 4x6 inch (288pt x 432pt) thermal shipping label PDF with a Code128
 * barcode for `awbNumber` and stores it under `labels/<awbNumber>.pdf`.
 */
export async function generateAndStoreShippingLabel(
  input: ShippingLabelInput,
  storage: IStorageAdapter = createStorageAdapter(),
): Promise<{ storageKey: string; pdfBuffer: Buffer }> {
  const barcodePng = await bwipjs.toBuffer({
    bcid: 'code128',
    text: input.awbNumber,
    scale: 2,
    height: 11,
    includetext: true,
    textxalign: 'center',
  });

  const pdfBuffer = await new Promise<Buffer>((resolve, reject) => {
    // 4 x 6 inches at 72 pt/inch = 288 x 432 pt
    const doc = new PDFDocument({
      size: [288, 432],
      margin: 12,
      info: {
        Title: `Shipping Label ${input.awbNumber}`,
        Author: 'MCA Kota Hub',
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const contentWidth = 264;
    const left = 12;
    let y = 12;

    // Header band
    doc.rect(left, y, contentWidth, 34).stroke();
    doc.font('Helvetica-Bold').fontSize(10).text('MCA KOTA HUB', left + 6, y + 5, {
      width: 140,
      lineBreak: false,
    });
    doc.font('Helvetica').fontSize(7.5).text(`${input.carrierName} (${input.serviceType})`, left + 6, y + 18, {
      width: 170,
      lineBreak: false,
    });
    if (input.routingCode) {
      doc.font('Helvetica-Bold').fontSize(9).text(input.routingCode, left + 180, y + 11, {
        width: 78,
        align: 'right',
        lineBreak: false,
      });
    }
    y += 38;

    // Hub Drop-Off badge when applicable
    if (input.fulfillmentMode === 'HUB_DROP') {
      doc.rect(left, y, contentWidth, 22).fill('#111827');
      doc
        .fillColor('#FFFFFF')
        .font('Helvetica-Bold')
        .fontSize(8.5)
        .text(`KOTA HUB DROP-OFF  |  REF: ${input.orderNumber}`, left + 6, y + 7, {
          width: contentWidth - 12,
          align: 'center',
          lineBreak: false,
        });
      doc.fillColor('#000000');
      y += 26;
    }

    // Barcode block
    doc.rect(left, y, contentWidth, 68).stroke();
    doc.image(barcodePng, left + 18, y + 6, {
      fit: [contentWidth - 36, 46],
      align: 'center',
    });
    doc
      .font('Helvetica')
      .fontSize(7)
      .text(`Order: ${input.orderNumber}   |   AWB: ${input.awbNumber}`, left + 6, y + 55, {
        width: contentWidth - 12,
        align: 'center',
        lineBreak: false,
      });
    y += 72;

    // Payment & Weight Box
    const paymentLabel =
      input.paymentMode === 'COD'
        ? `COD - Collect Rs. ${input.codAmountInr ?? '0.00'}`
        : 'PREPAID';
    doc.rect(left, y, contentWidth, 38).stroke();
    doc.font('Helvetica-Bold').fontSize(9.5).text(paymentLabel, left + 6, y + 5, {
      width: contentWidth - 12,
      lineBreak: false,
    });
    doc
      .font('Helvetica')
      .fontSize(7.5)
      .text(
        `Actual: ${input.declaredWeightKg} kg  |  Chargeable: ${input.chargeableWeightKg} kg  |  Val: Rs. ${input.declaredValueInr}`,
        left + 6,
        y + 18,
        { width: contentWidth - 12, lineBreak: false },
      );
    if (input.ewayBillNo) {
      doc
        .font('Helvetica-Bold')
        .fontSize(7.5)
        .text(`e-Way Bill: ${input.ewayBillNo}`, left + 6, y + 28, {
          width: contentWidth - 12,
          lineBreak: false,
        });
    }
    y += 42;

    // Handling, Security, POD & FOV Strip (Zero Freight Prices)
    const handlingBadges: string[] = [];
    if (input.isCritical) handlingBadges.push('CRITICAL / HIGH SECURITY');
    if (input.isFragile) handlingBadges.push('FRAGILE - HANDLE WITH CARE');
    if (input.deliveryVerificationMode === 'OTP_VERIFIED') handlingBadges.push('OTP POD');
    else if (input.deliveryVerificationMode === 'SIGNATURE_PHOTO_POD') {
      handlingBadges.push('SIGNATURE POD');
    }
    if (input.insuranceOpted) handlingBadges.push('INSURED (FOV)');
    if (input.isOdaPincode) handlingBadges.push('ODA');
    if ((input.pieceCount ?? 1) > 1) handlingBadges.push(`PCS: ${input.pieceCount}`);
    if (input.tamperEvidentSealNo) handlingBadges.push(`SEAL: ${input.tamperEvidentSealNo}`);

    const cleanNotes = input.specialHandlingNotes?.trim() || null;
    if (handlingBadges.length > 0 || cleanNotes) {
      const stripHeight = cleanNotes ? 32 : 20;
      doc.rect(left, y, contentWidth, stripHeight).stroke();
      if (handlingBadges.length > 0) {
        doc
          .font('Helvetica-Bold')
          .fontSize(7)
          .text(handlingBadges.join('  |  '), left + 5, y + 4, {
            width: contentWidth - 10,
            lineBreak: false,
            ellipsis: true,
          });
      }
      if (cleanNotes) {
        doc
          .font('Helvetica')
          .fontSize(6.5)
          .text(`Note: ${cleanNotes}`, left + 5, y + 16, {
            width: contentWidth - 10,
            lineBreak: false,
            ellipsis: true,
          });
      }
      y += stripHeight + 4;
    }

    // Receiver (TO)
    const toHeight = input.fulfillmentMode === 'HUB_DROP' ? 80 : 90;
    doc.rect(left, y, contentWidth, toHeight).stroke();
    doc.font('Helvetica-Bold').fontSize(8).text('DELIVER TO:', left + 6, y + 5);
    doc.font('Helvetica').fontSize(8.5).text(formatAddressLines(input.destination), left + 6, y + 16, {
      width: contentWidth - 12,
      height: toHeight - 20,
      ellipsis: true,
    });
    y += toHeight + 4;

    // Sender (FROM)
    const remainingHeight = Math.max(56, 420 - y);
    doc.rect(left, y, contentWidth, remainingHeight).stroke();
    doc.font('Helvetica-Bold').fontSize(7.5).text('FROM (RETURN ADDRESS):', left + 6, y + 5);
    doc.font('Helvetica').fontSize(7.5).text(formatAddressLines(input.origin), left + 6, y + 15, {
      width: contentWidth - 12,
      height: remainingHeight - 18,
      ellipsis: true,
    });

    doc.end();
  });

  const storageKey = await storage.putObject(
    `labels/${input.awbNumber}.pdf`,
    pdfBuffer,
    'application/pdf',
  );
  return { storageKey, pdfBuffer };
}
