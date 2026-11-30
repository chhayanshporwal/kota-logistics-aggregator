'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  ExternalLink,
  KeyRound,
  Plus,
  RefreshCw,
  Rocket,
  Trash2,
  Webhook,
} from 'lucide-react';
import type {
  AddressInfo,
  CheckoutPaymentFlow,
  CheckoutSessionCreatedDto,
  VendorIntegrationsOverviewDto,
  VendorPartnerSplitsResponseDto,
} from '@mca/shared';
import {
  ApiError,
  createVendorApiKeyApi,
  fetchVendorIntegrations,
  fetchVendorPartnerSplits,
  revokeVendorApiKeyApi,
  simulateVendorCheckoutApi,
  updateVendorWebhookApi,
} from '@/lib/api';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Skeleton } from '@/components/ui/Skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/Table';

function splitStatusVariant(status: string) {
  if (status === 'SETTLED_VIA_PG_SPLIT' || status === 'REMITTED' || status === 'SETTLED_VIA_VENDOR_WALLET') {
    return 'success';
  }
  if (status === 'RTO_CHARGED' || status === 'CANCELLED_REFUNDED') return 'destructive';
  if (status === 'READY_FOR_REMITTANCE') return 'default';
  return 'secondary';
}

export function ApiIntegrationsTab() {
  const [overview, setOverview] = useState<VendorIntegrationsOverviewDto | null>(null);
  const [splitsData, setSplitsData] = useState<VendorPartnerSplitsResponseDto | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  // API Keys state
  const [newKeyName, setNewKeyName] = useState('Allen Kota Storefront Key');
  const [creatingKey, setCreatingKey] = useState(false);
  const [revealedRawKey, setRevealedRawKey] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  // Webhook + Kota Pickup Config state
  const [webhookUrl, setWebhookUrl] = useState('');
  const [webhookActive, setWebhookActive] = useState(true);
  const [pgLinkedAccountId, setPgLinkedAccountId] = useState('');
  const [pickupName, setPickupName] = useState('Allen Career Institute Dispatch');
  const [pickupPhone, setPickupPhone] = useState('9829012345');
  const [pickupLine1, setPickupLine1] = useState('Sankalp Building, CP-6, Indra Vihar');
  const [pickupCity, setPickupCity] = useState('Kota');
  const [pickupState, setPickupState] = useState('Rajasthan');
  const [pickupPincode, setPickupPincode] = useState('324005');
  const [savingWebhook, setSavingWebhook] = useState(false);
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);

  // Storefront Checkout Simulator state
  const [simItemsSummary, setSimItemsSummary] = useState('Allen JEE Nurture Module Set (12 Books)');
  const [simGoodsInr, setSimGoodsInr] = useState('4500');
  const [simWeightKg, setSimWeightKg] = useState('4.5');
  const [simBillingMode, setSimBillingMode] = useState<CheckoutPaymentFlow>('PREPAID_SPLIT');
  const [simCustomerPincode, setSimCustomerPincode] = useState('302001');
  const [simCustomerCity, setSimCustomerCity] = useState('Jaipur');
  const [simulating, setSimulating] = useState(false);
  const [simulatedSession, setSimulatedSession] = useState<CheckoutSessionCreatedDto | null>(null);

  const [snippetTab, setSnippetTab] = useState<'curl' | 'node' | 'hmac'>('curl');

  const loadAll = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const [ov, sp] = await Promise.all([
        fetchVendorIntegrations(),
        fetchVendorPartnerSplits(1, 20),
      ]);
      setOverview(ov);
      setSplitsData(sp);
      setWebhookUrl(ov.webhookConfig.webhookUrl);
      setWebhookActive(ov.webhookConfig.isActive);
      setPgLinkedAccountId(ov.webhookConfig.pgLinkedAccountId ?? '');
      if (ov.webhookConfig.defaultPickupAddress) {
        const addr = ov.webhookConfig.defaultPickupAddress;
        setPickupName(addr.name || 'Allen Career Institute Dispatch');
        setPickupPhone(addr.phone || '9829012345');
        setPickupLine1(addr.line1 || 'Sankalp Building, CP-6, Indra Vihar');
        setPickupCity(addr.city || 'Kota');
        setPickupState(addr.state || 'Rajasthan');
        setPickupPincode(addr.pincode || '324005');
      }
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Unable to load Partner API & Integrations.',
      );
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function copyText(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
    } catch {
      // Clipboard blocked in test/restricted context
    }
  }

  async function handleCreateKey(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!newKeyName.trim()) return;
    setActionError(null);
    setCreatingKey(true);
    try {
      const res = await createVendorApiKeyApi(newKeyName.trim());
      setRevealedRawKey(res.rawKey);
      setBanner(`Issued Partner API key "${res.apiKey.name}". Copy it now — it will not be shown again.`);
      await loadAll();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Failed to issue API key.');
    } finally {
      setCreatingKey(false);
    }
  }

  async function handleRevokeKey(id: string) {
    setActionError(null);
    setRevokingId(id);
    try {
      await revokeVendorApiKeyApi(id);
      setBanner('API key revoked.');
      await loadAll();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Failed to revoke API key.');
    } finally {
      setRevokingId(null);
    }
  }

  async function handleSaveWebhookAndPickup(e: FormEvent<HTMLFormElement>, rotateSecret = false) {
    e.preventDefault();
    setActionError(null);
    setSavingWebhook(true);
    try {
      const pickupAddr: AddressInfo = {
        name: pickupName.trim(),
        phone: pickupPhone.trim(),
        line1: pickupLine1.trim(),
        city: pickupCity.trim(),
        state: pickupState.trim(),
        pincode: pickupPincode.trim(),
      };
      const res = await updateVendorWebhookApi({
        webhookUrl: webhookUrl.trim(),
        isActive: webhookActive,
        rotateSecret,
        pgLinkedAccountId: pgLinkedAccountId.trim(),
        defaultPickupAddress: pickupAddr,
      });
      if (res.revealedSecret) {
        setRevealedSecret(res.revealedSecret);
      }
      setBanner('Webhook, Kota pickup address, and PG linked account saved.');
      await loadAll();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Failed to save integration settings.');
    } finally {
      setSavingWebhook(false);
    }
  }

  async function handleSimulateCheckout(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setActionError(null);
    setSimulating(true);
    try {
      const created = await simulateVendorCheckoutApi({
        billingMode: simBillingMode,
        allowPrepaid: true,
        allowCod: simBillingMode !== 'VENDOR_WALLET',
        itemsSummary: simItemsSummary.trim(),
        goodsAmountInr: Number(simGoodsInr),
        deadWeightKg: Number(simWeightKg),
        customerPincode: simCustomerPincode.trim(),
        customerCity: simCustomerCity.trim(),
        customerState: 'Rajasthan',
        deliveryVerificationMode: 'OTP_VERIFIED',
      });
      setSimulatedSession(created);
      if (typeof window !== 'undefined' && typeof window.open === 'function') {
        window.open(`/checkout/${created.sessionToken}`, '_blank', 'noopener,noreferrer');
      }
    } catch (err) {
      setActionError(
        err instanceof ApiError ? err.message : 'Failed to launch simulated hosted checkout.',
      );
    } finally {
      setSimulating(false);
    }
  }

  if (isLoading) {
    return (
      <div className="space-y-4" role="status" aria-busy="true">
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-56 w-full" />
      </div>
    );
  }

  if (error || !overview || !splitsData) {
    return (
      <div
        role="alert"
        className="flex items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-xs text-destructive"
      >
        <span>{error ?? 'Failed to load integrations.'}</span>
        <Button size="sm" variant="outline" onClick={() => void loadAll()}>
          Retry
        </Button>
      </div>
    );
  }

  const curlSnippet = `curl -X POST http://localhost:4000/api/v1/partner/checkout-sessions \\
  -H "Content-Type: application/json" \\
  -H "X-API-Key: mca_live_your_api_key" \\
  -d '{
    "externalOrderId": "ALLEN-ORD-2026-1001",
    "itemsSummary": "Allen JEE Nurture Module Set (12 Books)",
    "goodsAmountInr": 4500,
    "billingMode": "PREPAID_SPLIT",
    "deadWeightKg": 4.5,
    "pickupAddress": { "name": "Allen Dispatch", "phone": "9829012345", "line1": "CP-6 Indra Vihar", "city": "Kota", "state": "Rajasthan", "pincode": "324005" },
    "customerAddress": { "name": "Aarav Sharma", "phone": "9829098765", "line1": "Hostel 304, Gopalpura", "city": "Jaipur", "state": "Rajasthan", "pincode": "302001" }
  }'`;

  const nodeSnippet = `const res = await fetch('http://localhost:4000/api/v1/partner/checkout-sessions', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'X-API-Key': process.env.MCA_PARTNER_API_KEY,
  },
  body: JSON.stringify({
    externalOrderId: 'ALLEN-ORD-2026-1001',
    itemsSummary: 'Allen JEE Nurture Module Set (12 Books)',
    goodsAmountInr: 4500,
    billingMode: 'PREPAID_SPLIT',
    deadWeightKg: 4.5,
    pickupAddress: { name: 'Allen Dispatch', phone: '9829012345', line1: 'CP-6 Indra Vihar', city: 'Kota', state: 'Rajasthan', pincode: '324005' },
    customerAddress: { name: 'Aarav Sharma', phone: '9829098765', line1: 'Hostel 304, Gopalpura', city: 'Jaipur', state: 'Rajasthan', pincode: '302001' },
  }),
});
const { checkoutUrl } = await res.json();`;

  const hmacSnippet = `import { createHmac, timingSafeEqual } from 'crypto';

export function verifyMcaWebhook(rawBody: string, headerSig: string, secret: string): boolean {
  const expected = 'sha256=' + createHmac('sha256', secret).update(rawBody).digest('hex');
  return timingSafeEqual(Buffer.from(expected), Buffer.from(headerSig));
}`;

  const activeSnippet =
    snippetTab === 'curl' ? curlSnippet : snippetTab === 'node' ? nodeSnippet : hmacSnippet;

  return (
    <div className="space-y-6">
      {banner && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-success-foreground/20 bg-success p-3 text-xs text-success-foreground"
        >
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            {banner}
          </span>
          <Button size="sm" variant="ghost" onClick={() => setBanner(null)}>
            Dismiss
          </Button>
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive"
        >
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{actionError}</span>
        </div>
      )}

      {/* Interactive Storefront Checkout Simulator */}
      <section
        aria-label="Storefront Checkout Simulator"
        className="rounded-xl border border-primary/30 bg-surface p-5 space-y-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold text-foreground">
              <Rocket className="h-4 w-4 text-primary" aria-hidden="true" />
              Allen / Kota Storefront Checkout Simulator
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Generate a live hosted student checkout link from Kota (324xxx) in Student-Pay Split
              or Enterprise Wallet mode.
            </p>
          </div>
          <Badge variant="outline">
            Kota Origins: {overview.allowedOriginPincodePrefixes.map((p) => `${p}xxx`).join(', ')}
          </Badge>
        </div>

        <form onSubmit={handleSimulateCheckout} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6">
          <div className="lg:col-span-2">
            <label htmlFor="sim-items" className="block text-[11px] font-medium text-muted-foreground">
              Items Summary
            </label>
            <Input
              id="sim-items"
              value={simItemsSummary}
              onChange={(e) => setSimItemsSummary(e.target.value)}
              className="mt-1 h-8 text-xs"
            />
          </div>
          <div>
            <label htmlFor="sim-goods" className="block text-[11px] font-medium text-muted-foreground">
              Books Amount (₹)
            </label>
            <Input
              id="sim-goods"
              type="number"
              min="1"
              value={simGoodsInr}
              onChange={(e) => setSimGoodsInr(e.target.value)}
              className="mt-1 h-8 font-mono text-xs"
            />
          </div>
          <div>
            <label htmlFor="sim-weight" className="block text-[11px] font-medium text-muted-foreground">
              Weight (kg)
            </label>
            <Input
              id="sim-weight"
              type="number"
              step="0.1"
              min="0.1"
              value={simWeightKg}
              onChange={(e) => setSimWeightKg(e.target.value)}
              className="mt-1 h-8 font-mono text-xs"
            />
          </div>
          <div>
            <label htmlFor="sim-pin" className="block text-[11px] font-medium text-muted-foreground">
              Student Pincode
            </label>
            <Input
              id="sim-pin"
              value={simCustomerPincode}
              onChange={(e) => setSimCustomerPincode(e.target.value)}
              className="mt-1 h-8 font-mono text-xs"
            />
          </div>
          <div>
            <label htmlFor="sim-billing" className="block text-[11px] font-medium text-muted-foreground">
              Billing Mode
            </label>
            <Select
              id="sim-billing"
              value={simBillingMode}
              onChange={(e) => setSimBillingMode(e.target.value as CheckoutPaymentFlow)}
              className="mt-1 h-8 text-xs"
            >
              <option value="PREPAID_SPLIT">Prepaid Split / COD — Student Pays on MCA</option>
              <option value="VENDOR_WALLET">Vendor Wallet — Enterprise Bills Corporate Wallet</option>
            </Select>
          </div>
          <div className="sm:col-span-2 lg:col-span-6 flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <span>Destination City:</span>
              <Input
                aria-label="Simulator Student City"
                value={simCustomerCity}
                onChange={(e) => setSimCustomerCity(e.target.value)}
                className="h-7 w-32 text-xs"
              />
            </div>
            <Button type="submit" size="sm" disabled={simulating}>
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              {simulating ? 'Creating Session...' : 'Launch Hosted Checkout →'}
            </Button>
          </div>
        </form>

        {simulatedSession && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface-muted/40 p-3 text-xs">
            <div>
              <span className="font-semibold text-foreground">
                Live Session Ready ({simulatedSession.externalOrderId}):
              </span>{' '}
              <span className="font-mono text-primary">
                /checkout/{simulatedSession.sessionToken}
              </span>
            </div>
            <a
              href={`/checkout/${simulatedSession.sessionToken}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-semibold text-primary hover:underline"
            >
              Open Checkout Page
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          </div>
        )}
      </section>

      {/* Partner Settlement Statements (Strictly Vendor-Safe) */}
      <section aria-label="Partner Settlement Statements" className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-foreground">
            Partner Settlement Statements
          </h2>
          <Button size="sm" variant="outline" onClick={() => void loadAll()}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Refresh
          </Button>
        </div>

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-lg border border-border bg-surface p-3.5">
            <p className="text-[11px] text-muted-foreground">Total Goods Value</p>
            <p className="mt-1 font-mono text-lg font-bold text-foreground">
              ₹{splitsData.summary.totalGoodsValueInr}
            </p>
          </div>
          <div className="rounded-lg border border-border bg-surface p-3.5">
            <p className="text-[11px] text-muted-foreground">Settled to You</p>
            <p className="mt-1 font-mono text-lg font-bold text-success-foreground">
              ₹{splitsData.summary.settledToVendorInr}
            </p>
          </div>
          <div className="rounded-lg border border-border bg-surface p-3.5">
            <p className="text-[11px] text-muted-foreground">Pending COD Payout</p>
            <p className="mt-1 font-mono text-lg font-bold text-foreground">
              ₹{splitsData.summary.pendingCodVendorInr}
            </p>
          </div>
          <div className="rounded-lg border border-border bg-surface p-3.5">
            <p className="text-[11px] text-muted-foreground">Corporate Wallet Billed</p>
            <p className="mt-1 font-mono text-lg font-bold text-foreground">
              ₹{splitsData.summary.corporateWalletBilledInr}
            </p>
          </div>
        </div>

        <div className="rounded-lg border border-border bg-surface">
          {splitsData.splits.length === 0 ? (
            <p className="p-6 text-center text-xs text-muted-foreground">
              No partner checkout or API settlements yet. Launch a simulated checkout above to see
              your statement live.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Order / External ID</TableHead>
                  <TableHead>Flow</TableHead>
                  <TableHead>Books Amount</TableHead>
                  <TableHead>Delivery Fee</TableHead>
                  <TableHead>Net Payout to You</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Transfer Ref / UTR</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {splitsData.splits.map((sp) => {
                  const isCancelled = sp.splitStatus === 'CANCELLED_REFUNDED';
                  return (
                    <TableRow key={sp.id} className={isCancelled ? 'bg-surface-muted/40 opacity-80' : ''}>
                      <TableCell className="font-mono text-xs">
                        <p className={`font-semibold ${isCancelled ? 'text-muted-foreground line-through' : 'text-foreground'}`}>
                          {sp.orderNumber}
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                          {sp.externalOrderId ?? '—'} • {sp.awbNumber ?? 'Pending'}
                        </p>
                      </TableCell>
                      <TableCell className="text-xs">
                        <Badge variant="outline">{sp.paymentFlow}</Badge>
                      </TableCell>
                      <TableCell className={`font-mono text-xs ${isCancelled ? 'text-muted-foreground line-through' : ''}`}>
                        ₹{sp.goodsAmountInr}
                      </TableCell>
                      <TableCell className={`font-mono text-xs ${isCancelled ? 'text-muted-foreground line-through' : ''}`}>
                        ₹{sp.deliveryFeeInr}
                      </TableCell>
                      <TableCell className={`font-mono text-xs font-semibold ${isCancelled ? 'text-muted-foreground line-through' : 'text-foreground'}`}>
                        ₹{sp.vendorNetPayableInr}
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant={isCancelled ? 'outline' : splitStatusVariant(sp.splitStatus)}
                          className={
                            isCancelled
                              ? 'border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-300'
                              : ''
                          }
                        >
                          {sp.splitStatus}
                        </Badge>
                      </TableCell>
                      <TableCell className="font-mono text-xs text-muted-foreground">
                        {sp.pgVendorTransferRef ?? '—'}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </div>
      </section>

      {/* API Keys + Kota Pickup & Webhook Settings */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section
          aria-label="Partner API Keys"
          className="space-y-4 rounded-xl border border-border bg-surface p-5"
        >
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <KeyRound className="h-4 w-4 text-primary" aria-hidden="true" />
              Partner API Keys
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Keys use SHA-256 hashing and are shown only once on creation.
            </p>
          </div>

          <form onSubmit={handleCreateKey} className="flex items-center gap-2">
            <Input
              aria-label="API Key Label"
              value={newKeyName}
              onChange={(e) => setNewKeyName(e.target.value)}
              placeholder="e.g. Allen Production Server"
              className="h-8 text-xs"
            />
            <Button type="submit" size="sm" disabled={creatingKey}>
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              {creatingKey ? 'Generating...' : 'Generate Key'}
            </Button>
          </form>

          {revealedRawKey && (
            <div className="rounded-md border border-warning-foreground/30 bg-warning p-3 text-xs space-y-2">
              <p className="font-semibold text-warning-foreground">
                Copy your Partner API Key now — it cannot be retrieved again:
              </p>
              <div className="flex items-center justify-between gap-2 rounded bg-surface px-2.5 py-1.5 font-mono text-[11px] text-foreground">
                <span className="truncate">{revealedRawKey}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => void copyText('raw-key', revealedRawKey)}
                >
                  {copiedId === 'raw-key' ? (
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                </Button>
              </div>
            </div>
          )}

          <ul className="divide-y divide-border rounded-md border border-border">
            {overview.apiKeys.length === 0 ? (
              <li className="p-4 text-center text-xs text-muted-foreground">
                No API keys created yet.
              </li>
            ) : (
              overview.apiKeys.map((k) => (
                <li key={k.id} className="flex items-center justify-between gap-2 p-3 text-xs">
                  <div>
                    <p className="font-medium text-foreground">
                      {k.name}{' '}
                      <Badge variant={k.isActive ? 'success' : 'secondary'}>
                        {k.isActive ? 'ACTIVE' : 'REVOKED'}
                      </Badge>
                    </p>
                    <p className="font-mono text-[11px] text-muted-foreground">
                      {k.keyPrefix}•••••••• •{' '}
                      {k.lastUsedAt
                        ? `Last used ${new Date(k.lastUsedAt).toLocaleDateString('en-IN')}`
                        : 'Never used'}
                    </p>
                  </div>
                  {k.isActive && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={revokingId === k.id}
                      onClick={() => void handleRevokeKey(k.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Revoke
                    </Button>
                  )}
                </li>
              ))
            )}
          </ul>
        </section>

        <section
          aria-label="Kota Pickup and Webhook Configuration"
          className="space-y-4 rounded-xl border border-border bg-surface p-5"
        >
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <Webhook className="h-4 w-4 text-primary" aria-hidden="true" />
              Kota Pickup (324xxx), Route Account &amp; Webhooks
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Signed with HMAC-SHA256 (`X-MCA-Signature`) on every booking, hub scan, and split
              update.
            </p>
          </div>

          <form onSubmit={(e) => void handleSaveWebhookAndPickup(e, false)} className="space-y-3 text-xs">
            <div>
              <label htmlFor="wh-url" className="block text-[11px] font-medium text-muted-foreground">
                Webhook Endpoint URL
              </label>
              <Input
                id="wh-url"
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                placeholder="https://store.allen-kota.in/webhooks/mca"
                className="mt-1 h-8 text-xs"
              />
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div>
                <label htmlFor="pg-linked" className="block text-[11px] font-medium text-muted-foreground">
                  PG Linked Route Account ID
                </label>
                <Input
                  id="pg-linked"
                  value={pgLinkedAccountId}
                  onChange={(e) => setPgLinkedAccountId(e.target.value)}
                  placeholder="acc_AllenKota001"
                  className="mt-1 h-8 font-mono text-xs"
                />
              </div>
              <div className="flex items-end pb-1.5">
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={webhookActive}
                    onChange={(e) => setWebhookActive(e.target.checked)}
                    className="h-4 w-4 rounded border-border"
                  />
                  <span>Webhook Active</span>
                </label>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div>
                <label htmlFor="pk-name" className="block text-[11px] font-medium text-muted-foreground">
                  Kota Pickup Contact
                </label>
                <Input
                  id="pk-name"
                  value={pickupName}
                  onChange={(e) => setPickupName(e.target.value)}
                  className="mt-1 h-8 text-xs"
                />
              </div>
              <div>
                <label htmlFor="pk-phone" className="block text-[11px] font-medium text-muted-foreground">
                  Pickup Mobile
                </label>
                <Input
                  id="pk-phone"
                  value={pickupPhone}
                  onChange={(e) => setPickupPhone(e.target.value)}
                  className="mt-1 h-8 font-mono text-xs"
                />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="pk-line1" className="block text-[11px] font-medium text-muted-foreground">
                  Kota Pickup Street / Campus
                </label>
                <Input
                  id="pk-line1"
                  value={pickupLine1}
                  onChange={(e) => setPickupLine1(e.target.value)}
                  className="mt-1 h-8 text-xs"
                />
              </div>
              <div>
                <label htmlFor="pk-city" className="block text-[11px] font-medium text-muted-foreground">
                  City
                </label>
                <Input
                  id="pk-city"
                  value={pickupCity}
                  onChange={(e) => setPickupCity(e.target.value)}
                  className="mt-1 h-8 text-xs"
                />
              </div>
              <div>
                <label htmlFor="pk-pin" className="block text-[11px] font-medium text-muted-foreground">
                  Kota Pincode (324xxx)
                </label>
                <Input
                  id="pk-pin"
                  value={pickupPincode}
                  onChange={(e) => setPickupPincode(e.target.value)}
                  className="mt-1 h-8 font-mono text-xs"
                />
              </div>
            </div>

            {revealedSecret && (
              <div className="rounded-md border border-primary/30 bg-primary/5 p-2.5 font-mono text-[11px]">
                Signing Secret: <span className="font-bold">{revealedSecret}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <span className="font-mono text-[11px] text-muted-foreground">
                Secret: {overview.webhookConfig.maskedSecret ?? 'Not generated yet'}
              </span>
              <div className="flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={savingWebhook}
                  onClick={(e) => void handleSaveWebhookAndPickup(e as unknown as FormEvent<HTMLFormElement>, true)}
                >
                  Rotate Secret
                </Button>
                <Button type="submit" size="sm" disabled={savingWebhook}>
                  {savingWebhook ? 'Saving...' : 'Save Configuration'}
                </Button>
              </div>
            </div>
          </form>
        </section>
      </div>

      {/* Recent Webhook Delivery Logs */}
      <section aria-label="Recent Webhook Delivery Logs" className="rounded-lg border border-border bg-surface">
        <div className="border-b border-border px-4 py-3">
          <h3 className="text-sm font-semibold text-foreground">
            Recent Webhook Delivery Logs ({overview.recentLogs.length})
          </h3>
        </div>
        {overview.recentLogs.length === 0 ? (
          <p className="p-5 text-center text-xs text-muted-foreground">
            No webhook deliveries recorded yet.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Event ID</TableHead>
                <TableHead>Event Type</TableHead>
                <TableHead>Target URL</TableHead>
                <TableHead>HTTP Status</TableHead>
                <TableHead>Timestamp</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {overview.recentLogs.map((log) => (
                <TableRow key={log.id}>
                  <TableCell className="font-mono text-xs">{log.eventId}</TableCell>
                  <TableCell className="font-mono text-xs">{log.eventType}</TableCell>
                  <TableCell className="max-w-[240px] truncate text-xs text-muted-foreground">
                    {log.targetUrl}
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant={
                        log.statusCode && log.statusCode >= 200 && log.statusCode < 300
                          ? 'success'
                          : 'destructive'
                      }
                    >
                      {log.statusCode ?? 'ERROR'}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {new Date(log.createdAt).toLocaleString('en-IN')}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>

      {/* Developer Snippets */}
      <section aria-label="Developer Integration Snippets" className="rounded-xl border border-border bg-surface p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <Code2 className="h-4 w-4 text-primary" aria-hidden="true" />
            Quickstart Snippets
          </h3>
          <div className="flex items-center gap-1.5">
            {(
              [
                ['curl', 'cURL'],
                ['node', 'Node.js'],
                ['hmac', 'HMAC-SHA256 Verify'],
              ] as const
            ).map(([k, label]) => (
              <Button
                key={k}
                type="button"
                size="sm"
                variant={snippetTab === k ? 'primary' : 'outline'}
                onClick={() => setSnippetTab(k)}
              >
                {label}
              </Button>
            ))}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => void copyText('snippet', activeSnippet)}
            >
              {copiedId === 'snippet' ? (
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              Copy
            </Button>
          </div>
        </div>
        <pre className="overflow-x-auto rounded-lg bg-surface-muted/70 p-3 font-mono text-[11px] leading-relaxed text-foreground">
          {activeSnippet}
        </pre>
      </section>
    </div>
  );
}
