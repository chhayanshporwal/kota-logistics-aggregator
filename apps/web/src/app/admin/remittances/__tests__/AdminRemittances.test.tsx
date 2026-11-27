import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CodRemittanceDto, CodRemittancePreviewDto } from '@mca/shared';
import { clearAuthSession, setAuthSession } from '@/lib/api';
import AdminRemittancesPage from '@/app/admin/remittances/page';

const mockReplace = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: mockReplace }),
}));

function makePreview(): CodRemittancePreviewDto {
  return {
    vendorId: 'vendor-1',
    vendorName: 'Kota Traders',
    businessName: 'Kota Traders Pvt Ltd',
    eligibleShipmentCount: 2,
    carrierSettledCount: 2,
    carrierSettledInr: '1500.00',
    totalCodInr: '1500.00',
    pendingDuesInr: '200.00',
    netPayableInr: '1300.00',
    maskedBankAccount: 'XXXX1234',
    ifscCode: 'HDFC0001234',
    shipments: [
      {
        id: 'ship-1',
        orderNumber: 'MCA-1',
        awbNumber: 'DTDC-1',
        carrierCode: 'DTDC',
        codAmountInr: '1000.00',
        carrierCodSettledInr: '1000.00',
        carrierCodRef: 'SET-01',
      },
      {
        id: 'ship-2',
        orderNumber: 'MCA-2',
        awbNumber: 'DTDC-2',
        carrierCode: 'DTDC',
        codAmountInr: '500.00',
        carrierCodSettledInr: '500.00',
        carrierCodRef: 'SET-01',
      },
    ],
  };
}

function makeRemittance(overrides: Partial<CodRemittanceDto> = {}): CodRemittanceDto {
  return {
    id: 'rem-1',
    vendorId: 'vendor-1',
    vendorName: 'Kota Traders',
    businessName: 'Kota Traders Pvt Ltd',
    batchCode: 'REM-20261128-ABCDEF',
    totalCodInr: '1500.00',
    deductionsInr: '200.00',
    netPayableInr: '1300.00',
    deductionsJson: { settledWalletDeficitInr: '200.00' },
    payoutMethod: 'BANK_NEFT',
    status: 'PENDING',
    utrNumber: null,
    notes: null,
    shipmentCount: 2,
    paidAt: null,
    createdAt: '2026-11-28T00:00:00.000Z',
    ...overrides,
  };
}

describe('Admin COD Remittances Page (/admin/remittances)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockReplace.mockReset();
    clearAuthSession();
  });

  it('redirects non-admin users to /portal', async () => {
    setAuthSession('v-tok', 'v-ref', {
      id: 'vendor-1',
      role: 'VENDOR',
      name: 'Kota Traders',
      email: 'vendor@mca-kota.in',
      phone: '9000000004',
      kycStatus: 'APPROVED',
      isActive: true,
    });

    render(<AdminRemittancesPage />);
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/portal'));
  });

  it('creates a COD remittance batch, exports NEFT CSV, and settles via BANK_NEFT', async () => {
    setAuthSession('admin-tok', 'admin-ref', {
      id: 'admin-1',
      role: 'SUPER_ADMIN',
      name: 'Super Admin',
      email: 'admin@mca-kota.in',
      phone: '9000000001',
      kycStatus: 'APPROVED',
      isActive: true,
    });

    const pendingBatch = makeRemittance({ status: 'PENDING' });
    const paidBatch = makeRemittance({
      status: 'PAID',
      utrNumber: 'HDFC261128000999',
      paidAt: '2026-11-28T01:00:00.000Z',
    });

    const createObjectUrlSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:mock-neft-url');
    const revokeObjectUrlSpy = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => undefined);

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      // Initial preview + list
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ previews: [makePreview()] }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            remittances: [],
            pagination: { page: 1, limit: 30, total: 0, totalPages: 0 },
          }),
          { status: 200 },
        ),
      )
      // Create batch
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ remittance: pendingBatch, idempotentReplay: false }), {
          status: 201,
        }),
      )
      // Reload after create
      .mockResolvedValueOnce(new Response(JSON.stringify({ previews: [] }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            remittances: [pendingBatch],
            pagination: { page: 1, limit: 30, total: 1, totalPages: 1 },
          }),
          { status: 200 },
        ),
      )
      // NEFT CSV download
      .mockResolvedValueOnce(
        new Response(new Blob(['BatchCode,AccountNumber\r\nREM-20261128-ABCDEF,1234\r\n'], { type: 'text/csv' }), {
          status: 200,
          headers: {
            'Content-Type': 'text/csv',
            'Content-Disposition': 'attachment; filename="neft-REM-20261128-ABCDEF.csv"',
          },
        }),
      )
      // Settle batch
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ remittance: paidBatch, idempotentReplay: false }), {
          status: 200,
        }),
      )
      // Reload after settle
      .mockResolvedValueOnce(new Response(JSON.stringify({ previews: [] }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            remittances: [paidBatch],
            pagination: { page: 1, limit: 30, total: 1, totalPages: 1 },
          }),
          { status: 200 },
        ),
      );

    const user = userEvent.setup();
    render(<AdminRemittancesPage />);

    expect(await screen.findAllByText('Kota Traders Pvt Ltd')).not.toHaveLength(0);
    expect(screen.getAllByText('₹1300.00')).not.toHaveLength(0);

    // Create batch
    const createBtns = screen.getAllByRole('button', { name: /Create Batch/i });
    await user.click(createBtns[0]);

    expect(
      await screen.findByText(/Created COD remittance batch REM-20261128-ABCDEF/i),
    ).toBeInTheDocument();

    const createCall = fetchMock.mock.calls.find(
      ([url, init]) => String(url).endsWith('/api/v1/admin/remittances') && init?.method === 'POST',
    );
    expect(createCall).toBeDefined();
    expect(new Headers(createCall![1]?.headers).get('Idempotency-Key')).toBeTruthy();

    // Download NEFT CSV
    const neftBtns = screen.getAllByRole('button', { name: /NEFT CSV/i });
    await user.click(neftBtns[0]);
    await waitFor(() => expect(createObjectUrlSpy).toHaveBeenCalledTimes(1));
    expect(revokeObjectUrlSpy).toHaveBeenCalled();

    // Open settle dialog & submit BANK_NEFT with UTR
    const settleBtns = screen.getAllByRole('button', { name: /Settle Batch/i });
    await user.click(settleBtns[0]);

    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Bank UTR Reference/i), 'HDFC261128000999');
    await user.click(within(dialog).getByRole('button', { name: /Confirm Settlement/i }));

    expect(
      await screen.findByText(/Settled batch REM-20261128-ABCDEF via BANK_NEFT/i),
    ).toBeInTheDocument();
  });

  it('shows error state with Retry on API failure', async () => {
    setAuthSession('admin-tok', 'admin-ref', {
      id: 'admin-1',
      role: 'SUPER_ADMIN',
      name: 'Super Admin',
      email: 'admin@mca-kota.in',
      phone: '9000000001',
      kycStatus: 'APPROVED',
      isActive: true,
    });

    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Database unavailable' }), { status: 500 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Database unavailable' }), { status: 500 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ previews: [] }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            remittances: [],
            pagination: { page: 1, limit: 30, total: 0, totalPages: 0 },
          }),
          { status: 200 },
        ),
      );

    const user = userEvent.setup();
    render(<AdminRemittancesPage />);

    expect(await screen.findByText(/Database unavailable/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Retry/i }));
    expect(await screen.findByText(/No unremitted delivered COD orders/i)).toBeInTheDocument();
  });
});
