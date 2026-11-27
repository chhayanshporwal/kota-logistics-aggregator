'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Scale,
  ScanBarcode,
} from 'lucide-react';
import { ApiError, scanHubInward, type InwardScanResponseDto } from '@/lib/api';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/Table';

export function InwardScanTab() {
  const barcodeRef = useRef<HTMLInputElement>(null);

  const [identifier, setIdentifier] = useState('');
  const [actualWeightKg, setActualWeightKg] = useState('');
  const [lengthCm, setLengthCm] = useState('');
  const [widthCm, setWidthCm] = useState('');
  const [heightCm, setHeightCm] = useState('');

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<InwardScanResponseDto | null>(null);
  const [recentScans, setRecentScans] = useState<InwardScanResponseDto[]>([]);

  useEffect(() => {
    barcodeRef.current?.focus();
  }, []);

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);

    const trimmedId = identifier.trim();
    const weight = Number(actualWeightKg);
    if (trimmedId.length < 2) {
      setError('Scan or enter a valid AWB or Order Number.');
      barcodeRef.current?.focus();
      return;
    }
    if (!Number.isFinite(weight) || weight <= 0) {
      setError('Enter a valid positive actual weight in kg.');
      return;
    }

    const dimParts = [lengthCm.trim(), widthCm.trim(), heightCm.trim()].filter(Boolean);
    if (dimParts.length > 0 && dimParts.length < 3) {
      setError('Provide all three dimensions (L, W, H in cm) or leave all three blank.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await scanHubInward({
        identifier: trimmedId,
        actualWeightKg: weight,
        ...(dimParts.length === 3
          ? {
              lengthCm: Number(lengthCm),
              widthCm: Number(widthCm),
              heightCm: Number(heightCm),
            }
          : {}),
      });

      setLastResult(res);
      setRecentScans((prev) => [res, ...prev.filter((r) => r.shipment.id !== res.shipment.id)].slice(0, 20));
      setIdentifier('');
      setActualWeightKg('');
      setLengthCm('');
      setWidthCm('');
      setHeightCm('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to complete inward hub scan.');
    } finally {
      setIsSubmitting(false);
      barcodeRef.current?.focus();
    }
  }

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Scanner Form */}
        <section
          aria-label="Inward barcode and weight audit form"
          className="rounded-lg border border-border bg-surface p-4 shadow-sm sm:p-6 lg:col-span-5"
        >
          <div className="flex items-center gap-2 text-primary">
            <ScanBarcode className="h-4 w-4" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-foreground">Inward Barcode &amp; Weight Audit</h2>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            Scan parcel AWB or Order Number and record scale weight to transition to{' '}
            <span className="font-mono font-medium text-foreground">RECEIVED_AT_HUB</span>.
          </p>

          {error && (
            <div
              role="alert"
              className="mt-4 flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-4 space-y-4">
            <div>
              <label htmlFor="hub-scan-identifier" className="block text-xs font-medium text-foreground">
                AWB / Order Barcode *
              </label>
              <Input
                ref={barcodeRef}
                id="hub-scan-identifier"
                type="text"
                autoComplete="off"
                placeholder="Scan or type DTDC-... / MCA-..."
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                disabled={isSubmitting}
                required
                className="mt-1.5 font-mono"
              />
            </div>

            <div>
              <label htmlFor="hub-actual-weight" className="block text-xs font-medium text-foreground">
                Actual Scale Weight (kg) *
              </label>
              <Input
                id="hub-actual-weight"
                type="number"
                step="0.001"
                min="0.001"
                placeholder="e.g. 1.250"
                value={actualWeightKg}
                onChange={(e) => setActualWeightKg(e.target.value)}
                disabled={isSubmitting}
                required
                className="mt-1.5 font-mono"
              />
            </div>

            <div>
              <p className="text-xs font-medium text-foreground">
                Actual Dimensions (cm, optional)
              </p>
              <div className="mt-1.5 grid grid-cols-3 gap-2">
                <Input
                  aria-label="Actual Length (cm)"
                  type="number"
                  step="0.1"
                  min="0.1"
                  placeholder="L"
                  value={lengthCm}
                  onChange={(e) => setLengthCm(e.target.value)}
                  disabled={isSubmitting}
                  className="font-mono"
                />
                <Input
                  aria-label="Actual Width (cm)"
                  type="number"
                  step="0.1"
                  min="0.1"
                  placeholder="W"
                  value={widthCm}
                  onChange={(e) => setWidthCm(e.target.value)}
                  disabled={isSubmitting}
                  className="font-mono"
                />
                <Input
                  aria-label="Actual Height (cm)"
                  type="number"
                  step="0.1"
                  min="0.1"
                  placeholder="H"
                  value={heightCm}
                  onChange={(e) => setHeightCm(e.target.value)}
                  disabled={isSubmitting}
                  className="font-mono"
                />
              </div>
            </div>

            <Button type="submit" disabled={isSubmitting} className="w-full">
              <Scale className="h-4 w-4" aria-hidden="true" />
              {isSubmitting ? 'Recording Inward Scan...' : 'Record Inward Scan'}
            </Button>
          </form>
        </section>

        {/* Latest Scan Outcome */}
        <section
          aria-label="Latest scan verification result"
          className="rounded-lg border border-border bg-surface p-4 shadow-sm sm:p-6 lg:col-span-7"
        >
          <h2 className="text-sm font-semibold text-foreground">Scan Result</h2>

          {!lastResult ? (
            <div className="flex h-52 flex-col items-center justify-center text-center text-xs text-muted-foreground">
              <ScanBarcode className="mb-2 h-8 w-8" aria-hidden="true" />
              <p className="font-medium text-foreground">Ready for inward scanning</p>
              <p className="mt-1">
                Scan a parcel barcode to verify weight against carrier volumetric &amp; slab rules.
              </p>
            </div>
          ) : lastResult.discrepancy ? (
            <div
              role="status"
              className="mt-4 space-y-4 rounded-lg border border-warning-border bg-warning p-4 text-warning-foreground"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="h-5 w-5 shrink-0" aria-hidden="true" />
                  <div>
                    <p className="text-sm font-bold">Weight Discrepancy Flagged</p>
                    <p className="font-mono text-xs">
                      {lastResult.shipment.awbNumber ?? lastResult.shipment.orderNumber} •{' '}
                      {lastResult.shipment.carrierName}
                    </p>
                  </div>
                </div>
                <Badge variant="warning">HOLD: ₹{lastResult.discrepancy.differentialInr}</Badge>
              </div>

              <dl className="grid grid-cols-2 gap-3 border-t border-warning-border/50 pt-3 text-xs sm:grid-cols-4">
                <div>
                  <dt className="opacity-80">Declared Chargeable</dt>
                  <dd className="font-mono font-semibold">
                    {lastResult.discrepancy.declaredChargeableKg} kg
                  </dd>
                </div>
                <div>
                  <dt className="opacity-80">Actual Chargeable</dt>
                  <dd className="font-mono font-semibold">
                    {lastResult.discrepancy.actualChargeableKg} kg
                  </dd>
                </div>
                <div>
                  <dt className="opacity-80">Wallet Hold Placed</dt>
                  <dd className="font-mono font-semibold">
                    ₹{lastResult.discrepancy.differentialInr}
                  </dd>
                </div>
                <div>
                  <dt className="opacity-80">Status</dt>
                  <dd className="font-mono font-semibold">{lastResult.shipment.canonicalStatus}</dd>
                </div>
              </dl>
            </div>
          ) : (
            <div
              role="status"
              className="mt-4 space-y-4 rounded-lg border border-success-foreground/20 bg-success p-4 text-success-foreground"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="h-5 w-5 shrink-0" aria-hidden="true" />
                  <div>
                    <p className="text-sm font-bold">Weight Verified</p>
                    <p className="font-mono text-xs">
                      {lastResult.shipment.awbNumber ?? lastResult.shipment.orderNumber} •{' '}
                      {lastResult.shipment.carrierName}
                    </p>
                  </div>
                </div>
                <Badge variant="success">{lastResult.shipment.canonicalStatus}</Badge>
              </div>

              <dl className="grid grid-cols-2 gap-3 border-t border-success-foreground/20 pt-3 text-xs sm:grid-cols-3">
                <div>
                  <dt className="opacity-80">Declared Chargeable</dt>
                  <dd className="font-mono font-semibold">
                    {lastResult.shipment.chargeableWeightKg} kg
                  </dd>
                </div>
                <div>
                  <dt className="opacity-80">Actual Chargeable</dt>
                  <dd className="font-mono font-semibold">{lastResult.actualChargeableKg} kg</dd>
                </div>
                <div>
                  <dt className="opacity-80">Destination</dt>
                  <dd className="font-semibold">
                    {lastResult.shipment.destJson.city}, {lastResult.shipment.destJson.pincode}
                  </dd>
                </div>
              </dl>
            </div>
          )}
        </section>
      </div>

      {/* Recent Session Scans */}
      {recentScans.length > 0 && (
        <section
          aria-label="Recent session inward scans"
          className="rounded-lg border border-border bg-surface"
        >
          <div className="border-b border-border px-4 py-3">
            <h3 className="text-sm font-semibold text-foreground">
              Session Inward Scans ({recentScans.length})
            </h3>
          </div>

          <ul className="divide-y divide-border md:hidden">
            {recentScans.map((item) => (
              <li key={item.shipment.id} className="space-y-1.5 p-4 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono font-semibold text-foreground">
                    {item.shipment.awbNumber ?? item.shipment.orderNumber}
                  </span>
                  {item.discrepancy ? (
                    <Badge variant="warning">Hold ₹{item.discrepancy.differentialInr}</Badge>
                  ) : (
                    <Badge variant="success">Verified</Badge>
                  )}
                </div>
                <p className="text-muted-foreground">
                  {item.shipment.carrierName} • Declared {item.shipment.chargeableWeightKg} kg →
                  Actual {item.actualChargeableKg} kg
                </p>
              </li>
            ))}
          </ul>

          <div className="hidden md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>AWB / Order</TableHead>
                  <TableHead>Carrier</TableHead>
                  <TableHead>Declared → Actual</TableHead>
                  <TableHead>Audit Outcome</TableHead>
                  <TableHead className="text-right">Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {recentScans.map((item) => (
                  <TableRow key={item.shipment.id}>
                    <TableCell className="font-mono text-xs">
                      <p className="font-semibold text-foreground">
                        {item.shipment.awbNumber ?? item.shipment.orderNumber}
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        {item.shipment.orderNumber}
                      </p>
                    </TableCell>
                    <TableCell className="text-xs">{item.shipment.carrierName}</TableCell>
                    <TableCell className="font-mono text-xs">
                      {item.shipment.chargeableWeightKg} kg → {item.actualChargeableKg} kg
                    </TableCell>
                    <TableCell>
                      {item.discrepancy ? (
                        <Badge variant="warning">
                          Discrepancy (+₹{item.discrepancy.differentialInr} hold)
                        </Badge>
                      ) : (
                        <Badge variant="success">Weight Verified</Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <Badge variant="secondary">{item.shipment.canonicalStatus}</Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </section>
      )}
    </div>
  );
}
