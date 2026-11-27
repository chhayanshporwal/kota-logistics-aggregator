'use client';

import { AlertTriangle } from 'lucide-react';

interface PresetWarningBannerProps {
  presetCount: number;
}

export function PresetWarningBanner({ presetCount }: PresetWarningBannerProps) {
  if (presetCount <= 0) return null;

  return (
    <div
      role="status"
      className="flex items-start gap-3 rounded-md border border-warning-border bg-warning px-4 py-3 text-warning-foreground"
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="text-sm">
        <p className="font-semibold">
          Default industry presets loaded — update to match your signed carrier contract.
        </p>
        <p className="mt-0.5 text-xs opacity-90">
          {presetCount} {presetCount === 1 ? 'carrier is' : 'carriers are'} currently using seeded
          baseline defaults. Saving custom terms clears the preset flag automatically.
        </p>
      </div>
    </div>
  );
}
