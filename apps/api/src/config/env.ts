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
};
