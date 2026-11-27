'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertCircle, RefreshCw } from 'lucide-react';
import type { CarrierSegment } from '@mca/shared';
import {
  ApiError,
  clearAuthSession,
  fetchAdminCarriers,
  getAccessToken,
  getStoredUser,
  updateCarrierConfig,
  type AdminCarrierDto,
  type AuthUser,
} from '@/lib/api';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import { AdminHeader } from '@/components/admin/carriers/AdminHeader';
import { PresetWarningBanner } from '@/components/admin/carriers/PresetWarningBanner';
import { CarrierTable, type StatusFilter } from '@/components/admin/carriers/CarrierTable';
import { CarrierConfigModal } from '@/components/admin/carriers/CarrierConfigModal';
import { RateCardModal } from '@/components/admin/carriers/RateCardModal';

export default function AdminCarriersPage() {
  const router = useRouter();
  const routerRef = useRef(router);
  routerRef.current = router;

  const [user, setUser] = useState<AuthUser | null>(null);
  const [authChecked, setAuthChecked] = useState(false);

  const [carriers, setCarriers] = useState<AdminCarrierDto[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [segmentFilter, setSegmentFilter] = useState<'ALL' | CarrierSegment>('ALL');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');

  const [togglingCarrierId, setTogglingCarrierId] = useState<string | null>(null);
  const [editingCarrier, setEditingCarrier] = useState<AdminCarrierDto | null>(null);
  const [rateCardCarrier, setRateCardCarrier] = useState<AdminCarrierDto | null>(null);

  const loadCarriers = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const list = await fetchAdminCarriers();
      setCarriers(list);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        clearAuthSession();
        routerRef.current.replace('/login');
        return;
      }
      setError(err instanceof ApiError ? err.message : 'Failed to load carriers.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    const token = getAccessToken();
    const stored = getStoredUser();
    if (!token || !stored) {
      routerRef.current.replace('/login');
      return;
    }
    setUser(stored);
    setAuthChecked(true);
    if (stored.role === 'SUPER_ADMIN') {
      void loadCarriers();
    } else {
      setIsLoading(false);
    }
  }, [loadCarriers]);

  function handleSignOut() {
    clearAuthSession();
    router.replace('/login');
  }

  async function handleToggleActive(carrier: AdminCarrierDto) {
    setTogglingCarrierId(carrier.id);
    setError(null);
    try {
      const updated = await updateCarrierConfig(carrier.id, { isActive: !carrier.isActive });
      setCarriers((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update carrier status.');
    } finally {
      setTogglingCarrierId(null);
    }
  }

  function handleConfigSaved(updated: AdminCarrierDto) {
    setCarriers((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
    setEditingCarrier(updated);
  }

  function handleRateCardsUploaded(carrierId: string, count: number) {
    setCarriers((prev) =>
      prev.map((c) => (c.id === carrierId ? { ...c, rateCardCount: count } : c)),
    );
  }

  if (!authChecked) {
    return (
      <div className="mx-auto max-w-screen-2xl space-y-4 p-4 lg:p-6" role="status" aria-busy="true">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (user && user.role !== 'SUPER_ADMIN') {
    return (
      <div className="min-h-screen">
        <AdminHeader user={user} onSignOut={handleSignOut} />
        <main className="mx-auto max-w-lg px-6 py-16">
          <div className="rounded-lg border border-destructive/30 bg-surface p-6 text-center">
            <h1 className="text-lg font-semibold text-foreground">Access Denied</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Only Super Admin accounts can manage carrier configurations.
            </p>
            <Button className="mt-4" onClick={handleSignOut}>
              Sign in as Super Admin
            </Button>
          </div>
        </main>
      </div>
    );
  }

  const presetCount = carriers.filter((c) => c.isPresetDefault).length;

  return (
    <div className="min-h-screen">
      <AdminHeader user={user} onSignOut={handleSignOut} />

      <main className="mx-auto max-w-screen-2xl space-y-4 px-4 py-6 lg:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-foreground">Carrier Configuration Engine</h1>
            <p className="text-sm text-muted-foreground">
              Manage dynamic markups, volumetric divisors, payouts, credentials, and fallback CSV
              rate cards across all 14+ partners.
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={loadCarriers} disabled={isLoading}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Refresh
          </Button>
        </div>

        <PresetWarningBanner presetCount={presetCount} />

        {error && (
          <div
            role="alert"
            className="flex items-center justify-between rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive"
          >
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
            <Button variant="outline" size="sm" onClick={loadCarriers}>
              Retry
            </Button>
          </div>
        )}

        {isLoading ? (
          <div
            className="space-y-3 rounded-lg border border-border bg-surface p-4"
            role="status"
            aria-busy="true"
            aria-label="Loading carriers"
          >
            {Array.from({ length: 6 }).map((_, idx) => (
              <Skeleton key={idx} className="h-10 w-full" />
            ))}
          </div>
        ) : (
          <CarrierTable
            carriers={carriers}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            segmentFilter={segmentFilter}
            onSegmentFilterChange={setSegmentFilter}
            statusFilter={statusFilter}
            onStatusFilterChange={setStatusFilter}
            togglingCarrierId={togglingCarrierId}
            onToggleActive={handleToggleActive}
            onEditConfig={setEditingCarrier}
            onOpenRateCards={setRateCardCarrier}
          />
        )}
      </main>

      <CarrierConfigModal
        carrier={editingCarrier}
        onClose={() => setEditingCarrier(null)}
        onSaved={handleConfigSaved}
      />

      <RateCardModal
        carrier={rateCardCarrier}
        onClose={() => setRateCardCarrier(null)}
        onUploaded={handleRateCardsUploaded}
      />
    </div>
  );
}
