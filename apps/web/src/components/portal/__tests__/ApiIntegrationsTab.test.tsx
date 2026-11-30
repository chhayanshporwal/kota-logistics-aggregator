import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  VendorIntegrationsOverviewDto,
  VendorPartnerSplitsResponseDto,
} from '@mca/shared';
import { clearAuthSession, setAuthSession } from '@/lib/api';
import { ApiIntegrationsTab } from '@/components/portal/ApiIntegrationsTab';

describe('ApiIntegrationsTab (Vendor Portal Partner API & Simulator)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    clearAuthSession();
    setAuthSession('vnd-tok', 'vnd-ref', {
      id: 'vnd-1',
      role: 'VENDOR',
      name: 'Allen Kota Partner',
      email: 'allen@mca-kota.in',
      phone: '9829012345',
      kycStatus: 'APPROVED',
      isActive: true,
    });
  });

  it('generates API keys, saves Kota webhook config, hides internal margins, and launches simulator in both billing modes', async () => {
    const overview: VendorIntegrationsOverviewDto = {
      apiKeys: [
        {
          id: 'key-1',
          name: 'Existing Key',
          keyPrefix: 'mca_live_abcd1234',
          isActive: true,
          lastUsedAt: null,
          revokedAt: null,
          createdAt: '2026-11-30T00:00:00.000Z',
        },
      ],
      webhookConfig: {
        webhookUrl: 'https://allen.example/webhook',
        isActive: true,
        maskedSecret: 'whsec_...1234',
        hasSecret: true,
        pgLinkedAccountId: 'acc_Allen01',
        defaultPickupAddress: {
          name: 'Allen Dispatch',
          phone: '9829012345',
          line1: 'Indra Vihar',
          city: 'Kota',
          state: 'Rajasthan',
          pincode: '324005',
        },
        updatedAt: '2026-11-30T00:00:00.000Z',
      },
      recentLogs: [],
      allowedOriginPincodePrefixes: ['324'],
    };

    const splitsResponse: VendorPartnerSplitsResponseDto = {
      splits: [
        {
          id: 'sp-1',
          shipmentId: 'sh-1',
          externalOrderId: 'ALLEN-ORD-101',
          orderNumber: 'MCA-2026-001',
          awbNumber: 'BD-101',
          carrierName: 'Blue Dart',
          carrierCode: 'BLUEDART',
          paymentFlow: 'PREPAID_SPLIT',
          splitStatus: 'SETTLED_VIA_PG_SPLIT',
          goodsAmountInr: '4500.00',
          deliveryFeeInr: '160.00',
          totalCollectedInr: '4660.00',
          vendorNetPayableInr: '4500.00',
          rtoRecoveryChargedInr: '0.00',
          pgVendorTransferRef: 'trf_route_vnd_999',
          vendorSettledAt: '2026-11-30T00:10:00.000Z',
          createdAt: '2026-11-30T00:10:00.000Z',
        },
      ],
      summary: {
        totalGoodsValueInr: '4500.00',
        settledToVendorInr: '4500.00',
        pendingCodVendorInr: '0.00',
        corporateWalletBilledInr: '0.00',
      },
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
    };

    const windowOpenSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    const simulatedBillingModes: string[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/v1/vendor/integrations/keys') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            apiKey: { ...overview.apiKeys[0], id: 'key-2', name: 'New Storefront Key' },
            rawKey: 'mca_live_secret_once_xyz',
          }),
          { status: 201 },
        );
      }
      if (url.endsWith('/api/v1/vendor/integrations/webhook') && init?.method === 'PUT') {
        return new Response(
          JSON.stringify({ webhookConfig: overview.webhookConfig, revealedSecret: null }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/vendor/integrations/simulate-checkout') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as { billingMode: string };
        simulatedBillingModes.push(body.billingMode);
        return new Response(
          JSON.stringify({
            sessionId: 'sess-1',
            sessionToken: `sim-tok-${simulatedBillingModes.length}`,
            externalOrderId: `ALLEN-SIM-${simulatedBillingModes.length}`,
            billingMode: body.billingMode,
            checkoutUrl: `http://localhost:3000/checkout/sim-tok-${simulatedBillingModes.length}`,
            expiresAt: '2026-11-30T02:00:00.000Z',
            idempotentReplay: false,
          }),
          { status: 201 },
        );
      }
      if (url.includes('/api/v1/vendor/integrations/splits')) {
        return new Response(JSON.stringify(splitsResponse), { status: 200 });
      }
      return new Response(JSON.stringify(overview), { status: 200 });
    });

    const user = userEvent.setup();
    render(<ApiIntegrationsTab />);

    expect(await screen.findByText('MCA-2026-001')).toBeInTheDocument();
    expect(screen.getByText('trf_route_vnd_999')).toBeInTheDocument();
    // Strictly zero carrier cost or MCA margin columns shown
    expect(screen.queryByText(/MCA Margin/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Carrier Share/i)).not.toBeInTheDocument();

    // Generate API Key
    await user.click(screen.getByRole('button', { name: /Generate Key/i }));
    expect(await screen.findByText('mca_live_secret_once_xyz')).toBeInTheDocument();

    // Save Kota Webhook config
    await user.click(screen.getByRole('button', { name: /Save Configuration/i }));
    await waitFor(() =>
      expect(screen.getByText(/Webhook, Kota pickup address, and PG linked account saved/i)).toBeInTheDocument(),
    );

    // Launch simulator in Student-Pay Prepaid Split mode
    await user.click(screen.getByRole('button', { name: /Launch Hosted Checkout/i }));
    expect(await screen.findByText(/\/checkout\/sim-tok-1/)).toBeInTheDocument();

    // Switch simulator to Vendor Wallet mode and launch again
    await user.selectOptions(screen.getByLabelText(/Billing Mode/i), 'VENDOR_WALLET');
    await user.click(screen.getByRole('button', { name: /Launch Hosted Checkout/i }));

    await waitFor(() => expect(simulatedBillingModes).toEqual(['PREPAID_SPLIT', 'VENDOR_WALLET']));
    expect(windowOpenSpy).toHaveBeenCalledTimes(2);
  });
});
