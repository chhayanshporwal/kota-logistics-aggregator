import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import type { PaymentInitiateResponseDto, PaymentStubProvider } from '@mca/shared';
import { env } from '../config/env';

export class PaymentGatewayError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400,
  ) {
    super(message);
    this.name = 'PaymentGatewayError';
  }
}

export function signStubPayment(
  gatewayOrderId: string,
  gatewayPaymentId: string,
  amountPaise: number,
  secret: string = env.paymentStubSecret,
): string {
  return createHmac('sha256', secret)
    .update(`${gatewayOrderId}|${gatewayPaymentId}|${amountPaise}`)
    .digest('hex');
}

export interface InitiatePaymentOrderInput {
  userId: string;
  amountInr: number;
  purpose?: 'WALLET_TOPUP' | 'SHIPMENT_BOOKING';
  provider?: PaymentStubProvider;
}

/**
 * Razorpay/Cashfree-style payment gateway stub.
 * Returns a signed order payload; in MOCK_MODE=true includes stub confirmation
 * credentials so local testing and UI flows complete without external gateway keys.
 */
export function initiatePaymentOrder(
  input: InitiatePaymentOrderInput,
): PaymentInitiateResponseDto {
  if (!Number.isFinite(input.amountInr) || input.amountInr <= 0) {
    throw new PaymentGatewayError('Payment amount must be greater than 0', 400);
  }

  const amountPaise = Math.round(input.amountInr * 100);
  const provider: PaymentStubProvider = input.provider ?? 'RAZORPAY_STUB';
  const gatewayOrderId = `order_stub_${randomBytes(8).toString('hex')}`;

  const response: PaymentInitiateResponseDto = {
    gatewayOrderId,
    provider,
    amountInr: amountPaise / 100,
    currency: 'INR',
  };

  if (env.mockMode) {
    const gatewayPaymentId = `pay_stub_${randomBytes(8).toString('hex')}`;
    response.stubConfirmation = {
      gatewayPaymentId,
      gatewaySignature: signStubPayment(gatewayOrderId, gatewayPaymentId, amountPaise),
    };
  }

  return response;
}

export interface VerifyPaymentSignatureInput {
  gatewayOrderId: string;
  gatewayPaymentId: string;
  gatewaySignature: string;
  amountInr: number;
}

/** Verifies HMAC-SHA256 gateway payment signature using constant-time comparison. */
export function verifyPaymentSignature(input: VerifyPaymentSignatureInput): void {
  const orderId = input.gatewayOrderId.trim();
  const paymentId = input.gatewayPaymentId.trim();
  const signature = input.gatewaySignature.trim();

  if (!orderId || !paymentId || !signature || !Number.isFinite(input.amountInr) || input.amountInr <= 0) {
    throw new PaymentGatewayError('Invalid payment verification payload', 400);
  }

  const amountPaise = Math.round(input.amountInr * 100);
  const expected = signStubPayment(orderId, paymentId, amountPaise);

  const providedBuf = Buffer.from(signature, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');

  if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
    throw new PaymentGatewayError('Invalid payment gateway signature', 400);
  }
}
