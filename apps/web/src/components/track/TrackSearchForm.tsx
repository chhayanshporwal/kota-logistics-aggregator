'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Search } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';

export interface TrackSearchFormProps {
  initialValue?: string;
  compact?: boolean;
}

export function TrackSearchForm({ initialValue = '', compact = false }: TrackSearchFormProps) {
  const router = useRouter();
  const [identifier, setIdentifier] = useState(initialValue);
  const [validationError, setValidationError] = useState<string | null>(null);

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const trimmed = identifier.trim();
    if (trimmed.length < 2) {
      setValidationError('Enter a valid Order Number or AWB (at least 2 characters).');
      return;
    }
    setValidationError(null);
    router.push(`/track/${encodeURIComponent(trimmed)}`);
  }

  return (
    <form onSubmit={handleSubmit} className="w-full space-y-2" noValidate>
      <div className={compact ? 'flex flex-col gap-2 sm:flex-row' : 'flex flex-col gap-2 sm:flex-row'}>
        <div className="relative min-w-0 flex-1">
          <Search
            className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            type="search"
            aria-label="Order Number or AWB"
            placeholder="Order # (MCA-...) or AWB (DTDC-...)"
            value={identifier}
            onChange={(e) => {
              setIdentifier(e.target.value);
              if (validationError) setValidationError(null);
            }}
            className="pl-9 font-mono text-xs sm:text-sm"
          />
        </div>
        <Button type="submit" className="shrink-0">
          Track Parcel
        </Button>
      </div>
      {validationError && (
        <p role="alert" className="text-xs text-destructive">
          {validationError}
        </p>
      )}
    </form>
  );
}
