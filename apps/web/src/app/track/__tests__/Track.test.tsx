import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PublicTrackingDto, ShipmentDto } from '@mca/shared';
import TrackIndexPage from '@/app/track/page';
import TrackDetailPage from '@/app/track/[identifier]/page';
import { ShipmentsTab } from '@/components/portal/ShipmentsTab';

const mockPush = vi.fn();
let mockIdentifier = 'DTDC-1234567890';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
  useParams: () => ({ identifier: mockIdentifier }),
}));

function makePublicTracking(overrides: Partial<PublicTrackingDto> = {}): PublicTrackingDto {
  return {
    orderNumber: 'MCA-20260110-ABCD1234',
    awbNumber: 'DTDC-1234567890',
    carrierCode: 'DTDC',
    carrierName: 'DTDC',
    serviceType: 'AIR',
    fulfillmentMode: 'HUB_DROP',
    direction: 'FORWARD',
    canonicalStatus: 'IN_TRANSIT',
    passThroughEdd: '2-3 business days',
    originCity: 'Kota',
    originState: 'Rajasthan',
    destinationCity: 'Mumbai',
    destinationState: 'Maharashtra',
    currentLocation: 'Jaipur Transit Hub, RJ',
    lastTrackedAt: '2026-01-10T16:00:00.000Z',
    updatedAt: '2026-01-10T16:00:00.000Z',
    trackingEvents: [
      {
        id: 'ev-1',
        canonicalStatus: 'LABEL_GENERATED',
        rawCarrierStatus: 'LABEL_GENERATED',
        location: 'Kota Hub, RJ',
        remarks: 'AWB generated at Kota Hub',
        eventTimestamp: '2026-01-10T09:00:00.000Z',
        source: 'HUB_SCAN',
      },
      {
        id: 'ev-2',
        canonicalStatus: 'IN_TRANSIT',
        rawCarrierStatus: 'IT',
        location: 'Jaipur Transit Hub, RJ',
        remarks: 'Departed Jaipur facility',
        eventTimestamp: '2026-01-10T16:00:00.000Z',
        source: 'WEBHOOK',
      },
    ],
    ...overrides,
  };
}

describe('Public White-Label Tracking (/track & /track/[identifier])', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockPush.mockReset();
    mockIdentifier = 'DTDC-1234567890';
  });

  it('validates search input on /track and navigates to /track/[identifier]', async () => {
    const user = userEvent.setup();
    render(<TrackIndexPage />);

    const input = screen.getByLabelText(/Order Number or AWB/i);
    const submitBtn = screen.getByRole('button', { name: /Track Parcel/i });

    await user.click(submitBtn);
    expect(
      await screen.findByText(/Enter a valid Order Number or AWB/i),
    ).toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();

    await user.type(input, '  DTDC-1234567890  ');
    await user.click(submitBtn);
    expect(mockPush).toHaveBeenCalledWith('/track/DTDC-1234567890');
  });

  it('renders summary card, milestone progress, and scan timeline on /track/[identifier]', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify(makePublicTracking()), { status: 200 }),
    );

    render(<TrackDetailPage />);

    expect(await screen.findByText('DTDC-1234567890')).toBeInTheDocument();
    expect(screen.getByText(/Order: MCA-20260110-ABCD1234/i)).toBeInTheDocument();
    expect(screen.getByText(/Kota, Rajasthan/i)).toBeInTheDocument();
    expect(screen.getByText(/Mumbai, Maharashtra/i)).toBeInTheDocument();
    expect(screen.getByText('2-3 business days')).toBeInTheDocument();
    expect(screen.getByText('Departed Jaipur facility')).toBeInTheDocument();
    expect(screen.getByText('AWB generated at Kota Hub')).toBeInTheDocument();
    expect(screen.getByText('Delivery Progress')).toBeInTheDocument();
  });

  it('renders Exception & Return Lifecycle stepper for NDR_OPEN / RTO statuses and 404 state', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify(
            makePublicTracking({
              canonicalStatus: 'NDR_OPEN',
              trackingEvents: [
                {
                  id: 'ev-ndr',
                  canonicalStatus: 'NDR_OPEN',
                  rawCarrierStatus: 'UNDELIVERED',
                  location: 'Mumbai',
                  remarks: 'Customer unavailable',
                  eventTimestamp: '2026-01-11T11:00:00.000Z',
                  source: 'WEBHOOK',
                },
              ],
            }),
          ),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'Not found' }), { status: 404 }),
      );

    const { rerender } = render(<TrackDetailPage />);
    expect(await screen.findByText(/Exception & Return Lifecycle/i)).toBeInTheDocument();
    expect(screen.getByText('Customer unavailable')).toBeInTheDocument();

    mockIdentifier = 'MCA-MISSING-999';
    rerender(<TrackDetailPage />);
    await waitFor(() =>
      expect(screen.getByText(/No shipment found for/i)).toBeInTheDocument(),
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('wires clickable Track link in Portal ShipmentsTab', () => {
    const sampleShipment: ShipmentDto = {
      id: 'ship-track-1',
      orderNumber: 'MCA-20260110-ABCD1234',
      userId: 'u1',
      carrierId: 'c1',
      carrierCode: 'DTDC',
      carrierName: 'DTDC',
      awbNumber: 'DTDC-9988776655',
      direction: 'FORWARD',
      serviceType: 'SURFACE',
      fulfillmentMode: 'HUB_DROP',
      paymentMode: 'PREPAID',
      codAmount: null,
      declaredValue: '2000.00',
      ewayBillNo: null,
      originJson: {
        name: 'Sender',
        phone: '9829012345',
        line1: 'Kota',
        city: 'Kota',
        state: 'Rajasthan',
        pincode: '324005',
      },
      destJson: {
        name: 'Receiver',
        phone: '9820012345',
        line1: 'Mumbai',
        city: 'Mumbai',
        state: 'Maharashtra',
        pincode: '400001',
      },
      declaredWeightKg: '1.000',
      dimensionsJson: null,
      chargeableWeightKg: '1.000',
      actualHubWeightKg: null,
      carrierCostInr: '75.00',
      codFeeInr: null,
      customerPriceInr: '120.00',
      gstInr: '18.31',
      passThroughEdd: '3-4 business days',
      routingCode: 'MET-400',
      canonicalStatus: 'IN_TRANSIT',
      labelUrl: '/api/v1/shipments/ship-track-1/label',
      parentShipmentId: null,
      isExternalReturn: false,
      externalLabelRef: null,
      createdAt: '2026-01-10T09:00:00.000Z',
      updatedAt: '2026-01-10T09:00:00.000Z',
    };

    render(
      <ShipmentsTab
        shipments={[sampleShipment]}
        statusFilter=""
        isLoading={false}
        error={null}
        onStatusFilterChange={() => {}}
        onRetry={() => {}}
        onShipmentCancelled={() => {}}
      />,
    );

    const trackLinks = screen.getAllByRole('link', { name: /Track/i });
    expect(trackLinks.length).toBeGreaterThanOrEqual(1);
    for (const link of trackLinks) {
      expect(link).toHaveAttribute('href', '/track/DTDC-9988776655');
    }
  });
});
