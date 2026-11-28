'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertCircle, Check, RefreshCw, ShieldAlert, X } from 'lucide-react';
import {
  DISCREPANCY_STATUSES,
  type DiscrepancyStatus,
  type WeightDiscrepancyDto,
} from '@mca/shared';
import {
  ApiError,
  clearAuthSession,
  fetchDiscrepancies,
  getAccessToken,
  getStoredUser,
  resolveAdminDiscrepancyApi,
  type AuthUser,
} from '@/lib/api';
import { AdminHeader } from '@/components/admin/carriers/AdminHeader';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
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

export default function AdminDiscrepanciesPage() {
  const router = useRouter();
  const routerRef = useRef(router);
  routerRef.current = router;

  const [user, setUser] = useState<AuthUser | null>(null);
  const [authReady, setAuthReady] = useState(false);

  const [discrepancies, setDiscrepancies] = useState<WeightDiscrepancyDto[]>([]);
  const [statusFilter, setStatusFilter] = useState<DiscrepancyStatus | ''>('');
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [resolving, setResolving] = useState<{
    id: string;
    decision: 'UPHOLD' | 'WAIVE';
  } | null>(null);
  const [notes, setNotes] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const loadList = useCallback(async (status: DiscrepancyStatus | '') => {
    setIsLoading(true);
    setError(null);
    try {
      const list = await fetchDiscrepancies(status);
      setDiscrepancies(list);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        clearAuthSession();
        routerRef.current.replace('/login?next=/admin/discrepancies');
        return;
      }
      setError(err instanceof ApiError ? err.message : 'Failed to load weight discrepancies.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    const token = getAccessToken();
    const stored = getStoredUser();
    if (!token || !stored) {
      routerRef.current.replace('/login?next=/admin/discrepancies');
      return;
    }
    if (stored.role !== 'SUPER_ADMIN') {
      routerRef.current.replace('/portal');
      return;
    }
    setUser(stored);
    setAuthReady(true);
    void loadList('');
  }, [loadList]);

  async function handleConfirmResolve() {
    if (!resolving) return;
    setActionError(null);
    const trimmed = notes.trim();
    if (trimmed.length < 3) {
      setActionError('Resolution notes are required (min 3 characters).');
      return;
    }
    setIsSaving(true);
    try {
      const res = await resolveAdminDiscrepancyApi(resolving.id, {
        decision: resolving.decision,
        resolutionNotes: trimmed,
      });
      setDiscrepancies((prev) =>
        prev.map((d) => (d.id === res.discrepancy.id ? res.discrepancy : d)),
      );
      setResolving(null);
      setNotes('');
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Unable to resolve discrepancy.');
    } finally {
      setIsSaving(false);
    }
  }

  if (!authReady) {
    return (
      <div className="mx-auto max-w-screen-2xl space-y-4 p-4 lg:p-6" role="status" aria-busy="true">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <AdminHeader
        user={user}
        activeNav="discrepancies"
        onSignOut={() => {
          clearAuthSession();
          router.push('/login');
        }}
      />

      <main className="mx-auto max-w-screen-2xl space-y-4 px-4 py-5 lg:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface p-4">
          <div>
            <h1 className="text-lg font-bold text-foreground">Weight Discrepancy Settlement</h1>
            <p className="text-xs text-muted-foreground">
              Review Kota Hub weight holds and uphold charges or waive holds back to the customer
              wallet.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Select
              aria-label="Filter discrepancies by status"
              value={statusFilter}
              onChange={(e) => {
                const next = e.target.value as DiscrepancyStatus | '';
                setStatusFilter(next);
                void loadList(next);
              }}
              className="w-44"
            >
              <option value="">All Statuses</option>
              {DISCREPANCY_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </Select>
            <Button variant="outline" size="sm" onClick={() => void loadList(statusFilter)}>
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

        {resolving && (
          <div className="rounded-lg border border-primary/30 bg-surface p-4 shadow-sm">
            <p className="text-xs font-semibold text-foreground">
              Confirm {resolving.decision === 'UPHOLD' ? 'Uphold Charge' : 'Waive Hold'}
            </p>
            <div className="mt-2 flex flex-col gap-2 sm:flex-row">
              <Input
                aria-label="Resolution notes"
                placeholder="Enter resolution notes (e.g. Scale photo verified / Goodwill waiver)"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="flex-1"
              />
              <div className="flex gap-2">
                <Button size="sm" disabled={isSaving} onClick={() => void handleConfirmResolve()}>
                  {isSaving ? 'Saving...' : 'Confirm'}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setResolving(null)}>
                  Cancel
                </Button>
              </div>
            </div>
          </div>
        )}

        {isLoading ? (
          <Skeleton className="h-48 w-full" />
        ) : error ? (
          <div
            role="alert"
            className="flex items-center justify-between rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive"
          >
            <span>{error}</span>
            <Button variant="outline" size="sm" onClick={() => void loadList(statusFilter)}>
              Retry
            </Button>
          </div>
        ) : discrepancies.length === 0 ? (
          <div className="rounded-lg border border-border bg-surface p-8 text-center">
            <ShieldAlert className="mx-auto h-8 w-8 text-muted-foreground" aria-hidden="true" />
            <p className="mt-2 text-sm font-medium text-foreground">No weight discrepancies found</p>
          </div>
        ) : (
          <div className="rounded-lg border border-border bg-surface">
            <ul className="divide-y divide-border md:hidden">
              {discrepancies.map((d) => (
                <li key={d.id} className="space-y-2 p-4 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-semibold">{d.awbNumber ?? d.orderNumber}</span>
                    <Badge variant={d.status === 'DISPUTED' ? 'warning' : 'secondary'}>
                      {d.status}
                    </Badge>
                  </div>
                  <p className="text-muted-foreground">
                    {d.declaredChargeableKg} kg → {d.actualChargeableKg} kg • ₹{d.differentialInr}
                  </p>
                  {d.disputeReason && <p className="text-foreground">Dispute: {d.disputeReason}</p>}
                  {(d.status === 'OPEN' || d.status === 'DISPUTED') && (
                    <div className="flex gap-2 pt-1">
                      <Button
                        size="sm"
                        onClick={() => setResolving({ id: d.id, decision: 'UPHOLD' })}
                      >
                        Uphold
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setResolving({ id: d.id, decision: 'WAIVE' })}
                      >
                        Waive
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>

            <div className="hidden md:block">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Order / AWB</TableHead>
                    <TableHead>Declared → Actual</TableHead>
                    <TableHead className="text-right">Hold (₹)</TableHead>
                    <TableHead>Status &amp; Notes</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {discrepancies.map((d) => (
                    <TableRow key={d.id}>
                      <TableCell className="font-mono text-xs">
                        <p className="font-semibold text-foreground">
                          {d.awbNumber ?? d.orderNumber}
                        </p>
                        <p className="text-[11px] text-muted-foreground">{d.orderNumber}</p>
                      </TableCell>
                      <TableCell className="font-mono text-xs">
                        {d.declaredChargeableKg} kg → {d.actualChargeableKg} kg
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs font-semibold">
                        ₹{d.differentialInr}
                      </TableCell>
                      <TableCell className="text-xs">
                        <Badge variant={d.status === 'DISPUTED' ? 'warning' : 'secondary'}>
                          {d.status}
                        </Badge>
                        {d.disputeReason && (
                          <p className="mt-1 max-w-xs truncate text-muted-foreground">
                            Dispute: {d.disputeReason}
                          </p>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        {(d.status === 'OPEN' || d.status === 'DISPUTED') && (
                          <div className="flex justify-end gap-2">
                            <Button
                              size="sm"
                              onClick={() => setResolving({ id: d.id, decision: 'UPHOLD' })}
                            >
                              <Check className="h-3.5 w-3.5" aria-hidden="true" />
                              Uphold
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => setResolving({ id: d.id, decision: 'WAIVE' })}
                            >
                              <X className="h-3.5 w-3.5" aria-hidden="true" />
                              Waive
                            </Button>
                          </div>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
