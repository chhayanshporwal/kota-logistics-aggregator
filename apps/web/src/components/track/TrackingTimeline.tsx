'use client';

import {
  AlertTriangle,
  ArrowRight,
  Ban,
  CheckCircle2,
  Clock,
  MapPin,
  Package,
  RotateCcw,
  Truck,
} from 'lucide-react';
import type { CanonicalStatus, PublicTrackingDto } from '@mca/shared';
import { Badge } from '@/components/ui/Badge';

const FORWARD_MILESTONES: Array<{
  key: string;
  label: string;
  statuses: readonly CanonicalStatus[];
}> = [
  {
    key: 'booked',
    label: 'Booked',
    statuses: ['BOOKED', 'LABEL_GENERATED', 'PICKUP_SCHEDULED'],
  },
  {
    key: 'hub',
    label: 'Kota Hub',
    statuses: ['RECEIVED_AT_HUB'],
  },
  {
    key: 'transit',
    label: 'In Transit',
    statuses: ['HANDED_OVER_TO_CARRIER', 'IN_TRANSIT'],
  },
  {
    key: 'ofd',
    label: 'Out for Delivery',
    statuses: ['OUT_FOR_DELIVERY'],
  },
  {
    key: 'delivered',
    label: 'Delivered',
    statuses: ['DELIVERED'],
  },
];

const RTO_MILESTONES: Array<{
  key: string;
  label: string;
  statuses: readonly CanonicalStatus[];
}> = [
  { key: 'ndr', label: 'NDR / Hold', statuses: ['NDR_OPEN'] },
  { key: 'rto_init', label: 'RTO Initiated', statuses: ['RTO_INITIATED'] },
  { key: 'rto_transit', label: 'RTO Transit', statuses: ['RTO_IN_TRANSIT'] },
  { key: 'rto_hub', label: 'RTO at Kota Hub', statuses: ['RTO_RECEIVED_AT_HUB'] },
  { key: 'rto_vendor', label: 'Returned to Vendor', statuses: ['RTO_DELIVERED_TO_VENDOR'] },
];

function statusBadgeVariant(status: CanonicalStatus) {
  if (status === 'DELIVERED') return 'success';
  if (status === 'CANCELLED' || status === 'LOST_OR_DAMAGED') return 'destructive';
  if (status === 'NDR_OPEN' || status.startsWith('RTO_')) return 'warning';
  if (status === 'BOOKED' || status === 'LABEL_GENERATED') return 'default';
  return 'secondary';
}

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export function TrackingTimeline({ tracking }: { tracking: PublicTrackingDto }) {
  const isRtoOrNdr =
    tracking.canonicalStatus === 'NDR_OPEN' || tracking.canonicalStatus.startsWith('RTO_');
  const isTerminatedError =
    tracking.canonicalStatus === 'CANCELLED' || tracking.canonicalStatus === 'LOST_OR_DAMAGED';

  const milestones = isRtoOrNdr ? RTO_MILESTONES : FORWARD_MILESTONES;
  const activeStepIndex = milestones.findIndex((step) =>
    step.statuses.includes(tracking.canonicalStatus),
  );
  const eventsNewestFirst = [...tracking.trackingEvents].reverse();

  return (
    <div className="space-y-5">
      {/* Summary Card */}
      <section
        aria-label="Shipment summary"
        className="rounded-lg border border-border bg-surface p-4 shadow-sm sm:p-6"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-base font-bold text-foreground break-all sm:text-lg">
                {tracking.awbNumber ?? tracking.orderNumber}
              </span>
              <Badge variant="outline">{tracking.carrierName}</Badge>
              <Badge variant="secondary">{tracking.serviceType}</Badge>
              {tracking.direction === 'REVERSE' && <Badge variant="warning">REVERSE</Badge>}
            </div>
            <p className="font-mono text-xs text-muted-foreground break-all">
              Order: {tracking.orderNumber} • Mode: {tracking.fulfillmentMode}
            </p>
          </div>
          <Badge variant={statusBadgeVariant(tracking.canonicalStatus)}>
            {tracking.canonicalStatus}
          </Badge>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 border-t border-border pt-4 text-xs sm:grid-cols-3">
          <div className="min-w-0">
            <p className="text-muted-foreground">Route</p>
            <p className="mt-0.5 flex flex-wrap items-center gap-1 font-medium text-foreground">
              <span>
                {tracking.originCity}, {tracking.originState}
              </span>
              <ArrowRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span>
                {tracking.destinationCity}, {tracking.destinationState}
              </span>
            </p>
          </div>

          <div className="min-w-0">
            <p className="text-muted-foreground">Pass-Through Carrier EDD</p>
            <p className="mt-0.5 flex items-center gap-1.5 font-medium text-foreground">
              <Clock className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
              <span>{tracking.passThroughEdd ?? 'Pending carrier update'}</span>
            </p>
          </div>

          <div className="min-w-0">
            <p className="text-muted-foreground">Current Location</p>
            <p className="mt-0.5 flex items-center gap-1.5 font-medium text-foreground">
              <MapPin className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
              <span>{tracking.currentLocation ?? 'Awaiting first hub scan'}</span>
            </p>
          </div>
        </div>
      </section>

      {/* Milestone Stepper or Terminal Exception Banner */}
      {isTerminatedError ? (
        <section
          role="status"
          aria-label="Shipment exception status"
          className="flex items-start gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive"
        >
          {tracking.canonicalStatus === 'CANCELLED' ? (
            <Ban className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
          ) : (
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
          )}
          <div>
            <p className="font-semibold">
              {tracking.canonicalStatus === 'CANCELLED'
                ? 'Shipment Cancelled'
                : 'Lost or Damaged Exception'}
            </p>
            <p className="mt-0.5 text-xs">
              {tracking.canonicalStatus === 'CANCELLED'
                ? 'This booking was cancelled prior to carrier handover.'
                : 'Carrier flagged this parcel as lost or damaged. Check the scan timeline below for details.'}
            </p>
          </div>
        </section>
      ) : (
        <section
          aria-label="Milestone progress"
          className="rounded-lg border border-border bg-surface p-4 sm:p-5"
        >
          <div className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            {isRtoOrNdr ? (
              <>
                <RotateCcw className="h-3.5 w-3.5 text-warning-foreground" aria-hidden="true" />
                <span>Exception &amp; Return Lifecycle</span>
              </>
            ) : (
              <>
                <Truck className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                <span>Delivery Progress</span>
              </>
            )}
          </div>
          <ol className="grid grid-cols-1 gap-2 sm:grid-cols-5">
            {milestones.map((step, idx) => {
              const reached = activeStepIndex >= idx;
              const isCurrent = activeStepIndex === idx;
              return (
                <li
                  key={step.key}
                  aria-current={isCurrent ? 'step' : undefined}
                  className={`flex items-center gap-2 rounded-md border px-3 py-2 text-xs ${
                    isCurrent
                      ? isRtoOrNdr
                        ? 'border-warning-border bg-warning font-semibold text-warning-foreground'
                        : 'border-primary bg-primary/10 font-semibold text-primary'
                      : reached
                        ? 'border-success-foreground/20 bg-success text-success-foreground'
                        : 'border-border bg-surface-muted text-muted-foreground'
                  }`}
                >
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">{step.label}</span>
                </li>
              );
            })}
          </ol>
        </section>
      )}

      {/* Chronological Scan History */}
      <section
        aria-label="Tracking scan history"
        className="rounded-lg border border-border bg-surface p-4 sm:p-6"
      >
        <div className="flex items-center justify-between gap-2 border-b border-border pb-3">
          <h2 className="text-sm font-semibold text-foreground">Scan Timeline</h2>
          <span className="text-xs text-muted-foreground">
            {eventsNewestFirst.length} {eventsNewestFirst.length === 1 ? 'event' : 'events'}
          </span>
        </div>

        {eventsNewestFirst.length === 0 ? (
          <div className="py-8 text-center text-xs text-muted-foreground">
            <Package className="mx-auto mb-2 h-6 w-6" aria-hidden="true" />
            No scan events recorded yet.
          </div>
        ) : (
          <ol className="mt-4 space-y-4">
            {eventsNewestFirst.map((ev, index) => (
              <li key={ev.id} className="relative flex gap-3 pb-4 last:pb-0">
                {index < eventsNewestFirst.length - 1 && (
                  <span
                    className="absolute left-[7px] top-5 h-full w-px bg-border"
                    aria-hidden="true"
                  />
                )}
                <span
                  className={`mt-1 h-3.5 w-3.5 shrink-0 rounded-full border-2 ${
                    index === 0
                      ? 'border-primary bg-primary'
                      : 'border-border bg-surface'
                  }`}
                  aria-hidden="true"
                />
                <div className="min-w-0 flex-1 space-y-1 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={statusBadgeVariant(ev.canonicalStatus)}>
                      {ev.canonicalStatus}
                    </Badge>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {ev.rawCarrierStatus}
                    </span>
                    <Badge variant="outline">{ev.source}</Badge>
                    {index === 0 && <Badge variant="default">Latest</Badge>}
                  </div>
                  <p className="text-foreground">
                    {ev.remarks ?? 'Status update recorded'}
                  </p>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                    <span>{formatDateTime(ev.eventTimestamp)}</span>
                    {ev.location && (
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="h-3 w-3 shrink-0" aria-hidden="true" />
                        {ev.location}
                      </span>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
