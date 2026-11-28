import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { clearAuthSession, setAuthSession } from '@/lib/api';
import PortalPage from '@/app/portal/page';

const mockReplace = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: mockReplace }),
}));

describe('/portal Strict RBAC Route Guard', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockReplace.mockReset();
    clearAuthSession();
  });

  it('immediately redirects HUB_OPERATOR to /hub without calling portal APIs', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    setAuthSession('hub-tok', 'hub-ref', {
      id: 'staff-1',
      role: 'HUB_OPERATOR',
      name: 'Kota Hub Operator',
      email: 'staff@mca-kota.in',
      phone: '9000000002',
      kycStatus: 'APPROVED',
      isActive: true,
    });

    render(<PortalPage />);
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/hub'));
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('immediately redirects SUPER_ADMIN to /admin/analytics without calling portal APIs', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    setAuthSession('adm-tok', 'adm-ref', {
      id: 'admin-1',
      role: 'SUPER_ADMIN',
      name: 'Super Admin',
      email: 'admin@mca-kota.in',
      phone: '9000000001',
      kycStatus: 'APPROVED',
      isActive: true,
    });

    render(<PortalPage />);
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/admin/analytics'));
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
