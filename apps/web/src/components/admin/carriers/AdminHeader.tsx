'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { LogOut, PackageCheck, ShieldCheck } from 'lucide-react';
import type { AuthUser } from '@/lib/api';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';

export type AdminNavKey =
  | 'analytics'
  | 'shipments'
  | 'carriers'
  | 'remittances'
  | 'claims'
  | 'discrepancies'
  | 'hub';

interface AdminHeaderProps {
  user: AuthUser | null;
  onSignOut: () => void;
  activeNav?: AdminNavKey;
}

const NAV_ITEMS: Array<{ key: AdminNavKey; href: string; label: string }> = [
  { key: 'analytics', href: '/admin/analytics', label: 'Analytics' },
  { key: 'shipments', href: '/admin/shipments', label: 'Shipments' },
  { key: 'carriers', href: '/admin/carriers', label: 'Carriers' },
  { key: 'remittances', href: '/admin/remittances', label: 'Remittances' },
  { key: 'claims', href: '/admin/claims', label: 'Claims' },
  { key: 'discrepancies', href: '/admin/discrepancies', label: 'Disputes' },
  { key: 'hub', href: '/hub', label: 'Hub Console' },
];

export function AdminHeader({ user, onSignOut, activeNav = 'carriers' }: AdminHeaderProps) {
  const [pathname, setPathname] = useState('');

  useEffect(() => {
    setPathname(window.location.pathname);
  }, []);

  return (
    <header className="border-b border-border bg-surface">
      <div className="mx-auto flex max-w-screen-2xl flex-wrap items-center justify-between gap-3 px-4 py-3 lg:px-6">
        <div className="flex flex-wrap items-center gap-3 lg:gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-md bg-primary text-primary-foreground">
              <PackageCheck className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-foreground">MCA Kota Hub</span>
                <Badge variant="default">Super Admin</Badge>
              </div>
              <p className="text-xs text-muted-foreground">
                Carrier Configuration &amp; Operations Governance
              </p>
            </div>
          </div>

          <nav aria-label="Admin sections" className="flex flex-wrap items-center gap-1 text-xs font-medium">
            {NAV_ITEMS.map((item) => {
              const isActive =
                activeNav === item.key ||
                (item.key === 'hub' && pathname.startsWith('/hub')) ||
                (item.key !== 'hub' && pathname.startsWith(item.href));
              return (
                <Link
                  key={item.key}
                  href={item.href}
                  aria-current={isActive ? 'page' : undefined}
                  className={`rounded-md px-2 py-1.5 whitespace-nowrap transition-colors ${
                    isActive
                      ? 'bg-primary/10 text-primary'
                      : 'text-muted-foreground hover:bg-surface-muted hover:text-foreground'
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </div>

        <div className="flex items-center gap-3">
          {user && (
            <div className="hidden items-center gap-2 text-xs text-muted-foreground sm:flex">
              <ShieldCheck className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
              <span className="font-medium text-foreground">{user.name}</span>
              <span>({user.email})</span>
            </div>
          )}
          <Button variant="outline" size="sm" onClick={onSignOut}>
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            Sign Out
          </Button>
        </div>
      </div>
    </header>
  );
}
