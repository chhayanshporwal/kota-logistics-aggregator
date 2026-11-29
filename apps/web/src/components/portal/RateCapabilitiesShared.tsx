'use client';

import { ShieldAlert, ShieldCheck, XCircle } from 'lucide-react';
import {
  DELIVERY_VERIFICATION_MODES,
  type DeliveryVerificationMode,
  type IneligibleCarrierDto,
  type RateComparisonOptionDto,
} from '@mca/shared';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';

export interface ShipmentRequirementsState {
  pieceCount: string;
  isOdaPincode: boolean;
  isFragile: boolean;
  isCritical: boolean;
  deliveryVerificationMode: DeliveryVerificationMode;
  insuranceOpted: boolean;
  specialHandlingNotes: string;
}

export const DEFAULT_SHIPMENT_REQUIREMENTS: ShipmentRequirementsState = {
  pieceCount: '1',
  isOdaPincode: false,
  isFragile: false,
  isCritical: false,
  deliveryVerificationMode: 'STANDARD',
  insuranceOpted: false,
  specialHandlingNotes: '',
};

const POD_LABELS: Record<DeliveryVerificationMode, string> = {
  STANDARD: 'Standard POD',
  OTP_VERIFIED: 'OTP on Delivery',
  SIGNATURE_PHOTO_POD: 'Signature + Photo POD',
};

interface ShipmentRequirementsControlsProps {
  idPrefix: string;
  value: ShipmentRequirementsState;
  onChange: (next: ShipmentRequirementsState) => void;
}

export function ShipmentRequirementsControls({
  idPrefix,
  value,
  onChange,
}: ShipmentRequirementsControlsProps) {
  const update = <K extends keyof ShipmentRequirementsState>(
    key: K,
    nextVal: ShipmentRequirementsState[K],
  ) => onChange({ ...value, [key]: nextVal });

  return (
    <div className="sm:col-span-2 lg:col-span-4 rounded-md border border-border bg-surface-muted/40 p-3 space-y-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <label
            htmlFor={`${idPrefix}-pieces`}
            className="block text-xs font-medium text-foreground"
          >
            Pieces
          </label>
          <Input
            id={`${idPrefix}-pieces`}
            type="number"
            min={1}
            max={500}
            value={value.pieceCount}
            onChange={(e) => update('pieceCount', e.target.value)}
            className="mt-1 font-mono"
          />
        </div>

        <div>
          <label
            htmlFor={`${idPrefix}-pod-mode`}
            className="block text-xs font-medium text-foreground"
          >
            Delivery Verification
          </label>
          <Select
            id={`${idPrefix}-pod-mode`}
            value={value.deliveryVerificationMode}
            onChange={(e) =>
              update('deliveryVerificationMode', e.target.value as DeliveryVerificationMode)
            }
            className="mt-1"
          >
            {DELIVERY_VERIFICATION_MODES.map((m) => (
              <option key={m} value={m}>
                {POD_LABELS[m]}
              </option>
            ))}
          </Select>
        </div>

        <div className="sm:col-span-2">
          <label
            htmlFor={`${idPrefix}-handling-notes`}
            className="block text-xs font-medium text-foreground"
          >
            Special Handling Notes (Optional)
          </label>
          <Input
            id={`${idPrefix}-handling-notes`}
            type="text"
            maxLength={300}
            placeholder="e.g. Glassware - keep upright, call on arrival"
            value={value.specialHandlingNotes}
            onChange={(e) => update('specialHandlingNotes', e.target.value)}
            className="mt-1"
          />
        </div>
      </div>

      <div className="flex flex-wrap gap-3 pt-1">
        <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-border bg-surface px-2.5 py-1.5 text-xs font-medium text-foreground">
          <input
            type="checkbox"
            checked={value.isOdaPincode}
            onChange={(e) => update('isOdaPincode', e.target.checked)}
            className="h-3.5 w-3.5 rounded border-border"
          />
          <span>ODA / Remote Area</span>
        </label>

        <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-border bg-surface px-2.5 py-1.5 text-xs font-medium text-foreground">
          <input
            type="checkbox"
            checked={value.isFragile}
            onChange={(e) => update('isFragile', e.target.checked)}
            className="h-3.5 w-3.5 rounded border-border"
          />
          <span>Fragile</span>
        </label>

        <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-border bg-surface px-2.5 py-1.5 text-xs font-medium text-foreground">
          <input
            type="checkbox"
            checked={value.isCritical}
            onChange={(e) => update('isCritical', e.target.checked)}
            className="h-3.5 w-3.5 rounded border-border"
          />
          <span>Critical / High-Security</span>
        </label>

        <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-primary/30 bg-primary/5 px-2.5 py-1.5 text-xs font-medium text-foreground">
          <input
            type="checkbox"
            checked={value.insuranceOpted}
            onChange={(e) => update('insuranceOpted', e.target.checked)}
            className="h-3.5 w-3.5 rounded border-border"
          />
          <ShieldCheck className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
          <span>Add Carrier Insurance (FOV)</span>
        </label>
      </div>
    </div>
  );
}

export function getRateExtraSurchargesTotal(opt: RateComparisonOptionDto): number {
  return (opt.docketFeeInr ?? 0) + (opt.odaFeeInr ?? 0) + (opt.oversizeFeeInr ?? 0);
}

export function IneligibleCarriersSeparator({
  ineligibleCarriers,
}: {
  ineligibleCarriers: IneligibleCarrierDto[];
}) {
  if (ineligibleCarriers.length === 0) return null;

  return (
    <section
      aria-label="Ineligible carriers missing requested requirements"
      className="mt-6 space-y-3 border-t-2 border-dashed border-border pt-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <ShieldAlert className="h-4 w-4 text-warning-foreground" aria-hidden="true" />
            Other Carriers — Missing Requested Requirements ({ineligibleCarriers.length})
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            These carriers do not support one or more features selected for this shipment
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
        {ineligibleCarriers.map((c) => (
          <div
            key={c.carrierId}
            className="flex flex-col justify-between rounded-lg border border-border/80 bg-surface-muted/60 p-3 text-xs opacity-85"
          >
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="font-semibold text-foreground">{c.carrierName}</p>
                  <p className="font-mono text-[11px] text-muted-foreground">
                    {c.carrierCode} • {c.segment}
                  </p>
                </div>
                <Badge variant="outline">Ineligible</Badge>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {c.missingCapabilities.map((gap) => (
                  <span
                    key={gap.code}
                    title={gap.detail}
                    className="inline-flex items-center gap-1 rounded border border-destructive/30 bg-destructive/10 px-2 py-0.5 text-[11px] font-medium text-destructive"
                  >
                    <XCircle className="h-3 w-3 shrink-0" aria-hidden="true" />
                    ✗ {gap.label}
                  </span>
                ))}
              </div>
            </div>

            <div className="mt-3 flex justify-end border-t border-border/60 pt-2">
              <Button type="button" size="sm" variant="outline" disabled>
                Not Eligible
              </Button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
