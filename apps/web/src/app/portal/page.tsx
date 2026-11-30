'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertTriangle, Bell, Calculator, Code2, Lock, Package, Wallet } from 'lucide-react';
import type {
  CanonicalStatus,
  CodRemittanceDto,
  CreateShipmentResponseDto,
  NdrCaseDto,
  NotificationDto,
  RateComparisonOptionDto,
  ShipmentCancelResponseDto,
  ShipmentClaimDto,
  ShipmentDto,
  WalletDto,
  WalletLedgerEntryDto,
  WeightDiscrepancyDto,
} from '@mca/shared';
import {
  ApiError,
  clearAuthSession,
  fetchDiscrepancies,
  fetchMyClaims,
  fetchNdrCases,
  fetchNotifications,
  fetchShipments,
  fetchVendorRemittances,
  fetchWalletLedger,
  fetchWalletSummary,
  getAccessToken,
  getStoredUser,
  type AuthUser,
} from '@/lib/api';
import { PortalHeader } from '@/components/portal/PortalHeader';
import {
  RateCalculatorTab,
  type RateQuerySnapshot,
} from '@/components/portal/RateCalculatorTab';
import { BookingCheckoutDialog } from '@/components/portal/BookingCheckoutDialog';
import { WalletTab } from '@/components/portal/WalletTab';
import { ShipmentsTab } from '@/components/portal/ShipmentsTab';
import { DiscrepanciesPanel } from '@/components/portal/DiscrepanciesPanel';
import { NdrAlertsPanel } from '@/components/portal/NdrAlertsPanel';
import { ApiIntegrationsTab } from '@/components/portal/ApiIntegrationsTab';
import { Skeleton } from '@/components/ui/Skeleton';

type PortalTabKey = 'rates' | 'wallet' | 'shipments' | 'discrepancies' | 'ndr' | 'integrations';

export default function PortalPage() {
  const router = useRouter();
  const routerRef = useRef(router);
  routerRef.current = router;

  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [activeTab, setActiveTab] = useState<PortalTabKey>('rates');

  const [wallet, setWallet] = useState<WalletDto | null>(null);
  const [ledgerEntries, setLedgerEntries] = useState<WalletLedgerEntryDto[]>([]);
  const [ledgerPage, setLedgerPage] = useState(1);
  const [ledgerTotalPages, setLedgerTotalPages] = useState(1);
  const [walletLoading, setWalletLoading] = useState(false);
  const [walletError, setWalletError] = useState<string | null>(null);

  const [shipments, setShipments] = useState<ShipmentDto[]>([]);
  const [statusFilter, setStatusFilter] = useState<CanonicalStatus | ''>('');
  const [shipmentsLoading, setShipmentsLoading] = useState(false);
  const [shipmentsError, setShipmentsError] = useState<string | null>(null);

  const [discrepancies, setDiscrepancies] = useState<WeightDiscrepancyDto[]>([]);
  const [discrepanciesLoading, setDiscrepanciesLoading] = useState(false);
  const [discrepanciesError, setDiscrepanciesError] = useState<string | null>(null);

  const [ndrCases, setNdrCases] = useState<NdrCaseDto[]>([]);
  const [notifications, setNotifications] = useState<NotificationDto[]>([]);
  const [ndrLoading, setNdrLoading] = useState(false);
  const [ndrError, setNdrError] = useState<string | null>(null);

  const [remittances, setRemittances] = useState<CodRemittanceDto[]>([]);
  const [eligibleCodSummary, setEligibleCodSummary] = useState<{
    shipmentCount: number;
    totalCodInr: string;
  } | null>(null);
  const [remittancesLoading, setRemittancesLoading] = useState(false);
  const [remittancesError, setRemittancesError] = useState<string | null>(null);

  const [claims, setClaims] = useState<ShipmentClaimDto[]>([]);

  const [checkoutQuote, setCheckoutQuote] = useState<RateComparisonOptionDto | null>(null);
  const [checkoutQuery, setCheckoutQuery] = useState<RateQuerySnapshot | null>(null);
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);

  const loadWallet = useCallback(async (pageToLoad: number) => {
    setWalletLoading(true);
    setWalletError(null);
    try {
      const [summaryRes, ledgerRes] = await Promise.all([
        fetchWalletSummary(),
        fetchWalletLedger(pageToLoad, 15),
      ]);
      setWallet(summaryRes.wallet);
      setLedgerEntries(ledgerRes.entries);
      setLedgerPage(ledgerRes.pagination.page);
      setLedgerTotalPages(ledgerRes.pagination.totalPages);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        clearAuthSession();
        setUser(null);
        setWallet(null);
        return;
      }
      setWalletError(err instanceof ApiError ? err.message : 'Failed to load wallet.');
    } finally {
      setWalletLoading(false);
    }
  }, []);

  const loadShipments = useCallback(async (status: CanonicalStatus | '') => {
    setShipmentsLoading(true);
    setShipmentsError(null);
    try {
      const res = await fetchShipments({ page: 1, limit: 25, status });
      setShipments(res.shipments);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        clearAuthSession();
        setUser(null);
        setWallet(null);
        return;
      }
      setShipmentsError(err instanceof ApiError ? err.message : 'Failed to load shipments.');
    } finally {
      setShipmentsLoading(false);
    }
  }, []);

  const loadDiscrepancies = useCallback(async () => {
    setDiscrepanciesLoading(true);
    setDiscrepanciesError(null);
    try {
      const list = await fetchDiscrepancies();
      setDiscrepancies(list);
    } catch (err) {
      setDiscrepanciesError(
        err instanceof ApiError ? err.message : 'Failed to load weight discrepancies.',
      );
    } finally {
      setDiscrepanciesLoading(false);
    }
  }, []);

  const loadNdrAndAlerts = useCallback(async () => {
    setNdrLoading(true);
    setNdrError(null);
    try {
      const [ndrList, notifRes] = await Promise.all([
        fetchNdrCases(),
        fetchNotifications(),
      ]);
      setNdrCases(ndrList);
      setNotifications(notifRes.notifications);
    } catch (err) {
      setNdrError(
        err instanceof ApiError ? err.message : 'Failed to load NDR queue & alerts.',
      );
    } finally {
      setNdrLoading(false);
    }
  }, []);

  const loadRemittances = useCallback(async () => {
    setRemittancesLoading(true);
    setRemittancesError(null);
    try {
      const res = await fetchVendorRemittances(1, 20);
      setRemittances(res.remittances);
      setEligibleCodSummary(res.eligibleSummary ?? null);
    } catch (err) {
      setRemittancesError(
        err instanceof ApiError ? err.message : 'Failed to load COD remittances.',
      );
    } finally {
      setRemittancesLoading(false);
    }
  }, []);

  const loadClaims = useCallback(async () => {
    try {
      const res = await fetchMyClaims({ page: 1, limit: 25 });
      setClaims(res.claims);
    } catch {
      // Non-blocking: Shipments list still renders if claims fail transiently
    }
  }, []);

  useEffect(() => {
    const token = getAccessToken();
    const stored = getStoredUser();
    if (token && stored) {
      if (stored.role === 'HUB_OPERATOR') {
        routerRef.current.replace('/hub');
        return;
      }
      if (stored.role === 'SUPER_ADMIN') {
        routerRef.current.replace('/admin/analytics');
        return;
      }
      if (stored.role === 'RETAIL_CUSTOMER' || stored.role === 'VENDOR') {
        setUser(stored);
        void loadWallet(1);
        void loadShipments('');
        if (stored.role === 'VENDOR' && typeof window !== 'undefined') {
          const tabParam = new URLSearchParams(window.location.search).get('tab');
          if (tabParam === 'integrations') {
            setActiveTab('integrations');
          }
        }
      }
    }
    setAuthReady(true);
  }, [loadWallet, loadShipments]);

  useEffect(() => {
    if (user && Number(wallet?.holdAmountInr ?? 0) > 0) {
      void loadDiscrepancies();
    }
  }, [user, wallet?.holdAmountInr, loadDiscrepancies]);

  function handleSignOut() {
    clearAuthSession();
    setUser(null);
    setWallet(null);
    setLedgerEntries([]);
    setShipments([]);
    setActiveTab('rates');
  }

  function handleStatusFilterChange(next: CanonicalStatus | '') {
    setStatusFilter(next);
    if (user) {
      void loadShipments(next);
    }
  }

  function handleBooked(res: CreateShipmentResponseDto) {
    setCheckoutQuote(null);
    setCheckoutQuery(null);
    if (res.wallet) setWallet(res.wallet);
    setShipments((prev) => [res.shipment, ...prev.filter((s) => s.id !== res.shipment.id)]);
    setBannerMessage(
      `Booked ${res.shipment.orderNumber} (AWB: ${res.shipment.awbNumber ?? 'pending'}). Your 4×6 PDF label is ready in Shipments.`,
    );
    setActiveTab('shipments');
    if (user) void loadWallet(1);
  }

  function handleShipmentCancelled(res: ShipmentCancelResponseDto) {
    setShipments((prev) => prev.map((s) => (s.id === res.shipment.id ? res.shipment : s)));
    if (res.wallet) setWallet(res.wallet);
    setBannerMessage(
      `Cancelled ${res.shipment.orderNumber} and refunded ₹${res.refundedInr} to your wallet.`,
    );
    if (user) void loadWallet(1);
  }

  function handleReturnCreated(res: CreateShipmentResponseDto) {
    if (res.wallet) setWallet(res.wallet);
    setShipments((prev) => [res.shipment, ...prev.filter((s) => s.id !== res.shipment.id)]);
    setBannerMessage(
      `Reverse pickup ${res.shipment.orderNumber} scheduled (AWB: ${res.shipment.awbNumber ?? 'pending'}).`,
    );
    if (user) void loadWallet(1);
  }

  if (!authReady) {
    return (
      <div className="mx-auto max-w-screen-2xl space-y-4 p-4 lg:p-6" role="status" aria-busy="true">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const tabs: Array<{ key: PortalTabKey; label: string; icon: typeof Calculator }> = [
    { key: 'rates', label: 'Rate Calculator', icon: Calculator },
    { key: 'wallet', label: 'Wallet & Ledger', icon: Wallet },
    { key: 'shipments', label: 'Shipments', icon: Package },
    { key: 'discrepancies', label: 'Discrepancies', icon: AlertTriangle },
    { key: 'ndr', label: 'NDR & Alerts', icon: Bell },
    ...(user?.role === 'VENDOR'
      ? [{ key: 'integrations' as const, label: 'API & Integrations', icon: Code2 }]
      : []),
  ];

  const openHoldCount = discrepancies.filter((d) => d.status === 'OPEN').length;

  return (
    <div className="min-h-screen bg-background">
      <PortalHeader user={user} wallet={wallet} onSignOut={handleSignOut} />

      <main className="mx-auto max-w-screen-2xl space-y-5 px-4 py-5 lg:px-6">
        <div className="flex flex-col gap-1">
          <h1 className="text-xl font-bold text-foreground">Customer &amp; Vendor Shipping Portal</h1>
          <p className="text-xs text-muted-foreground">
            Compare live multi-carrier rates from Kota Hub, manage your prepaid wallet, book parcels,
            and print 4×6 thermal labels.
          </p>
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

        {user && openHoldCount > 0 && activeTab !== 'discrepancies' && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning-border bg-warning p-3 text-xs font-medium text-warning-foreground"
          >
            <span className="inline-flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
              You have {openHoldCount} open weight discrepancy{' '}
              {openHoldCount === 1 ? 'hold' : 'holds'} (₹{wallet?.holdAmountInr} held).
            </span>
            <button
              type="button"
              onClick={() => setActiveTab('discrepancies')}
              className="underline hover:opacity-80"
            >
              Review &amp; Resolve
            </button>
          </div>
        )}

        <div
          role="tablist"
          aria-label="Shipping portal sections"
          className="flex overflow-x-auto border-b border-border"
        >
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const selected = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                id={`tab-${tab.key}`}
                aria-selected={selected}
                onClick={() => {
                  setActiveTab(tab.key);
                  if (
                    tab.key === 'wallet' &&
                    user &&
                    (user.role === 'VENDOR' || user.role === 'SUPER_ADMIN')
                  ) {
                    void loadRemittances();
                  }
                  if (tab.key === 'shipments' && user) {
                    void loadClaims();
                  }
                  if (tab.key === 'discrepancies' && user) {
                    void loadDiscrepancies();
                  }
                  if (tab.key === 'ndr' && user) {
                    void loadNdrAndAlerts();
                  }
                }}
                className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap border-b-2 px-2.5 py-2.5 text-xs font-semibold transition-colors sm:gap-2 sm:px-4 sm:text-sm ${
                  selected
                    ? 'border-primary text-primary'
                    : 'border-transparent text-muted-foreground hover:text-foreground'
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" aria-hidden="true" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {activeTab === 'rates' && (
          <div role="tabpanel" aria-labelledby="tab-rates">
            <RateCalculatorTab
              isAuthenticated={Boolean(user)}
              onSelectQuoteToBook={(quote, query) => {
                setCheckoutQuote(quote);
                setCheckoutQuery(query);
              }}
              onGuestBookRedirect={() => router.push('/login?next=/portal')}
            />
          </div>
        )}

        {activeTab === 'wallet' && (
          <div role="tabpanel" aria-labelledby="tab-wallet">
            {user ? (
              <WalletTab
                wallet={wallet}
                entries={ledgerEntries}
                page={ledgerPage}
                totalPages={ledgerTotalPages}
                isLoading={walletLoading}
                error={walletError}
                onRetry={() => void loadWallet(ledgerPage)}
                onPageChange={(nextPage) => void loadWallet(nextPage)}
                onTopupSuccess={(updatedWallet) => {
                  setWallet(updatedWallet);
                  void loadWallet(1);
                }}
                showRemittances={user.role === 'VENDOR' || user.role === 'SUPER_ADMIN'}
                remittances={remittances}
                eligibleCodSummary={eligibleCodSummary}
                remittancesLoading={remittancesLoading}
                remittancesError={remittancesError}
                onRefreshRemittances={() => void loadRemittances()}
              />
            ) : (
              <div className="rounded-lg border border-border bg-surface p-8 text-center">
                <Lock className="mx-auto h-8 w-8 text-muted-foreground" aria-hidden="true" />
                <p className="mt-2 text-sm font-semibold text-foreground">
                  Sign in to manage your Wallet &amp; Ledger
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  View spendable balance, top up via payment gateway, and inspect immutable ledger
                  entries.
                </p>
                <Link
                  href="/login?next=/portal"
                  className="mt-4 inline-flex h-9 items-center rounded-md bg-primary px-4 text-xs font-medium text-primary-foreground hover:opacity-90"
                >
                  Sign In to Continue
                </Link>
              </div>
            )}
          </div>
        )}

        {activeTab === 'shipments' && (
          <div role="tabpanel" aria-labelledby="tab-shipments">
            {user ? (
              <ShipmentsTab
                shipments={shipments}
                statusFilter={statusFilter}
                isLoading={shipmentsLoading}
                error={shipmentsError}
                onStatusFilterChange={handleStatusFilterChange}
                onRetry={() => {
                  void loadShipments(statusFilter);
                  void loadClaims();
                }}
                onShipmentCancelled={handleShipmentCancelled}
                onReturnCreated={handleReturnCreated}
                claims={claims}
                onClaimSubmitted={(newClaim) => {
                  setClaims((prev) => [newClaim, ...prev.filter((c) => c.id !== newClaim.id)]);
                  setBannerMessage(
                    `Insurance claim ${newClaim.claimNumber} submitted (Claimed: ₹${newClaim.claimedAmountInr}).`,
                  );
                }}
                canBulkUpload={user.role === 'VENDOR' || user.role === 'SUPER_ADMIN'}
                onBulkComplete={() => {
                  void loadShipments(statusFilter);
                  void loadWallet(1);
                }}
              />
            ) : (
              <div className="rounded-lg border border-border bg-surface p-8 text-center">
                <Lock className="mx-auto h-8 w-8 text-muted-foreground" aria-hidden="true" />
                <p className="mt-2 text-sm font-semibold text-foreground">
                  Sign in to view your Shipments &amp; Labels
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Download 4×6 thermal PDF labels or cancel eligible pre-pickup orders.
                </p>
                <Link
                  href="/login?next=/portal"
                  className="mt-4 inline-flex h-9 items-center rounded-md bg-primary px-4 text-xs font-medium text-primary-foreground hover:opacity-90"
                >
                  Sign In to Continue
                </Link>
              </div>
            )}
          </div>
        )}

        {activeTab === 'discrepancies' && (
          <div role="tabpanel" aria-labelledby="tab-discrepancies">
            {user ? (
              <DiscrepanciesPanel
                discrepancies={discrepancies}
                isLoading={discrepanciesLoading}
                error={discrepanciesError}
                onRetry={() => void loadDiscrepancies()}
                onUpdated={(updated, nextWallet) => {
                  setDiscrepancies((prev) =>
                    prev.map((d) => (d.id === updated.id ? updated : d)),
                  );
                  if (nextWallet) {
                    setWallet(nextWallet);
                    void loadWallet(1);
                  }
                }}
              />
            ) : (
              <div className="rounded-lg border border-border bg-surface p-8 text-center">
                <Lock className="mx-auto h-8 w-8 text-muted-foreground" aria-hidden="true" />
                <p className="mt-2 text-sm font-semibold text-foreground">
                  Sign in to view Weight Discrepancies
                </p>
                <Link
                  href="/login?next=/portal"
                  className="mt-4 inline-flex h-9 items-center rounded-md bg-primary px-4 text-xs font-medium text-primary-foreground hover:opacity-90"
                >
                  Sign In to Continue
                </Link>
              </div>
            )}
          </div>
        )}

        {activeTab === 'ndr' && (
          <div role="tabpanel" aria-labelledby="tab-ndr">
            {user ? (
              <NdrAlertsPanel
                ndrCases={ndrCases}
                notifications={notifications}
                isLoading={ndrLoading}
                error={ndrError}
                onRetry={() => void loadNdrAndAlerts()}
                onNdrUpdated={(updatedCase, nextStatus) => {
                  setNdrCases((prev) =>
                    prev.map((c) => (c.id === updatedCase.id ? updatedCase : c)),
                  );
                  setShipments((prev) =>
                    prev.map((s) =>
                      s.id === updatedCase.shipmentId
                        ? { ...s, canonicalStatus: nextStatus }
                        : s,
                    ),
                  );
                }}
                onNotificationRead={(updatedNotif) => {
                  setNotifications((prev) =>
                    prev.map((n) => (n.id === updatedNotif.id ? updatedNotif : n)),
                  );
                }}
              />
            ) : (
              <div className="rounded-lg border border-border bg-surface p-8 text-center">
                <Lock className="mx-auto h-8 w-8 text-muted-foreground" aria-hidden="true" />
                <p className="mt-2 text-sm font-semibold text-foreground">
                  Sign in to manage NDR Cases &amp; Alerts
                </p>
                <Link
                  href="/login?next=/portal"
                  className="mt-4 inline-flex h-9 items-center rounded-md bg-primary px-4 text-xs font-medium text-primary-foreground hover:opacity-90"
                >
                  Sign In to Continue
                </Link>
              </div>
            )}
          </div>
        )}

        {activeTab === 'integrations' && user?.role === 'VENDOR' && (
          <div role="tabpanel" aria-labelledby="tab-integrations">
            <ApiIntegrationsTab />
          </div>
        )}
      </main>

      {user && (
        <BookingCheckoutDialog
          open={Boolean(checkoutQuote && checkoutQuery)}
          onClose={() => {
            setCheckoutQuote(null);
            setCheckoutQuery(null);
          }}
          quote={checkoutQuote}
          query={checkoutQuery}
          user={user}
          wallet={wallet}
          onBooked={handleBooked}
        />
      )}
    </div>
  );
}
