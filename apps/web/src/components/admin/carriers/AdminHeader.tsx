'use client';

import Link from 'next/link';
import { LogOut, PackageCheck, ShieldCheck } from 'lucide-react';
import type { AuthUser } from '@/lib/api';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';

interface AdminHeaderProps {
  user: AuthUser | null;
  onSignOut: () => void;
  activeNav?: 'analytics' | 'carriers' | 'discrepancies' | 'remittances' | 'claims';
}

export function AdminHeader({ user, onSignOut, activeNav = 'carriers' }: AdminHeaderProps) {
  return (
    <header className="border-b border-border bg-surface">
      <div className="mx-auto flex max-w-screen-2xl flex-wrap items-center justify-between gap-3 px-4 py-3 lg:px-6">
        <div className="flex flex-wrap items-center gap-4">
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
            <Link
              href="/admin/analytics"
              className={`rounded-md px-2 py-1.5 transition-colors ${
                activeNav === 'analytics'
                  ? 'bg-primary/10 text-primary'
                  : 'text-muted-foreground hover:bg-surface-muted hover:text-foreground'
              }`}
            >
              Analytics
            </Link>
            <Link
              href="/admin/carriers"
              className={`rounded-md px-2 py-1.5 transition-colors ${
                activeNav === 'carriers'
                  ? 'bg-primary/10 text-primary'
                  : 'text-muted-foreground hover:bg-surface-muted hover:text-foreground'
              }`}
            >
              Carriers
            </Link>
            <Link
              href="/admin/remittances"
              className={`rounded-md px-2 py-1.5 transition-colors ${
                activeNav === 'remittances'
                  ? 'bg-primary/10 text-primary'
                  : 'text-muted-foreground hover:bg-surface-muted hover:text-foreground'
              }`}
            >
              Remittances
            </Link>
            <Link
              href="/admin/claims"
              className={`rounded-md px-2 py-1.5 transition-colors ${
                activeNav === 'claims'
                  ? 'bg-primary/10 text-primary'
                  : 'text-muted-foreground hover:bg-surface-muted hover:text-foreground'
              }`}
            >
              Claims
            </Link>
            <Link
              href="/admin/discrepancies"
              className={`rounded-md px-2 py-1.5 transition-colors ${
                activeNav === 'discrepancies'
                  ? 'bg-primary/10 text-primary'
                  : 'text-muted-foreground hover:bg-surface-muted hover:text-foreground'
              }`}
            >
              Disputes
            </Link>
            <Link
              href="/hub"
              className="rounded-md px-2 py-1.5 text-muted-foreground transition-colors hover:bg-surface-muted hover:text-foreground"
            >
              Hub Console
            </Link>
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
