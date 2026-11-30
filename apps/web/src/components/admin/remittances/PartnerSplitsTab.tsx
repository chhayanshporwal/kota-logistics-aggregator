'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Landmark,
  RefreshCw,
} from 'lucide-react';
import {
  CARRIER_PAYABLE_STATUSES,
  CARRIER_SETTLEMENT_MODES,
  CHECKOUT_PAYMENT_FLOWS,
  type AdminCarrierPayableRollupDto,
  type AdminPartnerSplitsResponseDto,
  type AdminShipmentWindow,
  type CarrierPayableStatus,
  type CarrierSettlementMode,
  type CheckoutPaymentFlow,
} from '@mca/shared';
import {
  ApiError,
  createCarrierSettlementBatchApi,
  downloadAdminPartnerSplitsCsv,
  fetchAdminPartnerSplits,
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

function makeBatchKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `csb-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

const MODE_LABELS: Record<CarrierSettlementMode, string> = {
  CARRIER_WALLET_AUTO: 'Carrier Wallet Auto-Debit',
  BANK_NEFT: 'Bank NEFT',
  COD_NETTED: 'COD Netted',
};

export function PartnerSplitsTab() {
  const [data, setData] = useState<AdminPartnerSplitsResponseDto | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const [paymentFlow, setPaymentFlow] = useState<CheckoutPaymentFlow | ''>('');
  const [payableStatus, setPayableStatus] = useState<CarrierPayableStatus | ''>('');
  const [windowFilter, setWindowFilter] = useState<AdminShipmentWindow>('all');
  const [page, setPage] = useState(1);

  const [settleTarget, setSettleTarget] = useState<AdminCarrierPayableRollupDto | null>(null);
  const [settlementMode, setSettlementMode] = useState<CarrierSettlementMode>('CARRIER_WALLET_AUTO');
  const [paymentRef, setPaymentRef] = useState('');
  const [isSettling, setIsSettling] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const settleKeysRef = useRef<Record<string, string>>({});

  const loadSplits = useCallback(
    async (opts?: {
      flow?: CheckoutPaymentFlow | '';
      payable?: CarrierPayableStatus | '';
      win?: AdminShipmentWindow;
      targetPage?: number;
    }) => {
      setIsLoading(true);
      setError(null);
      try {
        const res = await fetchAdminPartnerSplits({
          paymentFlow: opts?.flow ?? paymentFlow,
          carrierPayableStatus: opts?.payable ?? payableStatus,
          window: opts?.win ?? windowFilter,
          page: opts?.targetPage ?? page,
          limit: 25,
        });
        setData(res);
      } catch (err) {
        setError(
          err instanceof ApiError ? err.message : 'Unable to load 4-way partner splits.',
        );
      } finally {
        setIsLoading(false);
      }
    },
    [paymentFlow, payableStatus, windowFilter, page],
  );

  useEffect(() => {
    void loadSplits();
  }, [loadSplits]);

  function openSettleDialog(rollup: AdminCarrierPayableRollupDto) {
    setActionError(null);
    setSettleTarget(rollup);
    setSettlementMode('CARRIER_WALLET_AUTO');
    setPaymentRef('');
  }

  async function handleConfirmBatch(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!settleTarget || paymentRef.trim().length < 2) {
      setActionError('Payment reference or UTR is required.');
      return;
    }

    if (!settleKeysRef.current[settleTarget.carrierId]) {
      settleKeysRef.current[settleTarget.carrierId] = makeBatchKey();
    }
    const idempotencyKey = settleKeysRef.current[settleTarget.carrierId];

    setActionError(null);
    setIsSettling(true);
    try {
      const res = await createCarrierSettlementBatchApi(idempotencyKey, {
        carrierId: settleTarget.carrierId,
        settlementMode,
        paymentReference: paymentRef.trim(),
      });
      delete settleKeysRef.current[settleTarget.carrierId];
      setSettleTarget(null);
      setBanner(
        `Settled ${res.batch.shipmentCount} ${res.batch.carrierName} payables (₹${res.batch.totalCarrierPayableInr}, Batch ${res.batch.batchCode}).`,
      );
      await loadSplits();
    } catch (err) {
      setActionError(
        err instanceof ApiError ? err.message : 'Unable to settle carrier payable batch.',
      );
    } finally {
      setIsSettling(false);
    }
  }

  async function handleExportCsv() {
    setActionError(null);
    setIsExporting(true);
    try {
      const { blob, filename } = await downloadAdminPartnerSplitsCsv({
        paymentFlow,
        carrierPayableStatus: payableStatus,
        window: windowFilter,
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Unable to export 4-way splits CSV.');
    } finally {
      setIsExporting(false);
    }
  }

  if (isLoading && !data) {
    return (
      <div className="space-y-4" role="status" aria-busy="true">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-56 w-full" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div
        role="alert"
        className="flex items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-xs text-destructive"
      >
        <span>{error ?? 'Failed to load partner split ledger.'}</span>
        <Button size="sm" variant="outline" onClick={() => void loadSplits()}>
          Retry
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {banner && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-success-foreground/20 bg-success p-3 text-xs text-success-foreground"
        >
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            {banner}
          </span>
          <Button size="sm" variant="ghost" onClick={() => setBanner(null)}>
            Dismiss
          </Button>
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive"
        >
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{actionError}</span>
        </div>
      )}

      {/* 5 Financial KPI Cards */}
      <section aria-label="4-Way Partner Split KPIs" className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <div className="rounded-lg border border-border bg-surface p-3.5">
          <p className="text-[11px] text-muted-foreground">Total Collected</p>
          <p className="mt-1 font-mono text-lg font-bold text-foreground">
            ₹{data.summary.totalCollectedInr}
          </p>
        </div>
        <div className="rounded-lg border border-border bg-surface p-3.5">
          <p className="text-[11px] text-muted-foreground">Vendor Goods Share</p>
          <p className="mt-1 font-mono text-lg font-bold text-foreground">
            ₹{data.summary.totalVendorShareInr}
          </p>
        </div>
        <div className="rounded-lg border border-border bg-surface p-3.5">
          <p className="text-[11px] text-muted-foreground">Carrier Payable (Accrued / Settled)</p>
          <p className="mt-1 font-mono text-sm font-bold text-foreground">
            ₹{data.summary.totalCarrierPayableAccruedInr}{' '}
            <span className="text-xs font-normal text-muted-foreground">
              / ₹{data.summary.totalCarrierSettledInr}
            </span>
          </p>
        </div>
        <div className="rounded-lg border border-border bg-surface p-3.5">
          <p className="text-[11px] text-muted-foreground">GST Tax Reserve (SAC 996812)</p>
          <p className="mt-1 font-mono text-lg font-bold text-foreground">
            ₹{data.summary.totalGstReserveInr}
          </p>
        </div>
        <div className="rounded-lg border border-border bg-surface p-3.5">
          <p className="text-[11px] text-muted-foreground">MCA Net Margin (Retained)</p>
          <p className="mt-1 font-mono text-lg font-bold text-success-foreground">
            ₹{data.summary.totalMcaNetMarginInr}
          </p>
        </div>
      </section>

      {/* Per-Carrier Payable Rollups */}
      <section aria-label="Per-Carrier Payable Rollups" className="space-y-3">
        <h2 className="text-sm font-semibold text-foreground">
          Carrier Payables &amp; Batch Settlement
        </h2>
        {data.carrierRollups.length === 0 ? (
          <p className="rounded-lg border border-border bg-surface p-5 text-center text-xs text-muted-foreground">
            No carrier payables recorded yet.
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {data.carrierRollups.map((c) => (
              <div
                key={c.carrierId}
                className="flex flex-col justify-between gap-3 rounded-lg border border-border bg-surface p-4 text-xs"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-foreground">{c.carrierName}</span>
                    <Badge variant="outline">{c.carrierCode}</Badge>
                  </div>
                  <p className="mt-2 text-muted-foreground">
                    Accrued ({c.accruedCount}):{' '}
                    <span className="font-mono font-bold text-foreground">
                      ₹{c.accruedPayableInr}
                    </span>
                  </p>
                  <p className="text-muted-foreground">
                    Settled ({c.settledCount}):{' '}
                    <span className="font-mono text-foreground">₹{c.settledPayableInr}</span>
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  disabled={c.accruedCount === 0}
                  onClick={() => openSettleDialog(c)}
                >
                  <Landmark className="h-3.5 w-3.5" aria-hidden="true" />
                  Settle Carrier Batch
                </Button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Filter Bar & Audit Table */}
      <section aria-label="4-Way Partner Split Audit Table" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Select
              aria-label="Filter by payment flow"
              value={paymentFlow}
              onChange={(e) => {
                const next = e.target.value as CheckoutPaymentFlow | '';
                setPaymentFlow(next);
                setPage(1);
                void loadSplits({ flow: next, targetPage: 1 });
              }}
              className="h-8 w-auto text-xs"
            >
              <option value="">All Payment Flows</option>
              {CHECKOUT_PAYMENT_FLOWS.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </Select>

            <Select
              aria-label="Filter by carrier payable status"
              value={payableStatus}
              onChange={(e) => {
                const next = e.target.value as CarrierPayableStatus | '';
                setPayableStatus(next);
                setPage(1);
                void loadSplits({ payable: next, targetPage: 1 });
              }}
              className="h-8 w-auto text-xs"
            >
              <option value="">All Payable Statuses</option>
              {CARRIER_PAYABLE_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </Select>

            <Select
              aria-label="Filter by window"
              value={windowFilter}
              onChange={(e) => {
                const next = e.target.value as AdminShipmentWindow;
                setWindowFilter(next);
                setPage(1);
                void loadSplits({ win: next, targetPage: 1 });
              }}
              className="h-8 w-auto text-xs"
            >
              <option value="all">All Time</option>
              <option value="today">Today</option>
              <option value="7d">Last 7D</option>
              <option value="30d">Last 30D</option>
            </Select>
          </div>

          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => void loadSplits()}>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Refresh
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={isExporting}
              onClick={() => void handleExportCsv()}
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              {isExporting ? 'Exporting...' : 'Export 4-Way CSV'}
            </Button>
          </div>
        </div>

        <div className="rounded-lg border border-border bg-surface">
          {data.splits.length === 0 ? (
            <p className="p-6 text-center text-xs text-muted-foreground">
              No partner split records match the selected filters.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Order / AWB</TableHead>
                  <TableHead>Vendor / Carrier</TableHead>
                  <TableHead>Flow / Status</TableHead>
                  <TableHead>Collected</TableHead>
                  <TableHead>Vendor Share</TableHead>
                  <TableHead>Carrier Share</TableHead>
                  <TableHead>GST Reserve</TableHead>
                  <TableHead>MCA Margin</TableHead>
                  <TableHead>Payable Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.splits.map((s) => {
                  const isCancelled =
                    s.splitStatus === 'CANCELLED_REFUNDED' ||
                    s.carrierPayableStatus === 'REVERSED';

                  return (
                    <TableRow
                      key={s.id}
                      className={isCancelled ? 'bg-surface-muted/40 opacity-80' : ''}
                    >
                      <TableCell className="font-mono text-xs">
                        <p className={`font-semibold ${isCancelled ? 'text-muted-foreground line-through' : 'text-foreground'}`}>
                          {s.orderNumber}
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                          {s.awbNumber ?? 'Pending'} {s.externalOrderId ? `• ${s.externalOrderId}` : ''}
                        </p>
                      </TableCell>
                      <TableCell className="text-xs">
                        <p className="font-medium text-foreground">{s.businessName ?? s.vendorName}</p>
                        <p className="text-[11px] text-muted-foreground">
                          {s.carrierName} ({s.carrierCode})
                        </p>
                      </TableCell>
                      <TableCell className="text-xs">
                        <Badge variant="outline">{s.paymentFlow}</Badge>
                        <div className="mt-1">
                          {isCancelled ? (
                            <Badge
                              variant="outline"
                              className="border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-300"
                            >
                              {s.splitStatus}
                            </Badge>
                          ) : (
                            <p className="text-[11px] text-muted-foreground">{s.splitStatus}</p>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className={`font-mono text-xs ${isCancelled ? 'text-muted-foreground line-through' : ''}`}>
                        ₹{s.totalCollectedInr}
                      </TableCell>
                      <TableCell className={`font-mono text-xs ${isCancelled ? 'text-muted-foreground line-through' : ''}`}>
                        ₹{s.vendorNetPayableInr}
                      </TableCell>
                      <TableCell className={`font-mono text-xs ${isCancelled ? 'text-muted-foreground line-through' : ''}`}>
                        ₹{s.carrierShareInr}
                      </TableCell>
                      <TableCell className={`font-mono text-xs ${isCancelled ? 'text-muted-foreground line-through' : ''}`}>
                        ₹{s.gstReserveInr}
                      </TableCell>
                      <TableCell className={`font-mono text-xs font-semibold ${isCancelled ? 'text-muted-foreground line-through' : 'text-success-foreground'}`}>
                        ₹{s.mcaNetMarginInr}
                      </TableCell>
                      <TableCell className="text-xs">
                        <Badge
                          variant={
                            s.carrierPayableStatus === 'SETTLED_TO_CARRIER' ||
                            s.carrierPayableStatus === 'NETTED_BY_CARRIER'
                              ? 'success'
                              : s.carrierPayableStatus === 'REVERSED'
                                ? 'outline'
                                : 'secondary'
                          }
                          className={
                            s.carrierPayableStatus === 'REVERSED'
                              ? 'border-slate-300 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-300'
                              : ''
                          }
                        >
                          {s.carrierPayableStatus}
                        </Badge>
                        {s.carrierSettlementRef && (
                          <p className="mt-1 font-mono text-[10px] text-muted-foreground">
                            {s.carrierSettlementRef}
                          </p>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </div>
      </section>

      <Dialog
        open={Boolean(settleTarget)}
        onClose={() => !isSettling && setSettleTarget(null)}
        title="Settle Carrier Payable Batch"
        description={
          settleTarget
            ? `Settle ${settleTarget.accruedCount} accrued shipments for ${settleTarget.carrierName} totalling ₹${settleTarget.accruedPayableInr}`
            : ''
        }
      >
        {settleTarget && (
          <form onSubmit={handleConfirmBatch} className="space-y-4">
            <div>
              <label htmlFor="csb-mode" className="block text-xs font-medium text-foreground">
                Settlement Mode
              </label>
              <Select
                id="csb-mode"
                value={settlementMode}
                onChange={(e) => setSettlementMode(e.target.value as CarrierSettlementMode)}
                className="mt-1"
              >
                {CARRIER_SETTLEMENT_MODES.map((m) => (
                  <option key={m} value={m}>
                    {MODE_LABELS[m]}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <label htmlFor="csb-ref" className="block text-xs font-medium text-foreground">
                UTR / Wallet Settlement Reference
              </label>
              <Input
                id="csb-ref"
                value={paymentRef}
                onChange={(e) => setPaymentRef(e.target.value)}
                placeholder="e.g. UTR-CAR-20261130-01"
                required
                className="mt-1"
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isSettling}
                onClick={() => setSettleTarget(null)}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={isSettling}>
                {isSettling ? 'Settling...' : 'Confirm Batch Settlement'}
              </Button>
            </div>
          </form>
        )}
      </Dialog>
    </div>
  );
}
