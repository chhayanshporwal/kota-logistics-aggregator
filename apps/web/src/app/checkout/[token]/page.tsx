'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  Lock,
  MapPin,
  PackageCheck,
  ShieldCheck,
  Sparkles,
  Truck,
} from 'lucide-react';
import type {
  ConfirmCheckoutResponseDto,
  DeliveryVerificationMode,
  IneligibleCarrierDto,
  PaymentMode,
  PublicCheckoutRateOptionDto,
  PublicCheckoutSessionDto,
} from '@mca/shared';
import {
  ApiError,
  confirmPublicCheckoutSessionApi,
  fetchPublicCheckoutRates,
  fetchPublicCheckoutSession,
} from '@/lib/api';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';

function formatInr(val: number | string): string {
  return Number(val).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export default function HostedCheckoutPage() {
  const params = useParams<{ token?: string | string[] }>();
  const rawToken = params?.token;
  const token = Array.isArray(rawToken) ? rawToken[0] : (rawToken ?? '');

  const [session, setSession] = useState<PublicCheckoutSessionDto | null>(null);
  const [isLoadingSession, setIsLoadingSession] = useState(true);
  const [sessionError, setSessionError] = useState<string | null>(null);

  const [paymentMode, setPaymentMode] = useState<PaymentMode>('PREPAID');
  const [isFragile, setIsFragile] = useState(false);
  const [isCritical, setIsCritical] = useState(false);
  const [isOdaPincode, setIsOdaPincode] = useState(false);
  const [deliveryVerificationMode, setDeliveryVerificationMode] =
    useState<DeliveryVerificationMode>('STANDARD');
  const [insuranceOpted, setInsuranceOpted] = useState(false);

  const [options, setOptions] = useState<PublicCheckoutRateOptionDto[]>([]);
  const [ineligibleCarriers, setIneligibleCarriers] = useState<IneligibleCarrierDto[]>([]);
  const [isLoadingRates, setIsLoadingRates] = useState(false);
  const [ratesError, setRatesError] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState<string>('');

  const [isConfirming, setIsConfirming] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<ConfirmCheckoutResponseDto | null>(null);

  useEffect(() => {
    if (!token) {
      setSessionError('Missing checkout token');
      setIsLoadingSession(false);
      return;
    }

    let cancelled = false;
    setIsLoadingSession(true);
    setSessionError(null);

    void fetchPublicCheckoutSession(token)
      .then((res) => {
        if (cancelled) return;
        const s = res.session;
        setSession(s);
        setIsFragile(s.isFragile);
        setIsCritical(s.isCritical);
        setIsOdaPincode(s.isOdaPincode);
        setDeliveryVerificationMode(s.deliveryVerificationMode);
        setInsuranceOpted(s.insuranceOpted);
        if (s.billingMode === 'VENDOR_WALLET') {
          setPaymentMode('PREPAID');
        } else if (s.billingMode === 'COD_SPLIT' && s.allowCod) {
          setPaymentMode('COD');
        } else {
          setPaymentMode(s.allowPrepaid ? 'PREPAID' : 'COD');
        }
        if (s.status === 'COMPLETED' && s.receipt) {
          setReceipt(s.receipt);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setSessionError(
          err instanceof ApiError ? err.message : 'Unable to load checkout session.',
        );
      })
      .finally(() => {
        if (!cancelled) setIsLoadingSession(false);
      });

    return () => {
      cancelled = true;
    };
  }, [token]);

  const loadRates = useCallback(
    async (
      currentToken: string,
      mode: PaymentMode,
      opts: {
        isFragile: boolean;
        isCritical: boolean;
        isOdaPincode: boolean;
        deliveryVerificationMode: DeliveryVerificationMode;
        insuranceOpted: boolean;
      },
    ) => {
      setIsLoadingRates(true);
      setRatesError(null);
      try {
        const res = await fetchPublicCheckoutRates(currentToken, {
          paymentMode: mode,
          isFragile: opts.isFragile,
          isCritical: opts.isCritical,
          isOdaPincode: opts.isOdaPincode,
          deliveryVerificationMode: opts.deliveryVerificationMode,
          insuranceOpted: opts.insuranceOpted,
        });
        setOptions(res.options);
        setIneligibleCarriers(res.ineligibleCarriers ?? []);
        setSelectedKey((prev) => {
          if (
            prev &&
            res.options.some((o) => `${o.carrierCode}:${o.serviceType}` === prev)
          ) {
            return prev;
          }
          const rec =
            res.options.find((o) => o.tags.includes('RECOMMENDED')) ?? res.options[0];
          return rec ? `${rec.carrierCode}:${rec.serviceType}` : '';
        });
      } catch (err) {
        setRatesError(
          err instanceof ApiError ? err.message : 'Unable to fetch courier delivery quotes.',
        );
        setOptions([]);
      } finally {
        setIsLoadingRates(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (!session || session.status !== 'OPEN' || receipt) return;
    void loadRates(token, paymentMode, {
      isFragile,
      isCritical,
      isOdaPincode,
      deliveryVerificationMode,
      insuranceOpted,
    });
  }, [
    session,
    receipt,
    token,
    paymentMode,
    isFragile,
    isCritical,
    isOdaPincode,
    deliveryVerificationMode,
    insuranceOpted,
    loadRates,
  ]);

  const selectedOption =
    options.find((o) => `${o.carrierCode}:${o.serviceType}` === selectedKey) ?? null;

  async function handleConfirm() {
    if (!session || !selectedOption) return;
    setConfirmError(null);
    setIsConfirming(true);
    try {
      const confirmed = await confirmPublicCheckoutSessionApi(token, {
        carrierCode: selectedOption.carrierCode,
        serviceType: selectedOption.serviceType,
        ...(session.billingMode === 'VENDOR_WALLET' ? {} : { paymentMode }),
        ...(session.allowCustomerOptionChanges
          ? {
              isFragile,
              isCritical,
              isOdaPincode,
              deliveryVerificationMode,
              insuranceOpted,
            }
          : {}),
      });
      setReceipt(confirmed);
    } catch (err) {
      setConfirmError(
        err instanceof ApiError ? err.message : 'Failed to confirm delivery booking.',
      );
    } finally {
      setIsConfirming(false);
    }
  }

  if (isLoadingSession) {
    return (
      <main className="mx-auto max-w-3xl space-y-4 px-4 py-8" role="status" aria-busy="true">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-64 w-full" />
      </main>
    );
  }

  if (sessionError || !session) {
    return (
      <main className="mx-auto flex min-h-[70vh] max-w-xl items-center justify-center px-4 py-10">
        <div
          role="alert"
          className="w-full rounded-lg border border-destructive/30 bg-surface p-6 text-center shadow-sm"
        >
          <AlertCircle className="mx-auto h-9 w-9 text-destructive" aria-hidden="true" />
          <h1 className="mt-3 text-lg font-bold text-foreground">Checkout Link Unavailable</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {sessionError ?? 'This delivery checkout session could not be found.'}
          </p>
        </div>
      </main>
    );
  }

  if (session.status === 'EXPIRED' || session.status === 'CANCELLED') {
    return (
      <main className="mx-auto flex min-h-[70vh] max-w-xl items-center justify-center px-4 py-10">
        <div className="w-full rounded-lg border border-border bg-surface p-6 text-center shadow-sm">
          <Clock className="mx-auto h-9 w-9 text-warning-foreground" aria-hidden="true" />
          <h1 className="mt-3 text-lg font-bold text-foreground">
            Checkout Session {session.status === 'EXPIRED' ? 'Expired' : 'Cancelled'}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Order <span className="font-mono font-semibold">{session.externalOrderId}</span> from{' '}
            {session.vendorBusinessName} is no longer open for checkout.
          </p>
          {session.cancelUrl && (
            <a
              href={session.cancelUrl}
              className="mt-4 inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-4 text-xs font-medium text-primary-foreground hover:opacity-90"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              Return to {session.vendorBusinessName}
            </a>
          )}
        </div>
      </main>
    );
  }

  if (receipt) {
    return (
      <main className="min-h-screen bg-background px-4 py-8">
        <div className="mx-auto max-w-2xl space-y-5 rounded-xl border border-border bg-surface p-6 shadow-sm">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="mt-0.5 h-7 w-7 shrink-0 text-success-foreground" aria-hidden="true" />
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-primary">
                MCA Kota Hub • Dispatch Confirmed
              </p>
              <h1 className="text-xl font-bold text-foreground">
                Delivery Booked for {session.vendorBusinessName}
              </h1>
              <p className="mt-1 text-xs text-muted-foreground">
                Your parcel dispatch is scheduled from {session.pickupCity} ({session.pickupPincode}).
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 rounded-lg border border-border bg-surface-muted/40 p-4 text-xs sm:grid-cols-2">
            <div>
              <span className="text-muted-foreground">AWB Tracking Number</span>
              <p className="mt-0.5 font-mono text-sm font-bold text-foreground">
                {receipt.awbNumber}
              </p>
            </div>
            <div>
              <span className="text-muted-foreground">MCA Order / Store Order</span>
              <p className="mt-0.5 font-mono font-semibold text-foreground">
                {receipt.orderNumber} • {receipt.externalOrderId}
              </p>
            </div>
            <div>
              <span className="text-muted-foreground">Selected Carrier</span>
              <p className="mt-0.5 font-semibold text-foreground">
                {receipt.carrierName} ({receipt.carrierCode})
              </p>
            </div>
            <div>
              <span className="text-muted-foreground">Settlement Mode</span>
              <p className="mt-0.5 font-semibold text-foreground">
                {receipt.paymentFlow === 'PREPAID_SPLIT'
                  ? 'Pay Online (Instant Route Split)'
                  : receipt.paymentFlow === 'COD_SPLIT'
                    ? 'Cash on Delivery (Collect at Doorstep)'
                    : 'Corporate Account Billed'}
              </p>
            </div>
            <div>
              <span className="text-muted-foreground">Order Goods / Delivery Charge</span>
              <p className="mt-0.5 font-mono text-foreground">
                ₹{formatInr(receipt.goodsAmountInr)} + ₹{formatInr(receipt.deliveryFeeInr)}
              </p>
            </div>
            <div>
              <span className="text-muted-foreground">
                {receipt.paymentFlow === 'VENDOR_WALLET'
                  ? 'Shipping Billed to Vendor'
                  : receipt.paymentFlow === 'COD_SPLIT'
                    ? 'Cash Payable at Doorstep'
                    : 'Total Paid Online'}
              </span>
              <p className="mt-0.5 font-mono text-sm font-bold text-foreground">
                ₹{formatInr(receipt.totalCollectedInr)}
              </p>
            </div>
          </div>

          {receipt.pgVendorTransferRef && (
            <p className="rounded-md border border-border bg-primary/5 px-3 py-2 text-xs text-foreground">
              Instant Split Transfer Reference:{' '}
              <span className="font-mono font-semibold">{receipt.pgVendorTransferRef}</span> (₹
              {formatInr(receipt.goodsAmountInr)} settled to {session.vendorBusinessName})
            </p>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <Link
              href={receipt.trackingUrl}
              className="inline-flex h-10 items-center gap-2 rounded-md bg-primary px-4 text-xs font-semibold text-primary-foreground hover:opacity-90"
            >
              <Truck className="h-4 w-4" aria-hidden="true" />
              Track Parcel Live
            </Link>
            {receipt.returnUrlWithParams && (
              <a
                href={receipt.returnUrlWithParams}
                className="inline-flex h-10 items-center gap-2 rounded-md border border-border bg-surface px-4 text-xs font-medium text-foreground hover:bg-surface-muted"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                Return to {session.vendorBusinessName}
              </a>
            )}
          </div>
        </div>
      </main>
    );
  }

  const goodsAmount = Number(session.goodsAmountInr);
  const deliveryCharge = selectedOption?.finalPriceInr ?? 0;
  const totalStudentPayable = goodsAmount + deliveryCharge;
  const isCorporateBilling = session.billingMode === 'VENDOR_WALLET';

  return (
    <main className="min-h-screen bg-background px-4 py-6 sm:py-8">
      <div className="mx-auto max-w-5xl space-y-6">
        {/* Clean Branded Header */}
        <header className="rounded-xl border border-border bg-surface p-5 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="default">MCA Kota Hub</Badge>
                <Badge variant="outline">
                  <Clock className="mr-1 h-3 w-3" aria-hidden="true" />
                  Expires {new Date(session.expiresAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
                </Badge>
              </div>
              <h1 className="text-lg font-bold text-foreground sm:text-xl">
                Delivery powered by MCA Kota Hub for {session.vendorBusinessName}
              </h1>
              <p className="text-xs text-muted-foreground">
                Order <span className="font-mono font-semibold">{session.externalOrderId}</span> •{' '}
                {session.itemsSummary}
              </p>
            </div>
            <div className="text-left sm:text-right">
              <p className="text-[11px] uppercase tracking-wide text-muted-foreground">
                Dispatch Route &amp; Weight
              </p>
              <p className="mt-0.5 flex items-center gap-1 text-xs font-medium text-foreground sm:justify-end">
                <MapPin className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                {session.pickupCity} ({session.pickupPincode}) → {session.customerAddress.city} (
                {session.customerAddress.pincode})
              </p>
              <p className="font-mono text-xs text-muted-foreground">
                {session.deadWeightKg.toFixed(2)} kg • Goods Value ₹{formatInr(session.goodsAmountInr)}
              </p>
            </div>
          </div>
        </header>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          {/* Left 2 Columns: Billing Mode, Preferences & Carrier Selection */}
          <div className="space-y-5 lg:col-span-2">
            {/* Payment Behavior */}
            {isCorporateBilling ? (
              <section
                aria-label="Corporate shipping billing notice"
                className="rounded-xl border border-primary/30 bg-primary/5 p-4 text-xs"
              >
                <div className="flex items-start gap-2.5">
                  <Lock className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                  <div>
                    <p className="font-semibold text-foreground">
                      Enterprise Corporate Dispatch
                    </p>
                    <p className="mt-0.5 text-muted-foreground">
                      Shipping billed directly to {session.vendorBusinessName}&apos;s corporate account
                      — select your preferred courier and confirm.
                    </p>
                  </div>
                </div>
              </section>
            ) : (
              <section
                aria-label="Payment method"
                className="space-y-3 rounded-xl border border-border bg-surface p-4"
              >
                <h2 className="text-sm font-semibold text-foreground">
                  1. Choose Payment Mode
                </h2>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <button
                    type="button"
                    disabled={!session.allowPrepaid}
                    aria-pressed={paymentMode === 'PREPAID'}
                    onClick={() => setPaymentMode('PREPAID')}
                    className={`rounded-lg border p-3.5 text-left transition-colors ${
                      paymentMode === 'PREPAID'
                        ? 'border-primary bg-primary/5'
                        : 'border-border hover:bg-surface-muted/60'
                    } ${!session.allowPrepaid ? 'cursor-not-allowed opacity-50' : ''}`}
                  >
                    <p className="text-xs font-semibold text-foreground">
                      Pay Online Now (UPI / Card — Instant Split)
                    </p>
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      Pay order + delivery securely online; instant split between{' '}
                      {session.vendorBusinessName} and MCA Kota Hub.
                    </p>
                  </button>

                  <button
                    type="button"
                    disabled={!session.allowCod}
                    aria-pressed={paymentMode === 'COD'}
                    onClick={() => setPaymentMode('COD')}
                    className={`rounded-lg border p-3.5 text-left transition-colors ${
                      paymentMode === 'COD'
                        ? 'border-primary bg-primary/5'
                        : 'border-border hover:bg-surface-muted/60'
                    } ${!session.allowCod ? 'cursor-not-allowed opacity-50' : ''}`}
                  >
                    <p className="text-xs font-semibold text-foreground">
                      Cash on Delivery (COD — Pay at Doorstep)
                    </p>
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      Pay total order + delivery charge to courier at doorstep upon parcel arrival.
                    </p>
                  </button>
                </div>
              </section>
            )}

            {/* Delivery Preferences */}
            {session.allowCustomerOptionChanges && (
              <section
                aria-label="Delivery handling and verification preferences"
                className="space-y-3 rounded-xl border border-border bg-surface p-4"
              >
                <h2 className="text-sm font-semibold text-foreground">
                  {isCorporateBilling ? '1.' : '2.'} Delivery Preferences &amp; Protection
                </h2>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <label className="flex cursor-pointer items-center gap-2 rounded-md border border-border p-2.5 text-xs">
                    <input
                      type="checkbox"
                      checked={isFragile}
                      onChange={(e) => setIsFragile(e.target.checked)}
                      className="h-4 w-4 rounded border-border"
                    />
                    <span>Fragile Handling</span>
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 rounded-md border border-border p-2.5 text-xs">
                    <input
                      type="checkbox"
                      checked={isCritical}
                      onChange={(e) => setIsCritical(e.target.checked)}
                      className="h-4 w-4 rounded border-border"
                    />
                    <span>Critical / High-Security</span>
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 rounded-md border border-border p-2.5 text-xs">
                    <input
                      type="checkbox"
                      checked={insuranceOpted}
                      onChange={(e) => setInsuranceOpted(e.target.checked)}
                      className="h-4 w-4 rounded border-border"
                    />
                    <span>Carrier Insurance (FOV)</span>
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-medium text-muted-foreground">Delivery Verification:</span>
                  {(
                    [
                      ['STANDARD', 'Standard'],
                      ['OTP_VERIFIED', 'OTP Verified POD'],
                      ['SIGNATURE_PHOTO_POD', 'Signature + Photo'],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setDeliveryVerificationMode(val)}
                      aria-pressed={deliveryVerificationMode === val}
                      className={`rounded-md border px-2.5 py-1 text-xs ${
                        deliveryVerificationMode === val
                          ? 'border-primary bg-primary/10 font-semibold text-primary'
                          : 'border-border text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </section>
            )}

            {/* Carrier Options */}
            <section aria-label="Carrier delivery options" className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-foreground">
                  {isCorporateBilling ? '2.' : '3.'} Select Courier Partner
                </h2>
                {options.length > 0 && (
                  <span className="text-xs text-muted-foreground">
                    {options.length} eligible service{options.length === 1 ? '' : 's'}
                  </span>
                )}
              </div>

              {ratesError && (
                <div
                  role="alert"
                  className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive"
                >
                  <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{ratesError}</span>
                </div>
              )}

              {isLoadingRates ? (
                <div className="space-y-2" role="status" aria-busy="true">
                  <Skeleton className="h-20 w-full" />
                  <Skeleton className="h-20 w-full" />
                </div>
              ) : options.length === 0 ? (
                <div className="rounded-lg border border-border bg-surface p-6 text-center text-xs text-muted-foreground">
                  No carriers match the requested handling options for this pincode. Try relaxing
                  Fragile, Critical, or Insurance filters above.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {options.map((opt) => {
                    const key = `${opt.carrierCode}:${opt.serviceType}`;
                    const isSelected = key === selectedKey;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setSelectedKey(key)}
                        aria-pressed={isSelected}
                        className={`flex w-full flex-wrap items-center justify-between gap-3 rounded-xl border p-4 text-left transition-colors ${
                          isSelected
                            ? 'border-primary bg-primary/5 shadow-sm'
                            : 'border-border bg-surface hover:bg-surface-muted/40'
                        }`}
                      >
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-sm font-semibold text-foreground">
                              {opt.carrierName}
                            </span>
                            <Badge variant="outline">{opt.serviceType}</Badge>
                            {opt.tags.includes('RECOMMENDED') && (
                              <Badge variant="default">
                                <Sparkles className="mr-1 h-3 w-3" aria-hidden="true" />
                                Recommended
                              </Badge>
                            )}
                            {opt.tags.includes('FASTEST') && (
                              <Badge variant="secondary">Fastest</Badge>
                            )}
                            {opt.tags.includes('CHEAPEST') && (
                              <Badge variant="success">Lowest Price</Badge>
                            )}
                          </div>
                          <p className="text-xs text-muted-foreground">
                            Estimated Delivery: {opt.passThroughEdd} • Zone: {opt.zone} •{' '}
                            {opt.chargeableWeightKg.toFixed(2)} kg chargeable
                          </p>
                          <div className="flex flex-wrap gap-1.5 text-[11px] text-muted-foreground">
                            {opt.insuranceAvailable && opt.insuranceFeeInr > 0 && (
                              <span>
                                FOV Insurance ₹{opt.insuranceFeeInr.toFixed(2)} (Cover up to ₹
                                {formatInr(opt.effectiveCoverageCapInr)})
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="text-right">
                          <p className="font-mono text-base font-bold text-foreground">
                            ₹{formatInr(opt.finalPriceInr)}
                          </p>
                          <p className="text-[11px] text-muted-foreground">
                            incl. {opt.gstRatePct}% GST (₹{opt.gstInr.toFixed(2)})
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Separated Ineligible Carriers */}
              {ineligibleCarriers.length > 0 && (
                <div className="space-y-2 pt-3">
                  <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    <span className="h-px flex-1 bg-border" />
                    <span>Other Carriers — Missing Requested Requirements</span>
                    <span className="h-px flex-1 bg-border" />
                  </div>
                  <div className="space-y-2">
                    {ineligibleCarriers.map((inel) => (
                      <div
                        key={inel.carrierId}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-border bg-surface-muted/30 px-4 py-3 text-xs opacity-75"
                      >
                        <div>
                          <p className="font-medium text-foreground">{inel.carrierName}</p>
                          <div className="mt-1 flex flex-wrap gap-1">
                            {inel.missingCapabilities.map((gap) => (
                              <Badge key={gap.code} variant="warning">
                                {gap.label}
                              </Badge>
                            ))}
                          </div>
                        </div>
                        <Button type="button" size="sm" variant="outline" disabled>
                          Unavailable
                        </Button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>
          </div>

          {/* Right Column: Transparent Split Breakdown & Confirm CTA */}
          <aside className="space-y-4">
            <div className="sticky top-6 rounded-xl border border-border bg-surface p-5 shadow-sm space-y-4">
              <div className="flex items-center gap-2 border-b border-border pb-3">
                <ShieldCheck className="h-4 w-4 text-primary" aria-hidden="true" />
                <h2 className="text-sm font-semibold text-foreground">Order &amp; Split Summary</h2>
              </div>

              <div className="space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Books / Order Amount</span>
                  <span className="font-mono font-medium text-foreground">
                    ₹{formatInr(goodsAmount)}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Delivery Charge incl. 18% GST</span>
                  <span className="font-mono font-medium text-foreground">
                    {selectedOption ? `₹${formatInr(deliveryCharge)}` : 'Select courier'}
                  </span>
                </div>
                <div className="flex items-center justify-between border-t border-border pt-2 text-sm font-bold text-foreground">
                  <span>
                    {isCorporateBilling ? 'Shipping Billed to Vendor' : 'Total Payable'}
                  </span>
                  <span className="font-mono">
                    {isCorporateBilling
                      ? selectedOption
                        ? `₹${formatInr(deliveryCharge)}`
                        : '—'
                      : `₹${formatInr(totalStudentPayable)}`}
                  </span>
                </div>
              </div>

              {selectedOption && (
                <p className="rounded-md bg-surface-muted/60 p-2.5 text-[11px] leading-relaxed text-muted-foreground">
                  {isCorporateBilling
                    ? `Order goods (₹${formatInr(goodsAmount)}) already handled by ${session.vendorBusinessName}. Shipping (₹${formatInr(deliveryCharge)}) settles atomically from ${session.vendorBusinessName}'s MCA wallet.`
                    : paymentMode === 'PREPAID'
                      ? `Instant split settlement: ₹${formatInr(goodsAmount)} directly to ${session.vendorBusinessName} · ₹${formatInr(deliveryCharge)} delivery via MCA Kota Hub`
                      : `Collect ₹${formatInr(totalStudentPayable)} at doorstep — ₹${formatInr(goodsAmount)} remitted to ${session.vendorBusinessName} on delivery`}
                </p>
              )}

              {confirmError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-2.5 text-xs text-destructive"
                >
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{confirmError}</span>
                </div>
              )}

              <Button
                type="button"
                className="w-full"
                disabled={!selectedOption || isConfirming || isLoadingRates}
                onClick={() => void handleConfirm()}
              >
                <PackageCheck className="h-4 w-4" aria-hidden="true" />
                {isConfirming
                  ? 'Confirming Dispatch...'
                  : isCorporateBilling
                    ? 'Confirm Delivery Option'
                    : paymentMode === 'PREPAID'
                      ? `Pay ₹${formatInr(totalStudentPayable)} & Confirm Dispatch`
                      : `Confirm COD Order (₹${formatInr(totalStudentPayable)})`}
              </Button>

              {session.cancelUrl && (
                <a
                  href={session.cancelUrl}
                  className="block text-center text-xs text-muted-foreground hover:text-foreground"
                >
                  Cancel &amp; return to {session.vendorBusinessName}
                </a>
              )}
            </div>
          </aside>
        </div>
      </div>
    </main>
  );
}
