import jwt, { type SignOptions } from 'jsonwebtoken';
import type { UserRole } from '@prisma/client';
import { env } from '../config/env';

export interface AccessTokenPayload {
  sub: string;
  role: UserRole;
  type: 'access';
}

export interface RefreshTokenPayload {
  sub: string;
  role: UserRole;
  type: 'refresh';
}

export function signAccessToken(userId: string, role: UserRole): string {
  const payload: AccessTokenPayload = { sub: userId, role, type: 'access' };
  return jwt.sign(payload, env.jwtSecret, {
    expiresIn: env.jwtExpiresIn as SignOptions['expiresIn'],
  });
}

export function signRefreshToken(userId: string, role: UserRole): string {
  const payload: RefreshTokenPayload = { sub: userId, role, type: 'refresh' };
  return jwt.sign(payload, env.jwtRefreshSecret, {
    expiresIn: env.jwtRefreshExpiresIn as SignOptions['expiresIn'],
  });
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  const decoded = jwt.verify(token, env.jwtSecret) as Partial<AccessTokenPayload>;
  if (!decoded.sub || !decoded.role || decoded.type !== 'access') {
    throw new Error('Invalid access token');
  }
  return decoded as AccessTokenPayload;
}

export function verifyRefreshToken(token: string): RefreshTokenPayload {
  const decoded = jwt.verify(token, env.jwtRefreshSecret) as Partial<RefreshTokenPayload>;
  if (!decoded.sub || !decoded.role || decoded.type !== 'refresh') {
    throw new Error('Invalid refresh token');
  }
  return decoded as RefreshTokenPayload;
}
