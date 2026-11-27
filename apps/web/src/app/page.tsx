import Link from 'next/link';
import { PackageCheck, ShieldCheck } from 'lucide-react';

export default function HomePage() {
  return (
    <main className="flex min-h-screen items-center justify-center px-4">
      <div className="w-full max-w-md rounded-lg border border-border bg-surface p-8 shadow-sm">
        <div className="flex items-center gap-2.5 text-primary">
          <PackageCheck className="h-6 w-6" aria-hidden="true" />
          <span className="text-xs font-semibold uppercase tracking-wider">Kota Hub, RJ</span>
        </div>
        <h1 className="mt-3 text-2xl font-bold text-foreground">MCA — Multi-Carrier Aggregator</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Centralized multi-carrier logistics aggregation and hub orchestration portal.
        </p>
        <div className="mt-6 flex flex-col gap-3">
          <Link
            href="/admin/carriers"
            className="inline-flex h-10 items-center justify-center gap-2 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90"
          >
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            Admin Carrier Engine
          </Link>
          <Link
            href="/login"
            className="inline-flex h-10 items-center justify-center rounded-md border border-border bg-surface px-4 text-sm font-medium text-foreground hover:bg-surface-muted"
          >
            Sign In
          </Link>
        </div>
      </div>
    </main>
  );
}
