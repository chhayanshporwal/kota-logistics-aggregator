'use client';

import { useState } from 'react';
import { AlertCircle, AlertTriangle, Check, MessageSquareWarning, RefreshCw } from 'lucide-react';
import type { DiscrepancyStatus, WalletDto, WeightDiscrepancyDto } from '@mca/shared';
import { acceptDiscrepancyApi, ApiError, disputeDiscrepancyApi } from '@/lib/api';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Skeleton } from '@/components/ui/Skeleton';

export interface DiscrepanciesPanelProps {
  discrepancies: WeightDiscrepancyDto[];
  isLoading: boolean;
  error: string | null;
  onRetry: () => void;
  onUpdated: (updated: WeightDiscrepancyDto, wallet?: WalletDto) => void;
}

function discrepancyBadge(status: DiscrepancyStatus) {
  if (status === 'OPEN') return 'warning';
  if (status === 'DISPUTED') return 'default';
  if (status === 'RESOLVED_WAIVED') return 'success';
  return 'secondary';
}

export function DiscrepanciesPanel({
  discrepancies,
  isLoading,
  error,
  onRetry,
  onUpdated,
}: DiscrepanciesPanelProps) {
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [disputingId, setDisputingId] = useState<string | null>(null);
  const [disputeReason, setDisputeReason] = useState('');

  async function handleAccept(id: string) {
    setActionError(null);
    setBusyId(id);
    try {
      const res = await acceptDiscrepancyApi(id);
      onUpdated(res.discrepancy, res.wallet);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Unable to accept discrepancy.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleDisputeSubmit(id: string) {
    setActionError(null);
    const trimmed = disputeReason.trim();
    if (trimmed.length < 5) {
      setActionError('Please enter at least 5 characters explaining the weight dispute.');
      return;
    }
    setBusyId(id);
    try {
      const updated = await disputeDiscrepancyApi(id, trimmed);
      setDisputingId(null);
      setDisputeReason('');
      onUpdated(updated);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Unable to submit dispute.');
    } finally {
      setBusyId(null);
    }
  }

  if (isLoading) {
    return (
      <div className="space-y-3" role="status" aria-busy="true">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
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
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface p-4">
        <div>
          <h2 className="text-sm font-semibold text-foreground">Weight Discrepancies &amp; Holds</h2>
          <p className="text-xs text-muted-foreground">
            Accept hub weight charges to release wallet holds, or dispute within the carrier&apos;s
            dispute window.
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

      {discrepancies.length === 0 ? (
        <div className="rounded-lg border border-border bg-surface p-8 text-center">
          <AlertTriangle className="mx-auto h-8 w-8 text-muted-foreground" aria-hidden="true" />
          <p className="mt-2 text-sm font-medium text-foreground">No weight discrepancies</p>
          <p className="mt-1 text-xs text-muted-foreground">
            All hub-audited shipments matched your declared weight.
          </p>
        </div>
      ) : (
        <ul className="space-y-3">
          {discrepancies.map((d) => (
            <li key={d.id} className="rounded-lg border border-border bg-surface p-4 text-xs">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="font-mono font-semibold text-foreground">
                    {d.awbNumber ?? d.orderNumber}{' '}
                    <span className="font-normal text-muted-foreground">({d.orderNumber})</span>
                  </p>
                  <p className="mt-1 text-muted-foreground">
                    Declared: <span className="font-mono font-medium">{d.declaredChargeableKg} kg</span>{' '}
                    → Kota Hub Actual:{' '}
                    <span className="font-mono font-medium text-foreground">
                      {d.actualChargeableKg} kg
                    </span>{' '}
                    • Hold: <span className="font-mono font-semibold text-foreground">₹{d.differentialInr}</span>
                  </p>
                </div>
                <Badge variant={discrepancyBadge(d.status)}>{d.status}</Badge>
              </div>

              {d.disputeReason && (
                <p className="mt-2 rounded bg-surface-muted p-2 text-muted-foreground">
                  Dispute note: {d.disputeReason}
                </p>
              )}
              {d.resolutionNotes && (
                <p className="mt-2 rounded bg-surface-muted p-2 text-muted-foreground">
                  Admin resolution: {d.resolutionNotes}
                </p>
              )}

              {(d.status === 'OPEN' || d.status === 'DISPUTED') && (
                <div className="mt-3 space-y-2 border-t border-border pt-3">
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      disabled={busyId === d.id}
                      onClick={() => void handleAccept(d.id)}
                    >
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      {busyId === d.id ? 'Processing...' : `Accept & Pay ₹${d.differentialInr}`}
                    </Button>
                    {d.status === 'OPEN' && disputingId !== d.id && (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busyId === d.id}
                        onClick={() => {
                          setDisputingId(d.id);
                          setDisputeReason('');
                        }}
                      >
                        <MessageSquareWarning className="h-3.5 w-3.5" aria-hidden="true" />
                        Dispute
                      </Button>
                    )}
                  </div>

                  {disputingId === d.id && (
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <Input
                        aria-label={`Dispute reason for ${d.orderNumber}`}
                        placeholder="Describe why actual weight is incorrect..."
                        value={disputeReason}
                        onChange={(e) => setDisputeReason(e.target.value)}
                        className="flex-1"
                      />
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          disabled={busyId === d.id}
                          onClick={() => void handleDisputeSubmit(d.id)}
                        >
                          Submit Dispute
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setDisputingId(null)}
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
    </div>
  );
}
