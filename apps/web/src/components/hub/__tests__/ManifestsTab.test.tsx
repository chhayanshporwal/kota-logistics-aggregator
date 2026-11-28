import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { HubManifestDto, PendingHandoverGroupDto, ShipmentDto } from '@mca/shared';
import { clearAuthSession, setAuthSession } from '@/lib/api';
import { ManifestsTab } from '@/components/hub/ManifestsTab';

function makeShipment(id: string, carrierId: string, carrierCode: string, awb: string): ShipmentDto {
  return {
    id,
    orderNumber: `MCA-${id}`,
    userId: 'u1',
    carrierId,
    carrierCode,
    carrierName: carrierCode === 'DTDC' ? 'DTDC' : 'Blue Dart',
    awbNumber: awb,
    direction: 'FORWARD',
    serviceType: 'SURFACE',
    fulfillmentMode: 'HUB_DROP',
    paymentMode: 'PREPAID',
    codAmount: null,
    declaredValue: '1000.00',
    ewayBillNo: null,
    originJson: {
      name: 'Kota',
      phone: '9829012345',
      line1: 'Shop 12',
      city: 'Kota',
      state: 'Rajasthan',
      pincode: '324005',
    },
    destJson: {
      name: 'Mumbai',
      phone: '9820012345',
      line1: 'Parel',
      city: 'Mumbai',
      state: 'Maharashtra',
      pincode: '400001',
    },
    declaredWeightKg: '1.000',
    dimensionsJson: null,
    chargeableWeightKg: '1.000',
    actualHubWeightKg: '1.000',
    carrierCostInr: '75.00',
    codFeeInr: null,
    customerPriceInr: '110.00',
    gstInr: '16.78',
    passThroughEdd: '3-4 business days',
    routingCode: 'MET-400',
    canonicalStatus: 'RECEIVED_AT_HUB',
    labelUrl: null,
    parentShipmentId: null,
    isExternalReturn: false,
    externalLabelRef: null,
    bookingChannel: 'PORTAL',
    bookedByStaffName: null,
    counterPaymentMode: null,
    counterPaymentRef: null,
    createdAt: '2026-01-15T09:00:00.000Z',
    updatedAt: '2026-01-15T10:00:00.000Z',
  };
}

describe('ManifestsTab (/hub Consolidation & Manifests)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    clearAuthSession();
    setAuthSession('hub-tok', 'hub-ref', {
      id: 'staff-1',
      role: 'HUB_OPERATOR',
      name: 'Staff',
      email: 'staff@mca-kota.in',
      phone: '9000000002',
      kycStatus: 'APPROVED',
      isActive: true,
    });
  });

  it('switches carriers, selects parcels, generates manifest, and downloads PDF with Bearer auth', async () => {
    const groups: PendingHandoverGroupDto[] = [
      {
        carrierId: 'car-dtdc',
        carrierCode: 'DTDC',
        carrierName: 'DTDC',
        parcelCount: 1,
        totalWeightKg: '1.000',
        shipments: [makeShipment('s-dtdc', 'car-dtdc', 'DTDC', 'DTDC-1001')],
      },
      {
        carrierId: 'car-bd',
        carrierCode: 'BLUEDART',
        carrierName: 'Blue Dart',
        parcelCount: 1,
        totalWeightKg: '1.000',
        shipments: [makeShipment('s-bd', 'car-bd', 'BLUEDART', 'BLUEDART-2001')],
      },
    ];

    const createdManifest: HubManifestDto = {
      id: 'man-1',
      manifestCode: 'MAN-20260115-ABC123',
      carrierId: 'car-bd',
      carrierCode: 'BLUEDART',
      carrierName: 'Blue Dart',
      hubOperatorId: 'staff-1',
      parcelCount: 1,
      pickupToken: 'PKP-BLUEDART-123456',
      manifestPdfUrl: '/api/v1/hub/manifests/man-1/pdf',
      handedOverAt: '2026-01-15T11:00:00.000Z',
      createdAt: '2026-01-15T11:00:00.000Z',
    };

    const createObjectUrlSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:mock-manifest-url');
    const revokeObjectUrlSpy = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => undefined);

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ groups }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            manifests: [],
            pagination: { page: 1, limit: 20, total: 0, totalPages: 0 },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ manifest: createdManifest }), { status: 201 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ groups: [groups[0]] }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            manifests: [createdManifest],
            pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(new Blob(['%PDF-1.4 manifest'], { type: 'application/pdf' }), {
          status: 200,
          headers: {
            'Content-Type': 'application/pdf',
            'Content-Disposition': 'inline; filename="MAN-20260115-ABC123.pdf"',
          },
        }),
      );

    const user = userEvent.setup();
    render(<ManifestsTab />);

    expect(await screen.findAllByText('DTDC-1001')).not.toHaveLength(0);

    await user.selectOptions(
      screen.getByLabelText(/Filter pending parcels by carrier/i),
      'car-bd',
    );
    expect(screen.getAllByText('BLUEDART-2001').length).toBeGreaterThanOrEqual(1);

    await user.click(screen.getByLabelText(/Select All Blue Dart/i));
    await user.click(screen.getByRole('button', { name: /Generate Manifest & Hand Over \(1\)/i }));

    expect(await screen.findAllByText('MAN-20260115-ABC123')).not.toHaveLength(0);
    expect(screen.getAllByText(/PKP-BLUEDART-123456/).length).toBeGreaterThanOrEqual(1);

    const downloadBtns = screen.getAllByRole('button', { name: /Download (Manifest )?PDF/i });
    await user.click(downloadBtns[0]);

    await waitFor(() => expect(createObjectUrlSpy).toHaveBeenCalledTimes(1));
    expect(revokeObjectUrlSpy).toHaveBeenCalled();

    const pdfCall = fetchMock.mock.calls.find(([url]) =>
      String(url).includes('/api/v1/hub/manifests/man-1/pdf'),
    );
    expect(pdfCall).toBeDefined();
    expect(new Headers(pdfCall![1]?.headers).get('Authorization')).toBe('Bearer hub-tok');
  });
});
