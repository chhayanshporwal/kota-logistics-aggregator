'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Ban,
  Download,
  ExternalLink,
  FileText,
  MapPin,
  Package,
  ReceiptIndianRupee,
  RefreshCw,
  Scale,
  ShieldAlert,
  Truck,
  UserCheck,
} from 'lucide-react';
import type { AdminShipmentDetailDto, CanonicalStatus } from '@mca/shared';
import {
  ApiError,
  cancelAdminShipment,
  downloadShipmentInvoiceBlob,
  downloadShipmentLabelBlob,
} from '@/lib/api';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Input } from '@/components/ui/Input';
import { Skeleton } from '@/components/ui/Skeleton';

export function shipmentStatusVariant(status: CanonicalStatus) {
  if (status === 'DELIVERED') return 'success';
  if (status === 'CANCELLED' || status === 'LOST_OR_DAMAGED') return 'destructive';
  if (status === 'NDR_OPEN' || status.startsWith('RTO_')) return 'warning';
  if (status === 'BOOKED' || status === 'LABEL_GENERATED') return 'default';
  return 'secondary';
}

const CANCELLABLE_ADMIN_STATUSES = new Set<CanonicalStatus>([
  'BOOKED',
  'LABEL_GENERATED',
  'RECEIVED_AT_HUB',
]);

interface AdminShipmentDetailModalProps {
  open: boolean;
  onClose: () => void;
  detail: AdminShipmentDetailDto | null;
  isLoading: boolean;
  error: string | null;
  onRetry: () => void;
  onShipmentCancelled?: (updated: AdminShipmentDetailDto, refundedInr: string) => void;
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

export function AdminShipmentDetailModal({
  open,
  onClose,
  detail,
  isLoading,
  error,
  onRetry,
  onShipmentCancelled,
}: AdminShipmentDetailModalProps) {
  const [downloadingType, setDownloadingType] = useState<'label' | 'invoice' | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [isCancelling, setIsCancelling] = useState(false);

  useEffect(() => {
    setCancelOpen(false);
    setCancelReason('');
    setCancelError(null);
    setDownloadError(null);
  }, [detail?.id]);

  async function handleConfirmCancel(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!detail || isCancelling) return;
    if (cancelReason.trim().length < 3) {
      setCancelError('Cancellation reason must be at least 3 characters.');
      return;
    }

    setCancelError(null);
    setIsCancelling(true);
    try {
      const res = await cancelAdminShipment(detail.id, cancelReason.trim());
      setCancelOpen(false);
      setCancelReason('');
      onShipmentCancelled?.(res.shipment, res.refundedInr);
    } catch (err) {
      setCancelError(err instanceof ApiError ? err.message : 'Unable to cancel shipment.');
    } finally {
      setIsCancelling(false);
    }
  }

  async function handleDownloadLabel() {
    if (!detail) return;
    setDownloadError(null);
    setDownloadingType('label');
    try {
      const { blob, filename } = await downloadShipmentLabelBlob(detail.id);
      triggerDownload(blob, filename);
    } catch (err) {
      setDownloadError(err instanceof ApiError ? err.message : 'Unable to download 4×6 label PDF.');
    } finally {
      setDownloadingType(null);
    }
  }

  async function handleDownloadInvoice() {
    if (!detail) return;
    setDownloadError(null);
    setDownloadingType('invoice');
    try {
      const { blob, filename } = await downloadShipmentInvoiceBlob(detail.id);
      triggerDownload(blob, filename);
    } catch (err) {
      setDownloadError(
        err instanceof ApiError ? err.message : 'Unable to download GST Tax Invoice PDF.',
      );
    } finally {
      setDownloadingType(null);
    }
  }

  const title = detail ? `Shipment ${detail.orderNumber}` : 'Shipment Audit Record';
  const description = detail
    ? `${detail.carrier.name} (${detail.carrier.code}) • AWB ${detail.awbNumber ?? 'Pending'}`
    : 'Complete carrier, financial, invoice, hub, and tracking audit log';

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      description={description}
      maxWidthClass="max-w-4xl"
    >
      {isLoading ? (
        <div className="space-y-4" role="status" aria-busy="true">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-32 w-full" />
          <Skeleton className="h-32 w-full" />
        </div>
      ) : error ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-xs text-destructive"
        >
          <span className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            {error}
          </span>
          <Button variant="outline" size="sm" onClick={onRetry}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Retry
          </Button>
        </div>
      ) : detail ? (
        <div className="space-y-5 text-xs">
          {/* Action Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface-muted p-3">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={shipmentStatusVariant(detail.canonicalStatus)}>
                {detail.canonicalStatus}
              </Badge>
              <Badge variant="outline">{detail.paymentMode}</Badge>
              <Badge variant="secondary">
                {detail.serviceType} • {detail.fulfillmentMode}
              </Badge>
              <Badge variant={detail.bookingChannel === 'HUB_COUNTER' ? 'default' : 'outline'}>
                {detail.bookingChannel}
              </Badge>
              {detail.direction === 'REVERSE' && <Badge variant="warning">REVERSE</Badge>}
              {detail.handling?.isCritical && <Badge variant="destructive">CRITICAL SECURITY</Badge>}
              {detail.handling?.isFragile && <Badge variant="warning">FRAGILE</Badge>}
              {detail.handling?.insuranceOpted && <Badge variant="success">FOV INSURED</Badge>}
              {detail.handling?.deliveryVerificationMode &&
                detail.handling.deliveryVerificationMode !== 'STANDARD' && (
                  <Badge variant="outline">{detail.handling.deliveryVerificationMode}</Badge>
                )}
              {detail.handling?.hubBinLocation && (
                <Badge variant="outline">Bin: {detail.handling.hubBinLocation}</Badge>
              )}
              {detail.handling?.tamperEvidentSealNo && (
                <Badge variant="outline">Seal: {detail.handling.tamperEvidentSealNo}</Badge>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={downloadingType !== null || !detail.labelUrl}
                onClick={() => void handleDownloadLabel()}
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                {downloadingType === 'label' ? 'Downloading...' : '4×6 Label PDF'}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={downloadingType !== null || !detail.gstInvoice}
                onClick={() => void handleDownloadInvoice()}
              >
                <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                {downloadingType === 'invoice' ? 'Downloading...' : 'GST Invoice PDF'}
              </Button>
              <Link
                href={`/track/${encodeURIComponent(detail.awbNumber ?? detail.orderNumber)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-8 items-center gap-1 rounded-md border border-border bg-surface px-2.5 text-xs font-medium text-foreground hover:bg-surface-muted"
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                Open Public Tracking
              </Link>
              {!detail.manifest && CANCELLABLE_ADMIN_STATUSES.has(detail.canonicalStatus) && (
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  onClick={() => {
                    setCancelOpen((prev) => !prev);
                    setCancelError(null);
                  }}
                >
                  <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                  Cancel &amp; Refund Shipment
                </Button>
              )}
            </div>
          </div>

          {cancelOpen && !detail.manifest && CANCELLABLE_ADMIN_STATUSES.has(detail.canonicalStatus) && (
            <form
              onSubmit={handleConfirmCancel}
              aria-label="Admin shipment cancellation form"
              className="space-y-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3.5"
            >
              <p className="font-semibold text-destructive">
                Confirm Audited Cancellation &amp; Refund (₹{detail.financials.customerPriceInr})
              </p>
              <p className="text-[11px] text-muted-foreground">
                {detail.bookingChannel === 'HUB_COUNTER'
                  ? 'Reverses walk-in counter collection and logs refund in shift drawer.'
                  : 'Refunds order total to the owner wallet and releases any open weight discrepancy hold.'}
              </p>
              <div>
                <label
                  htmlFor="admin-cancel-reason"
                  className="mb-1 block text-xs font-medium text-foreground"
                >
                  Cancellation Reason
                </label>
                <Input
                  id="admin-cancel-reason"
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  placeholder="e.g., Customer cancelled before handover"
                  required
                />
              </div>
              {cancelError && (
                <div
                  role="alert"
                  className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-2 text-destructive"
                >
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{cancelError}</span>
                </div>
              )}
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setCancelOpen(false)}
                >
                  Keep Shipment
                </Button>
                <Button type="submit" variant="destructive" size="sm" disabled={isCancelling}>
                  {isCancelling ? 'Cancelling...' : 'Confirm Cancel & Refund'}
                </Button>
              </div>
            </form>
          )}

          {downloadError && (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-2.5 text-destructive"
            >
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{downloadError}</span>
            </div>
          )}

          {/* 1. Metadata & Route + 2. Owner & Addresses */}
          <div className="grid gap-4 md:grid-cols-2">
            <section className="space-y-2 rounded-lg border border-border p-3.5">
              <h3 className="flex items-center gap-1.5 font-semibold text-foreground">
                <Package className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                Metadata &amp; Route
              </h3>
              <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px]">
                <dt className="text-muted-foreground">Order Number</dt>
                <dd className="font-mono font-medium text-foreground">{detail.orderNumber}</dd>
                <dt className="text-muted-foreground">AWB Number</dt>
                <dd className="font-mono text-foreground">{detail.awbNumber ?? '—'}</dd>
                <dt className="text-muted-foreground">Carrier</dt>
                <dd className="text-foreground">
                  {detail.carrier.name} ({detail.carrier.code})
                </dd>
                <dt className="text-muted-foreground">Pass-Through EDD</dt>
                <dd className="text-foreground">{detail.passThroughEdd ?? '—'}</dd>
                <dt className="text-muted-foreground">Routing Code</dt>
                <dd className="font-mono text-foreground">{detail.routingCode ?? '—'}</dd>
                <dt className="text-muted-foreground">e-Way Bill #</dt>
                <dd className="font-mono text-foreground">{detail.ewayBillNo ?? '—'}</dd>
                <dt className="text-muted-foreground">Booking Channel</dt>
                <dd className="font-mono text-foreground">{detail.bookingChannel}</dd>
                {detail.handling && (
                  <>
                    <dt className="text-muted-foreground">Pieces / Bin / Seal</dt>
                    <dd className="font-mono text-foreground">
                      {detail.handling.pieceCount} pcs • {detail.handling.hubBinLocation ?? '—'} •{' '}
                      {detail.handling.tamperEvidentSealNo ?? 'No Seal'}
                    </dd>
                    {detail.handling.specialHandlingNotes && (
                      <>
                        <dt className="text-muted-foreground">Handling Notes</dt>
                        <dd className="text-foreground">{detail.handling.specialHandlingNotes}</dd>
                      </>
                    )}
                  </>
                )}
                {detail.bookedByStaffName && (
                  <>
                    <dt className="text-muted-foreground">Booked By Staff</dt>
                    <dd className="text-foreground">{detail.bookedByStaffName}</dd>
                  </>
                )}
                {detail.counterPaymentMode && (
                  <>
                    <dt className="text-muted-foreground">Counter Payment</dt>
                    <dd className="font-mono text-foreground">
                      {detail.counterPaymentMode}
                      {detail.counterPaymentRef ? ` (${detail.counterPaymentRef})` : ''}
                    </dd>
                  </>
                )}
                <dt className="text-muted-foreground">Booked At</dt>
                <dd className="text-foreground">{new Date(detail.createdAt).toLocaleString()}</dd>
                <dt className="text-muted-foreground">Last Tracked</dt>
                <dd className="text-foreground">
                  {detail.lastTrackedAt ? new Date(detail.lastTrackedAt).toLocaleString() : '—'}
                </dd>
              </dl>
            </section>

            <section className="space-y-2 rounded-lg border border-border p-3.5">
              <h3 className="flex items-center gap-1.5 font-semibold text-foreground">
                <UserCheck className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                Owner &amp; Addresses
              </h3>
              <div className="space-y-1 border-b border-border pb-2 text-[11px]">
                <p className="font-medium text-foreground">
                  {detail.owner.name} • {detail.owner.role} ({detail.owner.kycStatus})
                </p>
                <p className="text-muted-foreground">
                  {detail.owner.email} • {detail.owner.phone}
                </p>
                {detail.owner.vendorProfile && (
                  <p className="text-muted-foreground">
                    {detail.owner.vendorProfile.businessName}
                    {detail.owner.vendorProfile.gstin
                      ? ` • GSTIN ${detail.owner.vendorProfile.gstin}`
                      : ''}
                  </p>
                )}
              </div>
              <div className="grid gap-2 text-[11px] sm:grid-cols-2">
                <div>
                  <p className="font-semibold text-foreground">Origin</p>
                  <p className="text-muted-foreground">
                    {detail.origin.name} ({detail.origin.phone})
                  </p>
                  <p className="text-muted-foreground">
                    {detail.origin.line1}, {detail.origin.city}, {detail.origin.state}{' '}
                    {detail.origin.pincode}
                  </p>
                </div>
                <div>
                  <p className="font-semibold text-foreground">Destination</p>
                  <p className="text-muted-foreground">
                    {detail.destination.name} ({detail.destination.phone})
                  </p>
                  <p className="text-muted-foreground">
                    {detail.destination.line1}, {detail.destination.city}, {detail.destination.state}{' '}
                    {detail.destination.pincode}
                  </p>
                </div>
              </div>
            </section>
          </div>

          {/* 3. Weight & Discrepancy + 4. Financial & COD Reconciliation */}
          <div className="grid gap-4 md:grid-cols-2">
            <section className="space-y-2 rounded-lg border border-border p-3.5">
              <h3 className="flex items-center gap-1.5 font-semibold text-foreground">
                <Scale className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                Weight &amp; Discrepancy
              </h3>
              <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px]">
                <dt className="text-muted-foreground">Declared Weight</dt>
                <dd className="font-mono text-foreground">{detail.weights.declaredWeightKg} kg</dd>
                <dt className="text-muted-foreground">Chargeable Weight</dt>
                <dd className="font-mono text-foreground">{detail.weights.chargeableWeightKg} kg</dd>
                <dt className="text-muted-foreground">Actual Hub Weight</dt>
                <dd className="font-mono text-foreground">
                  {detail.weights.actualHubWeightKg ? `${detail.weights.actualHubWeightKg} kg` : '—'}
                </dd>
                <dt className="text-muted-foreground">Dimensions (L×W×H)</dt>
                <dd className="font-mono text-foreground">
                  {detail.weights.dimensionsCm
                    ? `${detail.weights.dimensionsCm.length}×${detail.weights.dimensionsCm.width}×${detail.weights.dimensionsCm.height} cm`
                    : '—'}
                </dd>
              </dl>
              {detail.weightDiscrepancy ? (
                <div className="mt-2 rounded bg-surface-muted p-2 text-[11px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-foreground">Discrepancy</span>
                    <Badge variant="warning">{detail.weightDiscrepancy.status}</Badge>
                  </div>
                  <p className="mt-1 text-muted-foreground">
                    Chargeable {detail.weightDiscrepancy.declaredChargeableKg} →{' '}
                    {detail.weightDiscrepancy.actualChargeableKg} kg • Diff ₹
                    {detail.weightDiscrepancy.differentialInr}
                  </p>
                  {detail.weightDiscrepancy.disputeReason && (
                    <p className="mt-0.5 text-muted-foreground">
                      Dispute: {detail.weightDiscrepancy.disputeReason}
                    </p>
                  )}
                </div>
              ) : (
                <p className="text-[11px] text-muted-foreground">No weight discrepancy recorded.</p>
              )}
            </section>

            <section className="space-y-2 rounded-lg border border-border p-3.5">
              <h3 className="flex items-center gap-1.5 font-semibold text-foreground">
                <ReceiptIndianRupee className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                Financial &amp; COD Reconciliation
              </h3>
              <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px]">
                <dt className="text-muted-foreground">Declared Value</dt>
                <dd className="font-mono text-foreground">₹{detail.financials.declaredValueInr}</dd>
                <dt className="text-muted-foreground">Carrier Cost</dt>
                <dd className="font-mono text-foreground">₹{detail.financials.carrierCostInr}</dd>
                <dt className="text-muted-foreground">Fuel / Docket / ODA / Oversize</dt>
                <dd className="font-mono text-foreground">
                  ₹{detail.financials.fuelSurchargeInr ?? '0.00'} / ₹
                  {detail.financials.docketFeeInr ?? '0.00'} / ₹{detail.financials.odaFeeInr ?? '0.00'}{' '}
                  / ₹{detail.financials.oversizeFeeInr ?? '0.00'}
                </dd>
                <dt className="text-muted-foreground">Handling &amp; Security</dt>
                <dd className="font-mono text-foreground">
                  ₹{detail.financials.handlingSecurityFeeInr ?? '0.00'}
                </dd>
                <dt className="text-muted-foreground">Carrier Insurance (FOV)</dt>
                <dd className="font-mono text-foreground">
                  ₹{detail.financials.insuranceFeeInr ?? '0.00'}
                  {detail.handling?.insuranceOpted && detail.financials.insuredValueInr
                    ? ` (Cover ₹${detail.financials.insuredValueInr})`
                    : ''}
                </dd>
                <dt className="text-muted-foreground">Markup &amp; Handling</dt>
                <dd className="font-mono text-foreground">₹{detail.financials.markupInr}</dd>
                <dt className="text-muted-foreground">COD Fee</dt>
                <dd className="font-mono text-foreground">₹{detail.financials.codFeeInr}</dd>
                <dt className="text-muted-foreground">GST (18%)</dt>
                <dd className="font-mono text-foreground">₹{detail.financials.gstInr}</dd>
                <dt className="text-muted-foreground">Customer Price</dt>
                <dd className="font-mono font-semibold text-foreground">
                  ₹{detail.financials.customerPriceInr}
                </dd>
                <dt className="text-muted-foreground">Net Margin</dt>
                <dd className="font-mono font-semibold text-primary">
                  ₹{detail.financials.netMarginInr}
                </dd>
              </dl>
              {detail.paymentMode === 'COD' && (
                <div className="mt-2 rounded bg-surface-muted p-2 text-[11px]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-foreground">
                      COD ₹{detail.financials.codAmountInr ?? '0.00'}
                    </span>
                    <span className="text-muted-foreground">
                      Carrier Settled:{' '}
                      {detail.financials.carrierCodSettledInr
                        ? `₹${detail.financials.carrierCodSettledInr}`
                        : 'Pending'}
                    </span>
                  </div>
                  {detail.codRemittance && (
                    <p className="mt-1 text-muted-foreground">
                      Batch {detail.codRemittance.batchCode} • {detail.codRemittance.status}
                      {detail.codRemittance.utrNumber
                        ? ` • UTR ${detail.codRemittance.utrNumber}`
                        : ''}
                    </p>
                  )}
                </div>
              )}
            </section>
          </div>

          {/* 5. Linked Invoice, Manifest, NDR & Claim */}
          <section className="grid gap-3 rounded-lg border border-border p-3.5 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-1 text-[11px]">
              <p className="flex items-center gap-1 font-semibold text-foreground">
                <FileText className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                GST Invoice
              </p>
              {detail.gstInvoice ? (
                <>
                  <p className="font-mono text-foreground">{detail.gstInvoice.invoiceNumber}</p>
                  <p className="text-muted-foreground">
                    SAC {detail.gstInvoice.sacCode} • POS {detail.gstInvoice.placeOfSupplyCode}
                  </p>
                  <p className="text-muted-foreground">
                    {detail.gstInvoice.isIntraState
                      ? `CGST ₹${detail.gstInvoice.cgstInr} + SGST ₹${detail.gstInvoice.sgstInr}`
                      : `IGST ₹${detail.gstInvoice.igstInr}`}
                  </p>
                </>
              ) : (
                <p className="text-muted-foreground">Not issued</p>
              )}
            </div>

            <div className="space-y-1 text-[11px]">
              <p className="flex items-center gap-1 font-semibold text-foreground">
                <Truck className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                Hub Manifest
              </p>
              {detail.manifest ? (
                <>
                  <p className="font-mono text-foreground">{detail.manifest.manifestCode}</p>
                  <p className="text-muted-foreground">
                    Token: {detail.manifest.pickupToken ?? '—'}
                  </p>
                  <p className="text-muted-foreground">
                    {detail.manifest.handedOverAt
                      ? `Handed over ${new Date(detail.manifest.handedOverAt).toLocaleString()}`
                      : 'Created'}
                  </p>
                </>
              ) : (
                <p className="text-muted-foreground">Not manifested</p>
              )}
            </div>

            <div className="space-y-1 text-[11px]">
              <p className="font-semibold text-foreground">NDR Cases ({detail.ndrCases.length})</p>
              {detail.ndrCases.length > 0 ? (
                detail.ndrCases.map((ndr) => (
                  <p key={ndr.id} className="text-muted-foreground">
                    {ndr.reasonCode} • Attempt {ndr.attemptCount} • {ndr.actionTaken}
                  </p>
                ))
              ) : (
                <p className="text-muted-foreground">No NDRs recorded</p>
              )}
            </div>

            <div className="space-y-1 text-[11px]">
              <p className="flex items-center gap-1 font-semibold text-foreground">
                <ShieldAlert className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                Insurance Claim
              </p>
              {detail.claim ? (
                <>
                  <p className="font-mono text-foreground">{detail.claim.claimNumber}</p>
                  <p className="text-muted-foreground">
                    {detail.claim.reason} • {detail.claim.status}
                  </p>
                  <p className="text-muted-foreground">
                    Claimed ₹{detail.claim.claimedAmountInr}
                    {detail.claim.approvedAmountInr
                      ? ` • Paid ₹${detail.claim.approvedAmountInr}`
                      : ''}
                  </p>
                </>
              ) : (
                <p className="text-muted-foreground">No claim filed</p>
              )}
            </div>
          </section>

          {/* 6. Chronological Tracking Timeline */}
          <section className="space-y-2 rounded-lg border border-border p-3.5">
            <h3 className="flex items-center gap-1.5 font-semibold text-foreground">
              <MapPin className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
              Chronological Tracking Timeline ({detail.trackingEvents.length})
            </h3>
            {detail.trackingEvents.length === 0 ? (
              <p className="text-[11px] text-muted-foreground">No tracking events logged yet.</p>
            ) : (
              <ol className="divide-y divide-border text-[11px]">
                {detail.trackingEvents.map((ev) => (
                  <li key={ev.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <div className="space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant={shipmentStatusVariant(ev.canonicalStatus)}>
                          {ev.canonicalStatus}
                        </Badge>
                        <span className="font-mono text-muted-foreground">{ev.rawCarrierStatus}</span>
                        <span className="text-muted-foreground">({ev.source})</span>
                      </div>
                      {(ev.location || ev.remarks) && (
                        <p className="text-muted-foreground">
                          {[ev.location, ev.remarks].filter(Boolean).join(' — ')}
                        </p>
                      )}
                    </div>
                    <span className="font-mono text-muted-foreground">
                      {new Date(ev.eventTimestamp).toLocaleString()}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>
      ) : null}
    </Dialog>
  );
}
