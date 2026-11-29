'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { AlertCircle, CheckCircle2, KeyRound } from 'lucide-react';
import {
  INTEGRATION_MODES,
  MARKUP_TYPES,
  type IntegrationMode,
  type MarkupType,
} from '@mca/shared';
import {
  ApiError,
  updateCarrierConfig,
  type AdminCarrierDto,
  type UpdateCarrierConfigInput,
} from '@/lib/api';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Switch } from '@/components/ui/Switch';

interface CarrierConfigModalProps {
  carrier: AdminCarrierDto | null;
  onClose: () => void;
  onSaved: (updated: AdminCarrierDto) => void;
}

interface ConfigFormState {
  isActive: boolean;
  integrationMode: IntegrationMode;
  volumetricDivisor: string;
  minWeightKg: string;
  weightSlabKg: string;
  markupType: MarkupType;
  retailMarkup: string;
  vendorMarkup: string;
  hubHandlingFee: string;
  codFeePct: string;
  codFeeMin: string;
  carrierRemitDays: string;
  vendorPayoutDays: string;
  rtoChargePct: string;
  liabilityCapInr: string;
  claimWindowDays: string;
  disputeWindowHrs: string;
  supportsFragile: boolean;
  supportsCriticalCargo: boolean;
  supportsOtpPod: boolean;
  supportsSignaturePhotoPod: boolean;
  supportsMultiPiece: boolean;
  supportsOda: boolean;
  supportsOversize: boolean;
  maxWeightKg: string;
  fuelSurchargePct: string;
  docketFeeInr: string;
  odaSurchargeInr: string;
  oversizeThresholdCm: string;
  oversizeFeeInr: string;
  fragileHandlingFeeInr: string;
  criticalSecurityFeeInr: string;
  otpPodFeeInr: string;
  insuranceAvailable: boolean;
  insuranceRatePct: string;
  insuranceMinFeeInr: string;
  maxInsuredValueInr: string;
  credentialsJson: string;
}

function toInitialState(c: AdminCarrierDto): ConfigFormState {
  return {
    isActive: c.isActive,
    integrationMode: c.integrationMode,
    volumetricDivisor: String(c.config.volumetricDivisor),
    minWeightKg: c.config.minWeightKg,
    weightSlabKg: c.config.weightSlabKg,
    markupType: c.config.markupType,
    retailMarkup: c.config.retailMarkup,
    vendorMarkup: c.config.vendorMarkup,
    hubHandlingFee: c.config.hubHandlingFee,
    codFeePct: c.config.codFeePct,
    codFeeMin: c.config.codFeeMin,
    carrierRemitDays: String(c.config.carrierRemitDays),
    vendorPayoutDays: String(c.config.vendorPayoutDays),
    rtoChargePct: c.config.rtoChargePct,
    liabilityCapInr: c.config.liabilityCapInr,
    claimWindowDays: String(c.config.claimWindowDays),
    disputeWindowHrs: String(c.config.disputeWindowHrs),
    supportsFragile: c.config.supportsFragile ?? true,
    supportsCriticalCargo: c.config.supportsCriticalCargo ?? false,
    supportsOtpPod: c.config.supportsOtpPod ?? false,
    supportsSignaturePhotoPod: c.config.supportsSignaturePhotoPod ?? true,
    supportsMultiPiece: c.config.supportsMultiPiece ?? false,
    supportsOda: c.config.supportsOda ?? true,
    supportsOversize: c.config.supportsOversize ?? true,
    maxWeightKg: c.config.maxWeightKg ?? '',
    fuelSurchargePct: c.config.fuelSurchargePct ?? '0.00',
    docketFeeInr: c.config.docketFeeInr ?? '0.00',
    odaSurchargeInr: c.config.odaSurchargeInr ?? '0.00',
    oversizeThresholdCm: String(c.config.oversizeThresholdCm ?? 120),
    oversizeFeeInr: c.config.oversizeFeeInr ?? '0.00',
    fragileHandlingFeeInr: c.config.fragileHandlingFeeInr ?? '0.00',
    criticalSecurityFeeInr: c.config.criticalSecurityFeeInr ?? '0.00',
    otpPodFeeInr: c.config.otpPodFeeInr ?? '0.00',
    insuranceAvailable: c.config.insuranceAvailable ?? false,
    insuranceRatePct: c.config.insuranceRatePct ?? '1.00',
    insuranceMinFeeInr: c.config.insuranceMinFeeInr ?? '50.00',
    maxInsuredValueInr: c.config.maxInsuredValueInr ?? '100000.00',
    credentialsJson: '',
  };
}

export function CarrierConfigModal({ carrier, onClose, onSaved }: CarrierConfigModalProps) {
  const [form, setForm] = useState<ConfigFormState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (carrier) {
      setForm(toInitialState(carrier));
      setError(null);
      setSuccessMsg(null);
    } else {
      setForm(null);
    }
  }, [carrier]);

  if (!carrier || !form) return null;

  const currentForm = form;
  const setField = <K extends keyof ConfigFormState>(key: K, value: ConfigFormState[K]) => {
    setForm((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!carrier) return;
    setError(null);
    setSuccessMsg(null);

    let parsedCredentials: Record<string, unknown> | undefined;
    if (currentForm.credentialsJson.trim().length > 0) {
      try {
        const parsed = JSON.parse(currentForm.credentialsJson) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          setError('Credentials must be a valid JSON object (e.g. {"apiKey": "..."}).');
          return;
        }
        parsedCredentials = parsed as Record<string, unknown>;
      } catch {
        setError('Invalid JSON format in API Credentials field.');
        return;
      }
    }

    const payload: UpdateCarrierConfigInput = {
      isActive: currentForm.isActive,
      integrationMode: currentForm.integrationMode,
      volumetricDivisor: Number(currentForm.volumetricDivisor),
      minWeightKg: Number(currentForm.minWeightKg),
      weightSlabKg: Number(currentForm.weightSlabKg),
      markupType: currentForm.markupType,
      retailMarkup: Number(currentForm.retailMarkup),
      vendorMarkup: Number(currentForm.vendorMarkup),
      hubHandlingFee: Number(currentForm.hubHandlingFee),
      codFeePct: Number(currentForm.codFeePct),
      codFeeMin: Number(currentForm.codFeeMin),
      carrierRemitDays: Number(currentForm.carrierRemitDays),
      vendorPayoutDays: Number(currentForm.vendorPayoutDays),
      rtoChargePct: Number(currentForm.rtoChargePct),
      liabilityCapInr: Number(currentForm.liabilityCapInr),
      claimWindowDays: Number(currentForm.claimWindowDays),
      disputeWindowHrs: Number(currentForm.disputeWindowHrs),
      supportsFragile: currentForm.supportsFragile,
      supportsCriticalCargo: currentForm.supportsCriticalCargo,
      supportsOtpPod: currentForm.supportsOtpPod,
      supportsSignaturePhotoPod: currentForm.supportsSignaturePhotoPod,
      supportsMultiPiece: currentForm.supportsMultiPiece,
      supportsOda: currentForm.supportsOda,
      supportsOversize: currentForm.supportsOversize,
      maxWeightKg: currentForm.maxWeightKg.trim() ? Number(currentForm.maxWeightKg) : null,
      fuelSurchargePct: Number(currentForm.fuelSurchargePct),
      docketFeeInr: Number(currentForm.docketFeeInr),
      odaSurchargeInr: Number(currentForm.odaSurchargeInr),
      oversizeThresholdCm: Number(currentForm.oversizeThresholdCm),
      oversizeFeeInr: Number(currentForm.oversizeFeeInr),
      fragileHandlingFeeInr: Number(currentForm.fragileHandlingFeeInr),
      criticalSecurityFeeInr: Number(currentForm.criticalSecurityFeeInr),
      otpPodFeeInr: Number(currentForm.otpPodFeeInr),
      insuranceAvailable: currentForm.insuranceAvailable,
      insuranceRatePct: Number(currentForm.insuranceRatePct),
      insuranceMinFeeInr: Number(currentForm.insuranceMinFeeInr),
      maxInsuredValueInr: Number(currentForm.maxInsuredValueInr),
    };
    if (parsedCredentials) payload.credentials = parsedCredentials;

    setIsSaving(true);
    try {
      const updated = await updateCarrierConfig(carrier.id, payload);
      setSuccessMsg('Contract terms saved. Preset banner cleared for this carrier.');
      setField('credentialsJson', '');
      onSaved(updated);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update carrier configuration.');
    } finally {
      setIsSaving(false);
    }
  }

  type NumericFieldKey =
    | 'volumetricDivisor'
    | 'minWeightKg'
    | 'weightSlabKg'
    | 'retailMarkup'
    | 'vendorMarkup'
    | 'hubHandlingFee'
    | 'codFeePct'
    | 'codFeeMin'
    | 'carrierRemitDays'
    | 'vendorPayoutDays'
    | 'rtoChargePct'
    | 'liabilityCapInr'
    | 'claimWindowDays'
    | 'disputeWindowHrs';

  const numericFields: Array<{
    key: NumericFieldKey;
    label: string;
    step?: string;
  }> = [
    { key: 'volumetricDivisor', label: 'Volumetric Divisor', step: '1' },
    { key: 'minWeightKg', label: 'Min Weight (kg)', step: '0.001' },
    { key: 'weightSlabKg', label: 'Weight Slab (kg)', step: '0.001' },
    { key: 'retailMarkup', label: 'Retail Markup', step: '0.01' },
    { key: 'vendorMarkup', label: 'Vendor Markup', step: '0.01' },
    { key: 'hubHandlingFee', label: 'Hub Handling Fee (₹)', step: '0.01' },
    { key: 'codFeePct', label: 'COD Fee (%)', step: '0.01' },
    { key: 'codFeeMin', label: 'COD Min Fee (₹)', step: '0.01' },
    { key: 'carrierRemitDays', label: 'Carrier Remit (days)', step: '1' },
    { key: 'vendorPayoutDays', label: 'Vendor Payout (days)', step: '1' },
    { key: 'rtoChargePct', label: 'RTO Charge (%)', step: '0.01' },
    { key: 'liabilityCapInr', label: 'Liability Cap (₹)', step: '0.01' },
    { key: 'claimWindowDays', label: 'Claim Window (days)', step: '1' },
    { key: 'disputeWindowHrs', label: 'Dispute Window (hrs)', step: '1' },
  ];

  const capabilityToggles: Array<{
    key:
      | 'supportsFragile'
      | 'supportsCriticalCargo'
      | 'supportsOtpPod'
      | 'supportsSignaturePhotoPod'
      | 'supportsMultiPiece'
      | 'supportsOda'
      | 'supportsOversize';
    label: string;
  }> = [
    { key: 'supportsFragile', label: 'Supports Fragile' },
    { key: 'supportsCriticalCargo', label: 'Supports Critical Cargo' },
    { key: 'supportsOtpPod', label: 'Supports OTP POD' },
    { key: 'supportsSignaturePhotoPod', label: 'Supports Sig + Photo POD' },
    { key: 'supportsMultiPiece', label: 'Supports Multi-Piece' },
    { key: 'supportsOda', label: 'Supports ODA' },
    { key: 'supportsOversize', label: 'Supports Oversize' },
  ];

  const surchargeFields: Array<{
    key:
      | 'fuelSurchargePct'
      | 'docketFeeInr'
      | 'odaSurchargeInr'
      | 'oversizeThresholdCm'
      | 'oversizeFeeInr'
      | 'fragileHandlingFeeInr'
      | 'criticalSecurityFeeInr'
      | 'otpPodFeeInr';
    label: string;
    step: string;
  }> = [
    { key: 'fuelSurchargePct', label: 'Fuel Surcharge (%)', step: '0.01' },
    { key: 'docketFeeInr', label: 'Docket Fee (₹)', step: '0.01' },
    { key: 'odaSurchargeInr', label: 'ODA Surcharge (₹)', step: '0.01' },
    { key: 'oversizeThresholdCm', label: 'Oversize Threshold (cm)', step: '1' },
    { key: 'oversizeFeeInr', label: 'Oversize Fee (₹)', step: '0.01' },
    { key: 'fragileHandlingFeeInr', label: 'Fragile Handling (₹)', step: '0.01' },
    { key: 'criticalSecurityFeeInr', label: 'Critical Security (₹)', step: '0.01' },
    { key: 'otpPodFeeInr', label: 'OTP POD Fee (₹)', step: '0.01' },
  ];

  return (
    <Dialog
      open={Boolean(carrier)}
      onClose={onClose}
      title={`Configure ${carrier.name} (${carrier.code})`}
      description="Saving updates live pricing, weight calculations, and clears the preset flag."
    >
      <form onSubmit={handleSubmit} className="space-y-5">
        {error && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}
        {successMsg && (
          <div
            role="status"
            className="flex items-start gap-2 rounded-md border border-success-foreground/20 bg-success p-3 text-xs text-success-foreground"
          >
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{successMsg}</span>
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 rounded-md border border-border bg-surface-muted/40 p-3 sm:grid-cols-3">
          <div className="flex items-center justify-between gap-2 sm:flex-col sm:items-start">
            <label htmlFor="cfg-active" className="text-xs font-medium text-foreground">
              Carrier Active
            </label>
            <Switch
              id="cfg-active"
              checked={currentForm.isActive}
              onCheckedChange={(checked) => setField('isActive', checked)}
              ariaLabel="Carrier active status"
            />
          </div>

          <div>
            <label htmlFor="cfg-mode" className="block text-xs font-medium text-foreground">
              Integration Mode
            </label>
            <Select
              id="cfg-mode"
              value={currentForm.integrationMode}
              onChange={(e) => setField('integrationMode', e.target.value as IntegrationMode)}
              className="mt-1"
            >
              {INTEGRATION_MODES.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </Select>
          </div>

          <div>
            <label htmlFor="cfg-markup-type" className="block text-xs font-medium text-foreground">
              Markup Type
            </label>
            <Select
              id="cfg-markup-type"
              value={currentForm.markupType}
              onChange={(e) => setField('markupType', e.target.value as MarkupType)}
              className="mt-1"
            >
              {MARKUP_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </Select>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {numericFields.map((item) => (
            <div key={item.key}>
              <label htmlFor={`cfg-${item.key}`} className="block text-xs font-medium text-foreground">
                {item.label}
              </label>
              <Input
                id={`cfg-${item.key}`}
                type="number"
                step={item.step}
                value={currentForm[item.key]}
                onChange={(e) => setField(item.key, e.target.value)}
                className="mt-1 font-mono tabular-nums"
                required
              />
            </div>
          ))}
        </div>

        {/* Capabilities Section */}
        <section className="space-y-3 rounded-md border border-border bg-surface-muted/30 p-3">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-foreground">
            Capabilities &amp; Weight Limit
          </h3>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            {capabilityToggles.map((cap) => (
              <div
                key={cap.key}
                className="flex items-center justify-between gap-2 rounded border border-border bg-surface px-2.5 py-2"
              >
                <label htmlFor={`cfg-${cap.key}`} className="text-xs font-medium text-foreground">
                  {cap.label}
                </label>
                <Switch
                  id={`cfg-${cap.key}`}
                  checked={currentForm[cap.key]}
                  onCheckedChange={(checked) => setField(cap.key, checked)}
                  ariaLabel={cap.label}
                />
              </div>
            ))}
            <div>
              <label htmlFor="cfg-maxWeightKg" className="block text-xs font-medium text-foreground">
                Max Weight (kg, opt.)
              </label>
              <Input
                id="cfg-maxWeightKg"
                type="number"
                step="0.01"
                placeholder="Unlimited"
                value={currentForm.maxWeightKg}
                onChange={(e) => setField('maxWeightKg', e.target.value)}
                className="mt-1 font-mono tabular-nums"
              />
            </div>
          </div>
        </section>

        {/* Surcharges & Security Fees Section */}
        <section className="space-y-3 rounded-md border border-border bg-surface-muted/30 p-3">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-foreground">
            Surcharges &amp; Security Fees
          </h3>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {surchargeFields.map((sf) => (
              <div key={sf.key}>
                <label htmlFor={`cfg-${sf.key}`} className="block text-xs font-medium text-foreground">
                  {sf.label}
                </label>
                <Input
                  id={`cfg-${sf.key}`}
                  type="number"
                  step={sf.step}
                  value={currentForm[sf.key]}
                  onChange={(e) => setField(sf.key, e.target.value)}
                  className="mt-1 font-mono tabular-nums"
                  required
                />
              </div>
            ))}
          </div>
        </section>

        {/* Carrier Insurance (FOV) Section */}
        <section className="space-y-3 rounded-md border border-border bg-surface-muted/30 p-3">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-foreground">
            Carrier Insurance (FOV)
          </h3>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="flex items-center justify-between gap-2 rounded border border-border bg-surface px-2.5 py-2">
              <label htmlFor="cfg-insuranceAvailable" className="text-xs font-medium text-foreground">
                FOV Available
              </label>
              <Switch
                id="cfg-insuranceAvailable"
                checked={currentForm.insuranceAvailable}
                onCheckedChange={(checked) => setField('insuranceAvailable', checked)}
                ariaLabel="FOV Insurance Available"
              />
            </div>
            <div>
              <label htmlFor="cfg-insuranceRatePct" className="block text-xs font-medium text-foreground">
                FOV Rate (%)
              </label>
              <Input
                id="cfg-insuranceRatePct"
                type="number"
                step="0.01"
                value={currentForm.insuranceRatePct}
                onChange={(e) => setField('insuranceRatePct', e.target.value)}
                className="mt-1 font-mono tabular-nums"
                required
              />
            </div>
            <div>
              <label htmlFor="cfg-insuranceMinFeeInr" className="block text-xs font-medium text-foreground">
                FOV Min Fee (₹)
              </label>
              <Input
                id="cfg-insuranceMinFeeInr"
                type="number"
                step="0.01"
                value={currentForm.insuranceMinFeeInr}
                onChange={(e) => setField('insuranceMinFeeInr', e.target.value)}
                className="mt-1 font-mono tabular-nums"
                required
              />
            </div>
            <div>
              <label htmlFor="cfg-maxInsuredValueInr" className="block text-xs font-medium text-foreground">
                Max Insured Value (₹)
              </label>
              <Input
                id="cfg-maxInsuredValueInr"
                type="number"
                step="0.01"
                value={currentForm.maxInsuredValueInr}
                onChange={(e) => setField('maxInsuredValueInr', e.target.value)}
                className="mt-1 font-mono tabular-nums"
                required
              />
            </div>
          </div>
        </section>

        <div className="rounded-md border border-border p-3">
          <div className="flex items-center justify-between">
            <label
              htmlFor="cfg-credentials"
              className="flex items-center gap-1.5 text-xs font-medium text-foreground"
            >
              <KeyRound className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
              API Credentials (Write-Only, AES-256-GCM Encrypted)
            </label>
            <span className="text-xs text-muted-foreground">
              {carrier.hasCredentials ? 'Configured — enter JSON to rotate' : 'Not configured'}
            </span>
          </div>
          <textarea
            id="cfg-credentials"
            rows={3}
            value={currentForm.credentialsJson}
            onChange={(e) => setField('credentialsJson', e.target.value)}
            placeholder='Leave blank to keep existing. Example: {"apiKey": "...", "clientId": "..."}'
            className="mt-2 w-full rounded-md border border-border bg-surface p-2 font-mono text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          />
        </div>

        <div className="flex justify-end gap-2 border-t border-border pt-4">
          <Button variant="outline" onClick={onClose} disabled={isSaving}>
            Cancel
          </Button>
          <Button type="submit" disabled={isSaving}>
            {isSaving ? 'Saving...' : 'Save Contract Terms'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
