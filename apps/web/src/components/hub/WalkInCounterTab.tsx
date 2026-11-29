'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Ban,
  Calculator,
  CheckCircle2,
  CreditCard,
  Download,
  ExternalLink,
  FileText,
  IndianRupee,
  Plane,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Store,
  Truck,
} from 'lucide-react';
import {
  COUNTER_PAYMENT_MODES,
  SHIPMENT_TYPES,
  type AdminShipmentWindow,
  type CounterPaymentMode,
  type HubCounterBookingsResponseDto,
  type IneligibleCarrierDto,
  type RateComparisonOptionDto,
  type ServiceType,
  type ShipmentDto,
  type ShipmentType,
  type WalkInCounterBookingResponseDto,
} from '@mca/shared';
import {
  DEFAULT_SHIPMENT_REQUIREMENTS,
  getRateExtraSurchargesTotal,
  IneligibleCarriersSeparator,
  ShipmentRequirementsControls,
  type ShipmentRequirementsState,
} from '@/components/portal/RateCapabilitiesShared';
import {
  ApiError,
  cancelHubCounterBooking,
  compareRates,
  createHubCounterBooking,
  downloadShipmentInvoiceBlob,
  downloadShipmentLabelBlob,
  fetchHubCounterBookings,
} from '@/lib/api';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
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

const PINCODE_REGEX = /^\d{6}$/;
const PHONE_REGEX = /^[6-9]\d{9}$/;
const EWAY_BILL_REGEX = /^\d{12}$/;

const DEFAULT_SENDER_LINE1 = 'Kota Hub Counter, Vigyan Nagar';
const DEFAULT_SENDER_CITY = 'Kota';
const DEFAULT_SENDER_STATE = 'Rajasthan';
const DEFAULT_SENDER_PINCODE = '324005';

const WINDOW_LABELS: Record<AdminShipmentWindow, string> = {
  today: 'Today',
  '7d': '7D',
  '30d': '30D',
  all: 'All Time',
};

const CANCELLABLE_COUNTER_STATUSES = new Set([
  'BOOKED',
  'LABEL_GENERATED',
  'RECEIVED_AT_HUB',
]);

function makeIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `counter-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function WalkInCounterTab() {
  // Step 1: Quote form & filter/sort state
  const [destPincode, setDestPincode] = useState('302001');
  const [actualWeightKg, setActualWeightKg] = useState('1.0');
  const [lengthCm, setLengthCm] = useState('');
  const [widthCm, setWidthCm] = useState('');
  const [heightCm, setHeightCm] = useState('');
  const [shipmentType, setShipmentType] = useState<ShipmentType>('PARCEL');
  const [declaredValueInr, setDeclaredValueInr] = useState('1500');
  const [requirements, setRequirements] = useState<ShipmentRequirementsState>(
    DEFAULT_SHIPMENT_REQUIREMENTS,
  );
  const [ineligibleCarriers, setIneligibleCarriers] = useState<IneligibleCarrierDto[]>([]);
  const [tamperEvidentSealNo, setTamperEvidentSealNo] = useState('');

  const [carrierSearch, setCarrierSearch] = useState('');
  const [serviceFilter, setServiceFilter] = useState<'ALL' | ServiceType>('ALL');
  const [sortBy, setSortBy] = useState<'PRICE_ASC' | 'PRICE_DESC' | 'FASTEST'>('PRICE_ASC');
  const [topPicksOnly, setTopPicksOnly] = useState(false);

  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [isQuoting, setIsQuoting] = useState(false);
  const [options, setOptions] = useState<RateComparisonOptionDto[]>([]);
  const [selectedOption, setSelectedOption] = useState<RateComparisonOptionDto | null>(null);

  // Step 2: Walk-in customer & payment form
  const [senderName, setSenderName] = useState('');
  const [senderPhone, setSenderPhone] = useState('');
  const [senderLine1, setSenderLine1] = useState(DEFAULT_SENDER_LINE1);
  const [senderCity, setSenderCity] = useState(DEFAULT_SENDER_CITY);
  const [senderState, setSenderState] = useState(DEFAULT_SENDER_STATE);
  const [senderPincode, setSenderPincode] = useState(DEFAULT_SENDER_PINCODE);

  const [receiverName, setReceiverName] = useState('');
  const [receiverPhone, setReceiverPhone] = useState('');
  const [receiverLine1, setReceiverLine1] = useState('');
  const [receiverCity, setReceiverCity] = useState('');
  const [receiverState, setReceiverState] = useState('');
  const [ewayBillNumber, setEwayBillNumber] = useState('');

  const [counterPaymentMode, setCounterPaymentMode] = useState<CounterPaymentMode>('CASH');
  const [counterPaymentRef, setCounterPaymentRef] = useState('');
  const [bookError, setBookError] = useState<string | null>(null);
  const [isBooking, setIsBooking] = useState(false);
  const idempotencyKeyRef = useRef<string>(makeIdempotencyKey());

  // Step 3: Instant Counter Receipt
  const [receipt, setReceipt] = useState<WalkInCounterBookingResponseDto | null>(null);
  const receiptRef = useRef<HTMLElement | null>(null);
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  // Shift collection & recent walk-in bookings
  const [shiftWindow, setShiftWindow] = useState<AdminShipmentWindow>('today');
  const [paymentFilter, setPaymentFilter] = useState<CounterPaymentMode | ''>('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'CANCELLED'>('ALL');
  const [bookingsSearchDraft, setBookingsSearchDraft] = useState('');
  const [bookingsSearch, setBookingsSearch] = useState('');
  const [shiftData, setShiftData] = useState<HubCounterBookingsResponseDto | null>(null);
  const [isShiftLoading, setIsShiftLoading] = useState(true);
  const [shiftError, setShiftError] = useState<string | null>(null);

  // Cancellation dialog state
  const [cancelTarget, setCancelTarget] = useState<ShipmentDto | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [isCancelling, setIsCancelling] = useState(false);

  const loadShiftBookings = useCallback(
    async (
      win: AdminShipmentWindow,
      payMode: CounterPaymentMode | '',
      st: 'ALL' | 'ACTIVE' | 'CANCELLED',
      search: string,
    ) => {
      setIsShiftLoading(true);
      setShiftError(null);
      try {
        const res = await fetchHubCounterBookings({
          window: win,
          paymentMode: payMode,
          status: st,
          search: search.trim() || undefined,
          page: 1,
          limit: 20,
        });
        setShiftData(res);
      } catch (err) {
        setShiftError(
          err instanceof ApiError ? err.message : 'Unable to load walk-in counter shift ledger.',
        );
      } finally {
        setIsShiftLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    void loadShiftBookings('today', '', 'ALL', '');
  }, [loadShiftBookings]);

  const hasQuoteFilters =
    carrierSearch.trim() !== '' ||
    serviceFilter !== 'ALL' ||
    topPicksOnly ||
    sortBy !== 'PRICE_ASC';

  const filteredOptions = useMemo(() => {
    const q = carrierSearch.trim().toLowerCase();
    const filtered = options.filter((o) => {
      if (q && !o.carrierName.toLowerCase().includes(q) && !o.carrierCode.toLowerCase().includes(q)) {
        return false;
      }
      if (serviceFilter !== 'ALL' && o.serviceType !== serviceFilter) {
        return false;
      }
      if (topPicksOnly && o.tags.length === 0) {
        return false;
      }
      return true;
    });

    return [...filtered].sort((a, b) => {
      if (sortBy === 'PRICE_DESC') {
        return b.finalPriceInr - a.finalPriceInr || a.eddMaxDays - b.eddMaxDays;
      }
      if (sortBy === 'FASTEST') {
        return (
          a.eddMinDays - b.eddMinDays ||
          a.eddMaxDays - b.eddMaxDays ||
          a.finalPriceInr - b.finalPriceInr
        );
      }
      return a.finalPriceInr - b.finalPriceInr || a.eddMaxDays - b.eddMaxDays;
    });
  }, [options, carrierSearch, serviceFilter, topPicksOnly, sortBy]);

  function resetQuoteFilters() {
    setCarrierSearch('');
    setServiceFilter('ALL');
    setSortBy('PRICE_ASC');
    setTopPicksOnly(false);
  }

  function resetCustomerAndPaymentForm() {
    setOptions([]);
    setIneligibleCarriers([]);
    setQuoteError(null);
    resetQuoteFilters();
    setDestPincode('');
    setActualWeightKg('1.0');
    setShipmentType('PARCEL');
    setDeclaredValueInr('1500');
    setLengthCm('');
    setWidthCm('');
    setHeightCm('');
    setRequirements(DEFAULT_SHIPMENT_REQUIREMENTS);
    setTamperEvidentSealNo('');
    setSenderName('');
    setSenderPhone('');
    setSenderLine1(DEFAULT_SENDER_LINE1);
    setSenderCity(DEFAULT_SENDER_CITY);
    setSenderState(DEFAULT_SENDER_STATE);
    setSenderPincode(DEFAULT_SENDER_PINCODE);
    setReceiverName('');
    setReceiverPhone('');
    setReceiverLine1('');
    setReceiverCity('');
    setReceiverState('');
    setEwayBillNumber('');
    setCounterPaymentMode('CASH');
    setCounterPaymentRef('');
    setSelectedOption(null);
    idempotencyKeyRef.current = makeIdempotencyKey();
  }

  async function handleCompareRetailRates(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setQuoteError(null);
    setBookError(null);

    const origin = senderPincode.trim() || DEFAULT_SENDER_PINCODE;
    const dest = destPincode.trim();
    if (!PINCODE_REGEX.test(origin) || !PINCODE_REGEX.test(dest)) {
      setQuoteError('Origin and destination pincodes must be 6 digits.');
      return;
    }

    const weight = Number(actualWeightKg);
    const declared = Number(declaredValueInr);
    if (!Number.isFinite(weight) || weight <= 0) {
      setQuoteError('Actual weight must be greater than 0 kg.');
      return;
    }
    if (!Number.isFinite(declared) || declared <= 0) {
      setQuoteError('Declared value must be greater than ₹0.');
      return;
    }

    const dims = [lengthCm.trim(), widthCm.trim(), heightCm.trim()];
    const filledDims = dims.filter(Boolean).length;
    if (filledDims > 0 && filledDims < 3) {
      setQuoteError('Enter all 3 dimensions (L, W, H) or leave all blank.');
      return;
    }

    setIsQuoting(true);
    try {
      const pieces = Math.max(1, Math.floor(Number(requirements.pieceCount) || 1));
      const res = await compareRates({
        originPincode: origin,
        destinationPincode: dest,
        weightKg: weight,
        ...(filledDims === 3
          ? { lengthCm: Number(lengthCm), widthCm: Number(widthCm), heightCm: Number(heightCm) }
          : {}),
        paymentMode: 'PREPAID',
        declaredValueInr: declared,
        shipmentType,
        pieceCount: pieces,
        isFragile: requirements.isFragile,
        isCritical: requirements.isCritical,
        isOdaPincode: requirements.isOdaPincode,
        deliveryVerificationMode: requirements.deliveryVerificationMode,
        insuranceOpted: requirements.insuranceOpted,
      });
      setOptions(res.options);
      setIneligibleCarriers(res.ineligibleCarriers ?? []);
      setSelectedOption(res.options[0] ?? null);
      idempotencyKeyRef.current = makeIdempotencyKey();
      setReceipt(null);
    } catch (err) {
      setQuoteError(err instanceof ApiError ? err.message : 'Unable to compare retail rates.');
    } finally {
      setIsQuoting(false);
    }
  }

  async function handleBookCounterShipment(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selectedOption || isBooking) return;
    setBookError(null);
    setBannerMessage(null);

    if (senderName.trim().length < 2 || receiverName.trim().length < 2) {
      setBookError('Sender and receiver contact names are required.');
      return;
    }
    if (!PHONE_REGEX.test(senderPhone.trim()) || !PHONE_REGEX.test(receiverPhone.trim())) {
      setBookError('Sender and receiver phones must be valid 10-digit Indian mobile numbers.');
      return;
    }
    if (senderLine1.trim().length < 3 || receiverLine1.trim().length < 3) {
      setBookError('Sender and receiver address line 1 are required.');
      return;
    }
    if (!receiverCity.trim() || !receiverState.trim()) {
      setBookError('Receiver city and state are required.');
      return;
    }

    const declared = Number(declaredValueInr);
    if (declared > 50000 && !EWAY_BILL_REGEX.test(ewayBillNumber.trim())) {
      setBookError('A valid 12-digit e-Way Bill number is required above ₹50,000.');
      return;
    }
    if (counterPaymentMode !== 'CASH' && counterPaymentRef.trim().length === 0) {
      setBookError(`Payment reference is required for ${counterPaymentMode} collections.`);
      return;
    }

    const dims = [lengthCm.trim(), widthCm.trim(), heightCm.trim()];
    const hasDims = dims.every(Boolean);

    setIsBooking(true);
    try {
      const res = await createHubCounterBooking(
        {
          carrierId: selectedOption.carrierId,
          serviceType: selectedOption.serviceType,
          shipmentType,
          actualWeightKg: Number(actualWeightKg),
          ...(hasDims
            ? {
                lengthCm: Number(lengthCm),
                widthCm: Number(widthCm),
                heightCm: Number(heightCm),
              }
            : {}),
          declaredValueInr: declared,
          ...(ewayBillNumber.trim() ? { ewayBillNumber: ewayBillNumber.trim() } : {}),
          sender: {
            name: senderName.trim(),
            phone: senderPhone.trim(),
            line1: senderLine1.trim(),
            city: senderCity.trim(),
            state: senderState.trim(),
            pincode: senderPincode.trim() || DEFAULT_SENDER_PINCODE,
          },
          receiver: {
            name: receiverName.trim(),
            phone: receiverPhone.trim(),
            line1: receiverLine1.trim(),
            city: receiverCity.trim(),
            state: receiverState.trim(),
            pincode: destPincode.trim(),
          },
          counterPaymentMode,
          ...(counterPaymentRef.trim() ? { counterPaymentRef: counterPaymentRef.trim() } : {}),
          pieceCount: Math.max(1, Math.floor(Number(requirements.pieceCount) || 1)),
          isFragile: requirements.isFragile,
          isCritical: requirements.isCritical,
          isOdaPincode: requirements.isOdaPincode,
          deliveryVerificationMode: requirements.deliveryVerificationMode,
          insuranceOpted: requirements.insuranceOpted,
          ...(requirements.specialHandlingNotes.trim()
            ? { specialHandlingNotes: requirements.specialHandlingNotes.trim() }
            : {}),
          ...(tamperEvidentSealNo.trim()
            ? { tamperEvidentSealNo: tamperEvidentSealNo.trim() }
            : {}),
        },
        idempotencyKeyRef.current,
      );

      setReceipt(res);
      resetCustomerAndPaymentForm();
      await loadShiftBookings(shiftWindow, paymentFilter, statusFilter, bookingsSearch);
      receiptRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    } catch (err) {
      setBookError(
        err instanceof ApiError ? err.message : 'Unable to complete walk-in counter booking.',
      );
    } finally {
      setIsBooking(false);
    }
  }

  async function handleConfirmCancel(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!cancelTarget || isCancelling) return;
    if (cancelReason.trim().length < 3) {
      setCancelError('Please enter a cancellation reason (at least 3 characters).');
      return;
    }

    setCancelError(null);
    setIsCancelling(true);
    try {
      const res = await cancelHubCounterBooking(cancelTarget.id, cancelReason.trim());
      if (receipt?.shipment.id === cancelTarget.id) {
        setReceipt(null);
      }
      setBannerMessage(
        `Cancelled ${res.shipment.orderNumber} (${res.shipment.awbNumber ?? 'no AWB'}) • Refunded ₹${res.refundedInr}.`,
      );
      setCancelTarget(null);
      setCancelReason('');
      await loadShiftBookings(shiftWindow, paymentFilter, statusFilter, bookingsSearch);
    } catch (err) {
      setCancelError(
        err instanceof ApiError ? err.message : 'Unable to cancel walk-in counter booking.',
      );
    } finally {
      setIsCancelling(false);
    }
  }

  async function handlePrintLabel(shipment: ShipmentDto) {
    setDownloadError(null);
    setDownloadingKey(`label-${shipment.id}`);
    try {
      const { blob, filename } = await downloadShipmentLabelBlob(shipment.id);
      triggerDownload(blob, filename);
    } catch (err) {
      setDownloadError(err instanceof ApiError ? err.message : 'Unable to download 4×6 label PDF.');
    } finally {
      setDownloadingKey(null);
    }
  }

  async function handlePrintInvoice(shipment: ShipmentDto) {
    setDownloadError(null);
    setDownloadingKey(`inv-${shipment.id}`);
    try {
      const { blob, filename } = await downloadShipmentInvoiceBlob(shipment.id);
      triggerDownload(blob, filename);
    } catch (err) {
      setDownloadError(
        err instanceof ApiError ? err.message : 'Unable to download GST Tax Invoice PDF.',
      );
    } finally {
      setDownloadingKey(null);
    }
  }

  function handleBookingsSearchSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const nextSearch = bookingsSearchDraft.trim();
    setBookingsSearch(nextSearch);
    void loadShiftBookings(shiftWindow, paymentFilter, statusFilter, nextSearch);
  }

  const requiresEway = Number(declaredValueInr) > 50000;
  const summary = shiftData?.summary;
  const bookings = shiftData?.bookings ?? [];

  return (
    <div className="space-y-6">
      {/* Shift Summary Strip */}
      <section aria-label="Counter shift collection summary" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
              <Store className="h-4 w-4 text-primary" aria-hidden="true" />
              Walk-In Counter (POS) &amp; Shift Drawer
            </h2>
            <p className="text-xs text-muted-foreground">
              Quote Retail tier rates, collect Cash/UPI/Card at Kota Hub, print 4×6 thermal labels +
              GST invoices, and queue directly for carrier handover.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label="Counter shift window"
              className="inline-flex rounded-md border border-border bg-surface p-0.5"
            >
              {(['today', '7d', '30d', 'all'] as const).map((win) => (
                <button
                  key={win}
                  type="button"
                  aria-pressed={shiftWindow === win}
                  onClick={() => {
                    setShiftWindow(win);
                    void loadShiftBookings(win, paymentFilter, statusFilter, bookingsSearch);
                  }}
                  className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                    shiftWindow === win
                      ? 'bg-primary text-primary-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {WINDOW_LABELS[win]}
                </button>
              ))}
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                void loadShiftBookings(shiftWindow, paymentFilter, statusFilter, bookingsSearch)
              }
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Refresh
            </Button>
          </div>
        </div>

        {summary && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            <div className="rounded-lg border border-primary/30 bg-primary/5 p-3">
              <p className="text-xs font-medium text-primary">Total Collected</p>
              <p className="mt-1 font-mono text-lg font-bold text-foreground">
                ₹{summary.totalCollectedInr}
              </p>
              <p className="text-[11px] text-muted-foreground">{summary.totalCount} active</p>
            </div>
            <div className="rounded-lg border border-border bg-surface p-3">
              <p className="text-xs text-muted-foreground">Cash</p>
              <p className="mt-1 font-mono text-base font-bold text-foreground">
                ₹{summary.cashTotalInr}
              </p>
            </div>
            <div className="rounded-lg border border-border bg-surface p-3">
              <p className="text-xs text-muted-foreground">UPI</p>
              <p className="mt-1 font-mono text-base font-bold text-foreground">
                ₹{summary.upiTotalInr}
              </p>
            </div>
            <div className="rounded-lg border border-border bg-surface p-3">
              <p className="text-xs text-muted-foreground">Card</p>
              <p className="mt-1 font-mono text-base font-bold text-foreground">
                ₹{summary.cardTotalInr}
              </p>
            </div>
            <div className="rounded-lg border border-border bg-surface p-3">
              <p className="text-xs text-muted-foreground">Cancelled / Refunded</p>
              <p className="mt-1 font-mono text-base font-bold text-foreground">
                ₹{summary.refundedTotalInr}
              </p>
              <p className="text-[11px] text-muted-foreground">{summary.cancelledCount} cancelled</p>
            </div>
          </div>
        )}
      </section>

      {bannerMessage && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-success-foreground/20 bg-success p-3 text-xs font-medium text-success-foreground"
        >
          <span>{bannerMessage}</span>
          <button
            type="button"
            onClick={() => setBannerMessage(null)}
            className="underline hover:opacity-80"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Pinned Step 3 Receipt Banner (immediately visible after booking) */}
      {receipt && (
        <section
          ref={receiptRef}
          aria-label="Counter booking receipt"
          className="rounded-lg border border-success-foreground/30 bg-success p-4 text-xs text-success-foreground space-y-3"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="space-y-1">
              <p className="flex items-center gap-1.5 text-sm font-semibold">
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                Walk-In Booking Confirmed — Queued for Manifests
              </p>
              <p className="font-mono">
                Order {receipt.shipment.orderNumber} • AWB {receipt.shipment.awbNumber ?? 'Pending'} •
                Collected ₹{receipt.shipment.customerPriceInr} ({receipt.shipment.counterPaymentMode}
                {receipt.shipment.counterPaymentRef ? ` / ${receipt.shipment.counterPaymentRef}` : ''})
              </p>
              {receipt.invoice && (
                <p className="font-mono">
                  GST Invoice: {receipt.invoice.invoiceNumber} (SAC {receipt.invoice.sacCode})
                </p>
              )}
            </div>
            <Badge variant="success">{receipt.shipment.canonicalStatus}</Badge>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={downloadingKey !== null}
              onClick={() => void handlePrintLabel(receipt.shipment)}
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              4×6 Label PDF
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={downloadingKey !== null}
              onClick={() => void handlePrintInvoice(receipt.shipment)}
            >
              <FileText className="h-3.5 w-3.5" aria-hidden="true" />
              GST Invoice PDF
            </Button>
            <Link
              href={`/track/${encodeURIComponent(receipt.shipment.awbNumber ?? receipt.shipment.orderNumber)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-8 items-center gap-1 rounded-md border border-border bg-surface px-2.5 text-xs font-medium text-foreground hover:bg-surface-muted"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              Open Tracking
            </Link>
          </div>
        </section>
      )}

      {/* Step 1: Retail Rate Comparison */}
      <section className="rounded-lg border border-border bg-surface p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <Calculator className="h-4 w-4 text-primary" aria-hidden="true" />
            Step 1 — Compare Retail Tier Rates
          </h3>
          <Badge variant="default">Retail Counter Tier</Badge>
        </div>

        <form onSubmit={handleCompareRetailRates} className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <div>
            <label htmlFor="counter-dest-pin" className="mb-1 block text-xs font-medium text-foreground">
              Dest Pincode
            </label>
            <Input
              id="counter-dest-pin"
              value={destPincode}
              onChange={(e) => setDestPincode(e.target.value)}
              maxLength={6}
              required
            />
          </div>
          <div>
            <label htmlFor="counter-weight" className="mb-1 block text-xs font-medium text-foreground">
              Actual Weight (kg)
            </label>
            <Input
              id="counter-weight"
              type="number"
              step="0.01"
              min="0.01"
              value={actualWeightKg}
              onChange={(e) => setActualWeightKg(e.target.value)}
              required
            />
          </div>
          <div>
            <label htmlFor="counter-type" className="mb-1 block text-xs font-medium text-foreground">
              Shipment Type
            </label>
            <Select
              id="counter-type"
              value={shipmentType}
              onChange={(e) => setShipmentType(e.target.value as ShipmentType)}
            >
              {SHIPMENT_TYPES.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <label htmlFor="counter-declared" className="mb-1 block text-xs font-medium text-foreground">
              Declared Value (₹)
            </label>
            <Input
              id="counter-declared"
              type="number"
              min="1"
              value={declaredValueInr}
              onChange={(e) => setDeclaredValueInr(e.target.value)}
              required
            />
          </div>
          <div className="grid grid-cols-3 gap-1">
            <div>
              <label htmlFor="counter-len" className="mb-1 block text-[11px] font-medium text-muted-foreground">
                L (cm)
              </label>
              <Input id="counter-len" value={lengthCm} onChange={(e) => setLengthCm(e.target.value)} placeholder="Opt" />
            </div>
            <div>
              <label htmlFor="counter-wid" className="mb-1 block text-[11px] font-medium text-muted-foreground">
                W (cm)
              </label>
              <Input id="counter-wid" value={widthCm} onChange={(e) => setWidthCm(e.target.value)} placeholder="Opt" />
            </div>
            <div>
              <label htmlFor="counter-hgt" className="mb-1 block text-[11px] font-medium text-muted-foreground">
                H (cm)
              </label>
              <Input id="counter-hgt" value={heightCm} onChange={(e) => setHeightCm(e.target.value)} placeholder="Opt" />
            </div>
          </div>
          <div className="flex items-end">
            <Button type="submit" className="w-full" disabled={isQuoting}>
              {isQuoting ? 'Quoting...' : 'Compare Retail Rates'}
            </Button>
          </div>
          <div className="sm:col-span-2 lg:col-span-6">
            <ShipmentRequirementsControls
              idPrefix="counter"
              value={requirements}
              onChange={setRequirements}
            />
          </div>
        </form>

        {quoteError && (
          <div role="alert" className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{quoteError}</span>
          </div>
        )}

        {options.length > 0 && (
          <div className="space-y-3">
            {/* Search, Filter & Sort Toolbar (matches RateCalculatorTab) */}
            <div className="flex flex-col gap-3 rounded-lg border border-border bg-background p-3 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[160px] flex-1 sm:w-52 sm:flex-none">
                  <Search
                    className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <Input
                    type="search"
                    aria-label="Filter counter carriers by name or code"
                    placeholder="Search carrier..."
                    value={carrierSearch}
                    onChange={(e) => setCarrierSearch(e.target.value)}
                    className="pl-8"
                  />
                </div>

                <Select
                  aria-label="Filter counter service type"
                  value={serviceFilter}
                  onChange={(e) => setServiceFilter(e.target.value as 'ALL' | ServiceType)}
                  className="w-auto min-w-[120px]"
                >
                  <option value="ALL">All Services</option>
                  <option value="SURFACE">Surface</option>
                  <option value="AIR">Air</option>
                </Select>

                <Select
                  aria-label="Sort counter quotes"
                  value={sortBy}
                  onChange={(e) =>
                    setSortBy(e.target.value as 'PRICE_ASC' | 'PRICE_DESC' | 'FASTEST')
                  }
                  className="w-auto min-w-[165px]"
                >
                  <option value="PRICE_ASC">Price: Low to High</option>
                  <option value="PRICE_DESC">Price: High to Low</option>
                  <option value="FASTEST">Fastest Delivery</option>
                </Select>

                <Button
                  type="button"
                  variant={topPicksOnly ? 'primary' : 'outline'}
                  size="sm"
                  aria-pressed={topPicksOnly}
                  onClick={() => setTopPicksOnly((prev) => !prev)}
                >
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  Top Picks
                </Button>
              </div>

              <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground lg:justify-end">
                <span>
                  Showing {filteredOptions.length} of {options.length} quotes
                </span>
                {hasQuoteFilters && (
                  <Button type="button" variant="ghost" size="sm" onClick={resetQuoteFilters}>
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    Reset
                  </Button>
                )}
              </div>
            </div>

            {filteredOptions.length === 0 ? (
              <div className="rounded-lg border border-border bg-background p-6 text-center text-xs text-muted-foreground">
                No carrier quotes match your active filters.
              </div>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {filteredOptions.map((opt) => {
                  const isSelected =
                    selectedOption?.carrierId === opt.carrierId &&
                    selectedOption?.serviceType === opt.serviceType;
                  return (
                    <div
                      key={`${opt.carrierId}-${opt.serviceType}`}
                      className={`flex flex-col justify-between rounded-lg border p-3 text-xs transition-colors ${
                        isSelected
                          ? 'border-primary bg-primary/5'
                          : 'border-border bg-background'
                      }`}
                    >
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-foreground">
                            {opt.carrierName} ({opt.carrierCode})
                          </span>
                          <Badge variant="outline">
                            {opt.serviceType === 'AIR' ? (
                              <Plane className="h-3 w-3" aria-hidden="true" />
                            ) : (
                              <Truck className="h-3 w-3" aria-hidden="true" />
                            )}
                            {opt.serviceType}
                          </Badge>
                        </div>
                        <p className="text-muted-foreground">
                          {opt.passThroughEdd} • Chg {opt.chargeableWeightKg} kg
                        </p>
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {opt.tags.map((tag) => (
                            <Badge key={tag} variant="secondary">
                              {tag}
                            </Badge>
                          ))}
                          {opt.effectiveCoverageCapInr !== undefined && (
                            <Badge variant={opt.insuranceFeeInr && opt.insuranceFeeInr > 0 ? 'success' : 'outline'}>
                              {opt.insuranceFeeInr && opt.insuranceFeeInr > 0
                                ? `FOV ₹${opt.effectiveCoverageCapInr.toLocaleString('en-IN')}`
                                : `Cap ₹${opt.effectiveCoverageCapInr.toLocaleString('en-IN')}`}
                            </Badge>
                          )}
                        </div>
                        <p className="text-[11px] text-muted-foreground">
                          Base+Fuel ₹{(opt.baseFreightInr + opt.fuelSurchargeInr).toFixed(2)}
                          {getRateExtraSurchargesTotal(opt) > 0
                            ? ` • Extras ₹${getRateExtraSurchargesTotal(opt).toFixed(2)}`
                            : ''}
                          {(opt.handlingSecurityFeeInr ?? 0) > 0
                            ? ` • Sec ₹${(opt.handlingSecurityFeeInr ?? 0).toFixed(2)}`
                            : ''}
                          {(opt.insuranceFeeInr ?? 0) > 0
                            ? ` • FOV ₹${(opt.insuranceFeeInr ?? 0).toFixed(2)}`
                            : ''}
                        </p>
                      </div>

                      <div className="mt-3 flex items-center justify-between border-t border-border pt-2.5">
                        <div>
                          <p className="font-mono text-base font-bold text-foreground">
                            ₹{opt.finalPriceInr.toFixed(2)}
                          </p>
                          <p className="text-[11px] text-muted-foreground">
                            Incl. GST ₹{opt.gstInr.toFixed(2)}
                          </p>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant={isSelected ? 'primary' : 'outline'}
                          onClick={() => {
                            setSelectedOption(opt);
                            idempotencyKeyRef.current = makeIdempotencyKey();
                          }}
                        >
                          {isSelected ? 'Selected' : 'Select'}
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {ineligibleCarriers.length > 0 && (
          <IneligibleCarriersSeparator ineligibleCarriers={ineligibleCarriers} />
        )}
      </section>

      {/* Step 2: Walk-In Customer & Counter Payment Form */}
      {selectedOption && (
        <section className="rounded-lg border border-border bg-surface p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <CreditCard className="h-4 w-4 text-primary" aria-hidden="true" />
              Step 2 — Walk-In Customer Details &amp; Counter Collection
            </h3>
            <span className="font-mono text-sm font-bold text-primary">
              Collect ₹{selectedOption.finalPriceInr.toFixed(2)} ({selectedOption.carrierName} {selectedOption.serviceType})
            </span>
          </div>

          <form onSubmit={handleBookCounterShipment} className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2.5 rounded-md border border-border p-3">
                <p className="text-xs font-semibold text-foreground">Walk-In Sender (Origin)</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  <div>
                    <label htmlFor="counter-sender-name" className="mb-1 block text-xs text-muted-foreground">
                      Sender Name
                    </label>
                    <Input id="counter-sender-name" value={senderName} onChange={(e) => setSenderName(e.target.value)} required />
                  </div>
                  <div>
                    <label htmlFor="counter-sender-phone" className="mb-1 block text-xs text-muted-foreground">
                      Sender Mobile
                    </label>
                    <Input id="counter-sender-phone" value={senderPhone} onChange={(e) => setSenderPhone(e.target.value)} maxLength={10} required />
                  </div>
                </div>
                <div>
                  <label htmlFor="counter-sender-line1" className="mb-1 block text-xs text-muted-foreground">
                    Sender Address Line 1
                  </label>
                  <Input id="counter-sender-line1" value={senderLine1} onChange={(e) => setSenderLine1(e.target.value)} required />
                </div>
                <div className="grid gap-2 sm:grid-cols-3">
                  <div>
                    <label htmlFor="counter-sender-city" className="mb-1 block text-xs text-muted-foreground">
                      Sender City
                    </label>
                    <Input id="counter-sender-city" value={senderCity} onChange={(e) => setSenderCity(e.target.value)} required />
                  </div>
                  <div>
                    <label htmlFor="counter-sender-state" className="mb-1 block text-xs text-muted-foreground">
                      Sender State
                    </label>
                    <Input id="counter-sender-state" value={senderState} onChange={(e) => setSenderState(e.target.value)} required />
                  </div>
                  <div>
                    <label htmlFor="counter-sender-pin" className="mb-1 block text-xs text-muted-foreground">
                      Origin Pincode
                    </label>
                    <Input id="counter-sender-pin" value={senderPincode} onChange={(e) => setSenderPincode(e.target.value)} maxLength={6} required />
                  </div>
                </div>
              </div>

              <div className="space-y-2.5 rounded-md border border-border p-3">
                <p className="text-xs font-semibold text-foreground">Receiver (Destination: {destPincode})</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  <div>
                    <label htmlFor="counter-recv-name" className="mb-1 block text-xs text-muted-foreground">
                      Receiver Name
                    </label>
                    <Input id="counter-recv-name" value={receiverName} onChange={(e) => setReceiverName(e.target.value)} required />
                  </div>
                  <div>
                    <label htmlFor="counter-recv-phone" className="mb-1 block text-xs text-muted-foreground">
                      Receiver Mobile
                    </label>
                    <Input id="counter-recv-phone" value={receiverPhone} onChange={(e) => setReceiverPhone(e.target.value)} maxLength={10} required />
                  </div>
                </div>
                <div>
                  <label htmlFor="counter-recv-line1" className="mb-1 block text-xs text-muted-foreground">
                    Receiver Address Line 1
                  </label>
                  <Input id="counter-recv-line1" value={receiverLine1} onChange={(e) => setReceiverLine1(e.target.value)} required />
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <div>
                    <label htmlFor="counter-recv-city" className="mb-1 block text-xs text-muted-foreground">
                      Receiver City
                    </label>
                    <Input id="counter-recv-city" value={receiverCity} onChange={(e) => setReceiverCity(e.target.value)} required />
                  </div>
                  <div>
                    <label htmlFor="counter-recv-state" className="mb-1 block text-xs text-muted-foreground">
                      Receiver State
                    </label>
                    <Input id="counter-recv-state" value={receiverState} onChange={(e) => setReceiverState(e.target.value)} required />
                  </div>
                </div>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label htmlFor="counter-pay-mode" className="mb-1 block text-xs font-medium text-foreground">
                  Counter Payment Mode
                </label>
                <Select
                  id="counter-pay-mode"
                  value={counterPaymentMode}
                  onChange={(e) => setCounterPaymentMode(e.target.value as CounterPaymentMode)}
                >
                  <option value="CASH">Cash</option>
                  <option value="UPI">UPI</option>
                  <option value="CARD">Card</option>
                </Select>
              </div>
              <div>
                <label htmlFor="counter-pay-ref" className="mb-1 block text-xs font-medium text-foreground">
                  Payment Reference {counterPaymentMode === 'CASH' ? '(Optional)' : '(Required)'}
                </label>
                <Input
                  id="counter-pay-ref"
                  value={counterPaymentRef}
                  onChange={(e) => setCounterPaymentRef(e.target.value)}
                  placeholder={counterPaymentMode === 'UPI' ? 'UPI UTR / Ref' : 'Slip / Auth code'}
                  required={counterPaymentMode !== 'CASH'}
                />
              </div>
              <div>
                <label htmlFor="counter-seal-no" className="mb-1 block text-xs font-medium text-foreground">
                  Tamper-Evident Seal # (Optional)
                </label>
                <Input
                  id="counter-seal-no"
                  value={tamperEvidentSealNo}
                  onChange={(e) => setTamperEvidentSealNo(e.target.value)}
                  maxLength={80}
                  placeholder="e.g. SEAL-KOTA-0042"
                />
              </div>
              {requiresEway && (
                <div>
                  <label htmlFor="counter-eway" className="mb-1 block text-xs font-medium text-foreground">
                    e-Way Bill # (Required &gt; ₹50,000)
                  </label>
                  <Input
                    id="counter-eway"
                    value={ewayBillNumber}
                    onChange={(e) => setEwayBillNumber(e.target.value)}
                    maxLength={12}
                    placeholder="12-digit numeric"
                    required
                  />
                </div>
              )}
            </div>

            {bookError && (
              <div role="alert" className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
                <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{bookError}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button type="submit" disabled={isBooking}>
                <IndianRupee className="h-3.5 w-3.5" aria-hidden="true" />
                {isBooking ? 'Booking...' : 'Collect Payment & Book'}
              </Button>
            </div>
          </form>
        </section>
      )}

      {downloadError && (
        <div role="alert" className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{downloadError}</span>
        </div>
      )}

      {/* Recent Walk-In Counter Bookings */}
      <section className="rounded-lg border border-border bg-surface">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
          <h3 className="text-sm font-semibold text-foreground">Recent Counter Bookings</h3>
          <div className="flex flex-wrap items-center gap-2">
            <form onSubmit={handleBookingsSearchSubmit} className="flex items-center gap-1.5">
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground"
                  aria-hidden="true"
                />
                <Input
                  aria-label="Search recent counter bookings"
                  placeholder="Order #, AWB, party, ref..."
                  value={bookingsSearchDraft}
                  onChange={(e) => setBookingsSearchDraft(e.target.value)}
                  className="w-44 pl-8 sm:w-52"
                />
              </div>
              <Button type="submit" size="sm" variant="outline">
                Search
              </Button>
            </form>

            <Select
              aria-label="Filter counter bookings by status"
              value={statusFilter}
              onChange={(e) => {
                const next = e.target.value as 'ALL' | 'ACTIVE' | 'CANCELLED';
                setStatusFilter(next);
                void loadShiftBookings(shiftWindow, paymentFilter, next, bookingsSearch);
              }}
              className="w-32"
            >
              <option value="ALL">All Statuses</option>
              <option value="ACTIVE">Active</option>
              <option value="CANCELLED">Cancelled</option>
            </Select>

            <Select
              aria-label="Filter counter bookings by payment mode"
              value={paymentFilter}
              onChange={(e) => {
                const next = e.target.value as CounterPaymentMode | '';
                setPaymentFilter(next);
                void loadShiftBookings(shiftWindow, next, statusFilter, bookingsSearch);
              }}
              className="w-40"
            >
              <option value="">All Payment Modes</option>
              {COUNTER_PAYMENT_MODES.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </Select>
          </div>
        </div>

        {isShiftLoading ? (
          <div className="space-y-3 p-4" role="status" aria-busy="true">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        ) : shiftError ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2 p-4 text-xs text-destructive">
            <span>{shiftError}</span>
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                void loadShiftBookings(shiftWindow, paymentFilter, statusFilter, bookingsSearch)
              }
            >
              Retry
            </Button>
          </div>
        ) : bookings.length === 0 ? (
          <p className="px-4 py-8 text-center text-xs text-muted-foreground">
            No walk-in counter bookings found for this shift window.
          </p>
        ) : (
          <>
            <ul className="divide-y divide-border md:hidden">
              {bookings.map((b) => {
                const isCancelled = b.canonicalStatus === 'CANCELLED';
                const canCancel = CANCELLABLE_COUNTER_STATUSES.has(b.canonicalStatus);
                return (
                  <li key={b.id} className="space-y-2 p-4 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-foreground">{b.orderNumber}</span>
                      <Badge variant={isCancelled ? 'destructive' : 'secondary'}>
                        {b.canonicalStatus}
                      </Badge>
                    </div>
                    <p className="text-muted-foreground">
                      {b.carrierName} • AWB {b.awbNumber ?? 'Pending'} • Dest {b.destJson.pincode}
                    </p>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-foreground">
                        ₹{b.customerPriceInr} ({b.counterPaymentMode ?? 'CASH'})
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {!isCancelled && (
                          <>
                            <Button size="sm" variant="outline" onClick={() => void handlePrintLabel(b)}>
                              Label
                            </Button>
                            <Button size="sm" variant="outline" onClick={() => void handlePrintInvoice(b)}>
                              Invoice
                            </Button>
                          </>
                        )}
                        <Link
                          href={`/track/${encodeURIComponent(b.awbNumber ?? b.orderNumber)}`}
                          className="inline-flex h-8 items-center rounded-md border border-border px-2.5 text-xs font-medium text-foreground hover:bg-surface-muted"
                        >
                          Track
                        </Link>
                        {canCancel && (
                          <Button
                            size="sm"
                            variant="destructive"
                            onClick={() => {
                              setCancelTarget(b);
                              setCancelReason('');
                              setCancelError(null);
                            }}
                          >
                            Cancel
                          </Button>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>

            <div className="hidden md:block">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Order / AWB</TableHead>
                    <TableHead>Carrier / Route</TableHead>
                    <TableHead>Counter Payment</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Collected</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {bookings.map((b) => {
                    const isCancelled = b.canonicalStatus === 'CANCELLED';
                    const canCancel = CANCELLABLE_COUNTER_STATUSES.has(b.canonicalStatus);
                    return (
                      <TableRow key={b.id}>
                        <TableCell className="text-xs">
                          <p className="font-mono font-semibold text-foreground">{b.orderNumber}</p>
                          <p className="font-mono text-[11px] text-muted-foreground">
                            {b.awbNumber ?? '—'}
                          </p>
                        </TableCell>
                        <TableCell className="text-xs">
                          <p className="font-medium text-foreground">
                            {b.carrierName} ({b.serviceType})
                          </p>
                          <p className="text-[11px] text-muted-foreground">
                            {b.originJson.pincode} → {b.destJson.city} ({b.destJson.pincode})
                          </p>
                        </TableCell>
                        <TableCell className="text-xs">
                          <Badge variant="outline">{b.counterPaymentMode ?? 'CASH'}</Badge>
                          {b.counterPaymentRef && (
                            <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                              {b.counterPaymentRef}
                            </p>
                          )}
                        </TableCell>
                        <TableCell>
                          <Badge variant={isCancelled ? 'destructive' : 'secondary'}>
                            {b.canonicalStatus}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right font-mono text-xs font-semibold">
                          ₹{b.customerPriceInr}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex justify-end gap-1.5">
                            {!isCancelled && (
                              <>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={downloadingKey !== null}
                                  onClick={() => void handlePrintLabel(b)}
                                >
                                  Label
                                </Button>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={downloadingKey !== null}
                                  onClick={() => void handlePrintInvoice(b)}
                                >
                                  Invoice
                                </Button>
                              </>
                            )}
                            <Link
                              href={`/track/${encodeURIComponent(b.awbNumber ?? b.orderNumber)}`}
                              className="inline-flex h-8 items-center rounded-md border border-border px-2.5 text-xs font-medium text-foreground hover:bg-surface-muted"
                            >
                              Track
                            </Link>
                            {canCancel && (
                              <Button
                                size="sm"
                                variant="destructive"
                                onClick={() => {
                                  setCancelTarget(b);
                                  setCancelReason('');
                                  setCancelError(null);
                                }}
                              >
                                <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                                Cancel
                              </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </>
        )}
      </section>

      {/* Cancel Counter Booking Confirmation Modal */}
      <Dialog
        open={cancelTarget !== null}
        onClose={() => {
          setCancelTarget(null);
          setCancelError(null);
        }}
        title={cancelTarget ? `Cancel ${cancelTarget.orderNumber}` : 'Cancel Counter Booking'}
        description="Cancels carrier AWB before handover, reverses ledger entries, and logs refund in shift drawer."
      >
        {cancelTarget && (
          <form onSubmit={handleConfirmCancel} className="space-y-4 text-xs">
            <div className="rounded-md border border-border bg-surface-muted p-3">
              <p className="font-mono font-semibold text-foreground">
                {cancelTarget.orderNumber} • AWB {cancelTarget.awbNumber ?? 'Pending'}
              </p>
              <p className="mt-1 text-muted-foreground">
                Counter refund: ₹{cancelTarget.customerPriceInr} ({cancelTarget.counterPaymentMode ?? 'CASH'})
              </p>
            </div>

            <div>
              <label htmlFor="counter-cancel-reason" className="mb-1 block font-medium text-foreground">
                Cancellation Reason
              </label>
              <Input
                id="counter-cancel-reason"
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="e.g., Customer requested cancellation at desk"
                required
              />
            </div>

            {cancelError && (
              <div role="alert" className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-2.5 text-destructive">
                <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{cancelError}</span>
              </div>
            )}

            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setCancelTarget(null)}
              >
                Keep Booking
              </Button>
              <Button type="submit" variant="destructive" size="sm" disabled={isCancelling}>
                {isCancelling ? 'Cancelling...' : 'Confirm Cancellation'}
              </Button>
            </div>
          </form>
        )}
      </Dialog>
    </div>
  );
}
