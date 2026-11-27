'use client';

import Link from 'next/link';
import { LogIn, LogOut, PackageCheck, ShieldCheck, UserPlus, Wallet } from 'lucide-react';
import type { WalletDto } from '@mca/shared';
import type { AuthUser } from '@/lib/api';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';

export interface PortalHeaderProps {
  user: AuthUser | null;
  wallet: WalletDto | null;
  onSignOut: () => void;
}

export function PortalHeader({ user, wallet, onSignOut }: PortalHeaderProps) {
  return (
    <header className="border-b border-border bg-surface">
      <div className="mx-auto flex max-w-screen-2xl flex-wrap items-center justify-between gap-3 px-4 py-3 lg:px-6">
        <div className="flex items-center gap-3">
          <Link href="/" className="flex items-center gap-2 text-primary hover:opacity-90">
            <PackageCheck className="h-5 w-5 shrink-0" aria-hidden="true" />
            <span className="text-sm font-bold tracking-tight">MCA Kota Hub</span>
          </Link>
          <span className="hidden text-xs text-muted-foreground sm:inline">
            Multi-Carrier Shipping Portal
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {user ? (
            <>
              {wallet && (
                <div
                  className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface-muted px-2.5 py-1 text-xs font-medium text-foreground"
                  aria-label="Available wallet balance"
                >
                  <Wallet className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                  <span>₹{wallet.availableBalanceInr}</span>
                </div>
              )}
              <Badge variant={user.role === 'VENDOR' ? 'default' : 'secondary'}>
                {user.role === 'VENDOR' ? 'Vendor' : user.role === 'SUPER_ADMIN' ? 'Admin' : 'Retail'}
              </Badge>
              <span className="hidden text-xs font-medium text-foreground sm:inline">{user.name}</span>
              {user.role === 'SUPER_ADMIN' && (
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
            </>
          ) : (
            <>
              <Badge variant="outline">Guest Mode</Badge>
              <Link
                href="/login?next=/portal"
                className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground hover:opacity-90"
              >
                <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                Sign In
              </Link>
              <Link
                href="/register"
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-surface px-3 text-xs font-medium text-foreground hover:bg-surface-muted"
              >
                <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
                Register
              </Link>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
