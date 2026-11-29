'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { AlertCircle, CheckCircle2, RefreshCw, ShieldAlert } from 'lucide-react';
import {
  CLAIM_STATUSES,
  type ClaimStatus,
  type ShipmentClaimDto,
} from '@mca/shared';
import {
  adjudicateAdminClaim,
  ApiError,
  clearAuthSession,
  fetchAdminClaims,
  getAccessToken,
  getStoredUser,
  type AuthUser,
} from '@/lib/api';
import { AdminHeader } from '@/components/admin/carriers/AdminHeader';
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

function claimBadgeVariant(status: ClaimStatus) {
  if (status === 'PAID' || status === 'APPROVED') return 'success';
  if (status === 'REJECTED') return 'destructive';
  if (status === 'UNDER_REVIEW') return 'warning';
  return 'default';
}

function maxClaimPayableInr(claim: ShipmentClaimDto): string {
  const capPaise = Math.min(
    Math.round(Number(claim.claimedAmountInr) * 100),
    Math.round(Number(claim.declaredValueInr) * 100),
    Math.round(Number(claim.liabilityCapInr) * 100),
  );
  return (capPaise / 100).toFixed(2);
}

export default function AdminClaimsPage() {
  const router = useRouter();
  const routerRef = useRef(router);
  routerRef.current = router;

  const [user, setUser] = useState<AuthUser | null>(null);
  const [authReady, setAuthReady] = useState(false);

  const [claims, setClaims] = useState<ShipmentClaimDto[]>([]);
  const [statusFilter, setStatusFilter] = useState<ClaimStatus | ''>('');
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);

  const [target, setTarget] = useState<ShipmentClaimDto | null>(null);
  const [decision, setDecision] = useState<'UNDER_REVIEW' | 'APPROVE' | 'REJECT'>('APPROVE');
  const [approvedAmount, setApprovedAmount] = useState('');
  const [adminNotes, setAdminNotes] = useState('');
  const [modalError, setModalError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const loadClaims = useCallback(async (status: ClaimStatus | '') => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await fetchAdminClaims({ status, page: 1, limit: 50 });
      setClaims(res.claims);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        clearAuthSession();
        routerRef.current.replace('/login?next=/admin/claims');
        return;
      }
      setError(err instanceof ApiError ? err.message : 'Failed to load insurance claims.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    const token = getAccessToken();
    const stored = getStoredUser();
    if (!token || !stored) {
      routerRef.current.replace('/login?next=/admin/claims');
      return;
    }
    if (stored.role !== 'SUPER_ADMIN') {
      routerRef.current.replace('/portal');
      return;
    }
    setUser(stored);
    setAuthReady(true);
    void loadClaims('');
  }, [loadClaims]);

  function openAdjudicate(claim: ShipmentClaimDto) {
    setTarget(claim);
    setDecision('APPROVE');
    setApprovedAmount(maxClaimPayableInr(claim));
    setAdminNotes(claim.adminNotes ?? '');
    setModalError(null);
  }

  async function handleConfirmAdjudicate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!target) return;
    setModalError(null);

    if (decision === 'REJECT' && adminNotes.trim().length < 3) {
      setModalError('Admin notes are required when rejecting a claim (min 3 characters).');
      return;
    }

    let approvedAmountInr: number | undefined;
    if (decision === 'APPROVE') {
      const maxStr = maxClaimPayableInr(target);
      const val = Number(approvedAmount);
      if (!Number.isFinite(val) || val <= 0 || val > Number(maxStr)) {
        setModalError(`Approved amount must be > 0 and <= ₹${maxStr}.`);
        return;
      }
      approvedAmountInr = val;
    }

    setIsSaving(true);
    try {
      const res = await adjudicateAdminClaim(target.id, {
        decision,
        ...(approvedAmountInr !== undefined ? { approvedAmountInr } : {}),
        ...(adminNotes.trim() ? { adminNotes: adminNotes.trim() } : {}),
      });
      setClaims((prev) => prev.map((c) => (c.id === res.claim.id ? res.claim : c)));
      setTarget(null);
      setBannerMessage(
        res.claim.status === 'PAID'
          ? `Claim ${res.claim.claimNumber} approved & ₹${res.claim.approvedAmountInr} credited to wallet.`
          : `Claim ${res.claim.claimNumber} updated to ${res.claim.status}.`,
      );
    } catch (err) {
      setModalError(err instanceof ApiError ? err.message : 'Unable to adjudicate claim.');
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
        activeNav="claims"
        onSignOut={() => {
          clearAuthSession();
          router.replace('/login');
        }}
      />

      <main className="mx-auto max-w-screen-2xl space-y-5 px-4 py-5 lg:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-foreground">
              Lost &amp; Damaged Insurance Claims
            </h1>
            <p className="text-xs text-muted-foreground">
              Adjudicate customer/vendor claims within carrier liability caps and credit approved
              payouts idempotently to wallets.
            </p>
          </div>
          <div className="flex w-full items-center gap-2 sm:w-auto">
            <Select
              aria-label="Filter claims by status"
              value={statusFilter}
              onChange={(e) => {
                const next = e.target.value as ClaimStatus | '';
                setStatusFilter(next);
                void loadClaims(next);
              }}
              className="sm:w-48"
            >
              <option value="">All Statuses</option>
              {CLAIM_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </Select>
            <Button variant="outline" size="sm" onClick={() => void loadClaims(statusFilter)}>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Refresh
            </Button>
          </div>
        </div>

        {bannerMessage && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-success-foreground/20 bg-success p-3 text-xs font-medium text-success-foreground"
          >
            <span className="inline-flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              {bannerMessage}
            </span>
            <button
              type="button"
              onClick={() => setBannerMessage(null)}
              className="underline hover:opacity-80"
            >
              Dismiss
            </button>
          </div>
        )}

        {isLoading ? (
          <div className="space-y-3" role="status" aria-busy="true">
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : error ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive"
          >
            <span>{error}</span>
            <Button variant="outline" size="sm" onClick={() => void loadClaims(statusFilter)}>
              Retry
            </Button>
          </div>
        ) : claims.length === 0 ? (
          <div className="rounded-lg border border-border bg-surface p-8 text-center">
            <ShieldAlert className="mx-auto h-8 w-8 text-muted-foreground" aria-hidden="true" />
            <p className="mt-2 text-sm font-medium text-foreground">No insurance claims found</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Claims filed on LOST_OR_DAMAGED shipments will appear here for adjudication.
            </p>
          </div>
        ) : (
          <div className="rounded-lg border border-border bg-surface">
            <ul className="divide-y divide-border md:hidden">
              {claims.map((c) => (
                <li key={c.id} className="space-y-2 p-4 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-mono font-semibold text-foreground">{c.claimNumber}</p>
                      <p className="text-muted-foreground">
                        {c.awbNumber ?? c.orderNumber} • {c.carrierName}
                      </p>
                    </div>
                    <Badge variant={claimBadgeVariant(c.status)}>{c.status}</Badge>
                  </div>
                  <p className="text-muted-foreground">
                    {c.ownerName ?? c.userId} • {c.reason} • Claimed ₹{c.claimedAmountInr} (Cap ₹
                    {c.liabilityCapInr})
                  </p>
                  {c.status !== 'PAID' && c.status !== 'REJECTED' && (
                    <Button size="sm" onClick={() => openAdjudicate(c)}>
                      Adjudicate
                    </Button>
                  )}
                </li>
              ))}
            </ul>

            <div className="hidden md:block">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Claim #</TableHead>
                    <TableHead>Shipment / Carrier</TableHead>
                    <TableHead>Claimant</TableHead>
                    <TableHead>Reason</TableHead>
                    <TableHead className="text-right">Declared</TableHead>
                    <TableHead className="text-right">Claimed</TableHead>
                    <TableHead className="text-right">Cap</TableHead>
                    <TableHead className="text-right">Approved</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Action</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {claims.map((c) => (
                    <TableRow key={c.id}>
                      <TableCell className="font-mono text-xs font-semibold">
                        {c.claimNumber}
                      </TableCell>
                      <TableCell className="text-xs">
                        <p className="font-mono font-medium text-foreground">
                          {c.awbNumber ?? c.orderNumber}
                        </p>
                        <p className="text-muted-foreground">{c.carrierName}</p>
                      </TableCell>
                      <TableCell className="text-xs">
                        <p className="font-medium text-foreground">{c.ownerName ?? '—'}</p>
                        <p className="text-muted-foreground">{c.ownerEmail ?? c.userId}</p>
                      </TableCell>
                      <TableCell className="text-xs">{c.reason}</TableCell>
                      <TableCell className="text-right font-mono text-xs">
                        ₹{c.declaredValueInr}
                      </TableCell>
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
                      <TableCell className="text-right">
                        {c.status !== 'PAID' && c.status !== 'REJECTED' ? (
                          <Button size="sm" onClick={() => openAdjudicate(c)}>
                            Adjudicate
                          </Button>
                        ) : (
                          <span className="text-xs text-muted-foreground">Finalized</span>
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

      <Dialog
        open={Boolean(target)}
        onClose={() => !isSaving && setTarget(null)}
        title="Adjudicate Insurance Claim"
        description={
          target
            ? `${target.claimNumber} • ${target.awbNumber ?? target.orderNumber} (${target.reason})`
            : undefined
        }
      >
        {target && (
          <form onSubmit={handleConfirmAdjudicate} className="space-y-4">
            <div className="rounded-md border border-border bg-surface-muted p-3 text-xs">
              <p className="text-foreground">{target.description}</p>
              <p className="mt-1.5 text-muted-foreground">
                Declared: <strong>₹{target.declaredValueInr}</strong> • Claimed:{' '}
                <strong>₹{target.claimedAmountInr}</strong> • Coverage Cap (Carrier/FOV):{' '}
                <strong>₹{target.liabilityCapInr}</strong> • Max: ₹{maxClaimPayableInr(target)}
              </p>
            </div>

            {modalError && (
              <div
                role="alert"
                className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-2.5 text-xs text-destructive"
              >
                <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{modalError}</span>
              </div>
            )}

            <div>
              <label htmlFor="claim-decision" className="block text-xs font-medium text-foreground">
                Decision
              </label>
              <Select
                id="claim-decision"
                value={decision}
                onChange={(e) =>
                  setDecision(e.target.value as 'UNDER_REVIEW' | 'APPROVE' | 'REJECT')
                }
                disabled={isSaving}
                className="mt-1"
              >
                {target.status === 'SUBMITTED' && (
                  <option value="UNDER_REVIEW">Mark Under Review</option>
                )}
                <option value="APPROVE">Approve &amp; Pay to Wallet</option>
                <option value="REJECT">Reject Claim</option>
              </Select>
            </div>

            {decision === 'APPROVE' && (
              <div>
                <label
                  htmlFor="claim-approved-amount"
                  className="block text-xs font-medium text-foreground"
                >
                  Approved Payout Amount (₹) — Max: ₹{maxClaimPayableInr(target)}
                </label>
                <Input
                  id="claim-approved-amount"
                  type="text"
                  inputMode="decimal"
                  value={approvedAmount}
                  onChange={(e) => setApprovedAmount(e.target.value)}
                  disabled={isSaving}
                  required
                  className="mt-1"
                />
              </div>
            )}

            <div>
              <label htmlFor="claim-admin-notes" className="block text-xs font-medium text-foreground">
                Admin Notes {decision === 'REJECT' ? '*' : '(optional)'}
              </label>
              <Input
                id="claim-admin-notes"
                placeholder="Verification findings or rejection reason"
                value={adminNotes}
                onChange={(e) => setAdminNotes(e.target.value)}
                disabled={isSaving}
                className="mt-1"
              />
            </div>

            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isSaving}
                onClick={() => setTarget(null)}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={isSaving}>
                {isSaving ? 'Saving...' : 'Confirm Decision'}
              </Button>
            </div>
          </form>
        )}
      </Dialog>
    </div>
  );
}
