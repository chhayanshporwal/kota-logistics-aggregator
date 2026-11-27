import type { HTMLAttributes } from 'react';
import { cn } from './cn';

const BADGE_VARIANTS = {
  default: 'bg-primary/10 text-primary border-primary/20',
  secondary: 'bg-surface-muted text-foreground border-border',
  success: 'bg-success text-success-foreground border-success-foreground/20',
  warning: 'bg-warning text-warning-foreground border-warning-border',
  destructive: 'bg-destructive/10 text-destructive border-destructive/20',
  outline: 'bg-transparent text-muted-foreground border-border',
} as const;

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  variant?: keyof typeof BADGE_VARIANTS;
}

export function Badge({ variant = 'secondary', className, ...props }: BadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded border px-2 py-0.5 text-xs font-medium whitespace-nowrap',
        BADGE_VARIANTS[variant],
        className,
      )}
      {...props}
    />
  );
}
