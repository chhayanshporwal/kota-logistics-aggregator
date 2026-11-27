'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  RefreshCw,
  Upload,
} from 'lucide-react';
import type {
  BulkBookingJobDetailDto,
  BulkBookingJobDto,
  BulkJobStatus,
  BulkRowStatus,
} from '@mca/shared';
import {
  ApiError,
  downloadBulkTemplateCsv,
  fetchBulkBookingJobDetail,
  fetchBulkBookingJobs,
  uploadBulkShipmentsCsv,
} from '@/lib/api';
import { Badge } from '@/components/ui/Badge';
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

export interface BulkCsvUploadDialogProps {
  open: boolean;
  onClose: () => void;
  onBulkComplete?: () => void;
}

function makeBulkKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `bulk-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function jobBadgeVariant(status: BulkJobStatus) {
  if (status === 'COMPLETED') return 'success';
  if (status === 'FAILED') return 'destructive';
  if (status === 'PARTIAL_FAILURE') return 'warning';
  return 'default';
}

function rowBadgeVariant(status: BulkRowStatus) {
  if (status === 'BOOKED') return 'success';
  if (status === 'FAILED') return 'destructive';
  return 'secondary';
}

export function BulkCsvUploadDialog({ open, onClose, onBulkComplete }: BulkCsvUploadDialogProps) {
  const [file, setFile] = useState<File | null>(null);
  const uploadKeyRef = useRef<string>(makeBulkKey());
  const [isUploading, setIsUploading] = useState(false);
  const [isDownloadingTpl, setIsDownloadingTpl] = useState(false);

  const [jobs, setJobs] = useState<BulkBookingJobDto[]>([]);
  const [selectedDetail, setSelectedDetail] = useState<BulkBookingJobDetailDto | null>(null);
  const [isLoadingJobs, setIsLoadingJobs] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const loadJobs = useCallback(async (focusJobId?: string) => {
    setIsLoadingJobs(true);
    setError(null);
    try {
      const res = await fetchBulkBookingJobs(1, 10);
      setJobs(res.jobs);
      const targetId = focusJobId ?? res.jobs[0]?.id;
      if (targetId) {
        const detailRes = await fetchBulkBookingJobDetail(targetId);
        setSelectedDetail(detailRes.job);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load bulk booking jobs.');
    } finally {
      setIsLoadingJobs(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      void loadJobs();
    }
  }, [open, loadJobs]);

  async function handleDownloadTemplate() {
    setError(null);
    setIsDownloadingTpl(true);
    try {
      const { blob, filename } = await downloadBulkTemplateCsv();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to download CSV template.');
    } finally {
      setIsDownloadingTpl(false);
    }
  }

  async function handleUpload(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!file) {
      setError('Select a CSV file before uploading.');
      return;
    }
    setError(null);
    setStatusMessage(null);
    setIsUploading(true);
    try {
      const res = await uploadBulkShipmentsCsv(file, uploadKeyRef.current);
      uploadKeyRef.current = makeBulkKey();
      setFile(null);
      setStatusMessage(
        `Batch ${res.job.filename} queued (${res.job.totalRows} rows, status: ${res.job.status}).`,
      );
      await loadJobs(res.job.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Bulk CSV upload failed.');
    } finally {
      setIsUploading(false);
    }
  }

  async function handleRefreshDetail(jobId: string) {
    setError(null);
    try {
      const [listRes, detailRes] = await Promise.all([
        fetchBulkBookingJobs(1, 10),
        fetchBulkBookingJobDetail(jobId),
      ]);
      setJobs(listRes.jobs);
      setSelectedDetail(detailRes.job);
      if (
        detailRes.job.status === 'COMPLETED' ||
        detailRes.job.status === 'PARTIAL_FAILURE'
      ) {
        onBulkComplete?.();
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to refresh job details.');
    }
  }

  return (
    <Dialog
      open={open}
      onClose={() => !isUploading && onClose()}
      title="Bulk CSV Shipment Booking"
      description="Upload up to 200 shipments via CSV. Each row is validated and billed independently."
      maxWidthClass="max-w-3xl"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-surface-muted p-3">
          <div className="text-xs text-muted-foreground">
            <p className="font-medium text-foreground">Need the column format?</p>
            <p>Download the sample Kota Hub CSV template (includes e-Way Bill &amp; COD columns).</p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isDownloadingTpl}
            onClick={() => void handleDownloadTemplate()}
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            {isDownloadingTpl ? 'Downloading...' : 'Download CSV Template'}
          </Button>
        </div>

        {statusMessage && (
          <div
            role="status"
            className="flex items-center gap-2 rounded-md border border-success-foreground/20 bg-success p-2.5 text-xs font-medium text-success-foreground"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{statusMessage}</span>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-2.5 text-xs text-destructive"
          >
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleUpload} className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <input
            aria-label="Bulk shipments CSV file"
            type="file"
            accept=".csv,text/csv"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              uploadKeyRef.current = makeBulkKey();
            }}
            className="block w-full text-xs text-muted-foreground file:mr-3 file:rounded-md file:border file:border-border file:bg-surface-muted file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-foreground hover:file:bg-surface sm:flex-1"
          />
          <Button type="submit" size="sm" disabled={isUploading}>
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            {isUploading ? 'Queueing...' : 'Upload & Queue Batch'}
          </Button>
        </form>

        <div className="space-y-3 border-t border-border pt-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />
              Bulk Booking Jobs
            </h3>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={isLoadingJobs}
              onClick={() => void loadJobs(selectedDetail?.id)}
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Refresh
            </Button>
          </div>

          {isLoadingJobs && jobs.length === 0 ? (
            <div className="space-y-2" role="status" aria-busy="true">
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          ) : jobs.length === 0 ? (
            <p className="py-4 text-center text-xs text-muted-foreground">
              No bulk booking batches uploaded yet.
            </p>
          ) : (
            <div className="space-y-3">
              <ul className="divide-y divide-border rounded-md border border-border text-xs">
                {jobs.map((j) => (
                  <li key={j.id} className="flex flex-wrap items-center justify-between gap-2 p-2.5">
                    <div>
                      <p className="font-medium text-foreground">{j.filename}</p>
                      <p className="text-[11px] text-muted-foreground">
                        {j.processedRows}/{j.totalRows} processed • {j.successCount} booked •{' '}
                        {j.failureCount} failed
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge variant={jobBadgeVariant(j.status)}>{j.status}</Badge>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => void handleRefreshDetail(j.id)}
                      >
                        Inspect Rows
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>

              {selectedDetail && (
                <div className="rounded-md border border-border">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-muted px-3 py-2 text-xs">
                    <span className="font-semibold text-foreground">
                      Row Results: {selectedDetail.filename}
                    </span>
                    <Badge variant={jobBadgeVariant(selectedDetail.status)}>
                      {selectedDetail.status}
                    </Badge>
                  </div>

                  <ul className="divide-y divide-border md:hidden">
                    {selectedDetail.rows.map((r) => (
                      <li key={r.id} className="space-y-1 p-3 text-xs">
                        <div className="flex items-center justify-between">
                          <span className="font-mono font-semibold">Row #{r.rowIndex}</span>
                          <Badge variant={rowBadgeVariant(r.status)}>{r.status}</Badge>
                        </div>
                        <p className="font-mono text-muted-foreground">
                          {r.awbNumber ?? r.orderNumber ?? '—'}
                        </p>
                        {r.errorMessage && (
                          <p className="text-destructive">{r.errorMessage}</p>
                        )}
                      </li>
                    ))}
                  </ul>

                  <div className="hidden md:block">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Row #</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead>Order / AWB</TableHead>
                          <TableHead>Error</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {selectedDetail.rows.map((r) => (
                          <TableRow key={r.id}>
                            <TableCell className="font-mono text-xs">{r.rowIndex}</TableCell>
                            <TableCell>
                              <Badge variant={rowBadgeVariant(r.status)}>{r.status}</Badge>
                            </TableCell>
                            <TableCell className="font-mono text-xs">
                              {r.awbNumber ?? r.orderNumber ?? '—'}
                            </TableCell>
                            <TableCell className="text-xs text-destructive">
                              {r.errorMessage ?? '—'}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
