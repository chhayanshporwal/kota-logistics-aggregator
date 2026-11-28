'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, PackageCheck } from 'lucide-react';
import { getAccessToken, getStoredUser, type AuthUser } from '@/lib/api';

export function resolveRoleDestination(user: AuthUser | null): {
  href: string;
  label: string;
} {
  if (!user) return { href: '/login', label: 'Sign In' };
  if (user.role === 'SUPER_ADMIN') return { href: '/admin/analytics', label: 'Admin Dashboard' };
  if (user.role === 'HUB_OPERATOR') return { href: '/hub', label: 'Hub Console' };
  if (user.role === 'RETAIL_CUSTOMER' || user.role === 'VENDOR') {
    return { href: '/portal', label: 'Shipping Portal' };
  }
  return { href: '/login', label: 'Sign In' };
}

interface TrackHeaderProps {
  showNewSearch?: boolean;
}

export function TrackHeader({ showNewSearch = false }: TrackHeaderProps) {
  const [user, setUser] = useState<AuthUser | null>(null);

  useEffect(() => {
    const token = getAccessToken();
    const stored = getStoredUser();
    setUser(token && stored ? stored : null);
  }, []);

  const dest = resolveRoleDestination(user);
  const logoHref = user ? dest.href : '/';

  return (
    <header className="border-b border-border bg-surface">
      <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3 px-4 py-3">
        <Link href={logoHref} className="flex items-center gap-2 text-primary hover:opacity-90">
          <PackageCheck className="h-5 w-5 shrink-0" aria-hidden="true" />
          <span className="text-sm font-bold tracking-tight">MCA Kota Hub</span>
        </Link>
        <div className="flex items-center gap-3 text-xs font-medium">
          {showNewSearch && (
            <Link
              href="/track"
              className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              New Search
            </Link>
          )}
          <Link
            href={dest.href}
            className="rounded-md border border-border px-2.5 py-1 text-foreground hover:bg-surface-muted"
          >
            {dest.label}
          </Link>
        </div>
      </div>
    </header>
  );
}
