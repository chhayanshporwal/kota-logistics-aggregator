import path from 'path';
import dotenv from 'dotenv';

// Load workspace root .env when invoked directly (e.g., tsx / node dist)
dotenv.config({ path: path.resolve(__dirname, '../../../../.env') });

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value || value.trim().length === 0) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export const env = {
  get jwtSecret(): string {
    return requireEnv('JWT_SECRET');
  },
  get jwtRefreshSecret(): string {
    return requireEnv('JWT_REFRESH_SECRET');
  },
  get jwtExpiresIn(): string {
    return process.env.JWT_EXPIRES_IN || '15m';
  },
  get jwtRefreshExpiresIn(): string {
    return process.env.JWT_REFRESH_EXPIRES_IN || '7d';
  },
  get encryptionKey(): string {
    return requireEnv('ENCRYPTION_KEY');
  },
  get webOrigin(): string {
    return process.env.WEB_ORIGIN || 'http://localhost:3000';
  },
  get mockMode(): boolean {
    return process.env.MOCK_MODE !== 'false';
  },
  get mockWebhookSecret(): string {
    return process.env.MOCK_WEBHOOK_SECRET || 'mca-mock-webhook-secret';
  },
};
