import { Router, type NextFunction, type Request, type Response } from 'express';
import { Prisma } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { prisma } from '../db/prisma';
import { authenticate } from '../middleware/auth';
import { signAccessToken, signRefreshToken, verifyRefreshToken } from '../utils/jwt';

const router = Router();

// Express 4 does not forward rejected async handlers automatically
const wrap =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) =>
    Promise.resolve(fn(req, res, next)).catch(next);

const registerSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100),
  email: z.string().trim().toLowerCase().email('Invalid email address'),
  phone: z
    .string()
    .trim()
    .regex(/^[6-9]\d{9}$/, 'Phone must be a valid 10-digit Indian mobile number'),
  password: z.string().min(8, 'Password must be at least 8 characters').max(100),
});

const loginSchema = z
  .object({
    identifier: z.string().trim().min(1).optional(),
    email: z.string().trim().min(1).optional(),
    phone: z.string().trim().min(1).optional(),
    password: z.string().min(1, 'Password is required'),
  })
  .refine((data) => Boolean(data.identifier || data.email || data.phone), {
    message: 'Email or phone identifier is required',
  });

const refreshSchema = z.object({
  refreshToken: z.string().min(1, 'Refresh token is required'),
});

const publicUserSelect = {
  id: true,
  role: true,
  name: true,
  email: true,
  phone: true,
  kycStatus: true,
  isActive: true,
  createdAt: true,
} as const;

router.post(
  '/register',
  wrap(async (req, res) => {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    const { name, email, phone, password } = parsed.data;
    const passwordHash = await bcrypt.hash(password, 10);

    try {
      const result = await prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: {
            role: 'RETAIL_CUSTOMER',
            name,
            email,
            phone,
            passwordHash,
            kycStatus: 'UNVERIFIED',
            isActive: true,
          },
          select: publicUserSelect,
        });

        const wallet = await tx.wallet.create({
          data: {
            userId: user.id,
            balanceInr: '0.00',
            holdAmountInr: '0.00',
            creditLimitInr: '0.00',
          },
          select: {
            id: true,
            balanceInr: true,
            holdAmountInr: true,
            creditLimitInr: true,
          },
        });

        return { user, wallet };
      });

      const accessToken = signAccessToken(result.user.id, result.user.role);
      const refreshToken = signRefreshToken(result.user.id, result.user.role);

      res.status(201).json({
        user: result.user,
        wallet: result.wallet,
        accessToken,
        refreshToken,
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        res.status(409).json({ error: 'An account with this email or phone already exists' });
        return;
      }
      throw err;
    }
  }),
);

router.post(
  '/login',
  wrap(async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    const rawIdentifier = (parsed.data.identifier ?? parsed.data.email ?? parsed.data.phone)!.trim();
    const isEmail = rawIdentifier.includes('@');

    const user = await prisma.user.findUnique({
      where: isEmail ? { email: rawIdentifier.toLowerCase() } : { phone: rawIdentifier },
      select: { ...publicUserSelect, passwordHash: true },
    });

    if (!user) {
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }

    const passwordValid = await bcrypt.compare(parsed.data.password, user.passwordHash);
    if (!passwordValid) {
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }

    if (!user.isActive) {
      res.status(403).json({ error: 'Account is inactive' });
      return;
    }

    const accessToken = signAccessToken(user.id, user.role);
    const refreshToken = signRefreshToken(user.id, user.role);

    res.json({
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        role: user.role,
        name: user.name,
        email: user.email,
        phone: user.phone,
        kycStatus: user.kycStatus,
        isActive: user.isActive,
        createdAt: user.createdAt,
      },
    });
  }),
);

router.post(
  '/refresh',
  wrap(async (req, res) => {
    const parsed = refreshSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
      return;
    }

    try {
      const payload = verifyRefreshToken(parsed.data.refreshToken);
      const user = await prisma.user.findUnique({
        where: { id: payload.sub },
        select: { id: true, role: true, isActive: true },
      });

      if (!user || !user.isActive) {
        res.status(401).json({ error: 'User not found or inactive' });
        return;
      }

      const accessToken = signAccessToken(user.id, user.role);
      res.json({ accessToken });
    } catch {
      res.status(401).json({ error: 'Invalid or expired refresh token' });
    }
  }),
);

router.get(
  '/me',
  authenticate,
  wrap(async (req, res) => {
    const user = await prisma.user.findUnique({
      where: { id: req.user!.userId },
      select: {
        ...publicUserSelect,
        wallet: {
          select: {
            id: true,
            balanceInr: true,
            holdAmountInr: true,
            creditLimitInr: true,
          },
        },
      },
    });

    if (!user || !user.isActive) {
      res.status(401).json({ error: 'User not found or inactive' });
      return;
    }

    const { wallet, ...profile } = user;
    res.json({ user: profile, wallet });
  }),
);

export { router as authRouter };
