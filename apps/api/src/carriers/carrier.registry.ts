import type { PrismaClient } from '@prisma/client';
import type { ICarrierAdapter } from '@mca/shared';
import { CARRIER_PRESETS } from '../db/seedData';
import { MockCarrierAdapter } from './adapters/mock.adapter';

/**
 * Pluggable registry mapping carrier codes to ICarrierAdapter instances.
 * New carriers (15th+) register dynamically via `register()` without changing core services.
 */
export class CarrierRegistry {
  private readonly adapters = new Map<string, ICarrierAdapter>();

  register(adapter: ICarrierAdapter): void {
    const code = adapter.carrierCode.trim().toUpperCase();
    if (!code) {
      throw new Error('Carrier adapter code cannot be empty');
    }
    this.adapters.set(code, adapter);
  }

  get(carrierCode: string): ICarrierAdapter {
    const code = carrierCode.trim().toUpperCase();
    const adapter = this.adapters.get(code);
    if (!adapter) {
      throw new Error(`No adapter registered for carrier: ${code}`);
    }
    return adapter;
  }

  has(carrierCode: string): boolean {
    return this.adapters.has(carrierCode.trim().toUpperCase());
  }

  listCodes(): string[] {
    return Array.from(this.adapters.keys());
  }

  getAll(): ICarrierAdapter[] {
    return Array.from(this.adapters.values());
  }
}

/** Builds a registry initialized with MockCarrierAdapter for all 14 seeded presets. */
export function createPresetMockRegistry(): CarrierRegistry {
  const registry = new CarrierRegistry();
  for (const preset of CARRIER_PRESETS) {
    registry.register(
      new MockCarrierAdapter({
        carrierCode: preset.code,
        segment: preset.segment,
        rules: {
          volumetricDivisor: preset.volumetricDivisor,
          minWeightKg: Number(preset.minWeightKg),
          weightSlabKg: Number(preset.weightSlabKg),
          segment: preset.segment,
        },
      }),
    );
  }
  return registry;
}

/** Loads active carrier configs dynamically from PostgreSQL into a CarrierRegistry. */
export async function loadCarrierRegistryFromDb(prisma: PrismaClient): Promise<CarrierRegistry> {
  const carriers = await prisma.carrier.findMany({
    where: { isActive: true },
    include: { config: true },
  });

  const registry = new CarrierRegistry();
  for (const carrier of carriers) {
    if (!carrier.config) continue;
    registry.register(
      new MockCarrierAdapter({
        carrierCode: carrier.code,
        segment: carrier.segment,
        rules: {
          volumetricDivisor: carrier.config.volumetricDivisor,
          minWeightKg: Number(carrier.config.minWeightKg),
          weightSlabKg: Number(carrier.config.weightSlabKg),
          segment: carrier.segment,
        },
      }),
    );
  }
  return registry;
}
