import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requireRole } from '../middleware/auth';
import {
  initiatePaymentOrder,
  PaymentGatewayError,
  verifyPaymentSignature,
} from '../services/paymentGateway.stub';
import {
  creditWallet,
  getWalletLedger,
  getWalletSummary,
  WalletError,
} from '../services/wallet.service';
import { wrap } from '../utils/asyncWrap';

const router = Router();

const ledgerQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const topupInitiateSchema = z.object({
  amountInr: z.coerce
    .number()
    .finite()
    .min(10, 'Minimum top-up amount is ₹10')
    .max(500_000, 'Maximum top-up amount is ₹5,00,000'),
  provider: z.enum(['RAZORPAY_STUB', 'CASHFREE_STUB']).optional(),
});

const topupConfirmSchema = z.object({
  amountInr: z.coerce
    .number()
    .finite()
    .min(10, 'Minimum top-up amount is ₹10')
    .max(500_000, 'Maximum top-up amount is ₹5,00,000'),
  gatewayOrderId: z.string().trim().min(1, 'gatewayOrderId is required'),
  gatewayPaymentId: z.string().trim().min(1, 'gatewayPaymentId is required'),
  gatewaySignature: z.string().trim().min(1, 'gatewaySignature is required'),
  provider: z.enum(['RAZORPAY_STUB', 'CASHFREE_STUB']).optional(),
});

router.use(authenticate, requireRole('RETAIL_CUSTOMER', 'VENDOR', 'SUPER_ADMIN'));

router.get(
  '/',
  wrap(async (req, res) => {
    try {
      const wallet = await getWalletSummary(req.user!.userId);
      res.json({ wallet });
    } catch (err) {
      if (err instanceof WalletError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      throw err;
    }
  }),
);

router.get(
  '/ledger',
  wrap(async (req, res) => {
    const parsed = ledgerQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    try {
      const result = await getWalletLedger(req.user!.userId, parsed.data);
      res.json(result);
    } catch (err) {
      if (err instanceof WalletError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      throw err;
    }
  }),
);

router.post(
  '/topup/initiate',
  wrap(async (req, res) => {
    const parsed = topupInitiateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    const order = initiatePaymentOrder({
      userId: req.user!.userId,
      amountInr: parsed.data.amountInr,
      purpose: 'WALLET_TOPUP',
      provider: parsed.data.provider,
    });

    res.status(201).json(order);
  }),
);

router.post(
  '/topup',
  wrap(async (req, res) => {
    const rawKey = req.header('Idempotency-Key')?.trim();
    if (!rawKey) {
      res.status(400).json({ error: 'Idempotency-Key header is required' });
      return;
    }

    const parsed = topupConfirmSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    try {
      verifyPaymentSignature({
        gatewayOrderId: parsed.data.gatewayOrderId,
        gatewayPaymentId: parsed.data.gatewayPaymentId,
        gatewaySignature: parsed.data.gatewaySignature,
        amountInr: parsed.data.amountInr,
      });

      const userId = req.user!.userId;
      const result = await creditWallet({
        userId,
        amountInr: parsed.data.amountInr,
        category: 'WALLET_TOPUP',
        idempotencyKey: `topup:${userId}:${rawKey}`,
        referenceId: parsed.data.gatewayPaymentId,
      });

      res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      if (err instanceof PaymentGatewayError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      if (err instanceof WalletError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      throw err;
    }
  }),
);

export { router as walletRouter };
