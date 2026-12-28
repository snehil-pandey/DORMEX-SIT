/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Shared Editorial Public Chrome (PublicFooter & RouteNotFoundView).
 * Keeps public platform pages, institution directory, and not-found states
 * visually and navigationally consistent with `/docs/DESIGN_SYSTEM.md`.
 */

import React from 'react';
import { PlatformIdentityConfig } from '../domain/types';
import { getPublicFooterLinks, getPublicPlatformNavLinks } from '../navigation/routeRegistry';
import { PublicTopBar } from './ui/DormexUI';
import { ArrowLeft, Compass } from 'lucide-react';

export const PublicFooter: React.FC<{
  platformIdentity: PlatformIdentityConfig;
  onNavigate: (path: string) => void;
}> = ({ platformIdentity, onNavigate }) => {
  const footerLinks = getPublicFooterLinks();
  return (
    <footer className="border-t border-stone-200 dark:border-slate-800 bg-[#FBF9F5] dark:bg-[#0B1120]">
      <div className="max-w-[1360px] mx-auto px-6 sm:px-10 py-10 flex flex-col sm:flex-row sm:items-center justify-between gap-6 text-xs text-stone-500 dark:text-stone-400">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => onNavigate('/')}
            className="font-serif text-base text-stone-900 dark:text-stone-100 hover:underline cursor-pointer"
          >
            {platformIdentity.productName}
          </button>
          <span aria-hidden="true">·</span>
          <span>Institutional Accommodation Platform</span>
        </div>

        <nav aria-label="Footer navigation" className="flex flex-wrap items-center gap-x-6 gap-y-2">
          {footerLinks.map((link) => (
            <button
              key={link.path}
              type="button"
              onClick={() => onNavigate(link.path)}
              className="hover:text-stone-900 dark:hover:text-white cursor-pointer"
            >
              {link.label}
            </button>
          ))}
        </nav>
      </div>
    </footer>
  );
};

export const RouteNotFoundView: React.FC<{
  path: string;
  experience?: 'PUBLIC' | 'INSTITUTION_APP' | 'DEVELOPER';
  institutionSlug?: string;
  platformIdentity: PlatformIdentityConfig;
  isAuthenticated?: boolean;
  isDeveloperSession?: boolean;
  defaultWorkspacePath?: string;
  onNavigate: (path: string) => void;
  embeddedInShell?: boolean;
}> = ({
  path,
  institutionSlug,
  platformIdentity,
  isAuthenticated = false,
  isDeveloperSession = false,
  defaultWorkspacePath = '/app',
  onNavigate,
  embeddedInShell = false,
}) => {
  const primaryActionLabel = isAuthenticated
    ? isDeveloperSession
      ? 'Open Developer Console'
      : 'Open Workspace'
    : 'Sign In';

  const card = (
    <div className="max-w-xl w-full border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 space-y-5">
      <div className="flex items-center gap-2 font-mono text-xs uppercase tracking-widest text-stone-500 dark:text-slate-400">
        <Compass className="w-4 h-4 text-[#1E3A8A] dark:text-blue-400" />
        <span>404 · Route Not Found</span>
      </div>
      <h1 className="font-serif text-3xl text-stone-950 dark:text-white leading-tight">
        No page exists at <code className="font-mono text-xl">{path}</code>.
      </h1>
      <p className="text-sm text-stone-600 dark:text-stone-300 leading-relaxed">
        The address you requested is not a registered route in {platformIdentity.productName}. Use the verified destinations below to continue.
      </p>
      <div className="flex flex-wrap items-center gap-3 pt-2">
        {isAuthenticated ? (
          <button
            type="button"
            onClick={() => onNavigate(isDeveloperSession ? '/dev' : defaultWorkspacePath)}
            className="px-5 py-2.5 bg-[#1E3A8A] hover:bg-[#172D6B] text-white text-xs sm:text-sm font-medium cursor-pointer"
          >
            Return to {isDeveloperSession ? 'Developer Console (/dev)' : `Authorized Workspace (${defaultWorkspacePath})`}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onNavigate('/')}
            className="px-5 py-2.5 bg-[#1E3A8A] hover:bg-[#172D6B] text-white text-xs sm:text-sm font-medium inline-flex items-center gap-1.5 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Return to {platformIdentity.productName} Home</span>
          </button>
        )}
        {institutionSlug && (
          <button
            type="button"
            onClick={() => onNavigate(`/i/${institutionSlug}`)}
            className="px-4 py-2.5 border border-stone-300 dark:border-slate-700 text-xs sm:text-sm font-medium text-stone-800 dark:text-stone-200 hover:border-stone-900 cursor-pointer"
          >
            Return to /i/{institutionSlug}
          </button>
        )}
        <button
          type="button"
          onClick={() => onNavigate('/institutions')}
          className="px-4 py-2.5 border border-stone-300 dark:border-slate-700 text-xs sm:text-sm font-medium text-stone-800 dark:text-stone-200 hover:border-stone-900 cursor-pointer"
        >
          Browse Institutions
        </button>
        <button
          type="button"
          onClick={() => onNavigate('/help')}
          className="px-4 py-2.5 border border-stone-300 dark:border-slate-700 text-xs sm:text-sm font-medium text-[#1E3A8A] dark:text-blue-400 hover:border-[#1E3A8A] cursor-pointer"
        >
          Help &amp; Troubleshooting
        </button>
      </div>
    </div>
  );

  if (embeddedInShell) {
    return <div className="py-8 flex items-center justify-center">{card}</div>;
  }

  return (
    <div className="min-h-screen bg-[#FBF9F5] dark:bg-[#0B1120] text-stone-900 dark:text-stone-100 flex flex-col">
      <PublicTopBar
        brandName={platformIdentity.productName}
        brandPath="/"
        navLinks={getPublicPlatformNavLinks(path)}
        primaryActionLabel={primaryActionLabel}
        onPrimaryAction={() =>
          onNavigate(
            isAuthenticated ? (isDeveloperSession ? '/dev' : defaultWorkspacePath) : '/login'
          )
        }
        onNavigate={onNavigate}
      />
      <main className="flex-1 flex items-center justify-center p-6">{card}</main>
      <PublicFooter platformIdentity={platformIdentity} onNavigate={onNavigate} />
    </div>
  );
};
