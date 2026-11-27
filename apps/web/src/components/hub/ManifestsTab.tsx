'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ClipboardCheck,
  Download,
  Package,
  RefreshCw,
} from 'lucide-react';
import type { HubManifestDto, PendingHandoverGroupDto } from '@mca/shared';
import {
  ApiError,
  createHubManifestApi,
  downloadManifestPdfBlob,
  fetchHubManifests,
  fetchPendingHandover,
} from '@/lib/api';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/Select';
import { Skeleton } from '@/components/ui/Skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/Table';

export function ManifestsTab() {
  const [groups, setGroups] = useState<PendingHandoverGroupDto[]>([]);
  const [manifests, setManifests] = useState<HubManifestDto[]>([]);
  const [selectedCarrierId, setSelectedCarrierId] = useState('');
  const [selectedShipmentIds, setSelectedShipmentIds] = useState<string[]>([]);

  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [createdManifest, setCreatedManifest] = useState<HubManifestDto | null>(null);

  const loadData = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const [pendingGroups, manifestRes] = await Promise.all([
        fetchPendingHandover(),
        fetchHubManifests({ page: 1, limit: 20 }),
      ]);
      setGroups(pendingGroups);
      setManifests(manifestRes.manifests);
      setSelectedCarrierId((prev) => {
        if (prev && pendingGroups.some((g) => g.carrierId === prev)) return prev;
        return pendingGroups[0]?.carrierId ?? '';
      });
      setSelectedShipmentIds([]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load handover queue.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const activeGroup = groups.find((g) => g.carrierId === selectedCarrierId) ?? null;

  function handleCarrierChange(nextCarrierId: string) {
    setSelectedCarrierId(nextCarrierId);
    setSelectedShipmentIds([]);
  }

  function toggleShipment(id: string) {
    setSelectedShipmentIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }

  function toggleSelectAll() {
    if (!activeGroup) return;
    if (selectedShipmentIds.length === activeGroup.shipments.length) {
      setSelectedShipmentIds([]);
    } else {
      setSelectedShipmentIds(activeGroup.shipments.map((s) => s.id));
    }
  }

  async function handleGenerateManifest() {
    if (!activeGroup || selectedShipmentIds.length === 0) return;
    setActionError(null);
    setIsCreating(true);
    try {
      const manifest = await createHubManifestApi({
        carrierId: activeGroup.carrierId,
        shipmentIds: selectedShipmentIds,
      });
      setCreatedManifest(manifest);
      await loadData();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Failed to generate manifest.');
    } finally {
      setIsCreating(false);
    }
  }

  async function handleDownloadPdf(manifestId: string) {
    setActionError(null);
    setDownloadingId(manifestId);
    try {
      const { blob, filename } = await downloadManifestPdfBlob(manifestId);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Unable to download manifest PDF.');
    } finally {
      setDownloadingId(null);
    }
  }

  if (isLoading) {
    return (
      <div className="space-y-4" role="status" aria-busy="true">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-56 w-full" />
      </div>
    );
  }

  if (error) {
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive"
      >
        <span>{error}</span>
        <Button variant="outline" size="sm" onClick={() => void loadData()}>
          Retry
        </Button>
      </div>
    );
  }

  const allSelected =
    Boolean(activeGroup) &&
    activeGroup!.shipments.length > 0 &&
    selectedShipmentIds.length === activeGroup!.shipments.length;

  return (
    <div className="space-y-6">
      {createdManifest && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-success-foreground/20 bg-success p-4 text-xs text-success-foreground"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              Created manifest{' '}
              <span className="font-mono font-bold">{createdManifest.manifestCode}</span> for{' '}
              {createdManifest.carrierName} ({createdManifest.parcelCount} parcels, token:{' '}
              <span className="font-mono">{createdManifest.pickupToken ?? 'N/A'}</span>).
            </span>
          </div>
          {createdManifest.manifestPdfUrl && (
            <Button
              variant="outline"
              size="sm"
              disabled={downloadingId === createdManifest.id}
              onClick={() => void handleDownloadPdf(createdManifest.id)}
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Download Manifest PDF
            </Button>
          )}
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive"
        >
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{actionError}</span>
        </div>
      )}

      {/* Pending Consolidation Section */}
      <section aria-label="Pending carrier handover parcels" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface p-4">
          <div>
            <h2 className="text-sm font-semibold text-foreground">
              Carrier Consolidation Queue (RECEIVED_AT_HUB)
            </h2>
            <p className="text-xs text-muted-foreground">
              Select parcels for a single carrier to generate an A4 Handover Manifest PDF and mark{' '}
              <span className="font-mono">HANDED_OVER_TO_CARRIER</span>.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {groups.length > 0 && (
              <Select
                aria-label="Filter pending parcels by carrier"
                value={selectedCarrierId}
                onChange={(e) => handleCarrierChange(e.target.value)}
                className="w-56"
              >
                {groups.map((g) => (
                  <option key={g.carrierId} value={g.carrierId}>
                    {g.carrierName} ({g.parcelCount} • {g.totalWeightKg} kg)
                  </option>
                ))}
              </Select>
            )}
            <Button variant="outline" size="sm" onClick={() => void loadData()}>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Refresh
            </Button>
          </div>
        </div>

        {!activeGroup ? (
          <div className="rounded-lg border border-border bg-surface p-8 text-center">
            <Package className="mx-auto h-8 w-8 text-muted-foreground" aria-hidden="true" />
            <p className="mt-2 text-sm font-medium text-foreground">No parcels awaiting handover</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Scan parcels inward first so they appear here grouped by carrier.
            </p>
          </div>
        ) : (
          <div className="rounded-lg border border-border bg-surface">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground">
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={toggleSelectAll}
                  className="h-4 w-4 rounded border-border"
                />
                Select All {activeGroup.carrierName} ({activeGroup.shipments.length})
              </label>

              <Button
                size="sm"
                disabled={selectedShipmentIds.length === 0 || isCreating}
                onClick={() => void handleGenerateManifest()}
              >
                <ClipboardCheck className="h-3.5 w-3.5" aria-hidden="true" />
                {isCreating
                  ? 'Generating Manifest...'
                  : `Generate Manifest & Hand Over (${selectedShipmentIds.length})`}
              </Button>
            </div>

            <ul className="divide-y divide-border md:hidden">
              {activeGroup.shipments.map((s) => (
                <li key={s.id} className="flex items-start gap-3 p-4 text-xs">
                  <input
                    type="checkbox"
                    aria-label={`Select ${s.awbNumber ?? s.orderNumber}`}
                    checked={selectedShipmentIds.includes(s.id)}
                    onChange={() => toggleShipment(s.id)}
                    className="mt-0.5 h-4 w-4 shrink-0 rounded border-border"
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="font-mono font-semibold text-foreground">
                      {s.awbNumber ?? s.orderNumber}
                    </p>
                    <p className="text-muted-foreground">
                      {s.destJson.city} ({s.destJson.pincode}) •{' '}
                      {s.actualHubWeightKg ?? s.chargeableWeightKg} kg • {s.paymentMode}
                    </p>
                  </div>
                </li>
              ))}
            </ul>

            <div className="hidden md:block">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-10">Pick</TableHead>
                    <TableHead>AWB / Order</TableHead>
                    <TableHead>Destination</TableHead>
                    <TableHead>Hub Weight</TableHead>
                    <TableHead className="text-right">Payment</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {activeGroup.shipments.map((s) => (
                    <TableRow key={s.id}>
                      <TableCell>
                        <input
                          type="checkbox"
                          aria-label={`Select ${s.awbNumber ?? s.orderNumber}`}
                          checked={selectedShipmentIds.includes(s.id)}
                          onChange={() => toggleShipment(s.id)}
                          className="h-4 w-4 rounded border-border"
                        />
                      </TableCell>
                      <TableCell className="font-mono text-xs">
                        <p className="font-semibold text-foreground">
                          {s.awbNumber ?? s.orderNumber}
                        </p>
                        <p className="text-[11px] text-muted-foreground">{s.orderNumber}</p>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {s.destJson.city}, {s.destJson.pincode}
                      </TableCell>
                      <TableCell className="font-mono text-xs">
                        {s.actualHubWeightKg ?? s.chargeableWeightKg} kg
                      </TableCell>
                      <TableCell className="text-right">
                        <Badge variant="outline">{s.paymentMode}</Badge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>
        )}
      </section>

      {/* Recent Manifests */}
      <section aria-label="Recent handover manifests" className="rounded-lg border border-border bg-surface">
        <div className="border-b border-border px-4 py-3">
          <h3 className="text-sm font-semibold text-foreground">Recent Handover Manifests</h3>
        </div>

        {manifests.length === 0 ? (
          <p className="p-6 text-center text-xs text-muted-foreground">
            No handover manifests generated yet.
          </p>
        ) : (
          <>
            <ul className="divide-y divide-border md:hidden">
              {manifests.map((m) => (
                <li key={m.id} className="space-y-2 p-4 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-semibold text-foreground">{m.manifestCode}</span>
                    <Badge variant="secondary">{m.parcelCount} parcels</Badge>
                  </div>
                  <p className="text-muted-foreground">
                    {m.carrierName} • Token: {m.pickupToken ?? '—'}
                  </p>
                  {m.manifestPdfUrl && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={downloadingId === m.id}
                      onClick={() => void handleDownloadPdf(m.id)}
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      Download PDF
                    </Button>
                  )}
                </li>
              ))}
            </ul>

            <div className="hidden md:block">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Manifest Code</TableHead>
                    <TableHead>Carrier</TableHead>
                    <TableHead>Pickup Token</TableHead>
                    <TableHead className="text-right">Parcels</TableHead>
                    <TableHead className="text-right">PDF</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {manifests.map((m) => (
                    <TableRow key={m.id}>
                      <TableCell className="font-mono text-xs font-semibold">
                        {m.manifestCode}
                      </TableCell>
                      <TableCell className="text-xs">{m.carrierName}</TableCell>
                      <TableCell className="font-mono text-xs text-muted-foreground">
                        {m.pickupToken ?? '—'}
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs">{m.parcelCount}</TableCell>
                      <TableCell className="text-right">
                        {m.manifestPdfUrl && (
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={downloadingId === m.id}
                            onClick={() => void handleDownloadPdf(m.id)}
                          >
                            <Download className="h-3.5 w-3.5" aria-hidden="true" />
                            {downloadingId === m.id ? 'Downloading...' : 'Download PDF'}
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
