'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Download,
  ExternalLink,
  Eye,
  MapPin,
  Package,
  RefreshCw,
  Search,
} from 'lucide-react';
import {
  CANONICAL_STATUSES,
  type CanonicalStatus,
  type HubParcelOperationalDetailDto,
  type HubParcelSearchItemDto,
} from '@mca/shared';
import {
  ApiError,
  downloadShipmentLabelBlob,
  fetchHubIntakeOptions,
  fetchHubParcelDetail,
  fetchHubParcels,
} from '@/lib/api';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Skeleton } from '@/components/ui/Skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/Table';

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

export function HubParcelLookupTab() {
  const [searchDraft, setSearchDraft] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<CanonicalStatus | ''>('');
  const [carrierFilter, setCarrierFilter] = useState('');
  const [carriers, setCarriers] = useState<Array<{ id: string; code: string; name: string }>>([]);

  const [parcels, setParcels] = useState<HubParcelSearchItemDto[]>([]);
  const [total, setTotal] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [detailOpen, setDetailOpen] = useState(false);
  const [detail, setDetail] = useState<HubParcelOperationalDetailDto | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const loadParcels = useCallback(
    async (opts: { q: string; st: CanonicalStatus | ''; cid: string }) => {
      setIsLoading(true);
      setError(null);
      try {
        const res = await fetchHubParcels({
          search: opts.q.trim() || undefined,
          status: opts.st || undefined,
          carrierId: opts.cid || undefined,
          page: 1,
          limit: 30,
        });
        setParcels(res.parcels);
        setTotal(res.pagination.total);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Unable to load hub parcel directory.');
      } finally {
        setIsLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    void fetchHubIntakeOptions()
      .then((res) => setCarriers(res.carriers))
      .catch(() => {});
  }, []);

  useEffect(() => {
    void loadParcels({ q: search, st: statusFilter, cid: carrierFilter });
  }, [loadParcels, search, statusFilter, carrierFilter]);

  function handleSearchSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSearch(searchDraft.trim());
  }

  async function openParcelDetail(id: string) {
    setDetailOpen(true);
    setDetailLoading(true);
    setDetailError(null);
    try {
      const data = await fetchHubParcelDetail(id);
      setDetail(data);
    } catch (err) {
      setDetailError(err instanceof ApiError ? err.message : 'Unable to fetch parcel details.');
    } finally {
      setDetailLoading(false);
    }
  }

  async function handlePrintLabel(id: string) {
    setActionError(null);
    setDownloadingId(id);
    try {
      const { blob, filename } = await downloadShipmentLabelBlob(id);
      triggerDownload(blob, filename);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Unable to download 4×6 label PDF.');
    } finally {
      setDownloadingId(null);
    }
  }

  return (
    <div className="space-y-4">
      <section className="rounded-lg border border-border bg-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-foreground">
              Operational Parcel Lookup (Zero Financials)
            </h2>
            <p className="text-xs text-muted-foreground">
              Search by Order #, AWB, sender/receiver name or mobile, pincode, staging bin, or
              manifest code.
            </p>
          </div>
          <Badge variant="outline">{total} matching parcels</Badge>
        </div>

        <form onSubmit={handleSearchSubmit} className="mt-3 flex flex-wrap items-center gap-2">
          <div className="relative min-w-[220px] flex-1">
            <Search
              className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              type="search"
              aria-label="Search hub parcels"
              placeholder="Search AWB, Order #, customer name/phone, bin, manifest..."
              value={searchDraft}
              onChange={(e) => setSearchDraft(e.target.value)}
              className="pl-8"
            />
          </div>

          <Select
            aria-label="Filter parcels by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as CanonicalStatus | '')}
            className="w-auto min-w-[160px]"
          >
            <option value="">All Statuses</option>
            {CANONICAL_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </Select>

          <Select
            aria-label="Filter parcels by carrier"
            value={carrierFilter}
            onChange={(e) => setCarrierFilter(e.target.value)}
            className="w-auto min-w-[150px]"
          >
            <option value="">All Carriers</option>
            {carriers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>

          <Button type="submit" size="sm">
            Search
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void loadParcels({ q: search, st: statusFilter, cid: carrierFilter })}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Refresh
          </Button>
        </form>
      </section>

      {actionError && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive"
        >
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{actionError}</span>
        </div>
      )}

      {isLoading ? (
        <div className="space-y-3" role="status" aria-busy="true">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-48 w-full" />
        </div>
      ) : error ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-xs text-destructive"
        >
          <span>{error}</span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void loadParcels({ q: search, st: statusFilter, cid: carrierFilter })}
          >
            Retry
          </Button>
        </div>
      ) : parcels.length === 0 ? (
        <div className="rounded-lg border border-border bg-surface p-8 text-center">
          <Package className="mx-auto h-8 w-8 text-muted-foreground" aria-hidden="true" />
          <p className="mt-2 text-sm font-medium text-foreground">No matching parcels found</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Try clearing your filters or searching by full mobile number or AWB.
          </p>
        </div>
      ) : (
        <div className="rounded-lg border border-border bg-surface">
          <ul className="divide-y divide-border md:hidden">
            {parcels.map((p) => (
              <li key={p.id} className="space-y-2 p-4 text-xs">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-mono font-semibold text-foreground">
                      {p.awbNumber ?? p.orderNumber}
                    </p>
                    <p className="text-muted-foreground">
                      {p.carrierName} • {p.serviceType} • {p.fulfillmentMode}
                    </p>
                  </div>
                  <Badge variant="outline">{p.canonicalStatus}</Badge>
                </div>
                <p className="text-muted-foreground">
                  {p.senderName} → {p.receiverName} ({p.destCity} - {p.destPincode})
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {p.hubBinLocation && <Badge variant="secondary">Bin: {p.hubBinLocation}</Badge>}
                  {p.isFragile && <Badge variant="warning">FRAGILE</Badge>}
                  {p.isCritical && <Badge variant="destructive">CRITICAL</Badge>}
                  {p.pieceCount > 1 && <Badge variant="outline">{p.pieceCount} pcs</Badge>}
                </div>
                <div className="flex flex-wrap gap-2 pt-1">
                  <Button size="sm" variant="outline" onClick={() => void openParcelDetail(p.id)}>
                    <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                    Details
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={downloadingId === p.id || p.canonicalStatus === 'CANCELLED'}
                    onClick={() => void handlePrintLabel(p.id)}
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
                  <TableHead>Sender → Receiver</TableHead>
                  <TableHead>Weight</TableHead>
                  <TableHead>Bin / Handling</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {parcels.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell className="font-mono text-xs">
                      <p className="font-semibold text-foreground">
                        {p.awbNumber ?? p.orderNumber}
                      </p>
                      <p className="text-[11px] text-muted-foreground">{p.orderNumber}</p>
                      {p.externalOrderId && (
                        <p className="text-[11px] text-primary">Ext: {p.externalOrderId}</p>
                      )}
                    </TableCell>
                    <TableCell className="text-xs">
                      <p className="font-medium text-foreground">
                        {p.carrierName} ({p.serviceType})
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        {p.fulfillmentMode} • {p.bookingChannel}
                      </p>
                      {p.bookingChannel === 'PARTNER_API' && (
                        <Badge variant="default" className="mt-1">
                          PARTNER PICKUP
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-xs">
                      <p className="text-foreground">
                        {p.senderName} ({p.senderPhone})
                      </p>
                      {p.pickupAddress && (
                        <p className="text-[11px] text-muted-foreground">
                          Pickup: {p.pickupAddress.line1}, {p.pickupAddress.pincode}
                        </p>
                      )}
                      <p className="text-muted-foreground">
                        → {p.receiverName} ({p.destCity} - {p.destPincode})
                      </p>
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {p.actualHubWeightKg ?? p.chargeableWeightKg} kg
                    </TableCell>
                    <TableCell className="text-xs">
                      <div className="flex flex-wrap gap-1">
                        {p.hubBinLocation && (
                          <Badge variant="secondary">Bin: {p.hubBinLocation}</Badge>
                        )}
                        {p.isFragile && <Badge variant="warning">FRAGILE</Badge>}
                        {p.isCritical && <Badge variant="destructive">CRITICAL</Badge>}
                        {p.insuranceOpted && <Badge variant="success">FOV</Badge>}
                        {p.tamperEvidentSealNo && (
                          <Badge variant="outline">Seal: {p.tamperEvidentSealNo}</Badge>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline">{p.canonicalStatus}</Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1.5">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => void openParcelDetail(p.id)}
                        >
                          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                          View
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={downloadingId === p.id || p.canonicalStatus === 'CANCELLED'}
                          onClick={() => void handlePrintLabel(p.id)}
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

      <Dialog
        open={detailOpen}
        onClose={() => setDetailOpen(false)}
        title={detail ? `Parcel ${detail.orderNumber}` : 'Operational Parcel Detail'}
        description={
          detail
            ? `${detail.carrier.name} (${detail.serviceType}) • AWB ${detail.awbNumber ?? 'Pending'}`
            : 'Operational handling, bin, seal, manifest, and tracking details'
        }
        maxWidthClass="max-w-3xl"
      >
        {detailLoading ? (
          <div className="space-y-3" role="status" aria-busy="true">
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-32 w-full" />
          </div>
        ) : detailError ? (
          <div role="alert" className="rounded-md bg-destructive/10 p-3 text-xs text-destructive">
            {detailError}
          </div>
        ) : detail ? (
          <div className="space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-surface-muted p-3">
              <div className="flex flex-wrap gap-1.5">
                <Badge variant="outline">{detail.canonicalStatus}</Badge>
                <Badge variant="secondary">{detail.paymentMode}</Badge>
                {detail.hubBinLocation && (
                  <Badge variant="default">Bin: {detail.hubBinLocation}</Badge>
                )}
                {detail.isCritical && <Badge variant="destructive">CRITICAL SECURITY</Badge>}
                {detail.isFragile && <Badge variant="warning">FRAGILE</Badge>}
                {detail.insuranceOpted && <Badge variant="success">INSURED (FOV)</Badge>}
                {detail.tamperEvidentSealNo && (
                  <Badge variant="outline">Seal: {detail.tamperEvidentSealNo}</Badge>
                )}
              </div>

              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={
                    downloadingId === detail.id || detail.canonicalStatus === 'CANCELLED'
                  }
                  onClick={() => void handlePrintLabel(detail.id)}
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  Print 4×6 Label
                </Button>
                <Link
                  href={`/track/${encodeURIComponent(detail.awbNumber ?? detail.orderNumber)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-8 items-center gap-1 rounded-md border border-border bg-surface px-2.5 text-xs font-medium text-foreground hover:bg-surface-muted"
                >
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  Open Tracking
                </Link>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-md border border-border p-3 space-y-1">
                <p className="font-semibold text-foreground">Sender</p>
                <p className="text-foreground">
                  {detail.origin.name} ({detail.origin.phone})
                </p>
                <p className="text-muted-foreground">
                  {detail.origin.line1}, {detail.origin.city}, {detail.origin.state}{' '}
                  {detail.origin.pincode}
                </p>
              </div>

              <div className="rounded-md border border-border p-3 space-y-1">
                <p className="font-semibold text-foreground">Receiver</p>
                <p className="text-foreground">
                  {detail.destination.name} ({detail.destination.phone})
                </p>
                <p className="text-muted-foreground">
                  {detail.destination.line1}, {detail.destination.city}, {detail.destination.state}{' '}
                  {detail.destination.pincode}
                </p>
              </div>
            </div>

            <div className="rounded-md border border-border p-3">
              <p className="mb-2 font-semibold text-foreground">Weights &amp; Operational Handling</p>
              <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div>
                  <dt className="text-muted-foreground">Declared / Chg Wt</dt>
                  <dd className="font-mono font-medium">
                    {detail.declaredWeightKg} / {detail.chargeableWeightKg} kg
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Hub Scale Wt</dt>
                  <dd className="font-mono font-medium">
                    {detail.actualHubWeightKg ? `${detail.actualHubWeightKg} kg` : '—'}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Pieces / POD</dt>
                  <dd className="font-mono font-medium">
                    {detail.pieceCount} pcs • {detail.deliveryVerificationMode}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Manifest</dt>
                  <dd className="font-mono font-medium">
                    {detail.manifest?.manifestCode ?? 'Unmanifested'}
                  </dd>
                </div>
              </dl>
              {detail.specialHandlingNotes && (
                <p className="mt-2 rounded bg-surface-muted px-2.5 py-1.5 text-foreground">
                  <strong>Handling Notes:</strong> {detail.specialHandlingNotes}
                </p>
              )}
            </div>

            <div className="rounded-md border border-border p-3">
              <p className="mb-2 flex items-center gap-1.5 font-semibold text-foreground">
                <MapPin className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                Operational Timeline
              </p>
              {detail.trackingEvents.length === 0 ? (
                <p className="text-muted-foreground">No tracking events logged yet.</p>
              ) : (
                <ul className="space-y-1.5">
                  {detail.trackingEvents.map((ev) => (
                    <li key={ev.id} className="flex flex-wrap justify-between gap-2 border-b border-border/50 pb-1 last:border-none">
                      <span>
                        <strong className="font-mono">{ev.canonicalStatus}</strong>
                        {ev.location ? ` • ${ev.location}` : ''}
                        {ev.remarks ? ` — ${ev.remarks}` : ''}
                      </span>
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {new Date(ev.eventTimestamp).toLocaleString()}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}
