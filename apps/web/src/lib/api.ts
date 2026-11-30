import type {
  AdminAnalyticsOverviewDto,
  AdminPartnerSplitsResponseDto,
  AdminShipmentDetailDto,
  AdminShipmentListResponseDto,
  AdminShipmentWindow,
  AnalyticsWindow,
  AddressInfo,
  BookingChannel,
  BulkBookingJobDetailDto,
  BulkBookingJobDto,
  BulkBookingJobListResponseDto,
  CanonicalStatus,
  CarrierCodSettlementImportResultDto,
  CarrierPayableStatus,
  CarrierSegment,
  CarrierSettlementBatchDto,
  CarrierSettlementMode,
  CheckoutPaymentFlow,
  CheckoutSessionCreatedDto,
  ClaimReason,
  ClaimStatus,
  CodRemittanceDto,
  CodRemittanceListResponseDto,
  CodRemittancePreviewDto,
  ConfirmCheckoutRequestDto,
  ConfirmCheckoutResponseDto,
  CounterPaymentMode,
  CreateShipmentRequestDto,
  CreateShipmentResponseDto,
  DeliveryVerificationMode,
  DiscrepancyStatus,
  GstInvoiceListResponseDto,
  HubCounterBookingsResponseDto,
  HubManifestDto,
  HubManifestListResponseDto,
  HubParcelOperationalDetailDto,
  HubParcelSearchResponseDto,
  HubPendingHandoverResponseDto,
  HubPendingInwardResponseDto,
  IntegrationMode,
  KycStatus,
  MarkupType,
  NdrAction,
  NdrCaseDto,
  NotificationDto,
  PaymentInitiateRequestDto,
  PaymentInitiateResponseDto,
  PaymentMode,
  PayoutMethod,
  PublicCheckoutRatesResponseDto,
  PublicCheckoutSessionDto,
  RateCompareRequestDto,
  RateCompareResponseDto,
  RateZone,
  PublicTrackingDto,
  RemittanceStatus,
  ServiceType,
  ShipmentCancelResponseDto,
  ShipmentClaimDto,
  ShipmentClaimListResponseDto,
  ShipmentDto,
  ShipmentListResponseDto,
  UserRole,
  VendorApiKeyDto,
  VendorIntegrationsOverviewDto,
  VendorPartnerSplitsResponseDto,
  WalletDto,
  WalletLedgerResponseDto,
  WalletSummaryResponseDto,
  WalletTopupRequestDto,
  WalletTopupResponseDto,
  WalkInCounterBookingRequestDto,
  WalkInCounterBookingResponseDto,
  WeightDiscrepancyDto,
} from '@mca/shared';

export const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000';

const ACCESS_TOKEN_KEY = 'mca_access_token';
const REFRESH_TOKEN_KEY = 'mca_refresh_token';
const USER_KEY = 'mca_auth_user';

export interface AuthUser {
  id: string;
  role: UserRole;
  name: string;
  email: string;
  phone: string;
  kycStatus: KycStatus;
  isActive: boolean;
}

export interface CarrierConfigDto {
  id: string;
  carrierId: string;
  volumetricDivisor: number;
  minWeightKg: string;
  weightSlabKg: string;
  markupType: MarkupType;
  retailMarkup: string;
  vendorMarkup: string;
  hubHandlingFee: string;
  codFeePct: string;
  codFeeMin: string;
  carrierRemitDays: number;
  vendorPayoutDays: number;
  rtoChargePct: string;
  liabilityCapInr: string;
  claimWindowDays: number;
  disputeWindowHrs: number;
  supportsFragile?: boolean;
  supportsCriticalCargo?: boolean;
  supportsOtpPod?: boolean;
  supportsSignaturePhotoPod?: boolean;
  supportsMultiPiece?: boolean;
  supportsOda?: boolean;
  supportsOversize?: boolean;
  maxWeightKg?: string | null;
  fuelSurchargePct?: string;
  docketFeeInr?: string;
  odaSurchargeInr?: string;
  oversizeThresholdCm?: number;
  oversizeFeeInr?: string;
  fragileHandlingFeeInr?: string;
  criticalSecurityFeeInr?: string;
  otpPodFeeInr?: string;
  insuranceAvailable?: boolean;
  insuranceRatePct?: string;
  insuranceMinFeeInr?: string;
  maxInsuredValueInr?: string;
  updatedBy: string | null;
  updatedAt: string;
}

export interface AdminCarrierDto {
  id: string;
  code: string;
  name: string;
  segment: CarrierSegment;
  integrationMode: IntegrationMode;
  isActive: boolean;
  isPresetDefault: boolean;
  hasCredentials: boolean;
  rateCardCount: number;
  config: CarrierConfigDto;
  updatedAt: string;
}

export interface RateCardDto {
  id: string;
  carrierId: string;
  zone: RateZone;
  serviceType: ServiceType;
  baseWeightKg: string;
  baseRateInr: string;
  addlSlabRateInr: string;
  fuelSurchargePct: string;
  eddMinDays: number;
  eddMaxDays: number;
}

export interface CsvValidationError {
  row: number;
  field: string;
  message: string;
}

export interface UpdateCarrierConfigInput {
  isActive?: boolean;
  integrationMode?: IntegrationMode;
  credentials?: Record<string, unknown>;
  volumetricDivisor?: number;
  minWeightKg?: number;
  weightSlabKg?: number;
  markupType?: MarkupType;
  retailMarkup?: number;
  vendorMarkup?: number;
  hubHandlingFee?: number;
  codFeePct?: number;
  codFeeMin?: number;
  carrierRemitDays?: number;
  vendorPayoutDays?: number;
  rtoChargePct?: number;
  liabilityCapInr?: number;
  claimWindowDays?: number;
  disputeWindowHrs?: number;
  supportsFragile?: boolean;
  supportsCriticalCargo?: boolean;
  supportsOtpPod?: boolean;
  supportsSignaturePhotoPod?: boolean;
  supportsMultiPiece?: boolean;
  supportsOda?: boolean;
  supportsOversize?: boolean;
  maxWeightKg?: number | null;
  fuelSurchargePct?: number;
  docketFeeInr?: number;
  odaSurchargeInr?: number;
  oversizeThresholdCm?: number;
  oversizeFeeInr?: number;
  fragileHandlingFeeInr?: number;
  criticalSecurityFeeInr?: number;
  otpPodFeeInr?: number;
  insuranceAvailable?: boolean;
  insuranceRatePct?: number;
  insuranceMinFeeInr?: number;
  maxInsuredValueInr?: number;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly errors?: CsvValidationError[],
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function getAccessToken(): string | null {
  if (typeof window === 'undefined') return null;
  return window.localStorage.getItem(ACCESS_TOKEN_KEY);
}

export function getStoredUser(): AuthUser | null {
  if (typeof window === 'undefined') return null;
  const raw = window.localStorage.getItem(USER_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as AuthUser;
  } catch {
    return null;
  }
}

export function setAuthSession(accessToken: string, refreshToken: string, user: AuthUser): void {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(ACCESS_TOKEN_KEY, accessToken);
  window.localStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
  window.localStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function clearAuthSession(): void {
  if (typeof window === 'undefined') return;
  window.localStorage.removeItem(ACCESS_TOKEN_KEY);
  window.localStorage.removeItem(REFRESH_TOKEN_KEY);
  window.localStorage.removeItem(USER_KEY);
}

let refreshInFlight: Promise<string | null> | null = null;

async function refreshAccessToken(): Promise<string | null> {
  if (typeof window === 'undefined') return null;
  const refreshToken = window.localStorage.getItem(REFRESH_TOKEN_KEY);
  if (!refreshToken) return null;

  if (!refreshInFlight) {
    refreshInFlight = fetch(`${API_BASE_URL}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
    })
      .then(async (res) => {
        if (!res.ok) {
          clearAuthSession();
          return null;
        }
        const data = (await res.json()) as { accessToken: string };
        window.localStorage.setItem(ACCESS_TOKEN_KEY, data.accessToken);
        return data.accessToken;
      })
      .catch(() => null)
      .finally(() => {
        refreshInFlight = null;
      });
  }

  return refreshInFlight;
}

async function fetchWithAuthRetry(path: string, init: RequestInit = {}): Promise<Response> {
  const buildHeaders = (token: string | null) => {
    const headers = new Headers(init.headers);
    if (token) headers.set('Authorization', `Bearer ${token}`);
    if (!(init.body instanceof FormData) && !headers.has('Content-Type') && init.body) {
      headers.set('Content-Type', 'application/json');
    }
    return headers;
  };

  let res = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers: buildHeaders(getAccessToken()),
  });

  const isAuthEndpoint =
    path.startsWith('/api/v1/auth/login') ||
    path.startsWith('/api/v1/auth/register') ||
    path.startsWith('/api/v1/auth/refresh');

  if (res.status === 401 && !isAuthEndpoint) {
    const freshToken = await refreshAccessToken();
    if (freshToken) {
      res = await fetch(`${API_BASE_URL}${path}`, {
        ...init,
        headers: buildHeaders(freshToken),
      });
    }
  }

  return res;
}

async function parseErrorResponse(res: Response): Promise<ApiError> {
  let message = `Request failed (${res.status})`;
  let errors: CsvValidationError[] | undefined;
  try {
    const errBody = (await res.json()) as { error?: string; errors?: CsvValidationError[] };
    if (errBody.error) message = errBody.error;
    if (errBody.errors) errors = errBody.errors;
  } catch {
    // ignore non-JSON error body
  }
  return new ApiError(res.status, message, errors);
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetchWithAuthRetry(path, init);
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  return (await res.json()) as T;
}

export async function loginUser(identifier: string, password: string): Promise<{
  accessToken: string;
  refreshToken: string;
  user: AuthUser;
}> {
  const data = await apiFetch<{
    accessToken: string;
    refreshToken: string;
    user: AuthUser;
  }>('/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({ identifier, password }),
  });
  setAuthSession(data.accessToken, data.refreshToken, data.user);
  return data;
}

export async function registerUser(payload: {
  name: string;
  email: string;
  phone: string;
  password: string;
}): Promise<{
  accessToken: string;
  refreshToken: string;
  user: AuthUser;
}> {
  const data = await apiFetch<{
    accessToken: string;
    refreshToken: string;
    user: AuthUser;
  }>('/api/v1/auth/register', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  setAuthSession(data.accessToken, data.refreshToken, data.user);
  return data;
}

export async function fetchMe(): Promise<{ user: AuthUser }> {
  return apiFetch<{ user: AuthUser }>('/api/v1/auth/me');
}

export async function fetchAdminCarriers(): Promise<AdminCarrierDto[]> {
  const data = await apiFetch<{ carriers: AdminCarrierDto[] }>('/api/v1/admin/carriers');
  return data.carriers;
}

export async function updateCarrierConfig(
  carrierId: string,
  payload: UpdateCarrierConfigInput,
): Promise<AdminCarrierDto> {
  const data = await apiFetch<{ carrier: AdminCarrierDto }>(
    `/api/v1/admin/carriers/${carrierId}/config`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    },
  );
  return data.carrier;
}

export async function fetchCarrierRateCards(carrierId: string): Promise<RateCardDto[]> {
  const data = await apiFetch<{ rateCards: RateCardDto[] }>(
    `/api/v1/admin/carriers/${carrierId}/rate-cards`,
  );
  return data.rateCards;
}

export async function uploadCarrierRateCardFile(
  carrierId: string,
  file: File,
): Promise<{ carrierId: string; replacedCount: number }> {
  const formData = new FormData();
  formData.append('file', file);
  return apiFetch<{ carrierId: string; replacedCount: number }>(
    `/api/v1/admin/carriers/${carrierId}/rate-card`,
    {
      method: 'POST',
      body: formData,
    },
  );
}

// ── Milestone 2 Portal APIs ────────────────────────────

export async function compareRates(payload: RateCompareRequestDto): Promise<RateCompareResponseDto> {
  return apiFetch<RateCompareResponseDto>('/api/v1/rates/compare', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchWalletSummary(): Promise<WalletSummaryResponseDto> {
  return apiFetch<WalletSummaryResponseDto>('/api/v1/wallet');
}

export async function fetchWalletLedger(page = 1, limit = 15): Promise<WalletLedgerResponseDto> {
  const query = new URLSearchParams({ page: String(page), limit: String(limit) });
  return apiFetch<WalletLedgerResponseDto>(`/api/v1/wallet/ledger?${query.toString()}`);
}

export async function initiateWalletTopup(
  payload: PaymentInitiateRequestDto,
): Promise<PaymentInitiateResponseDto> {
  return apiFetch<PaymentInitiateResponseDto>('/api/v1/wallet/topup/initiate', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function confirmWalletTopup(
  payload: WalletTopupRequestDto,
  idempotencyKey: string,
): Promise<WalletTopupResponseDto> {
  return apiFetch<WalletTopupResponseDto>('/api/v1/wallet/topup', {
    method: 'POST',
    headers: { 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify(payload),
  });
}

export async function createShipment(
  payload: CreateShipmentRequestDto,
  idempotencyKey: string,
): Promise<CreateShipmentResponseDto> {
  return apiFetch<CreateShipmentResponseDto>('/api/v1/shipments', {
    method: 'POST',
    headers: { 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify(payload),
  });
}

export async function fetchShipments(params?: {
  page?: number;
  limit?: number;
  status?: CanonicalStatus | '';
}): Promise<ShipmentListResponseDto> {
  const query = new URLSearchParams();
  if (params?.page) query.set('page', String(params.page));
  if (params?.limit) query.set('limit', String(params.limit));
  if (params?.status) query.set('status', params.status);
  const qs = query.toString();
  return apiFetch<ShipmentListResponseDto>(`/api/v1/shipments${qs ? `?${qs}` : ''}`);
}

export async function fetchShipmentDetail(id: string): Promise<ShipmentDto> {
  const data = await apiFetch<{ shipment: ShipmentDto }>(`/api/v1/shipments/${id}`);
  return data.shipment;
}

export async function cancelShipment(id: string): Promise<ShipmentCancelResponseDto> {
  return apiFetch<ShipmentCancelResponseDto>(`/api/v1/shipments/${id}/cancel`, {
    method: 'POST',
  });
}

export async function downloadShipmentLabelBlob(
  id: string,
): Promise<{ blob: Blob; filename: string }> {
  const res = await fetchWithAuthRetry(`/api/v1/shipments/${id}/label`);
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  const disposition = res.headers.get('content-disposition') ?? '';
  const match = disposition.match(/filename="?([^"]+)"?/i);
  const filename = match?.[1] ?? `label-${id}.pdf`;
  const blob = await res.blob();
  return { blob, filename };
}

export async function downloadShipmentInvoiceBlob(
  id: string,
): Promise<{ blob: Blob; filename: string }> {
  const res = await fetchWithAuthRetry(`/api/v1/shipments/${id}/invoice`);
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  const disposition = res.headers.get('content-disposition') ?? '';
  const match = disposition.match(/filename="?([^"]+)"?/i);
  const filename = match?.[1] ?? `invoice-${id}.pdf`;
  const blob = await res.blob();
  return { blob, filename };
}

export async function fetchInvoices(page = 1, limit = 20): Promise<GstInvoiceListResponseDto> {
  const query = new URLSearchParams({ page: String(page), limit: String(limit) });
  return apiFetch<GstInvoiceListResponseDto>(`/api/v1/invoices?${query.toString()}`);
}

export async function downloadAdminInvoicesCsv(params?: {
  from?: string;
  to?: string;
}): Promise<{ blob: Blob; filename: string }> {
  const query = new URLSearchParams();
  if (params?.from) query.set('from', params.from);
  if (params?.to) query.set('to', params.to);
  const qs = query.toString();
  const res = await fetchWithAuthRetry(`/api/v1/admin/invoices/export${qs ? `?${qs}` : ''}`);
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  const disposition = res.headers.get('content-disposition') ?? '';
  const match = disposition.match(/filename="?([^"]+)"?/i);
  const filename = match?.[1] ?? 'gst-invoices.csv';
  const blob = await res.blob();
  return { blob, filename };
}

// ── Milestone 3 Public Tracking API ────────────────────

export async function fetchPublicTracking(identifier: string): Promise<PublicTrackingDto> {
  const res = await fetch(
    `${API_BASE_URL}/api/v1/track/${encodeURIComponent(identifier.trim())}`,
  );
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  return (await res.json()) as PublicTrackingDto;
}

// ── Milestone 3 Hub & Discrepancy APIs ─────────────────

export interface InwardScanRequestDto {
  identifier: string;
  actualWeightKg: number;
  lengthCm?: number;
  widthCm?: number;
  heightCm?: number;
  hubBinLocation?: string;
  tamperEvidentSealNo?: string;
}

export interface InwardScanResponseDto {
  shipment: ShipmentDto;
  actualChargeableKg: string;
  discrepancy: WeightDiscrepancyDto | null;
  wallet: WalletDto | null;
}

export async function scanHubInward(
  payload: InwardScanRequestDto,
): Promise<InwardScanResponseDto> {
  return apiFetch<InwardScanResponseDto>('/api/v1/hub/scan/inward', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchDiscrepancies(
  status?: DiscrepancyStatus | '',
): Promise<WeightDiscrepancyDto[]> {
  const qs = status ? `?status=${encodeURIComponent(status)}` : '';
  const data = await apiFetch<{ discrepancies: WeightDiscrepancyDto[] }>(
    `/api/v1/discrepancies${qs}`,
  );
  return data.discrepancies;
}

export async function acceptDiscrepancyApi(
  id: string,
): Promise<{ discrepancy: WeightDiscrepancyDto; wallet: WalletDto }> {
  return apiFetch<{ discrepancy: WeightDiscrepancyDto; wallet: WalletDto }>(
    `/api/v1/discrepancies/${id}/accept`,
    { method: 'POST' },
  );
}

export async function disputeDiscrepancyApi(
  id: string,
  disputeReason: string,
): Promise<WeightDiscrepancyDto> {
  const data = await apiFetch<{ discrepancy: WeightDiscrepancyDto }>(
    `/api/v1/discrepancies/${id}/dispute`,
    {
      method: 'POST',
      body: JSON.stringify({ disputeReason }),
    },
  );
  return data.discrepancy;
}

export async function resolveAdminDiscrepancyApi(
  id: string,
  payload: { decision: 'UPHOLD' | 'WAIVE'; resolutionNotes: string },
): Promise<{ discrepancy: WeightDiscrepancyDto; wallet: WalletDto }> {
  return apiFetch<{ discrepancy: WeightDiscrepancyDto; wallet: WalletDto }>(
    `/api/v1/admin/discrepancies/${id}/resolve`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

// ── Milestone 3 Hub Manifest APIs ──────────────────────

export interface PendingHandoverQueryParams {
  carrierId?: string;
  from?: string;
  to?: string;
  paymentMode?: PaymentMode;
  search?: string;
  page?: number;
  limit?: number;
}

export async function fetchPendingHandover(
  params?: PendingHandoverQueryParams,
): Promise<HubPendingHandoverResponseDto> {
  const query = new URLSearchParams();
  if (params?.carrierId) query.set('carrierId', params.carrierId);
  if (params?.from) query.set('from', params.from);
  if (params?.to) query.set('to', params.to);
  if (params?.paymentMode) query.set('paymentMode', params.paymentMode);
  if (params?.search) query.set('search', params.search);
  query.set('page', String(params?.page ?? 1));
  query.set('limit', String(params?.limit ?? 50));
  const qs = query.toString();
  return apiFetch<HubPendingHandoverResponseDto>(
    `/api/v1/hub/pending-handover${qs ? `?${qs}` : ''}`,
  );
}

export const fetchPendingHandoverQueue = fetchPendingHandover;

export async function fetchHubPendingInward(params?: {
  search?: string;
  carrierId?: string;
}): Promise<HubPendingInwardResponseDto> {
  const query = new URLSearchParams();
  if (params?.search) query.set('search', params.search);
  if (params?.carrierId) query.set('carrierId', params.carrierId);
  const qs = query.toString();
  return apiFetch<HubPendingInwardResponseDto>(
    `/api/v1/hub/pending-inward${qs ? `?${qs}` : ''}`,
  );
}

export async function updateHubShipmentBinApi(
  shipmentId: string,
  payload: { hubBinLocation: string; tamperEvidentSealNo?: string },
): Promise<{ shipment: HubParcelOperationalDetailDto }> {
  return apiFetch<{ shipment: HubParcelOperationalDetailDto }>(
    `/api/v1/hub/shipments/${shipmentId}/bin`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    },
  );
}

export async function fetchHubParcels(params?: {
  search?: string;
  status?: CanonicalStatus | '';
  carrierId?: string;
  page?: number;
  limit?: number;
}): Promise<HubParcelSearchResponseDto> {
  const query = new URLSearchParams();
  if (params?.search) query.set('search', params.search);
  if (params?.status) query.set('status', params.status);
  if (params?.carrierId) query.set('carrierId', params.carrierId);
  if (params?.page) query.set('page', String(params.page));
  if (params?.limit) query.set('limit', String(params.limit));
  const qs = query.toString();
  return apiFetch<HubParcelSearchResponseDto>(`/api/v1/hub/parcels${qs ? `?${qs}` : ''}`);
}

export async function fetchHubParcelDetail(
  shipmentId: string,
): Promise<HubParcelOperationalDetailDto> {
  const data = await apiFetch<{ shipment: HubParcelOperationalDetailDto }>(
    `/api/v1/hub/parcels/${shipmentId}`,
  );
  return data.shipment;
}

export async function fetchHubManifests(params?: {
  carrierId?: string;
  from?: string;
  to?: string;
  search?: string;
  page?: number;
  limit?: number;
}): Promise<HubManifestListResponseDto> {
  const query = new URLSearchParams();
  if (params?.carrierId) query.set('carrierId', params.carrierId);
  if (params?.from) query.set('from', params.from);
  if (params?.to) query.set('to', params.to);
  if (params?.search) query.set('search', params.search);
  if (params?.page) query.set('page', String(params.page));
  if (params?.limit) query.set('limit', String(params.limit));
  const qs = query.toString();
  return apiFetch<HubManifestListResponseDto>(`/api/v1/hub/manifests${qs ? `?${qs}` : ''}`);
}

export async function createHubManifestApi(payload: {
  carrierId: string;
  shipmentIds: string[];
}): Promise<HubManifestDto> {
  const data = await apiFetch<{ manifest: HubManifestDto }>('/api/v1/hub/manifests', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return data.manifest;
}

export async function downloadManifestPdfBlob(
  id: string,
): Promise<{ blob: Blob; filename: string }> {
  const res = await fetchWithAuthRetry(`/api/v1/hub/manifests/${id}/pdf`);
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  const disposition = res.headers.get('content-disposition') ?? '';
  const match = disposition.match(/filename="?([^"]+)"?/i);
  const filename = match?.[1] ?? `manifest-${id}.pdf`;
  const blob = await res.blob();
  return { blob, filename };
}

// ── Milestone 3 NDR, Returns, RTO & Notifications APIs ─

export async function fetchNdrCases(status?: NdrAction | ''): Promise<NdrCaseDto[]> {
  const qs = status ? `?status=${encodeURIComponent(status)}` : '';
  const data = await apiFetch<{ ndrCases: NdrCaseDto[] }>(`/api/v1/ndr${qs}`);
  return data.ndrCases;
}

export async function submitNdrActionApi(
  id: string,
  payload: {
    action: 'REATTEMPT' | 'RTO';
    updatedPhone?: string;
    updatedInstructions?: string;
  },
): Promise<{ ndrCase: NdrCaseDto; shipmentStatus: CanonicalStatus }> {
  return apiFetch<{ ndrCase: NdrCaseDto; shipmentStatus: CanonicalStatus }>(
    `/api/v1/ndr/${id}/action`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export async function createReverseReturnApi(
  shipmentId: string,
  idempotencyKey: string,
  reason?: string,
): Promise<CreateShipmentResponseDto> {
  return apiFetch<CreateShipmentResponseDto>(`/api/v1/shipments/${shipmentId}/return`, {
    method: 'POST',
    headers: { 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify(reason ? { reason } : {}),
  });
}

export interface HubIntakeOptionsDto {
  carriers: Array<{
    id: string;
    code: string;
    name: string;
    hubHandlingFeeInr: string;
  }>;
  vendors: Array<{
    id: string;
    name: string;
    email: string;
    businessName: string | null;
  }>;
}

export async function fetchHubIntakeOptions(): Promise<HubIntakeOptionsDto> {
  return apiFetch<HubIntakeOptionsDto>('/api/v1/hub/intake-options');
}

export async function scanRtoInwardApi(
  identifier: string,
): Promise<{ shipment: ShipmentDto; rtoDebitedInr: string | null }> {
  return apiFetch<{ shipment: ShipmentDto; rtoDebitedInr: string | null }>(
    '/api/v1/hub/scan/rto-inward',
    {
      method: 'POST',
      body: JSON.stringify({ identifier }),
    },
  );
}

export async function handoverRtoToVendorApi(
  identifier: string,
): Promise<{ shipment: ShipmentDto }> {
  return apiFetch<{ shipment: ShipmentDto }>('/api/v1/hub/scan/rto-handover', {
    method: 'POST',
    body: JSON.stringify({ identifier }),
  });
}

export async function intakeExternalReturnApi(payload: {
  vendorUserId: string;
  carrierId: string;
  externalAwb: string;
  actualWeightKg: number;
  notes?: string;
}): Promise<{ shipment: ShipmentDto; chargedInr: string; wallet: WalletDto }> {
  return apiFetch<{ shipment: ShipmentDto; chargedInr: string; wallet: WalletDto }>(
    '/api/v1/hub/returns/external',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export async function fetchNotifications(): Promise<{
  notifications: NotificationDto[];
  unreadCount: number;
}> {
  return apiFetch<{ notifications: NotificationDto[]; unreadCount: number }>(
    '/api/v1/notifications',
  );
}

export async function markNotificationReadApi(id: string): Promise<NotificationDto> {
  const data = await apiFetch<{ notification: NotificationDto }>(
    `/api/v1/notifications/${id}/read`,
    { method: 'POST' },
  );
  return data.notification;
}

// ── Milestone 4 COD Remittance APIs ────────────────────

export async function fetchVendorRemittances(
  page = 1,
  limit = 20,
): Promise<CodRemittanceListResponseDto> {
  const query = new URLSearchParams({ page: String(page), limit: String(limit) });
  return apiFetch<CodRemittanceListResponseDto>(`/api/v1/remittances?${query.toString()}`);
}

export async function fetchAdminRemittancePreviews(): Promise<CodRemittancePreviewDto[]> {
  const data = await apiFetch<{ previews: CodRemittancePreviewDto[] }>(
    '/api/v1/admin/remittances/preview',
  );
  return data.previews;
}

export async function importAdminCarrierSettlementCsv(
  file: File,
): Promise<CarrierCodSettlementImportResultDto> {
  const formData = new FormData();
  formData.append('file', file);
  return apiFetch<CarrierCodSettlementImportResultDto>('/api/v1/admin/remittances/import', {
    method: 'POST',
    body: formData,
  });
}

export async function fetchAdminRemittances(params?: {
  status?: RemittanceStatus | '';
  page?: number;
  limit?: number;
}): Promise<CodRemittanceListResponseDto> {
  const query = new URLSearchParams();
  if (params?.status) query.set('status', params.status);
  if (params?.page) query.set('page', String(params.page));
  if (params?.limit) query.set('limit', String(params.limit));
  const qs = query.toString();
  return apiFetch<CodRemittanceListResponseDto>(
    `/api/v1/admin/remittances${qs ? `?${qs}` : ''}`,
  );
}

export async function createAdminRemittanceBatch(
  payload: { vendorUserId: string; shipmentIds?: string[]; notes?: string },
  idempotencyKey: string,
): Promise<{ remittance: CodRemittanceDto; idempotentReplay: boolean }> {
  return apiFetch<{ remittance: CodRemittanceDto; idempotentReplay: boolean }>(
    '/api/v1/admin/remittances',
    {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(payload),
    },
  );
}

export async function settleAdminRemittanceBatch(
  batchId: string,
  payload: { payoutMethod: PayoutMethod; utrNumber?: string; notes?: string },
): Promise<{ remittance: CodRemittanceDto; idempotentReplay: boolean }> {
  return apiFetch<{ remittance: CodRemittanceDto; idempotentReplay: boolean }>(
    `/api/v1/admin/remittances/${batchId}/settle`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export async function downloadAdminRemittanceNeftCsv(
  batchId: string,
): Promise<{ blob: Blob; filename: string }> {
  const res = await fetchWithAuthRetry(`/api/v1/admin/remittances/${batchId}/neft-csv`);
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  const disposition = res.headers.get('content-disposition') ?? '';
  const match = disposition.match(/filename="?([^"]+)"?/i);
  const filename = match?.[1] ?? `neft-${batchId}.csv`;
  const blob = await res.blob();
  return { blob, filename };
}

// ── Milestone 4 Insurance Claims APIs ──────────────────

export async function submitShipmentClaimApi(
  payload: {
    shipmentId: string;
    reason: ClaimReason;
    description: string;
    claimedAmountInr?: number;
    evidenceUrls?: string[];
  },
  idempotencyKey: string,
): Promise<{ claim: ShipmentClaimDto; idempotentReplay: boolean }> {
  return apiFetch<{ claim: ShipmentClaimDto; idempotentReplay: boolean }>('/api/v1/claims', {
    method: 'POST',
    headers: { 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify(payload),
  });
}

export async function fetchMyClaims(params?: {
  status?: ClaimStatus | '';
  page?: number;
  limit?: number;
}): Promise<ShipmentClaimListResponseDto> {
  const query = new URLSearchParams();
  if (params?.status) query.set('status', params.status);
  if (params?.page) query.set('page', String(params.page));
  if (params?.limit) query.set('limit', String(params.limit));
  const qs = query.toString();
  return apiFetch<ShipmentClaimListResponseDto>(`/api/v1/claims${qs ? `?${qs}` : ''}`);
}

export async function fetchAdminClaims(params?: {
  status?: ClaimStatus | '';
  page?: number;
  limit?: number;
}): Promise<ShipmentClaimListResponseDto> {
  const query = new URLSearchParams();
  if (params?.status) query.set('status', params.status);
  if (params?.page) query.set('page', String(params.page));
  if (params?.limit) query.set('limit', String(params.limit));
  const qs = query.toString();
  return apiFetch<ShipmentClaimListResponseDto>(`/api/v1/admin/claims${qs ? `?${qs}` : ''}`);
}

export async function adjudicateAdminClaim(
  claimId: string,
  payload: {
    decision: 'UNDER_REVIEW' | 'APPROVE' | 'REJECT';
    approvedAmountInr?: number;
    adminNotes?: string;
  },
): Promise<{ claim: ShipmentClaimDto }> {
  return apiFetch<{ claim: ShipmentClaimDto }>(`/api/v1/admin/claims/${claimId}/adjudicate`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// ── Milestone 4 Admin Analytics & KYC APIs ─────────────

export async function fetchAdminAnalyticsOverview(
  window: AnalyticsWindow,
): Promise<AdminAnalyticsOverviewDto> {
  const qs = new URLSearchParams({ window });
  return apiFetch<AdminAnalyticsOverviewDto>(`/api/v1/admin/analytics/overview?${qs.toString()}`);
}

export async function downloadAdminAnalyticsCsv(
  type: 'shipments' | 'reconciliation' | 'gst',
  window: AnalyticsWindow,
): Promise<{ blob: Blob; filename: string }> {
  const qs = new URLSearchParams({ type, window });
  const res = await fetchWithAuthRetry(`/api/v1/admin/analytics/export?${qs.toString()}`);
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  const disposition = res.headers.get('content-disposition') ?? '';
  const match = disposition.match(/filename="?([^"]+)"?/i);
  const filename = match?.[1] ?? `${type}-${window}.csv`;
  const blob = await res.blob();
  return { blob, filename };
}

export async function updateAdminVendorKyc(
  vendorUserId: string,
  payload: { decision: 'APPROVE' | 'REJECT'; notes?: string },
): Promise<{ userId: string; kycStatus: KycStatus }> {
  return apiFetch<{ userId: string; kycStatus: KycStatus }>(
    `/api/v1/admin/vendors/${vendorUserId}/kyc`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    },
  );
}

// ── Milestone 4 Bulk CSV Booking APIs ──────────────────

export async function downloadBulkTemplateCsv(): Promise<{ blob: Blob; filename: string }> {
  const res = await fetchWithAuthRetry('/api/v1/shipments/bulk/template');
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  const disposition = res.headers.get('content-disposition') ?? '';
  const match = disposition.match(/filename="?([^"]+)"?/i);
  const filename = match?.[1] ?? 'mca-bulk-booking-template.csv';
  const blob = await res.blob();
  return { blob, filename };
}

export async function uploadBulkShipmentsCsv(
  file: File,
  idempotencyKey: string,
): Promise<{ job: BulkBookingJobDto; idempotentReplay: boolean }> {
  const formData = new FormData();
  formData.append('file', file);
  return apiFetch<{ job: BulkBookingJobDto; idempotentReplay: boolean }>('/api/v1/shipments/bulk', {
    method: 'POST',
    headers: { 'Idempotency-Key': idempotencyKey },
    body: formData,
  });
}

export async function fetchBulkBookingJobs(
  page = 1,
  limit = 10,
): Promise<BulkBookingJobListResponseDto> {
  const qs = new URLSearchParams({ page: String(page), limit: String(limit) });
  return apiFetch<BulkBookingJobListResponseDto>(`/api/v1/shipments/bulk?${qs.toString()}`);
}

export async function fetchBulkBookingJobDetail(
  jobId: string,
): Promise<{ job: BulkBookingJobDetailDto }> {
  return apiFetch<{ job: BulkBookingJobDetailDto }>(`/api/v1/shipments/bulk/${jobId}`);
}

// ── Admin Shipments & Per-Carrier Records APIs ─────────

export interface AdminShipmentsFilterParams {
  carrierId?: string;
  status?: CanonicalStatus | '';
  paymentMode?: PaymentMode | '';
  bookingChannel?: BookingChannel | '';
  window?: AdminShipmentWindow;
  from?: string;
  to?: string;
  search?: string;
  page?: number;
  limit?: number;
}

function buildAdminShipmentsQuery(
  params: AdminShipmentsFilterParams = {},
  includePagination = true,
): string {
  const query = new URLSearchParams();
  if (params.carrierId) query.set('carrierId', params.carrierId);
  if (params.status) query.set('status', params.status);
  if (params.paymentMode) query.set('paymentMode', params.paymentMode);
  if (params.bookingChannel) query.set('bookingChannel', params.bookingChannel);
  if (params.window) query.set('window', params.window);
  if (params.from) query.set('from', params.from);
  if (params.to) query.set('to', params.to);
  if (params.search?.trim()) query.set('search', params.search.trim());
  if (includePagination && params.page) query.set('page', String(params.page));
  if (includePagination && params.limit) query.set('limit', String(params.limit));
  return query.toString();
}

export async function fetchAdminShipments(
  params: AdminShipmentsFilterParams = {},
): Promise<AdminShipmentListResponseDto> {
  const qs = buildAdminShipmentsQuery(params, true);
  return apiFetch<AdminShipmentListResponseDto>(
    `/api/v1/admin/shipments${qs ? `?${qs}` : ''}`,
  );
}

export async function fetchAdminShipmentDetail(id: string): Promise<AdminShipmentDetailDto> {
  const data = await apiFetch<{ shipment: AdminShipmentDetailDto }>(`/api/v1/admin/shipments/${id}`);
  return data.shipment;
}

export async function cancelAdminShipment(
  id: string,
  reason: string,
): Promise<{ shipment: AdminShipmentDetailDto; refundedInr: string }> {
  return apiFetch<{ shipment: AdminShipmentDetailDto; refundedInr: string }>(
    `/api/v1/admin/shipments/${id}/cancel`,
    {
      method: 'POST',
      body: JSON.stringify({ reason }),
    },
  );
}

export async function downloadAdminShipmentsCsv(
  params: AdminShipmentsFilterParams = {},
): Promise<{ blob: Blob; filename: string }> {
  const qs = buildAdminShipmentsQuery(params, false);
  const res = await fetchWithAuthRetry(`/api/v1/admin/shipments/export${qs ? `?${qs}` : ''}`);
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  const disposition = res.headers.get('content-disposition') ?? '';
  const match = disposition.match(/filename="?([^"]+)"?/i);
  const filename = match?.[1] ?? 'admin-shipments.csv';
  const blob = await res.blob();
  return { blob, filename };
}

// ── Kota Hub Walk-In Counter Booking APIs ──────────────

export async function createHubCounterBooking(
  payload: WalkInCounterBookingRequestDto,
  idempotencyKey: string,
): Promise<WalkInCounterBookingResponseDto> {
  return apiFetch<WalkInCounterBookingResponseDto>('/api/v1/hub/counter/book', {
    method: 'POST',
    headers: { 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify(payload),
  });
}

export async function fetchHubCounterBookings(params?: {
  window?: AdminShipmentWindow;
  paymentMode?: CounterPaymentMode | '';
  status?: 'ALL' | 'ACTIVE' | 'CANCELLED';
  search?: string;
  page?: number;
  limit?: number;
}): Promise<HubCounterBookingsResponseDto> {
  const query = new URLSearchParams();
  if (params?.window) query.set('window', params.window);
  if (params?.paymentMode) query.set('paymentMode', params.paymentMode);
  if (params?.status && params.status !== 'ALL') query.set('status', params.status);
  if (params?.search?.trim()) query.set('search', params.search.trim());
  if (params?.page) query.set('page', String(params.page));
  if (params?.limit) query.set('limit', String(params.limit));
  const qs = query.toString();
  return apiFetch<HubCounterBookingsResponseDto>(
    `/api/v1/hub/counter/bookings${qs ? `?${qs}` : ''}`,
  );
}

export async function cancelHubCounterBooking(
  shipmentId: string,
  reason: string,
): Promise<{ shipment: ShipmentDto; refundedInr: string }> {
  return apiFetch<{ shipment: ShipmentDto; refundedInr: string }>(
    `/api/v1/hub/counter/bookings/${shipmentId}/cancel`,
    {
      method: 'POST',
      body: JSON.stringify({ reason }),
    },
  );
}

// ── Slice 8B: Public Hosted Checkout, Vendor Integrations & 4-Way Settlements ─

export async function fetchPublicCheckoutSession(
  token: string,
): Promise<{ session: PublicCheckoutSessionDto }> {
  const res = await fetch(`${API_BASE_URL}/api/v1/checkout/${encodeURIComponent(token)}`, {
    method: 'GET',
    headers: { 'Content-Type': 'application/json' },
  });
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  return (await res.json()) as { session: PublicCheckoutSessionDto };
}

export async function fetchPublicCheckoutRates(
  token: string,
  payload: {
    paymentMode?: PaymentMode;
    isFragile?: boolean;
    isCritical?: boolean;
    isOdaPincode?: boolean;
    deliveryVerificationMode?: DeliveryVerificationMode;
    insuranceOpted?: boolean;
  },
): Promise<PublicCheckoutRatesResponseDto> {
  const res = await fetch(`${API_BASE_URL}/api/v1/checkout/${encodeURIComponent(token)}/rates`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  return (await res.json()) as PublicCheckoutRatesResponseDto;
}

export async function confirmPublicCheckoutSessionApi(
  token: string,
  payload: ConfirmCheckoutRequestDto,
): Promise<ConfirmCheckoutResponseDto> {
  const res = await fetch(`${API_BASE_URL}/api/v1/checkout/${encodeURIComponent(token)}/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  return (await res.json()) as ConfirmCheckoutResponseDto;
}

export async function fetchVendorIntegrations(): Promise<VendorIntegrationsOverviewDto> {
  return apiFetch<VendorIntegrationsOverviewDto>('/api/v1/vendor/integrations');
}

export async function createVendorApiKeyApi(
  name: string,
): Promise<{ apiKey: VendorApiKeyDto; rawKey: string }> {
  return apiFetch<{ apiKey: VendorApiKeyDto; rawKey: string }>(
    '/api/v1/vendor/integrations/keys',
    {
      method: 'POST',
      body: JSON.stringify({ name }),
    },
  );
}

export async function revokeVendorApiKeyApi(
  id: string,
): Promise<{ revoked: true; id: string }> {
  return apiFetch<{ revoked: true; id: string }>(
    `/api/v1/vendor/integrations/keys/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
  );
}

export async function updateVendorWebhookApi(payload: {
  webhookUrl: string;
  isActive: boolean;
  rotateSecret?: boolean;
  pgLinkedAccountId?: string;
  defaultPickupAddress?: AddressInfo;
}): Promise<{
  webhookConfig: VendorIntegrationsOverviewDto['webhookConfig'];
  revealedSecret: string | null;
}> {
  return apiFetch<{
    webhookConfig: VendorIntegrationsOverviewDto['webhookConfig'];
    revealedSecret: string | null;
  }>('/api/v1/vendor/integrations/webhook', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function fetchVendorPartnerSplits(
  page = 1,
  limit = 20,
): Promise<VendorPartnerSplitsResponseDto> {
  return apiFetch<VendorPartnerSplitsResponseDto>(
    `/api/v1/vendor/integrations/splits?page=${page}&limit=${limit}`,
  );
}

export async function simulateVendorCheckoutApi(payload: {
  billingMode: CheckoutPaymentFlow;
  allowPrepaid?: boolean;
  allowCod?: boolean;
  itemsSummary: string;
  goodsAmountInr: number;
  deadWeightKg: number;
  customerPincode: string;
  customerCity: string;
  customerState: string;
  isFragile?: boolean;
  deliveryVerificationMode?: DeliveryVerificationMode;
}): Promise<CheckoutSessionCreatedDto> {
  return apiFetch<CheckoutSessionCreatedDto>('/api/v1/vendor/integrations/simulate-checkout', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export interface AdminPartnerSplitsQueryParams {
  carrierId?: string;
  vendorId?: string;
  paymentFlow?: CheckoutPaymentFlow | '';
  carrierPayableStatus?: CarrierPayableStatus | '';
  window?: AdminShipmentWindow;
  page?: number;
  limit?: number;
}

export async function fetchAdminPartnerSplits(
  params: AdminPartnerSplitsQueryParams = {},
): Promise<AdminPartnerSplitsResponseDto> {
  const query = new URLSearchParams();
  if (params.carrierId) query.set('carrierId', params.carrierId);
  if (params.vendorId) query.set('vendorId', params.vendorId);
  if (params.paymentFlow) query.set('paymentFlow', params.paymentFlow);
  if (params.carrierPayableStatus) query.set('carrierPayableStatus', params.carrierPayableStatus);
  if (params.window) query.set('window', params.window);
  if (params.page) query.set('page', String(params.page));
  if (params.limit) query.set('limit', String(params.limit));
  const qs = query.toString();
  return apiFetch<AdminPartnerSplitsResponseDto>(
    `/api/v1/admin/settlements/splits${qs ? `?${qs}` : ''}`,
  );
}

export async function createCarrierSettlementBatchApi(
  idempotencyKey: string,
  payload: {
    carrierId: string;
    settlementMode: CarrierSettlementMode;
    paymentReference: string;
  },
): Promise<{ batch: CarrierSettlementBatchDto; idempotentReplay: boolean }> {
  return apiFetch<{ batch: CarrierSettlementBatchDto; idempotentReplay: boolean }>(
    '/api/v1/admin/settlements/carrier-batches',
    {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(payload),
    },
  );
}

export async function downloadAdminPartnerSplitsCsv(
  params: AdminPartnerSplitsQueryParams = {},
): Promise<{ blob: Blob; filename: string }> {
  const query = new URLSearchParams();
  if (params.carrierId) query.set('carrierId', params.carrierId);
  if (params.vendorId) query.set('vendorId', params.vendorId);
  if (params.paymentFlow) query.set('paymentFlow', params.paymentFlow);
  if (params.carrierPayableStatus) query.set('carrierPayableStatus', params.carrierPayableStatus);
  if (params.window) query.set('window', params.window);
  const qs = query.toString();
  const res = await fetchWithAuthRetry(
    `/api/v1/admin/settlements/splits/export${qs ? `?${qs}` : ''}`,
  );
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  const disposition = res.headers.get('content-disposition') ?? '';
  const match = disposition.match(/filename="?([^"]+)"?/i);
  const filename = match?.[1] ?? 'mca-partner-splits.csv';
  const blob = await res.blob();
  return { blob, filename };
}
