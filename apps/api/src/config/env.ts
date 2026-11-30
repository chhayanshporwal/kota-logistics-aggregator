import path from 'path';
import dotenv from 'dotenv';

const WORKSPACE_ROOT = path.resolve(__dirname, '../../../../');

// Load workspace root .env when invoked directly (e.g., tsx / node dist)
dotenv.config({ path: path.resolve(WORKSPACE_ROOT, '.env') });

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value || value.trim().length === 0) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function parsePositiveOrZero(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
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
  get gstRatePct(): number {
    return parsePositiveOrZero(process.env.GST_RATE_PCT, 18);
  },
  get ewayBillThresholdInr(): number {
    return parsePositiveOrZero(process.env.EWAY_BILL_THRESHOLD_INR, 50000);
  },
  get kotaHubPincode(): string {
    return process.env.KOTA_HUB_PINCODE || '324005';
  },
  get allowedOriginPincodePrefixes(): string[] {
    const raw = process.env.ALLOWED_ORIGIN_PINCODE_PREFIXES || '324';
    const parsed = raw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    return parsed.length > 0 ? parsed : ['324'];
  },
  get storageProvider(): string {
    return process.env.STORAGE_PROVIDER || 'local';
  },
  get storageLocalPath(): string {
    return path.resolve(WORKSPACE_ROOT, process.env.STORAGE_LOCAL_PATH || './uploads');
  },
  get paymentStubSecret(): string {
    const secret = process.env.PAYMENT_STUB_SECRET;
    if (secret && secret.trim().length > 0) {
      return secret;
    }
    if (this.mockMode) {
      return 'mca-dev-payment-stub-secret';
    }
    throw new Error('Missing required environment variable: PAYMENT_STUB_SECRET');
  },
  get redisUrl(): string {
    return process.env.REDIS_URL || 'redis://localhost:6380';
  },
  get enableWorkers(): boolean {
    if (process.env.ENABLE_WORKERS === 'true') return true;
    if (process.env.ENABLE_WORKERS === 'false') return false;
    if (process.env.VITEST === 'true' || process.env.NODE_ENV === 'test') return false;
    return true;
  },
  get weightDiscrepancyToleranceKg(): number {
    return parsePositiveOrZero(process.env.WEIGHT_DISCREPANCY_TOLERANCE_KG, 0.05);
  },
  get trackingStaleHours(): number {
    return parsePositiveOrZero(process.env.TRACKING_STALE_HOURS, 12);
  },
  get trackCacheTtlSec(): number {
    return parsePositiveOrZero(process.env.TRACK_CACHE_TTL_SEC, 30);
  },
  get sellerGstin(): string {
    return (process.env.MCA_SELLER_GSTIN || '08AABCM1234K1Z5').trim().toUpperCase();
  },
  get sellerLegalName(): string {
    return (process.env.MCA_SELLER_LEGAL_NAME || 'MCA Logistics Kota Hub Pvt Ltd').trim();
  },
  get sellerStateCode(): string {
    return (process.env.MCA_SELLER_STATE_CODE || '08').trim();
  },
  get sellerAddress(): string {
    return (
      process.env.MCA_SELLER_ADDRESS ||
      'Plot 14, Vigyan Nagar Industrial Area, Kota, Rajasthan - 324005'
    ).trim();
  },
};
