import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { clearAuthSession, getAccessToken } from '@/lib/api';
import LoginPage from '@/app/login/page';
import RegisterPage from '@/app/register/page';

const mockPush = vi.fn();
const mockReplace = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
}));

describe('Multi-Role Login & Retail Registration', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockPush.mockReset();
    mockReplace.mockReset();
    clearAuthSession();
  });

  it('routes SUPER_ADMIN to /admin/carriers and VENDOR/RETAIL_CUSTOMER to /portal', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            accessToken: 'adm-tok',
            refreshToken: 'adm-ref',
            user: {
              id: '1',
              role: 'SUPER_ADMIN',
              name: 'Super Admin',
              email: 'admin@mca-kota.in',
              phone: '9000000001',
              kycStatus: 'APPROVED',
              isActive: true,
            },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            accessToken: 'ven-tok',
            refreshToken: 'ven-ref',
            user: {
              id: '2',
              role: 'VENDOR',
              name: 'Kota Traders',
              email: 'vendor@mca-kota.in',
              phone: '9000000004',
              kycStatus: 'APPROVED',
              isActive: true,
            },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            accessToken: 'ret-tok',
            refreshToken: 'ret-ref',
            user: {
              id: '3',
              role: 'RETAIL_CUSTOMER',
              name: 'Retail User',
              email: 'customer@mca-kota.in',
              phone: '9000000003',
              kycStatus: 'APPROVED',
              isActive: true,
            },
          }),
          { status: 200 },
        ),
      );

    const user = userEvent.setup();
    render(<LoginPage />);

    const idInput = screen.getByLabelText(/Email or 10-digit Mobile/i);
    const pwInput = screen.getByLabelText(/^Password$/i);
    const submitBtn = screen.getByRole('button', { name: /Sign In/i });

    await user.type(idInput, 'admin@mca-kota.in');
    await user.type(pwInput, 'Admin@123');
    await user.click(submitBtn);
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/admin/carriers'));

    await user.clear(idInput);
    await user.clear(pwInput);
    await user.type(idInput, 'vendor@mca-kota.in');
    await user.type(pwInput, 'Vendor@123');
    await user.click(submitBtn);
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/portal'));

    await user.clear(idInput);
    await user.clear(pwInput);
    await user.type(idInput, 'customer@mca-kota.in');
    await user.type(pwInput, 'Customer@123');
    await user.click(submitBtn);
    await waitFor(() => expect(mockPush).toHaveBeenLastCalledWith('/portal'));

    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('shows Milestone 3 notice and clears session for HUB_OPERATOR login', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          accessToken: 'hub-tok',
          refreshToken: 'hub-ref',
          user: {
            id: '4',
            role: 'HUB_OPERATOR',
            name: 'Staff',
            email: 'staff@mca-kota.in',
            phone: '9000000002',
            kycStatus: 'APPROVED',
            isActive: true,
          },
        }),
        { status: 200 },
      ),
    );

    const user = userEvent.setup();
    render(<LoginPage />);

    await user.type(screen.getByLabelText(/Email or 10-digit Mobile/i), 'staff@mca-kota.in');
    await user.type(screen.getByLabelText(/^Password$/i), 'Staff@123');
    await user.click(screen.getByRole('button', { name: /Sign In/i }));

    expect(await screen.findByText(/Milestone 3/i)).toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();
    expect(getAccessToken()).toBeNull();
  });

  it('validates phone & password on /register and redirects to /portal on success', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          accessToken: 'new-tok',
          refreshToken: 'new-ref',
          user: {
            id: '5',
            role: 'RETAIL_CUSTOMER',
            name: 'Aarav Sharma',
            email: 'aarav@example.in',
            phone: '9829012345',
            kycStatus: 'UNVERIFIED',
            isActive: true,
          },
        }),
        { status: 201 },
      ),
    );

    const user = userEvent.setup();
    render(<RegisterPage />);

    await user.type(screen.getByLabelText(/Full Name/i), 'Aarav Sharma');
    await user.type(screen.getByLabelText(/Email Address/i), 'aarav@example.in');
    await user.type(screen.getByLabelText(/10-digit Indian Mobile/i), '12345');
    await user.type(screen.getByLabelText(/^Password$/i), 'Secret@123');
    await user.click(screen.getByRole('button', { name: /Create Account/i }));

    expect(
      await screen.findByText(/Phone must be a valid 10-digit Indian mobile number/i),
    ).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();

    const phoneInput = screen.getByLabelText(/10-digit Indian Mobile/i);
    await user.clear(phoneInput);
    await user.type(phoneInput, '9829012345');
    await user.click(screen.getByRole('button', { name: /Create Account/i }));

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/portal'));
    expect(getAccessToken()).toBe('new-tok');
  });
});
