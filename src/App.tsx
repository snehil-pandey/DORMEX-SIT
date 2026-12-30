/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Root Application Shell & Three-Experience Router for DORMEX Platform.
 *
 * Uses the Central Route Registry (`src/navigation/routeRegistry.ts`) to enforce:
 * 1. Public Platform & Institutional Websites:
 *    /, /institutions, /i/:institution, /i/:institution/about, /i/:institution/notices,
 *    /i/:institution/contact, /i/:institution/login, /login, /about, /platform, /security,
 *    /contact, /request-access, /request-status, /privacy, /terms
 * 2. Authenticated Institutional Application (/app/*, plus legacy /<slug>/* compatibility):
 *    /app, /app/student/*, /app/hostel-office/*, /app/deputy-warden, /app/warden,
 *    /app/chief-warden/*, /app/platform-requests, /app/notifications, /app/profile, /app/settings
 * 3. Separate Developer Control Plane (/dev/* and /devographics alias):
 *    /dev, /dev/institutions, /dev/requests, /dev/requests/:id, /dev/repository,
 *    /dev/deployments, /dev/diagnostics, /dev/modules, /dev/audit, /dev/configuration, /dev/security
 *
 * Security & Navigation Invariants:
 * - Routes request an interface; server-side authenticated identity, tenant binding,
 *   multi-role authority edges, and active temporary delegations determine access.
 * - Unknown routes render explicit 404 recovery views rather than silently masquerading
 *   as valid institutions or overview dashboards.
 */

import React, { Suspense, useCallback, useEffect, useState } from 'react';
import {
  AuthenticatedSessionInfo,
  CanonicalRoleKey,
  ConfigurationDraftValidation,
  PlatformStateSnapshot,
  TenantBrandingConfig,
} from './domain/types';
import { createInitialClientStateSnapshot } from './lib/clientInitialState';
import { setCanonicalAppUrl } from './lib/canonicalUrl';
import {
  normalizeApiFailure,
  resolveWebSocketUrl,
  safeParseApiResponse,
} from './lib/apiClient';
import { ErrorExplanationCard } from './components/help/ErrorExplanationCard';
import { RoleWalkthroughCard } from './components/help/ContextualHelp';
import { ErrorInput } from './help/errorCatalog';
import { resolveHelpRole } from './help/helpDocs';
import {
  canAccessRoute,
  computeActiveInstitutionalAuthority,
  getAuthorizedInstitutionNavGroups,
  getDefaultWorkspacePath,
  matchRoute,
  NavIconKey,
  resolvePostLoginRedirect,
} from './navigation/routeRegistry';
import { HomePage } from './components/HomePage';
import {
  InstitutionDirectoryPage,
  InstitutionPublicSite,
} from './components/InstitutionPublicSite';
import { PublicPages } from './components/PublicPages';
import { RouteNotFoundView } from './components/PublicChrome';
import { InstitutionalLoginPortal } from './components/InstitutionalLoginPortal';
import { InstitutionalSupportRequests } from './components/InstitutionalSupportRequests';
import {
  ChiefWardenWorkspace,
  DeputyWardenWorkspace,
  HostelOfficeWorkspace,
  StudentWorkspace,
  WardenWorkspace,
} from './components/RoleWorkspaces';
import { BrandingAndIdentityModal } from './components/BrandingAndIdentityModal';
import { OfflineIndicator, PWAInstallButton, usePWAInstall } from './components/PWAInstallControl';
import { ChunkErrorBoundary } from './components/ChunkErrorBoundary';
import { lazyWithRetry } from './lib/chunkRecovery';

const HelpCenter = lazyWithRetry(
  () => import('./components/help/HelpCenter').then((m) => ({ default: m.HelpCenter })),
  'HelpCenter'
);
const DeveloperControlPlane = lazyWithRetry(
  () =>
    import('./components/DeveloperControlPlane').then((m) => ({
      default: m.DeveloperControlPlane,
    })),
  'DeveloperControlPlane'
);
import {
  Activity,
  AlertCircle,
  Bell,
  Boxes,
  Building2,
  CheckCircle2,
  ClipboardCheck,
  Database,
  FileText,
  GitBranch,
  HelpCircle,
  Home,
  Inbox,
  KeyRound,
  Layers,
  LayoutDashboard,
  LifeBuoy,
  Lock,
  LogOut,
  Moon,
  Network,
  Scale,
  Server,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Sun,
  Terminal,
  User,
  Users,
  X,
} from 'lucide-react';
import {
  AppNavGroup,
  AppShell,
  BreadcrumbItem,
  Drawer,
  PermissionDeniedState,
} from './components/ui/DormexUI';

function renderNavIcon(iconKey: NavIconKey): React.ReactNode {
  switch (iconKey) {
    case 'dashboard':
      return <LayoutDashboard className="w-4 h-4" />;
    case 'building':
      return <Building2 className="w-4 h-4" />;
    case 'clipboard':
      return <ClipboardCheck className="w-4 h-4" />;
    case 'file':
      return <FileText className="w-4 h-4" />;
    case 'lifebuoy':
      return <LifeBuoy className="w-4 h-4" />;
    case 'users':
      return <Users className="w-4 h-4" />;
    case 'layers':
      return <Layers className="w-4 h-4" />;
    case 'key':
      return <KeyRound className="w-4 h-4" />;
    case 'scale':
      return <Scale className="w-4 h-4" />;
    case 'network':
      return <Network className="w-4 h-4" />;
    case 'shield':
      return <ShieldCheck className="w-4 h-4" />;
    case 'bell':
      return <Bell className="w-4 h-4" />;
    case 'user':
      return <User className="w-4 h-4" />;
    case 'settings':
      return <Settings className="w-4 h-4" />;
    case 'sliders':
      return <Sliders className="w-4 h-4" />;
    case 'home':
      return <Home className="w-4 h-4" />;
    case 'activity':
      return <Activity className="w-4 h-4" />;
    case 'inbox':
      return <Inbox className="w-4 h-4" />;
    case 'git':
      return <GitBranch className="w-4 h-4" />;
    case 'server':
      return <Server className="w-4 h-4" />;
    case 'database':
      return <Database className="w-4 h-4" />;
    case 'boxes':
      return <Boxes className="w-4 h-4" />;
    case 'terminal':
      return <Terminal className="w-4 h-4" />;
    case 'lock':
    default:
      return <Lock className="w-4 h-4" />;
  }
}

export default function App() {
  const [pathname, setPathname] = useState<string>(() =>
    typeof window !== 'undefined' ? window.location.pathname : '/'
  );
  const [intendedRedirectPath, setIntendedRedirectPath] = useState<string | null>(null);
  const [platformState, setPlatformState] = useState<PlatformStateSnapshot>(() =>
    createInitialClientStateSnapshot()
  );
  const [authSession, setAuthSession] = useState<AuthenticatedSessionInfo | null>(null);
  const [sessionBootstrapped, setSessionBootstrapped] = useState<boolean>(false);
  const { isInstallable: canInstallPwa, install: triggerPwaInstall } = usePWAInstall();

  const [selectedStudentId, setSelectedStudentId] = useState<string>('');
  const [showBrandingModal, setShowBrandingModal] = useState<boolean>(false);
  const [darkMode, setDarkMode] = useState<boolean>(false);
  const [wsConnected, setWsConnected] = useState<boolean>(false);
  const [wsSupported, setWsSupported] = useState<boolean>(true);

  const [feedbackToast, setFeedbackToast] = useState<{
    type: 'success' | 'error';
    code?: string;
    message: string;
    errorDetail?: ErrorInput;
  } | null>(null);
  const [showHelpDrawer, setShowHelpDrawer] = useState<boolean>(false);
  const [explainedToastError, setExplainedToastError] = useState<ErrorInput | null>(null);

  const navigate = useCallback(
    (nextPath: string) => {
      const normalized = nextPath.startsWith('/') ? nextPath : `/${nextPath}`;
      const currentMatched = matchRoute(pathname);
      const nextMatched = matchRoute(normalized);
      if (
        !authSession &&
        currentMatched.kind === 'INSTITUTION_APP' &&
        (nextMatched.kind === 'GLOBAL_LOGIN' || nextMatched.kind === 'INSTITUTION_LOGIN')
      ) {
        setIntendedRedirectPath(pathname);
      }
      if (typeof window !== 'undefined' && window.location.pathname !== normalized) {
        window.history.pushState({}, '', normalized);
      }
      setPathname(normalized);
      if (typeof window !== 'undefined') {
        window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
      }
    },
    [authSession, pathname]
  );

  useEffect(() => {
    const onPopState = () => setPathname(window.location.pathname || '/');
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const handleTriggerPwaInstall = async () => {
    await triggerPwaInstall();
  };

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  const parsedRoute = matchRoute(pathname);

  const activeTenant: TenantBrandingConfig | null =
    authSession && authSession.user.tenantId !== '__PLATFORM__'
      ? platformState.tenants.find((t) => t.tenantId === authSession.user.tenantId) || authSession.tenant
      : null;

  useEffect(() => {
    if (
      parsedRoute.kind === 'DEVELOPER' ||
      (parsedRoute.kind === 'NOT_FOUND' && parsedRoute.experience === 'DEVELOPER')
    ) {
      document.title = `${platformState.platformIdentity.productName} — Developer Control Plane`;
    } else if (
      activeTenant &&
      (parsedRoute.kind === 'INSTITUTION_APP' ||
        (parsedRoute.kind === 'NOT_FOUND' && parsedRoute.experience === 'INSTITUTION_APP'))
    ) {
      document.title = `${activeTenant.systemDisplayName} — ${activeTenant.institutionName}`;
    } else {
      document.title = `${platformState.platformIdentity.productName} — Institutional Accommodation Platform`;
    }
  }, [parsedRoute, activeTenant, platformState.platformIdentity]);

  // Redirect /app landing automatically to the user's server-determined workspace
  useEffect(() => {
    if (
      sessionBootstrapped &&
      authSession &&
      parsedRoute.kind === 'INSTITUTION_APP' &&
      parsedRoute.area === 'landing'
    ) {
      const target = getDefaultWorkspacePath(authSession, platformState);
      if (target !== pathname) {
        navigate(target);
      }
    }
  }, [sessionBootstrapped, authSession, parsedRoute, pathname, platformState, navigate]);

  const bootstrapSessionAndContext = useCallback(async () => {
    try {
      const pubRes = await fetch('/api/auth/public-context', { credentials: 'include' });
      if (pubRes.ok) {
        const pubData = await pubRes.json();
        if (pubData.canonicalAppUrl) {
          setCanonicalAppUrl(pubData.canonicalAppUrl);
        }
        if (pubData.websocketEnabled === false) {
          setWsSupported(false);
        }
        setPlatformState((prev) => ({
          ...prev,
          platformIdentity: pubData.platformIdentity || prev.platformIdentity,
          activeStorageProvider: pubData.activeStorageProvider || prev.activeStorageProvider,
        }));
      }
    } catch {
      // Offline or initializing
    }

    try {
      const sessionRes = await fetch('/api/v1/auth/session', { credentials: 'include' });
      if (sessionRes.ok) {
        const sessionData = await sessionRes.json();
        if (sessionData.authenticated && sessionData.auth) {
          setAuthSession(sessionData.auth);
          if (sessionData.auth.user.studentId) {
            setSelectedStudentId(sessionData.auth.user.studentId);
          }
          if (sessionData.state) {
            setPlatformState(sessionData.state);
          }
        } else {
          setAuthSession(null);
        }
      }
    } catch {
      // Unauthenticated or offline
    } finally {
      setSessionBootstrapped(true);
    }
  }, []);

  const fetchAuthoritativeState = useCallback(async () => {
    if (!authSession || authSession.user.tenantId === '__PLATFORM__') return;
    try {
      const res = await fetch('/api/state', { credentials: 'include' });
      if (res.status === 401) {
        setAuthSession(null);
        return;
      }
      if (res.ok) {
        const parsed = await safeParseApiResponse<{
          auth?: AuthenticatedSessionInfo;
          state?: PlatformStateSnapshot;
        }>(res);
        if (parsed.ok && parsed.data) {
          if (parsed.data.auth) setAuthSession(parsed.data.auth);
          if (parsed.data.state) setPlatformState(parsed.data.state);
        }
      }
    } catch {
      // Keep current snapshot if offline
    }
  }, [authSession]);

  useEffect(() => {
    void bootstrapSessionAndContext();
  }, [bootstrapSessionAndContext]);

  // Real-Time WebSocket connection scoped strictly to authenticated session cookie.
  // Skipped on serverless deployments that advertise websocketEnabled: false.
  useEffect(() => {
    if (!authSession || !sessionBootstrapped || !wsSupported) {
      setWsConnected(false);
      return;
    }

    const wsUrl = resolveWebSocketUrl('/ws');
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;
    let didOpen = false;
    let reconnectAttempt = 0;

    const scheduleReconnect = () => {
      if (disposed) return;
      if (!didOpen && reconnectAttempt >= 1) {
        setWsSupported(false);
        return;
      }
      const baseDelayMs = Math.min(30_000, 1000 * Math.pow(2, Math.min(reconnectAttempt, 5)));
      const jitterMs = Math.floor(Math.random() * 500);
      reconnectAttempt += 1;
      reconnectTimer = setTimeout(connectWs, baseDelayMs + jitterMs);
    };

    const connectWs = () => {
      if (disposed) return;
      try {
        ws = new WebSocket(wsUrl);
        ws.onopen = () => {
          didOpen = true;
          reconnectAttempt = 0;
          setWsConnected(true);
        };
        ws.onmessage = (event) => {
          try {
            const parsed = JSON.parse(event.data);
            if (parsed.type === 'session:revoked' || parsed.event === 'session:revoked') {
              disposed = true;
              setAuthSession(null);
              navigate('/login');
              setFeedbackToast({
                type: 'error',
                code: 'SESSION_REVOKED',
                message:
                  parsed.reason ||
                  'Your session or institutional authority was revoked.',
              });
              return;
            }
            if (parsed.state && authSession.user.tenantId !== '__PLATFORM__') {
              const liveAuthCheck = computeActiveInstitutionalAuthority(authSession, parsed.state);
              if (!liveAuthCheck.authorized) {
                disposed = true;
                setAuthSession(null);
                navigate('/login');
                setFeedbackToast({
                  type: 'error',
                  code: 'SESSION_REVOKED',
                  message:
                    liveAuthCheck.revokedReason ||
                    'Your institutional account or supervisory authority was revoked.',
                });
                return;
              }
              setPlatformState(parsed.state);
            }
          } catch {
            // ignore malformed frame
          }
        };
        ws.onclose = (event) => {
          setWsConnected(false);
          if (disposed || event.code === 4001) {
            return;
          }
          scheduleReconnect();
        };
      } catch {
        setWsConnected(false);
        scheduleReconnect();
      }
    };

    connectWs();

    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws) ws.close();
    };
  }, [authSession, sessionBootstrapped, wsSupported, navigate]);

  const handleApiCall = async (
    endpoint: string,
    body: Record<string, unknown>,
    successMsg?: string
  ) => {
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (authSession?.csrfToken) {
        headers['X-CSRF-Token'] = authSession.csrfToken;
      }

      const res = await fetch(endpoint, {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify(body),
      });
      const parsed = await safeParseApiResponse<{
        ok?: boolean;
        state?: PlatformStateSnapshot;
        error?: { code?: string; message?: string };
      }>(res);

      if (res.status === 401 && parsed.errorCode !== 'INVALID_CREDENTIALS') {
        setAuthSession(null);
        navigate(activeTenant ? `/i/${activeTenant.slug}/login` : '/login');
        setFeedbackToast({
          type: 'error',
          code: parsed.errorCode || 'SESSION_EXPIRED',
          message: parsed.errorMessage || 'Your session expired. Please sign in again.',
          errorDetail: {
            message: parsed.errorMessage,
            code: parsed.errorCode || 'SESSION_EXPIRED',
            httpStatus: parsed.status,
            contentType: parsed.contentType,
            format: parsed.format,
            correlationId: parsed.correlationId,
            localRefId: parsed.localRefId,
            safeSnippet: parsed.safeSnippet,
            endpoint,
          },
        });
        return;
      }

      if (!parsed.ok) {
        setFeedbackToast({
          type: 'error',
          code: parsed.errorCode || 'POLICY_REJECTED',
          message: parsed.errorMessage || 'Operation rejected by platform security policy.',
          errorDetail: {
            message: parsed.errorMessage,
            code: parsed.errorCode || 'POLICY_REJECTED',
            httpStatus: parsed.status,
            contentType: parsed.contentType,
            format: parsed.format,
            correlationId: parsed.correlationId,
            localRefId: parsed.localRefId,
            safeSnippet: parsed.safeSnippet,
            endpoint,
          },
        });
        await fetchAuthoritativeState();
        return;
      }

      if (parsed.data?.state) {
        setPlatformState(parsed.data.state);
      }
      if (successMsg) {
        setFeedbackToast({ type: 'success', message: successMsg });
      }
    } catch (err) {
      const failure = normalizeApiFailure(err, endpoint);
      setFeedbackToast({
        type: 'error',
        code: failure.code,
        message: failure.message,
        errorDetail: failure,
      });
    }
  };

  const handleLogout = async () => {
    const prevSlug = activeTenant?.slug;
    const wasDev = authSession?.user.tenantId === '__PLATFORM__';
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (authSession?.csrfToken) {
        headers['X-CSRF-Token'] = authSession.csrfToken;
      }
      await fetch(wasDev ? '/api/v1/developer/auth/logout' : '/api/v1/auth/logout', {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({}),
      });
      if (wasDev) {
        // Also clear Express session if present (safe no-op on Vercel)
        await fetch('/api/v1/auth/logout', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({}),
        }).catch(() => {});
      }
    } catch {
      // ignore network error
    }
    setAuthSession(null);
    setIntendedRedirectPath(null);
    await bootstrapSessionAndContext();
    navigate(wasDev ? '/dev' : prevSlug ? `/i/${prevSlug}/login` : '/');
    setFeedbackToast({
      type: 'success',
      message: 'Signed out cleanly.',
    });
  };

  const handleApplyBranding = async (payload: {
    tenantId: string;
    platformUpdates?: Record<string, unknown>;
    tenantUpdates?: Record<string, unknown>;
    dryRunOnly?: boolean;
  }): Promise<ConfigurationDraftValidation | null> => {
    if (!authSession) return null;
    try {
      const res = await fetch('/api/branding/update', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': authSession.csrfToken,
        },
        body: JSON.stringify(payload),
      });
      const parsed = await safeParseApiResponse<{
        ok?: boolean;
        state?: PlatformStateSnapshot;
        validation?: ConfigurationDraftValidation;
      }>(res);
      if (!parsed.ok) {
        setFeedbackToast({
          type: 'error',
          code: parsed.errorCode || 'UNAUTHORIZED_BRANDING_UPDATE',
          message: parsed.errorMessage || 'Branding update requires Chief Warden authority.',
          errorDetail: {
            message: parsed.errorMessage,
            code: parsed.errorCode || 'UNAUTHORIZED_BRANDING_UPDATE',
            httpStatus: parsed.status,
            contentType: parsed.contentType,
            format: parsed.format,
            correlationId: parsed.correlationId,
            localRefId: parsed.localRefId,
            safeSnippet: parsed.safeSnippet,
            endpoint: '/api/branding/update',
          },
        });
        return null;
      }
      if (parsed.data?.state) setPlatformState(parsed.data.state);
      return parsed.data?.validation || null;
    } catch {
      return null;
    }
  };

  const handleEnterWorkspaceFromPublic = useCallback(() => {
    if (authSession) {
      navigate(getDefaultWorkspacePath(authSession, platformState));
    } else {
      navigate('/login');
    }
  }, [authSession, platformState, navigate]);

  const authenticatedRole: CanonicalRoleKey = authSession?.user.canonicalRole || 'STUDENT';
  const authenticatedUserRecord = authSession
    ? platformState.users.find((u) => u.id === authSession.user.id) || authSession.user
    : null;
  const activeStudentRecord =
    platformState.students.find((s) => s.id === (authSession?.user.studentId || selectedStudentId)) ||
    null;

  // ============================================================================
  // THREE-EXPERIENCE ROUTE RENDERER
  // ============================================================================
  const renderRouteContent = () => {
    // 0. EXPLICIT NOT_FOUND HANDLING (Developer boundary vs Public vs Institution App)
    if (parsedRoute.kind === 'NOT_FOUND' && parsedRoute.experience === 'DEVELOPER') {
      return (
        <ChunkErrorBoundary label="Developer Control Plane">
          <Suspense
            fallback={
              <div className="min-h-screen flex items-center justify-center text-xs font-mono text-slate-500">
                Loading Developer Control Plane...
              </div>
            }
          >
            <DeveloperControlPlane
              platformIdentity={platformState.platformIdentity}
              currentAuth={authSession}
              routeSection="overview"
              routeNotFoundPath={parsedRoute.path}
              onDeveloperAuthenticated={(devAuth) => {
                setAuthSession(devAuth);
                setFeedbackToast({
                  type: 'success',
                  message: `Authenticated Platform Developer session (${devAuth.user.email}).`,
                });
              }}
              onLogout={handleLogout}
              onNavigate={navigate}
            />
          </Suspense>
        </ChunkErrorBoundary>
      );
    }

    if (parsedRoute.kind === 'NOT_FOUND' && parsedRoute.experience === 'PUBLIC') {
      return (
        <RouteNotFoundView
          path={parsedRoute.path}
          experience="PUBLIC"
          platformIdentity={platformState.platformIdentity}
          isAuthenticated={Boolean(authSession)}
          isDeveloperSession={authSession?.user.tenantId === '__PLATFORM__'}
          defaultWorkspacePath={authSession ? getDefaultWorkspacePath(authSession, platformState) : undefined}
          institutionSlug={parsedRoute.slug}
          onNavigate={navigate}
        />
      );
    }

    // 1. PUBLIC EXPERIENCE
    if (parsedRoute.kind === 'HOME') {
      return (
        <HomePage
          platformIdentity={platformState.platformIdentity}
          isAuthenticated={Boolean(authSession)}
          authenticatedRole={authSession?.user.canonicalRole}
          authenticatedUserName={authSession?.user.name}
          authenticatedTenantSlug={activeTenant?.slug}
          isDeveloperSession={authSession?.user.tenantId === '__PLATFORM__'}
          onNavigate={navigate}
          onEnterWorkspace={handleEnterWorkspaceFromPublic}
          canInstallPwa={canInstallPwa}
          onInstallPwa={handleTriggerPwaInstall}
        />
      );
    }

    if (parsedRoute.kind === 'INSTITUTIONS_DIRECTORY') {
      return (
        <InstitutionDirectoryPage
          platformIdentity={platformState.platformIdentity}
          onNavigate={navigate}
          isAuthenticated={Boolean(authSession)}
          isDeveloperSession={authSession?.user.tenantId === '__PLATFORM__'}
          onEnterWorkspace={handleEnterWorkspaceFromPublic}
        />
      );
    }

    if (parsedRoute.kind === 'INSTITUTION_PUBLIC') {
      return (
        <InstitutionPublicSite
          slug={parsedRoute.slug}
          subpage={parsedRoute.subpage}
          platformIdentity={platformState.platformIdentity}
          onNavigate={navigate}
          isAuthenticated={Boolean(authSession)}
          authenticatedTenantSlug={activeTenant?.slug}
          onEnterWorkspace={handleEnterWorkspaceFromPublic}
        />
      );
    }

    if (parsedRoute.kind === 'PUBLIC_PAGE') {
      if (parsedRoute.route === '/help') {
        const viewerHelpRole = resolveHelpRole(authSession, {
          isDeveloperSession: authSession?.user.tenantId === '__PLATFORM__',
        });
        return (
          <ChunkErrorBoundary label="Help Center">
            <Suspense
              fallback={
                <div className="min-h-screen bg-[#FBF9F5] dark:bg-[#0B1120] flex items-center justify-center text-sm text-stone-500">
                  Loading Help Center...
                </div>
              }
            >
              <HelpCenter
                platformIdentity={platformState.platformIdentity}
                viewerRole={viewerHelpRole}
                isAuthenticated={Boolean(authSession)}
                isDeveloperSession={authSession?.user.tenantId === '__PLATFORM__'}
                defaultWorkspacePath={
                  authSession ? getDefaultWorkspacePath(authSession, platformState) : '/app'
                }
                onNavigate={navigate}
              />
            </Suspense>
          </ChunkErrorBoundary>
        );
      }
      return (
        <PublicPages
          route={parsedRoute.route}
          platformIdentity={platformState.platformIdentity}
          onNavigate={navigate}
          isAuthenticated={Boolean(authSession)}
          isDeveloperSession={authSession?.user.tenantId === '__PLATFORM__'}
          onEnterWorkspace={handleEnterWorkspaceFromPublic}
        />
      );
    }

    if (parsedRoute.kind === 'GLOBAL_LOGIN' || parsedRoute.kind === 'INSTITUTION_LOGIN') {
      return (
        <InstitutionalLoginPortal
          platformIdentity={platformState.platformIdentity}
          initialSlug={parsedRoute.kind === 'INSTITUTION_LOGIN' ? parsedRoute.slug : ''}
          onNavigate={navigate}
          onLoginSuccess={(session, state) => {
            setAuthSession(session);
            setPlatformState(state);
            if (session.user.studentId) {
              setSelectedStudentId(session.user.studentId);
            }
            const targetPath = resolvePostLoginRedirect(intendedRedirectPath, session, state);
            setIntendedRedirectPath(null);
            navigate(targetPath);
            setFeedbackToast({
              type: 'success',
              message: `Signed in as ${session.user.name} (${session.tenant.roleLabels[session.user.canonicalRole] || session.user.canonicalRole}).`,
            });
          }}
        />
      );
    }

    // 3. SEPARATE DEVELOPER CONTROL PLANE (/dev/* and /devographics)
    if (parsedRoute.kind === 'DEVELOPER') {
      return (
        <ChunkErrorBoundary label="Developer Control Plane">
          <Suspense
            fallback={
              <div className="min-h-screen flex items-center justify-center text-xs font-mono text-slate-500">
                Loading Developer Control Plane...
              </div>
            }
          >
            <DeveloperControlPlane
              platformIdentity={platformState.platformIdentity}
              currentAuth={authSession}
              routeSection={parsedRoute.section}
              routeRequestId={parsedRoute.requestId}
              onDeveloperAuthenticated={(devAuth) => {
                setAuthSession(devAuth);
                setFeedbackToast({
                  type: 'success',
                  message: `Authenticated Platform Developer session (${devAuth.user.email}).`,
                });
              }}
              onLogout={handleLogout}
              onNavigate={navigate}
            />
          </Suspense>
        </ChunkErrorBoundary>
      );
    }

    // 2. AUTHENTICATED INSTITUTIONAL APPLICATION (/app/* and unknown /app/* routes)
    if (!sessionBootstrapped) {
      return (
        <div className="min-h-screen flex items-center justify-center text-xs font-mono text-slate-500">
          Verifying server session...
        </div>
      );
    }

    if (!authSession) {
      if (parsedRoute.kind === 'NOT_FOUND') {
        return (
          <RouteNotFoundView
            path={parsedRoute.path}
            experience="INSTITUTION_APP"
            platformIdentity={platformState.platformIdentity}
            isAuthenticated={false}
            isDeveloperSession={false}
            onNavigate={navigate}
          />
        );
      }
      return (
        <InstitutionalLoginPortal
          platformIdentity={platformState.platformIdentity}
          initialSlug={parsedRoute.legacySlug || ''}
          onNavigate={navigate}
          onLoginSuccess={(session, state) => {
            setAuthSession(session);
            setPlatformState(state);
            if (session.user.studentId) setSelectedStudentId(session.user.studentId);
            const targetPath = resolvePostLoginRedirect(pathname, session, state);
            setIntendedRedirectPath(null);
            navigate(targetPath);
          }}
        />
      );
    }

    // Guard 1: Platform developer session stays inside /dev, never impersonates institutional workspaces
    if (authSession.user.tenantId === '__PLATFORM__') {
      return (
        <div className="min-h-screen flex items-center justify-center p-6">
          <div className="max-w-md w-full border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-8 space-y-4">
            <div className="font-mono text-xs uppercase text-blue-700 font-bold">
              Experience Separation
            </div>
            <h1 className="font-serif text-2xl">Platform Developer Session Active</h1>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Developer accounts operate exclusively inside the Developer Control Plane (/dev) and do not access institutional tenant workspaces directly.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => navigate('/dev')}
                className="px-4 py-2 bg-slate-950 text-white text-xs font-semibold cursor-pointer"
              >
                Open Developer Console (/dev)
              </button>
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="px-4 py-2 border border-slate-300 text-xs font-semibold cursor-pointer"
              >
                Sign Out
              </button>
            </div>
          </div>
        </div>
      );
    }

    // Guard 2: Legacy cross-tenant slug check (URL never switches tenant context)
    if (
      !activeTenant ||
      (parsedRoute.kind === 'INSTITUTION_APP' &&
        parsedRoute.legacySlug &&
        activeTenant.slug.toLowerCase() !== parsedRoute.legacySlug.toLowerCase())
    ) {
      const returnHome = getDefaultWorkspacePath(authSession, platformState);
      return (
        <div className="min-h-screen flex items-center justify-center p-6">
          <div className="max-w-lg w-full border border-rose-300 dark:border-rose-900 bg-white dark:bg-slate-950 p-8 space-y-4">
            <div className="flex items-center gap-2 font-mono text-xs font-bold text-rose-700 uppercase">
              <ShieldAlert className="w-4 h-4" />
              <span>403 · Cross-Tenant Isolation Enforced</span>
            </div>
            <h1 className="font-serif text-2xl">
              Your session is bound to {activeTenant?.institutionName || 'your institution'}.
            </h1>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              URL paths never grant access to another institution’s data or workspace. Return to your authorized workspace below.
            </p>
            <button
              type="button"
              onClick={() => navigate(returnHome)}
              className="px-4 py-2 bg-slate-950 dark:bg-white text-white dark:text-slate-950 text-xs font-semibold cursor-pointer"
            >
              Return to {returnHome}
            </button>
          </div>
        </div>
      );
    }

    // Build combined, deduplicated navigation groups across primary role, secondary authority edges, and active temporary delegations
    const registryNavGroups = getAuthorizedInstitutionNavGroups(
      authSession,
      activeTenant,
      platformState,
      parsedRoute
    );

    const navGroups: AppNavGroup[] = registryNavGroups.map((group) => ({
      id: group.id,
      label: group.label,
      collapsible: group.collapsible,
      items: group.items.map((item) => ({
        id: item.id,
        path: item.path,
        label: item.label,
        icon: renderNavIcon(item.iconKey),
        active: item.active,
        keywords: item.keywords,
      })),
    }));

    const activeNavItem = navGroups
      .flatMap((g) => g.items)
      .find((item) => item.active);

    const activeAuthority = computeActiveInstitutionalAuthority(authSession, platformState);
    const roleBreadcrumbLabel =
      activeAuthority.activeRoles.length > 1
        ? activeAuthority.activeRoles
            .map((r) => activeTenant.roleLabels[r] || r)
            .join(' + ')
        : activeTenant.roleLabels[authenticatedRole] || authenticatedRole;

    const breadcrumbs: BreadcrumbItem[] = [
      { label: activeTenant.institutionName, path: getDefaultWorkspacePath(authSession, platformState) },
      { label: roleBreadcrumbLabel },
      ...(parsedRoute.kind === 'NOT_FOUND'
        ? [{ label: 'Route Not Found (404)' }]
        : activeNavItem
          ? [{ label: activeNavItem.label }]
          : []),
    ];

    // Explicit 404 inside AppShell for unknown /app/* paths when authenticated
    if (parsedRoute.kind === 'NOT_FOUND') {
      return (
        <AppShell
          brandLogoText={activeTenant.institutionLogoText}
          brandTitle={activeTenant.systemDisplayName}
          brandSubtitle={activeTenant.institutionName}
          brandAccentHex={activeTenant.accentColorHex || '#1E3A8A'}
          breadcrumbs={breadcrumbs}
          navGroups={navGroups}
          onNavigate={navigate}
          identityCard={
            <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3 space-y-2 text-xs">
              <div>
                <div className="font-semibold text-slate-900 dark:text-white truncate">
                  {authSession.user.name}
                </div>
                <div className="text-[11px] text-slate-500 truncate">{roleBreadcrumbLabel}</div>
              </div>
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>Sign Out</span>
              </button>
            </div>
          }
          topBarActions={
            <>
              <PWAInstallButton productName={platformState.platformIdentity.productName} compact />
              <button
                type="button"
                onClick={() => setDarkMode(!darkMode)}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {darkMode ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
                <span className="hidden sm:inline">{darkMode ? 'Light' : 'Dark'}</span>
              </button>
            </>
          }
          sidebarFooter={
            <div className="font-mono space-y-1">
              <div className="flex items-center gap-1.5">
                <Lock className="w-3 h-3 shrink-0" />
                <span className="truncate">Portal: /i/{activeTenant.slug}</span>
              </div>
              <div>Sync: {wsConnected ? 'Live' : 'Standard'}</div>
            </div>
          }
        >
          <RouteNotFoundView
            path={parsedRoute.path}
            experience="INSTITUTION_APP"
            platformIdentity={platformState.platformIdentity}
            isAuthenticated={true}
            isDeveloperSession={false}
            defaultWorkspacePath={getDefaultWorkspacePath(authSession, platformState)}
            institutionSlug={activeTenant.slug}
            onNavigate={navigate}
            embeddedInShell={true}
          />
        </AppShell>
      );
    }

    // Guard 3: Route requests an interface; server-derived role, multi-role edges, and temporary delegations determine access
    const accessEval = canAccessRoute(parsedRoute, authSession, platformState);
    if (!accessEval.allowed) {
      const authorizedHome = getDefaultWorkspacePath(authSession, platformState);
      return (
        <div className="min-h-screen flex items-center justify-center p-6">
          <PermissionDeniedState
            title={`Your institutional authority does not authorize access to ${pathname}.`}
            message={`Server-verified identity: ${roleBreadcrumbLabel}. URLs select an interface view; backend roles, multi-role assignments, and active temporary delegations always control access.`}
            actionLabel={`Go to My Authorized Workspace (${authorizedHome})`}
            onAction={() => navigate(authorizedHome)}
          />
        </div>
      );
    }

    const area = parsedRoute.area;
    const isAdminAllowed = activeAuthority.activeRoles.includes('CHIEF_WARDEN');

    return (
      <AppShell
        brandLogoText={activeTenant.institutionLogoText}
        brandTitle={activeTenant.systemDisplayName}
        brandSubtitle={activeTenant.institutionName}
        brandAccentHex={activeTenant.accentColorHex || '#1E3A8A'}
        breadcrumbs={breadcrumbs}
        navGroups={navGroups}
        onNavigate={navigate}
        identityCard={
          <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3 space-y-2 text-xs">
            <div>
              <div className="font-semibold text-slate-900 dark:text-white truncate">
                {authSession.user.name}
              </div>
              <div className="text-[11px] text-slate-500 truncate">
                {roleBreadcrumbLabel}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        }
        topBarActions={
          <>
            <button
              type="button"
              onClick={() => setShowHelpDrawer(true)}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-[#1E3A8A] dark:text-blue-400 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <HelpCircle className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Help</span>
            </button>
            <PWAInstallButton productName={platformState.platformIdentity.productName} compact />
            <button
              type="button"
              onClick={() => setDarkMode(!darkMode)}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {darkMode ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              <span className="hidden sm:inline">{darkMode ? 'Light' : 'Dark'}</span>
            </button>
          </>
        }
        sidebarFooter={
          <div className="font-mono space-y-1">
            <div className="flex items-center gap-1.5">
              <Lock className="w-3 h-3 shrink-0" />
              <span className="truncate">Portal: /i/{activeTenant.slug}</span>
            </div>
            <div>Sync: {wsConnected ? 'Live' : 'Standard'}</div>
          </div>
        }
      >
        <div className="mb-4">
          <RoleWalkthroughCard
            role={resolveHelpRole(authSession, { isDeveloperSession: false })}
            onNavigate={navigate}
          />
        </div>

        {area === 'platform-requests' && (
          <InstitutionalSupportRequests auth={authSession} tenant={activeTenant} />
        )}

        {area === 'profile' && authenticatedUserRecord && (
          <div className="max-w-2xl rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <h2 className="font-display text-lg font-semibold">Institutional Account Profile</h2>
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
              <div>
                <dt className="text-slate-500">Full Name</dt>
                <dd className="font-semibold mt-0.5">{authenticatedUserRecord.name}</dd>
              </div>
              <div>
                <dt className="text-slate-500">Email</dt>
                <dd className="font-mono font-semibold mt-0.5">{authenticatedUserRecord.email}</dd>
              </div>
              <div>
                <dt className="text-slate-500">Active Role(s)</dt>
                <dd className="font-semibold mt-0.5">{roleBreadcrumbLabel}</dd>
              </div>
              <div>
                <dt className="text-slate-500">Institution Portal</dt>
                <dd className="font-mono font-semibold mt-0.5">/i/{activeTenant.slug}</dd>
              </div>
            </dl>
          </div>
        )}

        {area === 'notifications' && (
          <div className="max-w-3xl rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-200 dark:divide-slate-800">
            <div className="px-5 py-3 bg-slate-50 dark:bg-slate-900/60 text-xs font-semibold text-slate-600 dark:text-slate-400">
              Institutional Notifications ({platformState.notifications.length})
            </div>
            {platformState.notifications.length === 0 ? (
              <div className="p-6 text-xs text-slate-500">No notifications recorded for your account yet.</div>
            ) : (
              platformState.notifications.map((n) => (
                <div key={n.id} className="p-4 text-xs space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900 dark:text-white">{n.title}</span>
                    <span className="text-[11px] font-mono text-slate-500">
                      {n.channelBoundary === 'PLATFORM_DEVELOPER_NOTICE'
                        ? 'Platform Notice'
                        : 'Operational'}
                    </span>
                  </div>
                  <p className="text-slate-600 dark:text-slate-400">{n.message}</p>
                </div>
              ))
            )}
          </div>
        )}

        {area === 'settings' && (
          <div className="max-w-2xl rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 text-xs">
            <h2 className="font-display text-lg font-semibold">Institution &amp; Session Settings</h2>
            <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
              Your session is authenticated on the server for <strong>{activeTenant.institutionName}</strong>. Active modules enabled for your campus:
            </p>
            <div className="flex flex-wrap gap-x-3 gap-y-1.5 font-mono text-slate-700 dark:text-slate-300">
              {Object.entries(activeTenant.enabledModules)
                .filter(([, enabled]) => Boolean(enabled))
                .map(([modKey], idx) => (
                  <span key={modKey}>
                    {idx > 0 && <span className="mr-3 text-slate-400">·</span>}
                    {modKey}
                  </span>
                ))}
            </div>
            {isAdminAllowed && (
              <button
                type="button"
                onClick={() => setShowBrandingModal(true)}
                className="rounded-md px-4 py-2 bg-[#1E3A8A] hover:bg-[#172D6B] text-white font-semibold cursor-pointer"
              >
                Configure Institutional Branding &amp; Terminology
              </button>
            )}
          </div>
        )}

        {area === 'chief-warden' && authenticatedUserRecord && (
          <ChiefWardenWorkspace
            state={platformState}
            tenant={activeTenant}
            currentUser={authenticatedUserRecord}
            onApiCall={handleApiCall}
            activeSectionTab={parsedRoute.subSection || 'overview'}
            csrfToken={authSession?.csrfToken}
            onRefreshState={fetchAuthoritativeState}
            onNavigate={navigate}
            onOpenBrandingModal={() => setShowBrandingModal(true)}
          />
        )}

        {area === 'hostel-office' && authenticatedUserRecord && (
          <HostelOfficeWorkspace
            state={platformState}
            tenant={activeTenant}
            currentUser={authenticatedUserRecord}
            onApiCall={handleApiCall}
            activeSectionTab={parsedRoute.subSection || 'overview'}
            onNavigate={navigate}
          />
        )}

        {area === 'warden' && authenticatedUserRecord && (
          <WardenWorkspace
            state={platformState}
            tenant={activeTenant}
            currentUser={authenticatedUserRecord}
            onApiCall={handleApiCall}
            activeSectionTab={parsedRoute.subSection || 'overview'}
            onNavigate={navigate}
          />
        )}

        {area === 'deputy-warden' && authenticatedUserRecord && (
          <DeputyWardenWorkspace
            state={platformState}
            tenant={activeTenant}
            currentUser={authenticatedUserRecord}
            onApiCall={handleApiCall}
            activeSectionTab={parsedRoute.subSection || 'overview'}
            onNavigate={navigate}
          />
        )}

        {area === 'student' && authenticatedUserRecord && activeStudentRecord && (
          <StudentWorkspace
            state={platformState}
            tenant={activeTenant}
            currentUser={authenticatedUserRecord}
            selectedStudent={activeStudentRecord}
            onApiCall={handleApiCall}
            activeSectionTab={parsedRoute.subSection || 'overview'}
            onNavigate={navigate}
          />
        )}
      </AppShell>
    );
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      <OfflineIndicator />

      {feedbackToast && (
        <div
          role="alert"
          className={`fixed bottom-5 right-5 z-50 max-w-md border p-4 shadow-xl flex items-start gap-3 text-xs ${
            feedbackToast.type === 'success'
              ? 'border-emerald-600/40 bg-emerald-950 text-emerald-100'
              : 'border-red-500/50 bg-red-950 text-red-100'
          }`}
        >
          {feedbackToast.type === 'success' ? (
            <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
          )}
          <div className="flex-1">
            <div className="font-semibold font-mono">
              {feedbackToast.type === 'success'
                ? 'CONFIRMED'
                : `POLICY ENFORCEMENT: ${feedbackToast.code}`}
            </div>
            <p className="mt-1 leading-relaxed font-sans">{feedbackToast.message}</p>
            {feedbackToast.type === 'error' && (
              <button
                type="button"
                onClick={() =>
                  setExplainedToastError(
                    feedbackToast.errorDetail || {
                      message: feedbackToast.message,
                      code: feedbackToast.code,
                    }
                  )
                }
                className="mt-2 inline-flex items-center gap-1 font-sans font-semibold underline text-red-100 hover:text-white cursor-pointer"
              >
                <HelpCircle className="w-3 h-3" />
                <span>Understand this error &amp; next steps</span>
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => setFeedbackToast(null)}
            aria-label="Dismiss notification"
            className="p-1 text-slate-400 hover:text-white cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <Drawer
        open={showHelpDrawer}
        onClose={() => setShowHelpDrawer(false)}
        title="Help, Demos & Troubleshooting"
        description="Plain-language documentation, safe simulations, and read-only checks."
      >
        <ChunkErrorBoundary label="Help Center">
          <Suspense
            fallback={<div className="p-6 text-xs text-stone-500">Loading Help Center...</div>}
          >
            <HelpCenter
              platformIdentity={platformState.platformIdentity}
              viewerRole={resolveHelpRole(authSession, {
                isDeveloperSession: authSession?.user.tenantId === '__PLATFORM__',
              })}
              isAuthenticated={Boolean(authSession)}
              isDeveloperSession={authSession?.user.tenantId === '__PLATFORM__'}
              defaultWorkspacePath={
                authSession ? getDefaultWorkspacePath(authSession, platformState) : '/app'
              }
              onNavigate={(path) => {
                setShowHelpDrawer(false);
                navigate(path);
              }}
              embedded
            />
          </Suspense>
        </ChunkErrorBoundary>
      </Drawer>

      <Drawer
        open={Boolean(explainedToastError)}
        onClose={() => setExplainedToastError(null)}
        title="Error Explanation & Recovery"
        description="Plain-language meaning, causes, next steps, and safe issue reporting."
      >
        {explainedToastError && (
          <ErrorExplanationCard
            error={explainedToastError}
            role={resolveHelpRole(authSession, {
              isDeveloperSession: authSession?.user.tenantId === '__PLATFORM__',
            })}
            institutionSlug={activeTenant?.slug}
            routePath={pathname}
            onNavigate={(path) => {
              setExplainedToastError(null);
              navigate(path);
            }}
            compact
          />
        )}
      </Drawer>

      {showBrandingModal && activeTenant && (
        <BrandingAndIdentityModal
          state={platformState}
          activeTenant={activeTenant}
          onClose={() => setShowBrandingModal(false)}
          onApplyBranding={handleApplyBranding}
        />
      )}

      {renderRouteContent()}
    </div>
  );
}
