import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  ConfirmCheckoutResponseDto,
  PublicCheckoutRatesResponseDto,
  PublicCheckoutSessionDto,
} from '@mca/shared';
import HostedCheckoutPage from '@/app/checkout/[token]/page';

vi.mock('next/navigation', () => ({
  useParams: () => ({ token: 'tok-allen-123' }),
}));

function makeSession(overrides: Partial<PublicCheckoutSessionDto> = {}): PublicCheckoutSessionDto {
  return {
    sessionToken: 'tok-allen-123',
    vendorBusinessName: 'Allen Kota Modules Store',
    externalOrderId: 'ALLEN-2026-1001',
    itemsSummary: 'Allen JEE Nurture Module Set (12 Books)',
    goodsAmountInr: '4500.00',
    pickupCity: 'Kota',
    pickupPincode: '324005',
    customerAddress: {
      name: 'Aarav Sharma',
      phone: '9829098765',
      line1: 'Hostel 304, Gopalpura',
      city: 'Jaipur',
      state: 'Rajasthan',
      pincode: '302001',
    },
    deadWeightKg: 4.5,
    dimensionsCm: { length: 36, width: 28, height: 24 },
    pieceCount: 1,
    declaredValueInr: 4500,
    isFragile: false,
    isCritical: false,
    isOdaPincode: false,
    deliveryVerificationMode: 'OTP_VERIFIED',
    insuranceOpted: false,
    allowCustomerOptionChanges: true,
    allowPrepaid: true,
    allowCod: true,
    billingMode: 'PREPAID_SPLIT',
    status: 'OPEN',
    expiresAt: new Date(Date.now() + 20 * 60 * 1000).toISOString(),
    completedAt: null,
    cancelUrl: 'https://store.allen-kota.in/cart',
    receipt: null,
    ...overrides,
  };
}

function makeRates(paymentMode: 'PREPAID' | 'COD'): PublicCheckoutRatesResponseDto {
  return {
    paymentMode,
    zone: 'ZONAL',
    eligibleCount: 1,
    ineligibleCount: 1,
    options: [
      {
        carrierId: 'car-bd',
        carrierCode: 'BLUEDART',
        carrierName: 'Blue Dart',
        segment: 'PARCEL',
        serviceType: 'SURFACE',
        serviceName: 'Blue Dart Surface',
        zone: 'ZONAL',
        chargeableWeightKg: 4.5,
        gstRatePct: 18,
        gstInr: paymentMode === 'COD' ? 32 : 24,
        finalPriceInr: paymentMode === 'COD' ? 210 : 160,
        eddMinDays: 2,
        eddMaxDays: 3,
        passThroughEdd: '2-3 business days',
        estimatedDeliveryDate: '2026-12-03',
        tags: ['RECOMMENDED', 'CHEAPEST'],
        recommendedScore: 95,
        insuranceFeeInr: 0,
        insuranceAvailable: true,
        effectiveCoverageCapInr: 10000,
        supportsFragile: true,
        supportsCriticalCargo: true,
        supportsOtpPod: true,
        supportsSignaturePhotoPod: true,
        supportsMultiPiece: true,
      },
    ],
    ineligibleCarriers: [
      {
        carrierId: 'car-xpb',
        carrierCode: 'XPRESSBEES',
        carrierName: 'Xpressbees',
        segment: 'PARCEL',
        missingCapabilities: [
          {
            code: 'OTP_POD_UNSUPPORTED',
            label: 'No OTP Verified POD',
            detail: 'Does not support OTP verified POD',
          },
        ],
      },
    ],
  };
}

describe('Hosted Student Delivery Checkout (/checkout/[token])', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('toggles Prepaid Split vs COD Split, renders capability separator & transparent split, and confirms dispatch', async () => {
    const receipt: ConfirmCheckoutResponseDto = {
      sessionToken: 'tok-allen-123',
      externalOrderId: 'ALLEN-2026-1001',
      orderNumber: 'MCA-20261130-ABCD',
      awbNumber: 'BD-9988776655',
      carrierCode: 'BLUEDART',
      carrierName: 'Blue Dart',
      paymentFlow: 'COD_SPLIT',
      goodsAmountInr: '4500.00',
      deliveryFeeInr: '210.00',
      totalCollectedInr: '4710.00',
      pgVendorTransferRef: null,
      trackingUrl: '/track/BD-9988776655',
      returnUrlWithParams: 'https://store.allen-kota.in/thank-you?awbNumber=BD-9988776655',
      idempotentReplay: false,
    };

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/rates')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { paymentMode?: 'PREPAID' | 'COD' };
        return new Response(JSON.stringify(makeRates(body.paymentMode ?? 'PREPAID')), {
          status: 200,
        });
      }
      if (url.endsWith('/confirm')) {
        return new Response(JSON.stringify(receipt), { status: 200 });
      }
      return new Response(JSON.stringify({ session: makeSession() }), { status: 200 });
    });

    const user = userEvent.setup();
    render(<HostedCheckoutPage />);

    expect(
      await screen.findByText(/Delivery powered by MCA Kota Hub for Allen Kota Modules Store/i),
    ).toBeInTheDocument();

    // Wait for initial PREPAID rates
    expect((await screen.findAllByText(/₹4,660\.00/)).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/Instant split settlement: ₹4,500\.00 directly/i)).toBeInTheDocument();
    expect(screen.getByText(/Other Carriers — Missing Requested Requirements/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Unavailable' })).toBeDisabled();

    // Toggle to Cash on Delivery (COD)
    await user.click(screen.getByRole('button', { name: /Cash on Delivery/i }));
    await waitFor(() =>
      expect(screen.getByText(/Collect ₹4,710\.00 at doorstep/i)).toBeInTheDocument(),
    );

    // Confirm COD dispatch
    await user.click(screen.getByRole('button', { name: /Confirm COD Order \(₹4,710\.00\)/i }));

    expect(await screen.findByText('BD-9988776655')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Track Parcel Live/i })).toHaveAttribute(
      'href',
      '/track/BD-9988776655',
    );
    expect(screen.getByRole('link', { name: /Return to Allen Kota Modules Store/i })).toHaveAttribute(
      'href',
      'https://store.allen-kota.in/thank-you?awbNumber=BD-9988776655',
    );
    expect(fetchMock).toHaveBeenCalled();
  });

  it('hides payment toggle and displays enterprise corporate billing banner for VENDOR_WALLET sessions', async () => {
    const walletReceipt: ConfirmCheckoutResponseDto = {
      sessionToken: 'tok-allen-123',
      externalOrderId: 'ALLEN-2026-1001',
      orderNumber: 'MCA-20261130-CORP',
      awbNumber: 'BD-CORP-1001',
      carrierCode: 'BLUEDART',
      carrierName: 'Blue Dart',
      paymentFlow: 'VENDOR_WALLET',
      goodsAmountInr: '4500.00',
      deliveryFeeInr: '160.00',
      totalCollectedInr: '160.00',
      pgVendorTransferRef: null,
      trackingUrl: '/track/BD-CORP-1001',
      returnUrlWithParams: null,
      idempotentReplay: false,
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/rates')) {
        return new Response(JSON.stringify(makeRates('PREPAID')), { status: 200 });
      }
      if (url.endsWith('/confirm')) {
        return new Response(JSON.stringify(walletReceipt), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          session: makeSession({ billingMode: 'VENDOR_WALLET', allowCod: false }),
        }),
        { status: 200 },
      );
    });

    const user = userEvent.setup();
    render(<HostedCheckoutPage />);

    expect(
      await screen.findByText(/Shipping billed directly to Allen Kota Modules Store's corporate account/i),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Cash on Delivery/i })).not.toBeInTheDocument();

    const confirmBtn = await screen.findByRole('button', { name: /Confirm Delivery Option/i });
    await user.click(confirmBtn);

    expect(await screen.findByText('BD-CORP-1001')).toBeInTheDocument();
  });
});
