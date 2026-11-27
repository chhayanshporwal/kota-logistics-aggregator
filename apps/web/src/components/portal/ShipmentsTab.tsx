'use client';

import { useState } from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  Ban,
  Download,
  FileSpreadsheet,
  FileText,
  MapPin,
  Package,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
} from 'lucide-react';
import {
  CANONICAL_STATUSES,
  CLAIM_REASONS,
  type CanonicalStatus,
  type ClaimReason,
  type ClaimStatus,
  type CreateShipmentResponseDto,
  type ShipmentCancelResponseDto,
  type ShipmentClaimDto,
  type ShipmentDto,
} from '@mca/shared';
import {
  ApiError,
  cancelShipment,
  createReverseReturnApi,
  downloadShipmentInvoiceBlob,
  downloadShipmentLabelBlob,
  submitShipmentClaimApi,
} from '@/lib/api';
import { Badge } from '@/components/ui/Badge';
import { BulkCsvUploadDialog } from '@/components/portal/BulkCsvUploadDialog';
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

export interface ShipmentsTabProps {
  shipments: ShipmentDto[];
  statusFilter: CanonicalStatus | '';
  isLoading: boolean;
  error: string | null;
  onStatusFilterChange: (next: CanonicalStatus | '') => void;
  onRetry: () => void;
  onShipmentCancelled: (res: ShipmentCancelResponseDto) => void;
  onReturnCreated?: (res: CreateShipmentResponseDto) => void;
  claims?: ShipmentClaimDto[];
  onClaimSubmitted?: (claim: ShipmentClaimDto) => void;
  canBulkUpload?: boolean;
  onBulkComplete?: () => void;
}

function statusBadgeVariant(status: CanonicalStatus) {
  if (status === 'DELIVERED') return 'success';
  if (status === 'CANCELLED' || status === 'LOST_OR_DAMAGED') return 'destructive';
  if (status === 'NDR_OPEN' || status.startsWith('RTO_')) return 'warning';
  if (status === 'BOOKED' || status === 'LABEL_GENERATED') return 'default';
  return 'secondary';
}

function isCancellable(status: CanonicalStatus): boolean {
  return status === 'BOOKED' || status === 'LABEL_GENERATED';
}

function isReturnEligible(s: ShipmentDto): boolean {
  return s.direction === 'FORWARD' && s.canonicalStatus === 'DELIVERED';
}

function makeReturnIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `ret-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function claimBadgeVariant(status: ClaimStatus) {
  if (status === 'PAID' || status === 'APPROVED') return 'success';
  if (status === 'REJECTED') return 'destructive';
  if (status === 'UNDER_REVIEW') return 'warning';
  return 'default';
}

export function ShipmentsTab({
  shipments,
  statusFilter,
  isLoading,
  error,
  onStatusFilterChange,
  onRetry,
  onShipmentCancelled,
  onReturnCreated,
  claims = [],
  onClaimSubmitted,
  canBulkUpload = false,
  onBulkComplete,
}: ShipmentsTabProps) {
  const [bulkOpen, setBulkOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [downloadingInvoiceId, setDownloadingInvoiceId] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  const [returnTarget, setReturnTarget] = useState<ShipmentDto | null>(null);
  const [returnReason, setReturnReason] = useState('');
  const [returnKey, setReturnKey] = useState('');
  const [isReturning, setIsReturning] = useState(false);

  const [claimTarget, setClaimTarget] = useState<ShipmentDto | null>(null);
  const [claimReason, setClaimReason] = useState<ClaimReason>('LOST');
  const [claimAmount, setClaimAmount] = useState('');
  const [claimDescription, setClaimDescription] = useState('');
  const [claimEvidence, setClaimEvidence] = useState('');
  const [claimKey, setClaimKey] = useState('');
  const [isFilingClaim, setIsFilingClaim] = useState(false);

  const claimsByShipment = new Map(claims.map((c) => [c.shipmentId, c]));

  async function handleDownloadLabel(shipment: ShipmentDto) {
    setActionError(null);
    setDownloadingId(shipment.id);
    try {
      const { blob, filename } = await downloadShipmentLabelBlob(shipment.id);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Unable to download 4×6 label PDF.');
    } finally {
      setDownloadingId(null);
    }
  }

  async function handleDownloadInvoice(shipment: ShipmentDto) {
    setActionError(null);
    setDownloadingInvoiceId(shipment.id);
    try {
      const { blob, filename } = await downloadShipmentInvoiceBlob(shipment.id);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Unable to download GST Tax Invoice PDF.');
    } finally {
      setDownloadingInvoiceId(null);
    }
  }

  async function handleCancel(shipment: ShipmentDto) {
    setActionError(null);
    setCancellingId(shipment.id);
    try {
      const res = await cancelShipment(shipment.id);
      onShipmentCancelled(res);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Unable to cancel shipment.');
    } finally {
      setCancellingId(null);
    }
  }

  function openReturnDialog(shipment: ShipmentDto) {
    setActionError(null);
    setReturnTarget(shipment);
    setReturnReason('');
    setReturnKey(makeReturnIdempotencyKey());
  }

  function openClaimDialog(shipment: ShipmentDto) {
    setActionError(null);
    setClaimTarget(shipment);
    setClaimReason('LOST');
    setClaimAmount(shipment.declaredValue);
    setClaimDescription('');
    setClaimEvidence('');
    setClaimKey(makeReturnIdempotencyKey());
  }

  async function handleConfirmClaim() {
    if (!claimTarget) return;
    const desc = claimDescription.trim();
    if (desc.length < 5) {
      setActionError('Please enter a claim description (at least 5 characters).');
      return;
    }

    const evidenceUrls = claimEvidence
      .split(/[\n,]+/)
      .map((u) => u.trim())
      .filter(Boolean);

    const parsedAmount = claimAmount.trim() ? Number(claimAmount.trim()) : undefined;
    if (parsedAmount !== undefined && (!Number.isFinite(parsedAmount) || parsedAmount <= 0)) {
      setActionError('Claimed amount must be a positive number.');
      return;
    }

    setActionError(null);
    setIsFilingClaim(true);
    try {
      const res = await submitShipmentClaimApi(
        {
          shipmentId: claimTarget.id,
          reason: claimReason,
          description: desc,
          ...(parsedAmount !== undefined ? { claimedAmountInr: parsedAmount } : {}),
          ...(evidenceUrls.length > 0 ? { evidenceUrls } : {}),
        },
        claimKey || makeReturnIdempotencyKey(),
      );
      setClaimTarget(null);
      onClaimSubmitted?.(res.claim);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Unable to submit insurance claim.');
    } finally {
      setIsFilingClaim(false);
    }
  }

  async function handleConfirmReturn() {
    if (!returnTarget) return;
    setActionError(null);
    setIsReturning(true);
    try {
      const res = await createReverseReturnApi(
        returnTarget.id,
        returnKey || makeReturnIdempotencyKey(),
        returnReason.trim() || undefined,
      );
      setReturnTarget(null);
      onReturnCreated?.(res);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Unable to book reverse return.');
    } finally {
      setIsReturning(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface p-4">
        <div>
          <h2 className="text-sm font-semibold text-foreground">Your Shipments</h2>
          <p className="text-xs text-muted-foreground">
            Download 4×6 thermal PDF labels or cancel eligible pre-pickup bookings for an automatic
            wallet refund.
          </p>
        </div>

        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          {canBulkUpload && (
            <Button variant="outline" size="sm" onClick={() => setBulkOpen(true)}>
              <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />
              Bulk CSV Upload
            </Button>
          )}
          <Select
            aria-label="Filter shipments by status"
            value={statusFilter}
            onChange={(e) => onStatusFilterChange(e.target.value as CanonicalStatus | '')}
            className="sm:w-52"
          >
            <option value="">All Statuses</option>
            {CANONICAL_STATUSES.map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </Select>
          <Button variant="outline" size="sm" onClick={onRetry}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Refresh
          </Button>
        </div>
      </div>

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
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : error ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive"
        >
          <span>{error}</span>
          <Button variant="outline" size="sm" onClick={onRetry}>
            Retry
          </Button>
        </div>
      ) : shipments.length === 0 ? (
        <div className="rounded-lg border border-border bg-surface p-8 text-center">
          <Package className="mx-auto h-8 w-8 text-muted-foreground" aria-hidden="true" />
          <p className="mt-2 text-sm font-medium text-foreground">No shipments found</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Compare carrier rates and book your first shipment to generate an AWB &amp; 4×6 label.
          </p>
        </div>
      ) : (
        <div className="rounded-lg border border-border bg-surface">
          {/* Mobile card layout */}
          <ul className="divide-y divide-border md:hidden">
            {shipments.map((s) => (
              <li key={s.id} className="space-y-3 p-4 text-xs">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-mono font-semibold text-foreground">
                      {s.awbNumber ?? s.orderNumber}
                    </p>
                    <p className="text-muted-foreground">
                      {s.carrierName} • {s.serviceType} • {s.fulfillmentMode}
                    </p>
                  </div>
                  <Badge variant={statusBadgeVariant(s.canonicalStatus)}>{s.canonicalStatus}</Badge>
                </div>

                <div className="flex items-center justify-between text-muted-foreground">
                  <span>EDD: {s.passThroughEdd ?? '—'}</span>
                  <span className="font-semibold text-foreground">₹{s.customerPriceInr}</span>
                </div>

                <div className="flex flex-wrap gap-2">
                  <Link
                    href={`/track/${encodeURIComponent(s.awbNumber ?? s.orderNumber)}`}
                    className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-surface px-3 text-xs font-medium text-foreground hover:bg-surface-muted"
                  >
                    <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                    Track
                  </Link>
                  {s.labelUrl && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={downloadingId === s.id}
                      onClick={() => void handleDownloadLabel(s)}
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      {downloadingId === s.id ? 'Downloading...' : 'Download 4×6 Label'}
                    </Button>
                  )}
                  {s.canonicalStatus !== 'CANCELLED' && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={downloadingInvoiceId === s.id}
                      onClick={() => void handleDownloadInvoice(s)}
                    >
                      <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                      {downloadingInvoiceId === s.id ? 'Generating...' : 'Tax Invoice'}
                    </Button>
                  )}
                  {isCancellable(s.canonicalStatus) && (
                    <Button
                      variant="destructive"
                      size="sm"
                      disabled={cancellingId === s.id}
                      onClick={() => void handleCancel(s)}
                    >
                      <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                      {cancellingId === s.id ? 'Cancelling...' : 'Cancel & Refund'}
                    </Button>
                  )}
                  {isReturnEligible(s) && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => openReturnDialog(s)}
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      Request Return
                    </Button>
                  )}
                  {s.canonicalStatus === 'LOST_OR_DAMAGED' &&
                    (claimsByShipment.has(s.id) ? (
                      <Badge variant={claimBadgeVariant(claimsByShipment.get(s.id)!.status)}>
                        Claim: {claimsByShipment.get(s.id)!.status}
                      </Badge>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => openClaimDialog(s)}
                      >
                        <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                        File Claim
                      </Button>
                    ))}
                </div>
              </li>
            ))}
          </ul>

          {/* Desktop table layout */}
          <div className="hidden md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Order / AWB</TableHead>
                  <TableHead>Carrier &amp; Mode</TableHead>
                  <TableHead>Destination</TableHead>
                  <TableHead>EDD</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Price</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shipments.map((s) => (
                  <TableRow key={s.id}>
                    <TableCell>
                      <p className="font-mono text-xs font-semibold text-foreground">
                        {s.awbNumber ?? 'Pending AWB'}
                      </p>
                      <p className="font-mono text-[11px] text-muted-foreground">{s.orderNumber}</p>
                    </TableCell>
                    <TableCell className="text-xs">
                      <p className="font-medium text-foreground">
                        {s.carrierName} ({s.serviceType})
                      </p>
                      <p className="text-muted-foreground">
                        {s.fulfillmentMode} • {s.paymentMode}
                      </p>
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {s.destJson.city}, {s.destJson.pincode}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {s.passThroughEdd ?? '—'}
                    </TableCell>
                    <TableCell>
                      <Badge variant={statusBadgeVariant(s.canonicalStatus)}>{s.canonicalStatus}</Badge>
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs font-semibold">
                      ₹{s.customerPriceInr}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex flex-wrap justify-end gap-1.5">
                        <Link
                          href={`/track/${encodeURIComponent(s.awbNumber ?? s.orderNumber)}`}
                          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-surface px-2.5 text-xs font-medium text-foreground hover:bg-surface-muted"
                        >
                          <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                          Track
                        </Link>
                        {s.labelUrl && (
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={downloadingId === s.id}
                            onClick={() => void handleDownloadLabel(s)}
                          >
                            <Download className="h-3.5 w-3.5" aria-hidden="true" />
                            {downloadingId === s.id ? 'Downloading...' : '4×6 Label'}
                          </Button>
                        )}
                        {s.canonicalStatus !== 'CANCELLED' && (
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={downloadingInvoiceId === s.id}
                            onClick={() => void handleDownloadInvoice(s)}
                          >
                            <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                            {downloadingInvoiceId === s.id ? 'Generating...' : 'Tax Invoice'}
                          </Button>
                        )}
                        {isCancellable(s.canonicalStatus) && (
                          <Button
                            variant="destructive"
                            size="sm"
                            disabled={cancellingId === s.id}
                            onClick={() => void handleCancel(s)}
                          >
                            <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                            {cancellingId === s.id ? 'Cancelling...' : 'Cancel & Refund'}
                          </Button>
                        )}
                        {isReturnEligible(s) && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => openReturnDialog(s)}
                          >
                            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                            Request Return
                          </Button>
                        )}
                        {s.canonicalStatus === 'LOST_OR_DAMAGED' &&
                          (claimsByShipment.has(s.id) ? (
                            <Badge variant={claimBadgeVariant(claimsByShipment.get(s.id)!.status)}>
                              Claim: {claimsByShipment.get(s.id)!.status}
                            </Badge>
                          ) : (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => openClaimDialog(s)}
                            >
                              <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                              File Claim
                            </Button>
                          ))}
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
        open={Boolean(returnTarget)}
        onClose={() => !isReturning && setReturnTarget(null)}
        title="Schedule Reverse Pickup"
        description={
          returnTarget
            ? `Book a reverse pickup from ${returnTarget.destJson.city} back to ${returnTarget.originJson.city} via ${returnTarget.carrierName}.`
            : undefined
        }
      >
        <div className="space-y-4">
          <div>
            <label htmlFor="reverse-return-reason" className="block text-xs font-medium text-foreground">
              Return Reason (optional)
            </label>
            <Input
              id="reverse-return-reason"
              placeholder="e.g. Defective item / size exchange"
              value={returnReason}
              onChange={(e) => setReturnReason(e.target.value)}
              disabled={isReturning}
              className="mt-1.5"
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={isReturning}
              onClick={() => setReturnTarget(null)}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={isReturning}
              onClick={() => void handleConfirmReturn()}
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              {isReturning ? 'Booking Return...' : 'Confirm Reverse Pickup'}
            </Button>
          </div>
        </div>
      </Dialog>

      {claims.length > 0 && (
        <section className="rounded-lg border border-border bg-surface">
          <div className="border-b border-border px-4 py-3">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <ShieldAlert className="h-4 w-4 text-primary" aria-hidden="true" />
              My Insurance Claims
            </h3>
          </div>
          <ul className="divide-y divide-border md:hidden">
            {claims.map((c) => (
              <li key={c.id} className="space-y-1.5 p-4 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono font-semibold text-foreground">{c.claimNumber}</span>
                  <Badge variant={claimBadgeVariant(c.status)}>{c.status}</Badge>
                </div>
                <p className="text-muted-foreground">
                  {c.orderNumber} • {c.reason} • Claimed ₹{c.claimedAmountInr}
                </p>
                {c.approvedAmountInr && (
                  <p className="font-semibold text-foreground">
                    Approved Payout: ₹{c.approvedAmountInr}
                  </p>
                )}
              </li>
            ))}
          </ul>
          <div className="hidden md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Claim #</TableHead>
                  <TableHead>Order / AWB</TableHead>
                  <TableHead>Reason</TableHead>
                  <TableHead className="text-right">Claimed</TableHead>
                  <TableHead className="text-right">Carrier Cap</TableHead>
                  <TableHead className="text-right">Approved</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {claims.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell className="font-mono text-xs font-semibold">{c.claimNumber}</TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground">
                      {c.awbNumber ?? c.orderNumber}
                    </TableCell>
                    <TableCell className="text-xs">{c.reason}</TableCell>
                    <TableCell className="text-right font-mono text-xs">
                      ₹{c.claimedAmountInr}
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs text-muted-foreground">
                      ₹{c.liabilityCapInr}
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs font-semibold">
                      {c.approvedAmountInr ? `₹${c.approvedAmountInr}` : '—'}
                    </TableCell>
                    <TableCell>
                      <Badge variant={claimBadgeVariant(c.status)}>{c.status}</Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </section>
      )}

      <Dialog
        open={Boolean(claimTarget)}
        onClose={() => !isFilingClaim && setClaimTarget(null)}
        title="File Lost / Damaged Insurance Claim"
        description={
          claimTarget
            ? `Submit a claim for ${claimTarget.awbNumber ?? claimTarget.orderNumber} (${claimTarget.carrierName}, Declared Value ₹${claimTarget.declaredValue}).`
            : undefined
        }
      >
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="claim-reason" className="block text-xs font-medium text-foreground">
                Claim Reason
              </label>
              <Select
                id="claim-reason"
                value={claimReason}
                onChange={(e) => setClaimReason(e.target.value as ClaimReason)}
                disabled={isFilingClaim}
                className="mt-1"
              >
                {CLAIM_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <label htmlFor="claim-amount" className="block text-xs font-medium text-foreground">
                Claimed Amount (₹)
              </label>
              <Input
                id="claim-amount"
                type="text"
                inputMode="decimal"
                value={claimAmount}
                onChange={(e) => setClaimAmount(e.target.value)}
                disabled={isFilingClaim}
                className="mt-1"
              />
            </div>
          </div>

          <div>
            <label htmlFor="claim-description" className="block text-xs font-medium text-foreground">
              Incident Description *
            </label>
            <Input
              id="claim-description"
              placeholder="Describe parcel loss or damage details"
              value={claimDescription}
              onChange={(e) => setClaimDescription(e.target.value)}
              disabled={isFilingClaim}
              className="mt-1"
            />
          </div>

          <div>
            <label htmlFor="claim-evidence" className="block text-xs font-medium text-foreground">
              Evidence URLs (optional, comma-separated)
            </label>
            <Input
              id="claim-evidence"
              placeholder="https://example.com/photo-1.jpg"
              value={claimEvidence}
              onChange={(e) => setClaimEvidence(e.target.value)}
              disabled={isFilingClaim}
              className="mt-1"
            />
          </div>

          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={isFilingClaim}
              onClick={() => setClaimTarget(null)}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={isFilingClaim}
              onClick={() => void handleConfirmClaim()}
            >
              <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
              {isFilingClaim ? 'Submitting...' : 'Submit Claim'}
            </Button>
          </div>
        </div>
      </Dialog>

      {canBulkUpload && (
        <BulkCsvUploadDialog
          open={bulkOpen}
          onClose={() => setBulkOpen(false)}
          onBulkComplete={onBulkComplete}
        />
      )}
    </div>
  );
}
