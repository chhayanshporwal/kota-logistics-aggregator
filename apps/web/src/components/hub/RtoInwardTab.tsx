'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  PackagePlus,
  RotateCcw,
  UserCheck,
} from 'lucide-react';
import type { ShipmentDto } from '@mca/shared';
import {
  ApiError,
  fetchHubIntakeOptions,
  handoverRtoToVendorApi,
  intakeExternalReturnApi,
  scanRtoInwardApi,
  type HubIntakeOptionsDto,
} from '@/lib/api';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';

export function RtoInwardTab() {
  const [options, setOptions] = useState<HubIntakeOptionsDto>({ carriers: [], vendors: [] });

  // Section 1: RTO Inward Scan
  const [rtoInwardId, setRtoInwardId] = useState('');
  const [inwardBusy, setInwardBusy] = useState(false);
  const [inwardMsg, setInwardMsg] = useState<string | null>(null);
  const [inwardErr, setInwardErr] = useState<string | null>(null);

  // Section 2: RTO Handover to Vendor
  const [handoverId, setHandoverId] = useState('');
  const [handoverBusy, setHandoverBusy] = useState(false);
  const [handoverMsg, setHandoverMsg] = useState<string | null>(null);
  const [handoverErr, setHandoverErr] = useState<string | null>(null);

  // Section 3: External Vendor-Label Return Intake
  const [vendorUserId, setVendorUserId] = useState('');
  const [carrierId, setCarrierId] = useState('');
  const [externalAwb, setExternalAwb] = useState('');
  const [actualWeightKg, setActualWeightKg] = useState('');
  const [notes, setNotes] = useState('');
  const [extBusy, setExtBusy] = useState(false);
  const [extResult, setExtResult] = useState<{
    shipment: ShipmentDto;
    chargedInr: string;
  } | null>(null);
  const [extErr, setExtErr] = useState<string | null>(null);

  const loadOptions = useCallback(async () => {
    try {
      const data = await fetchHubIntakeOptions();
      setOptions(data);
      setVendorUserId((prev) => prev || data.vendors[0]?.id || '');
      setCarrierId((prev) => prev || data.carriers[0]?.id || '');
    } catch {
      // keep manual UUID fallback if options fail to load
    }
  }, []);

  useEffect(() => {
    void loadOptions();
  }, [loadOptions]);

  async function handleRtoInward(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setInwardErr(null);
    setInwardMsg(null);
    const trimmed = rtoInwardId.trim();
    if (trimmed.length < 2) {
      setInwardErr('Enter a valid AWB or Order Number.');
      return;
    }
    setInwardBusy(true);
    try {
      const res = await scanRtoInwardApi(trimmed);
      setInwardMsg(
        `Scanned ${res.shipment.awbNumber ?? res.shipment.orderNumber} into RTO_RECEIVED_AT_HUB` +
          (res.rtoDebitedInr ? ` (₹${res.rtoDebitedInr} RTO charge applied).` : '.'),
      );
      setRtoInwardId('');
    } catch (err) {
      setInwardErr(err instanceof ApiError ? err.message : 'RTO inward scan failed.');
    } finally {
      setInwardBusy(false);
    }
  }

  async function handleRtoHandover(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setHandoverErr(null);
    setHandoverMsg(null);
    const trimmed = handoverId.trim();
    if (trimmed.length < 2) {
      setHandoverErr('Enter a valid AWB or Order Number.');
      return;
    }
    setHandoverBusy(true);
    try {
      const res = await handoverRtoToVendorApi(trimmed);
      setHandoverMsg(
        `Handed over ${res.shipment.awbNumber ?? res.shipment.orderNumber} (${res.shipment.canonicalStatus}).`,
      );
      setHandoverId('');
    } catch (err) {
      setHandoverErr(err instanceof ApiError ? err.message : 'RTO handover failed.');
    } finally {
      setHandoverBusy(false);
    }
  }

  async function handleExternalReturn(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setExtErr(null);
    setExtResult(null);

    const weight = Number(actualWeightKg);
    if (!vendorUserId.trim() || !carrierId.trim() || externalAwb.trim().length < 3) {
      setExtErr('Select vendor, carrier, and enter a valid external AWB.');
      return;
    }
    if (!Number.isFinite(weight) || weight <= 0) {
      setExtErr('Enter a valid positive weight in kg.');
      return;
    }

    setExtBusy(true);
    try {
      const res = await intakeExternalReturnApi({
        vendorUserId: vendorUserId.trim(),
        carrierId: carrierId.trim(),
        externalAwb: externalAwb.trim(),
        actualWeightKg: weight,
        notes: notes.trim() || undefined,
      });
      setExtResult({ shipment: res.shipment, chargedInr: res.chargedInr });
      setExternalAwb('');
      setActualWeightKg('');
      setNotes('');
    } catch (err) {
      setExtErr(err instanceof ApiError ? err.message : 'External return intake failed.');
    } finally {
      setExtBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {/* 1. RTO Inward Scan */}
        <section
          aria-label="RTO inward scan"
          className="rounded-lg border border-border bg-surface p-4 shadow-sm sm:p-6"
        >
          <div className="flex items-center gap-2 text-primary">
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-foreground">RTO Inward Scan</h2>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            Scan returning RTO parcel into Kota Hub (
            <span className="font-mono">RTO_RECEIVED_AT_HUB</span>) and apply carrier RTO tariff.
          </p>

          {inwardErr && (
            <div
              role="alert"
              className="mt-3 flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive"
            >
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{inwardErr}</span>
            </div>
          )}
          {inwardMsg && (
            <div
              role="status"
              className="mt-3 flex items-center gap-2 rounded-md border border-success-foreground/20 bg-success p-3 text-xs text-success-foreground"
            >
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{inwardMsg}</span>
            </div>
          )}

          <form onSubmit={handleRtoInward} className="mt-4 space-y-3">
            <div>
              <label htmlFor="rto-inward-id" className="block text-xs font-medium text-foreground">
                Returning AWB / Order Number *
              </label>
              <Input
                id="rto-inward-id"
                placeholder="Scan or type DTDC-... / MCA-..."
                value={rtoInwardId}
                onChange={(e) => setRtoInwardId(e.target.value)}
                disabled={inwardBusy}
                className="mt-1.5 font-mono"
              />
            </div>
            <Button type="submit" disabled={inwardBusy} className="w-full">
              {inwardBusy ? 'Scanning RTO Inward...' : 'Mark RTO Received at Hub'}
            </Button>
          </form>
        </section>

        {/* 2. RTO Handover to Vendor */}
        <section
          aria-label="RTO handover to vendor"
          className="rounded-lg border border-border bg-surface p-4 shadow-sm sm:p-6"
        >
          <div className="flex items-center gap-2 text-primary">
            <UserCheck className="h-4 w-4" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-foreground">RTO Handover to Vendor</h2>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            Confirm physical handover of <span className="font-mono">RTO_RECEIVED_AT_HUB</span>{' '}
            parcel back to vendor (<span className="font-mono">RTO_DELIVERED_TO_VENDOR</span>).
          </p>

          {handoverErr && (
            <div
              role="alert"
              className="mt-3 flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive"
            >
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{handoverErr}</span>
            </div>
          )}
          {handoverMsg && (
            <div
              role="status"
              className="mt-3 flex items-center gap-2 rounded-md border border-success-foreground/20 bg-success p-3 text-xs text-success-foreground"
            >
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{handoverMsg}</span>
            </div>
          )}

          <form onSubmit={handleRtoHandover} className="mt-4 space-y-3">
            <div>
              <label htmlFor="rto-handover-id" className="block text-xs font-medium text-foreground">
                RTO AWB / Order Number *
              </label>
              <Input
                id="rto-handover-id"
                placeholder="Scan or type DTDC-... / MCA-..."
                value={handoverId}
                onChange={(e) => setHandoverId(e.target.value)}
                disabled={handoverBusy}
                className="mt-1.5 font-mono"
              />
            </div>
            <Button type="submit" variant="outline" disabled={handoverBusy} className="w-full">
              {handoverBusy ? 'Recording Handover...' : 'Confirm Vendor Handover'}
            </Button>
          </form>
        </section>
      </div>

      {/* 3. External Vendor-Label Consolidation */}
      <section
        aria-label="External vendor-label return intake"
        className="rounded-lg border border-border bg-surface p-4 shadow-sm sm:p-6"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-primary">
            <PackagePlus className="h-4 w-4" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-foreground">
              External Vendor-Label Return Intake
            </h2>
          </div>
          <Badge variant="outline">FR-RET-03 Hub Consolidation</Badge>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          Log marketplace-generated return parcels dropped at Kota Hub, bill{' '}
          <span className="font-mono">hub_handling_fee + 18% GST</span>, and queue in Manifests.
        </p>

        {extErr && (
          <div
            role="alert"
            className="mt-3 flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive"
          >
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{extErr}</span>
          </div>
        )}
        {extResult && (
          <div
            role="status"
            className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-success-foreground/20 bg-success p-3 text-xs text-success-foreground"
          >
            <span>
              Logged external return{' '}
              <span className="font-mono font-bold">{extResult.shipment.awbNumber}</span> (
              {extResult.shipment.orderNumber}). Charged ₹{extResult.chargedInr} hub handling fee
              and queued in Manifests.
            </span>
            <Badge variant="success">{extResult.shipment.canonicalStatus}</Badge>
          </div>
        )}

        <form onSubmit={handleExternalReturn} className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <label htmlFor="ext-vendor" className="block text-xs font-medium text-foreground">
              Vendor *
            </label>
            {options.vendors.length > 0 ? (
              <Select
                id="ext-vendor"
                value={vendorUserId}
                onChange={(e) => setVendorUserId(e.target.value)}
                disabled={extBusy}
                className="mt-1.5"
              >
                {options.vendors.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.businessName ?? v.name}
                  </option>
                ))}
              </Select>
            ) : (
              <Input
                id="ext-vendor"
                placeholder="Vendor User UUID"
                value={vendorUserId}
                onChange={(e) => setVendorUserId(e.target.value)}
                disabled={extBusy}
                className="mt-1.5 font-mono"
              />
            )}
          </div>

          <div>
            <label htmlFor="ext-carrier" className="block text-xs font-medium text-foreground">
              Carrier *
            </label>
            {options.carriers.length > 0 ? (
              <Select
                id="ext-carrier"
                value={carrierId}
                onChange={(e) => setCarrierId(e.target.value)}
                disabled={extBusy}
                className="mt-1.5"
              >
                {options.carriers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} (Fee ₹{c.hubHandlingFeeInr})
                  </option>
                ))}
              </Select>
            ) : (
              <Input
                id="ext-carrier"
                placeholder="Carrier UUID"
                value={carrierId}
                onChange={(e) => setCarrierId(e.target.value)}
                disabled={extBusy}
                className="mt-1.5 font-mono"
              />
            )}
          </div>

          <div>
            <label htmlFor="ext-awb" className="block text-xs font-medium text-foreground">
              External AWB *
            </label>
            <Input
              id="ext-awb"
              placeholder="e.g. AMZ-RET-998877"
              value={externalAwb}
              onChange={(e) => setExternalAwb(e.target.value)}
              disabled={extBusy}
              className="mt-1.5 font-mono"
            />
          </div>

          <div>
            <label htmlFor="ext-weight" className="block text-xs font-medium text-foreground">
              Actual Weight (kg) *
            </label>
            <Input
              id="ext-weight"
              type="number"
              step="0.001"
              min="0.001"
              placeholder="0.750"
              value={actualWeightKg}
              onChange={(e) => setActualWeightKg(e.target.value)}
              disabled={extBusy}
              className="mt-1.5 font-mono"
            />
          </div>

          <div>
            <label htmlFor="ext-notes" className="block text-xs font-medium text-foreground">
              Notes
            </label>
            <Input
              id="ext-notes"
              placeholder="Marketplace ref"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              disabled={extBusy}
              className="mt-1.5"
            />
          </div>

          <div className="sm:col-span-2 lg:col-span-5">
            <Button type="submit" disabled={extBusy}>
              <PackagePlus className="h-4 w-4" aria-hidden="true" />
              {extBusy ? 'Logging External Return...' : 'Log External Return & Bill Hub Fee'}
            </Button>
          </div>
        </form>
      </section>
    </div>
  );
}
