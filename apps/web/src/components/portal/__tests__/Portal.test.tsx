import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { RateCompareResponseDto, ShipmentDto, WalletDto } from '@mca/shared';
import { clearAuthSession, setAuthSession } from '@/lib/api';
import PortalPage from '@/app/portal/page';

const mockPush = vi.fn();
const mockReplace = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
}));

function makeWallet(balance = '5000.00'): WalletDto {
  return {
    id: 'wal-1',
    userId: 'user-1',
    balanceInr: balance,
    holdAmountInr: '0.00',
    creditLimitInr: '0.00',
    availableBalanceInr: balance,
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function makeRateResponse(): RateCompareResponseDto {
  return {
    pricingTier: 'RETAIL',
    originPincode: '324005',
    destinationPincode: '400001',
    zone: 'METRO',
    warnings: [],
    skippedCarriers: [],
    options: [
      {
        carrierId: 'car-1',
        carrierCode: 'DTDC',
        carrierName: 'DTDC',
        segment: 'PARCEL',
        integrationMode: 'API',
        source: 'API',
        serviceType: 'SURFACE',
        serviceName: 'DTDC Surface',
        zone: 'METRO',
        chargeableWeightKg: 1,
        baseFreightInr: 70,
        fuelSurchargeInr: 7,
        carrierCostInr: 77,
        codFeeInr: 0,
        hubHandlingFeeInr: 15,
        platformMarkupInr: 11.55,
        subtotalInr: 103.55,
        gstRatePct: 18,
        gstInr: 18.64,
        finalPriceInr: 122.19,
        eddMinDays: 3,
        eddMaxDays: 4,
        passThroughEdd: '3-4 business days',
        estimatedDeliveryDate: '2026-01-09',
        tags: ['CHEAPEST', 'RECOMMENDED'],
        recommendedScore: 95,
      },
      {
        carrierId: 'car-2',
        carrierCode: 'BLUEDART',
        carrierName: 'Blue Dart',
        segment: 'PARCEL',
        integrationMode: 'API',
        source: 'API',
        serviceType: 'AIR',
        serviceName: 'Blue Dart Air Express',
        zone: 'METRO',
        chargeableWeightKg: 1,
        baseFreightInr: 110,
        fuelSurchargeInr: 11,
        carrierCostInr: 121,
        codFeeInr: 0,
        hubHandlingFeeInr: 15,
        platformMarkupInr: 18.15,
        subtotalInr: 154.15,
        gstRatePct: 18,
        gstInr: 27.75,
        finalPriceInr: 181.9,
        eddMinDays: 1,
        eddMaxDays: 2,
        passThroughEdd: '1-2 business days',
        estimatedDeliveryDate: '2026-01-07',
        tags: ['FASTEST'],
        recommendedScore: 84,
      },
    ],
  };
}

function makeShipment(overrides: Partial<ShipmentDto> = {}): ShipmentDto {
  return {
    id: 'ship-1',
    orderNumber: 'MCA-20260105-ABCD1234',
    userId: 'user-1',
    carrierId: 'car-1',
    carrierCode: 'DTDC',
    carrierName: 'DTDC',
    awbNumber: 'DTDC-1234567890',
    direction: 'FORWARD',
    serviceType: 'SURFACE',
    fulfillmentMode: 'HUB_DROP',
    paymentMode: 'PREPAID',
    codAmount: null,
    declaredValue: '65000.00',
    ewayBillNo: '123456789012',
    originJson: {
      name: 'Kota Sender',
      phone: '9829012345',
      line1: 'Shop 12',
      city: 'Kota',
      state: 'Rajasthan',
      pincode: '324005',
    },
    destJson: {
      name: 'Priya Mehta',
      phone: '9820012345',
      line1: '42 Lower Parel',
      city: 'Mumbai',
      state: 'Maharashtra',
      pincode: '400001',
    },
    declaredWeightKg: '1.000',
    dimensionsJson: null,
    chargeableWeightKg: '1.000',
    actualHubWeightKg: null,
    carrierCostInr: '77.00',
    codFeeInr: null,
    customerPriceInr: '122.19',
    gstInr: '18.64',
    passThroughEdd: '3-4 business days',
    routingCode: 'MET-400',
    canonicalStatus: 'LABEL_GENERATED',
    labelUrl: '/api/v1/shipments/ship-1/label',
    parentShipmentId: null,
    isExternalReturn: false,
    externalLabelRef: null,
    bookingChannel: 'PORTAL',
    bookedByStaffName: null,
    counterPaymentMode: null,
    counterPaymentRef: null,
    createdAt: '2026-01-05T09:00:00.000Z',
    updatedAt: '2026-01-05T09:00:00.000Z',
    ...overrides,
  };
}

describe('Customer & Vendor Portal (/portal)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockPush.mockReset();
    mockReplace.mockReset();
    clearAuthSession();
  });

  it('allows Guest users to compare rates with smart badges and routes Sign in to Book to /login?next=/portal', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify(makeRateResponse()), { status: 200 }),
    );

    const user = userEvent.setup();
    render(<PortalPage />);

    expect(screen.getByText('Guest Mode')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Compare Carrier Rates/i }));

    expect(await screen.findByText('DTDC')).toBeInTheDocument();
    expect(screen.getByText('Blue Dart')).toBeInTheDocument();
    expect(screen.getByText('Cheapest')).toBeInTheDocument();
    expect(screen.getByText('Fastest')).toBeInTheDocument();
    expect(screen.getByText('Recommended')).toBeInTheDocument();
    expect(screen.getByText(/3-4 business days/)).toBeInTheDocument();
    expect(screen.getByText('₹122.19')).toBeInTheDocument();

    // Verify no Authorization header was sent in guest mode
    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get('Authorization')).toBeNull();

    const signInButtons = screen.getAllByRole('button', { name: /Sign in to Book/i });
    await user.click(signInButtons[0]);
    expect(mockPush).toHaveBeenCalledWith('/login?next=/portal');
  });

  it('enforces mandatory 12-digit e-Way Bill when declaredValue > 50,000 in Checkout and submits HUB_DROP booking', async () => {
    setAuthSession('user-tok', 'user-ref', {
      id: 'user-1',
      role: 'VENDOR',
      name: 'Kota Traders',
      email: 'vendor@mca-kota.in',
      phone: '9829012345',
      kycStatus: 'APPROVED',
      isActive: true,
    });

    const bookedShipment = makeShipment();
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ wallet: makeWallet('5000.00') }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            entries: [],
            pagination: { page: 1, limit: 15, total: 0, totalPages: 0 },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            shipments: [],
            pagination: { page: 1, limit: 25, total: 0, totalPages: 0 },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify(makeRateResponse()), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            shipment: bookedShipment,
            wallet: makeWallet('4877.81'),
            idempotentReplay: false,
          }),
          { status: 201 },
        ),
      )
      // Reload wallet after booking
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ wallet: makeWallet('4877.81') }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            entries: [],
            pagination: { page: 1, limit: 15, total: 0, totalPages: 0 },
          }),
          { status: 200 },
        ),
      );

    const user = userEvent.setup();
    render(<PortalPage />);

    const declaredInput = screen.getByLabelText(/Declared Value/i);
    await user.clear(declaredInput);
    await user.type(declaredInput, '65000');
    await user.click(screen.getByRole('button', { name: /Compare Carrier Rates/i }));

    const bookButtons = await screen.findAllByRole('button', { name: /Book Shipment/i });
    await user.click(bookButtons[0]);

    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByLabelText(/Kota Hub Drop-off/i));
    await user.type(within(dialog).getByLabelText(/Receiver Name/i), 'Priya Mehta');
    await user.type(within(dialog).getByLabelText(/Receiver Mobile/i), '9820012345');
    await user.type(within(dialog).getByLabelText(/^Address Line 1 \*$/i, { selector: '#dest-line1' }), '42 Lower Parel');
    await user.type(within(dialog).getByLabelText(/^City \*$/i, { selector: '#dest-city' }), 'Mumbai');
    await user.type(within(dialog).getByLabelText(/^State \*$/i, { selector: '#dest-state' }), 'Maharashtra');

    // Attempt booking without e-Way Bill -> blocked inline
    await user.click(within(dialog).getByRole('button', { name: /Book & Pay from Wallet/i }));
    expect(
      await within(dialog).findByText(/12-digit numeric e-Way Bill number is mandatory/i),
    ).toBeInTheDocument();

    await user.type(within(dialog).getByLabelText(/e-Way Bill Number/i), '123456789012');
    await user.click(within(dialog).getByRole('button', { name: /Book & Pay from Wallet/i }));

    await waitFor(() => {
      const shipmentPost = fetchMock.mock.calls.find(
        ([url, init]) => String(url).endsWith('/api/v1/shipments') && init?.method === 'POST',
      );
      expect(shipmentPost).toBeDefined();
      const headers = new Headers(shipmentPost![1]?.headers);
      expect(headers.get('Idempotency-Key')).toBeTruthy();
      const body = JSON.parse(shipmentPost![1]?.body as string);
      expect(body.fulfillmentMode).toBe('HUB_DROP');
      expect(body.ewayBillNo).toBe('123456789012');
    });

    expect(await screen.findAllByText(/DTDC-1234567890/)).not.toHaveLength(0);
  });

  it('downloads 4x6 PDF label via Bearer header and cancels shipment with wallet refund', async () => {
    setAuthSession('user-tok', 'user-ref', {
      id: 'user-1',
      role: 'VENDOR',
      name: 'Kota Traders',
      email: 'vendor@mca-kota.in',
      phone: '9829012345',
      kycStatus: 'APPROVED',
      isActive: true,
    });

    const initialShipment = makeShipment({ canonicalStatus: 'LABEL_GENERATED' });
    const cancelledShipment = makeShipment({ canonicalStatus: 'CANCELLED' });

    const createObjectUrlSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:mock-label-url');
    const revokeObjectUrlSpy = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => undefined);

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ wallet: makeWallet('4877.81') }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            entries: [],
            pagination: { page: 1, limit: 15, total: 0, totalPages: 0 },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            shipments: [initialShipment],
            pagination: { page: 1, limit: 25, total: 1, totalPages: 1 },
          }),
          { status: 200 },
        ),
      )
      // Claims fetch triggered on Shipments tab click
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            claims: [],
            pagination: { page: 1, limit: 25, total: 0, totalPages: 0 },
          }),
          { status: 200 },
        ),
      )
      // Label PDF blob download
      .mockResolvedValueOnce(
        new Response(new Blob(['%PDF-1.4 mock'], { type: 'application/pdf' }), {
          status: 200,
          headers: {
            'Content-Type': 'application/pdf',
            'Content-Disposition': 'inline; filename="DTDC-1234567890.pdf"',
          },
        }),
      )
      // Cancel & refund
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            shipment: cancelledShipment,
            refundedInr: '122.19',
            wallet: makeWallet('5000.00'),
          }),
          { status: 200 },
        ),
      )
      // Wallet refresh after cancel
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ wallet: makeWallet('5000.00') }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            entries: [],
            pagination: { page: 1, limit: 15, total: 0, totalPages: 0 },
          }),
          { status: 200 },
        ),
      );

    const user = userEvent.setup();
    render(<PortalPage />);

    await user.click(screen.getByRole('tab', { name: /Shipments/i }));
    expect(await screen.findAllByText('DTDC-1234567890')).not.toHaveLength(0);

    // Download 4x6 Label via Bearer header (never query param)
    const downloadBtns = screen.getAllByRole('button', { name: /4×6 Label/i });
    await user.click(downloadBtns[0]);

    await waitFor(() => expect(createObjectUrlSpy).toHaveBeenCalledTimes(1));
    const labelCall = fetchMock.mock.calls.find(([url]) =>
      String(url).includes('/api/v1/shipments/ship-1/label'),
    );
    expect(labelCall).toBeDefined();
    expect(String(labelCall![0])).not.toContain('token=');
    expect(new Headers(labelCall![1]?.headers).get('Authorization')).toBe('Bearer user-tok');
    expect(revokeObjectUrlSpy).toHaveBeenCalled();

    // Cancel & Refund
    const cancelBtns = screen.getAllByRole('button', { name: /Cancel & Refund/i });
    await user.click(cancelBtns[0]);

    expect(
      await screen.findByText(/refunded ₹122\.19 to your wallet/i),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Available wallet balance')).toHaveTextContent('₹5000.00');
  });

  it('filters quotes by carrier/service/top-picks and sorts dynamically', async () => {
    const rateRes = makeRateResponse();
    rateRes.options.push({
      ...rateRes.options[0],
      carrierId: 'car-3',
      carrierCode: 'DELHIVERY',
      carrierName: 'Delhivery',
      serviceType: 'SURFACE',
      serviceName: 'Delhivery Surface',
      finalPriceInr: 150,
      eddMinDays: 2,
      eddMaxDays: 3,
      passThroughEdd: '2-3 business days',
      tags: [],
      recommendedScore: 70,
    });

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify(rateRes), { status: 200 }),
    );

    const user = userEvent.setup();
    render(<PortalPage />);

    await user.click(screen.getByRole('button', { name: /Compare Carrier Rates/i }));
    expect(await screen.findByText('Showing 3 of 3 quotes')).toBeInTheDocument();

    // Filter by AIR -> only Blue Dart
    await user.selectOptions(screen.getByLabelText('Filter by service type'), 'AIR');
    expect(screen.getByText('Showing 1 of 3 quotes')).toBeInTheDocument();
    expect(screen.getByText('Blue Dart')).toBeInTheDocument();
    expect(screen.queryByText('DTDC')).not.toBeInTheDocument();

    // Search mismatch -> empty-filter state + Reset Filters
    const searchInput = screen.getByLabelText('Filter carriers by name or code');
    await user.type(searchInput, 'NONEXISTENT');
    expect(
      await screen.findByText('No carrier quotes match your active filters.'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Reset Filters/i }));
    expect(screen.getByText('Showing 3 of 3 quotes')).toBeInTheDocument();

    // Top Picks toggle -> excludes untagged Delhivery
    await user.click(screen.getByRole('button', { name: /Top Picks/i }));
    expect(screen.getByText('Showing 2 of 3 quotes')).toBeInTheDocument();
    expect(screen.queryByText('Delhivery')).not.toBeInTheDocument();

    // Sort by Fastest Delivery (EDD) -> Blue Dart (1-2d) comes before DTDC (3-4d)
    await user.selectOptions(screen.getByLabelText('Sort carrier quotes'), 'FASTEST');
    const headings = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(headings).toEqual(['Blue Dart', 'DTDC']);
  });

  it('downloads GST Tax Invoice PDF via Bearer header from ShipmentsTab', async () => {
    setAuthSession('user-tok', 'user-ref', {
      id: 'user-1',
      role: 'VENDOR',
      name: 'Kota Traders',
      email: 'vendor@mca-kota.in',
      phone: '9829012345',
      kycStatus: 'APPROVED',
      isActive: true,
    });

    const shipment = makeShipment({ canonicalStatus: 'DELIVERED' });

    const createObjectUrlSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:mock-invoice-url');
    const revokeObjectUrlSpy = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => undefined);

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ wallet: makeWallet('5000.00') }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            entries: [],
            pagination: { page: 1, limit: 15, total: 0, totalPages: 0 },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            shipments: [shipment],
            pagination: { page: 1, limit: 25, total: 1, totalPages: 1 },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            claims: [],
            pagination: { page: 1, limit: 25, total: 0, totalPages: 0 },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(new Blob(['%PDF-1.4 mock invoice'], { type: 'application/pdf' }), {
          status: 200,
          headers: {
            'Content-Type': 'application/pdf',
            'Content-Disposition': 'attachment; filename="invoice-INV-FY2627-000001.pdf"',
          },
        }),
      );

    const user = userEvent.setup();
    render(<PortalPage />);

    await user.click(screen.getByRole('tab', { name: /Shipments/i }));
    expect(await screen.findAllByText('DTDC-1234567890')).not.toHaveLength(0);

    const invoiceBtns = screen.getAllByRole('button', { name: /Tax Invoice/i });
    await user.click(invoiceBtns[0]);

    await waitFor(() => expect(createObjectUrlSpy).toHaveBeenCalledTimes(1));
    const invoiceCall = fetchMock.mock.calls.find(([url]) =>
      String(url).includes('/api/v1/shipments/ship-1/invoice'),
    );
    expect(invoiceCall).toBeDefined();
    expect(String(invoiceCall![0])).not.toContain('token=');
    expect(new Headers(invoiceCall![1]?.headers).get('Authorization')).toBe('Bearer user-tok');
    expect(revokeObjectUrlSpy).toHaveBeenCalled();
  });

  it('files an insurance claim on a LOST_OR_DAMAGED shipment from ShipmentsTab with Idempotency-Key', async () => {
    setAuthSession('user-tok', 'user-ref', {
      id: 'user-1',
      role: 'VENDOR',
      name: 'Kota Traders',
      email: 'vendor@mca-kota.in',
      phone: '9829012345',
      kycStatus: 'APPROVED',
      isActive: true,
    });

    const lostShipment = makeShipment({
      canonicalStatus: 'LOST_OR_DAMAGED',
      declaredValue: '2500.00',
    });

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ wallet: makeWallet('5000.00') }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            entries: [],
            pagination: { page: 1, limit: 15, total: 0, totalPages: 0 },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            shipments: [lostShipment],
            pagination: { page: 1, limit: 25, total: 1, totalPages: 1 },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            claims: [],
            pagination: { page: 1, limit: 25, total: 0, totalPages: 0 },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            claim: {
              id: 'clm-1',
              claimNumber: 'CLM-20261128-ABC123',
              shipmentId: lostShipment.id,
              orderNumber: lostShipment.orderNumber,
              awbNumber: lostShipment.awbNumber,
              userId: 'user-1',
              carrierId: 'car-1',
              carrierCode: 'DTDC',
              carrierName: 'DTDC',
              reason: 'LOST',
              description: 'Lost at Jaipur hub',
              evidenceUrls: [],
              declaredValueInr: '2500.00',
              claimedAmountInr: '1500.00',
              liabilityCapInr: '1500.00',
              approvedAmountInr: null,
              status: 'SUBMITTED',
              adminNotes: null,
              reviewedBy: null,
              reviewedAt: null,
              paidAt: null,
              createdAt: '2026-11-28T00:00:00.000Z',
              updatedAt: '2026-11-28T00:00:00.000Z',
            },
            idempotentReplay: false,
          }),
          { status: 201 },
        ),
      );

    const user = userEvent.setup();
    render(<PortalPage />);

    await user.click(screen.getByRole('tab', { name: /Shipments/i }));
    expect(await screen.findAllByText('DTDC-1234567890')).not.toHaveLength(0);

    const fileBtns = screen.getAllByRole('button', { name: /File Claim/i });
    await user.click(fileBtns[0]);

    const dialog = await screen.findByRole('dialog');
    const amtInput = within(dialog).getByLabelText(/Claimed Amount/i);
    await user.clear(amtInput);
    await user.type(amtInput, '1500');
    await user.type(within(dialog).getByLabelText(/Incident Description/i), 'Lost at Jaipur hub');
    await user.click(within(dialog).getByRole('button', { name: /Submit Claim/i }));

    expect(
      await screen.findByText(/Insurance claim CLM-20261128-ABC123 submitted/i),
    ).toBeInTheDocument();
    expect(await screen.findByText('My Insurance Claims')).toBeInTheDocument();

    const claimPost = fetchMock.mock.calls.find(
      ([url, init]) => String(url).endsWith('/api/v1/claims') && init?.method === 'POST',
    );
    expect(claimPost).toBeDefined();
    expect(new Headers(claimPost![1]?.headers).get('Idempotency-Key')).toBeTruthy();
  });

  it('downloads bulk CSV template, uploads CSV with Idempotency-Key, and renders PARTIAL_FAILURE row table', async () => {
    setAuthSession('user-tok', 'user-ref', {
      id: 'user-1',
      role: 'VENDOR',
      name: 'Kota Traders',
      email: 'vendor@mca-kota.in',
      phone: '9829012345',
      kycStatus: 'APPROVED',
      isActive: true,
    });

    const createObjectUrlSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:mock-tpl-url');
    const revokeObjectUrlSpy = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => undefined);

    const queuedJob = {
      id: 'bulk-job-1',
      userId: 'user-1',
      filename: 'orders.csv',
      status: 'QUEUED' as const,
      totalRows: 2,
      processedRows: 0,
      successCount: 0,
      failureCount: 0,
      createdAt: '2026-11-28T00:00:00.000Z',
      completedAt: null,
    };

    const partialDetail = {
      ...queuedJob,
      status: 'PARTIAL_FAILURE' as const,
      processedRows: 2,
      successCount: 1,
      failureCount: 1,
      completedAt: '2026-11-28T00:00:02.000Z',
      rows: [
        {
          id: 'row-1',
          rowIndex: 1,
          status: 'BOOKED' as const,
          shipmentId: 'ship-101',
          orderNumber: 'MCA-101',
          awbNumber: 'DTDC-101',
          errorMessage: null,
        },
        {
          id: 'row-2',
          rowIndex: 2,
          status: 'FAILED' as const,
          shipmentId: null,
          orderNumber: null,
          awbNumber: null,
          errorMessage: 'e-Way Bill required above ₹50,000',
        },
      ],
    };

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ wallet: makeWallet('5000.00') }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            entries: [],
            pagination: { page: 1, limit: 15, total: 0, totalPages: 0 },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            shipments: [],
            pagination: { page: 1, limit: 25, total: 0, totalPages: 0 },
          }),
          { status: 200 },
        ),
      )
      // Tab click -> fetchMyClaims
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            claims: [],
            pagination: { page: 1, limit: 25, total: 0, totalPages: 0 },
          }),
          { status: 200 },
        ),
      )
      // Dialog open -> fetchBulkBookingJobs
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            jobs: [],
            pagination: { page: 1, limit: 10, total: 0, totalPages: 0 },
          }),
          { status: 200 },
        ),
      )
      // Download CSV Template
      .mockResolvedValueOnce(
        new Response(new Blob(['carrierCode,serviceType\r\n'], { type: 'text/csv' }), {
          status: 200,
          headers: {
            'Content-Type': 'text/csv',
            'Content-Disposition': 'attachment; filename="mca-bulk-booking-template.csv"',
          },
        }),
      )
      // Upload CSV -> 202
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ job: queuedJob, idempotentReplay: false }), {
          status: 202,
        }),
      )
      // Reload jobs list + detail
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            jobs: [partialDetail],
            pagination: { page: 1, limit: 10, total: 1, totalPages: 1 },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ job: partialDetail }), { status: 200 }));

    const user = userEvent.setup();
    render(<PortalPage />);

    await user.click(screen.getByRole('tab', { name: /Shipments/i }));
    await user.click(await screen.findByRole('button', { name: /Bulk CSV Upload/i }));

    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /Download CSV Template/i }));
    await waitFor(() => expect(createObjectUrlSpy).toHaveBeenCalledTimes(1));
    expect(revokeObjectUrlSpy).toHaveBeenCalled();

    const csvFile = new File(['carrierCode\nDTDC'], 'orders.csv', { type: 'text/csv' });
    await user.upload(within(dialog).getByLabelText(/Bulk shipments CSV file/i), csvFile);
    await user.click(within(dialog).getByRole('button', { name: /Upload & Queue Batch/i }));

    expect(
      await within(dialog).findByText(/Batch orders\.csv queued \(2 rows, status: QUEUED\)/i),
    ).toBeInTheDocument();
    expect(await within(dialog).findAllByText('DTDC-101')).not.toHaveLength(0);
    expect(
      within(dialog).getAllByText(/e-Way Bill required above ₹50,000/i),
    ).not.toHaveLength(0);

    const bulkPost = fetchMock.mock.calls.find(
      ([url, init]) => String(url).endsWith('/api/v1/shipments/bulk') && init?.method === 'POST',
    );
    expect(bulkPost).toBeDefined();
    expect(new Headers(bulkPost![1]?.headers).get('Idempotency-Key')).toBeTruthy();
  });

  it('sends capability/FOV filters and separates ineligible carriers with missing requirement chips', async () => {
    const rateResponseWithIneligible: RateCompareResponseDto = {
      ...makeRateResponse(),
      options: [
        {
          ...makeRateResponse().options[0],
          docketFeeInr: 10,
          odaFeeInr: 50,
          oversizeFeeInr: 0,
          handlingSecurityFeeInr: 150,
          insuranceFeeInr: 100,
          insuredValueInr: 10000,
          liabilityCapInr: 1500,
          effectiveCoverageCapInr: 10000,
        },
      ],
      ineligibleCarriers: [
        {
          carrierId: 'car-fedex',
          carrierCode: 'FEDEX',
          carrierName: 'FedEx',
          segment: 'INTL',
          missingCapabilities: [
            {
              code: 'OTP_POD_UNSUPPORTED',
              label: 'No OTP on Delivery',
              detail: 'No OTP verification',
            },
          ],
        },
        {
          carrierId: 'car-prof',
          carrierCode: 'PROFESSIONAL',
          carrierName: 'Professional Couriers',
          segment: 'PARCEL',
          missingCapabilities: [
            {
              code: 'CRITICAL_UNSUPPORTED',
              label: 'No Critical / High-Security',
              detail: 'No critical cargo',
            },
            {
              code: 'INSURANCE_UNAVAILABLE',
              label: 'No Carrier Insurance (FOV)',
              detail: 'No FOV',
            },
          ],
        },
      ],
    };

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify(rateResponseWithIneligible), { status: 200 }));

    const user = userEvent.setup();
    render(<PortalPage />);

    await user.click(screen.getByLabelText(/Critical \/ High-Security/i));
    await user.click(screen.getByLabelText(/Add Carrier Insurance \(FOV\)/i));
    await user.selectOptions(screen.getByLabelText(/Delivery Verification/i), 'OTP_VERIFIED');
    await user.click(screen.getByRole('button', { name: /Compare Carrier Rates/i }));

    expect(
      await screen.findByText(/Other Carriers — Missing Requested Requirements \(2\)/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/✗ No OTP on Delivery/i)).toBeInTheDocument();
    expect(screen.getByText(/✗ No Critical \/ High-Security/i)).toBeInTheDocument();
    expect(screen.getByText(/✗ No Carrier Insurance \(FOV\)/i)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Not Eligible' })).toHaveLength(2);
    expect(screen.getByText(/FOV Insured up to ₹10,000/i)).toBeInTheDocument();

    const compareCall = fetchMock.mock.calls[0];
    const sent = JSON.parse(compareCall[1]?.body as string);
    expect(sent.isCritical).toBe(true);
    expect(sent.insuranceOpted).toBe(true);
    expect(sent.deliveryVerificationMode).toBe('OTP_VERIFIED');
  });
});
