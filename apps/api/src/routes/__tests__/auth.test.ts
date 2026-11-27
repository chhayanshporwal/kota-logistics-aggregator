import request from 'supertest';
import bcrypt from 'bcryptjs';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { app } from '../../app';
import { prisma } from '../../db/prisma';
import { env } from '../../config/env';

describe('Auth & RBAC API', () => {
  const createdUserIds: string[] = [];
  const testEmail = `test-retail-${Date.now()}@mca-kota.in`;
  const testPhone = `98${String(Date.now()).slice(-8)}`;
  const testPassword = 'Password@123';

  const inactiveEmail = `test-inactive-${Date.now()}@mca-kota.in`;
  const inactivePhone = `97${String(Date.now()).slice(-8)}`;

  beforeAll(async () => {
    const passwordHash = await bcrypt.hash(testPassword, 10);
    const inactiveUser = await prisma.user.create({
      data: {
        role: 'RETAIL_CUSTOMER',
        name: 'Inactive Test User',
        email: inactiveEmail,
        phone: inactivePhone,
        passwordHash,
        kycStatus: 'UNVERIFIED',
        isActive: false,
      },
    });
    createdUserIds.push(inactiveUser.id);
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await prisma.wallet.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await prisma.$disconnect();
  });

  it('fails fast when required JWT env vars are missing', () => {
    const prev = process.env.JWT_SECRET;
    delete process.env.JWT_SECRET;
    try {
      expect(() => env.jwtSecret).toThrow('Missing required environment variable: JWT_SECRET');
    } finally {
      process.env.JWT_SECRET = prev;
    }
  });

  it('registers a retail customer, initializes wallet with 0.00, and omits passwordHash', async () => {
    const res = await request(app).post('/api/v1/auth/register').send({
      name: 'Kota Retail User',
      email: testEmail,
      phone: testPhone,
      password: testPassword,
    });

    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('RETAIL_CUSTOMER');
    expect(res.body.user.email).toBe(testEmail.toLowerCase());
    expect(res.body.user.passwordHash).toBeUndefined();
    expect(res.body.wallet).toBeDefined();
    expect(res.body.wallet.balanceInr).toBe('0');
    expect(res.body.accessToken).toBeTruthy();
    expect(res.body.refreshToken).toBeTruthy();

    createdUserIds.push(res.body.user.id);
  });

  it('rejects duplicate email or phone registration with 409 Conflict', async () => {
    const dupEmailRes = await request(app).post('/api/v1/auth/register').send({
      name: 'Duplicate Email',
      email: testEmail,
      phone: '9611111111',
      password: testPassword,
    });
    expect(dupEmailRes.status).toBe(409);

    const dupPhoneRes = await request(app).post('/api/v1/auth/register').send({
      name: 'Duplicate Phone',
      email: `other-${Date.now()}@mca-kota.in`,
      phone: testPhone,
      password: testPassword,
    });
    expect(dupPhoneRes.status).toBe(409);
  });

  it('rejects invalid phone numbers on registration with 400', async () => {
    const res = await request(app).post('/api/v1/auth/register').send({
      name: 'Bad Phone User',
      email: `badphone-${Date.now()}@mca-kota.in`,
      phone: '12345',
      password: testPassword,
    });
    expect(res.status).toBe(400);
  });

  it('logs in via email and via phone', async () => {
    const emailRes = await request(app).post('/api/v1/auth/login').send({
      identifier: testEmail,
      password: testPassword,
    });
    expect(emailRes.status).toBe(200);
    expect(emailRes.body.accessToken).toBeTruthy();
    expect(emailRes.body.refreshToken).toBeTruthy();
    expect(emailRes.body.user.passwordHash).toBeUndefined();

    const phoneRes = await request(app).post('/api/v1/auth/login').send({
      identifier: testPhone,
      password: testPassword,
    });
    expect(phoneRes.status).toBe(200);
    expect(phoneRes.body.accessToken).toBeTruthy();
  });

  it('rejects invalid password with 401 and inactive account with 403', async () => {
    const badPassRes = await request(app).post('/api/v1/auth/login').send({
      identifier: testEmail,
      password: 'WrongPassword!1',
    });
    expect(badPassRes.status).toBe(401);

    const inactiveRes = await request(app).post('/api/v1/auth/login').send({
      identifier: inactiveEmail,
      password: testPassword,
    });
    expect(inactiveRes.status).toBe(403);
  });

  it('refreshes access token with valid refreshToken and rejects accessToken misuse', async () => {
    const loginRes = await request(app).post('/api/v1/auth/login').send({
      identifier: testEmail,
      password: testPassword,
    });

    const refreshRes = await request(app).post('/api/v1/auth/refresh').send({
      refreshToken: loginRes.body.refreshToken,
    });
    expect(refreshRes.status).toBe(200);
    expect(refreshRes.body.accessToken).toBeTruthy();

    // Misuse: passing accessToken to /refresh must fail
    const misuseRes = await request(app).post('/api/v1/auth/refresh').send({
      refreshToken: loginRes.body.accessToken,
    });
    expect(misuseRes.status).toBe(401);
  });

  it('protects /me against missing, invalid, or refresh tokens and returns user + wallet when valid', async () => {
    const noAuth = await request(app).get('/api/v1/auth/me');
    expect(noAuth.status).toBe(401);

    const badToken = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', 'Bearer not-a-real-jwt');
    expect(badToken.status).toBe(401);

    const loginRes = await request(app).post('/api/v1/auth/login').send({
      identifier: testEmail,
      password: testPassword,
    });

    // Misuse: passing refreshToken as Bearer access token must fail
    const refreshAsBearer = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${loginRes.body.refreshToken}`);
    expect(refreshAsBearer.status).toBe(401);

    const meRes = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${loginRes.body.accessToken}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body.user.email).toBe(testEmail.toLowerCase());
    expect(meRes.body.user.passwordHash).toBeUndefined();
    expect(meRes.body.wallet).toBeDefined();
  });

  it('enforces RBAC: 401 unauthenticated, 403 non-admin, 200 SUPER_ADMIN', async () => {
    const unauthRes = await request(app).get('/api/v1/admin/ping');
    expect(unauthRes.status).toBe(401);

    const retailLogin = await request(app).post('/api/v1/auth/login').send({
      identifier: testEmail,
      password: testPassword,
    });
    const retailAdminRes = await request(app)
      .get('/api/v1/admin/ping')
      .set('Authorization', `Bearer ${retailLogin.body.accessToken}`);
    expect(retailAdminRes.status).toBe(403);

    // Seeded Super Admin from Slice 3
    const adminLogin = await request(app).post('/api/v1/auth/login').send({
      identifier: 'admin@mca-kota.in',
      password: 'Admin@123',
    });
    expect(adminLogin.status).toBe(200);

    const adminPingRes = await request(app)
      .get('/api/v1/admin/ping')
      .set('Authorization', `Bearer ${adminLogin.body.accessToken}`);
    expect(adminPingRes.status).toBe(200);
    expect(adminPingRes.body).toEqual({ ok: true, role: 'SUPER_ADMIN' });
  });
});
