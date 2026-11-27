'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { AlertCircle, ArrowLeft, PackageCheck, PackageSearch } from 'lucide-react';
import type { PublicTrackingDto } from '@mca/shared';
import { ApiError, fetchPublicTracking } from '@/lib/api';
import { TrackSearchForm } from '@/components/track/TrackSearchForm';
import { TrackingTimeline } from '@/components/track/TrackingTimeline';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';

export default function TrackDetailPage() {
  const params = useParams<{ identifier: string }>();
  const rawParam = typeof params?.identifier === 'string' ? params.identifier : '';
  const decodedId = (() => {
    try {
      return decodeURIComponent(rawParam).trim();
    } catch {
      return rawParam.trim();
    }
  })();

  const [tracking, setTracking] = useState<PublicTrackingDto | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadTracking = useCallback(async () => {
    if (!decodedId) {
      setIsLoading(false);
      setNotFound(true);
      return;
    }

    setIsLoading(true);
    setNotFound(false);
    setError(null);

    try {
      const data = await fetchPublicTracking(decodedId);
      setTracking(data);
    } catch (err) {
      setTracking(null);
      if (err instanceof ApiError && err.status === 404) {
        setNotFound(true);
      } else {
        setError(err instanceof ApiError ? err.message : 'Unable to fetch tracking details.');
      }
    } finally {
      setIsLoading(false);
    }
  }, [decodedId]);

  useEffect(() => {
    void loadTracking();
  }, [loadTracking]);

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b border-border bg-surface">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <Link href="/" className="flex items-center gap-2 text-primary hover:opacity-90">
            <PackageCheck className="h-5 w-5 shrink-0" aria-hidden="true" />
            <span className="text-sm font-bold tracking-tight">MCA Kota Hub</span>
          </Link>
          <div className="flex items-center gap-3 text-xs font-medium">
            <Link href="/track" className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground">
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              New Search
            </Link>
            <Link href="/portal" className="text-muted-foreground hover:text-foreground">
              Portal
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl space-y-5 px-4 py-6">
        <div className="rounded-lg border border-border bg-surface p-4">
          <h1 className="sr-only">Tracking Details for {decodedId}</h1>
          <TrackSearchForm key={decodedId} initialValue={decodedId} compact />
        </div>

        {isLoading ? (
          <div className="space-y-4" role="status" aria-busy="true" aria-label="Loading tracking timeline">
            <Skeleton className="h-40 w-full" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-56 w-full" />
          </div>
        ) : notFound ? (
          <div
            role="status"
            className="rounded-lg border border-border bg-surface p-8 text-center"
          >
            <PackageSearch className="mx-auto h-9 w-9 text-muted-foreground" aria-hidden="true" />
            <h2 className="mt-3 text-base font-semibold text-foreground">
              No shipment found for &ldquo;{decodedId}&rdquo;
            </h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Check the Order Number (MCA-...) or Carrier AWB and try again.
            </p>
          </div>
        ) : error ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive"
          >
            <span className="inline-flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              {error}
            </span>
            <Button variant="outline" size="sm" onClick={() => void loadTracking()}>
              Retry
            </Button>
          </div>
        ) : tracking ? (
          <TrackingTimeline tracking={tracking} />
        ) : null}
      </main>
    </div>
  );
}
