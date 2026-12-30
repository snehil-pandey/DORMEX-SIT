/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Authoritative Shared UI & Navigation Component Library for DORMEX.
 *
 * Composes all three platform experiences from one coherent visual language
 * without flattening the editorial public site into a generic admin template:
 * - PublicTopBar: Strict 3-zone top bar for public platform & institution websites.
 * - AppShell: Unified responsive workspace frame for Authenticated Institutional App
 *   and Platform Developer Control Plane (stable 256px sidebar, collapsible nav groups,
 *   mobile drawer, breadcrumbs, and Ctrl+K command navigation).
 * - Shared primitives: PageHeader, Breadcrumbs, SegmentedTabs, StatusLabel, DataTable,
 *   FormField, SectionAccordion, Drawer, ActionMenu, EmptyState, ErrorState,
 *   PermissionDeniedState, LoadingSkeleton.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Command,
  Info,
  Menu,
  MoreHorizontal,
  Search,
  ShieldAlert,
  X,
} from 'lucide-react';
import {
  DORMEX_TOKENS,
  SemanticTone,
  STATUS_TONE_CLASSES,
} from '../../design-system/tokens';

// ============================================================================
// 1. PUBLIC TOP BAR (Strict 3-Zone Contract + Mobile Drawer)
// ============================================================================

export interface PublicNavLink {
  label: string;
  path: string;
  active?: boolean;
}

export interface PublicTopBarProps {
  brandName: string;
  brandPath?: string;
  navLinks: PublicNavLink[];
  primaryActionLabel: string;
  onPrimaryAction: () => void;
  onNavigate: (path: string) => void;
  accentColorHex?: string;
}

export const PublicTopBar: React.FC<PublicTopBarProps> = ({
  brandName,
  brandPath = '/',
  navLinks,
  primaryActionLabel,
  onPrimaryAction,
  onNavigate,
  accentColorHex,
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileMenuOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileMenuOpen]);

  return (
    <header className="sticky top-0 z-30 border-b border-stone-200 dark:border-slate-800 bg-[#FBF9F5]/95 dark:bg-[#0B1120]/95 backdrop-blur-sm">
      <div className="max-w-[1360px] mx-auto px-4 sm:px-6 lg:px-10 h-16 flex items-center justify-between gap-3 sm:gap-6">
        {/* Zone 1: Single-element Brand Wordmark */}
        <button
          type="button"
          onClick={() => onNavigate(brandPath)}
          className="font-serif text-lg sm:text-xl font-medium tracking-tight text-stone-950 dark:text-white whitespace-nowrap truncate min-w-0 max-w-[165px] sm:max-w-[300px] lg:max-w-none cursor-pointer py-1.5"
        >
          {brandName}
        </button>

        {/* Zone 2: Clean Single-Line Nav Links (Shown at lg+ so 768px tablets never clip) */}
        <nav
          aria-label="Primary navigation"
          className="hidden lg:flex items-center gap-6 text-sm font-medium text-stone-600 dark:text-stone-300"
        >
          {navLinks.map((link) => (
            <button
              key={link.path}
              type="button"
              onClick={() => onNavigate(link.path)}
              aria-current={link.active ? 'page' : undefined}
              className={`relative py-2 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                link.active
                  ? 'text-stone-950 dark:text-white font-semibold after:absolute after:left-0 after:right-0 after:-bottom-[17px] after:h-[2px] after:bg-[#1E3A8A] dark:after:bg-blue-400'
                  : 'hover:text-stone-950 dark:hover:text-white'
              }`}
            >
              {link.label}
            </button>
          ))}
        </nav>

        {/* Zone 3: Single Primary Action (+ Mobile Menu Toggle on small & tablet viewports) */}
        <div className="flex items-center gap-2 shrink-0 min-w-0">
          <button
            type="button"
            onClick={onPrimaryAction}
            style={accentColorHex ? { backgroundColor: accentColorHex } : undefined}
            className="px-3 sm:px-4 py-2 rounded-md bg-[#1E3A8A] hover:bg-[#172D6B] text-white text-xs sm:text-sm font-medium whitespace-nowrap truncate max-w-[148px] sm:max-w-none cursor-pointer"
            title={primaryActionLabel}
          >
            {primaryActionLabel}
          </button>

          <button
            type="button"
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            aria-label={mobileMenuOpen ? 'Close menu' : 'Open navigation menu'}
            aria-expanded={mobileMenuOpen}
            className="lg:hidden inline-flex items-center justify-center h-10 w-10 rounded-md border border-stone-300 dark:border-slate-700 text-stone-700 dark:text-stone-200 shrink-0 cursor-pointer"
          >
            {mobileMenuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {/* Responsive Mobile & Tablet Navigation Panel */}
      {mobileMenuOpen && (
        <div className="lg:hidden border-t border-stone-200 dark:border-slate-800 bg-[#FBF9F5] dark:bg-[#0B1120] px-5 py-4 space-y-1">
          {navLinks.map((link) => (
            <button
              key={link.path}
              type="button"
              onClick={() => {
                setMobileMenuOpen(false);
                onNavigate(link.path);
              }}
              aria-current={link.active ? 'page' : undefined}
              className={`w-full text-left px-3 py-2.5 rounded-md text-sm font-medium cursor-pointer ${
                link.active
                  ? 'bg-stone-200/70 dark:bg-slate-800 text-stone-950 dark:text-white font-semibold'
                  : 'text-stone-700 dark:text-stone-300 hover:bg-stone-200/40 dark:hover:bg-slate-800/60'
              }`}
            >
              {link.label}
            </button>
          ))}
        </div>
      )}
    </header>
  );
};

// ============================================================================
// 2. BREADCRUMBS
// ============================================================================

export interface BreadcrumbItem {
  label: string;
  path?: string;
}

export const Breadcrumbs: React.FC<{
  items: BreadcrumbItem[];
  onNavigate?: (path: string) => void;
}> = ({ items, onNavigate }) => {
  const visibleItems = items.filter((item) => item && typeof item.label === 'string' && item.label.trim().length > 0);
  if (!visibleItems.length) return null;
  return (
    <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 min-w-0 overflow-hidden">
      {visibleItems.map((item, idx) => {
        const isLast = idx === visibleItems.length - 1;
        return (
          <React.Fragment key={`${item.label}-${idx}`}>
            {idx > 0 && (
              <ChevronRight className="h-3.5 w-3.5 text-slate-400 shrink-0 hidden sm:inline" aria-hidden="true" />
            )}
            {item.path && !isLast && onNavigate ? (
              <button
                type="button"
                onClick={() => onNavigate(item.path!)}
                className="hidden sm:inline hover:text-slate-900 dark:hover:text-white truncate whitespace-nowrap cursor-pointer"
              >
                {item.label}
              </button>
            ) : (
              <span
                aria-current={isLast ? 'page' : undefined}
                className={`truncate whitespace-nowrap ${
                  isLast ? 'font-semibold text-slate-900 dark:text-white' : 'hidden sm:inline'
                }`}
              >
                {item.label}
              </span>
            )}
          </React.Fragment>
        );
      })}
    </nav>
  );
};

// ============================================================================
// 3. UNIFIED WORKSPACE SHELL (Institutional App & Developer Control Plane)
// ============================================================================

export interface AppNavItem {
  id: string;
  label: string;
  path: string;
  icon: React.ReactNode;
  active?: boolean;
  keywords?: string[];
  onSelect?: () => void;
}

export interface AppNavGroup {
  id: string;
  label: string;
  collapsible?: boolean;
  defaultCollapsed?: boolean;
  items: AppNavItem[];
}

export interface AppShellProps {
  brandLogoText: string;
  brandTitle: string;
  brandSubtitle: string;
  brandAccentHex?: string;
  identityCard: React.ReactNode;
  navGroups: AppNavGroup[];
  sidebarFooter?: React.ReactNode;
  breadcrumbs: BreadcrumbItem[];
  topBarActions?: React.ReactNode;
  onNavigate: (path: string) => void;
  maxWidthClass?: string;
  children: React.ReactNode;
}

export const AppShell: React.FC<AppShellProps> = ({
  brandLogoText,
  brandTitle,
  brandSubtitle,
  brandAccentHex,
  identityCard,
  navGroups,
  sidebarFooter,
  breadcrumbs,
  topBarActions,
  onNavigate,
  maxWidthClass = 'max-w-[1440px]',
  children,
}) => {
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [commandQuery, setCommandQuery] = useState('');
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {};
    for (const g of navGroups) {
      if (g.defaultCollapsed) initial[g.id] = true;
    }
    return initial;
  });

  const allNavItems = useMemo(
    () => navGroups.flatMap((g) => g.items.map((item) => ({ ...item, groupLabel: g.label }))),
    [navGroups]
  );

  const filteredCommands = useMemo(() => {
    const q = commandQuery.trim().toLowerCase();
    if (!q) return allNavItems;
    return allNavItems.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.groupLabel.toLowerCase().includes(q) ||
        item.path.toLowerCase().includes(q) ||
        (item.keywords || []).some((k) => k.toLowerCase().includes(q))
    );
  }, [allNavItems, commandQuery]);

  // Global keyboard shortcut: Cmd/Ctrl + K for quick navigation, Escape to close drawers
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen((prev) => !prev);
        setCommandQuery('');
      } else if (e.key === 'Escape') {
        setCommandOpen(false);
        setMobileDrawerOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const triggerNavItem = (item: AppNavItem) => {
    setMobileDrawerOpen(false);
    setCommandOpen(false);
    if (item.onSelect) {
      item.onSelect();
    } else {
      onNavigate(item.path);
    }
  };

  const renderSidebarBody = () => (
    <div className="flex flex-col h-full justify-between p-4">
      <div className="space-y-4">
        {/* Workspace Identity Header */}
        <div className="flex items-center gap-2.5 pb-3.5 border-b border-slate-200 dark:border-slate-800">
          <div
            className="h-8 w-8 rounded-md flex items-center justify-center text-xs font-bold font-mono text-white shrink-0"
            style={{ backgroundColor: brandAccentHex || '#1E3A8A' }}
          >
            {brandLogoText}
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold font-display text-slate-900 dark:text-white truncate">
              {brandTitle}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              {brandSubtitle}
            </div>
          </div>
        </div>

        {/* Authenticated User Context */}
        {identityCard}

        {/* Grouped, Collapsible Navigation */}
        <nav aria-label="Workspace navigation" className="space-y-4">
          {navGroups.map((group) => {
            const isCollapsed = Boolean(collapsedGroups[group.id]);
            return (
              <div key={group.id} className="space-y-1">
                {group.collapsible ? (
                  <button
                    type="button"
                    onClick={() =>
                      setCollapsedGroups((prev) => ({ ...prev, [group.id]: !prev[group.id] }))
                    }
                    aria-expanded={!isCollapsed}
                    className="w-full flex items-center justify-between px-2 py-1 text-[11px] font-semibold text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                  >
                    <span className="truncate">{group.label}</span>
                    {isCollapsed ? (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                    )}
                  </button>
                ) : (
                  <div className="px-2 py-1 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    {group.label}
                  </div>
                )}

                {!isCollapsed && (
                  <div className="space-y-0.5">
                    {group.items.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => triggerNavItem(item)}
                        aria-current={item.active ? 'page' : undefined}
                        className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-md text-xs font-medium text-left cursor-pointer transition-colors ${
                          item.active
                            ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-950 font-semibold'
                            : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-950 dark:hover:text-white'
                        }`}
                      >
                        <span className="shrink-0 opacity-90">{item.icon}</span>
                        <span className="truncate">{item.label}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </nav>
      </div>

      {sidebarFooter && (
        <div className="mt-6 pt-3 border-t border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400">
          {sidebarFooter}
        </div>
      )}
    </div>
  );

  return (
    <div className="min-h-screen flex bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Stable Desktop Sidebar (Fixed 256px width) */}
      <aside className="hidden lg:block w-64 shrink-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 sticky top-0 h-screen overflow-y-auto">
        {renderSidebarBody()}
      </aside>

      {/* Mobile / Tablet Slide-Over Navigation Drawer */}
      {mobileDrawerOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-slate-950/50 backdrop-blur-[1px]"
            onClick={() => setMobileDrawerOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-72 max-w-[85vw] bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 h-full overflow-y-auto shadow-xl">
            <div className="flex items-center justify-end px-4 pt-3">
              <button
                type="button"
                onClick={() => setMobileDrawerOpen(false)}
                aria-label="Close navigation drawer"
                className="p-2 rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {renderSidebarBody()}
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 max-w-full overflow-x-clip">
        {/* Stable 56px Top Bar */}
        <header className="sticky top-0 z-20 h-14 px-4 sm:px-6 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileDrawerOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden inline-flex items-center justify-center h-9 w-9 rounded-md border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0 cursor-pointer"
            >
              <Menu className="h-4 w-4" />
            </button>
            <Breadcrumbs items={breadcrumbs} onNavigate={onNavigate} />
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                setCommandOpen(true);
                setCommandQuery('');
              }}
              aria-label="Quick jump navigation"
              className="hidden sm:inline-flex items-center gap-2 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:border-slate-300 dark:hover:border-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Search className="h-3.5 w-3.5" />
              <span>Quick jump</span>
              <kbd className="font-mono text-[10px] text-slate-400 pl-1">Ctrl K</kbd>
            </button>
            {topBarActions}
          </div>
        </header>

        {/* Scrollable Primary Viewport */}
        <main className={`flex-1 w-full ${maxWidthClass} mx-auto px-4 sm:px-6 py-6 min-w-0`}>
          {children}
        </main>
      </div>

      {/* Command Palette Overlay */}
      {commandOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Quick navigation"
          className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] px-4"
        >
          <div
            className="fixed inset-0 bg-slate-950/50 backdrop-blur-[1px]"
            onClick={() => setCommandOpen(false)}
            aria-hidden="true"
          />
          <div className="relative z-10 w-full max-w-lg rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
            <div className="flex items-center gap-2.5 px-4 py-3 border-b border-slate-200 dark:border-slate-800">
              <Command className="h-4 w-4 text-slate-400 shrink-0" />
              <input
                type="text"
                autoFocus
                value={commandQuery}
                onChange={(e) => setCommandQuery(e.target.value)}
                placeholder="Jump to workspace section..."
                className="flex-1 bg-transparent text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setCommandOpen(false)}
                className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white px-1.5 py-0.5 cursor-pointer"
              >
                Esc
              </button>
            </div>
            <div className="max-h-72 overflow-y-auto p-2 space-y-0.5">
              {filteredCommands.length === 0 ? (
                <div className="px-3 py-6 text-center text-xs text-slate-500">
                  No matching authorized destinations.
                </div>
              ) : (
                filteredCommands.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => triggerNavItem(item)}
                    className="w-full flex items-center justify-between gap-3 px-3 py-2 rounded-md text-left text-xs hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <span className="text-slate-500 shrink-0">{item.icon}</span>
                      <span className="font-medium text-slate-900 dark:text-white truncate">
                        {item.label}
                      </span>
                    </span>
                    <span className="text-[11px] text-slate-400 shrink-0">{item.groupLabel}</span>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

// ============================================================================
// 4. PAGE HEADER
// ============================================================================

export const PageHeader: React.FC<{
  title: string;
  description?: string;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
}> = ({ title, description, meta, actions }) => (
  <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-slate-200 dark:border-slate-800">
    <div className="space-y-1 min-w-0">
      {meta && (
        <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center flex-wrap gap-2">
          {meta}
        </div>
      )}
      <h1 className="font-display text-xl sm:text-2xl font-semibold text-slate-900 dark:text-white tracking-tight">
        {title}
      </h1>
      {description && (
        <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 max-w-3xl leading-relaxed">
          {description}
        </p>
      )}
    </div>
    {actions && <div className="flex items-center gap-2 flex-wrap shrink-0">{actions}</div>}
  </div>
);

// ============================================================================
// 5. SEGMENTED TABS (Accessible Keyboard Tablist)
// ============================================================================

export interface TabOption<T extends string = string> {
  id: T;
  label: string;
  count?: number;
  icon?: React.ReactNode;
}

export function SegmentedTabs<T extends string>({
  tabs,
  activeId,
  onChange,
  ariaLabel = 'Section navigation',
}: {
  tabs: TabOption<T>[];
  activeId: T;
  onChange: (id: T) => void;
  ariaLabel?: string;
}) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-x-auto max-w-full"
    >
      {tabs.map((tab, idx) => {
        const active = tab.id === activeId;
        return (
          <button
            key={tab.id}
            role="tab"
            type="button"
            aria-selected={active}
            onClick={() => onChange(tab.id)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight') {
                e.preventDefault();
                onChange(tabs[(idx + 1) % tabs.length].id);
              } else if (e.key === 'ArrowLeft') {
                e.preventDefault();
                onChange(tabs[(idx - 1 + tabs.length) % tabs.length].id);
              }
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
              active
                ? 'bg-white dark:bg-slate-800 text-slate-950 dark:text-white shadow-xs font-semibold'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-950 dark:hover:text-white'
            }`}
          >
            {tab.icon && <span className="shrink-0">{tab.icon}</span>}
            <span>{tab.label}</span>
            {typeof tab.count === 'number' && (
              <span className="font-mono text-[11px] opacity-70 tabular-nums">{tab.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

// ============================================================================
// 6. SEMANTIC STATUS LABEL (Zero Pill Discipline + Explicit Icon/Text)
// ============================================================================

export const StatusLabel: React.FC<{
  tone?: SemanticTone;
  label: string;
  showIcon?: boolean;
}> = ({ tone = 'neutral', label, showIcon = true }) => {
  const icon =
    tone === 'success' ? (
      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
    ) : tone === 'danger' ? (
      <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
    ) : tone === 'warning' ? (
      <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
    ) : (
      <Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
    );

  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${STATUS_TONE_CLASSES[tone]}`}>
      {showIcon && icon}
      <span>{label}</span>
    </span>
  );
};

// ============================================================================
// 7. SHARED DATA TABLE (Responsive, Tabular Numerals, Empty/Loading States)
// ============================================================================

export interface DataTableColumn<T> {
  key: string;
  header: string;
  align?: 'left' | 'right';
  numeric?: boolean;
  render: (row: T) => React.ReactNode;
}

export function DataTable<T extends { id?: string }>({
  columns,
  rows,
  rowKey,
  selectedId,
  onRowClick,
  loading = false,
  emptyTitle = 'No records available',
  emptyDescription = 'Records will appear here once authorized entries are created.',
  emptyAction,
}: {
  columns: DataTableColumn<T>[];
  rows: T[];
  rowKey?: (row: T, index: number) => string;
  selectedId?: string | null;
  onRowClick?: (row: T) => void;
  loading?: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyAction?: React.ReactNode;
}) {
  if (loading) {
    return <LoadingSkeleton rows={4} />;
  }
  if (rows.length === 0) {
    return <EmptyState title={emptyTitle} description={emptyDescription} action={emptyAction} />;
  }
  return (
    <div className="w-full overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
      <table className="w-full border-collapse text-left text-xs">
        <thead>
          <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/70">
            {columns.map((col) => (
              <th
                key={col.key}
                className={`px-3.5 py-2.5 font-semibold text-slate-600 dark:text-slate-300 whitespace-nowrap ${
                  col.align === 'right' || col.numeric ? 'text-right' : 'text-left'
                }`}
              >
                {col.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
          {rows.map((row, idx) => {
            const key = rowKey ? rowKey(row, idx) : row.id || String(idx);
            const isSelected = Boolean(selectedId && row.id === selectedId);
            return (
              <tr
                key={key}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
                className={`${
                  onRowClick ? 'cursor-pointer' : ''
                } transition-colors ${
                  isSelected
                    ? 'bg-blue-50/70 dark:bg-blue-950/30'
                    : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                }`}
              >
                {columns.map((col) => (
                  <td
                    key={col.key}
                    className={`px-3.5 py-2.5 text-slate-800 dark:text-slate-200 ${
                      col.align === 'right' || col.numeric ? 'text-right font-mono tabular-nums' : ''
                    }`}
                  >
                    {col.render(row)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ============================================================================
// 8. FORM FIELD, PROGRESSIVE DISCLOSURE ACCORDION, DRAWER & ACTION MENU
// ============================================================================

export const FormField: React.FC<{
  label: string;
  htmlFor?: string;
  helperText?: string;
  error?: string | null;
  required?: boolean;
  children: React.ReactNode;
}> = ({ label, htmlFor, helperText, error, required, children }) => (
  <div className="space-y-1">
    <label
      htmlFor={htmlFor}
      className="block text-xs font-medium text-slate-700 dark:text-slate-300"
    >
      {label}
      {required && <span className="text-red-600 ml-0.5">*</span>}
    </label>
    {children}
    {helperText && !error && (
      <p className="text-[11px] text-slate-500 dark:text-slate-400">{helperText}</p>
    )}
    {error && (
      <p role="alert" className="text-[11px] text-red-600 dark:text-red-400">
        {error}
      </p>
    )}
  </div>
);

export const SectionAccordion: React.FC<{
  title: string;
  subtitle?: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}> = ({ title, subtitle, defaultOpen = false, children }) => {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="w-full flex items-center justify-between gap-4 px-4 py-3 text-left cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50 rounded-lg"
      >
        <div className="min-w-0">
          <div className="text-xs font-semibold text-slate-900 dark:text-white">{title}</div>
          {subtitle && (
            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">{subtitle}</div>
          )}
        </div>
        {open ? (
          <ChevronDown className="h-4 w-4 text-slate-400 shrink-0" />
        ) : (
          <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" />
        )}
      </button>
      {open && (
        <div className="px-4 pb-4 pt-2 border-t border-slate-100 dark:border-slate-800">
          {children}
        </div>
      )}
    </div>
  );
};

export const Drawer: React.FC<{
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: React.ReactNode;
}> = ({ open, onClose, title, description, children }) => {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div role="dialog" aria-modal="true" aria-label={title} className="fixed inset-0 z-50 flex justify-end">
      <div
        className="fixed inset-0 bg-slate-950/45 backdrop-blur-[1px]"
        onClick={onClose}
        aria-hidden="true"
      />
      <div className="relative z-10 w-full max-w-xl bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 h-full flex flex-col shadow-2xl">
        <div className="flex items-start justify-between gap-4 px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="min-w-0">
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
              {title}
            </h2>
            {description && (
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{description}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close panel"
            className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-5">{children}</div>
      </div>
    </div>
  );
};

export const ActionMenu: React.FC<{
  items: { label: string; onClick: () => void; danger?: boolean; disabled?: boolean }[];
  ariaLabel?: string;
}> = ({ items, ariaLabel = 'Contextual actions' }) => {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative inline-block">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={ariaLabel}
        aria-expanded={open}
        className="inline-flex items-center justify-center h-8 w-8 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
      >
        <MoreHorizontal className="h-4 w-4" />
      </button>
      {open && (
        <div
          role="menu"
          className="absolute right-0 mt-1 w-48 z-30 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-lg py-1"
        >
          {items.map((item) => (
            <button
              key={item.label}
              role="menuitem"
              type="button"
              disabled={item.disabled}
              onClick={() => {
                setOpen(false);
                item.onClick();
              }}
              className={`w-full text-left px-3 py-1.5 text-xs disabled:opacity-40 cursor-pointer ${
                item.danger
                  ? 'text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40'
                  : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

// ============================================================================
// 9. STANDARDIZED EMPTY, ERROR, LOADING & PERMISSION-DENIED STATES
// ============================================================================

export const EmptyState: React.FC<{
  title: string;
  description: string;
  action?: React.ReactNode;
}> = ({ title, description, action }) => (
  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-6 py-10 text-center space-y-2">
    <div className="text-sm font-semibold text-slate-900 dark:text-white">{title}</div>
    <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto leading-relaxed">
      {description}
    </p>
    {action && <div className="pt-2">{action}</div>}
  </div>
);

export const ErrorState: React.FC<{
  title?: string;
  message: string;
  onRetry?: () => void;
}> = ({ title = 'Unable to load records', message, onRetry }) => (
  <div
    role="alert"
    className="rounded-lg border border-red-200 dark:border-red-900/70 bg-red-50/70 dark:bg-red-950/30 p-4 flex items-start justify-between gap-4 text-xs"
  >
    <div className="flex items-start gap-2.5">
      <AlertCircle className="h-4 w-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
      <div className="space-y-0.5">
        <div className="font-semibold text-red-900 dark:text-red-200">{title}</div>
        <p className="text-red-800 dark:text-red-300 leading-relaxed">{message}</p>
      </div>
    </div>
    {onRetry && (
      <button type="button" onClick={onRetry} className={DORMEX_TOKENS.buttons.secondary}>
        Retry
      </button>
    )}
  </div>
);

export const PermissionDeniedState: React.FC<{
  title: string;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
}> = ({ title, message, actionLabel, onAction }) => (
  <div className="rounded-lg border border-red-200 dark:border-red-900 bg-white dark:bg-slate-900 p-6 max-w-lg mx-auto space-y-3">
    <StatusLabel tone="danger" label="403 · Authorization Required" />
    <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">{title}</h2>
    <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">{message}</p>
    {actionLabel && onAction && (
      <button type="button" onClick={onAction} className={DORMEX_TOKENS.buttons.primary}>
        {actionLabel}
      </button>
    )}
  </div>
);

export const LoadingSkeleton: React.FC<{ rows?: number }> = ({ rows = 3 }) => (
  <div
    aria-busy="true"
    aria-label="Loading records"
    className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800"
  >
    {Array.from({ length: rows }).map((_, i) => (
      <div key={i} className="px-4 py-3.5 flex items-center justify-between gap-4">
        <div className="h-3.5 w-1/3 rounded bg-slate-200/80 dark:bg-slate-800 animate-pulse" />
        <div className="h-3.5 w-1/5 rounded bg-slate-200/60 dark:bg-slate-800/70 animate-pulse" />
        <div className="h-3.5 w-16 rounded bg-slate-200/60 dark:bg-slate-800/70 animate-pulse" />
      </div>
    ))}
  </div>
);
