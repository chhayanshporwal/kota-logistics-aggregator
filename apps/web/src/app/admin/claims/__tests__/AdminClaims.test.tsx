import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ShipmentClaimDto } from '@mca/shared';
import { clearAuthSession, setAuthSession } from '@/lib/api';
import AdminClaimsPage from '@/app/admin/claims/page';

const mockReplace = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: mockReplace }),
}));

function makeClaim(overrides: Partial<ShipmentClaimDto> = {}): ShipmentClaimDto {
  return {
    id: 'clm-1',
    claimNumber: 'CLM-20261128-ABC123',
    shipmentId: 'ship-1',
    orderNumber: 'MCA-1',
    awbNumber: 'DTDC-9988',
    userId: 'vendor-1',
    ownerName: 'Kota Traders',
    ownerEmail: 'vendor@mca-kota.in',
    carrierId: 'car-1',
    carrierCode: 'DTDC',
    carrierName: 'DTDC',
    reason: 'LOST',
    description: 'Parcel lost in transit',
    evidenceUrls: [],
    declaredValueInr: '4000.00',
    claimedAmountInr: '2500.00',
    liabilityCapInr: '1500.00',
    approvedAmountInr: null,
    status: 'SUBMITTED',
    adminNotes: null,
    reviewedBy: null,
    reviewedAt: null,
    paidAt: null,
    createdAt: '2026-11-28T00:00:00.000Z',
    updatedAt: '2026-11-28T00:00:00.000Z',
    ...overrides,
  };
}

describe('Admin Insurance Claims Page (/admin/claims)', () => {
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

    render(<AdminClaimsPage />);
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/portal'));
  });

  it('enforces inline liability cap and adjudicates APPROVE payout + REJECT validation', async () => {
    setAuthSession('admin-tok', 'admin-ref', {
      id: 'admin-1',
      role: 'SUPER_ADMIN',
      name: 'Super Admin',
      email: 'admin@mca-kota.in',
      phone: '9000000001',
      kycStatus: 'APPROVED',
      isActive: true,
    });

    const claim1 = makeClaim();
    const claim2 = makeClaim({
      id: 'clm-2',
      claimNumber: 'CLM-20261128-DEF456',
      awbNumber: 'DTDC-7766',
      reason: 'DAMAGED',
    });

    const paidClaim1 = makeClaim({
      status: 'PAID',
      approvedAmountInr: '1500.00',
      paidAt: '2026-11-28T02:00:00.000Z',
    });

    const rejectedClaim2 = makeClaim({
      id: 'clm-2',
      claimNumber: 'CLM-20261128-DEF456',
      awbNumber: 'DTDC-7766',
      reason: 'DAMAGED',
      status: 'REJECTED',
      adminNotes: 'Packaging not compliant',
    });

    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            claims: [claim1, claim2],
            pagination: { page: 1, limit: 50, total: 2, totalPages: 1 },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ claim: paidClaim1 }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ claim: rejectedClaim2 }), { status: 200 }),
      );

    const user = userEvent.setup();
    render(<AdminClaimsPage />);

    expect(await screen.findAllByText('CLM-20261128-ABC123')).not.toHaveLength(0);

    // Adjudicate Claim 1 -> over-cap blocked inline, then valid APPROVE succeeds
    const adjButtons = screen.getAllByRole('button', { name: /^Adjudicate$/i });
    await user.click(adjButtons[0]);

    const dialog1 = await screen.findByRole('dialog');
    expect(within(dialog1).getAllByText(/Max: ₹1500\.00/).length).toBeGreaterThanOrEqual(1);

    const amtInput = within(dialog1).getByLabelText(/Approved Payout Amount/i);
    await user.clear(amtInput);
    await user.type(amtInput, '1800');
    await user.click(within(dialog1).getByRole('button', { name: /Confirm Decision/i }));
    expect(
      await within(dialog1).findByText(/Approved amount must be > 0 and <= ₹1500\.00/i),
    ).toBeInTheDocument();

    await user.clear(amtInput);
    await user.type(amtInput, '1500');
    await user.click(within(dialog1).getByRole('button', { name: /Confirm Decision/i }));
    expect(
      await screen.findByText(/Claim CLM-20261128-ABC123 approved & ₹1500\.00 credited to wallet/i),
    ).toBeInTheDocument();

    // Adjudicate Claim 2 -> REJECT requires adminNotes
    const remainingAdj = screen.getAllByRole('button', { name: /^Adjudicate$/i });
    await user.click(remainingAdj[0]);

    const dialog2 = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog2).getByLabelText(/Decision/i), 'REJECT');
    await user.click(within(dialog2).getByRole('button', { name: /Confirm Decision/i }));
    expect(
      await within(dialog2).findByText(/Admin notes are required when rejecting a claim/i),
    ).toBeInTheDocument();

    await user.type(within(dialog2).getByLabelText(/Admin Notes/i), 'Packaging not compliant');
    await user.click(within(dialog2).getByRole('button', { name: /Confirm Decision/i }));
    expect(
      await screen.findByText(/Claim CLM-20261128-DEF456 updated to REJECTED/i),
    ).toBeInTheDocument();
  });

  it('renders empty and error states cleanly', async () => {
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
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'Claims service error' }), { status: 500 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            claims: [],
            pagination: { page: 1, limit: 50, total: 0, totalPages: 0 },
          }),
          { status: 200 },
        ),
      );

    const user = userEvent.setup();
    render(<AdminClaimsPage />);

    expect(await screen.findByText(/Claims service error/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Retry/i }));
    expect(await screen.findByText(/No insurance claims found/i)).toBeInTheDocument();
  });
});
