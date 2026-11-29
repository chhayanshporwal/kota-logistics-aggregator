import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  HubParcelOperationalDetailDto,
  HubParcelSearchItemDto,
} from '@mca/shared';
import { clearAuthSession, setAuthSession } from '@/lib/api';
import { HubParcelLookupTab } from '@/components/hub/HubParcelLookupTab';

const SAMPLE_PARCEL: HubParcelSearchItemDto = {
  id: 'ship-lookup-1',
  orderNumber: 'MCA-20261129-LK1',
  awbNumber: 'DTDC-LK-7788',
  carrierId: 'car-dtdc',
  carrierCode: 'DTDC',
  carrierName: 'DTDC',
  serviceType: 'SURFACE',
  fulfillmentMode: 'PICKUP',
  paymentMode: 'PREPAID',
  canonicalStatus: 'RECEIVED_AT_HUB',
  bookingChannel: 'PORTAL',
  senderName: 'Amit Kota',
  senderPhone: '9829011223',
  originCity: 'Kota',
  originPincode: '324005',
  receiverName: 'Neha Sharma',
  receiverPhone: '9820011223',
  destCity: 'Mumbai',
  destState: 'Maharashtra',
  destPincode: '400001',
  declaredWeightKg: '1.000',
  chargeableWeightKg: '1.000',
  actualHubWeightKg: '1.200',
  hubBinLocation: 'BAY-DTDC',
  pieceCount: 2,
  isFragile: true,
  isCritical: true,
  isOdaPincode: false,
  deliveryVerificationMode: 'OTP_VERIFIED',
  tamperEvidentSealNo: 'SEAL-LK-01',
  insuranceOpted: true,
  manifestCode: null,
  createdAt: '2026-11-29T08:00:00.000Z',
  updatedAt: '2026-11-29T09:00:00.000Z',
};

const SAMPLE_DETAIL: HubParcelOperationalDetailDto = {
  id: 'ship-lookup-1',
  orderNumber: 'MCA-20261129-LK1',
  awbNumber: 'DTDC-LK-7788',
  direction: 'FORWARD',
  serviceType: 'SURFACE',
  fulfillmentMode: 'PICKUP',
  paymentMode: 'PREPAID',
  canonicalStatus: 'RECEIVED_AT_HUB',
  bookingChannel: 'PORTAL',
  routingCode: 'BOM-400',
  passThroughEdd: '3-4 business days',
  ewayBillNo: null,
  labelUrl: '/api/v1/shipments/ship-lookup-1/label',
  carrier: { id: 'car-dtdc', code: 'DTDC', name: 'DTDC' },
  origin: {
    name: 'Amit Kota',
    phone: '9829011223',
    line1: '12 Vigyan Nagar',
    city: 'Kota',
    state: 'Rajasthan',
    pincode: '324005',
  },
  destination: {
    name: 'Neha Sharma',
    phone: '9820011223',
    line1: '10 Bandra West',
    city: 'Mumbai',
    state: 'Maharashtra',
    pincode: '400050',
  },
  declaredWeightKg: '1.000',
  chargeableWeightKg: '1.000',
  actualHubWeightKg: '1.200',
  dimensionsCm: { length: 20, width: 15, height: 10 },
  hubBinLocation: 'BAY-DTDC',
  pieceCount: 2,
  isFragile: true,
  isCritical: true,
  isOdaPincode: false,
  deliveryVerificationMode: 'OTP_VERIFIED',
  specialHandlingNotes: 'Keep upright and sealed',
  tamperEvidentSealNo: 'SEAL-LK-01',
  insuranceOpted: true,
  manifest: null,
  trackingEvents: [
    {
      id: 'ev-1',
      canonicalStatus: 'RECEIVED_AT_HUB',
      rawCarrierStatus: 'HUB_INWARD',
      location: 'Kota Hub (BAY-DTDC)',
      remarks: 'Received at Kota Hub | Bin: BAY-DTDC',
      eventTimestamp: '2026-11-29T09:00:00.000Z',
      source: 'HUB_SCAN',
    },
  ],
  createdAt: '2026-11-29T08:00:00.000Z',
  updatedAt: '2026-11-29T09:00:00.000Z',
};

describe('HubParcelLookupTab (Operational Lookup — Zero Financials)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    clearAuthSession();
    setAuthSession('hub-tok', 'hub-ref', {
      id: 'staff-1',
      role: 'HUB_OPERATOR',
      name: 'Hub Staff',
      email: 'staff@mca-kota.in',
      phone: '9000000002',
      kycStatus: 'APPROVED',
      isActive: true,
    });
  });

  it('searches parcels by customer name/AWB, opens operational detail dialog with zero financials, and prints 4x6 label', async () => {
    const createObjectUrlSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:mock-lookup-label');
    const revokeObjectUrlSpy = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => undefined);

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/v1/hub/intake-options')) {
        return new Response(
          JSON.stringify({
            carriers: [{ id: 'car-dtdc', code: 'DTDC', name: 'DTDC', hubHandlingFeeInr: '15.00' }],
            vendors: [],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/v1/hub/parcels/ship-lookup-1')) {
        return new Response(JSON.stringify({ shipment: SAMPLE_DETAIL }), { status: 200 });
      }
      if (url.includes('/api/v1/hub/parcels')) {
        return new Response(
          JSON.stringify({
            parcels: [SAMPLE_PARCEL],
            pagination: { page: 1, limit: 30, total: 1, totalPages: 1 },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/v1/shipments/ship-lookup-1/label')) {
        return new Response(new Blob(['%PDF-1.4 label'], { type: 'application/pdf' }), {
          status: 200,
          headers: { 'Content-Disposition': 'inline; filename="DTDC-LK-7788.pdf"' },
        });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    const user = userEvent.setup();
    render(<HubParcelLookupTab />);

    expect(await screen.findAllByText('DTDC-LK-7788')).not.toHaveLength(0);
    expect(screen.getAllByText(/Neha Sharma/).length).toBeGreaterThanOrEqual(1);

    const searchInput = screen.getByLabelText(/Search hub parcels/i);
    await user.type(searchInput, 'Neha');
    await user.click(screen.getByRole('button', { name: 'Search' }));

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([u]) => String(u).includes('search=Neha')),
      ).toBe(true),
    );

    await user.click(screen.getAllByRole('button', { name: /View|Details/i })[0]);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Keep upright and sealed')).toBeInTheDocument();
    expect(within(dialog).getByText(/Seal: SEAL-LK-01/i)).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: /Open Tracking/i })).toHaveAttribute(
      'href',
      '/track/DTDC-LK-7788',
    );
    expect(within(dialog).queryByText(/Net Margin|Carrier Cost|Customer Price/i)).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: /Print 4×6 Label/i }));
    await waitFor(() => expect(createObjectUrlSpy).toHaveBeenCalledTimes(1));
    expect(revokeObjectUrlSpy).toHaveBeenCalled();
  });
});
