'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { AlertCircle, Eye, EyeOff, PackageCheck, UserPlus } from 'lucide-react';
import { ApiError, registerUser } from '@/lib/api';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';

const INDIAN_MOBILE_REGEX = /^[6-9]\d{9}$/;

export default function RegisterPage() {
  const router = useRouter();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);

    const trimmedName = name.trim();
    const trimmedEmail = email.trim();
    const trimmedPhone = phone.trim();

    if (trimmedName.length < 2) {
      setError('Full name must be at least 2 characters.');
      return;
    }
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setError('Please enter a valid email address.');
      return;
    }
    if (!INDIAN_MOBILE_REGEX.test(trimmedPhone)) {
      setError('Phone must be a valid 10-digit Indian mobile number starting with 6–9.');
      return;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }

    setIsSubmitting(true);
    try {
      await registerUser({
        name: trimmedName,
        email: trimmedEmail,
        phone: trimmedPhone,
        password,
      });
      router.push('/portal');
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
        <h1 className="mt-3 text-xl font-bold text-foreground">Create Retail Account</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Compare rates, book parcels from Kota or doorstep pickup, and download 4×6 labels.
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
            <label htmlFor="reg-name" className="block text-xs font-medium text-foreground">
              Full Name
            </label>
            <Input
              id="reg-name"
              name="name"
              type="text"
              autoComplete="name"
              enterKeyHint="next"
              placeholder="Aarav Sharma"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (error) setError(null);
              }}
              disabled={isSubmitting}
              required
              className="mt-1.5"
            />
          </div>

          <div>
            <label htmlFor="reg-email" className="block text-xs font-medium text-foreground">
              Email Address
            </label>
            <Input
              id="reg-email"
              name="email"
              type="email"
              autoComplete="username"
              spellCheck={false}
              enterKeyHint="next"
              placeholder="aarav@example.in"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                if (error) setError(null);
              }}
              disabled={isSubmitting}
              required
              className="mt-1.5"
            />
          </div>

          <div>
            <label htmlFor="reg-phone" className="block text-xs font-medium text-foreground">
              10-digit Indian Mobile
            </label>
            <Input
              id="reg-phone"
              name="phone"
              type="tel"
              inputMode="numeric"
              autoComplete="tel"
              maxLength={10}
              enterKeyHint="next"
              placeholder="9829012345"
              value={phone}
              onChange={(e) => {
                setPhone(e.target.value);
                if (error) setError(null);
              }}
              disabled={isSubmitting}
              required
              className="mt-1.5"
            />
          </div>

          <div>
            <div className="flex items-center justify-between">
              <label htmlFor="reg-password" className="block text-xs font-medium text-foreground">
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
              id="reg-password"
              name="password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              minLength={8}
              enterKeyHint="done"
              placeholder="Minimum 8 characters"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (error) setError(null);
              }}
              disabled={isSubmitting}
              required
              className="mt-1.5"
            />
          </div>

          <Button type="submit" disabled={isSubmitting} className="w-full">
            <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
            {isSubmitting ? 'Creating Account...' : 'Create Account'}
          </Button>
        </form>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4 text-xs text-muted-foreground">
          <Link href="/login" className="font-medium text-primary hover:underline">
            Already have an account? Sign In
          </Link>
          <Link href="/portal" className="hover:text-foreground hover:underline">
            Guest Rate Calculator
          </Link>
        </div>
      </div>
    </main>
  );
}
