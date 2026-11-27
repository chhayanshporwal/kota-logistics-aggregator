'use client';

import { LogOut, PackageCheck, ShieldCheck } from 'lucide-react';
import type { AuthUser } from '@/lib/api';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';

interface AdminHeaderProps {
  user: AuthUser | null;
  onSignOut: () => void;
}

export function AdminHeader({ user, onSignOut }: AdminHeaderProps) {
  return (
    <header className="border-b border-border bg-surface">
      <div className="mx-auto flex max-w-screen-2xl items-center justify-between px-4 py-3 lg:px-6">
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
              Dynamic Carrier Configuration &amp; Rate-Card Engine
            </p>
          </div>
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
