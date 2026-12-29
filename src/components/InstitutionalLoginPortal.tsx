/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Strict Institutional Login Portal (/login and /<slug>/login).
 *
 * Enforces:
 * - Zero exposed account rosters or public credential provisioning shortcuts.
 * - Resolves safe public institution branding via GET /api/v1/public/institutions/:slug.
 * - Submits institutional identifier (email or registration number) + password to POST /api/v1/auth/login.
 * - Redirects authenticated users to their server-determined institutional workspace (/<slug>/student, /<slug>/staff, or /<slug>/admin).
 */

import React, { useEffect, useState } from 'react';
import {
  AuthenticatedSessionInfo,
  PlatformIdentityConfig,
  PlatformStateSnapshot,
} from '../domain/types';
import { AlertCircle, ArrowLeft, Building2, HelpCircle, KeyRound, Lock } from 'lucide-react';
import { normalizeApiFailure, safeParseApiResponse } from '../lib/apiClient';
import { ErrorInput } from '../help/errorCatalog';
import { ErrorExplanationCard } from './help/ErrorExplanationCard';
import { InstitutionPortalGuide } from './help/PortalQuickGuide';

interface PublicInstitutionBranding {
  tenantId: string;
  slug: string;
  institutionName: string;
  systemDisplayName: string;
  institutionLogoText: string;
  lifecycleState: string;
  loginPageSubtitle: string;
  accentColorHex: string;
}

interface InstitutionalLoginPortalProps {
  platformIdentity: PlatformIdentityConfig;
  initialSlug?: string;
  onLoginSuccess: (
    auth: AuthenticatedSessionInfo,
    scopedState: PlatformStateSnapshot,
    redirectPath: string
  ) => void;
  onNavigate: (path: string) => void;
}

export const InstitutionalLoginPortal: React.FC<InstitutionalLoginPortalProps> = ({
  platformIdentity,
  initialSlug = '',
  onLoginSuccess,
  onNavigate,
}) => {
  const [slugInput, setSlugInput] = useState<string>(initialSlug);
  const [institutionMeta, setInstitutionMeta] = useState<PublicInstitutionBranding | null>(null);
  const [slugLookupError, setSlugLookupError] = useState<ErrorInput | null>(null);
  const [loadingSlug, setLoadingSlug] = useState<boolean>(Boolean(initialSlug));

  const [identifier, setIdentifier] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [loginError, setLoginError] = useState<ErrorInput | null>(null);

  useEffect(() => {
    setSlugInput(initialSlug);
  }, [initialSlug]);

  useEffect(() => {
    const targetSlug = initialSlug.trim().toLowerCase();
    if (!targetSlug) {
      setInstitutionMeta(null);
      setSlugLookupError(null);
      setLoadingSlug(false);
      return;
    }

    let cancelled = false;
    setLoadingSlug(true);
    setSlugLookupError(null);
    fetch(`/api/v1/public/institutions/${encodeURIComponent(targetSlug)}`)
      .then(async (res) => {
        const parsed = await safeParseApiResponse<{
          ok?: boolean;
          institution?: PublicInstitutionBranding;
          error?: { code?: string; message?: string };
        }>(res);
        if (cancelled) return;
        if (parsed.ok && parsed.data?.ok && parsed.data.institution) {
          setInstitutionMeta(parsed.data.institution);
        } else {
          setInstitutionMeta(null);
          setSlugLookupError({
            message:
              parsed.errorMessage ||
              `No active institutional portal found for slug '${targetSlug}'.`,
            code: parsed.errorCode || 'INSTITUTION_NOT_FOUND',
            httpStatus: parsed.status,
            contentType: parsed.contentType,
            format: parsed.format,
            correlationId: parsed.correlationId,
            localRefId: parsed.localRefId,
            safeSnippet: parsed.safeSnippet,
            endpoint: `/api/v1/public/institutions/${targetSlug}`,
            institutionSlug: targetSlug,
          });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          const failure = normalizeApiFailure(err, `/api/v1/public/institutions/${targetSlug}`);
          setSlugLookupError({ ...failure, institutionSlug: targetSlug });
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingSlug(false);
      });

    return () => {
      cancelled = true;
    };
  }, [initialSlug]);

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);

    const cleanSlug = (institutionMeta?.slug || slugInput).trim().toLowerCase();
    if (!cleanSlug) {
      setLoginError({
        message: 'Enter your institution portal slug (e.g. sit) to sign in.',
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          institutionSlug: cleanSlug,
          identifier: identifier.trim(),
          password,
        }),
      });
      const parsed = await safeParseApiResponse<{
        ok?: boolean;
        auth?: any;
        state?: any;
        redirectPath?: string;
        error?: { code?: string; message?: string };
      }>(res);
      if (!parsed.ok || !parsed.data?.ok) {
        setLoginError({
          message:
            parsed.errorMessage ||
            'Invalid institutional identifier, institution slug, or password.',
          code: parsed.errorCode || 'INVALID_CREDENTIALS',
          httpStatus: parsed.status,
          contentType: parsed.contentType,
          format: parsed.format,
          correlationId: parsed.correlationId,
          localRefId: parsed.localRefId,
          safeSnippet: parsed.safeSnippet,
          endpoint: '/api/v1/auth/login',
          institutionSlug: cleanSlug,
        });
        return;
      }

      onLoginSuccess(
        parsed.data.auth,
        parsed.data.state,
        parsed.data.redirectPath || `/${parsed.data.auth.tenant.slug}/admin`
      );
    } catch (err) {
      setLoginError({
        ...normalizeApiFailure(err, '/api/v1/auth/login'),
        institutionSlug: cleanSlug,
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] dark:bg-[#020617] text-slate-900 dark:text-slate-100 flex flex-col">
      <header className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 px-6 h-14 flex items-center justify-between">
        <button
          type="button"
          onClick={() => onNavigate(institutionMeta ? `/i/${institutionMeta.slug}` : '/')}
          className="font-mono text-xs font-bold uppercase tracking-wider text-slate-950 dark:text-white cursor-pointer"
        >
          {institutionMeta ? institutionMeta.systemDisplayName : platformIdentity.productName}
        </button>

        <button
          type="button"
          onClick={() => onNavigate(institutionMeta ? `/i/${institutionMeta.slug}` : '/')}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>{institutionMeta ? `Return to ${institutionMeta.institutionName} Portal` : 'Return to Public Site'}</span>
        </button>
      </header>

      <main className="flex-1 flex items-center justify-center p-6">
        <div className="max-w-md w-full border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-8 space-y-6">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-wider text-blue-700 dark:text-blue-400 font-semibold">
              <Lock className="w-3.5 h-3.5" />
              <span>
                {institutionMeta ? `/i/${institutionMeta.slug}/login · Institutional Sign In` : 'Institutional Portal Sign In'}
              </span>
            </div>
            <h1 className="font-serif text-2xl text-slate-950 dark:text-white">
              {institutionMeta ? institutionMeta.institutionName : `Sign in to ${platformIdentity.productName}`}
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              {institutionMeta
                ? institutionMeta.loginPageSubtitle
                : 'Enter your assigned institution URL slug and institutional credentials. Your role and permissions are resolved strictly by the server.'}
            </p>
          </div>

          {loadingSlug && (
            <div className="text-xs font-mono text-slate-500">Resolving institutional portal...</div>
          )}

          {slugLookupError && (
            <ErrorExplanationCard
              error={slugLookupError}
              role="PUBLIC"
              institutionSlug={initialSlug || slugInput}
              onNavigate={onNavigate}
              compact
            />
          )}

          {loginError && (
            <div className="space-y-2">
              <div
                role="alert"
                className="p-3.5 border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-900 dark:text-rose-200 flex items-start gap-2.5"
              >
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <span>{loginError.message}</span>
              </div>
              <ErrorExplanationCard
                error={loginError}
                role="PUBLIC"
                institutionSlug={institutionMeta?.slug || slugInput}
                onNavigate={onNavigate}
                compact
              />
            </div>
          )}

          <form onSubmit={handleLoginSubmit} className="space-y-4">
            {!institutionMeta && (
              <div>
                <label
                  htmlFor="login-slug"
                  className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1"
                >
                  Institution Portal Slug *
                </label>
                <div className="flex items-center border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900">
                  <span className="px-2.5 text-xs font-mono text-slate-400 select-none">/</span>
                  <input
                    id="login-slug"
                    type="text"
                    required
                    value={slugInput}
                    onChange={(e) => setSlugInput(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
                    placeholder="e.g. sit"
                    className="flex-1 py-2 pr-3 text-sm font-mono bg-transparent focus:outline-none"
                  />
                </div>
              </div>
            )}

            <div>
              <label
                htmlFor="login-identifier"
                className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1"
              >
                Institutional Email or Registration Number *
              </label>
              <input
                id="login-identifier"
                type="text"
                required
                autoComplete="username"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder="chief.warden@institution.edu"
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 focus:outline-none focus:border-blue-600"
              />
            </div>

            <div>
              <label
                htmlFor="login-password"
                className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1"
              >
                Password *
              </label>
              <input
                id="login-password"
                type="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your institutional password"
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 focus:outline-none focus:border-blue-600"
              />
            </div>

            <button
              type="submit"
              disabled={
                submitting ||
                (institutionMeta !== null &&
                  institutionMeta.lifecycleState !== 'ACTIVE' &&
                  institutionMeta.lifecycleState !== 'ACTIVE_INSTITUTION' &&
                  institutionMeta.lifecycleState !== 'HANDOVER_PENDING')
              }
              className="w-full py-2.5 bg-slate-950 hover:bg-slate-800 dark:bg-white dark:text-slate-950 text-white text-xs font-semibold flex items-center justify-center gap-2 transition-colors disabled:opacity-50 cursor-pointer"
            >
              <KeyRound className="w-4 h-4" />
              <span>{submitting ? 'Authenticating Session...' : 'Sign In to Institutional Portal'}</span>
            </button>
          </form>

          <InstitutionPortalGuide
            slug={institutionMeta?.slug || slugInput || 'sit'}
            institutionName={institutionMeta?.institutionName || 'Your Institution'}
            lifecycleState={institutionMeta?.lifecycleState}
            variant="login"
            onNavigate={onNavigate}
          />

          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
            <span className="inline-flex items-center gap-1.5">
              <Building2 className="w-3.5 h-3.5" />
              <span>Need an institutional portal?</span>
            </span>
            <div className="flex items-center gap-4">
              <button
                type="button"
                onClick={() => onNavigate('/help')}
                className="inline-flex items-center gap-1 font-medium text-slate-600 dark:text-slate-300 hover:underline cursor-pointer"
              >
                <HelpCircle className="w-3.5 h-3.5" />
                <span>Help</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate('/request-access')}
                className="font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
              >
                Request Institutional Access
              </button>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
};
