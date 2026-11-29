'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { AlertCircle, Building2, CreditCard, Home, Wallet } from 'lucide-react';
import type {
  AddressInfo,
  CreateShipmentResponseDto,
  FulfillmentMode,
  RateComparisonOptionDto,
  WalletDto,
} from '@mca/shared';
import {
  ApiError,
  createShipment,
  initiateWalletTopup,
  type AuthUser,
} from '@/lib/api';
import type { RateQuerySnapshot } from './RateCalculatorTab';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Input } from '@/components/ui/Input';

export interface BookingCheckoutDialogProps {
  open: boolean;
  onClose: () => void;
  quote: RateComparisonOptionDto | null;
  query: RateQuerySnapshot | null;
  user: AuthUser;
  wallet: WalletDto | null;
  onBooked: (response: CreateShipmentResponseDto) => void;
}

const EWAY_THRESHOLD_INR = 50000;
const EWAY_REGEX = /^\d{12}$/;
const PHONE_REGEX = /^[6-9]\d{9}$/;
const PINCODE_REGEX = /^\d{6}$/;

function generateClientUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `idemp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function defaultAddress(pincode: string, city: string, state: string, name: string): AddressInfo {
  return {
    name,
    phone: '9829012345',
    line1: '',
    city,
    state,
    pincode,
  };
}

export function BookingCheckoutDialog({
  open,
  onClose,
  quote,
  query,
  user,
  wallet,
  onBooked,
}: BookingCheckoutDialogProps) {
  const [fulfillmentMode, setFulfillmentMode] = useState<FulfillmentMode>('PICKUP');
  const [origin, setOrigin] = useState<AddressInfo>(() =>
    defaultAddress('324005', 'Kota', 'Rajasthan', user.name),
  );
  const [destination, setDestination] = useState<AddressInfo>(() =>
    defaultAddress('400001', '', '', ''),
  );
  const [ewayBillNo, setEwayBillNo] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [ewayError, setEwayError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!open || !quote || !query) return;
    setFulfillmentMode('PICKUP');
    setOrigin({
      name: user.name,
      phone: user.phone || '9829012345',
      line1: 'Shop 12, Vigyan Nagar',
      city: 'Kota',
      state: 'Rajasthan',
      pincode: query.originPincode,
    });
    setDestination({
      name: '',
      phone: '',
      line1: '',
      city: '',
      state: '',
      pincode: query.destinationPincode,
    });
    setEwayBillNo('');
    setEwayError(null);
    setError(null);
    // Stable key per checkout session so retries reuse the same Idempotency-Key
    setIdempotencyKey(generateClientUuid());
  }, [open, quote, query, user.name, user.phone]);

  if (!quote || !query) return null;

  const requiresEwayBill = query.declaredValueInr > EWAY_THRESHOLD_INR;
  const availableBalance = wallet ? Number(wallet.availableBalanceInr) : 0;
  const hasSufficientWallet = availableBalance >= quote.finalPriceInr;

  function validateForm(): boolean {
    setError(null);
    setEwayError(null);

    if (requiresEwayBill && !EWAY_REGEX.test(ewayBillNo.trim())) {
      setEwayError(
        `12-digit numeric e-Way Bill number is mandatory when declared value exceeds ₹${EWAY_THRESHOLD_INR.toLocaleString('en-IN')}.`,
      );
      return false;
    }

    if (ewayBillNo.trim() && !EWAY_REGEX.test(ewayBillNo.trim())) {
      setEwayError('e-Way Bill number must be exactly 12 digits.');
      return false;
    }

    for (const [label, addr] of [
      ['Sender', origin],
      ['Receiver', destination],
    ] as const) {
      if (addr.name.trim().length < 2) {
        setError(`${label} name is required.`);
        return false;
      }
      if (!PHONE_REGEX.test(addr.phone.trim())) {
        setError(`${label} phone must be a valid 10-digit Indian mobile number.`);
        return false;
      }
      if (addr.line1.trim().length < 3 || addr.city.trim().length < 2 || addr.state.trim().length < 2) {
        setError(`${label} address line 1, city, and state are required.`);
        return false;
      }
      if (!PINCODE_REGEX.test(addr.pincode.trim())) {
        setError(`${label} pincode must be a 6-digit Indian pincode.`);
        return false;
      }
    }

    return true;
  }

  async function submitBooking(useGatewayStub: boolean) {
    if (!quote || !query || !validateForm()) return;

    setIsSubmitting(true);
    setError(null);

    try {
      let paymentConfirmation;
      if (useGatewayStub) {
        const order = await initiateWalletTopup({
          amountInr: quote.finalPriceInr,
          provider: 'RAZORPAY_STUB',
        });
        if (!order.stubConfirmation) {
          throw new Error('Payment gateway confirmation is unavailable.');
        }
        paymentConfirmation = {
          gatewayOrderId: order.gatewayOrderId,
          gatewayPaymentId: order.stubConfirmation.gatewayPaymentId,
          gatewaySignature: order.stubConfirmation.gatewaySignature,
        };
      }

      const dimensionsCm =
        query.lengthCm && query.widthCm && query.heightCm
          ? { length: query.lengthCm, width: query.widthCm, height: query.heightCm }
          : undefined;

      const response = await createShipment(
        {
          carrierCode: quote.carrierCode,
          serviceType: quote.serviceType,
          fulfillmentMode,
          paymentMode: query.paymentMode,
          codAmountInr: query.paymentMode === 'COD' ? query.codAmountInr : undefined,
          declaredValueInr: query.declaredValueInr,
          ewayBillNo: ewayBillNo.trim() || undefined,
          weightKg: query.weightKg,
          dimensionsCm,
          shipmentType: query.shipmentType,
          origin,
          destination,
          paymentConfirmation,
          ...(query.pieceCount ? { pieceCount: query.pieceCount } : {}),
          ...(query.isFragile ? { isFragile: query.isFragile } : {}),
          ...(query.isCritical ? { isCritical: query.isCritical } : {}),
          ...(query.isOdaPincode ? { isOdaPincode: query.isOdaPincode } : {}),
          ...(query.deliveryVerificationMode
            ? { deliveryVerificationMode: query.deliveryVerificationMode }
            : {}),
          ...(query.specialHandlingNotes
            ? { specialHandlingNotes: query.specialHandlingNotes }
            : {}),
          ...(query.insuranceOpted ? { insuranceOpted: query.insuranceOpted } : {}),
        },
        idempotencyKey,
      );

      onBooked(response);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create shipment booking.');
    } finally {
      setIsSubmitting(false);
    }
  }

  function handleFormSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void submitBooking(false);
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`Book ${quote.carrierName} (${quote.serviceType})`}
      description={`Total Payable: ₹${quote.finalPriceInr.toFixed(2)} incl. GST • Pass-through EDD: ${quote.passThroughEdd}`}
      maxWidthClass="max-w-3xl"
    >
      <form onSubmit={handleFormSubmit} className="space-y-5">
        {error && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        <fieldset>
          <legend className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Fulfillment Mode
          </legend>
          <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label
              className={`flex cursor-pointer items-center gap-2.5 rounded-md border p-3 text-sm ${
                fulfillmentMode === 'PICKUP'
                  ? 'border-primary bg-primary/5 font-medium text-foreground'
                  : 'border-border bg-surface text-muted-foreground'
              }`}
            >
              <input
                type="radio"
                name="fulfillmentMode"
                value="PICKUP"
                checked={fulfillmentMode === 'PICKUP'}
                onChange={() => setFulfillmentMode('PICKUP')}
                className="accent-primary"
              />
              <Home className="h-4 w-4 text-primary" aria-hidden="true" />
              <span>Doorstep Pickup</span>
            </label>

            <label
              className={`flex cursor-pointer items-center gap-2.5 rounded-md border p-3 text-sm ${
                fulfillmentMode === 'HUB_DROP'
                  ? 'border-primary bg-primary/5 font-medium text-foreground'
                  : 'border-border bg-surface text-muted-foreground'
              }`}
            >
              <input
                type="radio"
                name="fulfillmentMode"
                value="HUB_DROP"
                checked={fulfillmentMode === 'HUB_DROP'}
                onChange={() => setFulfillmentMode('HUB_DROP')}
                className="accent-primary"
              />
              <Building2 className="h-4 w-4 text-primary" aria-hidden="true" />
              <span>Kota Hub Drop-off</span>
            </label>
          </div>
        </fieldset>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <fieldset className="space-y-2.5 rounded-md border border-border p-3">
            <legend className="px-1 text-xs font-semibold text-foreground">Sender Details</legend>
            <div>
              <label htmlFor="orig-name" className="block text-xs font-medium text-foreground">
                Sender Name *
              </label>
              <Input
                id="orig-name"
                value={origin.name}
                onChange={(e) => setOrigin({ ...origin, name: e.target.value })}
                required
                className="mt-1"
              />
            </div>
            <div>
              <label htmlFor="orig-phone" className="block text-xs font-medium text-foreground">
                Sender Mobile *
              </label>
              <Input
                id="orig-phone"
                type="tel"
                inputMode="numeric"
                maxLength={10}
                value={origin.phone}
                onChange={(e) => setOrigin({ ...origin, phone: e.target.value })}
                required
                className="mt-1"
              />
            </div>
            <div>
              <label htmlFor="orig-line1" className="block text-xs font-medium text-foreground">
                Address Line 1 *
              </label>
              <Input
                id="orig-line1"
                value={origin.line1}
                onChange={(e) => setOrigin({ ...origin, line1: e.target.value })}
                required
                className="mt-1"
              />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label htmlFor="orig-city" className="block text-xs font-medium text-foreground">
                  City *
                </label>
                <Input
                  id="orig-city"
                  value={origin.city}
                  onChange={(e) => setOrigin({ ...origin, city: e.target.value })}
                  required
                  className="mt-1"
                />
              </div>
              <div>
                <label htmlFor="orig-state" className="block text-xs font-medium text-foreground">
                  State *
                </label>
                <Input
                  id="orig-state"
                  value={origin.state}
                  onChange={(e) => setOrigin({ ...origin, state: e.target.value })}
                  required
                  className="mt-1"
                />
              </div>
              <div>
                <label htmlFor="orig-pin" className="block text-xs font-medium text-foreground">
                  Pincode *
                </label>
                <Input
                  id="orig-pin"
                  inputMode="numeric"
                  maxLength={6}
                  value={origin.pincode}
                  onChange={(e) => setOrigin({ ...origin, pincode: e.target.value })}
                  required
                  className="mt-1"
                />
              </div>
            </div>
          </fieldset>

          <fieldset className="space-y-2.5 rounded-md border border-border p-3">
            <legend className="px-1 text-xs font-semibold text-foreground">Receiver Details</legend>
            <div>
              <label htmlFor="dest-name" className="block text-xs font-medium text-foreground">
                Receiver Name *
              </label>
              <Input
                id="dest-name"
                value={destination.name}
                onChange={(e) => setDestination({ ...destination, name: e.target.value })}
                placeholder="Priya Mehta"
                required
                className="mt-1"
              />
            </div>
            <div>
              <label htmlFor="dest-phone" className="block text-xs font-medium text-foreground">
                Receiver Mobile *
              </label>
              <Input
                id="dest-phone"
                type="tel"
                inputMode="numeric"
                maxLength={10}
                value={destination.phone}
                onChange={(e) => setDestination({ ...destination, phone: e.target.value })}
                placeholder="9820012345"
                required
                className="mt-1"
              />
            </div>
            <div>
              <label htmlFor="dest-line1" className="block text-xs font-medium text-foreground">
                Address Line 1 *
              </label>
              <Input
                id="dest-line1"
                value={destination.line1}
                onChange={(e) => setDestination({ ...destination, line1: e.target.value })}
                placeholder="42 Lower Parel West"
                required
                className="mt-1"
              />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label htmlFor="dest-city" className="block text-xs font-medium text-foreground">
                  City *
                </label>
                <Input
                  id="dest-city"
                  value={destination.city}
                  onChange={(e) => setDestination({ ...destination, city: e.target.value })}
                  placeholder="Mumbai"
                  required
                  className="mt-1"
                />
              </div>
              <div>
                <label htmlFor="dest-state" className="block text-xs font-medium text-foreground">
                  State *
                </label>
                <Input
                  id="dest-state"
                  value={destination.state}
                  onChange={(e) => setDestination({ ...destination, state: e.target.value })}
                  placeholder="Maharashtra"
                  required
                  className="mt-1"
                />
              </div>
              <div>
                <label htmlFor="dest-pin" className="block text-xs font-medium text-foreground">
                  Pincode *
                </label>
                <Input
                  id="dest-pin"
                  inputMode="numeric"
                  maxLength={6}
                  value={destination.pincode}
                  onChange={(e) => setDestination({ ...destination, pincode: e.target.value })}
                  required
                  className="mt-1"
                />
              </div>
            </div>
          </fieldset>
        </div>

        <div
          className={`rounded-md border p-3 ${
            requiresEwayBill ? 'border-warning-border bg-warning' : 'border-border bg-surface-muted'
          }`}
        >
          <label htmlFor="checkout-eway" className="block text-xs font-semibold text-foreground">
            e-Way Bill Number {requiresEwayBill ? '(Required — 12 digits)' : '(Optional)'}
          </label>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            {requiresEwayBill
              ? `Declared value ₹${query.declaredValueInr.toLocaleString('en-IN')} exceeds ₹50,000 GST threshold.`
              : 'Required only when declared invoice value exceeds ₹50,000.'}
          </p>
          <Input
            id="checkout-eway"
            name="ewayBillNo"
            type="text"
            inputMode="numeric"
            maxLength={12}
            placeholder="123456789012"
            value={ewayBillNo}
            aria-invalid={ewayError ? 'true' : undefined}
            aria-describedby={ewayError ? 'checkout-eway-err' : undefined}
            onChange={(e) => {
              setEwayBillNo(e.target.value);
              if (ewayError) setEwayError(null);
            }}
            className="mt-1.5 bg-surface"
          />
          {ewayError && (
            <p id="checkout-eway-err" role="alert" className="mt-1 text-xs font-medium text-destructive">
              {ewayError}
            </p>
          )}
        </div>

        <div className="rounded-md border border-border bg-surface-muted p-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-muted-foreground">
              Available Wallet Balance:{' '}
              <strong className="text-foreground">₹{availableBalance.toFixed(2)}</strong>
            </span>
            <span className="font-semibold text-foreground">
              Payable: ₹{quote.finalPriceInr.toFixed(2)}
            </span>
          </div>
          {!hasSufficientWallet && query.paymentMode === 'PREPAID' && (
            <p className="mt-1 text-[11px] text-muted-foreground">
              Wallet balance is below ₹{quote.finalPriceInr.toFixed(2)} — use Pay via Gateway Stub
              &amp; Book below or top up in the Wallet tab.
            </p>
          )}
        </div>

        <div className="flex flex-col-reverse gap-2 border-t border-border pt-4 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" onClick={onClose} disabled={isSubmitting}>
            Cancel
          </Button>
          {query.paymentMode === 'PREPAID' && (
            <Button
              type="button"
              variant="secondary"
              disabled={isSubmitting}
              onClick={() => void submitBooking(true)}
            >
              <CreditCard className="h-4 w-4" aria-hidden="true" />
              {isSubmitting ? 'Processing...' : 'Pay via Gateway Stub & Book'}
            </Button>
          )}
          <Button type="submit" disabled={isSubmitting}>
            <Wallet className="h-4 w-4" aria-hidden="true" />
            {isSubmitting ? 'Booking...' : 'Book & Pay from Wallet'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
