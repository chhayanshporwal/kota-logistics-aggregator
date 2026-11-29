import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  HubCounterBookingsResponseDto,
  RateCompareResponseDto,
  ShipmentDto,
  WalkInCounterBookingResponseDto,
} from '@mca/shared';
import { clearAuthSession, setAuthSession } from '@/lib/api';
import { WalkInCounterTab } from '@/components/hub/WalkInCounterTab';

function makeCounterShipment(overrides: Partial<ShipmentDto> = {}): ShipmentDto {
  return {
    id: 'ship-cnt-1',
    orderNumber: 'MCA-20261128-CNT1',
    userId: 'walkin-1',
    carrierId: 'car-dtdc',
    carrierCode: 'DTDC',
    carrierName: 'DTDC',
    awbNumber: 'DTDC-CNT-9001',
    direction: 'FORWARD',
    serviceType: 'SURFACE',
    fulfillmentMode: 'HUB_DROP',
    paymentMode: 'PREPAID',
    codAmount: null,
    declaredValue: '1500.00',
    ewayBillNo: null,
    originJson: {
      name: 'Rakesh Walkin',
      phone: '9829011122',
      line1: 'Kota Hub Counter',
      city: 'Kota',
      state: 'Rajasthan',
      pincode: '324005',
    },
    destJson: {
      name: 'Suresh Jaipur',
      phone: '9828033344',
      line1: '22 C-Scheme',
      city: 'Jaipur',
      state: 'Rajasthan',
      pincode: '302001',
    },
    declaredWeightKg: '1.000',
    dimensionsJson: null,
    chargeableWeightKg: '1.000',
    actualHubWeightKg: '1.000',
    carrierCostInr: '75.00',
    codFeeInr: '0.00',
    customerPriceInr: '125.00',
    gstInr: '19.07',
    passThroughEdd: '2-3 business days',
    routingCode: 'JAI-302',
    canonicalStatus: 'RECEIVED_AT_HUB',
    labelUrl: '/api/v1/shipments/ship-cnt-1/label',
    parentShipmentId: null,
    isExternalReturn: false,
    externalLabelRef: null,
    bookingChannel: 'HUB_COUNTER',
    bookedByStaffName: 'Kota Hub Operator',
    counterPaymentMode: 'UPI',
    counterPaymentRef: 'UPI-TXN-7788',
    createdAt: '2026-11-28T05:00:00.000Z',
    updatedAt: '2026-11-28T05:00:00.000Z',
    ...overrides,
  };
}

const RATES_MOCK: RateCompareResponseDto = {
  pricingTier: 'RETAIL',
  originPincode: '324005',
  destinationPincode: '302001',
  zone: 'ZONAL',
  options: [
    {
      carrierId: 'car-dtdc',
      carrierCode: 'DTDC',
      carrierName: 'DTDC',
      segment: 'PARCEL',
      integrationMode: 'API',
      source: 'API',
      serviceType: 'SURFACE',
      serviceName: 'DTDC Surface',
      zone: 'ZONAL',
      chargeableWeightKg: 1.0,
      baseFreightInr: 65,
      fuelSurchargeInr: 10,
      carrierCostInr: 75,
      codFeeInr: 0,
      hubHandlingFeeInr: 15,
      platformMarkupInr: 15.93,
      subtotalInr: 105.93,
      gstRatePct: 18,
      gstInr: 19.07,
      finalPriceInr: 125.0,
      eddMinDays: 2,
      eddMaxDays: 3,
      passThroughEdd: '2-3 business days',
      estimatedDeliveryDate: '2026-12-01',
      tags: ['CHEAPEST', 'RECOMMENDED'],
      recommendedScore: 95,
    },
    {
      carrierId: 'car-bd',
      carrierCode: 'BLUEDART',
      carrierName: 'Blue Dart',
      segment: 'PARCEL',
      integrationMode: 'API',
      source: 'API',
      serviceType: 'AIR',
      serviceName: 'Blue Dart Air',
      zone: 'ZONAL',
      chargeableWeightKg: 1.0,
      baseFreightInr: 140,
      fuelSurchargeInr: 20,
      carrierCostInr: 160,
      codFeeInr: 0,
      hubHandlingFeeInr: 15,
      platformMarkupInr: 28.39,
      subtotalInr: 203.39,
      gstRatePct: 18,
      gstInr: 36.61,
      finalPriceInr: 240.0,
      eddMinDays: 1,
      eddMaxDays: 1,
      passThroughEdd: '1 business day',
      estimatedDeliveryDate: '2026-11-29',
      tags: [],
      recommendedScore: 80,
    },
  ],
  skippedCarriers: [],
  warnings: [],
};

describe('WalkInCounterTab (/hub Walk-In Counter POS)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    clearAuthSession();
    setAuthSession('hub-tok', 'hub-ref', {
      id: 'staff-1',
      role: 'HUB_OPERATOR',
      name: 'Kota Hub Operator',
      email: 'staff@mca-kota.in',
      phone: '9000000002',
      kycStatus: 'APPROVED',
      isActive: true,
    });
  });

  it('filters/sorts Step 1 quotes, resets Step 2 after booking, refreshes shift totals, downloads PDFs, and cancels via confirmation modal', async () => {
    const emptyShift: HubCounterBookingsResponseDto = {
      bookings: [],
      summary: {
        window: 'today',
        totalCount: 0,
        cancelledCount: 0,
        totalCollectedInr: '0.00',
        refundedTotalInr: '0.00',
        cashTotalInr: '0.00',
        upiTotalInr: '0.00',
        cardTotalInr: '0.00',
      },
      pagination: { page: 1, limit: 20, total: 0, totalPages: 1 },
    };

    const bookedResp: WalkInCounterBookingResponseDto = {
      shipment: makeCounterShipment(),
      invoice: {
        id: 'inv-cnt-1',
        invoiceNumber: 'MCA/2026/00099',
        shipmentId: 'ship-cnt-1',
        orderNumber: 'MCA-20261128-CNT1',
        awbNumber: 'DTDC-CNT-9001',
        userId: 'walkin-1',
        sacCode: '996812',
        sellerGstin: '08AAACM1234F1Z2',
        buyerGstin: null,
        placeOfSupplyCode: '08',
        isIntraState: true,
        taxableAmountInr: '105.93',
        cgstInr: '9.54',
        sgstInr: '9.53',
        igstInr: '0.00',
        totalAmountInr: '125.00',
        pdfUrl: '/api/v1/shipments/ship-cnt-1/invoice',
        issuedAt: '2026-11-28T05:00:00.000Z',
      },
      idempotentReplay: false,
    };

    const populatedShift: HubCounterBookingsResponseDto = {
      bookings: [makeCounterShipment()],
      summary: {
        window: 'today',
        totalCount: 1,
        cancelledCount: 0,
        totalCollectedInr: '125.00',
        refundedTotalInr: '0.00',
        cashTotalInr: '0.00',
        upiTotalInr: '125.00',
        cardTotalInr: '0.00',
      },
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
    };

    const cancelledShift: HubCounterBookingsResponseDto = {
      bookings: [makeCounterShipment({ canonicalStatus: 'CANCELLED' })],
      summary: {
        window: 'today',
        totalCount: 0,
        cancelledCount: 1,
        totalCollectedInr: '0.00',
        refundedTotalInr: '125.00',
        cashTotalInr: '0.00',
        upiTotalInr: '0.00',
        cardTotalInr: '0.00',
      },
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
    };

    const createObjectUrlSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:mock-counter-pdf');
    const revokeObjectUrlSpy = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => undefined);

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify(emptyShift), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(RATES_MOCK), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(bookedResp), { status: 201 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(populatedShift), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(new Blob(['%PDF-1.4'], { type: 'application/pdf' }), {
          status: 200,
          headers: { 'Content-Disposition': 'inline; filename="DTDC-CNT-9001.pdf"' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(new Blob(['%PDF-1.4'], { type: 'application/pdf' }), {
          status: 200,
          headers: { 'Content-Disposition': 'attachment; filename="invoice-MCA-2026-00099.pdf"' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            shipment: makeCounterShipment({ canonicalStatus: 'CANCELLED' }),
            refundedInr: '125.00',
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify(cancelledShift), { status: 200 }));

    const user = userEvent.setup();
    render(<WalkInCounterTab />);

    expect(
      await screen.findByText(/No walk-in counter bookings found for this shift window/i),
    ).toBeInTheDocument();

    // Step 1: Compare retail rates & test Search / Sort / Top Picks toolbar
    await user.click(screen.getByRole('button', { name: /Compare Retail Rates/i }));
    expect(await screen.findByText('Showing 2 of 2 quotes')).toBeInTheDocument();

    // Toggle Top Picks -> hides Blue Dart (0 tags), shows 1 of 2
    await user.click(screen.getByRole('button', { name: /Top Picks/i }));
    expect(screen.getByText('Showing 1 of 2 quotes')).toBeInTheDocument();
    expect(screen.queryByText(/Blue Dart \(BLUEDART\)/)).not.toBeInTheDocument();

    // Turn off Top Picks, sort Price High -> Low, and search Blue Dart
    await user.click(screen.getByRole('button', { name: /Top Picks/i }));
    await user.selectOptions(screen.getByLabelText(/Sort counter quotes/i), 'PRICE_DESC');
    await user.type(screen.getByLabelText(/Filter counter carriers by name or code/i), 'Blue');
    expect(screen.getByText('Showing 1 of 2 quotes')).toBeInTheDocument();
    expect(screen.getByText(/Blue Dart \(BLUEDART\)/)).toBeInTheDocument();

    // Reset quote filters back to both options
    await user.click(screen.getByRole('button', { name: /Reset/i }));
    expect(screen.getByText('Showing 2 of 2 quotes')).toBeInTheDocument();

    // Step 2: Fill sender, receiver, and UPI payment
    await user.type(screen.getByLabelText(/Sender Name/i), 'Rakesh Walkin');
    await user.type(screen.getByLabelText(/Sender Mobile/i), '9829011122');
    await user.type(screen.getByLabelText(/Receiver Name/i), 'Suresh Jaipur');
    await user.type(screen.getByLabelText(/Receiver Mobile/i), '9828033344');
    await user.type(screen.getByLabelText(/Receiver Address Line 1/i), '22 C-Scheme');
    await user.type(screen.getByLabelText(/Receiver City/i), 'Jaipur');
    await user.type(screen.getByLabelText(/Receiver State/i), 'Rajasthan');

    await user.selectOptions(screen.getByLabelText(/Counter Payment Mode/i), 'UPI');
    await user.type(screen.getByLabelText(/Payment Reference/i), 'UPI-TXN-7788');

    await user.click(screen.getByRole('button', { name: /Collect Payment & Book/i }));

    // Step 3: Receipt banner visible + Step 1 & Step 2 completely reset + shift totals refreshed
    const receiptSection = await screen.findByLabelText('Counter booking receipt');
    expect(within(receiptSection).getByText(/MCA-20261128-CNT1/)).toBeInTheDocument();
    expect(within(receiptSection).getByText(/MCA\/2026\/00099/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Sender Name/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Showing .* quotes/)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/Dest Pincode/i)).toHaveValue('');

    const shiftSummary = screen.getByLabelText('Counter shift collection summary');
    expect(within(shiftSummary).getAllByText('₹125.00')).toHaveLength(2); // Total Collected + UPI

    // Verify Idempotency-Key sent on POST /hub/counter/book
    const bookCall = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).endsWith('/api/v1/hub/counter/book') && init?.method === 'POST',
    );
    expect(bookCall).toBeDefined();
    expect(new Headers(bookCall![1]?.headers).get('Idempotency-Key')).toBeTruthy();

    // Print Label & Invoice
    await user.click(within(receiptSection).getByRole('button', { name: /4×6 Label PDF/i }));
    await user.click(within(receiptSection).getByRole('button', { name: /GST Invoice PDF/i }));
    await waitFor(() => expect(createObjectUrlSpy).toHaveBeenCalledTimes(2));
    expect(revokeObjectUrlSpy).toHaveBeenCalledTimes(2);

    // Cancel booking from Recent Counter Bookings via confirmation Dialog
    const cancelButtons = screen.getAllByRole('button', { name: /^Cancel$/i });
    await user.click(cancelButtons[0]);

    const dialog = await screen.findByRole('dialog');
    await user.type(
      within(dialog).getByLabelText(/Cancellation Reason/i),
      'Customer cancelled at desk',
    );
    await user.click(within(dialog).getByRole('button', { name: /Confirm Cancellation/i }));

    expect(
      await screen.findByText(/Cancelled MCA-20261128-CNT1 .* Refunded ₹125\.00/i),
    ).toBeInTheDocument();
    expect(within(shiftSummary).getByText('1 cancelled')).toBeInTheDocument();
  }, 15000);

  it('supports capability/FOV requirements, separated ineligible carriers UI, and Tamper-Evident Seal on Step 2', async () => {
    const emptyShift: HubCounterBookingsResponseDto = {
      bookings: [],
      summary: {
        window: 'today',
        totalCount: 0,
        cancelledCount: 0,
        totalCollectedInr: '0.00',
        refundedTotalInr: '0.00',
        cashTotalInr: '0.00',
        upiTotalInr: '0.00',
        cardTotalInr: '0.00',
      },
      pagination: { page: 1, limit: 20, total: 0, totalPages: 0 },
    };

    const rateWithIneligible: RateCompareResponseDto = {
      ...RATES_MOCK,
      options: [RATES_MOCK.options[0]],
      ineligibleCarriers: [
        {
          carrierId: 'car-trackon',
          carrierCode: 'TRACKON',
          carrierName: 'Trackon',
          segment: 'PARCEL',
          missingCapabilities: [
            {
              code: 'CRITICAL_UNSUPPORTED',
              label: 'No Critical / High-Security',
              detail: 'Unsupported',
            },
          ],
        },
      ],
    };

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify(emptyShift), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(rateWithIneligible), { status: 200 }));

    const user = userEvent.setup();
    render(<WalkInCounterTab />);

    await screen.findByText(/No walk-in counter bookings found for this shift window/i);
    await user.click(screen.getByLabelText(/Critical \/ High-Security/i));
    await user.click(screen.getByRole('button', { name: /Compare Retail Rates/i }));

    expect(
      await screen.findByText(/Other Carriers — Missing Requested Requirements \(1\)/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/✗ No Critical \/ High-Security/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Tamper-Evident Seal #/i)).toBeInTheDocument();

    const compareCall = fetchMock.mock.calls.find(([u]) => String(u).includes('/api/v1/rates/compare'));
    const body = JSON.parse(compareCall![1]?.body as string);
    expect(body.isCritical).toBe(true);
  });
});
