import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { NdrCaseDto, NotificationDto, ShipmentDto } from '@mca/shared';
import { clearAuthSession, setAuthSession } from '@/lib/api';
import { RtoInwardTab } from '@/components/hub/RtoInwardTab';
import { NdrAlertsPanel } from '@/components/portal/NdrAlertsPanel';
import { ShipmentsTab } from '@/components/portal/ShipmentsTab';

function makeDeliveredShipment(): ShipmentDto {
  return {
    id: 'ship-delv-1',
    orderNumber: 'MCA-20260120-DELV1',
    userId: 'u1',
    carrierId: 'car-1',
    carrierCode: 'DTDC',
    carrierName: 'DTDC',
    awbNumber: 'DTDC-7778889990',
    direction: 'FORWARD',
    serviceType: 'SURFACE',
    fulfillmentMode: 'HUB_DROP',
    paymentMode: 'PREPAID',
    codAmount: null,
    declaredValue: '1500.00',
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
    canonicalStatus: 'DELIVERED',
    labelUrl: '/api/v1/shipments/ship-delv-1/label',
    parentShipmentId: null,
    isExternalReturn: false,
    externalLabelRef: null,
    bookingChannel: 'PORTAL',
    bookedByStaffName: null,
    counterPaymentMode: null,
    counterPaymentRef: null,
    createdAt: '2026-01-15T09:00:00.000Z',
    updatedAt: '2026-01-20T10:00:00.000Z',
  };
}

describe('Slice 6 UI: NDR Actions, Reverse Return Modal & Hub RTO/External Returns', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    clearAuthSession();
  });

  it('handles NDR Reattempt, RTO, and notification mark-read in NdrAlertsPanel', async () => {
    const onNdrUpdated = vi.fn();
    const onNotificationRead = vi.fn();

    const ndr: NdrCaseDto = {
      id: 'ndr-1',
      shipmentId: 'ship-1',
      orderNumber: 'MCA-NDR-1',
      awbNumber: 'DTDC-111',
      carrierCode: 'DTDC',
      carrierName: 'DTDC',
      reasonCode: 'Customer unreachable',
      attemptCount: 1,
      actionTaken: 'PENDING',
      updatedPhone: null,
      updatedInstructions: null,
      resolvedAt: null,
      createdAt: '2026-01-15T09:00:00.000Z',
      updatedAt: '2026-01-15T09:00:00.000Z',
    };

    const notif: NotificationDto = {
      id: 'notif-1',
      userId: 'u1',
      targetRole: null,
      type: 'NDR_OPEN',
      title: 'Delivery Exception',
      message: 'Please act on NDR',
      referenceId: 'MCA-NDR-1',
      isRead: false,
      createdAt: '2026-01-15T09:00:00.000Z',
    };

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ndrCase: { ...ndr, actionTaken: 'REATTEMPT', updatedPhone: '9829055566' },
            shipmentStatus: 'NDR_OPEN',
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ notification: { ...notif, isRead: true } }),
          { status: 200 },
        ),
      );

    const user = userEvent.setup();
    render(
      <NdrAlertsPanel
        ndrCases={[ndr]}
        notifications={[notif]}
        isLoading={false}
        error={null}
        onRetry={() => {}}
        onNdrUpdated={onNdrUpdated}
        onNotificationRead={onNotificationRead}
      />,
    );

    await user.click(screen.getByRole('button', { name: /Request Reattempt/i }));
    await user.type(screen.getByLabelText(/Alternate phone for MCA-NDR-1/i), '9829055566');
    await user.type(
      screen.getByLabelText(/Delivery instructions for MCA-NDR-1/i),
      'Call before reaching',
    );
    await user.click(screen.getByRole('button', { name: /Submit Reattempt/i }));

    await waitFor(() =>
      expect(onNdrUpdated).toHaveBeenCalledWith(
        expect.objectContaining({ actionTaken: 'REATTEMPT' }),
        'NDR_OPEN',
      ),
    );

    await user.click(screen.getByRole('button', { name: /Mark Read/i }));
    await waitFor(() =>
      expect(onNotificationRead).toHaveBeenCalledWith(
        expect.objectContaining({ isRead: true }),
      ),
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('books reverse return with Idempotency-Key from DELIVERED row in ShipmentsTab', async () => {
    const onReturnCreated = vi.fn();
    const delivered = makeDeliveredShipment();
    const reverseCreated: ShipmentDto = {
      ...delivered,
      id: 'ship-rev-1',
      orderNumber: 'MCA-REV-1',
      awbNumber: 'REV-DTDC-100',
      direction: 'REVERSE',
      parentShipmentId: delivered.id,
      canonicalStatus: 'LABEL_GENERATED',
    };

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({ shipment: reverseCreated, wallet: null, idempotentReplay: false }),
        { status: 201 },
      ),
    );

    const user = userEvent.setup();
    render(
      <ShipmentsTab
        shipments={[delivered]}
        statusFilter=""
        isLoading={false}
        error={null}
        onStatusFilterChange={() => {}}
        onRetry={() => {}}
        onShipmentCancelled={() => {}}
        onReturnCreated={onReturnCreated}
      />,
    );

    const returnBtns = screen.getAllByRole('button', { name: /Request Return/i });
    await user.click(returnBtns[0]);

    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Return Reason/i), 'Size mismatch');
    await user.click(within(dialog).getByRole('button', { name: /Confirm Reverse Pickup/i }));

    await waitFor(() =>
      expect(onReturnCreated).toHaveBeenCalledWith(
        expect.objectContaining({ shipment: expect.objectContaining({ id: 'ship-rev-1' }) }),
      ),
    );
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/api/v1/shipments/ship-delv-1/return');
    expect(new Headers(init?.headers).get('Idempotency-Key')).toBeTruthy();
  });

  it('processes RTO inward, RTO vendor handover, and external return intake in RtoInwardTab', async () => {
    setAuthSession('hub-tok', 'hub-ref', {
      id: 'staff-1',
      role: 'HUB_OPERATOR',
      name: 'Staff',
      email: 'staff@mca-kota.in',
      phone: '9000000002',
      kycStatus: 'APPROVED',
      isActive: true,
    });

    const delivered = makeDeliveredShipment();
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            carriers: [{ id: 'car-1', code: 'DTDC', name: 'DTDC', hubHandlingFeeInr: '15.00' }],
            vendors: [{ id: 'ven-1', name: 'Kota Traders', email: 'v@mca.in', businessName: 'Kota Traders Pvt Ltd' }],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            shipment: { ...delivered, canonicalStatus: 'RTO_RECEIVED_AT_HUB' },
            rtoDebitedInr: '110.00',
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            shipment: { ...delivered, canonicalStatus: 'RTO_DELIVERED_TO_VENDOR' },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            shipment: {
              ...delivered,
              id: 'ship-ext-1',
              awbNumber: 'AMZ-RET-555',
              canonicalStatus: 'RECEIVED_AT_HUB',
              isExternalReturn: true,
            },
            chargedInr: '17.70',
            wallet: null,
          }),
          { status: 201 },
        ),
      );

    const user = userEvent.setup();
    render(<RtoInwardTab />);

    expect(await screen.findByText(/Kota Traders Pvt Ltd/i)).toBeInTheDocument();

    await user.type(screen.getByLabelText(/Returning AWB \/ Order Number/i), 'DTDC-7778889990');
    await user.click(screen.getByRole('button', { name: /Mark RTO Received at Hub/i }));
    expect(await screen.findByText(/₹110\.00 RTO charge applied/i)).toBeInTheDocument();

    await user.type(screen.getByLabelText(/RTO AWB \/ Order Number/i), 'DTDC-7778889990');
    await user.click(screen.getByRole('button', { name: /Confirm Vendor Handover/i }));
    expect(await screen.findByText(/Handed over DTDC-7778889990/i)).toBeInTheDocument();

    await user.type(screen.getByLabelText(/External AWB/i), 'AMZ-RET-555');
    await user.type(screen.getByLabelText(/Actual Weight \(kg\)/i), '0.75');
    await user.click(screen.getByRole('button', { name: /Log External Return & Bill Hub Fee/i }));
    expect(await screen.findByText(/Charged ₹17\.70 hub handling fee/i)).toBeInTheDocument();

    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});
