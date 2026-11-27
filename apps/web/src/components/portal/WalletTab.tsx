'use client';

import { useState, type FormEvent } from 'react';
import {
  AlertCircle,
  ArrowDownLeft,
  ArrowUpRight,
  Banknote,
  PlusCircle,
  RefreshCw,
} from 'lucide-react';
import type {
  CodRemittanceDto,
  PaymentStubProvider,
  WalletDto,
  WalletLedgerEntryDto,
} from '@mca/shared';
import {
  ApiError,
  confirmWalletTopup,
  initiateWalletTopup,
} from '@/lib/api';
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

export interface WalletTabProps {
  wallet: WalletDto | null;
  entries: WalletLedgerEntryDto[];
  page: number;
  totalPages: number;
  isLoading: boolean;
  error: string | null;
  onRetry: () => void;
  onPageChange: (nextPage: number) => void;
  onTopupSuccess: (updatedWallet: WalletDto) => void;
  showRemittances?: boolean;
  remittances?: CodRemittanceDto[];
  eligibleCodSummary?: { shipmentCount: number; totalCodInr: string } | null;
  remittancesLoading?: boolean;
  remittancesError?: string | null;
  onRefreshRemittances?: () => void;
}

function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `topup-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function WalletTab({
  wallet,
  entries,
  page,
  totalPages,
  isLoading,
  error,
  onRetry,
  onPageChange,
  onTopupSuccess,
  showRemittances = false,
  remittances = [],
  eligibleCodSummary = null,
  remittancesLoading = false,
  remittancesError = null,
  onRefreshRemittances,
}: WalletTabProps) {
  const [amountInput, setAmountInput] = useState('1000');
  const [provider, setProvider] = useState<PaymentStubProvider>('RAZORPAY_STUB');
  const [topupError, setTopupError] = useState<string | null>(null);
  const [topupSuccessMsg, setTopupSuccessMsg] = useState<string | null>(null);
  const [isToppingUp, setIsToppingUp] = useState(false);

  async function handleTopup(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setTopupError(null);
    setTopupSuccessMsg(null);

    const amt = Number(amountInput);
    if (!Number.isFinite(amt) || amt < 10 || amt > 500_000) {
      setTopupError('Top-up amount must be between ₹10 and ₹5,00,000.');
      return;
    }

    setIsToppingUp(true);
    try {
      const order = await initiateWalletTopup({
        amountInr: amt,
        purpose: 'WALLET_TOPUP',
        provider,
      });
      if (!order.stubConfirmation) {
        throw new Error('Payment gateway stub confirmation unavailable.');
      }

      const res = await confirmWalletTopup(
        {
          amountInr: amt,
          gatewayOrderId: order.gatewayOrderId,
          gatewayPaymentId: order.stubConfirmation.gatewayPaymentId,
          gatewaySignature: order.stubConfirmation.gatewaySignature,
          provider,
        },
        generateIdempotencyKey(),
      );

      setTopupSuccessMsg(`Added ₹${amt.toFixed(2)} to wallet via ${provider}.`);
      onTopupSuccess(res.wallet);
    } catch (err) {
      setTopupError(err instanceof ApiError ? err.message : 'Wallet top-up failed.');
    } finally {
      setIsToppingUp(false);
    }
  }

  if (isLoading) {
    return (
      <div className="space-y-4" role="status" aria-busy="true">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }

  if (error) {
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive"
      >
        <div className="flex items-center gap-2">
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
        <Button variant="outline" size="sm" onClick={onRetry}>
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          Retry
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {wallet && (
        <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-lg border border-border bg-surface p-4">
            <p className="text-xs text-muted-foreground">Wallet Balance</p>
            <p className="mt-1 text-lg font-bold text-foreground">₹{wallet.balanceInr}</p>
          </div>
          <div className="rounded-lg border border-border bg-surface p-4">
            <p className="text-xs text-muted-foreground">On Hold</p>
            <p className="mt-1 text-lg font-bold text-foreground">₹{wallet.holdAmountInr}</p>
          </div>
          <div className="rounded-lg border border-border bg-surface p-4">
            <p className="text-xs text-muted-foreground">Credit Limit</p>
            <p className="mt-1 text-lg font-bold text-foreground">₹{wallet.creditLimitInr}</p>
          </div>
          <div className="rounded-lg border border-primary/30 bg-primary/5 p-4">
            <p className="text-xs font-medium text-primary">Available Spendable</p>
            <p className="mt-1 text-lg font-bold text-foreground">₹{wallet.availableBalanceInr}</p>
          </div>
        </section>
      )}

      <section className="rounded-lg border border-border bg-surface p-4 sm:p-5">
        <h2 className="text-sm font-semibold text-foreground">Top Up Wallet (Gateway Stub)</h2>
        <p className="mt-0.5 text-xs text-muted-foreground">
          Credits are recorded atomically in the immutable double-entry wallet ledger.
        </p>

        {topupError && (
          <div
            role="alert"
            className="mt-3 flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-2.5 text-xs text-destructive"
          >
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{topupError}</span>
          </div>
        )}
        {topupSuccessMsg && (
          <div
            role="status"
            className="mt-3 rounded-md border border-success-foreground/20 bg-success p-2.5 text-xs font-medium text-success-foreground"
          >
            {topupSuccessMsg}
          </div>
        )}

        <form onSubmit={handleTopup} className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="sm:w-48">
            <label htmlFor="topup-amount" className="block text-xs font-medium text-foreground">
              Amount (₹)
            </label>
            <Input
              id="topup-amount"
              type="text"
              inputMode="decimal"
              value={amountInput}
              onChange={(e) => setAmountInput(e.target.value)}
              required
              className="mt-1"
            />
          </div>
          <div className="sm:w-52">
            <label htmlFor="topup-provider" className="block text-xs font-medium text-foreground">
              Gateway Provider
            </label>
            <Select
              id="topup-provider"
              value={provider}
              onChange={(e) => setProvider(e.target.value as PaymentStubProvider)}
              className="mt-1"
            >
              <option value="RAZORPAY_STUB">Razorpay (Stub)</option>
              <option value="CASHFREE_STUB">Cashfree (Stub)</option>
            </Select>
          </div>
          <Button type="submit" disabled={isToppingUp}>
            <PlusCircle className="h-4 w-4" aria-hidden="true" />
            {isToppingUp ? 'Processing...' : 'Add Funds'}
          </Button>
        </form>
      </section>

      <section className="rounded-lg border border-border bg-surface">
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <h2 className="text-sm font-semibold text-foreground">Ledger Transactions</h2>
          <Button variant="ghost" size="sm" onClick={onRetry}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Refresh
          </Button>
        </div>

        {entries.length === 0 ? (
          <div className="p-8 text-center">
            <p className="text-sm font-medium text-foreground">No wallet transactions yet</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Top up your wallet or book a shipment to see ledger entries here.
            </p>
          </div>
        ) : (
          <>
            <ul className="divide-y divide-border md:hidden">
              {entries.map((entry) => (
                <li key={entry.id} className="space-y-1.5 p-4 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <Badge variant={entry.txnType === 'CREDIT' ? 'success' : 'destructive'}>
                      {entry.txnType === 'CREDIT' ? (
                        <ArrowDownLeft className="h-3 w-3" aria-hidden="true" />
                      ) : (
                        <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                      )}
                      {entry.txnType}
                    </Badge>
                    <span className="font-semibold text-foreground">
                      {entry.txnType === 'CREDIT' ? '+' : '-'}₹{entry.amountInr}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-muted-foreground">
                    <span>{entry.category}</span>
                    <span>Bal: ₹{entry.balanceAfterInr}</span>
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    {new Date(entry.createdAt).toLocaleString()}
                  </p>
                </li>
              ))}
            </ul>

            <div className="hidden md:block">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead>Category</TableHead>
                    <TableHead>Reference</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                    <TableHead className="text-right">Balance After</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {entries.map((entry) => (
                    <TableRow key={entry.id}>
                      <TableCell className="text-xs text-muted-foreground">
                        {new Date(entry.createdAt).toLocaleString()}
                      </TableCell>
                      <TableCell>
                        <Badge variant={entry.txnType === 'CREDIT' ? 'success' : 'destructive'}>
                          {entry.txnType === 'CREDIT' ? (
                            <ArrowDownLeft className="h-3 w-3" aria-hidden="true" />
                          ) : (
                            <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                          )}
                          {entry.txnType}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-xs font-medium">{entry.category}</TableCell>
                      <TableCell className="font-mono text-xs text-muted-foreground">
                        {entry.referenceId ?? '—'}
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs font-semibold">
                        {entry.txnType === 'CREDIT' ? '+' : '-'}₹{entry.amountInr}
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs">
                        ₹{entry.balanceAfterInr}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </>
        )}

        {totalPages > 1 && (
          <div className="flex items-center justify-between border-t border-border px-4 py-3 text-xs">
            <span className="text-muted-foreground">
              Page {page} of {totalPages}
            </span>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={page <= 1}
                onClick={() => onPageChange(page - 1)}
              >
                Previous
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={page >= totalPages}
                onClick={() => onPageChange(page + 1)}
              >
                Next
              </Button>
            </div>
          </div>
        )}
      </section>

      {showRemittances && (
        <section className="rounded-lg border border-border bg-surface">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
            <div>
              <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <Banknote className="h-4 w-4 text-primary" aria-hidden="true" />
                COD Remittances
              </h2>
              {eligibleCodSummary && (
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Unremitted Delivered COD: {eligibleCodSummary.shipmentCount} shipments (₹
                  {eligibleCodSummary.totalCodInr})
                </p>
              )}
            </div>
            {onRefreshRemittances && (
              <Button variant="ghost" size="sm" onClick={onRefreshRemittances}>
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Refresh
              </Button>
            )}
          </div>

          {remittancesLoading ? (
            <div className="space-y-2 p-4" role="status" aria-busy="true">
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
            </div>
          ) : remittancesError ? (
            <div
              role="alert"
              className="m-4 flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive"
            >
              <span>{remittancesError}</span>
              {onRefreshRemittances && (
                <Button variant="outline" size="sm" onClick={onRefreshRemittances}>
                  Retry
                </Button>
              )}
            </div>
          ) : remittances.length === 0 ? (
            <div className="p-6 text-center">
              <p className="text-sm font-medium text-foreground">No COD remittance batches yet</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Delivered COD shipments are reconciled into payout batches per carrier remit cycle.
              </p>
            </div>
          ) : (
            <>
              <ul className="divide-y divide-border md:hidden">
                {remittances.map((rem) => (
                  <li key={rem.id} className="space-y-1.5 p-4 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-foreground">
                        {rem.batchCode}
                      </span>
                      <Badge
                        variant={
                          rem.status === 'PAID'
                            ? 'success'
                            : rem.status === 'FAILED'
                              ? 'destructive'
                              : 'warning'
                        }
                      >
                        {rem.status}
                      </Badge>
                    </div>
                    <div className="flex items-center justify-between text-muted-foreground">
                      <span>
                        {rem.shipmentCount} orders • {rem.payoutMethod}
                      </span>
                      <span className="font-semibold text-foreground">₹{rem.netPayableInr}</span>
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      Total COD ₹{rem.totalCodInr} • Dues ₹{rem.deductionsInr}
                      {rem.utrNumber ? ` • UTR: ${rem.utrNumber}` : ''}
                    </p>
                  </li>
                ))}
              </ul>

              <div className="hidden md:block">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Batch Code</TableHead>
                      <TableHead>Orders</TableHead>
                      <TableHead className="text-right">Total COD</TableHead>
                      <TableHead className="text-right">Dues Deducted</TableHead>
                      <TableHead className="text-right">Net Payable</TableHead>
                      <TableHead>Payout Mode / UTR</TableHead>
                      <TableHead>Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {remittances.map((rem) => (
                      <TableRow key={rem.id}>
                        <TableCell className="font-mono text-xs font-semibold">
                          {rem.batchCode}
                        </TableCell>
                        <TableCell className="text-xs">{rem.shipmentCount}</TableCell>
                        <TableCell className="text-right font-mono text-xs">
                          ₹{rem.totalCodInr}
                        </TableCell>
                        <TableCell className="text-right font-mono text-xs text-muted-foreground">
                          ₹{rem.deductionsInr}
                        </TableCell>
                        <TableCell className="text-right font-mono text-xs font-semibold">
                          ₹{rem.netPayableInr}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {rem.payoutMethod}
                          {rem.utrNumber ? ` (${rem.utrNumber})` : ''}
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={
                              rem.status === 'PAID'
                                ? 'success'
                                : rem.status === 'FAILED'
                                  ? 'destructive'
                                  : 'warning'
                            }
                          >
                            {rem.status}
                          </Badge>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}
