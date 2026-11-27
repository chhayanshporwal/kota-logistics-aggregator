'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { AlertCircle, Eye, EyeOff, Lock, PackageCheck } from 'lucide-react';
import { ApiError, clearAuthSession, loginUser } from '@/lib/api';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';

function getSafeNextPath(): string | null {
  if (typeof window === 'undefined') return null;
  const next = new URLSearchParams(window.location.search).get('next');
  if (next && next.startsWith('/') && !next.startsWith('//')) {
    return next;
  }
  return null;
}

export default function LoginPage() {
  const router = useRouter();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);

    if (!identifier.trim() || !password) {
      setError('Please enter your email or 10-digit mobile number and password.');
      return;
    }

    setIsSubmitting(true);
    try {
      const { user } = await loginUser(identifier.trim(), password);
      if (user.role === 'SUPER_ADMIN') {
        const nextPath = getSafeNextPath();
        router.push(nextPath && (nextPath.startsWith('/admin') || nextPath.startsWith('/hub')) ? nextPath : '/admin/carriers');
        return;
      }
      if (user.role === 'HUB_OPERATOR') {
        const nextPath = getSafeNextPath();
        router.push(nextPath && nextPath.startsWith('/hub') ? nextPath : '/hub');
        return;
      }
      if (user.role === 'RETAIL_CUSTOMER' || user.role === 'VENDOR') {
        const nextPath = getSafeNextPath();
        router.push(nextPath && nextPath.startsWith('/portal') ? nextPath : '/portal');
        return;
      }
      clearAuthSession();
      setError('Unsupported user role for web login.');
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Unable to reach the API server. Please try again.');
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-8">
      <div className="w-full max-w-sm rounded-lg border border-border bg-surface p-6 shadow-sm">
        <div className="flex items-center gap-2 text-primary">
          <PackageCheck className="h-5 w-5" aria-hidden="true" />
          <span className="text-xs font-semibold uppercase tracking-wider">MCA Kota Hub</span>
        </div>
        <h1 className="mt-3 text-xl font-bold text-foreground">Sign In</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Access the customer/vendor shipping portal or admin carrier console.
        </p>

        {error && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <label htmlFor="identifier" className="block text-xs font-medium text-foreground">
              Email or 10-digit Mobile
            </label>
            <Input
              id="identifier"
              name="identifier"
              type="text"
              autoComplete="username"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="next"
              placeholder="customer@mca-kota.in"
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              disabled={isSubmitting}
              required
              className="mt-1.5"
            />
          </div>

          <div>
            <div className="flex items-center justify-between">
              <label htmlFor="password" className="block text-xs font-medium text-foreground">
                Password
              </label>
              <button
                type="button"
                aria-pressed={showPassword}
                onClick={() => setShowPassword((prev) => !prev)}
                className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              >
                {showPassword ? (
                  <>
                    <EyeOff className="h-3.5 w-3.5" aria-hidden="true" /> Hide
                  </>
                ) : (
                  <>
                    <Eye className="h-3.5 w-3.5" aria-hidden="true" /> Show
                  </>
                )}
              </button>
            </div>
            <Input
              id="password"
              name="password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password"
              enterKeyHint="done"
              placeholder="••••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={isSubmitting}
              required
              className="mt-1.5"
            />
          </div>

          <Button type="submit" disabled={isSubmitting} className="w-full">
            <Lock className="h-3.5 w-3.5" aria-hidden="true" />
            {isSubmitting ? 'Signing in...' : 'Sign In'}
          </Button>
        </form>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4 text-xs text-muted-foreground">
          <Link href="/register" className="font-medium text-primary hover:underline">
            Create Retail Account
          </Link>
          <div className="flex items-center gap-3">
            <Link href="/track" className="hover:text-foreground hover:underline">
              Track Shipment
            </Link>
            <Link href="/portal" className="hover:text-foreground hover:underline">
              Guest Rate Calculator
            </Link>
          </div>
        </div>
      </div>
    </main>
  );
}
