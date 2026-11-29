import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AdminCarrierDto } from '@/lib/api';
import { setAuthSession, clearAuthSession } from '@/lib/api';
import AdminCarriersPage from '@/app/admin/carriers/page';

const mockReplace = vi.fn();
const mockRouter = { replace: mockReplace, push: vi.fn() };
vi.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
}));

function makeCarrier(overrides: Partial<AdminCarrierDto> = {}): AdminCarrierDto {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    code: 'DTDC',
    name: 'DTDC',
    segment: 'PARCEL',
    integrationMode: 'API',
    isActive: true,
    isPresetDefault: true,
    hasCredentials: false,
    rateCardCount: 0,
    updatedAt: '2026-01-01T00:00:00.000Z',
    config: {
      id: 'cfg-1',
      carrierId: '11111111-1111-4111-8111-111111111111',
      volumetricDivisor: 5000,
      minWeightKg: '0.500',
      weightSlabKg: '0.500',
      markupType: 'PCT',
      retailMarkup: '15.00',
      vendorMarkup: '10.00',
      hubHandlingFee: '15.00',
      codFeePct: '2.00',
      codFeeMin: '30.00',
      carrierRemitDays: 7,
      vendorPayoutDays: 9,
      rtoChargePct: '100.00',
      liabilityCapInr: '1500.00',
      claimWindowDays: 7,
      disputeWindowHrs: 48,
      updatedBy: null,
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    ...overrides,
  };
}

describe('Admin Carriers Console', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockReplace.mockReset();
    clearAuthSession();
    setAuthSession('test-access-token', 'test-refresh-token', {
      id: 'admin-1',
      role: 'SUPER_ADMIN',
      name: 'Super Admin',
      email: 'admin@mca-kota.in',
      phone: '9000000001',
      kycStatus: 'APPROVED',
      isActive: true,
    });
  });

  it('renders preset warning banner, carrier rows, and supports search & segment filtering', async () => {
    const carriers = [
      makeCarrier(),
      makeCarrier({
        id: '22222222-2222-4222-8222-222222222222',
        code: 'VRL',
        name: 'VRL Logistics',
        segment: 'B2B',
        integrationMode: 'HYBRID',
        isPresetDefault: false,
        hasCredentials: true,
        rateCardCount: 4,
      }),
    ];

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ carriers }), { status: 200 }),
    );

    const user = userEvent.setup();
    render(<AdminCarriersPage />);

    expect(
      await screen.findByText(
        'Default industry presets loaded — update to match your signed carrier contract.',
      ),
    ).toBeInTheDocument();

    expect(screen.getAllByText('DTDC').length).toBeGreaterThan(0);
    expect(screen.getByText('VRL Logistics')).toBeInTheDocument();
    expect(screen.getByText('Configured')).toBeInTheDocument();
    expect(screen.getByText('Not Set')).toBeInTheDocument();

    // Search filter
    const searchInput = screen.getByLabelText('Search carriers by code or name');
    await user.type(searchInput, 'VRL');
    expect(screen.queryAllByText('DTDC')).toHaveLength(0);
    expect(screen.getByText('VRL Logistics')).toBeInTheDocument();

    // Clear search and filter by segment B2B
    await user.clear(searchInput);
    await user.selectOptions(screen.getByLabelText('Filter by segment'), 'B2B');
    expect(screen.queryAllByText('DTDC')).toHaveLength(0);
    expect(screen.getByText('VRL Logistics')).toBeInTheDocument();
  });

  it('submits updated config payload and clears preset warning banner when last preset is saved', async () => {
    const initialCarrier = makeCarrier({ isPresetDefault: true });
    const updatedCarrier = makeCarrier({
      isPresetDefault: false,
      hasCredentials: true,
      config: {
        ...initialCarrier.config,
        volumetricDivisor: 4000,
        retailMarkup: '18.50',
      },
    });

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ carriers: [initialCarrier] }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ carrier: updatedCarrier }), { status: 200 }),
      );

    const user = userEvent.setup();
    render(<AdminCarriersPage />);

    await screen.findAllByText('DTDC');
    expect(
      screen.getByText(
        'Default industry presets loaded — update to match your signed carrier contract.',
      ),
    ).toBeInTheDocument();

    await user.click(screen.getByLabelText('Edit config for DTDC'));
    const dialog = await screen.findByRole('dialog');

    const divisorInput = within(dialog).getByLabelText('Volumetric Divisor');
    await user.clear(divisorInput);
    await user.type(divisorInput, '4000');

    const retailInput = within(dialog).getByLabelText('Retail Markup');
    await user.clear(retailInput);
    await user.type(retailInput, '18.5');

    const credsInput = within(dialog).getByLabelText(/API Credentials/i);
    await user.click(credsInput);
    await user.paste('{"apiKey":"test-secret-key"}');

    await user.click(within(dialog).getByRole('button', { name: 'Save Contract Terms' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    const patchCall = fetchMock.mock.calls[1];
    expect(patchCall[0]).toContain(`/api/v1/admin/carriers/${initialCarrier.id}/config`);
    expect(patchCall[1]?.method).toBe('PATCH');
    const sentBody = JSON.parse(patchCall[1]?.body as string);
    expect(sentBody.volumetricDivisor).toBe(4000);
    expect(sentBody.retailMarkup).toBe(18.5);
    expect(sentBody.credentials).toEqual({ apiKey: 'test-secret-key' });

    // Banner disappears once the only preset carrier is saved
    await waitFor(() => {
      expect(
        screen.queryByText(
          'Default industry presets loaded — update to match your signed carrier contract.',
        ),
      ).not.toBeInTheDocument();
    });
  });

  it('displays structured row-level CSV validation errors on 400 response', async () => {
    const carrier = makeCarrier();
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ carriers: [carrier] }), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ rateCards: [] }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: 'CSV validation failed',
            errors: [
              {
                row: 2,
                field: 'zone',
                message: 'Invalid enum value',
              },
            ],
          }),
          { status: 400 },
        ),
      );

    const user = userEvent.setup();
    render(<AdminCarriersPage />);

    await screen.findAllByText('DTDC');
    await user.click(screen.getByLabelText('Manage rate cards for DTDC'));

    const dialog = await screen.findByRole('dialog');
    expect(
      await within(dialog).findByText('No fallback rate-card slabs uploaded yet for DTDC.'),
    ).toBeInTheDocument();

    const fileInput = dialog.querySelector('input[type="file"]') as HTMLInputElement;
    const badFile = new File(['zone,service_type\nBAD,SURFACE'], 'bad.csv', { type: 'text/csv' });
    await user.upload(fileInput, badFile);

    expect(await within(dialog).findByText('CSV validation failed')).toBeInTheDocument();
    expect(within(dialog).getByText('zone')).toBeInTheDocument();
    expect(within(dialog).getByText('Invalid enum value')).toBeInTheDocument();
  });

  it('edits capabilities, surcharges, and FOV insurance fields in CarrierConfigModal', async () => {
    const carrier = makeCarrier({ isPresetDefault: false });
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ carriers: [carrier] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ carrier }), { status: 200 }));

    const user = userEvent.setup();
    render(<AdminCarriersPage />);

    await screen.findAllByText('DTDC');
    await user.click(screen.getByLabelText('Edit config for DTDC'));
    const dialog = await screen.findByRole('dialog');

    expect(within(dialog).getByText(/Capabilities & Weight Limit/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/Surcharges & Security Fees/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/Carrier Insurance \(FOV\)/i)).toBeInTheDocument();

    await user.click(within(dialog).getByRole('switch', { name: 'Supports Critical Cargo' }));
    const docketInput = within(dialog).getByLabelText('Docket Fee (₹)');
    await user.clear(docketInput);
    await user.type(docketInput, '35');
    await user.click(within(dialog).getByRole('switch', { name: 'FOV Insurance Available' }));

    await user.click(within(dialog).getByRole('button', { name: 'Save Contract Terms' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    const sentBody = JSON.parse(fetchMock.mock.calls[1][1]?.body as string);
    expect(sentBody.supportsCriticalCargo).toBe(true);
    expect(sentBody.docketFeeInr).toBe(35);
    expect(sentBody.insuranceAvailable).toBe(true);
  });
});
