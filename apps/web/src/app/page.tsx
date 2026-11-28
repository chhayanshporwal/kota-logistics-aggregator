'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  BarChart3,
  Calculator,
  LogIn,
  MapPin,
  PackageCheck,
  ScanBarcode,
  ShieldCheck,
  UserPlus,
} from 'lucide-react';
import { getAccessToken, getStoredUser, type AuthUser } from '@/lib/api';

export default function HomePage() {
  const [user, setUser] = useState<AuthUser | null>(null);

  useEffect(() => {
    const token = getAccessToken();
    const stored = getStoredUser();
    setUser(token && stored ? stored : null);
  }, []);

  const isAdmin = user?.role === 'SUPER_ADMIN';
  const isHubOperator = user?.role === 'HUB_OPERATOR';

  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-8">
      <div className="w-full max-w-md rounded-lg border border-border bg-surface p-8 shadow-sm">
        <div className="flex items-center gap-2.5 text-primary">
          <PackageCheck className="h-6 w-6" aria-hidden="true" />
          <span className="text-xs font-semibold uppercase tracking-wider">Kota Hub, RJ</span>
        </div>
        <h1 className="mt-3 text-2xl font-bold text-foreground">MCA — Multi-Carrier Aggregator</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Compare 14 Indian &amp; international carriers, book doorstep pickup or Kota hub drop-off,
          and print 4×6 thermal shipping labels.
        </p>
        <div className="mt-6 flex flex-col gap-3">
          {isAdmin ? (
            <>
              <Link
                href="/admin/analytics"
                className="inline-flex h-10 items-center justify-center gap-2 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90"
              >
                <BarChart3 className="h-4 w-4" aria-hidden="true" />
                Admin Dashboard
              </Link>
              <Link
                href="/hub"
                className="inline-flex h-10 items-center justify-center gap-2 rounded-md border border-border bg-surface px-4 text-sm font-medium text-foreground hover:bg-surface-muted"
              >
                <ScanBarcode className="h-4 w-4 text-primary" aria-hidden="true" />
                Hub Console
              </Link>
              <Link
                href="/admin/carriers"
                className="inline-flex h-10 items-center justify-center gap-2 rounded-md border border-border bg-surface-muted px-4 text-sm font-medium text-foreground hover:bg-border/50"
              >
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                Admin Carrier Console
              </Link>
            </>
          ) : isHubOperator ? (
            <Link
              href="/hub"
              className="inline-flex h-10 items-center justify-center gap-2 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90"
            >
              <ScanBarcode className="h-4 w-4" aria-hidden="true" />
              Hub Console
            </Link>
          ) : (
            <Link
              href="/portal"
              className="inline-flex h-10 items-center justify-center gap-2 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90"
            >
              <Calculator className="h-4 w-4" aria-hidden="true" />
              Rate Calculator &amp; Shipping Portal
            </Link>
          )}

          <Link
            href="/track"
            className="inline-flex h-10 items-center justify-center gap-2 rounded-md border border-border bg-surface px-4 text-sm font-medium text-foreground hover:bg-surface-muted"
          >
            <MapPin className="h-4 w-4 text-primary" aria-hidden="true" />
            Track a Shipment
          </Link>

          {!user && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <Link
                  href="/login"
                  className="inline-flex h-10 items-center justify-center gap-1.5 rounded-md border border-border bg-surface px-4 text-sm font-medium text-foreground hover:bg-surface-muted"
                >
                  <LogIn className="h-4 w-4" aria-hidden="true" />
                  Sign In
                </Link>
                <Link
                  href="/register"
                  className="inline-flex h-10 items-center justify-center gap-1.5 rounded-md border border-border bg-surface px-4 text-sm font-medium text-foreground hover:bg-surface-muted"
                >
                  <UserPlus className="h-4 w-4" aria-hidden="true" />
                  Create Account
                </Link>
              </div>
              <Link
                href="/admin/carriers"
                className="inline-flex h-10 items-center justify-center gap-2 rounded-md border border-border bg-surface-muted px-4 text-sm font-medium text-foreground hover:bg-border/50"
              >
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                Admin Carrier Console
              </Link>
            </>
          )}
        </div>
      </div>
    </main>
  );
}
