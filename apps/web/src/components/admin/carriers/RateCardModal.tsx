'use client';

import { useCallback, useEffect, useState, type DragEvent } from 'react';
import { AlertCircle, CheckCircle2, Download, Upload } from 'lucide-react';
import {
  ApiError,
  fetchCarrierRateCards,
  uploadCarrierRateCardFile,
  type AdminCarrierDto,
  type CsvValidationError,
  type RateCardDto,
} from '@/lib/api';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Skeleton } from '@/components/ui/Skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/Table';

interface RateCardModalProps {
  carrier: AdminCarrierDto | null;
  onClose: () => void;
  onUploaded: (carrierId: string, count: number) => void;
}

const SAMPLE_CSV = [
  'zone,service_type,base_weight_kg,base_rate_inr,addl_slab_rate_inr,fuel_surcharge_pct,edd_min_days,edd_max_days',
  'LOCAL,SURFACE,0.5,35,15,10,1,2',
  'ZONAL,SURFACE,0.5,45,20,10,2,3',
  'METRO,AIR,0.5,75,30,12,2,3',
  'ROI,SURFACE,0.5,60,25,10,4,6',
  'SPECIAL,AIR,0.5,110,45,12,5,7',
].join('\n');

export function RateCardModal({ carrier, onClose, onUploaded }: RateCardModalProps) {
  const [rateCards, setRateCards] = useState<RateCardDto[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [csvErrors, setCsvErrors] = useState<CsvValidationError[]>([]);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const loadSlabs = useCallback(async (carrierId: string) => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const slabs = await fetchCarrierRateCards(carrierId);
      setRateCards(slabs);
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : 'Failed to load rate cards.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (carrier) {
      setUploadError(null);
      setCsvErrors([]);
      setSuccessMsg(null);
      void loadSlabs(carrier.id);
    } else {
      setRateCards([]);
    }
  }, [carrier, loadSlabs]);

  if (!carrier) return null;

  function handleDownloadSample() {
    const blob = new Blob([SAMPLE_CSV], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${carrier!.code.toLowerCase()}-rate-card-sample.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function processFile(file: File) {
    if (!carrier) return;
    setIsUploading(true);
    setUploadError(null);
    setCsvErrors([]);
    setSuccessMsg(null);

    try {
      const result = await uploadCarrierRateCardFile(carrier.id, file);
      setSuccessMsg(`Uploaded ${result.replacedCount} rate-card slabs cleanly.`);
      onUploaded(carrier.id, result.replacedCount);
      await loadSlabs(carrier.id);
    } catch (err) {
      if (err instanceof ApiError) {
        setUploadError(err.message);
        if (err.errors) setCsvErrors(err.errors);
      } else {
        setUploadError('CSV upload failed. Please try again.');
      }
    } finally {
      setIsUploading(false);
    }
  }

  function handleDrop(e: DragEvent<HTMLLabelElement>) {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void processFile(file);
  }

  return (
    <Dialog
      open={Boolean(carrier)}
      onClose={onClose}
      title={`Rate Cards — ${carrier.name} (${carrier.code})`}
      description="Upload fallback CSV slabs (replaces existing slabs atomically on validation pass)."
      maxWidthClass="max-w-3xl"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">
            Required headers: zone, service_type, base_weight_kg, base_rate_inr,
            addl_slab_rate_inr, fuel_surcharge_pct, edd_min_days, edd_max_days
          </span>
          <Button variant="outline" size="sm" onClick={handleDownloadSample}>
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            Download Sample CSV
          </Button>
        </div>

        <label
          htmlFor="rate-card-csv-input"
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          className={
            isDragging
              ? 'flex cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed border-primary bg-primary/5 px-4 py-6 text-center'
              : 'flex cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed border-border bg-surface-muted/40 px-4 py-6 text-center hover:border-primary/60'
          }
        >
          <Upload className="h-6 w-6 text-primary" aria-hidden="true" />
          <span className="mt-2 text-sm font-medium text-foreground">
            {isUploading ? 'Validating & uploading CSV...' : 'Drop CSV file here or click to browse'}
          </span>
          <span className="mt-0.5 text-xs text-muted-foreground">Max size: 2 MB (.csv)</span>
          <input
            id="rate-card-csv-input"
            type="file"
            accept=".csv,text/csv"
            disabled={isUploading}
            className="sr-only"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void processFile(file);
              e.target.value = '';
            }}
          />
        </label>

        {successMsg && (
          <div
            role="status"
            className="flex items-start gap-2 rounded-md border border-success-foreground/20 bg-success p-3 text-xs text-success-foreground"
          >
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{successMsg}</span>
          </div>
        )}

        {uploadError && (
          <div
            role="alert"
            className="space-y-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive"
          >
            <div className="flex items-center gap-2 font-semibold">
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{uploadError}</span>
            </div>
            {csvErrors.length > 0 && (
              <div className="max-h-40 overflow-y-auto rounded border border-destructive/20 bg-surface">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Row</TableHead>
                      <TableHead>Field</TableHead>
                      <TableHead>Error</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {csvErrors.map((err, idx) => (
                      <TableRow key={`${err.row}-${err.field}-${idx}`}>
                        <TableCell className="font-mono text-xs">{err.row}</TableCell>
                        <TableCell className="font-mono text-xs">{err.field}</TableCell>
                        <TableCell className="text-xs text-destructive">{err.message}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </div>
        )}

        <div className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Current Uploaded Slabs ({rateCards.length})
          </h3>

          {isLoading ? (
            <div className="space-y-2" role="status" aria-busy="true" aria-label="Loading slabs">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          ) : loadError ? (
            <div
              role="alert"
              className="flex items-center justify-between rounded-md border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive"
            >
              <span>{loadError}</span>
              <Button variant="outline" size="sm" onClick={() => loadSlabs(carrier.id)}>
                Retry
              </Button>
            </div>
          ) : rateCards.length === 0 ? (
            <div
              role="status"
              className="rounded-md border border-border bg-surface-muted/30 p-6 text-center text-xs text-muted-foreground"
            >
              No fallback rate-card slabs uploaded yet for {carrier.name}.
            </div>
          ) : (
            <div className="max-h-60 overflow-y-auto rounded-md border border-border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Zone</TableHead>
                    <TableHead>Service</TableHead>
                    <TableHead className="text-right">Base Wt</TableHead>
                    <TableHead className="text-right">Base Rate</TableHead>
                    <TableHead className="text-right">Addl Slab</TableHead>
                    <TableHead className="text-right">Fuel %</TableHead>
                    <TableHead className="text-right">EDD (days)</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rateCards.map((slab) => (
                    <TableRow key={slab.id}>
                      <TableCell className="font-mono text-xs">{slab.zone}</TableCell>
                      <TableCell className="text-xs">{slab.serviceType}</TableCell>
                      <TableCell className="text-right font-mono text-xs tabular-nums">
                        {slab.baseWeightKg} kg
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs tabular-nums">
                        ₹{slab.baseRateInr}
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs tabular-nums">
                        ₹{slab.addlSlabRateInr}
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs tabular-nums">
                        {slab.fuelSurchargePct}%
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs tabular-nums">
                        {slab.eddMinDays}–{slab.eddMaxDays}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
