'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ClipboardList, Lock, RotateCcw, ScanBarcode, Search, Store } from 'lucide-react';
import { clearAuthSession, getAccessToken, getStoredUser, type AuthUser } from '@/lib/api';
import { AdminHeader } from '@/components/admin/carriers/AdminHeader';
import { HubHeader } from '@/components/hub/HubHeader';
import { HubParcelLookupTab } from '@/components/hub/HubParcelLookupTab';
import { InwardScanTab } from '@/components/hub/InwardScanTab';
import { ManifestsTab } from '@/components/hub/ManifestsTab';
import { RtoInwardTab } from '@/components/hub/RtoInwardTab';
import { WalkInCounterTab } from '@/components/hub/WalkInCounterTab';
import { Skeleton } from '@/components/ui/Skeleton';

type HubTabKey = 'inward' | 'counter' | 'manifests' | 'rto' | 'lookup';

export default function HubPage() {
  const router = useRouter();
  const routerRef = useRef(router);
  routerRef.current = router;

  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [activeTab, setActiveTab] = useState<HubTabKey>('inward');

  useEffect(() => {
    const token = getAccessToken();
    const stored = getStoredUser();
    if (!token || !stored) {
      routerRef.current.replace('/login?next=/hub');
      return;
    }
    setUser(stored);
    setAuthReady(true);
  }, []);

  function handleSignOut() {
    clearAuthSession();
    router.push('/login');
  }

  if (!authReady) {
    return (
      <div className="mx-auto max-w-screen-2xl space-y-4 p-4 lg:p-6" role="status" aria-busy="true">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (user && user.role !== 'HUB_OPERATOR' && user.role !== 'SUPER_ADMIN') {
    return (
      <main className="flex min-h-screen items-center justify-center px-4">
        <div className="max-w-sm rounded-lg border border-border bg-surface p-6 text-center shadow-sm">
          <Lock className="mx-auto h-8 w-8 text-destructive" aria-hidden="true" />
          <h1 className="mt-3 text-base font-semibold text-foreground">
            Kota Hub Staff Access Required
          </h1>
          <p className="mt-1 text-xs text-muted-foreground">
            Only Hub Operators and Super Admins can access the Kota Hub Console.
          </p>
          <div className="mt-4 flex justify-center gap-2">
            <Link
              href="/portal"
              className="inline-flex h-9 items-center rounded-md bg-primary px-4 text-xs font-medium text-primary-foreground"
            >
              Go to Portal
            </Link>
          </div>
        </div>
      </main>
    );
  }

  const tabs: Array<{ key: HubTabKey; label: string; icon: typeof ScanBarcode }> = [
    { key: 'inward', label: 'Inward Scan', icon: ScanBarcode },
    { key: 'counter', label: 'Walk-In Counter', icon: Store },
    { key: 'manifests', label: 'Manifests', icon: ClipboardList },
    { key: 'rto', label: 'RTO & Returns', icon: RotateCcw },
    { key: 'lookup', label: 'Parcel Lookup', icon: Search },
  ];

  return (
    <div className="min-h-screen bg-background">
      {user?.role === 'SUPER_ADMIN' ? (
        <AdminHeader user={user} activeNav="hub" onSignOut={handleSignOut} />
      ) : (
        <HubHeader user={user} onSignOut={handleSignOut} />
      )}

      <main className="mx-auto max-w-screen-2xl space-y-5 px-4 py-5 lg:px-6">
        <div
          role="tablist"
          aria-label="Kota Hub operation tabs"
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
                id={`hub-tab-${tab.key}`}
                aria-selected={selected}
                onClick={() => setActiveTab(tab.key)}
                className={`inline-flex shrink-0 items-center gap-2 whitespace-nowrap border-b-2 px-4 py-2.5 text-xs font-semibold transition-colors sm:text-sm ${
                  selected
                    ? 'border-primary text-primary'
                    : 'border-transparent text-muted-foreground hover:text-foreground'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {activeTab === 'inward' && (
          <div role="tabpanel" aria-labelledby="hub-tab-inward">
            <InwardScanTab onNavigateToManifests={() => setActiveTab('manifests')} />
          </div>
        )}

        {activeTab === 'counter' && (
          <div role="tabpanel" aria-labelledby="hub-tab-counter">
            <WalkInCounterTab />
          </div>
        )}

        {activeTab === 'manifests' && (
          <div role="tabpanel" aria-labelledby="hub-tab-manifests">
            <ManifestsTab />
          </div>
        )}

        {activeTab === 'rto' && (
          <div role="tabpanel" aria-labelledby="hub-tab-rto">
            <RtoInwardTab />
          </div>
        )}

        {activeTab === 'lookup' && (
          <div role="tabpanel" aria-labelledby="hub-tab-lookup">
            <HubParcelLookupTab />
          </div>
        )}
      </main>
    </div>
  );
}
