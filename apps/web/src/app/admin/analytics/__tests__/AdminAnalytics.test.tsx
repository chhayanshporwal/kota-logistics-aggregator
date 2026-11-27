import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AdminAnalyticsOverviewDto, AnalyticsWindow } from '@mca/shared';
import { clearAuthSession, setAuthSession } from '@/lib/api';
import AdminAnalyticsPage from '@/app/admin/analytics/page';

const mockReplace = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: mockReplace }),
}));

function makeOverview(win: AnalyticsWindow = '30d', withPendingKyc = true): AdminAnalyticsOverviewDto {
  return {
    kpis: {
      window: win,
      totalShipments: win === 'today' ? 4 : 25,
      activeInTransitCount: 6,
      deliveredCount: win === 'today' ? 2 : 18,
      deliveredPct: win === 'today' ? 50 : 72,
      rtoCount: 2,
      rtoPct: 8,
      openNdrCount: 3,
      grossRevenueInr: win === 'today' ? '450.00' : '3250.00',
      netMarginInr: win === 'today' ? '95.00' : '640.00',
    },
    carrierMatrix: [
      {
        carrierId: 'car-1',
        carrierCode: 'DTDC',
        carrierName: 'DTDC',
        segment: 'PARCEL',
        isActive: true,
        orderVolume: 15,
        deliveredCount: 12,
        deliverySuccessPct: 80,
        rtoCount: 1,
        rtoPct: 6.7,
        lostOrDamagedCount: 0,
        avgDeliveryHours: 52.4,
        avgSlaHours: 72,
        grossRevenueInr: '1900.00',
        netMarginInr: '410.00',
      },
    ],
    exceptions: {
      stuckShipments: [
        {
          id: 'ship-stuck-1',
          orderNumber: 'MCA-STUCK-1',
          awbNumber: 'DTDC-STUCK-1',
          carrierCode: 'DTDC',
          canonicalStatus: 'IN_TRANSIT',
          hoursStuck: 62,
        },
      ],
      openWeightDisputes: [],
      pendingVendorKycs: withPendingKyc
        ? [
            {
              userId: 'kyc-vendor-1',
              name: 'Ramesh Sharma',
              email: 'ramesh@kota.in',
              phone: '9829012345',
              businessName: 'Hadoti Exports',
              gstin: '08AABCH1234K1Z2',
              createdAt: '2026-11-27T00:00:00.000Z',
            },
          ]
        : [],
      overdueCodRemittances: [],
    },
  };
}

describe('Admin Analytics Dashboard Page (/admin/analytics)', () => {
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

    render(<AdminAnalyticsPage />);
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/portal'));
  });

  it('switches windows, approves pending KYC inline, and triggers CSV export with Bearer auth', async () => {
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
      .mockReturnValue('blob:mock-csv-url');
    const revokeObjectUrlSpy = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => undefined);

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify(makeOverview('30d', true)), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(makeOverview('today', true)), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ userId: 'kyc-vendor-1', kycStatus: 'APPROVED' }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify(makeOverview('today', false)), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(new Blob(['orderNumber,awbNumber\r\n'], { type: 'text/csv' }), {
          status: 200,
          headers: {
            'Content-Type': 'text/csv',
            'Content-Disposition': 'attachment; filename="shipments-ledger-today.csv"',
          },
        }),
      );

    const user = userEvent.setup();
    render(<AdminAnalyticsPage />);

    expect(await screen.findByText('₹3250.00')).toBeInTheDocument();
    expect(screen.getAllByText('DTDC')).not.toHaveLength(0);

    // Switch window to Today
    await user.click(screen.getByRole('button', { name: 'Today' }));
    expect(await screen.findByText('₹450.00')).toBeInTheDocument();

    // Open Pending KYCs exception tab and Approve inline
    await user.click(screen.getByRole('tab', { name: /Pending KYCs/i }));
    expect(await screen.findByText('Hadoti Exports')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Approve/i }));

    expect(await screen.findByText(/Vendor KYC updated to APPROVED/i)).toBeInTheDocument();
    expect(
      await screen.findByText(/No vendor KYC applications awaiting review/i),
    ).toBeInTheDocument();

    // Export Shipments CSV
    await user.click(screen.getByRole('button', { name: /Shipments CSV/i }));
    await waitFor(() => expect(createObjectUrlSpy).toHaveBeenCalledTimes(1));
    const exportCall = fetchMock.mock.calls.find(([url]) =>
      String(url).includes('/api/v1/admin/analytics/export?type=shipments&window=today'),
    );
    expect(exportCall).toBeDefined();
    expect(new Headers(exportCall![1]?.headers).get('Authorization')).toBe('Bearer admin-tok');
    expect(revokeObjectUrlSpy).toHaveBeenCalled();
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
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'Analytics query failed' }), { status: 500 }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify(makeOverview('30d', false)), { status: 200 }));

    const user = userEvent.setup();
    render(<AdminAnalyticsPage />);

    expect(await screen.findByText(/Analytics query failed/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Retry/i }));
    expect(await screen.findByText('₹3250.00')).toBeInTheDocument();
  });
});
