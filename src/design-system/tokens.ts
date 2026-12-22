/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Authoritative DORMEX Design System Tokens & Navigation Architecture Rules.
 *
 * Single source of truth for spacing, radii, typography roles, surface layers,
 * semantic status styles, and breakpoint contracts across:
 * 1. Editorial Public Layer (/, /institutions, /i/:slug/*, /about, /platform, /security, /request-access)
 * 2. Authenticated Institutional Application (/app/*)
 * 3. Platform Developer Control Plane (/dev/*)
 *
 * Governance Rule:
 * Do not introduce ad-hoc colors, font families, border radii, or custom navbars
 * outside these tokens and the shared components in `src/components/ui/DormexUI.tsx`.
 */

export const DORMEX_TOKENS = {
  typography: {
    editorialDisplay: 'font-serif tracking-[-0.02em] text-balance',
    appHeading: 'font-display font-semibold tracking-[-0.015em] text-balance',
    body: 'font-sans text-sm leading-relaxed',
    meta: 'text-xs text-slate-600 dark:text-slate-400',
    data: 'font-mono tabular-nums',
  },
  dimensions: {
    publicTopBarHeight: 'h-16',
    appTopBarHeight: 'h-14',
    sidebarWidth: 'w-64',
    maxPublicWidth: 'max-w-[1360px]',
    maxAppWidth: 'max-w-[1440px]',
  },
  radii: {
    control: 'rounded-md',
    surface: 'rounded-lg',
    none: 'rounded-none',
  },
  surfaces: {
    editorialCanvas: 'bg-[#FBF9F5] dark:bg-[#0B1120] text-stone-900 dark:text-stone-100',
    appCanvas: 'bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100',
    panel: 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg',
    subduedPanel: 'bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 rounded-lg',
    divider: 'border-slate-200 dark:border-slate-800',
  },
  buttons: {
    primary:
      'inline-flex items-center justify-center gap-1.5 rounded-md px-3.5 py-2 text-xs font-semibold bg-slate-900 text-white hover:bg-slate-800 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-100 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer transition-colors',
    accent:
      'inline-flex items-center justify-center gap-1.5 rounded-md px-3.5 py-2 text-xs font-semibold bg-[#1E3A8A] text-white hover:bg-[#172D6B] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer transition-colors',
    secondary:
      'inline-flex items-center justify-center gap-1.5 rounded-md px-3.5 py-2 text-xs font-medium border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer transition-colors',
    ghost:
      'inline-flex items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-950 dark:hover:text-white disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer transition-colors',
    danger:
      'inline-flex items-center justify-center gap-1.5 rounded-md px-3.5 py-2 text-xs font-semibold bg-red-600 text-white hover:bg-red-700 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer transition-colors',
  },
  inputs: {
    base: 'w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-60',
    compact:
      'rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400',
  },
} as const;

export type SemanticTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export const STATUS_TONE_CLASSES: Record<SemanticTone, string> = {
  neutral: 'text-slate-700 dark:text-slate-300',
  info: 'text-blue-700 dark:text-blue-300',
  success: 'text-emerald-700 dark:text-emerald-400',
  warning: 'text-amber-700 dark:text-amber-400',
  danger: 'text-red-700 dark:text-red-400',
};
