'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Download,
  Edit3,
  Package,
  RefreshCw,
  ScanBarcode,
} from 'lucide-react';
import type {
  HubManifestDto,
  HubPendingHandoverCarrierSummaryDto,
  PaymentMode,
  PendingHandoverGroupDto,
} from '@mca/shared';
import {
  ApiError,
  createHubManifestApi,
  downloadManifestPdfBlob,
  fetchHubManifests,
  fetchPendingHandoverQueue,
  updateHubShipmentBinApi,
} from '@/lib/api';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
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

function toLocalDateTimeValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function ManifestsTab() {
  const [groups, setGroups] = useState<PendingHandoverGroupDto[]>([]);
  const [carrierSummary, setCarrierSummary] = useState<HubPendingHandoverCarrierSummaryDto[]>([]);
  const [manifests, setManifests] = useState<HubManifestDto[]>([]);
  const [selectedCarrierId, setSelectedCarrierId] = useState('');
  const [selectedShipmentIds, setSelectedShipmentIds] = useState<string[]>([]);
  const [pagination, setPagination] = useState({ page: 1, limit: 50, total: 0, totalPages: 0 });
  const [matchingShipmentIds, setMatchingShipmentIds] = useState<string[]>([]);

  // Bulk Handover Filtering & Scan-to-Pick State
  const [fromDatetime, setFromDatetime] = useState('');
  const [toDatetime, setToDatetime] = useState('');
  const [paymentFilter, setPaymentFilter] = useState<PaymentMode | ''>('');
  const [searchTerm, setSearchTerm] = useState('');
  const [scanPickInput, setScanPickInput] = useState('');
  const [scanPickFeedback, setScanPickFeedback] = useState<string | null>(null);

  // Inline Bin Edit State
  const [editingBinId, setEditingBinId] = useState<string | null>(null);
  const [editingBinVal, setEditingBinVal] = useState('');
  const [savingBinId, setSavingBinId] = useState<string | null>(null);

  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [createdManifest, setCreatedManifest] = useState<HubManifestDto | null>(null);

  const loadData = useCallback(
    async (opts?: {
      carrierId?: string;
      page?: number;
      preserveSelection?: boolean;
      from?: string;
      to?: string;
      paymentMode?: PaymentMode | '';
      search?: string;
    }) => {
      setIsLoading(true);
      setError(null);
      const targetPage = opts?.page ?? 1;
      try {
        const fromIso = opts?.from ? new Date(opts.from).toISOString() : undefined;
        const toIso = opts?.to ? new Date(opts.to).toISOString() : undefined;
        const searchClean = opts?.search?.trim() || undefined;

        const [pendingRes, manifestRes] = await Promise.all([
          fetchPendingHandoverQueue({
            ...(opts?.carrierId ? { carrierId: opts.carrierId } : {}),
            ...(fromIso ? { from: fromIso } : {}),
            ...(toIso ? { to: toIso } : {}),
            ...(opts?.paymentMode ? { paymentMode: opts.paymentMode } : {}),
            ...(searchClean ? { search: searchClean } : {}),
            page: targetPage,
            limit: 50,
          }),
          fetchHubManifests({
            ...(fromIso ? { from: fromIso } : {}),
            ...(toIso ? { to: toIso } : {}),
            ...(searchClean ? { search: searchClean } : {}),
            page: 1,
            limit: 20,
          }),
        ]);

        const nextGroups = pendingRes.groups ?? [];
        const nextSummary: HubPendingHandoverCarrierSummaryDto[] =
          pendingRes.carrierSummary ??
          nextGroups.map((g) => ({
            carrierId: g.carrierId,
            carrierCode: g.carrierCode,
            carrierName: g.carrierName,
            parcelCount: g.parcelCount,
            totalWeightKg: g.totalWeightKg,
          }));

        setGroups(nextGroups);
        setCarrierSummary(nextSummary);
        setManifests(manifestRes.manifests);

        const resolvedGroup =
          (opts?.carrierId ? nextGroups.find((g) => g.carrierId === opts.carrierId) : null) ??
          nextGroups[0] ??
          null;
        const fallbackTotal = resolvedGroup?.parcelCount ?? resolvedGroup?.shipments.length ?? 0;

        setPagination(
          pendingRes.pagination ?? {
            page: targetPage,
            limit: 50,
            total: fallbackTotal,
            totalPages: fallbackTotal > 0 ? 1 : 0,
          },
        );
        setMatchingShipmentIds(pendingRes.matchingShipmentIds ?? []);

        setSelectedCarrierId((prev) => {
          if (opts?.carrierId && nextGroups.some((g) => g.carrierId === opts.carrierId)) {
            return opts.carrierId;
          }
          if (prev && nextGroups.some((g) => g.carrierId === prev)) return prev;
          return nextGroups[0]?.carrierId ?? '';
        });

        if (!opts?.preserveSelection) {
          setSelectedShipmentIds([]);
        }
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Failed to load handover queue.');
      } finally {
        setIsLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const activeGroup = groups.find((g) => g.carrierId === selectedCarrierId) ?? null;

  function handleCarrierChange(nextCarrierId: string) {
    if (nextCarrierId === selectedCarrierId) return;
    setScanPickFeedback(null);
    if (pagination.totalPages > 1 || !groups.some((g) => g.carrierId === nextCarrierId)) {
      setSelectedCarrierId(nextCarrierId);
      setSelectedShipmentIds([]);
      void loadData({
        carrierId: nextCarrierId,
        page: 1,
        from: fromDatetime,
        to: toDatetime,
        paymentMode: paymentFilter,
        search: searchTerm,
      });
      return;
    }
    setSelectedCarrierId(nextCarrierId);
    setSelectedShipmentIds([]);
  }

  function applyTimePreset(preset: '2h' | 'today' | '24h' | 'all') {
    const now = new Date();
    if (preset === 'all') {
      setFromDatetime('');
      setToDatetime('');
      void loadData({
        carrierId: selectedCarrierId || undefined,
        page: 1,
        from: '',
        to: '',
        paymentMode: paymentFilter,
        search: searchTerm,
      });
      return;
    }
    let start: Date;
    if (preset === '2h') {
      start = new Date(now.getTime() - 2 * 60 * 60 * 1000);
    } else if (preset === '24h') {
      start = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    } else {
      start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
    }
    const nextFrom = toLocalDateTimeValue(start);
    const nextTo = toLocalDateTimeValue(now);
    setFromDatetime(nextFrom);
    setToDatetime(nextTo);
    void loadData({
      carrierId: selectedCarrierId || undefined,
      page: 1,
      from: nextFrom,
      to: nextTo,
      paymentMode: paymentFilter,
      search: searchTerm,
    });
  }

  function handleFilterSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void loadData({
      carrierId: selectedCarrierId || undefined,
      page: 1,
      from: fromDatetime,
      to: toDatetime,
      paymentMode: paymentFilter,
      search: searchTerm,
    });
  }

  function handlePageChange(nextPage: number) {
    if (!activeGroup) return;
    if (nextPage < 1 || (pagination.totalPages > 0 && nextPage > pagination.totalPages)) return;
    setScanPickFeedback(null);
    void loadData({
      carrierId: activeGroup.carrierId,
      page: nextPage,
      preserveSelection: true,
      from: fromDatetime,
      to: toDatetime,
      paymentMode: paymentFilter,
      search: searchTerm,
    });
  }

  function handleScanToPick(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const code = scanPickInput.trim().toLowerCase();
    if (!code || !activeGroup) return;

    const match = activeGroup.shipments.find(
      (s) =>
        s.awbNumber?.toLowerCase() === code || s.orderNumber.toLowerCase() === code,
    );

    if (!match) {
      setScanPickFeedback(`Parcel "${scanPickInput.trim()}" is not in the ${activeGroup.carrierName} queue.`);
      return;
    }

    setSelectedShipmentIds((prev) => (prev.includes(match.id) ? prev : [...prev, match.id]));
    setScanPickFeedback(`Picked ${match.awbNumber ?? match.orderNumber}`);
    setScanPickInput('');
  }

  async function handleSaveInlineBin(shipmentId: string) {
    const trimmed = editingBinVal.trim();
    if (!trimmed) return;
    setActionError(null);
    setSavingBinId(shipmentId);
    try {
      const res = await updateHubShipmentBinApi(shipmentId, { hubBinLocation: trimmed });
      setGroups((prev) =>
        prev.map((g) => ({
          ...g,
          shipments: g.shipments.map((s) =>
            s.id === shipmentId ? { ...s, hubBinLocation: res.shipment.hubBinLocation } : s,
          ),
        })),
      );
      setEditingBinId(null);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Unable to update staging bin.');
    } finally {
      setSavingBinId(null);
    }
  }

  function toggleShipment(id: string) {
    setSelectedShipmentIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }

  function toggleSelectAll() {
    if (!activeGroup) return;
    const pageIds = activeGroup.shipments.map((s) => s.id);
    const everyPageSelected =
      pageIds.length > 0 && pageIds.every((id) => selectedShipmentIds.includes(id));
    if (everyPageSelected) {
      const pageSet = new Set(pageIds);
      setSelectedShipmentIds((prev) => prev.filter((id) => !pageSet.has(id)));
    } else {
      setSelectedShipmentIds((prev) => Array.from(new Set([...prev, ...pageIds])));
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
      await loadData({
        carrierId: activeGroup.carrierId,
        page: 1,
        from: fromDatetime,
        to: toDatetime,
        paymentMode: paymentFilter,
        search: searchTerm,
      });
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

  const pageShipmentIds = activeGroup ? activeGroup.shipments.map((s) => s.id) : [];
  const allSelected =
    pageShipmentIds.length > 0 &&
    pageShipmentIds.every((id) => selectedShipmentIds.includes(id));
  const allMatchingIds =
    matchingShipmentIds.length > 0 ? matchingShipmentIds : pageShipmentIds;
  const totalMatchingCount =
    pagination.total > 0
      ? pagination.total
      : (activeGroup?.parcelCount ?? pageShipmentIds.length);
  const allMatchingSelected =
    allMatchingIds.length > 0 &&
    allMatchingIds.every((id) => selectedShipmentIds.includes(id));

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

      {/* Carrier Queue Summary Cards */}
      {carrierSummary.length > 0 && (
        <section aria-label="Carrier queue summary cards" className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Carrier Dispatch Queues
            </h2>
          </div>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
            {carrierSummary.map((cs) => {
              const isSelected = cs.carrierId === selectedCarrierId;
              return (
                <button
                  key={cs.carrierId}
                  type="button"
                  onClick={() => handleCarrierChange(cs.carrierId)}
                  aria-pressed={isSelected}
                  className={`rounded-lg border p-3 text-left transition-colors ${
                    isSelected
                      ? 'border-primary bg-primary/5 shadow-sm'
                      : 'border-border bg-surface hover:bg-surface-muted/60'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="truncate text-xs font-semibold text-foreground">
                      {cs.carrierName}
                    </span>
                    <Badge variant={isSelected ? 'default' : 'secondary'}>
                      {cs.parcelCount}
                    </Badge>
                  </div>
                  <p className="mt-1 font-mono text-[11px] text-muted-foreground">
                    {cs.totalWeightKg} kg total
                  </p>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Pending Consolidation Section */}
      <section aria-label="Pending carrier handover parcels" className="space-y-3">
        <div className="space-y-3 rounded-lg border border-border bg-surface p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-foreground">
                Carrier Consolidation Queue (RECEIVED_AT_HUB)
              </h2>
              <p className="text-xs text-muted-foreground">
                Filter by time window or carrier, scan-to-pick parcels, edit staging bins, and
                generate an A4 Handover Manifest PDF.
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
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  void loadData({
                    carrierId: selectedCarrierId || undefined,
                    page: pagination.page,
                    preserveSelection: true,
                    from: fromDatetime,
                    to: toDatetime,
                    paymentMode: paymentFilter,
                    search: searchTerm,
                  })
                }
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Refresh
              </Button>
            </div>
          </div>

          {/* Quick Time Presets + Datetime & Payment Filter Bar */}
          <form onSubmit={handleFilterSubmit} className="space-y-2 border-t border-border pt-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-medium text-muted-foreground">Quick Windows:</span>
              <Button type="button" size="sm" variant="outline" onClick={() => applyTimePreset('2h')}>
                Last 2 Hours
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => applyTimePreset('today')}>
                Today
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => applyTimePreset('24h')}>
                Last 24h
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => applyTimePreset('all')}>
                All Ready
              </Button>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
              <div>
                <label htmlFor="manifest-from" className="block text-[11px] font-medium text-muted-foreground">
                  From Date/Time
                </label>
                <Input
                  id="manifest-from"
                  type="datetime-local"
                  value={fromDatetime}
                  onChange={(e) => setFromDatetime(e.target.value)}
                  className="mt-1 h-8 text-xs font-mono"
                />
              </div>
              <div>
                <label htmlFor="manifest-to" className="block text-[11px] font-medium text-muted-foreground">
                  To Date/Time
                </label>
                <Input
                  id="manifest-to"
                  type="datetime-local"
                  value={toDatetime}
                  onChange={(e) => setToDatetime(e.target.value)}
                  className="mt-1 h-8 text-xs font-mono"
                />
              </div>
              <div>
                <label htmlFor="manifest-payment" className="block text-[11px] font-medium text-muted-foreground">
                  Payment Mode
                </label>
                <Select
                  id="manifest-payment"
                  value={paymentFilter}
                  onChange={(e) => setPaymentFilter(e.target.value as PaymentMode | '')}
                  className="mt-1 h-8 text-xs"
                >
                  <option value="">All Modes</option>
                  <option value="PREPAID">PREPAID</option>
                  <option value="COD">COD</option>
                </Select>
              </div>
              <div>
                <label htmlFor="manifest-search" className="block text-[11px] font-medium text-muted-foreground">
                  Search AWB / Pin / Bin
                </label>
                <Input
                  id="manifest-search"
                  type="search"
                  placeholder="AWB, Pin, BAY-..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="mt-1 h-8 text-xs"
                />
              </div>
              <div className="flex items-end">
                <Button type="submit" size="sm" className="w-full">
                  Apply Window Filter
                </Button>
              </div>
            </div>
          </form>
        </div>

        {!activeGroup ? (
          <div className="rounded-lg border border-border bg-surface p-8 text-center">
            <Package className="mx-auto h-8 w-8 text-muted-foreground" aria-hidden="true" />
            <p className="mt-2 text-sm font-medium text-foreground">No parcels awaiting handover</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Scan parcels inward or widen your date/time window to view staged parcels.
            </p>
          </div>
        ) : (
          <div className="rounded-lg border border-border bg-surface">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground">
                  <input
                    type="checkbox"
                    aria-label={`Select All ${activeGroup.carrierName} on this page`}
                    checked={allSelected}
                    onChange={toggleSelectAll}
                    className="h-4 w-4 rounded border-border"
                  />
                  {pagination.totalPages > 1
                    ? `Select Page (${activeGroup.shipments.length})`
                    : `Select All ${activeGroup.carrierName} (${activeGroup.shipments.length})`}
                </label>

                {allMatchingIds.length > pageShipmentIds.length && !allMatchingSelected && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => setSelectedShipmentIds(allMatchingIds)}
                  >
                    Select All Matching ({allMatchingIds.length})
                  </Button>
                )}

                <form onSubmit={handleScanToPick} className="flex items-center gap-1.5">
                  <div className="relative">
                    <ScanBarcode
                      className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <Input
                      aria-label="Scan-to-Pick AWB barcode"
                      placeholder="Scan-to-Pick AWB..."
                      value={scanPickInput}
                      onChange={(e) => setScanPickInput(e.target.value)}
                      className="h-8 w-44 pl-7 font-mono text-xs"
                    />
                  </div>
                  <Button type="submit" size="sm" variant="outline">
                    Pick
                  </Button>
                  {scanPickFeedback && (
                    <span className="text-[11px] text-primary">{scanPickFeedback}</span>
                  )}
                </form>
              </div>

              <Button
                size="sm"
                disabled={selectedShipmentIds.length === 0 || isCreating}
                onClick={() => void handleGenerateManifest()}
              >
                <ClipboardCheck className="h-3.5 w-3.5" aria-hidden="true" />
                {isCreating
                  ? 'Generating Manifest...'
                  : `Generate Bulk Manifest & Hand Over (${selectedShipmentIds.length})`}
              </Button>
            </div>

            {selectedShipmentIds.length > 0 &&
              (pagination.totalPages > 1 || allMatchingIds.length > pageShipmentIds.length) && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-primary/5 px-4 py-2 text-xs">
                  <span className="font-medium text-foreground">
                    {allMatchingSelected && pagination.totalPages > 1
                      ? `All ${selectedShipmentIds.length} matching ${activeGroup.carrierName} parcels selected across ${pagination.totalPages} pages`
                      : `${selectedShipmentIds.length} of ${totalMatchingCount} ${activeGroup.carrierName} parcels selected`}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setSelectedShipmentIds([])}
                  >
                    Clear selection
                  </Button>
                </div>
              )}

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
                      {s.actualHubWeightKg ?? s.chargeableWeightKg} kg • {s.paymentMode} • Bin{' '}
                      {s.hubBinLocation ?? `BAY-${s.carrierCode}`}
                    </p>
                    <div className="flex flex-wrap gap-1">
                      {s.isCritical && <Badge variant="destructive">CRITICAL</Badge>}
                      {s.isFragile && <Badge variant="warning">FRAGILE</Badge>}
                      {s.insuranceOpted && <Badge variant="success">FOV</Badge>}
                      {s.tamperEvidentSealNo && (
                        <Badge variant="outline">Seal: {s.tamperEvidentSealNo}</Badge>
                      )}
                    </div>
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
                    <TableHead>Bin / Rack</TableHead>
                    <TableHead>Handling / Seal</TableHead>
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
                      <TableCell className="text-xs">
                        {editingBinId === s.id ? (
                          <div className="flex items-center gap-1">
                            <Input
                              aria-label="Edit bin location"
                              value={editingBinVal}
                              onChange={(e) => setEditingBinVal(e.target.value)}
                              className="h-7 w-24 font-mono text-xs"
                            />
                            <Button
                              type="button"
                              size="sm"
                              disabled={savingBinId === s.id}
                              onClick={() => void handleSaveInlineBin(s.id)}
                            >
                              <Check className="h-3 w-3" aria-hidden="true" />
                            </Button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingBinId(s.id);
                              setEditingBinVal(s.hubBinLocation ?? `BAY-${s.carrierCode}`);
                            }}
                            className="inline-flex items-center gap-1 rounded border border-border px-2 py-0.5 font-mono text-[11px] text-foreground hover:bg-surface-muted"
                          >
                            <span>{s.hubBinLocation ?? `BAY-${s.carrierCode}`}</span>
                            <Edit3 className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
                          </button>
                        )}
                      </TableCell>
                      <TableCell className="text-xs">
                        <div className="flex flex-wrap gap-1">
                          {s.isCritical && <Badge variant="destructive">CRITICAL</Badge>}
                          {s.isFragile && <Badge variant="warning">FRAGILE</Badge>}
                          {s.insuranceOpted && <Badge variant="success">FOV</Badge>}
                          {s.tamperEvidentSealNo && (
                            <Badge variant="outline">Seal: {s.tamperEvidentSealNo}</Badge>
                          )}
                          {!s.isCritical &&
                            !s.isFragile &&
                            !s.insuranceOpted &&
                            !s.tamperEvidentSealNo && (
                              <span className="text-muted-foreground">STD</span>
                            )}
                        </div>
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

            {pagination.totalPages > 1 && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3 text-xs">
                <span className="text-muted-foreground">
                  Showing {(pagination.page - 1) * pagination.limit + 1}–
                  {Math.min(
                    pagination.total,
                    (pagination.page - 1) * pagination.limit + activeGroup.shipments.length,
                  )}{' '}
                  of {pagination.total} parcels (Page {pagination.page} of {pagination.totalPages})
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={pagination.page <= 1}
                    onClick={() => handlePageChange(pagination.page - 1)}
                  >
                    Previous
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={pagination.page >= pagination.totalPages}
                    onClick={() => handlePageChange(pagination.page + 1)}
                  >
                    Next
                  </Button>
                </div>
              </div>
            )}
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
