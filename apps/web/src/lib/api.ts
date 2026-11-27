import type {
  CarrierSegment,
  IntegrationMode,
  KycStatus,
  MarkupType,
  RateZone,
  ServiceType,
  UserRole,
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

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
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

  const isAuthEndpoint = path.startsWith('/api/v1/auth/login') || path.startsWith('/api/v1/auth/refresh');
  if (res.status === 401 && !isAuthEndpoint) {
    const freshToken = await refreshAccessToken();
    if (freshToken) {
      res = await fetch(`${API_BASE_URL}${path}`, {
        ...init,
        headers: buildHeaders(freshToken),
      });
    }
  }

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    let errors: CsvValidationError[] | undefined;
    try {
      const errBody = (await res.json()) as { error?: string; errors?: CsvValidationError[] };
      if (errBody.error) message = errBody.error;
      if (errBody.errors) errors = errBody.errors;
    } catch {
      // ignore non-JSON error body
    }
    throw new ApiError(res.status, message, errors);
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
