/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Self-Service Platform Identity & Defaults Editor (/dev/configuration).
 * Persists validated configuration strictly to Firestore `platform/identity`
 * with optimistic version checks and mandatory audit reasons.
 * Never exposes or modifies environment secrets or Platform Owner locks.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, RotateCcw, Save } from 'lucide-react';

interface PlatformIdentitySettingsCardProps {
  csrfToken: string;
  onNotify: (type: 'ok' | 'err', text: string) => void;
}

interface IdentityConfigValues {
  productName: string;
  productTagline: string;
  logoMonogram: string;
  supportEmail: string;
  brandAccentHex: string;
  defaultPageSize: number;
  defaultPrioritySharePct: number;
  version: number;
  updatedAt: string | null;
  updatedByEmail: string | null;
}

async function parseJsonSafe(res: Response): Promise<Record<string, any> | null> {
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (!ct.includes('application/json')) return null;
  try {
    return (await res.json()) as Record<string, any>;
  } catch {
    return null;
  }
}

export const PlatformIdentitySettingsCard: React.FC<PlatformIdentitySettingsCardProps> = ({
  csrfToken,
  onNotify,
}) => {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [defaults, setDefaults] = useState<Partial<IdentityConfigValues> | null>(null);
  const [form, setForm] = useState<IdentityConfigValues>({
    productName: 'DORMEX',
    productTagline: 'Multi-Tenant Institutional Accommodation & Operations Platform',
    logoMonogram: 'DX',
    supportEmail: 'support@dormex.local',
    brandAccentHex: '#0F4C81',
    defaultPageSize: 25,
    defaultPrioritySharePct: 25,
    version: 1,
    updatedAt: null,
    updatedByEmail: null,
  });
  const [reason, setReason] = useState('');

  const loadConfig = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/v1/developer/control-plane/platform-identity', {
        credentials: 'include',
      });
      const data = await parseJsonSafe(res);
      if (!res.ok || !data?.ok || !data.platformIdentity) {
        onNotify(
          'err',
          data?.error?.message || `Unable to load platform identity settings (HTTP ${res.status}).`
        );
        return;
      }
      const p = data.platformIdentity;
      setForm({
        productName: String(p.productName || 'DORMEX'),
        productTagline: String(p.productTagline || ''),
        logoMonogram: String(p.logoMonogram || 'DX'),
        supportEmail: String(p.supportEmail || ''),
        brandAccentHex: String(p.brandAccentHex || '#0F4C81'),
        defaultPageSize: Number(p.defaultPageSize || 25),
        defaultPrioritySharePct: Number(p.defaultPrioritySharePct || 25),
        version: Number(p.version || 1),
        updatedAt: typeof p.updatedAt === 'string' ? p.updatedAt : null,
        updatedByEmail: typeof p.updatedByEmail === 'string' ? p.updatedByEmail : null,
      });
      if (data.defaults && typeof data.defaults === 'object') {
        setDefaults(data.defaults);
      }
    } catch (err) {
      onNotify(
        'err',
        err instanceof Error ? err.message : 'Network failure loading platform configuration.'
      );
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (reason.trim().length < 5) {
      onNotify('err', 'Enter a short audit reason (at least 5 characters) before saving.');
      return;
    }
    setSaving(true);
    try {
      const res = await fetch('/api/v1/developer/control-plane/platform-identity', {
        method: 'PATCH',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({
          productName: form.productName.trim(),
          productTagline: form.productTagline.trim(),
          logoMonogram: form.logoMonogram.trim().toUpperCase(),
          supportEmail: form.supportEmail.trim().toLowerCase(),
          brandAccentHex: form.brandAccentHex.trim().toUpperCase(),
          defaultPageSize: Number(form.defaultPageSize),
          defaultPrioritySharePct: Number(form.defaultPrioritySharePct),
          expectedVersion: form.version,
          reason: reason.trim(),
        }),
      });
      const data = await parseJsonSafe(res);
      if (!res.ok || !data?.ok) {
        onNotify(
          'err',
          data?.error?.message || `Failed to save platform settings (HTTP ${res.status}).`
        );
        return;
      }
      const p = data.platformIdentity;
      setForm((prev) => ({
        ...prev,
        productName: String(p.productName || prev.productName),
        productTagline: String(p.productTagline || prev.productTagline),
        logoMonogram: String(p.logoMonogram || prev.logoMonogram),
        supportEmail: String(p.supportEmail || prev.supportEmail),
        brandAccentHex: String(p.brandAccentHex || prev.brandAccentHex),
        defaultPageSize: Number(p.defaultPageSize ?? prev.defaultPageSize),
        defaultPrioritySharePct: Number(p.defaultPrioritySharePct ?? prev.defaultPrioritySharePct),
        version: Number(p.version ?? prev.version + 1),
        updatedAt: typeof p.updatedAt === 'string' ? p.updatedAt : prev.updatedAt,
        updatedByEmail: typeof p.updatedByEmail === 'string' ? p.updatedByEmail : prev.updatedByEmail,
      }));
      setReason('');
      onNotify('ok', `Saved platform identity v${p.version}. Changes apply immediately on refresh.`);
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'Network error saving configuration.');
    } finally {
      setSaving(false);
    }
  };

  const resetToDefaults = () => {
    if (!defaults) return;
    setForm((prev) => ({
      ...prev,
      productName: String(defaults.productName || 'DORMEX'),
      productTagline: String(defaults.productTagline || prev.productTagline),
      logoMonogram: String(defaults.logoMonogram || 'DX'),
      supportEmail: String(defaults.supportEmail || 'support@dormex.local'),
      brandAccentHex: String(defaults.brandAccentHex || '#0F4C81'),
      defaultPageSize: Number(defaults.defaultPageSize || 25),
      defaultPrioritySharePct: Number(defaults.defaultPrioritySharePct || 25),
    }));
  };

  return (
    <form
      onSubmit={handleSave}
      className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-6 space-y-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div className="space-y-1">
          <div className="font-mono text-[10px] uppercase tracking-wider text-blue-700 dark:text-blue-400">
            Self-Service · Applies Immediately · Zero Redeploy · v{form.version}
          </div>
          <h3 className="font-display text-base font-bold text-slate-950 dark:text-white">
            Platform Identity &amp; Global Defaults
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-2xl">
            Updates public platform display settings and safe global defaults in Firestore (<code>platform/identity</code>).
            Only the Platform Owner or staff holding <code>platform:configure_identity</code> can save changes.
            Internal technical IDs (<code>platform_core_accomm_v1</code>) and existing tenant records are never altered.
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => void loadConfig()}
            disabled={loading}
            className="px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 inline-flex items-center gap-1 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Reload</span>
          </button>
          {defaults && (
            <button
              type="button"
              onClick={resetToDefaults}
              className="px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 inline-flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Load defaults</span>
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
        <label className="block space-y-1">
          <span className="font-mono uppercase text-[10px] text-slate-500">Product Name (2–60 chars)</span>
          <input
            type="text"
            required
            value={form.productName}
            onChange={(e) => setForm((f) => ({ ...f, productName: e.target.value }))}
            className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-transparent"
          />
          <span className="block text-[11px] text-slate-500">Shown on the public landing page, header, and login screen.</span>
        </label>

        <label className="block space-y-1">
          <span className="font-mono uppercase text-[10px] text-slate-500">Logo Monogram (1–4 chars)</span>
          <input
            type="text"
            required
            maxLength={4}
            value={form.logoMonogram}
            onChange={(e) => setForm((f) => ({ ...f, logoMonogram: e.target.value.toUpperCase() }))}
            className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-transparent font-mono"
          />
          <span className="block text-[11px] text-slate-500">Compact mark displayed when no custom image logo is used.</span>
        </label>

        <label className="block space-y-1 md:col-span-2">
          <span className="font-mono uppercase text-[10px] text-slate-500">Product Tagline (4–180 chars)</span>
          <input
            type="text"
            required
            value={form.productTagline}
            onChange={(e) => setForm((f) => ({ ...f, productTagline: e.target.value }))}
            className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-transparent"
          />
          <span className="block text-[11px] text-slate-500">Short subtitle explaining the platform to new visitors.</span>
        </label>

        <label className="block space-y-1">
          <span className="font-mono uppercase text-[10px] text-slate-500">Support Email</span>
          <input
            type="email"
            required
            value={form.supportEmail}
            onChange={(e) => setForm((f) => ({ ...f, supportEmail: e.target.value }))}
            className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-transparent font-mono"
          />
          <span className="block text-[11px] text-slate-500">Public contact address displayed in help &amp; escalation views.</span>
        </label>

        <label className="block space-y-1">
          <span className="font-mono uppercase text-[10px] text-slate-500">Accent Color (Hex)</span>
          <input
            type="text"
            required
            pattern="^#[0-9A-Fa-f]{6}$"
            value={form.brandAccentHex}
            onChange={(e) => setForm((f) => ({ ...f, brandAccentHex: e.target.value }))}
            className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-transparent font-mono"
          />
          <span className="block text-[11px] text-slate-500">Default platform accent hex (e.g. #0F4C81). Does not override tenant colors.</span>
        </label>

        <label className="block space-y-1">
          <span className="font-mono uppercase text-[10px] text-slate-500">Default Page Size (10–100)</span>
          <input
            type="number"
            min={10}
            max={100}
            required
            value={form.defaultPageSize}
            onChange={(e) => setForm((f) => ({ ...f, defaultPageSize: Number(e.target.value) }))}
            className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-transparent font-mono"
          />
          <span className="block text-[11px] text-slate-500">Default rows per page for new directory views (default 25).</span>
        </label>

        <label className="block space-y-1">
          <span className="font-mono uppercase text-[10px] text-slate-500">Default Priority Quota Share % (5–50)</span>
          <input
            type="number"
            min={5}
            max={50}
            required
            value={form.defaultPrioritySharePct}
            onChange={(e) => setForm((f) => ({ ...f, defaultPrioritySharePct: Number(e.target.value) }))}
            className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-transparent font-mono"
          />
          <span className="block text-[11px] text-slate-500">Default protected share for new allocation cycles (default 25% → 5 of 20). Does not modify existing cycles.</span>
        </label>
      </div>

      <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3 text-xs">
        <label className="block space-y-1">
          <span className="font-mono uppercase text-[10px] text-slate-500">Audit Reason * (recorded permanently)</span>
          <input
            type="text"
            required
            minLength={5}
            placeholder="e.g. Updated support email and public tagline for autumn onboarding"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-transparent"
          />
        </label>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-[11px] text-slate-500 font-mono">
            {form.updatedAt
              ? `Last updated ${new Date(form.updatedAt).toLocaleString()} by ${form.updatedByEmail || 'Platform Staff'}`
              : 'Using built-in platform defaults (no override saved yet).'}
          </div>
          <button
            type="submit"
            disabled={saving || loading}
            className="px-4 py-2 bg-slate-950 hover:bg-slate-800 dark:bg-white dark:text-slate-950 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{saving ? 'Saving...' : 'Save Platform Configuration'}</span>
          </button>
        </div>
      </div>
    </form>
  );
};
