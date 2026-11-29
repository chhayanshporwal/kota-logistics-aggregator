'use client';

import { useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Award,
  Calculator,
  Clock,
  IndianRupee,
  Plane,
  RotateCcw,
  Search,
  Sparkles,
  Truck,
  Zap,
} from 'lucide-react';
import type {
  DeliveryVerificationMode,
  PaymentMode,
  RateCompareRequestDto,
  RateCompareResponseDto,
  RateComparisonOptionDto,
  RateSmartTag,
  ServiceType,
  ShipmentType,
} from '@mca/shared';
import { ApiError, compareRates } from '@/lib/api';
import {
  DEFAULT_SHIPMENT_REQUIREMENTS,
  getRateExtraSurchargesTotal,
  IneligibleCarriersSeparator,
  ShipmentRequirementsControls,
  type ShipmentRequirementsState,
} from './RateCapabilitiesShared';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Skeleton } from '@/components/ui/Skeleton';

export interface RateQuerySnapshot {
  originPincode: string;
  destinationPincode: string;
  weightKg: number;
  lengthCm?: number;
  widthCm?: number;
  heightCm?: number;
  paymentMode: PaymentMode;
  declaredValueInr: number;
  codAmountInr?: number;
  shipmentType: ShipmentType;
  pieceCount?: number;
  isFragile?: boolean;
  isCritical?: boolean;
  isOdaPincode?: boolean;
  deliveryVerificationMode?: DeliveryVerificationMode;
  specialHandlingNotes?: string;
  insuranceOpted?: boolean;
}

export interface RateCalculatorTabProps {
  isAuthenticated: boolean;
  onSelectQuoteToBook: (option: RateComparisonOptionDto, query: RateQuerySnapshot) => void;
  onGuestBookRedirect: () => void;
}

const PINCODE_REGEX = /^\d{6}$/;

function renderSmartTagBadge(tag: RateSmartTag) {
  if (tag === 'CHEAPEST') {
    return (
      <Badge key={tag} variant="success">
        <IndianRupee className="h-3 w-3" aria-hidden="true" />
        Cheapest
      </Badge>
    );
  }
  if (tag === 'FASTEST') {
    return (
      <Badge key={tag} variant="default">
        <Zap className="h-3 w-3" aria-hidden="true" />
        Fastest
      </Badge>
    );
  }
  return (
    <Badge key={tag} variant="warning">
      <Award className="h-3 w-3" aria-hidden="true" />
      Recommended
    </Badge>
  );
}

export function RateCalculatorTab({
  isAuthenticated,
  onSelectQuoteToBook,
  onGuestBookRedirect,
}: RateCalculatorTabProps) {
  const [originPincode, setOriginPincode] = useState('324005');
  const [destinationPincode, setDestinationPincode] = useState('400001');
  const [weightKg, setWeightKg] = useState('1.0');
  const [lengthCm, setLengthCm] = useState('');
  const [widthCm, setWidthCm] = useState('');
  const [heightCm, setHeightCm] = useState('');
  const [paymentMode, setPaymentMode] = useState<PaymentMode>('PREPAID');
  const [declaredValueInr, setDeclaredValueInr] = useState('1500');
  const [codAmountInr, setCodAmountInr] = useState('1500');
  const [shipmentType, setShipmentType] = useState<ShipmentType>('PARCEL');
  const [requirements, setRequirements] = useState<ShipmentRequirementsState>(
    DEFAULT_SHIPMENT_REQUIREMENTS,
  );

  const [formError, setFormError] = useState<string | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [result, setResult] = useState<RateCompareResponseDto | null>(null);
  const [lastQuery, setLastQuery] = useState<RateQuerySnapshot | null>(null);

  const [carrierSearch, setCarrierSearch] = useState('');
  const [serviceFilter, setServiceFilter] = useState<'ALL' | ServiceType>('ALL');
  const [sortBy, setSortBy] = useState<'PRICE_ASC' | 'FASTEST' | 'RECOMMENDED'>('PRICE_ASC');
  const [topPicksOnly, setTopPicksOnly] = useState(false);

  const hasActiveFilters =
    carrierSearch.trim() !== '' ||
    serviceFilter !== 'ALL' ||
    topPicksOnly ||
    sortBy !== 'PRICE_ASC';

  function resetQuoteFilters() {
    setCarrierSearch('');
    setServiceFilter('ALL');
    setSortBy('PRICE_ASC');
    setTopPicksOnly(false);
  }

  const filteredOptions = useMemo(() => {
    if (!result) return [];
    const q = carrierSearch.trim().toLowerCase();

    const filtered = result.options.filter((opt) => {
      if (q && !opt.carrierName.toLowerCase().includes(q) && !opt.carrierCode.toLowerCase().includes(q)) {
        return false;
      }
      if (serviceFilter !== 'ALL' && opt.serviceType !== serviceFilter) {
        return false;
      }
      if (topPicksOnly && opt.tags.length === 0) {
        return false;
      }
      return true;
    });

    return [...filtered].sort((a, b) => {
      if (sortBy === 'FASTEST') {
        return (
          a.eddMinDays - b.eddMinDays ||
          a.eddMaxDays - b.eddMaxDays ||
          a.finalPriceInr - b.finalPriceInr
        );
      }
      if (sortBy === 'RECOMMENDED') {
        return b.recommendedScore - a.recommendedScore || a.finalPriceInr - b.finalPriceInr;
      }
      return a.finalPriceInr - b.finalPriceInr || a.eddMaxDays - b.eddMaxDays;
    });
  }, [result, carrierSearch, serviceFilter, sortBy, topPicksOnly]);

  async function runComparison() {
    setFormError(null);
    setApiError(null);

    const origin = originPincode.trim() || '324005';
    const dest = destinationPincode.trim();
    if (!PINCODE_REGEX.test(origin) || !PINCODE_REGEX.test(dest)) {
      setFormError('Origin and destination must be valid 6-digit Indian pincodes.');
      return;
    }

    const weight = Number(weightKg);
    const declared = Number(declaredValueInr);
    if (!Number.isFinite(weight) || weight <= 0) {
      setFormError('Weight must be greater than 0 kg.');
      return;
    }
    if (!Number.isFinite(declared) || declared <= 0) {
      setFormError('Declared invoice value must be greater than ₹0.');
      return;
    }

    const dimFields = [lengthCm.trim(), widthCm.trim(), heightCm.trim()];
    const filledDims = dimFields.filter(Boolean).length;
    if (filledDims > 0 && filledDims < 3) {
      setFormError('Enter all three dimensions (L × W × H) or leave all three blank.');
      return;
    }

    const pieces = Math.max(1, Math.floor(Number(requirements.pieceCount) || 1));
    const payload: RateCompareRequestDto = {
      originPincode: origin,
      destinationPincode: dest,
      weightKg: weight,
      paymentMode,
      declaredValueInr: declared,
      shipmentType,
      pieceCount: pieces,
      isFragile: requirements.isFragile,
      isCritical: requirements.isCritical,
      isOdaPincode: requirements.isOdaPincode,
      deliveryVerificationMode: requirements.deliveryVerificationMode,
      insuranceOpted: requirements.insuranceOpted,
    };

    if (filledDims === 3) {
      const l = Number(lengthCm);
      const w = Number(widthCm);
      const h = Number(heightCm);
      if (l <= 0 || w <= 0 || h <= 0) {
        setFormError('Dimensions L, W, and H must all be positive numbers.');
        return;
      }
      payload.lengthCm = l;
      payload.widthCm = w;
      payload.heightCm = h;
    }

    if (paymentMode === 'COD') {
      const cod = Number(codAmountInr || declaredValueInr);
      if (!Number.isFinite(cod) || cod <= 0) {
        setFormError('COD collection amount must be greater than ₹0.');
        return;
      }
      payload.codAmountInr = cod;
    }

    setIsLoading(true);
    try {
      const data = await compareRates(payload);
      setResult(data);
      setLastQuery({
        originPincode: data.originPincode,
        destinationPincode: data.destinationPincode,
        weightKg: weight,
        lengthCm: payload.lengthCm,
        widthCm: payload.widthCm,
        heightCm: payload.heightCm,
        paymentMode,
        declaredValueInr: declared,
        codAmountInr: payload.codAmountInr,
        shipmentType,
        pieceCount: pieces,
        isFragile: requirements.isFragile,
        isCritical: requirements.isCritical,
        isOdaPincode: requirements.isOdaPincode,
        deliveryVerificationMode: requirements.deliveryVerificationMode,
        specialHandlingNotes: requirements.specialHandlingNotes.trim() || undefined,
        insuranceOpted: requirements.insuranceOpted,
      });
    } catch (err) {
      setApiError(err instanceof ApiError ? err.message : 'Unable to fetch carrier rates.');
    } finally {
      setIsLoading(false);
    }
  }

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void runComparison();
  }

  return (
    <div className="space-y-6">
      <section className="rounded-lg border border-border bg-surface p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-foreground">
              Real-Time Rate &amp; SLA Calculator
            </h2>
            <p className="text-xs text-muted-foreground">
              Compare active carriers with dynamic chargeable weight, markups, pass-through EDDs,
              and 18% GST.
            </p>
          </div>
          {result && (
            <Badge variant="outline">
              Tier: {result.pricingTier} • Zone: {result.zone}
            </Badge>
          )}
        </div>

        {formError && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{formError}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label htmlFor="rate-origin" className="block text-xs font-medium text-foreground">
              Origin Pincode (Kota Hub Default)
            </label>
            <Input
              id="rate-origin"
              name="originPincode"
              type="text"
              inputMode="numeric"
              maxLength={6}
              value={originPincode}
              onChange={(e) => setOriginPincode(e.target.value)}
              placeholder="324005"
              className="mt-1"
            />
          </div>

          <div>
            <label htmlFor="rate-dest" className="block text-xs font-medium text-foreground">
              Destination Pincode *
            </label>
            <Input
              id="rate-dest"
              name="destinationPincode"
              type="text"
              inputMode="numeric"
              maxLength={6}
              value={destinationPincode}
              onChange={(e) => setDestinationPincode(e.target.value)}
              placeholder="400001"
              required
              className="mt-1"
            />
          </div>

          <div>
            <label htmlFor="rate-weight" className="block text-xs font-medium text-foreground">
              Dead Weight (kg) *
            </label>
            <Input
              id="rate-weight"
              name="weightKg"
              type="text"
              inputMode="decimal"
              value={weightKg}
              onChange={(e) => setWeightKg(e.target.value)}
              required
              className="mt-1"
            />
          </div>

          <div>
            <label htmlFor="rate-type" className="block text-xs font-medium text-foreground">
              Shipment Type
            </label>
            <Select
              id="rate-type"
              name="shipmentType"
              value={shipmentType}
              onChange={(e) => setShipmentType(e.target.value as ShipmentType)}
              className="mt-1"
            >
              <option value="PARCEL">Parcel</option>
              <option value="DOCUMENT">Document</option>
              <option value="B2B_FREIGHT">B2B Freight</option>
            </Select>
          </div>

          <div className="sm:col-span-2 lg:col-span-2">
            <span className="block text-xs font-medium text-foreground">
              Dimensions L × W × H (cm, optional)
            </span>
            <div className="mt-1 grid grid-cols-3 gap-2">
              <Input
                aria-label="Length in cm"
                type="text"
                inputMode="decimal"
                placeholder="L (cm)"
                value={lengthCm}
                onChange={(e) => setLengthCm(e.target.value)}
              />
              <Input
                aria-label="Width in cm"
                type="text"
                inputMode="decimal"
                placeholder="W (cm)"
                value={widthCm}
                onChange={(e) => setWidthCm(e.target.value)}
              />
              <Input
                aria-label="Height in cm"
                type="text"
                inputMode="decimal"
                placeholder="H (cm)"
                value={heightCm}
                onChange={(e) => setHeightCm(e.target.value)}
              />
            </div>
          </div>

          <div>
            <label htmlFor="rate-payment" className="block text-xs font-medium text-foreground">
              Payment Mode
            </label>
            <Select
              id="rate-payment"
              name="paymentMode"
              value={paymentMode}
              onChange={(e) => setPaymentMode(e.target.value as PaymentMode)}
              className="mt-1"
            >
              <option value="PREPAID">Prepaid</option>
              <option value="COD">Cash on Delivery (COD)</option>
            </Select>
          </div>

          <div>
            <label htmlFor="rate-declared" className="block text-xs font-medium text-foreground">
              Declared Value (₹) *
            </label>
            <Input
              id="rate-declared"
              name="declaredValueInr"
              type="text"
              inputMode="decimal"
              value={declaredValueInr}
              onChange={(e) => setDeclaredValueInr(e.target.value)}
              required
              className="mt-1"
            />
            {Number(declaredValueInr) > 50000 && (
              <p className="mt-1 text-[11px] font-medium text-warning-foreground">
                12-digit e-Way Bill required at checkout (&gt; ₹50,000).
              </p>
            )}
          </div>

          {paymentMode === 'COD' && (
            <div>
              <label htmlFor="rate-cod" className="block text-xs font-medium text-foreground">
                COD Collectable (₹)
              </label>
              <Input
                id="rate-cod"
                name="codAmountInr"
                type="text"
                inputMode="decimal"
                value={codAmountInr}
                onChange={(e) => setCodAmountInr(e.target.value)}
                className="mt-1"
              />
            </div>
          )}

          <ShipmentRequirementsControls
            idPrefix="rate"
            value={requirements}
            onChange={setRequirements}
          />

          <div className="flex items-end sm:col-span-2 lg:col-span-4">
            <Button type="submit" disabled={isLoading} className="w-full sm:w-auto">
              <Calculator className="h-4 w-4" aria-hidden="true" />
              {isLoading ? 'Comparing Carriers...' : 'Compare Carrier Rates'}
            </Button>
          </div>
        </form>
      </section>

      {apiError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{apiError}</span>
          </div>
          <Button variant="outline" size="sm" onClick={() => void runComparison()}>
            Retry
          </Button>
        </div>
      )}

      {isLoading && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2" role="status" aria-busy="true">
          <Skeleton className="h-48 w-full" />
          <Skeleton className="h-48 w-full" />
          <Skeleton className="h-48 w-full" />
          <Skeleton className="h-48 w-full" />
        </div>
      )}

      {!isLoading && result && (
        <section className="space-y-4">
          {result.warnings.length > 0 && (
            <div className="rounded-md border border-warning-border bg-warning p-3 text-xs text-warning-foreground">
              <div className="flex items-center gap-1.5 font-semibold">
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Some carriers were skipped or served via fallback rate cards:</span>
              </div>
              <ul className="mt-1 list-disc space-y-0.5 pl-5">
                {result.warnings.slice(0, 4).map((w, idx) => (
                  <li key={idx}>{w}</li>
                ))}
              </ul>
            </div>
          )}

          {result.options.length === 0 ? (
            <div className="rounded-lg border border-border bg-surface p-8 text-center">
              <p className="text-sm font-medium text-foreground">
                No serviceable carrier options found for this route.
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                Try adjusting payment mode or verify the 6-digit destination pincode.
              </p>
            </div>
          ) : (
            <>
              <div className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3 lg:flex-row lg:items-center lg:justify-between">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative min-w-[160px] flex-1 sm:w-52 sm:flex-none">
                    <Search
                      className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <Input
                      type="search"
                      aria-label="Filter carriers by name or code"
                      placeholder="Search carrier..."
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={carrierSearch}
                      onChange={(e) => setCarrierSearch(e.target.value)}
                      className="pl-8"
                    />
                  </div>

                  <Select
                    aria-label="Filter by service type"
                    value={serviceFilter}
                    onChange={(e) => setServiceFilter(e.target.value as 'ALL' | ServiceType)}
                    className="w-auto min-w-[120px]"
                  >
                    <option value="ALL">All Services</option>
                    <option value="SURFACE">SURFACE</option>
                    <option value="AIR">AIR</option>
                  </Select>

                  <Select
                    aria-label="Sort carrier quotes"
                    value={sortBy}
                    onChange={(e) =>
                      setSortBy(e.target.value as 'PRICE_ASC' | 'FASTEST' | 'RECOMMENDED')
                    }
                    className="w-auto min-w-[170px]"
                  >
                    <option value="PRICE_ASC">Price: Low to High</option>
                    <option value="FASTEST">Fastest Delivery (EDD)</option>
                    <option value="RECOMMENDED">Recommended First</option>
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
                    Showing {filteredOptions.length} of {result.options.length} quotes
                  </span>
                  {hasActiveFilters && (
                    <Button type="button" variant="ghost" size="sm" onClick={resetQuoteFilters}>
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      Reset
                    </Button>
                  )}
                </div>
              </div>

              {filteredOptions.length === 0 ? (
                <div className="rounded-lg border border-border bg-surface p-8 text-center">
                  <p className="text-sm font-medium text-foreground">
                    No carrier quotes match your active filters.
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Clear your search or service filter to view all {result.options.length}{' '}
                    available quotes.
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={resetQuoteFilters}
                    className="mt-4"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    Reset Filters
                  </Button>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  {filteredOptions.map((opt) => (
                <article
                  key={`${opt.carrierCode}-${opt.serviceType}`}
                  className="flex flex-col justify-between rounded-lg border border-border bg-surface p-4 shadow-sm"
                >
                  <div>
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-sm font-bold text-foreground">{opt.carrierName}</h3>
                          <Badge variant="outline">
                            {opt.serviceType === 'AIR' ? (
                              <Plane className="h-3 w-3" aria-hidden="true" />
                            ) : (
                              <Truck className="h-3 w-3" aria-hidden="true" />
                            )}
                            {opt.serviceType}
                          </Badge>
                          <Badge variant="secondary">{opt.source}</Badge>
                        </div>
                        <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                          <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>
                            Carrier EDD: <strong>{opt.passThroughEdd}</strong> (Est.{' '}
                            {opt.estimatedDeliveryDate})
                          </span>
                        </p>
                      </div>

                      <div className="text-right">
                        <p className="text-lg font-bold text-foreground">
                          ₹{opt.finalPriceInr.toFixed(2)}
                        </p>
                        <p className="text-[11px] text-muted-foreground">incl. {opt.gstRatePct}% GST</p>
                      </div>
                    </div>

                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      {opt.tags.map((tag) => renderSmartTagBadge(tag))}
                      {opt.effectiveCoverageCapInr !== undefined && (
                        <Badge variant={opt.insuranceFeeInr && opt.insuranceFeeInr > 0 ? 'success' : 'outline'}>
                          {opt.insuranceFeeInr && opt.insuranceFeeInr > 0
                            ? `FOV Insured up to ₹${opt.effectiveCoverageCapInr.toLocaleString('en-IN')}`
                            : `Carrier Cap ₹${opt.effectiveCoverageCapInr.toLocaleString('en-IN')}`}
                        </Badge>
                      )}
                    </div>

                    <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 border-t border-border pt-3 text-xs sm:grid-cols-3">
                      <div>
                        <dt className="text-muted-foreground">Base + Fuel</dt>
                        <dd className="font-medium text-foreground">
                          ₹{(opt.baseFreightInr + opt.fuelSurchargeInr).toFixed(2)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">Docket/ODA/Oversize</dt>
                        <dd className="font-medium text-foreground">
                          ₹{getRateExtraSurchargesTotal(opt).toFixed(2)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">Handling/Security</dt>
                        <dd className="font-medium text-foreground">
                          ₹{(opt.handlingSecurityFeeInr ?? 0).toFixed(2)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">Carrier Insurance (FOV)</dt>
                        <dd className="font-medium text-foreground">
                          ₹{(opt.insuranceFeeInr ?? 0).toFixed(2)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">Markup + Hub / COD</dt>
                        <dd className="font-medium text-foreground">
                          ₹{(opt.platformMarkupInr + opt.hubHandlingFeeInr + opt.codFeeInr).toFixed(2)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">
                          GST ({opt.gstRatePct}%) • {opt.chargeableWeightKg} kg
                        </dt>
                        <dd className="font-medium text-foreground">₹{opt.gstInr.toFixed(2)}</dd>
                      </div>
                    </dl>
                  </div>

                  <div className="mt-4 flex justify-end border-t border-border pt-3">
                    {isAuthenticated && lastQuery ? (
                      <Button
                        size="sm"
                        onClick={() => onSelectQuoteToBook(opt, lastQuery)}
                        className="w-full sm:w-auto"
                      >
                        Book Shipment
                        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={onGuestBookRedirect}
                        className="w-full sm:w-auto"
                      >
                        Sign in to Book
                        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    )}
                  </div>
                </article>
                  ))}
                </div>
              )}
            </>
          )}

          {(result.ineligibleCarriers ?? []).length > 0 && (
            <IneligibleCarriersSeparator ineligibleCarriers={result.ineligibleCarriers!} />
          )}
        </section>
      )}
    </div>
  );
}
