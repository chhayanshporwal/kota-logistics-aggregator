'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import {
  AlertCircle,
  Banknote,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  PlusCircle,
  RefreshCw,
  Upload,
} from 'lucide-react';
import {
  REMITTANCE_STATUSES,
  type CarrierCodSettlementImportResultDto,
  type CodRemittanceDto,
  type CodRemittancePreviewDto,
  type PayoutMethod,
  type RemittanceStatus,
} from '@mca/shared';
import {
  ApiError,
  clearAuthSession,
  createAdminRemittanceBatch,
  downloadAdminRemittanceNeftCsv,
  fetchAdminRemittancePreviews,
  fetchAdminRemittances,
  getAccessToken,
  getStoredUser,
  importAdminCarrierSettlementCsv,
  settleAdminRemittanceBatch,
  type AuthUser,
} from '@/lib/api';
import { AdminHeader } from '@/components/admin/carriers/AdminHeader';
import { PartnerSplitsTab } from '@/components/admin/remittances/PartnerSplitsTab';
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

function makeBatchIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `remit-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export default function AdminRemittancesPage() {
  const router = useRouter();
  const routerRef = useRef(router);
  routerRef.current = router;

  const [user, setUser] = useState<AuthUser | null>(null);
  const [authReady, setAuthReady] = useState(false);

  const [previews, setPreviews] = useState<CodRemittancePreviewDto[]>([]);
  const [remittances, setRemittances] = useState<CodRemittanceDto[]>([]);
  const [activeSection, setActiveSection] = useState<'remittances' | 'splits'>('remittances');
  const [statusFilter, setStatusFilter] = useState<RemittanceStatus | ''>('');
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [settlementFile, setSettlementFile] = useState<File | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [importResult, setImportResult] = useState<CarrierCodSettlementImportResultDto | null>(
    null,
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);

  const [creatingVendorId, setCreatingVendorId] = useState<string | null>(null);
  const batchKeysRef = useRef<Record<string, string>>({});

  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [settleTarget, setSettleTarget] = useState<CodRemittanceDto | null>(null);
  const [payoutMethod, setPayoutMethod] = useState<PayoutMethod>('BANK_NEFT');
  const [utrNumber, setUtrNumber] = useState('');
  const [settleNotes, setSettleNotes] = useState('');
  const [isSettling, setIsSettling] = useState(false);

  const loadData = useCallback(async (status: RemittanceStatus | '') => {
    setIsLoading(true);
    setError(null);
    try {
      const [previewRows, listRes] = await Promise.all([
        fetchAdminRemittancePreviews(),
        fetchAdminRemittances({ status, page: 1, limit: 30 }),
      ]);
      setPreviews(previewRows);
      setRemittances(listRes.remittances);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        clearAuthSession();
        routerRef.current.replace('/login?next=/admin/remittances');
        return;
      }
      setError(err instanceof ApiError ? err.message : 'Failed to load COD remittances.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    const token = getAccessToken();
    const stored = getStoredUser();
    if (!token || !stored) {
      routerRef.current.replace('/login?next=/admin/remittances');
      return;
    }
    if (stored.role !== 'SUPER_ADMIN') {
      routerRef.current.replace('/portal');
      return;
    }
    setUser(stored);
    setAuthReady(true);
    void loadData('');
  }, [loadData]);

  async function handleImportSettlement(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!settlementFile) {
      setActionError('Choose a carrier COD settlement CSV file first.');
      return;
    }
    setActionError(null);
    setImportResult(null);
    setIsImporting(true);
    try {
      const res = await importAdminCarrierSettlementCsv(settlementFile);
      setImportResult(res);
      setSettlementFile(null);
      await loadData(statusFilter);
    } catch (err) {
      setActionError(
        err instanceof ApiError ? err.message : 'Unable to import carrier settlement CSV.',
      );
    } finally {
      setIsImporting(false);
    }
  }

  async function handleCreateBatch(preview: CodRemittancePreviewDto) {
    setActionError(null);
    setBannerMessage(null);
    setCreatingVendorId(preview.vendorId);

    if (!batchKeysRef.current[preview.vendorId]) {
      batchKeysRef.current[preview.vendorId] = makeBatchIdempotencyKey();
    }
    const idempotencyKey = batchKeysRef.current[preview.vendorId];

    try {
      const res = await createAdminRemittanceBatch(
        {
          vendorUserId: preview.vendorId,
          shipmentIds: preview.shipments.map((s) => s.id),
        },
        idempotencyKey,
      );
      delete batchKeysRef.current[preview.vendorId];
      setBannerMessage(
        `Created COD remittance batch ${res.remittance.batchCode} (Net Payable: ₹${res.remittance.netPayableInr}).`,
      );
      await loadData(statusFilter);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Unable to create remittance batch.');
    } finally {
      setCreatingVendorId(null);
    }
  }

  async function handleDownloadNeftCsv(remittance: CodRemittanceDto) {
    setActionError(null);
    setDownloadingId(remittance.id);
    try {
      const { blob, filename } = await downloadAdminRemittanceNeftCsv(remittance.id);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Unable to download NEFT CSV.');
    } finally {
      setDownloadingId(null);
    }
  }

  function openSettleDialog(rem: CodRemittanceDto) {
    setActionError(null);
    setSettleTarget(rem);
    setPayoutMethod('BANK_NEFT');
    setUtrNumber('');
    setSettleNotes('');
  }

  async function handleConfirmSettle(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!settleTarget) return;
    if (payoutMethod === 'BANK_NEFT' && utrNumber.trim().length === 0) {
      setActionError('UTR number is required for BANK_NEFT payout.');
      return;
    }

    setActionError(null);
    setIsSettling(true);
    try {
      const res = await settleAdminRemittanceBatch(settleTarget.id, {
        payoutMethod,
        ...(payoutMethod === 'BANK_NEFT' ? { utrNumber: utrNumber.trim() } : {}),
        ...(settleNotes.trim() ? { notes: settleNotes.trim() } : {}),
      });
      setSettleTarget(null);
      setBannerMessage(
        `Settled batch ${res.remittance.batchCode} via ${res.remittance.payoutMethod} (₹${res.remittance.netPayableInr}).`,
      );
      await loadData(statusFilter);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Unable to settle batch.');
    } finally {
      setIsSettling(false);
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
        activeNav="remittances"
        onSignOut={() => {
          clearAuthSession();
          router.replace('/login');
        }}
      />

      <main className="mx-auto max-w-screen-2xl space-y-5 px-4 py-5 lg:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-foreground">
              COD Remittance Reconciliation &amp; Payouts
            </h1>
            <p className="text-xs text-muted-foreground">
              Import carrier COD settlements, reconcile settled wallet deficits, generate payout
              batches, and export bank NEFT CSVs.
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={() => void loadData(statusFilter)}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Refresh
          </Button>
        </div>

        <div
          role="tablist"
          aria-label="Remittance and Split Ledger sections"
          className="flex border-b border-border"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeSection === 'remittances'}
            onClick={() => setActiveSection('remittances')}
            className={`border-b-2 px-4 py-2 text-xs font-medium transition-colors ${
              activeSection === 'remittances'
                ? 'border-primary text-primary'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            }`}
          >
            Vendor COD Remittances
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeSection === 'splits'}
            onClick={() => setActiveSection('splits')}
            className={`border-b-2 px-4 py-2 text-xs font-medium transition-colors ${
              activeSection === 'splits'
                ? 'border-primary text-primary'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            }`}
          >
            Partner Splits &amp; Carrier Payables
          </button>
        </div>

        {activeSection === 'splits' ? (
          <PartnerSplitsTab />
        ) : (
          <>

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

        {actionError && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive"
          >
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{actionError}</span>
          </div>
        )}

        {/* Carrier Settlement CSV Import */}
        <section className="rounded-lg border border-border bg-surface p-4">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <FileSpreadsheet className="h-4 w-4 text-primary" aria-hidden="true" />
            Import Carrier COD Settlement CSV
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Expected columns: <code>awbNumber, settledAmountInr, settlementRef, settledAt</code>.
          </p>

          <form
            onSubmit={handleImportSettlement}
            className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-center"
          >
            <input
              aria-label="Carrier COD settlement CSV file"
              type="file"
              accept=".csv,text/csv"
              onChange={(e) => setSettlementFile(e.target.files?.[0] ?? null)}
              className="block w-full text-xs text-muted-foreground file:mr-3 file:rounded-md file:border file:border-border file:bg-surface-muted file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-foreground hover:file:bg-surface sm:max-w-sm"
            />
            <Button type="submit" size="sm" disabled={isImporting}>
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              {isImporting ? 'Importing...' : 'Import Settlement'}
            </Button>
          </form>

          {importResult && (
            <div
              role="status"
              className="mt-3 space-y-1 rounded-md border border-border bg-surface-muted p-3 text-xs"
            >
              <p className="font-semibold text-foreground">
                Matched {importResult.matchedCount} shipment(s) • Unmatched:{' '}
                {importResult.unmatchedAwbs.length} • Variances: {importResult.variances.length}
              </p>
              {importResult.unmatchedAwbs.length > 0 && (
                <p className="text-muted-foreground">
                  Unmatched AWBs: {importResult.unmatchedAwbs.join(', ')}
                </p>
              )}
              {importResult.variances.length > 0 && (
                <ul className="space-y-0.5 text-warning-foreground">
                  {importResult.variances.map((v) => (
                    <li key={v.awbNumber}>
                      Variance {v.awbNumber}: expected ₹{v.expectedCodInr}, carrier settled ₹
                      {v.settledInr} (diff ₹{v.diffInr})
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </section>

        {isLoading ? (
          <div className="space-y-3" role="status" aria-busy="true">
            <Skeleton className="h-36 w-full" />
            <Skeleton className="h-48 w-full" />
          </div>
        ) : error ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive"
          >
            <span>{error}</span>
            <Button variant="outline" size="sm" onClick={() => void loadData(statusFilter)}>
              Retry
            </Button>
          </div>
        ) : (
          <>
            {/* Eligible Vendor COD Previews */}
            <section className="rounded-lg border border-border bg-surface">
              <div className="border-b border-border px-4 py-3">
                <h2 className="text-sm font-semibold text-foreground">
                  Eligible Delivered COD by Vendor
                </h2>
                <p className="text-xs text-muted-foreground">
                  Only settled negative wallet balances are deducted; unsettled weight holds remain
                  excluded.
                </p>
              </div>

              {previews.length === 0 ? (
                <div className="p-6 text-center">
                  <Banknote className="mx-auto h-7 w-7 text-muted-foreground" aria-hidden="true" />
                  <p className="mt-2 text-sm font-medium text-foreground">
                    No unremitted delivered COD orders
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Eligible delivered COD shipments will appear here once ready for payout.
                  </p>
                </div>
              ) : (
                <>
                  <ul className="divide-y divide-border md:hidden">
                    {previews.map((p) => (
                      <li key={p.vendorId} className="space-y-2 p-4 text-xs">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <p className="font-semibold text-foreground">
                              {p.businessName ?? p.vendorName}
                            </p>
                            <p className="text-muted-foreground">
                              {p.eligibleShipmentCount} orders ({p.carrierSettledCount} carrier-settled)
                            </p>
                          </div>
                          <span className="font-mono font-semibold text-foreground">
                            Net ₹{p.netPayableInr}
                          </span>
                        </div>
                        <p className="text-muted-foreground">
                          Total COD ₹{p.totalCodInr} • Dues ₹{p.pendingDuesInr} • Bank{' '}
                          {p.maskedBankAccount ?? 'Missing'}
                        </p>
                        <Button
                          size="sm"
                          disabled={creatingVendorId === p.vendorId}
                          onClick={() => void handleCreateBatch(p)}
                        >
                          <PlusCircle className="h-3.5 w-3.5" aria-hidden="true" />
                          {creatingVendorId === p.vendorId ? 'Creating...' : 'Create Batch'}
                        </Button>
                      </li>
                    ))}
                  </ul>

                  <div className="hidden md:block">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Vendor</TableHead>
                          <TableHead>Eligible Orders</TableHead>
                          <TableHead>Carrier Settled</TableHead>
                          <TableHead className="text-right">Total COD</TableHead>
                          <TableHead className="text-right">Settled Deficit Dues</TableHead>
                          <TableHead className="text-right">Net Payable</TableHead>
                          <TableHead>Bank Account</TableHead>
                          <TableHead className="text-right">Action</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {previews.map((p) => (
                          <TableRow key={p.vendorId}>
                            <TableCell className="text-xs">
                              <p className="font-semibold text-foreground">
                                {p.businessName ?? p.vendorName}
                              </p>
                              <p className="text-muted-foreground">{p.vendorName}</p>
                            </TableCell>
                            <TableCell className="text-xs">{p.eligibleShipmentCount}</TableCell>
                            <TableCell className="text-xs text-muted-foreground">
                              {p.carrierSettledCount} (₹{p.carrierSettledInr})
                            </TableCell>
                            <TableCell className="text-right font-mono text-xs">
                              ₹{p.totalCodInr}
                            </TableCell>
                            <TableCell className="text-right font-mono text-xs text-muted-foreground">
                              ₹{p.pendingDuesInr}
                            </TableCell>
                            <TableCell className="text-right font-mono text-xs font-semibold">
                              ₹{p.netPayableInr}
                            </TableCell>
                            <TableCell className="font-mono text-xs text-muted-foreground">
                              {p.maskedBankAccount
                                ? `${p.maskedBankAccount} (${p.ifscCode ?? '—'})`
                                : 'Not on file'}
                            </TableCell>
                            <TableCell className="text-right">
                              <Button
                                size="sm"
                                disabled={creatingVendorId === p.vendorId}
                                onClick={() => void handleCreateBatch(p)}
                              >
                                <PlusCircle className="h-3.5 w-3.5" aria-hidden="true" />
                                {creatingVendorId === p.vendorId ? 'Creating...' : 'Create Batch'}
                              </Button>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </>
              )}
            </section>

            {/* Remittance Batches */}
            <section className="rounded-lg border border-border bg-surface">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
                <h2 className="text-sm font-semibold text-foreground">Payout Batches</h2>
                <Select
                  aria-label="Filter remittance batches by status"
                  value={statusFilter}
                  onChange={(e) => {
                    const next = e.target.value as RemittanceStatus | '';
                    setStatusFilter(next);
                    void loadData(next);
                  }}
                  className="sm:w-44"
                >
                  <option value="">All Statuses</option>
                  {REMITTANCE_STATUSES.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </Select>
              </div>

              {remittances.length === 0 ? (
                <div className="p-6 text-center">
                  <p className="text-sm font-medium text-foreground">No remittance batches found</p>
                </div>
              ) : (
                <>
                  <ul className="divide-y divide-border md:hidden">
                    {remittances.map((rem) => (
                      <li key={rem.id} className="space-y-2 p-4 text-xs">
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
                        <p className="text-muted-foreground">
                          {rem.businessName ?? rem.vendorName} • {rem.shipmentCount} orders • Net ₹
                          {rem.netPayableInr}
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={downloadingId === rem.id}
                            onClick={() => void handleDownloadNeftCsv(rem)}
                          >
                            <Download className="h-3.5 w-3.5" aria-hidden="true" />
                            NEFT CSV
                          </Button>
                          {rem.status === 'PENDING' && (
                            <Button size="sm" onClick={() => openSettleDialog(rem)}>
                              Settle Batch
                            </Button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>

                  <div className="hidden md:block">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Batch Code</TableHead>
                          <TableHead>Vendor</TableHead>
                          <TableHead>Orders</TableHead>
                          <TableHead className="text-right">Total COD</TableHead>
                          <TableHead className="text-right">Dues</TableHead>
                          <TableHead className="text-right">Net Payable</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead>UTR / Mode</TableHead>
                          <TableHead className="text-right">Actions</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {remittances.map((rem) => (
                          <TableRow key={rem.id}>
                            <TableCell className="font-mono text-xs font-semibold">
                              {rem.batchCode}
                            </TableCell>
                            <TableCell className="text-xs">
                              {rem.businessName ?? rem.vendorName}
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
                            <TableCell className="text-xs text-muted-foreground">
                              {rem.status === 'PAID'
                                ? `${rem.payoutMethod}${rem.utrNumber ? ` (${rem.utrNumber})` : ''}`
                                : '—'}
                            </TableCell>
                            <TableCell className="text-right">
                              <div className="flex flex-wrap justify-end gap-1.5">
                                <Button
                                  variant="outline"
                                  size="sm"
                                  disabled={downloadingId === rem.id}
                                  onClick={() => void handleDownloadNeftCsv(rem)}
                                >
                                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                                  {downloadingId === rem.id ? 'Exporting...' : 'NEFT CSV'}
                                </Button>
                                {rem.status === 'PENDING' && (
                                  <Button size="sm" onClick={() => openSettleDialog(rem)}>
                                    Settle Batch
                                  </Button>
                                )}
                              </div>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </>
              )}
            </section>
          </>
        )}
          </>
        )}
      </main>

      <Dialog
        open={Boolean(settleTarget)}
        onClose={() => !isSettling && setSettleTarget(null)}
        title="Settle COD Remittance Batch"
        description={
          settleTarget
            ? `Confirm payout for ${settleTarget.batchCode} (${settleTarget.businessName ?? settleTarget.vendorName}).`
            : undefined
        }
      >
        {settleTarget && (
          <form onSubmit={handleConfirmSettle} className="space-y-4">
            <div className="rounded-md border border-border bg-surface-muted p-3 text-xs">
              <p>
                Total COD: <strong>₹{settleTarget.totalCodInr}</strong> • Settled Deficit Dues:{' '}
                <strong>₹{settleTarget.deductionsInr}</strong>
              </p>
              <p className="mt-1">
                {payoutMethod === 'BANK_NEFT'
                  ? `Bank NEFT Transfer: ₹${settleTarget.netPayableInr} (withheld dues will clear wallet deficit)`
                  : `Wallet Credit: Full ₹${settleTarget.totalCodInr} credited to vendor wallet`}
              </p>
            </div>

            <div>
              <label htmlFor="settle-payout-method" className="block text-xs font-medium text-foreground">
                Payout Method
              </label>
              <Select
                id="settle-payout-method"
                value={payoutMethod}
                onChange={(e) => setPayoutMethod(e.target.value as PayoutMethod)}
                className="mt-1"
              >
                <option value="BANK_NEFT">BANK_NEFT (Bank Transfer + UTR)</option>
                <option value="WALLET_CREDIT">WALLET_CREDIT (Credit Full COD to Wallet)</option>
              </Select>
            </div>

            {payoutMethod === 'BANK_NEFT' && (
              <div>
                <label htmlFor="settle-utr" className="block text-xs font-medium text-foreground">
                  Bank UTR Reference *
                </label>
                <Input
                  id="settle-utr"
                  placeholder="e.g. HDFC261128000123"
                  value={utrNumber}
                  onChange={(e) => setUtrNumber(e.target.value)}
                  required
                  className="mt-1"
                />
              </div>
            )}

            <div>
              <label htmlFor="settle-notes" className="block text-xs font-medium text-foreground">
                Settlement Notes (optional)
              </label>
              <Input
                id="settle-notes"
                placeholder="Batch remarks"
                value={settleNotes}
                onChange={(e) => setSettleNotes(e.target.value)}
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
                {isSettling ? 'Settling...' : 'Confirm Settlement'}
              </Button>
            </div>
          </form>
        )}
      </Dialog>
    </div>
  );
}
