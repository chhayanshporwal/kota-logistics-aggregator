import type { NextFunction, Request, Response } from 'express';
import type { UserRole } from '@prisma/client';
import { verifyAccessToken } from '../utils/jwt';

export interface AuthenticatedUser {
  userId: string;
  role: UserRole;
}

declare module 'express-serve-static-core' {
  interface Request {
    user?: AuthenticatedUser;
  }
}

function parseBearerToken(req: Request): string | null | 'MALFORMED' {
  const header = req.headers.authorization;
  if (!header) return null;
  if (!header.startsWith('Bearer ')) return 'MALFORMED';
  const token = header.slice('Bearer '.length).trim();
  return token ? token : 'MALFORMED';
}

/**
 * Verifies the Bearer access token and attaches `req.user`.
 * Rejects missing, malformed, expired, or non-access tokens with 401.
 */
export function authenticate(req: Request, res: Response, next: NextFunction): void {
  const token = parseBearerToken(req);
  if (!token || token === 'MALFORMED') {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  try {
    const payload = verifyAccessToken(token);
    req.user = { userId: payload.sub, role: payload.role };
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired access token' });
  }
}

/**
 * Attaches `req.user` when a valid Bearer token is provided; continues as Guest if no
 * Authorization header is present. Rejects invalid/expired Bearer tokens with 401 so
 * authenticated clients trigger token refresh instead of silently falling back to Guest.
 */
export function optionalAuthenticate(req: Request, res: Response, next: NextFunction): void {
  const token = parseBearerToken(req);
  if (token === null) {
    next();
    return;
  }
  if (token === 'MALFORMED') {
    res.status(401).json({ error: 'Invalid or expired access token' });
    return;
  }

  try {
    const payload = verifyAccessToken(token);
    req.user = { userId: payload.sub, role: payload.role };
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired access token' });
  }
}

/**
 * Enforces that `req.user.role` matches one of `allowedRoles`.
 * Returns 401 if unauthenticated, 403 on role mismatch.
 */
export function requireRole(...allowedRoles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (!allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: 'Forbidden: insufficient permissions' });
      return;
    }
    next();
  };
}
