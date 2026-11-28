import { Search } from 'lucide-react';
import { TrackHeader } from '@/components/track/TrackHeader';
import { TrackSearchForm } from '@/components/track/TrackSearchForm';

export default function TrackIndexPage() {
  return (
    <div className="min-h-screen bg-background">
      <TrackHeader />

      <main className="mx-auto flex max-w-2xl flex-col items-center px-4 py-12 sm:py-16">
        <div className="w-full rounded-lg border border-border bg-surface p-6 shadow-sm sm:p-8">
          <div className="flex items-center gap-2 text-primary">
            <Search className="h-5 w-5" aria-hidden="true" />
            <span className="text-xs font-semibold uppercase tracking-wider">
              White-Label Parcel Tracking
            </span>
          </div>
          <h1 className="mt-3 text-xl font-bold text-foreground sm:text-2xl">
            Track Your Shipment
          </h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Enter your MCA Order Number or Carrier AWB to view live hub scans, transit milestones,
            and pass-through carrier EDD.
          </p>

          <div className="mt-6">
            <TrackSearchForm />
          </div>

          <p className="mt-4 text-xs text-muted-foreground">
            Works for all 14 integrated carriers dispatched via Kota Hub as well as active reverse
            pickups.
          </p>
        </div>
      </main>
    </div>
  );
}
