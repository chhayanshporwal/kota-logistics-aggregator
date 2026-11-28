'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  AlertCircle,
  AlertTriangle,
  BarChart3,
  Check,
  Clock,
  Download,
  IndianRupee,
  Package,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { AdminAnalyticsOverviewDto, AnalyticsWindow } from '@mca/shared';
import {
  ApiError,
  clearAuthSession,
  downloadAdminAnalyticsCsv,
  fetchAdminAnalyticsOverview,
  getAccessToken,
  getStoredUser,
  updateAdminVendorKyc,
  type AuthUser,
} from '@/lib/api';
import { AdminHeader } from '@/components/admin/carriers/AdminHeader';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/Table';

type ExceptionTabKey = 'stuck' | 'disputes' | 'kyc' | 'cod';

const WINDOW_LABELS: Array<{ value: AnalyticsWindow; label: string }> = [
  { value: 'today', label: 'Today' },
  { value: '7d', label: '7D' },
  { value: '30d', label: '30D' },
];

function PctBar({ pct, tone }: { pct: number; tone: 'success' | 'warning' }) {
  const clamped = Math.min(100, Math.max(0, pct));
  return (
    <div className="flex items-center gap-2">
      <svg
        viewBox="0 0 100 6"
        className="h-1.5 w-14 shrink-0 overflow-hidden rounded-full bg-surface-muted"
        aria-hidden="true"
      >
        <rect
          x="0"
          y="0"
          width={clamped}
          height="6"
          rx="3"
          className={tone === 'success' ? 'fill-success-foreground' : 'fill-warning-foreground'}
        />
      </svg>
      <span className="font-mono text-xs">{pct.toFixed(1)}%</span>
    </div>
  );
}

export default function AdminAnalyticsPage() {
  const router = useRouter();
  const routerRef = useRef(router);
  routerRef.current = router;

  const [user, setUser] = useState<AuthUser | null>(null);
  const [authReady, setAuthReady] = useState(false);

  const [windowKey, setWindowKey] = useState<AnalyticsWindow>('30d');
  const [overview, setOverview] = useState<AdminAnalyticsOverviewDto | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [exceptionTab, setExceptionTab] = useState<ExceptionTabKey>('stuck');
  const [exportingType, setExportingType] = useState<string | null>(null);
  const [kycBusyId, setKycBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);

  const loadOverview = useCallback(async (win: AnalyticsWindow) => {
    setIsLoading(true);
    setError(null);
    try {
      const data = await fetchAdminAnalyticsOverview(win);
      setOverview(data);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        clearAuthSession();
        routerRef.current.replace('/login?next=/admin/analytics');
        return;
      }
      setError(err instanceof ApiError ? err.message : 'Failed to load admin analytics.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    const token = getAccessToken();
    const stored = getStoredUser();
    if (!token || !stored) {
      routerRef.current.replace('/login?next=/admin/analytics');
      return;
    }
    if (stored.role !== 'SUPER_ADMIN') {
      routerRef.current.replace('/portal');
      return;
    }
    setUser(stored);
    setAuthReady(true);
    void loadOverview('30d');
  }, [loadOverview]);

  async function handleExport(type: 'shipments' | 'reconciliation' | 'gst') {
    setActionError(null);
    setExportingType(type);
    try {
      const { blob, filename } = await downloadAdminAnalyticsCsv(type, windowKey);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : `Unable to export ${type} CSV.`);
    } finally {
      setExportingType(null);
    }
  }

  async function handleKycDecision(vendorUserId: string, decision: 'APPROVE' | 'REJECT') {
    setActionError(null);
    setBannerMessage(null);
    setKycBusyId(vendorUserId);
    try {
      const res = await updateAdminVendorKyc(vendorUserId, { decision });
      setBannerMessage(`Vendor KYC updated to ${res.kycStatus}.`);
      await loadOverview(windowKey);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Unable to update vendor KYC.');
    } finally {
      setKycBusyId(null);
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

  const kpis = overview?.kpis;
  const exceptions = overview?.exceptions;

  const exceptionTabs: Array<{ key: ExceptionTabKey; label: string; count: number }> = [
    { key: 'stuck', label: 'Stuck >48h', count: exceptions?.stuckShipments.length ?? 0 },
    { key: 'disputes', label: 'Weight Disputes', count: exceptions?.openWeightDisputes.length ?? 0 },
    { key: 'kyc', label: 'Pending KYCs', count: exceptions?.pendingVendorKycs.length ?? 0 },
    { key: 'cod', label: 'Overdue COD', count: exceptions?.overdueCodRemittances.length ?? 0 },
  ];

  return (
    <div className="min-h-screen bg-background">
      <AdminHeader
        user={user}
        activeNav="analytics"
        onSignOut={() => {
          clearAuthSession();
          router.replace('/login');
        }}
      />

      <main className="mx-auto max-w-screen-2xl space-y-5 px-4 py-5 lg:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="flex items-center gap-2 text-xl font-bold text-foreground">
              <BarChart3 className="h-5 w-5 text-primary" aria-hidden="true" />
              Analytics &amp; Control Dashboard
            </h1>
            <p className="text-xs text-muted-foreground">
              Carrier performance matrix, platform net margins, real-time operational exceptions,
              and GST/COD CSV exports.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div role="group" aria-label="Analytics time window" className="inline-flex rounded-md border border-border bg-surface p-0.5">
              {WINDOW_LABELS.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  aria-pressed={windowKey === item.value}
                  onClick={() => {
                    setWindowKey(item.value);
                    void loadOverview(item.value);
                  }}
                  className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                    windowKey === item.value
                      ? 'bg-primary text-primary-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <Button
              variant="outline"
              size="sm"
              disabled={exportingType !== null}
              onClick={() => void handleExport('shipments')}
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              {exportingType === 'shipments' ? 'Exporting...' : 'Shipments CSV'}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={exportingType !== null}
              onClick={() => void handleExport('reconciliation')}
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              {exportingType === 'reconciliation' ? 'Exporting...' : 'Reconciliation CSV'}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={exportingType !== null}
              onClick={() => void handleExport('gst')}
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              {exportingType === 'gst' ? 'Exporting...' : 'GST CSV'}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void loadOverview(windowKey)}>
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
            <span>{bannerMessage}</span>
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

        {isLoading ? (
          <div className="space-y-4" role="status" aria-busy="true">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Skeleton className="h-20 w-full" />
              <Skeleton className="h-20 w-full" />
              <Skeleton className="h-20 w-full" />
              <Skeleton className="h-20 w-full" />
            </div>
            <Skeleton className="h-64 w-full" />
          </div>
        ) : error ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive"
          >
            <span>{error}</span>
            <Button variant="outline" size="sm" onClick={() => void loadOverview(windowKey)}>
              Retry
            </Button>
          </div>
        ) : kpis && overview ? (
          <>
            {/* KPI Summary Cards */}
            <section aria-label="KPI summary" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <div className="rounded-lg border border-border bg-surface p-3.5">
                <p className="flex items-center gap-1 text-xs text-muted-foreground">
                  <Package className="h-3.5 w-3.5" aria-hidden="true" />
                  Total Shipments
                </p>
                <p className="mt-1 font-mono text-lg font-bold text-foreground">
                  {kpis.totalShipments}
                </p>
                <p className="text-[11px] text-muted-foreground">
                  In Transit: {kpis.activeInTransitCount}
                </p>
              </div>
              <div className="rounded-lg border border-border bg-surface p-3.5">
                <p className="text-xs text-muted-foreground">Delivered Rate</p>
                <p className="mt-1 font-mono text-lg font-bold text-foreground">
                  {kpis.deliveredPct.toFixed(1)}%
                </p>
                <p className="text-[11px] text-muted-foreground">{kpis.deliveredCount} delivered</p>
              </div>
              <div className="rounded-lg border border-border bg-surface p-3.5">
                <p className="text-xs text-muted-foreground">RTO Rate</p>
                <p className="mt-1 font-mono text-lg font-bold text-foreground">
                  {kpis.rtoPct.toFixed(1)}%
                </p>
                <p className="text-[11px] text-muted-foreground">{kpis.rtoCount} RTO orders</p>
              </div>
              <div className="rounded-lg border border-border bg-surface p-3.5">
                <p className="flex items-center gap-1 text-xs text-muted-foreground">
                  <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                  Open NDRs
                </p>
                <p className="mt-1 font-mono text-lg font-bold text-foreground">
                  {kpis.openNdrCount}
                </p>
                <p className="text-[11px] text-muted-foreground">Pending action</p>
              </div>
              <div className="rounded-lg border border-border bg-surface p-3.5">
                <p className="flex items-center gap-1 text-xs text-muted-foreground">
                  <IndianRupee className="h-3.5 w-3.5" aria-hidden="true" />
                  Gross Revenue
                </p>
                <p className="mt-1 font-mono text-lg font-bold text-foreground">
                  ₹{kpis.grossRevenueInr}
                </p>
                <p className="text-[11px] text-muted-foreground">Excl. cancelled</p>
              </div>
              <div className="rounded-lg border border-primary/30 bg-primary/5 p-3.5">
                <p className="text-xs font-medium text-primary">Net Margin</p>
                <p className="mt-1 font-mono text-lg font-bold text-foreground">
                  ₹{kpis.netMarginInr}
                </p>
                <p className="text-[11px] text-muted-foreground">Ex-GST minus carrier cost</p>
              </div>
            </section>

            {/* 14-Carrier Performance Matrix */}
            <section className="rounded-lg border border-border bg-surface">
              <div className="border-b border-border px-4 py-3">
                <h2 className="text-sm font-semibold text-foreground">
                  Carrier Performance Matrix ({overview.carrierMatrix.length} Carriers)
                </h2>
                <p className="text-xs text-muted-foreground">
                  Order volumes, delivery vs. pass-through SLA hours, RTO rates, and net margin.
                </p>
              </div>

              {overview.carrierMatrix.length === 0 ? (
                <div className="p-6 text-center text-xs text-muted-foreground">
                  No carriers found.
                </div>
              ) : (
                <>
                  <ul className="divide-y divide-border md:hidden">
                    {overview.carrierMatrix.map((c) => (
                      <li key={c.carrierId} className="space-y-1.5 p-4 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-foreground">
                            {c.carrierName} ({c.carrierCode})
                          </span>
                          <Badge variant={c.isActive ? 'success' : 'secondary'}>
                            {c.orderVolume} orders
                          </Badge>
                        </div>
                        <div className="flex items-center justify-between text-muted-foreground">
                          <span>Del: {c.deliverySuccessPct.toFixed(1)}%</span>
                          <span>RTO: {c.rtoPct.toFixed(1)}%</span>
                          <span className="font-mono font-semibold text-foreground">
                            Margin ₹{c.netMarginInr}
                          </span>
                        </div>
                        <div className="pt-1">
                          <Link
                            href={`/admin/shipments?carrierId=${encodeURIComponent(c.carrierId)}&window=${windowKey}`}
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-primary underline hover:opacity-80"
                          >
                            View Records →
                          </Link>
                        </div>
                      </li>
                    ))}
                  </ul>

                  <div className="hidden md:block">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Carrier</TableHead>
                          <TableHead className="text-right">Volume</TableHead>
                          <TableHead>Delivery %</TableHead>
                          <TableHead>RTO %</TableHead>
                          <TableHead className="text-right">Lost/Dmg</TableHead>
                          <TableHead className="text-right">Avg Del / SLA (h)</TableHead>
                          <TableHead className="text-right">Revenue</TableHead>
                          <TableHead className="text-right">Net Margin</TableHead>
                          <TableHead className="text-right">Records</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {overview.carrierMatrix.map((c) => (
                          <TableRow key={c.carrierId}>
                            <TableCell className="text-xs">
                              <Link
                                href={`/admin/shipments?carrierId=${encodeURIComponent(c.carrierId)}&window=${windowKey}`}
                                className="font-semibold text-foreground hover:text-primary hover:underline"
                              >
                                {c.carrierName}
                              </Link>
                              <p className="font-mono text-[11px] text-muted-foreground">
                                {c.carrierCode} • {c.segment}
                              </p>
                            </TableCell>
                            <TableCell className="text-right font-mono text-xs font-semibold">
                              {c.orderVolume}
                            </TableCell>
                            <TableCell>
                              <PctBar pct={c.deliverySuccessPct} tone="success" />
                            </TableCell>
                            <TableCell>
                              <PctBar pct={c.rtoPct} tone="warning" />
                            </TableCell>
                            <TableCell className="text-right font-mono text-xs">
                              {c.lostOrDamagedCount}
                            </TableCell>
                            <TableCell className="text-right font-mono text-xs text-muted-foreground">
                              {c.avgDeliveryHours !== null ? `${c.avgDeliveryHours}h` : '—'} /{' '}
                              {c.avgSlaHours !== null ? `${c.avgSlaHours}h` : '—'}
                            </TableCell>
                            <TableCell className="text-right font-mono text-xs">
                              ₹{c.grossRevenueInr}
                            </TableCell>
                            <TableCell className="text-right font-mono text-xs font-semibold">
                              ₹{c.netMarginInr}
                            </TableCell>
                            <TableCell className="text-right text-xs">
                              <Link
                                href={`/admin/shipments?carrierId=${encodeURIComponent(c.carrierId)}&window=${windowKey}`}
                                className="font-medium text-primary underline hover:opacity-80 whitespace-nowrap"
                              >
                                View Records →
                              </Link>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </>
              )}
            </section>

            {/* Real-Time Exception Queue */}
            <section className="rounded-lg border border-border bg-surface">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
                <div>
                  <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
                    <Clock className="h-4 w-4 text-primary" aria-hidden="true" />
                    Exception Queue (Real-Time)
                  </h2>
                  <p className="text-xs text-muted-foreground">
                    Stuck parcels (&gt;48h), open weight disputes, pending vendor KYCs, and overdue
                    COD remittances.
                  </p>
                </div>

                <div role="tablist" aria-label="Exception queue categories" className="flex flex-wrap gap-1.5">
                  {exceptionTabs.map((t) => (
                    <button
                      key={t.key}
                      type="button"
                      role="tab"
                      aria-selected={exceptionTab === t.key}
                      onClick={() => setExceptionTab(t.key)}
                      className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                        exceptionTab === t.key
                          ? 'border-primary bg-primary/10 text-primary'
                          : 'border-border bg-surface text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      <span>{t.label}</span>
                      <Badge variant={t.count > 0 ? 'warning' : 'secondary'}>{t.count}</Badge>
                    </button>
                  ))}
                </div>
              </div>

              <div className="p-4">
                {exceptionTab === 'stuck' && (
                  <>
                    {overview.exceptions.stuckShipments.length === 0 ? (
                      <p className="py-4 text-center text-xs text-muted-foreground">
                        No shipments stuck &gt;48h without a tracking scan.
                      </p>
                    ) : (
                      <ul className="divide-y divide-border text-xs">
                        {overview.exceptions.stuckShipments.map((s) => (
                          <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                            <div>
                              <span className="font-mono font-semibold text-foreground">
                                {s.awbNumber ?? s.orderNumber}
                              </span>{' '}
                              <span className="text-muted-foreground">
                                • {s.carrierCode} • {s.canonicalStatus}
                              </span>
                            </div>
                            <div className="flex items-center gap-2">
                              <Badge variant="warning">{s.hoursStuck}h stuck</Badge>
                              <Link
                                href={`/track/${encodeURIComponent(s.awbNumber ?? s.orderNumber)}`}
                                className="text-primary underline hover:opacity-80"
                              >
                                Track
                              </Link>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </>
                )}

                {exceptionTab === 'disputes' && (
                  <>
                    {overview.exceptions.openWeightDisputes.length === 0 ? (
                      <p className="py-4 text-center text-xs text-muted-foreground">
                        No open or disputed weight discrepancies.
                      </p>
                    ) : (
                      <ul className="divide-y divide-border text-xs">
                        {overview.exceptions.openWeightDisputes.map((d) => (
                          <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                            <div>
                              <span className="font-mono font-semibold text-foreground">
                                {d.orderNumber}
                              </span>{' '}
                              <span className="text-muted-foreground">
                                • Diff ₹{d.differentialInr}
                              </span>
                            </div>
                            <div className="flex items-center gap-2">
                              <Badge variant="warning">{d.status}</Badge>
                              <Link
                                href="/admin/discrepancies"
                                className="text-primary underline hover:opacity-80"
                              >
                                Triage
                              </Link>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </>
                )}

                {exceptionTab === 'kyc' && (
                  <>
                    {overview.exceptions.pendingVendorKycs.length === 0 ? (
                      <p className="py-4 text-center text-xs text-muted-foreground">
                        No vendor KYC applications awaiting review.
                      </p>
                    ) : (
                      <ul className="divide-y divide-border text-xs">
                        {overview.exceptions.pendingVendorKycs.map((k) => (
                          <li key={k.userId} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                            <div>
                              <p className="font-semibold text-foreground">
                                {k.businessName ?? k.name}
                              </p>
                              <p className="text-muted-foreground">
                                {k.email} • {k.phone}
                                {k.gstin ? ` • GSTIN: ${k.gstin}` : ''}
                              </p>
                            </div>
                            <div className="flex items-center gap-2">
                              <Button
                                size="sm"
                                disabled={kycBusyId === k.userId}
                                onClick={() => void handleKycDecision(k.userId, 'APPROVE')}
                              >
                                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                                Approve
                              </Button>
                              <Button
                                variant="destructive"
                                size="sm"
                                disabled={kycBusyId === k.userId}
                                onClick={() => void handleKycDecision(k.userId, 'REJECT')}
                              >
                                <X className="h-3.5 w-3.5" aria-hidden="true" />
                                Reject
                              </Button>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </>
                )}

                {exceptionTab === 'cod' && (
                  <>
                    {overview.exceptions.overdueCodRemittances.length === 0 ? (
                      <p className="py-4 text-center text-xs text-muted-foreground">
                        No overdue COD remittances beyond carrier payout windows.
                      </p>
                    ) : (
                      <ul className="divide-y divide-border text-xs">
                        {overview.exceptions.overdueCodRemittances.map((r) => (
                          <li key={r.shipmentId} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                            <div>
                              <span className="font-mono font-semibold text-foreground">
                                {r.awbNumber ?? r.orderNumber}
                              </span>{' '}
                              <span className="text-muted-foreground">
                                • {r.vendorName} • {r.carrierCode} • COD ₹{r.codAmountInr}
                              </span>
                            </div>
                            <div className="flex items-center gap-2">
                              <Badge variant="destructive">+{r.daysOverdue}d overdue</Badge>
                              <Link
                                href="/admin/remittances"
                                className="inline-flex items-center gap-1 text-primary underline hover:opacity-80"
                              >
                                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                                Remit
                              </Link>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </>
                )}
              </div>
            </section>
          </>
        ) : null}
      </main>
    </div>
  );
}
