import { env } from '../config/env';

export class OriginRegionError extends Error {
  public readonly statusCode = 400;
  public readonly code = 'ORIGIN_OUTSIDE_SERVICE_AREA';

  constructor(message: string) {
    super(message);
    this.name = 'OriginRegionError';
  }
}

/**
 * Validates that pickup origin pincode matches configured Kota / district service prefixes.
 */
export function assertAllowedOriginPincode(pincode: string): void {
  const clean = pincode.trim();
  const prefixes = env.allowedOriginPincodePrefixes;
  const matched = prefixes.some((prefix) => clean.startsWith(prefix));
  if (!matched) {
    const label = prefixes.map((p) => `${p}xxx`).join(', ');
    throw new OriginRegionError(
      prefixes.length === 1 && prefixes[0] === '324'
        ? 'Currently serving Kota (324xxx) origin pickups only'
        : `Currently serving (${label}) origin pickups only`,
    );
  }
}
