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

  const numericFields: Array<{
    key: Exclude<keyof ConfigFormState, 'isActive' | 'integrationMode' | 'markupType' | 'credentialsJson'>;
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
