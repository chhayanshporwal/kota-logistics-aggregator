import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ShipmentDto, WeightDiscrepancyDto } from '@mca/shared';
import { clearAuthSession, setAuthSession } from '@/lib/api';
import HubPage from '@/app/hub/page';
import { DiscrepanciesPanel } from '@/components/portal/DiscrepanciesPanel';

const mockPush = vi.fn();
const mockReplace = vi.fn();
const mockRouter = { push: mockPush, replace: mockReplace };

vi.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
}));

function makeHubShipment(overrides: Partial<ShipmentDto> = {}): ShipmentDto {
  return {
    id: 'ship-hub-1',
    orderNumber: 'MCA-20260115-0001',
    userId: 'user-1',
    carrierId: 'car-1',
    carrierCode: 'DTDC',
    carrierName: 'DTDC',
    awbNumber: 'DTDC-1122334455',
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
      line1: 'Lower Parel',
      city: 'Mumbai',
      state: 'Maharashtra',
      pincode: '400001',
    },
    declaredWeightKg: '0.500',
    dimensionsJson: null,
    chargeableWeightKg: '0.500',
    actualHubWeightKg: '0.500',
    carrierCostInr: '55.00',
    codFeeInr: null,
    customerPriceInr: '90.00',
    gstInr: '13.73',
    passThroughEdd: '3-4 business days',
    routingCode: 'MET-400',
    canonicalStatus: 'RECEIVED_AT_HUB',
    labelUrl: '/api/v1/shipments/ship-hub-1/label',
    parentShipmentId: null,
    isExternalReturn: false,
    externalLabelRef: null,
    bookingChannel: 'PORTAL',
    bookedByStaffName: null,
    counterPaymentMode: null,
    counterPaymentRef: null,
    createdAt: '2026-01-15T09:00:00.000Z',
    updatedAt: '2026-01-15T10:00:00.000Z',
    ...overrides,
  };
}

function makeDiscrepancy(overrides: Partial<WeightDiscrepancyDto> = {}): WeightDiscrepancyDto {
  return {
    id: 'wd-1',
    shipmentId: 'ship-hub-1',
    orderNumber: 'MCA-20260115-0001',
    awbNumber: 'DTDC-1122334455',
    userId: 'user-1',
    declaredWeightKg: '0.500',
    actualWeightKg: '2.000',
    declaredChargeableKg: '0.500',
    actualChargeableKg: '2.000',
    differentialInr: '85.50',
    status: 'OPEN',
    disputeDeadlineAt: '2026-01-17T10:00:00.000Z',
    disputeReason: null,
    resolutionNotes: null,
    resolvedBy: null,
    resolvedAt: null,
    createdAt: '2026-01-15T10:00:00.000Z',
    updatedAt: '2026-01-15T10:00:00.000Z',
    ...overrides,
  };
}

describe('Kota Hub Inward Scan (/hub) & Weight Discrepancy Panel', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockPush.mockReset();
    mockReplace.mockReset();
    clearAuthSession();
  });

  it('blocks non-staff roles on /hub and processes verified + discrepancy inward scans for HUB_OPERATOR', async () => {
    setAuthSession('ret-tok', 'ret-ref', {
      id: 'ret-1',
      role: 'RETAIL_CUSTOMER',
      name: 'Retail',
      email: 'retail@mca-kota.in',
      phone: '9829012345',
      kycStatus: 'APPROVED',
      isActive: true,
    });

    const { unmount } = render(<HubPage />);
    expect(await screen.findByText(/Kota Hub Staff Access Required/i)).toBeInTheDocument();
    unmount();

    setAuthSession('hub-tok', 'hub-ref', {
      id: 'staff-1',
      role: 'HUB_OPERATOR',
      name: 'Kota Hub Staff',
      email: 'staff@mca-kota.in',
      phone: '9000000002',
      kycStatus: 'APPROVED',
      isActive: true,
    });

    const createObjectUrlSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:mock-inward-label');
    const revokeObjectUrlSpy = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => undefined);

    const pendingInwardItem = {
      id: 'ship-incoming-1',
      orderNumber: 'MCA-20261129-IN1',
      awbNumber: 'DTDC-1122334455',
      carrierId: 'car-1',
      carrierCode: 'DTDC',
      carrierName: 'DTDC',
      serviceType: 'SURFACE',
      fulfillmentMode: 'PICKUP',
      canonicalStatus: 'LABEL_GENERATED',
      paymentMode: 'PREPAID',
      senderName: 'Kota Shop',
      senderPhone: '9829012345',
      originCity: 'Kota',
      originPincode: '324005',
      receiverName: 'Mumbai Buyer',
      receiverPhone: '9820012345',
      destCity: 'Mumbai',
      destState: 'Maharashtra',
      destPincode: '400001',
      declaredWeightKg: '0.500',
      chargeableWeightKg: '0.500',
      dimensionsCm: null,
      pieceCount: 1,
      isFragile: true,
      isCritical: false,
      isOdaPincode: false,
      deliveryVerificationMode: 'STANDARD',
      specialHandlingNotes: null,
      insuranceOpted: false,
      hubBinLocation: null,
      bookingChannel: 'PORTAL',
      createdAt: '2026-11-29T08:00:00.000Z',
    };

    let scanCallIdx = 0;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/v1/hub/intake-options')) {
        return new Response(
          JSON.stringify({
            carriers: [{ id: 'car-1', code: 'DTDC', name: 'DTDC', hubHandlingFeeInr: '15.00' }],
            vendors: [],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/v1/hub/pending-inward')) {
        return new Response(
          JSON.stringify({ items: [pendingInwardItem], total: 1 }),
          { status: 200 },
        );
      }
      if (url.includes('/api/v1/shipments/ship-incoming-1/label')) {
        return new Response(new Blob(['%PDF-1.4 label'], { type: 'application/pdf' }), {
          status: 200,
          headers: { 'Content-Disposition': 'inline; filename="DTDC-1122334455.pdf"' },
        });
      }
      if (url.includes('/api/v1/hub/scan/inward')) {
        scanCallIdx += 1;
        if (scanCallIdx === 1) {
          return new Response(
            JSON.stringify({
              shipment: makeHubShipment({ hubBinLocation: 'BAY-DTDC', tamperEvidentSealNo: 'SEAL-1' }),
              actualChargeableKg: '0.500',
              discrepancy: null,
              wallet: null,
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            shipment: makeHubShipment({
              id: 'ship-hub-2',
              awbNumber: 'DTDC-9988776655',
              orderNumber: 'MCA-20260115-0002',
              actualHubWeightKg: '2.000',
              hubBinLocation: 'BAY-DTDC',
            }),
            actualChargeableKg: '2.000',
            discrepancy: makeDiscrepancy({
              id: 'wd-2',
              awbNumber: 'DTDC-9988776655',
              orderNumber: 'MCA-20260115-0002',
            }),
            wallet: null,
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ groups: [], carrierSummary: [], manifests: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 0 } }), { status: 200 });
    });

    const user = userEvent.setup();
    render(<HubPage />);

    const idInput = await screen.findByLabelText(/AWB \/ Order Barcode/i);
    expect(screen.getByText('Hub Operations')).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: /Admin sections/i })).not.toBeInTheDocument();

    // Expected Incoming table/cards + Print 4x6 Label + Load for Weigh-In
    expect(await screen.findByText(/Expected Incoming Online Bookings \(1\)/i)).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: /Print 4×6 Label/i })[0]);
    await waitFor(() => expect(createObjectUrlSpy).toHaveBeenCalledTimes(1));
    expect(revokeObjectUrlSpy).toHaveBeenCalled();

    await user.click(screen.getAllByRole('button', { name: /Load for Weigh-In/i })[0]);
    expect(idInput).toHaveValue('DTDC-1122334455');

    const weightInput = screen.getByLabelText(/Actual Scale Weight/i);
    const binInput = screen.getByLabelText(/Staging Bin/i);
    const sealInput = screen.getByLabelText(/Tamper-Evident Seal #/i);
    const submitBtn = screen.getByRole('button', { name: /Record Inward Scan/i });

    await user.type(weightInput, '0.5');
    await user.type(binInput, 'BAY-DTDC');
    await user.type(sealInput, 'SEAL-1');
    await user.click(submitBtn);

    expect(await screen.findAllByText('Weight Verified')).not.toHaveLength(0);
    expect(screen.getAllByRole('button', { name: /Go to Manifests/i }).length).toBeGreaterThanOrEqual(1);

    await user.type(idInput, 'DTDC-9988776655');
    await user.type(weightInput, '2.0');
    await user.click(submitBtn);

    expect(await screen.findByText(/Weight Discrepancy Flagged/i)).toBeInTheDocument();
    expect(screen.getByText('HOLD: ₹85.50')).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.filter(([u]) => String(u).includes('/api/v1/hub/scan/inward')),
    ).toHaveLength(2);
  });

  it('renders unified AdminHeader with active Hub Console tab for SUPER_ADMIN on /hub', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ items: [], total: 0, carriers: [], vendors: [] }), { status: 200 }),
    );
    setAuthSession('adm-tok', 'adm-ref', {
      id: 'admin-1',
      role: 'SUPER_ADMIN',
      name: 'Super Admin',
      email: 'admin@mca-kota.in',
      phone: '9000000001',
      kycStatus: 'APPROVED',
      isActive: true,
    });

    render(<HubPage />);
    expect(await screen.findByLabelText(/AWB \/ Order Barcode/i)).toBeInTheDocument();

    const adminNav = screen.getByRole('navigation', { name: /Admin sections/i });
    expect(adminNav).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Analytics' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Shipments' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Carriers' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Hub Console' })).toHaveAttribute('aria-current', 'page');
  });

  it('allows owner to Accept & Pay or submit Dispute reason in DiscrepanciesPanel', async () => {
    const onUpdated = vi.fn();
    const openWd = makeDiscrepancy();

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            discrepancy: makeDiscrepancy({ status: 'DISPUTED', disputeReason: 'Box weighed 1.0 kg' }),
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            discrepancy: makeDiscrepancy({ status: 'ACCEPTED' }),
            wallet: {
              id: 'w1',
              userId: 'user-1',
              balanceInr: '914.50',
              holdAmountInr: '0.00',
              creditLimitInr: '0.00',
              availableBalanceInr: '914.50',
              updatedAt: '2026-01-15T10:05:00.000Z',
            },
          }),
          { status: 200 },
        ),
      );

    const user = userEvent.setup();
    render(
      <DiscrepanciesPanel
        discrepancies={[openWd]}
        isLoading={false}
        error={null}
        onRetry={() => {}}
        onUpdated={onUpdated}
      />,
    );

    await user.click(screen.getByRole('button', { name: /Dispute/i }));
    await user.type(
      screen.getByLabelText(/Dispute reason for MCA-20260115-0001/i),
      'Box weighed 1.0 kg',
    );
    await user.click(screen.getByRole('button', { name: /Submit Dispute/i }));

    await waitFor(() =>
      expect(onUpdated).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'DISPUTED' }),
      ),
    );

    await user.click(screen.getByRole('button', { name: /Accept & Pay ₹85\.50/i }));
    await waitFor(() =>
      expect(onUpdated).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'ACCEPTED' }),
        expect.objectContaining({ holdAmountInr: '0.00' }),
      ),
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
