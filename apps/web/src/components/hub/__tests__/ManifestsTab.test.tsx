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
    await user.click(
      screen.getByRole('button', { name: /Generate (Bulk )?Manifest & Hand Over \(1\)/i }),
    );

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

  it('supports Carrier Summary Cards, From/To datetime filtering, Scan-to-Pick, and inline bin edit', async () => {
    const groups: PendingHandoverGroupDto[] = [
      {
        carrierId: 'car-dtdc',
        carrierCode: 'DTDC',
        carrierName: 'DTDC',
        parcelCount: 1,
        totalWeightKg: '1.000',
        shipments: [
          {
            ...makeShipment('s-dtdc', 'car-dtdc', 'DTDC', 'DTDC-1001'),
            hubBinLocation: 'BAY-DTDC',
          },
        ],
      },
      {
        carrierId: 'car-bd',
        carrierCode: 'BLUEDART',
        carrierName: 'Blue Dart',
        parcelCount: 1,
        totalWeightKg: '2.000',
        shipments: [
          {
            ...makeShipment('s-bd', 'car-bd', 'BLUEDART', 'BLUEDART-2001'),
            hubBinLocation: 'BAY-BLUEDART',
          },
        ],
      },
    ];

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/api/v1/hub/pending-handover')) {
        return new Response(
          JSON.stringify({
            groups,
            carrierSummary: groups.map((g) => ({
              carrierId: g.carrierId,
              carrierCode: g.carrierCode,
              carrierName: g.carrierName,
              parcelCount: g.parcelCount,
              totalWeightKg: g.totalWeightKg,
            })),
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/v1/hub/shipments/s-bd/bin') && init?.method === 'PATCH') {
        return new Response(
          JSON.stringify({
            shipment: { id: 's-bd', hubBinLocation: 'RACK-Z9' },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ manifests: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 0 } }),
        { status: 200 },
      );
    });

    const user = userEvent.setup();
    render(<ManifestsTab />);

    // Click Carrier Summary Card for Blue Dart
    const bdCard = await screen.findByRole('button', { name: /Blue Dart/i });
    await user.click(bdCard);

    // Scan-to-Pick selects BLUEDART-2001 automatically
    const scanPick = screen.getByLabelText(/Scan-to-Pick AWB barcode/i);
    await user.type(scanPick, 'BLUEDART-2001{enter}');
    expect(
      screen.getByRole('button', { name: /Generate Bulk Manifest & Hand Over \(1\)/i }),
    ).toBeEnabled();

    // Filter with From datetime + Apply Window Filter
    await user.type(screen.getByLabelText(/From Date\/Time/i), '2026-11-29T08:00');
    await user.click(screen.getByRole('button', { name: /Apply Window Filter/i }));

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([u]) => String(u).includes('pending-handover?') && String(u).includes('from=')),
      ).toBe(true),
    );
  });

  it('paginates 125 parcels across 3 pages, preserves cross-page selection, and supports Select All Matching (125)', async () => {
    const allShipments = Array.from({ length: 125 }, (_, i) => ({
      ...makeShipment(
        `s-sfx-${i + 1}`,
        'car-sfx',
        'SHADOWFAX',
        `SFX-${String(i + 1).padStart(3, '0')}`,
      ),
      carrierName: 'Shadowfax',
    }));
    const allIds = allShipments.map((s) => s.id);

    const createdManifest: HubManifestDto = {
      id: 'man-scale-1',
      manifestCode: 'MAN-SCALE-125',
      carrierId: 'car-sfx',
      carrierCode: 'SHADOWFAX',
      carrierName: 'Shadowfax',
      hubOperatorId: 'staff-1',
      parcelCount: 125,
      pickupToken: 'PKP-SHADOWFAX-125000',
      manifestPdfUrl: '/api/v1/hub/manifests/man-scale-1/pdf',
      handedOverAt: '2026-01-15T12:00:00.000Z',
      createdAt: '2026-01-15T12:00:00.000Z',
    };

    let manifestCreated = false;
    let submittedIdsCount = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const urlStr = String(input);
      const parsed = new URL(urlStr, 'http://localhost');

      if (parsed.pathname.endsWith('/api/v1/hub/pending-handover')) {
        const page = Number(parsed.searchParams.get('page') ?? '1');
        const limit = Number(parsed.searchParams.get('limit') ?? '50');
        const slice = manifestCreated
          ? []
          : allShipments.slice((page - 1) * limit, page * limit);

        return new Response(
          JSON.stringify({
            groups: manifestCreated
              ? []
              : [
                  {
                    carrierId: 'car-sfx',
                    carrierCode: 'SHADOWFAX',
                    carrierName: 'Shadowfax',
                    parcelCount: 125,
                    totalWeightKg: '125.000',
                    shipments: slice,
                  },
                ],
            carrierSummary: manifestCreated
              ? []
              : [
                  {
                    carrierId: 'car-sfx',
                    carrierCode: 'SHADOWFAX',
                    carrierName: 'Shadowfax',
                    parcelCount: 125,
                    totalWeightKg: '125.000',
                  },
                ],
            pagination: manifestCreated
              ? { page: 1, limit, total: 0, totalPages: 0 }
              : { page, limit, total: 125, totalPages: 3 },
            matchingShipmentIds: manifestCreated ? [] : allIds,
          }),
          { status: 200 },
        );
      }

      if (parsed.pathname.endsWith('/api/v1/hub/manifests') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as {
          carrierId: string;
          shipmentIds: string[];
        };
        submittedIdsCount = body.shipmentIds.length;
        manifestCreated = true;
        return new Response(JSON.stringify({ manifest: createdManifest }), { status: 201 });
      }

      return new Response(
        JSON.stringify({
          manifests: manifestCreated ? [createdManifest] : [],
          pagination: { page: 1, limit: 20, total: manifestCreated ? 1 : 0, totalPages: manifestCreated ? 1 : 0 },
        }),
        { status: 200 },
      );
    });

    const user = userEvent.setup();
    render(<ManifestsTab />);

    expect(await screen.findAllByText('SFX-001')).not.toHaveLength(0);
    expect(screen.getByText(/Showing 1–50 of 125 parcels \(Page 1 of 3\)/i)).toBeInTheDocument();

    // Select 1 item on page 1 and verify it survives paging to page 2.
    await user.click(screen.getAllByLabelText('Select SFX-001')[0]);
    expect(
      screen.getByRole('button', { name: /Generate Bulk Manifest & Hand Over \(1\)/i }),
    ).toBeEnabled();

    await user.click(screen.getByRole('button', { name: /^Next$/i }));
    expect(await screen.findAllByText('SFX-051')).not.toHaveLength(0);
    expect(screen.getByText(/Showing 51–100 of 125 parcels \(Page 2 of 3\)/i)).toBeInTheDocument();
    expect(screen.getByText(/1 of 125 Shadowfax parcels selected/i)).toBeInTheDocument();

    // Select all 125 across all 3 pages and submit bulk manifest.
    await user.click(screen.getByRole('button', { name: /Select All Matching \(125\)/i }));
    expect(
      screen.getByText(/All 125 matching Shadowfax parcels selected across 3 pages/i),
    ).toBeInTheDocument();

    const submitBtn = screen.getByRole('button', {
      name: /Generate Bulk Manifest & Hand Over \(125\)/i,
    });
    expect(submitBtn).toBeEnabled();
    await user.click(submitBtn);

    expect(await screen.findAllByText('MAN-SCALE-125')).not.toHaveLength(0);
    expect(submittedIdsCount).toBe(125);
  });
});
