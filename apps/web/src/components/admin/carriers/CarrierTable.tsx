'use client';

import Link from 'next/link';
import { FileSpreadsheet, KeyRound, PackageSearch, Search, SlidersHorizontal } from 'lucide-react';
import { CARRIER_SEGMENTS, type CarrierSegment } from '@mca/shared';
import type { AdminCarrierDto } from '@/lib/api';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Switch } from '@/components/ui/Switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/Table';

export type StatusFilter = 'ALL' | 'ACTIVE' | 'INACTIVE';

interface CarrierTableProps {
  carriers: AdminCarrierDto[];
  searchQuery: string;
  onSearchChange: (value: string) => void;
  segmentFilter: 'ALL' | CarrierSegment;
  onSegmentFilterChange: (value: 'ALL' | CarrierSegment) => void;
  statusFilter: StatusFilter;
  onStatusFilterChange: (value: StatusFilter) => void;
  togglingCarrierId: string | null;
  onToggleActive: (carrier: AdminCarrierDto) => void;
  onEditConfig: (carrier: AdminCarrierDto) => void;
  onOpenRateCards: (carrier: AdminCarrierDto) => void;
}

function formatMarkup(carrier: AdminCarrierDto): string {
  const { markupType, retailMarkup, vendorMarkup } = carrier.config;
  if (markupType === 'PCT') {
    return `${retailMarkup}% / ${vendorMarkup}%`;
  }
  return `₹${retailMarkup} / ₹${vendorMarkup}`;
}

export function CarrierTable({
  carriers,
  searchQuery,
  onSearchChange,
  segmentFilter,
  onSegmentFilterChange,
  statusFilter,
  onStatusFilterChange,
  togglingCarrierId,
  onToggleActive,
  onEditConfig,
  onOpenRateCards,
}: CarrierTableProps) {
  const query = searchQuery.trim().toLowerCase();
  const filtered = carriers.filter((carrier) => {
    const matchesQuery =
      !query ||
      carrier.code.toLowerCase().includes(query) ||
      carrier.name.toLowerCase().includes(query);
    const matchesSegment = segmentFilter === 'ALL' || carrier.segment === segmentFilter;
    const matchesStatus =
      statusFilter === 'ALL' ||
      (statusFilter === 'ACTIVE' && carrier.isActive) ||
      (statusFilter === 'INACTIVE' && !carrier.isActive);
    return matchesQuery && matchesSegment && matchesStatus;
  });

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative w-full sm:max-w-xs">
          <Search
            className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            aria-label="Search carriers by code or name"
            placeholder="Search by code or carrier name..."
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            className="pl-9"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Select
            aria-label="Filter by segment"
            value={segmentFilter}
            onChange={(e) => onSegmentFilterChange(e.target.value as 'ALL' | CarrierSegment)}
            className="w-36"
          >
            <option value="ALL">All Segments</option>
            {CARRIER_SEGMENTS.map((seg) => (
              <option key={seg} value={seg}>
                {seg}
              </option>
            ))}
          </Select>

          <Select
            aria-label="Filter by active status"
            value={statusFilter}
            onChange={(e) => onStatusFilterChange(e.target.value as StatusFilter)}
            className="w-36"
          >
            <option value="ALL">All Statuses</option>
            <option value="ACTIVE">Active Only</option>
            <option value="INACTIVE">Inactive Only</option>
          </Select>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div
          role="status"
          className="rounded-lg border border-border bg-surface px-6 py-12 text-center"
        >
          <p className="text-sm font-medium text-foreground">No carriers match your filters</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Clear your search or segment filter to view all seeded carriers.
          </p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-border bg-surface">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Carrier</TableHead>
                <TableHead>Segment</TableHead>
                <TableHead>Mode</TableHead>
                <TableHead className="text-right">Vol. Div</TableHead>
                <TableHead className="text-right">Min / Slab</TableHead>
                <TableHead className="text-right">Markup</TableHead>
                <TableHead className="text-right">Slabs</TableHead>
                <TableHead>Creds</TableHead>
                <TableHead>Active</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((carrier) => (
                <TableRow key={carrier.id}>
                  <TableCell>
                    <div className="flex flex-col gap-0.5">
                      <div className="flex items-center gap-1.5">
                        <span className="font-medium">{carrier.name}</span>
                        {carrier.isPresetDefault && <Badge variant="warning">Preset</Badge>}
                      </div>
                      <span className="font-mono text-xs text-muted-foreground">
                        {carrier.code}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline">{carrier.segment}</Badge>
                  </TableCell>
                  <TableCell>
                    <Badge variant="secondary">{carrier.integrationMode}</Badge>
                  </TableCell>
                  <TableCell className="text-right font-mono text-xs tabular-nums">
                    {carrier.config.volumetricDivisor}
                  </TableCell>
                  <TableCell className="text-right font-mono text-xs tabular-nums whitespace-nowrap">
                    {carrier.config.minWeightKg} / {carrier.config.weightSlabKg} kg
                  </TableCell>
                  <TableCell className="text-right font-mono text-xs tabular-nums whitespace-nowrap">
                    {formatMarkup(carrier)}
                  </TableCell>
                  <TableCell className="text-right font-mono text-xs tabular-nums">
                    {carrier.rateCardCount}
                  </TableCell>
                  <TableCell>
                    {carrier.hasCredentials ? (
                      <Badge variant="success">
                        <KeyRound className="h-3 w-3" aria-hidden="true" />
                        Configured
                      </Badge>
                    ) : (
                      <Badge variant="outline">Not Set</Badge>
                    )}
                  </TableCell>
                  <TableCell>
                    <Switch
                      checked={carrier.isActive}
                      disabled={togglingCarrierId === carrier.id}
                      onCheckedChange={() => onToggleActive(carrier)}
                      ariaLabel={`Toggle active status for ${carrier.name}`}
                    />
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-1.5">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => onEditConfig(carrier)}
                        aria-label={`Edit config for ${carrier.name}`}
                      >
                        <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                        Config
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => onOpenRateCards(carrier)}
                        aria-label={`Manage rate cards for ${carrier.name}`}
                      >
                        <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />
                        CSV
                      </Button>
                      <Link
                        href={`/admin/shipments?carrierId=${encodeURIComponent(carrier.id)}`}
                        aria-label={`View shipment records for ${carrier.name}`}
                        className="inline-flex h-8 items-center gap-1 rounded-md px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-surface-muted hover:text-foreground"
                      >
                        <PackageSearch className="h-3.5 w-3.5" aria-hidden="true" />
                        Records
                      </Link>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
