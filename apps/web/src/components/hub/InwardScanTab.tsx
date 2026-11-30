'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Download,
  PackageCheck,
  RefreshCw,
  Scale,
  ScanBarcode,
  Search,
} from 'lucide-react';
import type { HubPendingInwardItemDto } from '@mca/shared';
import {
  ApiError,
  downloadShipmentLabelBlob,
  fetchHubIntakeOptions,
  fetchHubPendingInward,
  scanHubInward,
  type InwardScanResponseDto,
} from '@/lib/api';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/Table';

interface InwardScanTabProps {
  onNavigateToManifests?: () => void;
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function InwardScanTab({ onNavigateToManifests }: InwardScanTabProps) {
  const barcodeRef = useRef<HTMLInputElement>(null);
  const weightRef = useRef<HTMLInputElement>(null);

  const [identifier, setIdentifier] = useState('');
  const [actualWeightKg, setActualWeightKg] = useState('');
  const [lengthCm, setLengthCm] = useState('');
  const [widthCm, setWidthCm] = useState('');
  const [heightCm, setHeightCm] = useState('');
  const [hubBinLocation, setHubBinLocation] = useState('');
  const [tamperEvidentSealNo, setTamperEvidentSealNo] = useState('');

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<InwardScanResponseDto | null>(null);
  const [recentScans, setRecentScans] = useState<InwardScanResponseDto[]>([]);

  // Expected Incoming Online Bookings Queue
  const [pendingItems, setPendingItems] = useState<HubPendingInwardItemDto[]>([]);
  const [pendingSearchDraft, setPendingSearchDraft] = useState('');
  const [pendingSearch, setPendingSearch] = useState('');
  const [pendingCarrierId, setPendingCarrierId] = useState('');
  const [carriers, setCarriers] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [isPendingLoading, setIsPendingLoading] = useState(true);
  const [pendingError, setPendingError] = useState<string | null>(null);
  const [printingId, setPrintingId] = useState<string | null>(null);

  const loadPendingIncoming = useCallback(async (q: string, cid: string) => {
    setIsPendingLoading(true);
    setPendingError(null);
    try {
      const res = await fetchHubPendingInward({
        search: q.trim() || undefined,
        carrierId: cid || undefined,
      });
      setPendingItems(res.items ?? []);
    } catch (err) {
      setPendingError(
        err instanceof ApiError ? err.message : 'Unable to load expected incoming bookings.',
      );
    } finally {
      setIsPendingLoading(false);
    }
  }, []);

  useEffect(() => {
    barcodeRef.current?.focus();
    void fetchHubIntakeOptions()
      .then((res) => setCarriers(res.carriers))
      .catch(() => {});
  }, []);

  useEffect(() => {
    void loadPendingIncoming(pendingSearch, pendingCarrierId);
  }, [loadPendingIncoming, pendingSearch, pendingCarrierId]);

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
        ...(hubBinLocation.trim() ? { hubBinLocation: hubBinLocation.trim() } : {}),
        ...(tamperEvidentSealNo.trim()
          ? { tamperEvidentSealNo: tamperEvidentSealNo.trim() }
          : {}),
      });

      setLastResult(res);
      setRecentScans((prev) =>
        [res, ...prev.filter((r) => r.shipment.id !== res.shipment.id)].slice(0, 20),
      );
      setIdentifier('');
      setActualWeightKg('');
      setLengthCm('');
      setWidthCm('');
      setHeightCm('');
      setHubBinLocation('');
      setTamperEvidentSealNo('');
      void loadPendingIncoming(pendingSearch, pendingCarrierId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to complete inward hub scan.');
    } finally {
      setIsSubmitting(false);
      barcodeRef.current?.focus();
    }
  }

  function handleLoadForWeighIn(item: HubPendingInwardItemDto) {
    setIdentifier(item.awbNumber ?? item.orderNumber);
    if (item.hubBinLocation) {
      setHubBinLocation(item.hubBinLocation);
    }
    if (item.dimensionsCm) {
      setLengthCm(String(item.dimensionsCm.length));
      setWidthCm(String(item.dimensionsCm.width));
      setHeightCm(String(item.dimensionsCm.height));
    }
    setError(null);
    weightRef.current?.focus();
  }

  async function handlePrintLabel(shipmentId: string) {
    setError(null);
    setPrintingId(shipmentId);
    try {
      const { blob, filename } = await downloadShipmentLabelBlob(shipmentId);
      triggerDownload(blob, filename);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to print 4×6 label PDF.');
    } finally {
      setPrintingId(null);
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
            <h2 className="text-sm font-semibold text-foreground">
              Inward Barcode &amp; Weight Audit
            </h2>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            Scan parcel AWB or Order Number, record scale weight, and assign Staging Bin / Seal to
            transition to <span className="font-mono font-medium text-foreground">RECEIVED_AT_HUB</span>.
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
              <label
                htmlFor="hub-scan-identifier"
                className="block text-xs font-medium text-foreground"
              >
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

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="hub-actual-weight"
                  className="block text-xs font-medium text-foreground"
                >
                  Actual Scale Weight (kg) *
                </label>
                <Input
                  ref={weightRef}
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
                <label
                  htmlFor="hub-staging-bin"
                  className="block text-xs font-medium text-foreground"
                >
                  Staging Bin (opt.)
                </label>
                <Input
                  id="hub-staging-bin"
                  type="text"
                  maxLength={40}
                  placeholder="Auto: BAY-<CARRIER>"
                  value={hubBinLocation}
                  onChange={(e) => setHubBinLocation(e.target.value)}
                  disabled={isSubmitting}
                  className="mt-1.5 font-mono"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="hub-seal-no"
                className="block text-xs font-medium text-foreground"
              >
                Tamper-Evident Seal # (opt.)
              </label>
              <Input
                id="hub-seal-no"
                type="text"
                maxLength={80}
                placeholder="e.g. SEAL-KOTA-0912"
                value={tamperEvidentSealNo}
                onChange={(e) => setTamperEvidentSealNo(e.target.value)}
                disabled={isSubmitting}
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
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-foreground">Scan Result</h2>
            {lastResult && onNavigateToManifests && (
              <Button type="button" variant="outline" size="sm" onClick={onNavigateToManifests}>
                Go to Manifests →
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            )}
          </div>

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
                <div className="flex flex-wrap gap-1.5">
                  <Badge variant="warning">HOLD: ₹{lastResult.discrepancy.differentialInr}</Badge>
                  {lastResult.shipment.hubBinLocation && (
                    <Badge variant="outline">Bin: {lastResult.shipment.hubBinLocation}</Badge>
                  )}
                </div>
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
                  <dt className="opacity-80">Status / Bin</dt>
                  <dd className="font-mono font-semibold">
                    {lastResult.shipment.canonicalStatus}{' '}
                    {lastResult.shipment.hubBinLocation
                      ? `(${lastResult.shipment.hubBinLocation})`
                      : ''}
                  </dd>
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
                <div className="flex flex-wrap gap-1.5">
                  <Badge variant="success">{lastResult.shipment.canonicalStatus}</Badge>
                  {lastResult.shipment.hubBinLocation && (
                    <Badge variant="outline">Bin: {lastResult.shipment.hubBinLocation}</Badge>
                  )}
                  {lastResult.shipment.tamperEvidentSealNo && (
                    <Badge variant="outline">Seal: {lastResult.shipment.tamperEvidentSealNo}</Badge>
                  )}
                </div>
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

              <div className="flex flex-wrap gap-2 pt-1">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={printingId === lastResult.shipment.id}
                  onClick={() => void handlePrintLabel(lastResult.shipment.id)}
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  Print 4×6 Label
                </Button>
                {onNavigateToManifests && (
                  <Button type="button" size="sm" variant="primary" onClick={onNavigateToManifests}>
                    Go to Manifests →
                  </Button>
                )}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Expected Incoming Online Bookings */}
      <section
        aria-label="Expected incoming online bookings"
        className="rounded-lg border border-border bg-surface p-4 shadow-sm"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <PackageCheck className="h-4 w-4 text-primary" aria-hidden="true" />
              Expected Incoming Online Bookings ({pendingItems.length})
            </h3>
            <p className="text-xs text-muted-foreground">
              Portal &amp; Bulk CSV bookings awaiting hub inward weigh-in (BOOKED / LABEL_GENERATED).
            </p>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              setPendingSearch(pendingSearchDraft.trim());
            }}
            className="flex flex-wrap items-center gap-2"
          >
            <div className="relative min-w-[180px]">
              <Search
                className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                type="search"
                aria-label="Search expected incoming bookings"
                placeholder="AWB, Order #, Customer..."
                value={pendingSearchDraft}
                onChange={(e) => setPendingSearchDraft(e.target.value)}
                className="h-8 pl-8 text-xs"
              />
            </div>

            <Select
              aria-label="Filter incoming by carrier"
              value={pendingCarrierId}
              onChange={(e) => setPendingCarrierId(e.target.value)}
              className="h-8 w-auto min-w-[140px] text-xs"
            >
              <option value="">All Carriers</option>
              {carriers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>

            <Button type="submit" size="sm" variant="outline">
              Search
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void loadPendingIncoming(pendingSearch, pendingCarrierId)}
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Refresh
            </Button>
          </form>
        </div>

        {pendingError ? (
          <p role="alert" className="mt-3 text-xs text-destructive">
            {pendingError}
          </p>
        ) : isPendingLoading ? (
          <p className="mt-3 text-xs text-muted-foreground">Loading expected incoming queue...</p>
        ) : pendingItems.length === 0 ? (
          <p className="mt-3 rounded border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
            No pending incoming online bookings right now.
          </p>
        ) : (
          <div className="mt-3">
            <ul className="divide-y divide-border md:hidden">
              {pendingItems.map((item) => (
                <li key={item.id} className="space-y-2 py-3 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-mono font-semibold text-foreground">
                        {item.awbNumber ?? item.orderNumber}
                      </p>
                      <p className="text-muted-foreground">
                        {item.carrierName} ({item.serviceType}) • {item.fulfillmentMode}
                      </p>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {item.bookingChannel === 'PARTNER_API' && (
                          <Badge variant="default">PARTNER PICKUP</Badge>
                        )}
                        {item.externalOrderId && (
                          <Badge variant="outline">Ext: {item.externalOrderId}</Badge>
                        )}
                      </div>
                    </div>
                    <Badge variant="outline">{item.canonicalStatus}</Badge>
                  </div>
                  <p className="text-muted-foreground">
                    {item.pickupAddress?.line1 ?? item.senderName} ({item.pickupAddress?.pincode ?? item.originPincode}) → {item.receiverName} ({item.destCity} - {item.destPincode}) •{' '}
                    {item.chargeableWeightKg} kg
                  </p>
                  <div className="flex flex-wrap gap-1">
                    {item.isCritical && <Badge variant="destructive">CRITICAL</Badge>}
                    {item.isFragile && <Badge variant="warning">FRAGILE</Badge>}
                    {item.insuranceOpted && <Badge variant="success">FOV</Badge>}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => handleLoadForWeighIn(item)}
                    >
                      Load for Weigh-In
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={printingId === item.id}
                      onClick={() => void handlePrintLabel(item.id)}
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      Print 4×6 Label
                    </Button>
                  </div>
                </li>
              ))}
            </ul>

            <div className="hidden md:block">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>AWB / Order</TableHead>
                    <TableHead>Carrier / Mode</TableHead>
                    <TableHead>Sender → Destination</TableHead>
                    <TableHead>Wt / Handling</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pendingItems.map((item) => (
                    <TableRow key={item.id}>
                      <TableCell className="font-mono text-xs">
                        <p className="font-semibold text-foreground">
                          {item.awbNumber ?? item.orderNumber}
                        </p>
                        <p className="text-[11px] text-muted-foreground">{item.orderNumber}</p>
                        {item.externalOrderId && (
                          <p className="text-[11px] text-primary">Ext: {item.externalOrderId}</p>
                        )}
                      </TableCell>
                      <TableCell className="text-xs">
                        <p className="font-medium text-foreground">
                          {item.carrierName} ({item.serviceType})
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                          {item.fulfillmentMode} • {item.canonicalStatus}
                        </p>
                        {item.bookingChannel === 'PARTNER_API' && (
                          <Badge variant="default" className="mt-1">
                            PARTNER PICKUP
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-xs">
                        <p className="text-foreground">
                          {item.senderName} ({item.senderPhone})
                        </p>
                        {item.pickupAddress && (
                          <p className="text-[11px] text-muted-foreground">
                            Pickup: {item.pickupAddress.line1}, {item.pickupAddress.city} -{' '}
                            {item.pickupAddress.pincode}
                          </p>
                        )}
                        <p className="text-muted-foreground">
                          → {item.receiverName} ({item.destCity} - {item.destPincode})
                        </p>
                      </TableCell>
                      <TableCell className="text-xs">
                        <p className="font-mono text-foreground">{item.chargeableWeightKg} kg</p>
                        <div className="mt-1 flex flex-wrap gap-1">
                          {item.isCritical && <Badge variant="destructive">CRITICAL</Badge>}
                          {item.isFragile && <Badge variant="warning">FRAGILE</Badge>}
                          {item.insuranceOpted && <Badge variant="success">FOV</Badge>}
                          {item.pieceCount > 1 && <Badge variant="outline">{item.pieceCount} pcs</Badge>}
                        </div>
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            onClick={() => handleLoadForWeighIn(item)}
                          >
                            Load for Weigh-In
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={printingId === item.id}
                            onClick={() => void handlePrintLabel(item.id)}
                          >
                            <Download className="h-3.5 w-3.5" aria-hidden="true" />
                            Print 4×6 Label
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>
        )}
      </section>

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
                  {item.shipment.carrierName} • Bin {item.shipment.hubBinLocation ?? '—'} •
                  Declared {item.shipment.chargeableWeightKg} kg → Actual {item.actualChargeableKg} kg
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
                  <TableHead>Bin / Seal</TableHead>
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
                      {item.shipment.hubBinLocation ?? '—'}
                      {item.shipment.tamperEvidentSealNo
                        ? ` / ${item.shipment.tamperEvidentSealNo}`
                        : ''}
                    </TableCell>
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
