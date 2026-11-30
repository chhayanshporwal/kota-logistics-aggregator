import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AdminPartnerSplitsResponseDto } from '@mca/shared';
import { clearAuthSession, setAuthSession } from '@/lib/api';
import { PartnerSplitsTab } from '@/components/admin/remittances/PartnerSplitsTab';

describe('PartnerSplitsTab (/admin/remittances 4-Way Split & Carrier Payables)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    clearAuthSession();
    setAuthSession('adm-tok', 'adm-ref', {
      id: 'adm-1',
      role: 'SUPER_ADMIN',
      name: 'Super Admin',
      email: 'admin@mca-kota.in',
      phone: '9000000001',
      kycStatus: 'APPROVED',
      isActive: true,
    });
  });

  it('displays 4-way financial KPIs and settles an accrued carrier payable batch atomically', async () => {
    const initialData: AdminPartnerSplitsResponseDto = {
      splits: [
        {
          id: 'sp-1',
          shipmentId: 'sh-1',
          orderNumber: 'MCA-PARTNER-1',
          awbNumber: 'BD-PARTNER-1',
          externalOrderId: 'ALLEN-101',
          vendorId: 'vnd-1',
          vendorName: 'Allen Kota',
          businessName: 'Allen Kota Modules Store',
          carrierId: 'car-bd',
          carrierCode: 'BLUEDART',
          carrierName: 'Blue Dart',
          paymentFlow: 'PREPAID_SPLIT',
          splitStatus: 'SETTLED_VIA_PG_SPLIT',
          carrierPayableStatus: 'ACCRUED',
          goodsAmountInr: '4500.00',
          deliveryFeeInr: '160.00',
          totalCollectedInr: '4660.00',
          carrierShareInr: '110.00',
          gstReserveInr: '24.41',
          mcaNetMarginInr: '25.59',
          vendorNetPayableInr: '4500.00',
          rtoRecoveryChargedInr: '0.00',
          pgPaymentId: 'pay_pg_123',
          pgVendorTransferRef: 'trf_route_vnd_123',
          pgPlatformTransferRef: 'trf_route_mca_123',
          carrierSettlementRef: null,
          vendorSettledAt: '2026-11-30T00:00:00.000Z',
          carrierSettledAt: null,
          createdAt: '2026-11-30T00:00:00.000Z',
        },
      ],
      summary: {
        totalCollectedInr: '4660.00',
        totalVendorShareInr: '4500.00',
        totalCarrierPayableAccruedInr: '110.00',
        totalCarrierSettledInr: '0.00',
        totalGstReserveInr: '24.41',
        totalMcaNetMarginInr: '25.59',
      },
      carrierRollups: [
        {
          carrierId: 'car-bd',
          carrierCode: 'BLUEDART',
          carrierName: 'Blue Dart',
          accruedCount: 1,
          accruedPayableInr: '110.00',
          settledCount: 0,
          settledPayableInr: '0.00',
        },
      ],
      recentBatches: [],
      pagination: { page: 1, limit: 25, total: 1, totalPages: 1 },
    };

    const settledData: AdminPartnerSplitsResponseDto = {
      ...initialData,
      summary: {
        ...initialData.summary,
        totalCarrierPayableAccruedInr: '0.00',
        totalCarrierSettledInr: '110.00',
      },
      carrierRollups: [
        {
          ...initialData.carrierRollups[0],
          accruedCount: 0,
          accruedPayableInr: '0.00',
          settledCount: 1,
          settledPayableInr: '110.00',
        },
      ],
      splits: [
        {
          ...initialData.splits[0],
          carrierPayableStatus: 'SETTLED_TO_CARRIER',
          carrierSettlementRef: 'UTR-BD-9001',
        },
      ],
    };

    let settled = false;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/api/v1/admin/settlements/carrier-batches') && init?.method === 'POST') {
        settled = true;
        return new Response(
          JSON.stringify({
            batch: {
              id: 'csb-1',
              batchCode: 'CSB-20261130-ABC123',
              carrierId: 'car-bd',
              carrierCode: 'BLUEDART',
              carrierName: 'Blue Dart',
              settlementMode: 'BANK_NEFT',
              shipmentCount: 1,
              totalCarrierPayableInr: '110.00',
              paymentReference: 'UTR-BD-9001',
              settledAt: '2026-11-30T01:00:00.000Z',
              createdAt: '2026-11-30T01:00:00.000Z',
            },
            idempotentReplay: false,
          }),
          { status: 201 },
        );
      }
      return new Response(JSON.stringify(settled ? settledData : initialData), { status: 200 });
    });

    const user = userEvent.setup();
    render(<PartnerSplitsTab />);

    expect((await screen.findAllByText('₹4660.00')).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('₹24.41').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('₹25.59').length).toBeGreaterThanOrEqual(1);

    await user.click(screen.getByRole('button', { name: /Settle Carrier Batch/i }));
    await user.type(screen.getByLabelText(/UTR \/ Wallet Settlement Reference/i), 'UTR-BD-9001');
    await user.click(screen.getByRole('button', { name: /Confirm Batch Settlement/i }));

    expect(await screen.findByText(/CSB-20261130-ABC123/i)).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getAllByText('SETTLED_TO_CARRIER').length).toBeGreaterThanOrEqual(2),
    );

    const postCall = fetchMock.mock.calls.find(
      ([u, init]) =>
        String(u).includes('/carrier-batches') && init?.method === 'POST',
    );
    expect(postCall).toBeDefined();
    expect(new Headers(postCall![1]?.headers).get('Idempotency-Key')).toBeTruthy();
  });
});
