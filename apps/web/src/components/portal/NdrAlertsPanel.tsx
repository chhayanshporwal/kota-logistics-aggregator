'use client';

import { useState } from 'react';
import {
  AlertCircle,
  Bell,
  Check,
  RefreshCw,
  RotateCcw,
  Truck,
} from 'lucide-react';
import type { CanonicalStatus, NdrCaseDto, NotificationDto } from '@mca/shared';
import {
  ApiError,
  markNotificationReadApi,
  submitNdrActionApi,
} from '@/lib/api';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Skeleton } from '@/components/ui/Skeleton';

export interface NdrAlertsPanelProps {
  ndrCases: NdrCaseDto[];
  notifications: NotificationDto[];
  isLoading: boolean;
  error: string | null;
  onRetry: () => void;
  onNdrUpdated: (ndrCase: NdrCaseDto, shipmentStatus: CanonicalStatus) => void;
  onNotificationRead: (updated: NotificationDto) => void;
}

export function NdrAlertsPanel({
  ndrCases,
  notifications,
  isLoading,
  error,
  onRetry,
  onNdrUpdated,
  onNotificationRead,
}: NdrAlertsPanelProps) {
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyNdrId, setBusyNdrId] = useState<string | null>(null);
  const [reattemptId, setReattemptId] = useState<string | null>(null);
  const [updatedPhone, setUpdatedPhone] = useState('');
  const [updatedInstructions, setUpdatedInstructions] = useState('');

  async function handleReattemptSubmit(id: string) {
    setActionError(null);
    const phoneTrim = updatedPhone.trim();
    if (phoneTrim && !/^[6-9]\d{9}$/.test(phoneTrim)) {
      setActionError('Alternate phone must be a valid 10-digit Indian mobile number.');
      return;
    }

    setBusyNdrId(id);
    try {
      const res = await submitNdrActionApi(id, {
        action: 'REATTEMPT',
        ...(phoneTrim ? { updatedPhone: phoneTrim } : {}),
        ...(updatedInstructions.trim()
          ? { updatedInstructions: updatedInstructions.trim() }
          : {}),
      });
      setReattemptId(null);
      setUpdatedPhone('');
      setUpdatedInstructions('');
      onNdrUpdated(res.ndrCase, res.shipmentStatus);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Unable to request reattempt.');
    } finally {
      setBusyNdrId(null);
    }
  }

  async function handleRto(id: string) {
    setActionError(null);
    setBusyNdrId(id);
    try {
      const res = await submitNdrActionApi(id, { action: 'RTO' });
      onNdrUpdated(res.ndrCase, res.shipmentStatus);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Unable to initiate RTO.');
    } finally {
      setBusyNdrId(null);
    }
  }

  async function handleMarkRead(id: string) {
    try {
      const updated = await markNotificationReadApi(id);
      onNotificationRead(updated);
    } catch {
      // non-fatal UI notification read error
    }
  }

  if (isLoading) {
    return (
      <div className="space-y-3" role="status" aria-busy="true">
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-28 w-full" />
      </div>
    );
  }

  if (error) {
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive"
      >
        <span>{error}</span>
        <Button variant="outline" size="sm" onClick={onRetry}>
          Retry
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface p-4">
        <div>
          <h2 className="text-sm font-semibold text-foreground">NDR Action Queue &amp; Alerts</h2>
          <p className="text-xs text-muted-foreground">
            Request a delivery reattempt with updated instructions or initiate Return to Origin
            (RTO).
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={onRetry}>
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          Refresh
        </Button>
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

      {/* NDR Cases */}
      <section aria-label="Non-delivery reports" className="space-y-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Non-Delivery Reports ({ndrCases.length})
        </h3>

        {ndrCases.length === 0 ? (
          <div className="rounded-lg border border-border bg-surface p-6 text-center text-xs text-muted-foreground">
            No NDR cases found on your shipments.
          </div>
        ) : (
          <ul className="space-y-3">
            {ndrCases.map((ndr) => (
              <li key={ndr.id} className="rounded-lg border border-border bg-surface p-4 text-xs">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="font-mono font-semibold text-foreground">
                      {ndr.awbNumber ?? ndr.orderNumber}{' '}
                      <span className="font-normal text-muted-foreground">
                        • {ndr.carrierName}
                      </span>
                    </p>
                    <p className="mt-1 text-muted-foreground">
                      Reason: <span className="text-foreground">{ndr.reasonCode}</span> • Attempt #
                      {ndr.attemptCount}
                    </p>
                  </div>
                  <Badge variant={ndr.actionTaken === 'PENDING' ? 'warning' : 'secondary'}>
                    {ndr.actionTaken}
                  </Badge>
                </div>

                {ndr.updatedInstructions && (
                  <p className="mt-2 rounded bg-surface-muted p-2 text-muted-foreground">
                    Instructions: {ndr.updatedInstructions}
                    {ndr.updatedPhone ? ` (Phone: ${ndr.updatedPhone})` : ''}
                  </p>
                )}

                {ndr.actionTaken === 'PENDING' && (
                  <div className="mt-3 space-y-2 border-t border-border pt-3">
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        disabled={busyNdrId === ndr.id}
                        onClick={() => {
                          setReattemptId(ndr.id);
                          setUpdatedPhone('');
                          setUpdatedInstructions('');
                        }}
                      >
                        <Truck className="h-3.5 w-3.5" aria-hidden="true" />
                        Request Reattempt
                      </Button>
                      <Button
                        variant="destructive"
                        size="sm"
                        disabled={busyNdrId === ndr.id}
                        onClick={() => void handleRto(ndr.id)}
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        {busyNdrId === ndr.id ? 'Updating...' : 'Initiate RTO'}
                      </Button>
                    </div>

                    {reattemptId === ndr.id && (
                      <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-3">
                        <Input
                          aria-label={`Alternate phone for ${ndr.orderNumber}`}
                          placeholder="Alt 10-digit phone (optional)"
                          value={updatedPhone}
                          onChange={(e) => setUpdatedPhone(e.target.value)}
                        />
                        <Input
                          aria-label={`Delivery instructions for ${ndr.orderNumber}`}
                          placeholder="Updated landmark / time slot"
                          value={updatedInstructions}
                          onChange={(e) => setUpdatedInstructions(e.target.value)}
                        />
                        <div className="flex gap-2">
                          <Button
                            size="sm"
                            disabled={busyNdrId === ndr.id}
                            onClick={() => void handleReattemptSubmit(ndr.id)}
                          >
                            Submit Reattempt
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setReattemptId(null)}
                          >
                            Cancel
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Persisted Notifications Feed */}
      <section aria-label="Account notifications" className="space-y-3">
        <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          <Bell className="h-3.5 w-3.5" aria-hidden="true" />
          Notifications ({notifications.filter((n) => !n.isRead).length} unread)
        </h3>

        {notifications.length === 0 ? (
          <div className="rounded-lg border border-border bg-surface p-6 text-center text-xs text-muted-foreground">
            No notifications yet.
          </div>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
            {notifications.map((n) => (
              <li key={n.id} className="flex flex-wrap items-start justify-between gap-3 p-4 text-xs">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-2">
                    <Badge variant={n.isRead ? 'outline' : 'default'}>{n.type}</Badge>
                    <span className="font-semibold text-foreground">{n.title}</span>
                  </div>
                  <p className="text-muted-foreground">{n.message}</p>
                </div>
                {!n.isRead && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void handleMarkRead(n.id)}
                  >
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    Mark Read
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
