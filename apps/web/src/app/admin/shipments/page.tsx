'use client';

import { Suspense, useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  AlertCircle,
  Download,
  Eye,
  PackageSearch,
  RefreshCw,
  RotateCcw,
  Search,
} from 'lucide-react';
import {
  ADMIN_SHIPMENT_WINDOWS,
  BOOKING_CHANNELS,
  CANONICAL_STATUSES,
  PAYMENT_MODES,
  type AdminShipmentDetailDto,
  type AdminShipmentListResponseDto,
  type AdminShipmentWindow,
  type BookingChannel,
  type CanonicalStatus,
  type PaymentMode,
} from '@mca/shared';
import {
  ApiError,
  clearAuthSession,
  downloadAdminShipmentsCsv,
  fetchAdminCarriers,
  fetchAdminShipmentDetail,
  fetchAdminShipments,
  getAccessToken,
  getStoredUser,
  type AdminCarrierDto,
  type AuthUser,
} from '@/lib/api';
import { AdminHeader } from '@/components/admin/carriers/AdminHeader';
import {
  AdminShipmentDetailModal,
  shipmentStatusVariant,
} from '@/components/admin/shipments/AdminShipmentDetailModal';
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

interface ShipmentFiltersState {
  carrierId: string;
  status: CanonicalStatus | '';
  paymentMode: PaymentMode | '';
  bookingChannel: BookingChannel | '';
  window: AdminShipmentWindow;
  search: string;
  page: number;
}

const CHANNEL_LABELS: Record<BookingChannel, string> = {
  PORTAL: 'Portal',
  BULK_CSV: 'Bulk CSV',
  HUB_COUNTER: 'Hub Counter',
  PARTNER_API: 'Partner API',
};

const WINDOW_LABELS: Record<AdminShipmentWindow, string> = {
  all: 'All Time',
  today: 'Today',
  '7d': '7D',
  '30d': '30D',
};

function parseFiltersFromParams(sp: ReturnType<typeof useSearchParams>): ShipmentFiltersState {
  const rawWindow = sp?.get('window') ?? 'all';
  const window: AdminShipmentWindow = (ADMIN_SHIPMENT_WINDOWS as readonly string[]).includes(
    rawWindow,
  )
    ? (rawWindow as AdminShipmentWindow)
    : 'all';

  const rawStatus = sp?.get('status') ?? '';
  const status: CanonicalStatus | '' = (CANONICAL_STATUSES as readonly string[]).includes(rawStatus)
    ? (rawStatus as CanonicalStatus)
    : '';

  const rawPayment = sp?.get('paymentMode') ?? '';
  const paymentMode: PaymentMode | '' = (PAYMENT_MODES as readonly string[]).includes(rawPayment)
    ? (rawPayment as PaymentMode)
    : '';

  const rawChannel = sp?.get('bookingChannel') ?? '';
  const bookingChannel: BookingChannel | '' = (BOOKING_CHANNELS as readonly string[]).includes(
    rawChannel,
  )
    ? (rawChannel as BookingChannel)
    : '';

  const rawPage = Number(sp?.get('page') ?? '1');
  const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1;

  return {
    carrierId: sp?.get('carrierId') ?? '',
    status,
    paymentMode,
    bookingChannel,
    window,
    search: sp?.get('search') ?? '',
    page,
  };
}

function buildPageUrl(f: ShipmentFiltersState): string {
  const qs = new URLSearchParams();
  if (f.carrierId) qs.set('carrierId', f.carrierId);
  if (f.status) qs.set('status', f.status);
  if (f.paymentMode) qs.set('paymentMode', f.paymentMode);
  if (f.bookingChannel) qs.set('bookingChannel', f.bookingChannel);
  if (f.window && f.window !== 'all') qs.set('window', f.window);
  if (f.search.trim()) qs.set('search', f.search.trim());
  if (f.page > 1) qs.set('page', String(f.page));
  const str = qs.toString();
  return str ? `/admin/shipments?${str}` : '/admin/shipments';
}

function AdminShipmentsContent() {
  const router = useRouter();
  const routerRef = useRef(router);
  routerRef.current = router;
  const searchParams = useSearchParams();
  const initialFiltersRef = useRef<ShipmentFiltersState>(parseFiltersFromParams(searchParams));

  const [user, setUser] = useState<AuthUser | null>(null);
  const [authReady, setAuthReady] = useState(false);

  const [carriers, setCarriers] = useState<AdminCarrierDto[]>([]);
  const [filters, setFilters] = useState<ShipmentFiltersState>(() =>
    parseFiltersFromParams(searchParams),
  );
  const [searchDraft, setSearchDraft] = useState(filters.search);

  const [listData, setListData] = useState<AdminShipmentListResponseDto | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState(false);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<AdminShipmentDetailDto | null>(null);
  const [isDetailLoading, setIsDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const loadShipments = useCallback(async (active: ShipmentFiltersState) => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await fetchAdminShipments({
        carrierId: active.carrierId || undefined,
        status: active.status || undefined,
        paymentMode: active.paymentMode || undefined,
        bookingChannel: active.bookingChannel || undefined,
        window: active.window,
        search: active.search.trim() || undefined,
        page: active.page,
        limit: 25,
      });
      setListData(res);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        clearAuthSession();
        routerRef.current.replace('/login?next=/admin/shipments');
        return;
      }
      setError(err instanceof ApiError ? err.message : 'Failed to load admin shipment records.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    const token = getAccessToken();
    const stored = getStoredUser();
    if (!token || !stored) {
      routerRef.current.replace('/login?next=/admin/shipments');
      return;
    }
    if (stored.role !== 'SUPER_ADMIN') {
      routerRef.current.replace('/portal');
      return;
    }
    setUser(stored);
    setAuthReady(true);

    const initial = initialFiltersRef.current;
    setFilters(initial);
    setSearchDraft(initial.search);

    void Promise.all([
      fetchAdminCarriers()
        .then((rows) => setCarriers(rows))
        .catch(() => undefined),
      loadShipments(initial),
    ]);
  }, [loadShipments]);

  function applyFilters(next: ShipmentFiltersState) {
    setFilters(next);
    routerRef.current.replace(buildPageUrl(next), { scroll: false });
    void loadShipments(next);
  }

  function handleSearchSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    applyFilters({ ...filters, search: searchDraft, page: 1 });
  }

  function handleResetFilters() {
    const clean: ShipmentFiltersState = {
      carrierId: '',
      status: '',
      paymentMode: '',
      bookingChannel: '',
      window: 'all',
      search: '',
      page: 1,
    };
    setSearchDraft('');
    applyFilters(clean);
  }

  async function handleExportCsv() {
    setActionError(null);
    setIsExporting(true);
    try {
      const { blob, filename } = await downloadAdminShipmentsCsv({
        carrierId: filters.carrierId || undefined,
        status: filters.status || undefined,
        paymentMode: filters.paymentMode || undefined,
        bookingChannel: filters.bookingChannel || undefined,
        window: filters.window,
        search: filters.search.trim() || undefined,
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
      setActionError(err instanceof ApiError ? err.message : 'Unable to export shipments CSV.');
    } finally {
      setIsExporting(false);
    }
  }

  const openDetailModal = useCallback(async (shipmentId: string) => {
    setSelectedId(shipmentId);
    setDetail(null);
    setDetailError(null);
    setIsDetailLoading(true);
    try {
      const res = await fetchAdminShipmentDetail(shipmentId);
      setDetail(res);
    } catch (err) {
      setDetailError(
        err instanceof ApiError ? err.message : 'Unable to load shipment audit details.',
      );
    } finally {
      setIsDetailLoading(false);
    }
  }, []);

  if (!authReady) {
    return (
      <div className="mx-auto max-w-screen-2xl space-y-4 p-4 lg:p-6" role="status" aria-busy="true">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const summary = listData?.summary;
  const shipments = listData?.shipments ?? [];
  const pagination = listData?.pagination;

  return (
    <div className="min-h-screen bg-background">
      <AdminHeader
        user={user}
        activeNav="shipments"
        onSignOut={() => {
          clearAuthSession();
          router.replace('/login');
        }}
      />

      <main className="mx-auto max-w-screen-2xl space-y-5 px-4 py-5 lg:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="flex items-center gap-2 text-xl font-bold text-foreground">
              <PackageSearch className="h-5 w-5 text-primary" aria-hidden="true" />
              Shipments &amp; Per-Carrier Records
            </h1>
            <p className="text-xs text-muted-foreground">
              Complete historical shipment ledger across all 14 carriers with GST, COD settlement,
              discrepancy, and tracking audit trails.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={isExporting}
              onClick={() => void handleExportCsv()}
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              {isExporting ? 'Exporting...' : 'Export CSV'}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void loadShipments(filters)}>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Refresh
            </Button>
          </div>
        </div>

        {/* Filter Toolbar */}
        <section
          aria-label="Shipment filters"
          className="space-y-3 rounded-lg border border-border bg-surface p-3.5"
        >
          <div className="flex flex-wrap items-center gap-2">
            <Select
              aria-label="Filter by carrier"
              value={filters.carrierId}
              onChange={(e) =>
                applyFilters({ ...filters, carrierId: e.target.value, page: 1 })
              }
              className="w-full sm:w-48"
            >
              <option value="">All Carriers</option>
              {carriers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.code})
                </option>
              ))}
            </Select>

            <Select
              aria-label="Filter by status"
              value={filters.status}
              onChange={(e) =>
                applyFilters({
                  ...filters,
                  status: e.target.value as CanonicalStatus | '',
                  page: 1,
                })
              }
              className="w-full sm:w-44"
            >
              <option value="">All Statuses</option>
              {CANONICAL_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </Select>

            <Select
              aria-label="Filter by payment mode"
              value={filters.paymentMode}
              onChange={(e) =>
                applyFilters({
                  ...filters,
                  paymentMode: e.target.value as PaymentMode | '',
                  page: 1,
                })
              }
              className="w-full sm:w-36"
            >
              <option value="">All Payments</option>
              {PAYMENT_MODES.map((pm) => (
                <option key={pm} value={pm}>
                  {pm}
                </option>
              ))}
            </Select>

            <Select
              aria-label="Filter by booking channel"
              value={filters.bookingChannel}
              onChange={(e) =>
                applyFilters({
                  ...filters,
                  bookingChannel: e.target.value as BookingChannel | '',
                  page: 1,
                })
              }
              className="w-full sm:w-40"
            >
              <option value="">All Channels</option>
              {BOOKING_CHANNELS.map((ch) => (
                <option key={ch} value={ch}>
                  {CHANNEL_LABELS[ch]}
                </option>
              ))}
            </Select>

            <div
              role="group"
              aria-label="Filter by date window"
              className="inline-flex rounded-md border border-border bg-background p-0.5"
            >
              {ADMIN_SHIPMENT_WINDOWS.map((win) => (
                <button
                  key={win}
                  type="button"
                  aria-pressed={filters.window === win}
                  onClick={() => applyFilters({ ...filters, window: win, page: 1 })}
                  className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                    filters.window === win
                      ? 'bg-primary text-primary-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {WINDOW_LABELS[win]}
                </button>
              ))}
            </div>

            <form
              onSubmit={handleSearchSubmit}
              className="flex min-w-[220px] flex-1 items-center gap-1.5"
            >
              <div className="relative flex-1">
                <Search
                  className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground"
                  aria-hidden="true"
                />
                <Input
                  aria-label="Search shipments"
                  placeholder="Order #, AWB, owner, or pincode..."
                  value={searchDraft}
                  onChange={(e) => setSearchDraft(e.target.value)}
                  className="pl-8"
                />
              </div>
              <Button type="submit" variant="outline" size="sm">
                Search
              </Button>
            </form>

            <Button type="button" variant="ghost" size="sm" onClick={handleResetFilters}>
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Reset
            </Button>
          </div>
        </section>

        {actionError && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive"
          >
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{actionError}</span>
          </div>
        )}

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

        {/* Filtered Summary Strip */}
        {summary && !isLoading && !error && (
          <section
            aria-label="Filtered shipment summary"
            className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6"
          >
            <div className="rounded-lg border border-border bg-surface p-3">
              <p className="text-xs text-muted-foreground">Total Orders</p>
              <p className="mt-1 font-mono text-lg font-bold text-foreground">
                {summary.totalCount}
              </p>
            </div>
            <div className="rounded-lg border border-border bg-surface p-3">
              <p className="text-xs text-muted-foreground">Delivered</p>
              <p className="mt-1 font-mono text-lg font-bold text-foreground">
                {summary.deliveredCount}
              </p>
            </div>
            <div className="rounded-lg border border-border bg-surface p-3">
              <p className="text-xs text-muted-foreground">Active / RTO</p>
              <p className="mt-1 font-mono text-lg font-bold text-foreground">
                {summary.inTransitCount} / {summary.rtoCount}
              </p>
            </div>
            <div className="rounded-lg border border-border bg-surface p-3">
              <p className="text-xs text-muted-foreground">Gross Revenue</p>
              <p className="mt-1 font-mono text-lg font-bold text-foreground">
                ₹{summary.grossRevenueInr}
              </p>
            </div>
            <div className="rounded-lg border border-border bg-surface p-3">
              <p className="text-xs text-muted-foreground">Carrier Cost</p>
              <p className="mt-1 font-mono text-lg font-bold text-foreground">
                ₹{summary.carrierCostInr}
              </p>
            </div>
            <div className="rounded-lg border border-primary/30 bg-primary/5 p-3">
              <p className="text-xs font-medium text-primary">Net Margin</p>
              <p className="mt-1 font-mono text-lg font-bold text-foreground">
                ₹{summary.netMarginInr}
              </p>
            </div>
          </section>
        )}

        {/* Records List */}
        {isLoading ? (
          <div className="space-y-3" role="status" aria-busy="true">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
            </div>
            <Skeleton className="h-64 w-full" />
          </div>
        ) : error ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive"
          >
            <span>{error}</span>
            <Button variant="outline" size="sm" onClick={() => void loadShipments(filters)}>
              Retry
            </Button>
          </div>
        ) : shipments.length === 0 ? (
          <div
            role="status"
            className="rounded-lg border border-border bg-surface px-6 py-12 text-center"
          >
            <p className="text-sm font-medium text-foreground">No shipment records found</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Adjust your carrier, status, date window, or search filters to view matching orders.
            </p>
          </div>
        ) : (
          <section className="rounded-lg border border-border bg-surface">
            {/* Mobile Cards */}
            <ul className="divide-y divide-border md:hidden">
              {shipments.map((s) => (
                <li key={s.id} className="space-y-2 p-4 text-xs">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="font-mono font-semibold text-foreground">{s.orderNumber}</p>
                      <p className="font-mono text-[11px] text-muted-foreground">
                        {s.awbNumber ?? 'AWB pending'}
                      </p>
                    </div>
                    <Badge variant={shipmentStatusVariant(s.canonicalStatus)}>
                      {s.canonicalStatus}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
                    <span>
                      {s.carrierName} • {s.paymentMode}
                    </span>
                    <span>
                      {s.originPincode} → {s.destPincode} ({s.chargeableWeightKg} kg)
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="truncate text-muted-foreground">{s.ownerName}</span>
                    <span className="font-mono font-semibold text-foreground">
                      ₹{s.customerPriceInr} (Margin ₹{s.netMarginInr})
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div className="flex flex-wrap gap-1">
                      {s.bookingChannel === 'HUB_COUNTER' && <Badge variant="default">Counter</Badge>}
                      {s.bookingChannel === 'BULK_CSV' && <Badge variant="outline">Bulk CSV</Badge>}
                      {s.invoiceNumber && <Badge variant="outline">{s.invoiceNumber}</Badge>}
                      {s.discrepancyStatus && (
                        <Badge variant="warning">Weight {s.discrepancyStatus}</Badge>
                      )}
                      {s.claimStatus && <Badge variant="warning">Claim {s.claimStatus}</Badge>}
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void openDetailModal(s.id)}
                    >
                      <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                      View Details
                    </Button>
                  </div>
                </li>
              ))}
            </ul>

            {/* Desktop Table */}
            <div className="hidden md:block">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Order / AWB</TableHead>
                    <TableHead>Carrier / Mode</TableHead>
                    <TableHead>Owner</TableHead>
                    <TableHead>Route / Weight</TableHead>
                    <TableHead>Status &amp; Links</TableHead>
                    <TableHead className="text-right">Price / Margin</TableHead>
                    <TableHead className="text-right">Action</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {shipments.map((s) => (
                    <TableRow key={s.id}>
                      <TableCell className="text-xs">
                        <p className="font-mono font-semibold text-foreground">{s.orderNumber}</p>
                        <p className="font-mono text-[11px] text-muted-foreground">
                          {s.awbNumber ?? '—'}
                        </p>
                      </TableCell>
                      <TableCell className="text-xs">
                        <p className="font-medium text-foreground">
                          {s.carrierName} ({s.carrierCode})
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                          {s.serviceType} • {s.paymentMode}
                          {s.codAmountInr ? ` (₹${s.codAmountInr})` : ''}
                        </p>
                      </TableCell>
                      <TableCell className="text-xs">
                        <p className="font-medium text-foreground">{s.ownerName}</p>
                        <p className="text-[11px] text-muted-foreground">{s.ownerEmail}</p>
                      </TableCell>
                      <TableCell className="text-xs">
                        <p className="text-foreground">
                          {s.originPincode} → {s.destCity} ({s.destPincode})
                        </p>
                        <p className="font-mono text-[11px] text-muted-foreground">
                          Chg {s.chargeableWeightKg} kg
                          {s.actualHubWeightKg ? ` • Hub ${s.actualHubWeightKg} kg` : ''}
                        </p>
                      </TableCell>
                      <TableCell className="text-xs">
                        <div className="flex flex-wrap items-center gap-1">
                          <Badge variant={shipmentStatusVariant(s.canonicalStatus)}>
                            {s.canonicalStatus}
                          </Badge>
                          {s.bookingChannel === 'HUB_COUNTER' && (
                            <Badge variant="default">Counter</Badge>
                          )}
                          {s.bookingChannel === 'BULK_CSV' && (
                            <Badge variant="outline">Bulk CSV</Badge>
                          )}
                          {s.discrepancyStatus && (
                            <Badge variant="warning">Disc: {s.discrepancyStatus}</Badge>
                          )}
                          {s.claimStatus && (
                            <Badge variant="warning">Claim: {s.claimStatus}</Badge>
                          )}
                        </div>
                        <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                          {[s.invoiceNumber, s.manifestCode, s.remittanceBatchCode]
                            .filter(Boolean)
                            .join(' • ') || '—'}
                        </p>
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs">
                        <p className="font-semibold text-foreground">₹{s.customerPriceInr}</p>
                        <p className="text-[11px] text-muted-foreground">
                          Margin ₹{s.netMarginInr}
                        </p>
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => void openDetailModal(s.id)}
                        >
                          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                          View Details
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>

            {/* Pagination Footer */}
            {pagination && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3 text-xs text-muted-foreground">
                <span>
                  Page {pagination.page} of {pagination.totalPages} ({pagination.total} total)
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={pagination.page <= 1}
                    onClick={() => applyFilters({ ...filters, page: pagination.page - 1 })}
                  >
                    Previous
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={pagination.page >= pagination.totalPages}
                    onClick={() => applyFilters({ ...filters, page: pagination.page + 1 })}
                  >
                    Next
                  </Button>
                </div>
              </div>
            )}
          </section>
        )}
      </main>

      <AdminShipmentDetailModal
        open={selectedId !== null}
        onClose={() => {
          setSelectedId(null);
          setDetail(null);
          setDetailError(null);
        }}
        detail={detail}
        isLoading={isDetailLoading}
        error={detailError}
        onRetry={() => {
          if (selectedId) void openDetailModal(selectedId);
        }}
        onShipmentCancelled={(updated, refundedInr) => {
          setDetail(updated);
          setBannerMessage(
            `Cancelled ${updated.orderNumber} and processed ₹${refundedInr} refund.`,
          );
          void loadShipments(filters);
        }}
      />
    </div>
  );
}

export default function AdminShipmentsPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-screen-2xl space-y-4 p-4 lg:p-6" role="status" aria-busy="true">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      }
    >
      <AdminShipmentsContent />
    </Suspense>
  );
}
