'use client';

import Link from 'next/link';
import { LogOut, PackageCheck, ScanBarcode, ShieldCheck } from 'lucide-react';
import type { AuthUser } from '@/lib/api';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';

interface HubHeaderProps {
  user: AuthUser | null;
  onSignOut: () => void;
}

export function HubHeader({ user, onSignOut }: HubHeaderProps) {
  return (
    <header className="border-b border-border bg-surface">
      <div className="mx-auto flex max-w-screen-2xl flex-wrap items-center justify-between gap-3 px-4 py-3 lg:px-6">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-md bg-primary text-primary-foreground">
            <PackageCheck className="h-4 w-4" aria-hidden="true" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-foreground">MCA Kota Hub</span>
              <Badge variant="default">
                <ScanBarcode className="h-3 w-3" aria-hidden="true" />
                Hub Operations
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              Kota Transit Hub (324005) • Inward Audit, Manifests &amp; RTO
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {user && (
            <span className="hidden text-xs font-medium text-foreground sm:inline">
              {user.name} ({user.role === 'SUPER_ADMIN' ? 'Admin' : 'Staff'})
            </span>
          )}
          {user?.role === 'SUPER_ADMIN' && (
            <Link
              href="/admin/carriers"
              className="inline-flex h-8 items-center gap-1 rounded-md border border-border px-2.5 text-xs font-medium text-foreground hover:bg-surface-muted"
            >
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              Admin
            </Link>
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
