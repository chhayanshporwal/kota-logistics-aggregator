import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  AdminShipmentDetailDto,
  AdminShipmentListResponseDto,
} from '@mca/shared';
import { clearAuthSession, setAuthSession } from '@/lib/api';
import AdminShipmentsPage from '@/app/admin/shipments/page';

const mockReplace = vi.fn();
let currentSearch = 'carrierId=car-dtdc&window=30d';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: mockReplace }),
  useSearchParams: () => new URLSearchParams(currentSearch),
  usePathname: () => '/admin/shipments',
}));

const CARRIERS = [
  {
    id: 'car-dtdc',
    code: 'DTDC',
    name: 'DTDC',
    segment: 'PARCEL',
    integrationMode: 'API',
    isActive: true,
    isPresetDefault: false,
    hasCredentials: true,
    rateCardCount: 4,
    updatedAt: '2026-11-01T00:00:00.000Z',
    config: {
      id: 'cfg-1',
      carrierId: 'car-dtdc',
      volumetricDivisor: 5000,
      minWeightKg: '0.500',
      weightSlabKg: '0.500',
      markupType: 'PCT',
      retailMarkup: '15.00',
      vendorMarkup: '10.00',
      hubHandlingFee: '15.00',
      codFeePct: '2.00',
      codFeeMin: '30.00',
      carrierRemitDays: 7,
      vendorPayoutDays: 9,
      rtoChargePct: '100.00',
      liabilityCapInr: '1500.00',
      claimWindowDays: 7,
      disputeWindowHrs: 48,
      updatedBy: null,
      updatedAt: '2026-11-01T00:00:00.000Z',
    },
  },
];

const LIST_RESPONSE: AdminShipmentListResponseDto = {
  shipments: [
    {
      id: 'ship-adm-1',
      orderNumber: 'MCA-20261128-0001',
      awbNumber: 'DTDC-900112233',
      carrierId: 'car-dtdc',
      carrierCode: 'DTDC',
      carrierName: 'DTDC',
      serviceType: 'SURFACE',
      fulfillmentMode: 'HUB_DROP',
      direction: 'FORWARD',
      paymentMode: 'COD',
      canonicalStatus: 'DELIVERED',
      ownerId: 'vendor-1',
      ownerName: 'Kota Traders',
      ownerEmail: 'vendor@mca-kota.in',
      ownerRole: 'VENDOR',
      originCity: 'Kota',
      originPincode: '324005',
      destCity: 'Jaipur',
      destState: 'Rajasthan',
      destPincode: '302001',
      declaredWeightKg: '1.000',
      chargeableWeightKg: '1.500',
      actualHubWeightKg: '1.500',
      declaredValueInr: '1200.00',
      customerPriceInr: '118.00',
      carrierCostInr: '70.00',
      gstInr: '18.00',
      netMarginInr: '30.00',
      codAmountInr: '1200.00',
      carrierCodSettledInr: '1200.00',
      codSettlementStatus: 'SETTLED_BY_CARRIER',
      invoiceNumber: 'MCA/2026/00001',
      manifestCode: 'MAN-KOTA-01',
      remittanceBatchCode: null,
      discrepancyStatus: 'ACCEPTED',
      claimStatus: null,
      bookingChannel: 'HUB_COUNTER',
      bookedByStaffName: 'Kota Hub Operator',
      counterPaymentMode: 'UPI',
      counterPaymentRef: 'UPI-1234',
      createdAt: '2026-11-28T04:00:00.000Z',
      updatedAt: '2026-11-28T05:00:00.000Z',
    },
  ],
  summary: {
    totalCount: 1,
    deliveredCount: 1,
    inTransitCount: 0,
    rtoCount: 0,
    cancelledCount: 0,
    grossRevenueInr: '118.00',
    carrierCostInr: '70.00',
    gstInr: '18.00',
    netMarginInr: '30.00',
    codTotalInr: '1200.00',
  },
  pagination: {
    page: 1,
    limit: 25,
    total: 1,
    totalPages: 1,
  },
};

const DETAIL_RESPONSE: AdminShipmentDetailDto = {
  id: 'ship-adm-1',
  orderNumber: 'MCA-20261128-0001',
  awbNumber: 'DTDC-900112233',
  direction: 'FORWARD',
  serviceType: 'SURFACE',
  fulfillmentMode: 'HUB_DROP',
  paymentMode: 'COD',
  canonicalStatus: 'DELIVERED',
  routingCode: 'JAI-302',
  passThroughEdd: '2-3 business days',
  ewayBillNo: null,
  labelUrl: '/api/v1/shipments/ship-adm-1/label',
  parentShipmentId: null,
  isExternalReturn: false,
  externalLabelRef: null,
  bookingChannel: 'HUB_COUNTER',
  bookedByStaffName: 'Kota Hub Operator',
  counterPaymentMode: 'UPI',
  counterPaymentRef: 'UPI-1234',
  lastTrackedAt: '2026-11-28T05:00:00.000Z',
  createdAt: '2026-11-28T04:00:00.000Z',
  updatedAt: '2026-11-28T05:00:00.000Z',
  owner: {
    id: 'vendor-1',
    name: 'Kota Traders',
    email: 'vendor@mca-kota.in',
    phone: '9829012345',
    role: 'VENDOR',
    kycStatus: 'APPROVED',
    vendorProfile: {
      businessName: 'Kota Traders Pvt Ltd',
      gstin: '08AABCK1234L1Z5',
      pan: 'AABCK1234L',
    },
  },
  carrier: {
    id: 'car-dtdc',
    code: 'DTDC',
    name: 'DTDC',
    segment: 'PARCEL',
    integrationMode: 'API',
  },
  origin: {
    name: 'Kota Traders',
    phone: '9829012345',
    line1: 'Shop 12',
    city: 'Kota',
    state: 'Rajasthan',
    pincode: '324005',
  },
  destination: {
    name: 'Jaipur Buyer',
    phone: '9828012345',
    line1: '45 MI Road',
    city: 'Jaipur',
    state: 'Rajasthan',
    pincode: '302001',
  },
  weights: {
    declaredWeightKg: '1.000',
    dimensionsCm: { length: 20, width: 15, height: 10 },
    chargeableWeightKg: '1.500',
    actualHubWeightKg: '1.500',
  },
  financials: {
    declaredValueInr: '1200.00',
    carrierCostInr: '70.00',
    markupInr: '0.00',
    codFeeInr: '30.00',
    gstInr: '18.00',
    customerPriceInr: '118.00',
    netMarginInr: '30.00',
    codAmountInr: '1200.00',
    carrierCodSettledInr: '1200.00',
    carrierCodSettledAt: '2026-11-28T05:30:00.000Z',
    carrierCodRef: 'NEFT-9901',
  },
  gstInvoice: {
    id: 'inv-1',
    invoiceNumber: 'MCA/2026/00001',
    sacCode: '996812',
    sellerGstin: '08AAACM1234F1Z2',
    buyerGstin: '08AABCK1234L1Z5',
    placeOfSupplyCode: '08',
    isIntraState: true,
    taxableAmountInr: '100.00',
    cgstInr: '9.00',
    sgstInr: '9.00',
    igstInr: '0.00',
    totalAmountInr: '118.00',
    issuedAt: '2026-11-28T04:01:00.000Z',
  },
  weightDiscrepancy: null,
  manifest: {
    id: 'man-1',
    manifestCode: 'MAN-KOTA-01',
    pickupToken: 'PKP-100',
    handedOverAt: '2026-11-28T04:30:00.000Z',
    createdAt: '2026-11-28T04:20:00.000Z',
  },
  ndrCases: [],
  claim: null,
  codRemittance: null,
  trackingEvents: [
    {
      id: 'ev-1',
      canonicalStatus: 'BOOKED',
      rawCarrierStatus: 'BK',
      location: 'Kota',
      remarks: 'Shipment created',
      eventTimestamp: '2026-11-28T04:00:00.000Z',
      source: 'HUB_SCAN',
    },
    {
      id: 'ev-2',
      canonicalStatus: 'DELIVERED',
      rawCarrierStatus: 'DLV',
      location: 'Jaipur',
      remarks: 'Delivered to consignee',
      eventTimestamp: '2026-11-28T05:00:00.000Z',
      source: 'WEBHOOK',
    },
  ],
};

describe('Admin Shipments & Per-Carrier Records (/admin/shipments)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockReplace.mockReset();
    currentSearch = 'carrierId=car-dtdc&window=30d';
    clearAuthSession();
  });

  it('initializes from URL carrierId & window params, renders summary strip, opens detail modal, and exports filtered CSV', async () => {
    setAuthSession('admin-tok', 'admin-ref', {
      id: 'admin-1',
      role: 'SUPER_ADMIN',
      name: 'Super Admin',
      email: 'admin@mca-kota.in',
      phone: '9000000001',
      kycStatus: 'APPROVED',
      isActive: true,
    });

    const createObjectUrlSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:mock-shipments-csv');
    const revokeObjectUrlSpy = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => undefined);

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) => {
        const url = String(input);
        if (url.endsWith('/api/v1/admin/carriers')) {
          return new Response(JSON.stringify({ carriers: CARRIERS }), { status: 200 });
        }
        if (url.includes('/api/v1/admin/shipments/export')) {
          return new Response(new Blob(['OrderNumber,AWB\r\n'], { type: 'text/csv' }), {
            status: 200,
            headers: {
              'Content-Type': 'text/csv',
              'Content-Disposition': 'attachment; filename="admin-shipments-2026-11-28.csv"',
            },
          });
        }
        if (url.includes('/api/v1/admin/shipments/ship-adm-1')) {
          return new Response(JSON.stringify({ shipment: DETAIL_RESPONSE }), { status: 200 });
        }
        if (url.includes('/api/v1/admin/shipments')) {
          return new Response(JSON.stringify(LIST_RESPONSE), { status: 200 });
        }
        return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
      });

    const user = userEvent.setup();
    render(<AdminShipmentsPage />);

    // Summary strip & order row rendered
    const summarySection = await screen.findByLabelText('Filtered shipment summary');
    expect(within(summarySection).getByText('₹118.00')).toBeInTheDocument();
    expect(within(summarySection).getByText('₹30.00')).toBeInTheDocument();
    expect(screen.getAllByText('MCA-20261128-0001').length).toBeGreaterThan(0);

    // Initial request carried URL carrierId=car-dtdc&window=30d
    const listCall = fetchMock.mock.calls.find(([url]) =>
      String(url).includes('/api/v1/admin/shipments?'),
    );
    expect(listCall).toBeDefined();
    expect(String(listCall![0])).toContain('carrierId=car-dtdc');
    expect(String(listCall![0])).toContain('window=30d');

    // Open Shipment Record Detail Modal
    const detailBtns = screen.getAllByRole('button', { name: /View Details/i });
    await user.click(detailBtns[0]);

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Kota Traders Pvt Ltd • GSTIN 08AABCK1234L1Z5')).toBeInTheDocument();
    expect(within(dialog).getByText('MCA/2026/00001')).toBeInTheDocument();
    expect(within(dialog).getByText('MAN-KOTA-01')).toBeInTheDocument();
    expect(within(dialog).getByText('Delivered to consignee', { exact: false })).toBeInTheDocument();

    // Close modal and export filtered CSV
    await user.click(within(dialog).getByRole('button', { name: /Close dialog/i }));

    // Filter by bookingChannel = HUB_COUNTER
    await user.selectOptions(screen.getByLabelText(/Filter by booking channel/i), 'HUB_COUNTER');
    await waitFor(() => {
      const channelCall = fetchMock.mock.calls.find(([url]) =>
        String(url).includes('bookingChannel=HUB_COUNTER'),
      );
      expect(channelCall).toBeDefined();
    });

    await user.click(screen.getByRole('button', { name: /Export CSV/i }));

    await waitFor(() => expect(createObjectUrlSpy).toHaveBeenCalledTimes(1));
    const exportCall = fetchMock.mock.calls.find(([url]) =>
      String(url).includes('/api/v1/admin/shipments/export'),
    );
    expect(exportCall).toBeDefined();
    expect(String(exportCall![0])).toContain('carrierId=car-dtdc');
    expect(String(exportCall![0])).toContain('bookingChannel=HUB_COUNTER');
    expect(new Headers(exportCall![1]?.headers).get('Authorization')).toBe('Bearer admin-tok');
    expect(revokeObjectUrlSpy).toHaveBeenCalled();
  });

  it('cancels and refunds an unmanifested RECEIVED_AT_HUB shipment inside AdminShipmentDetailModal', async () => {
    setAuthSession('admin-tok', 'admin-ref', {
      id: 'admin-1',
      role: 'SUPER_ADMIN',
      name: 'Super Admin',
      email: 'admin@mca-kota.in',
      phone: '9000000001',
      kycStatus: 'APPROVED',
      isActive: true,
    });

    const activeList: AdminShipmentListResponseDto = {
      ...LIST_RESPONSE,
      shipments: [
        {
          ...LIST_RESPONSE.shipments[0],
          canonicalStatus: 'RECEIVED_AT_HUB',
          manifestCode: null,
        },
      ],
    };

    const unmanifestedDetail: AdminShipmentDetailDto = {
      ...DETAIL_RESPONSE,
      canonicalStatus: 'RECEIVED_AT_HUB',
      manifest: null,
    };

    const cancelledDetail: AdminShipmentDetailDto = {
      ...unmanifestedDetail,
      canonicalStatus: 'CANCELLED',
    };

    const cancelledList: AdminShipmentListResponseDto = {
      ...activeList,
      shipments: [{ ...activeList.shipments[0], canonicalStatus: 'CANCELLED' }],
      summary: { ...activeList.summary, cancelledCount: 1, grossRevenueInr: '0.00', netMarginInr: '0.00' },
    };

    let listCallCount = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/v1/admin/carriers')) {
        return new Response(JSON.stringify({ carriers: CARRIERS }), { status: 200 });
      }
      if (url.endsWith('/api/v1/admin/shipments/ship-adm-1/cancel') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({ shipment: cancelledDetail, refundedInr: '118.00' }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/admin/shipments/ship-adm-1')) {
        return new Response(JSON.stringify({ shipment: unmanifestedDetail }), { status: 200 });
      }
      if (url.includes('/api/v1/admin/shipments')) {
        listCallCount += 1;
        return new Response(JSON.stringify(listCallCount === 1 ? activeList : cancelledList), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
    });

    const user = userEvent.setup();
    render(<AdminShipmentsPage />);

    const detailBtns = await screen.findAllByRole('button', { name: /View Details/i });
    await user.click(detailBtns[0]);

    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /Cancel & Refund Shipment/i }));
    await user.type(
      within(dialog).getByLabelText(/Cancellation Reason/i),
      'Vendor cancelled before dispatch',
    );
    await user.click(within(dialog).getByRole('button', { name: /Confirm Cancel & Refund/i }));

    expect(
      await screen.findByText(/Cancelled MCA-20261128-0001 and processed ₹118\.00 refund/i),
    ).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /Cancel & Refund Shipment/i })).not.toBeInTheDocument();
  });
});
