/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * In-App PWA Install Prompt & Offline Connectivity Indicator.
 */

import React, { useEffect, useState } from 'react';
import { Download, CheckCircle2, Smartphone, Monitor, WifiOff, X } from 'lucide-react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

// Module-level singleton store prevents duplicate beforeinstallprompt listeners
// when multiple components (App, PWAInstallButton) consume usePWAInstall().
type PwaListener = () => void;
const pwaListeners = new Set<PwaListener>();
let sharedDeferredPrompt: BeforeInstallPromptEvent | null = null;
let sharedIsInstalled = false;
let sharedIsIOS = false;
let pwaListenersBound = false;

function isRestrictedNoInstallRoute(): boolean {
  if (typeof window === 'undefined') return false;
  const p = window.location.pathname || '/';
  return p === '/devographics' || p.startsWith('/devographics/') || p === '/dev' || p.startsWith('/dev/');
}

function notifyPwaListeners(): void {
  for (const listener of pwaListeners) listener();
}

function ensureSingletonPwaListeners(): void {
  if (pwaListenersBound || typeof window === 'undefined') return;
  pwaListenersBound = true;

  sharedIsInstalled =
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true;
  sharedIsIOS = /iphone|ipad|ipod/.test(window.navigator.userAgent.toLowerCase());

  window.addEventListener('beforeinstallprompt', (e: Event) => {
    // Only intercept the browser install prompt when a visible install control can use it
    if (isRestrictedNoInstallRoute() || pwaListeners.size === 0) {
      return;
    }
    e.preventDefault();
    sharedDeferredPrompt = e as BeforeInstallPromptEvent;
    notifyPwaListeners();
  });

  window.addEventListener('appinstalled', () => {
    sharedIsInstalled = true;
    sharedDeferredPrompt = null;
    notifyPwaListeners();
  });
}

export function usePWAInstall() {
  const [, forceUpdate] = useState(0);

  useEffect(() => {
    ensureSingletonPwaListeners();
    const onChange = () => forceUpdate((n) => n + 1);
    pwaListeners.add(onChange);
    // Sync initial browser state after mount
    onChange();
    return () => {
      pwaListeners.delete(onChange);
    };
  }, []);

  const install = async () => {
    if (!sharedDeferredPrompt) return false;
    const promptEvent = sharedDeferredPrompt;
    // Clear immediately: Chromium allows prompt() only once per event instance
    sharedDeferredPrompt = null;
    notifyPwaListeners();
    await promptEvent.prompt();
    const { outcome } = await promptEvent.userChoice;
    if (outcome === 'accepted') {
      sharedIsInstalled = true;
      notifyPwaListeners();
      return true;
    }
    return false;
  };

  return {
    isInstallable: Boolean(sharedDeferredPrompt),
    isInstalled: sharedIsInstalled,
    isIOS: sharedIsIOS,
    install,
  };
}

export function useOnlineStatus() {
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  return isOnline;
}

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed bottom-4 left-4 z-50 flex items-center gap-2 rounded-lg bg-amber-600 px-3.5 py-2 text-xs font-medium text-white shadow-sm"
    >
      <WifiOff className="h-3.5 w-3.5 shrink-0" />
      <span>Offline Mode — Service Worker cached assets active.</span>
    </div>
  );
};

interface PWAInstallButtonProps {
  productName: string;
  compact?: boolean;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ productName, compact = false }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuideModal, setShowGuideModal] = useState(false);

  if (isInstalled) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400 whitespace-nowrap shrink-0">
        <CheckCircle2 className="h-3.5 w-3.5" />
        <span>Installed PWA</span>
      </span>
    );
  }

  const handleClick = async () => {
    if (isInstallable) {
      await install();
    } else {
      setShowGuideModal(true);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        className={
          compact
            ? 'inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0'
            : 'inline-flex items-center gap-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-4 py-2.5 text-sm font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0'
        }
      >
        <Download className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
        <span>Install {productName} App</span>
      </button>

      {showGuideModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-install-dialog-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 id="pwa-install-dialog-title" className="text-base font-semibold text-slate-900 dark:text-white">
                  Install {productName} on Desktop or Mobile
                </h3>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                   Progressive Web App (PWA) Manifest &amp; Workbox Service Worker Ready
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowGuideModal(false)}
                aria-label="Close install instructions"
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3 text-xs text-slate-600 dark:text-slate-300">
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3.5">
                <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-white">
                  <Monitor className="h-4 w-4 text-blue-600" />
                  <span>Desktop (Chrome, Edge, Brave)</span>
                </div>
                <p className="mt-1.5 leading-relaxed">
                  Click the <strong>Install {productName}</strong> icon in your browser address bar (or open the browser menu and select <strong>Install App</strong>) to launch {productName} in standalone desktop window mode.
                </p>
              </div>

              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3.5">
                <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-white">
                  <Smartphone className="h-4 w-4 text-blue-600" />
                  <span>{isIOS ? 'iOS Safari (Detected)' : 'Mobile (iOS Safari & Android)'}</span>
                </div>
                <p className="mt-1.5 leading-relaxed">
                  On iPhone/iPad Safari, tap <strong>Share</strong> and choose <strong>Add to Home Screen</strong>. On Android Chrome, tap the menu and select <strong>Install App</strong>.
                </p>
              </div>

              <div className="flex items-center justify-between pt-1 text-xs text-slate-500 font-mono tabular-nums">
                <span>Display: standalone</span>
                <span>·</span>
                <span>Icons: 192px / 512px / Maskable</span>
              </div>
            </div>

            <div className="mt-5 flex justify-end">
              <button
                type="button"
                onClick={() => setShowGuideModal(false)}
                className="rounded-lg bg-slate-900 dark:bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:hover:bg-blue-500 transition-colors"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
