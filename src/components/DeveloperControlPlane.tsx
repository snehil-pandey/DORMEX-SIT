/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Restricted Platform Developer Portal (/devographics).
 *
 * Trust Boundary Invariants:
 * - Strictly separate from institutional Chief Wardens (Super Admins).
 * - Institutional accounts attempting to view /devographics receive a 403 Trust Boundary Isolated notice.
 * - First-run one-time Platform Owner Claim (POST /api/v1/developer/auth/claim-owner) locks permanently once claimed.
 * - All operational panels fetch exclusively from /api/v1/developer/* with zero fabricated metrics.
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  AuditEvent,
  AuthenticatedSessionInfo,
  PlatformChangeRequest,
  PlatformIdentityConfig,
  PlatformRequestLifecycleState,
  StorageCapabilityContract,
  TenantBrandingConfig,
} from '../domain/types';
import {
  Activity,
  ArrowLeft,
  Boxes,
  Building2,
  CheckCircle2,
  ClipboardCheck,
  Database,
  GitBranch,
  Inbox,
  KeyRound,
  Layers,
  LifeBuoy,
  Lock,
  LogOut,
  Network,
  Plus,
  RefreshCw,
  Server,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Terminal,
  Users,
} from 'lucide-react';
import { AppNavGroup, AppShell } from './ui/DormexUI';
import {
  DevRouteSection,
  getDefaultWorkspacePath,
  getDeveloperNavGroups,
  NavIconKey,
} from '../navigation/routeRegistry';
import { RouteNotFoundView } from './PublicChrome';
import { OperationsCenterPanel } from './control-plane/OperationsCenterPanel';
import { InstitutionLifecyclePanel } from './control-plane/InstitutionLifecyclePanel';
import { OrganizationHierarchyPanel } from './control-plane/OrganizationHierarchyPanel';
import { ApprovalCenterPanel } from './control-plane/ApprovalCenterPanel';
import { PlatformConfigStudioPanel } from './control-plane/PlatformConfigStudioPanel';
import { OperatorsAndSupportPanel } from './control-plane/OperatorsAndSupportPanel';
import { DatabaseAdminPanel } from './control-plane/DatabaseAdminPanel';
import { ThreeTierAccountsPanel } from './control-plane/ThreeTierAccountsPanel';
import { ensureFirebaseServices } from '../lib/firebaseClient';
import { buildCanonicalPublicUrl, getCanonicalAppUrl } from '../lib/canonicalUrl';
import {
  createUserWithEmailAndPassword,
  sendEmailVerification,
  signInWithEmailAndPassword,
} from 'firebase/auth';

const PLATFORM_DEVELOPER_ROLES = new Set([
  'DEVELOPER_OBSERVER',
  'PLATFORM_OWNER',
  'PLATFORM_ADMIN',
  'PLATFORM_APPROVER',
  'PLATFORM_OPERATOR',
  'PLATFORM_AUDITOR',
]);

async function parseApiJsonSafe(res: Response): Promise<Record<string, any> | null> {
  const raw = await res.text();
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Record<string, any>;
  } catch {
    return null;
  }
}

function describeNonJsonFailure(res: Response, endpoint: string): string {
  return `Endpoint ${endpoint} returned a non-JSON response (HTTP ${res.status}). Confirm API routes are deployed and configured.`;
}

export type { DevRouteSection };

interface DeveloperControlPlaneProps {
  platformIdentity: PlatformIdentityConfig;
  currentAuth: AuthenticatedSessionInfo | null;
  routeSection?: DevRouteSection;
  routeRequestId?: string;
  routeNotFoundPath?: string;
  onDeveloperAuthenticated: (auth: AuthenticatedSessionInfo) => void;
  onLogout: () => Promise<void>;
  onNavigate: (path: string) => void;
}

interface DevAccessRequestRow {
  id: string;
  requestRef: string;
  institutionName: string;
  requestedSlug: string;
  institutionType: string;
  officialEmail: string;
  contactFullName: string;
  contactRoleTitle: string;
  estimatedStudents: number;
  estimatedBuildings: number;
  desiredModules: string[];
  notes: string;
  status: string;
  submittedAt: string;
  reviewDecisionNotes: string | null;
  provisionedSlug: string | null;
}

interface DevInstitutionRow extends TenantBrandingConfig {
  stats?: {
    buildingsCount: number;
    usersCount: number;
    studentsCount: number;
    openRequestsCount: number;
  };
}

export const DeveloperControlPlane: React.FC<DeveloperControlPlaneProps> = ({
  platformIdentity,
  currentAuth,
  routeSection = 'overview',
  routeRequestId,
  routeNotFoundPath,
  onDeveloperAuthenticated,
  onLogout,
  onNavigate,
}) => {
  const isPlatformDeveloper =
    Boolean(currentAuth) &&
    currentAuth?.user.tenantId === '__PLATFORM__' &&
    PLATFORM_DEVELOPER_ROLES.has(currentAuth?.user.canonicalRole || '');

  const isInstitutionalUserBlocked = Boolean(currentAuth) && !isPlatformDeveloper;

  // Developer Auth Gate state
  const [authStatusLoading, setAuthStatusLoading] = useState(!isPlatformDeveloper);
  const [authStatusError, setAuthStatusError] = useState<string | null>(null);
  const [ownerConfigured, setOwnerConfigured] = useState<boolean>(true);
  const [authMode, setAuthMode] = useState<'express_session' | 'firebase_auth'>('express_session');
  const [bootstrapConfigured, setBootstrapConfigured] = useState<boolean>(true);
  const [bootstrapMode, setBootstrapMode] = useState<string>('none');
  const [statusWarning, setStatusWarning] = useState<string | null>(null);
  const [claimName, setClaimName] = useState('');
  const [claimEmail, setClaimEmail] = useState('');
  const [claimPassword, setClaimPassword] = useState('');
  const [claimBootstrapSecret, setClaimBootstrapSecret] = useState('');
  const [authViewMode, setAuthViewMode] = useState<'login' | 'accept-invite'>('login');
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteToken, setInviteToken] = useState('');
  const [invitePassword, setInvitePassword] = useState('');
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authInfo, setAuthInfo] = useState<string | null>(null);
  const [claimAccountMode, setClaimAccountMode] = useState<'create' | 'existing'>('existing');
  const [pendingVerificationEmail, setPendingVerificationEmail] = useState<string | null>(null);

  // Active Developer Console state (synced with /dev/* URL)
  const [activeTab, setActiveTab] = useState<DevRouteSection>(routeSection);
  const [loadingData, setLoadingData] = useState(false);
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [overview, setOverview] = useState<any>(null);
  const [health, setHealth] = useState<any>(null);
  const [accessRequests, setAccessRequests] = useState<DevAccessRequestRow[]>([]);
  const [institutions, setInstitutions] = useState<DevInstitutionRow[]>([]);
  const [platformRequests, setPlatformRequests] = useState<PlatformChangeRequest[]>([]);
  const [selectedReqId, setSelectedReqId] = useState<string | null>(routeRequestId || null);
  const [storageCaps, setStorageCaps] = useState<StorageCapabilityContract[]>([]);
  const [moduleCatalog, setModuleCatalog] = useState<
    { key: string; label: string; enabledInstitutionCount: number }[]
  >([]);
  const [auditLogs, setAuditLogs] = useState<AuditEvent[]>([]);

  useEffect(() => {
    setActiveTab(routeSection);
  }, [routeSection]);

  useEffect(() => {
    if (routeRequestId) {
      setSelectedReqId(routeRequestId);
    }
  }, [routeRequestId]);

  // Institution Provisioning form state
  const [showProvisionForm, setShowProvisionForm] = useState(false);
  const [provSourceReqId, setProvSourceReqId] = useState<string | null>(null);
  const [provInstName, setProvInstName] = useState('');
  const [provSlug, setProvSlug] = useState('');
  const [provDisplayName, setProvDisplayName] = useState('');
  const [provLogoText, setProvLogoText] = useState('');
  const [provAdminName, setProvAdminName] = useState('');
  const [provAdminEmail, setProvAdminEmail] = useState('');
  const [provAdminPassword, setProvAdminPassword] = useState('');
  const [provisionedCreds, setProvisionedCreds] = useState<{
    institutionName: string;
    slug: string;
    email: string;
    temporaryPassword: string;
    loginPath: string;
  } | null>(null);

  // Platform Request Triage state
  const [triageState, setTriageState] = useState<PlatformRequestLifecycleState>('UNDER_REVIEW');
  const [triageNote, setTriageNote] = useState('');
  const [triageReply, setTriageReply] = useState('');
  const [triagePrUrl, setTriagePrUrl] = useState('');

  // Audit filter & live SHA-256 hash chain verification
  const [auditCorrFilter, setAuditCorrFilter] = useState('');
  const [chainVerification, setChainVerification] = useState<any>(null);
  const [verifyingChain, setVerifyingChain] = useState(false);

  const handleVerifyAuditChain = async () => {
    setVerifyingChain(true);
    try {
      const res = await fetch('/api/v1/developer/control-plane/audit/verify-chain', {
        credentials: 'include',
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setBanner({ type: 'err', text: data.error?.message || 'Audit hash-chain verification failed.' });
      } else {
        setChainVerification(data);
        setBanner({
          type: data.allChainsValid ? 'ok' : 'err',
          text: data.allChainsValid
            ? `SHA-256 audit hash-chain verified across ${data.reports?.length ?? 0} tenant ledgers.`
            : 'Audit hash-chain integrity mismatch detected.',
        });
      }
    } catch (err) {
      setBanner({ type: 'err', text: (err as Error).message });
    } finally {
      setVerifyingChain(false);
    }
  };

  useEffect(() => {
    if (isPlatformDeveloper || isInstitutionalUserBlocked) {
      setAuthStatusLoading(false);
      return;
    }
    let cancelled = false;
    setAuthStatusLoading(true);
    setAuthStatusError(null);
    fetch('/api/v1/developer/auth/status', { credentials: 'include' })
      .then(async (r) => {
        const d = await parseApiJsonSafe(r);
        if (cancelled) return;
        if (!d) {
          setAuthStatusError(describeNonJsonFailure(r, '/api/v1/developer/auth/status'));
          return;
        }
        if (!r.ok || !d.ok) {
          setAuthStatusError(
            d.error?.message || `Unable to check developer auth status (HTTP ${r.status}).`
          );
          return;
        }
        setOwnerConfigured(Boolean(d.ownerConfigured));
        setAuthMode(d.authMode === 'firebase_auth' ? 'firebase_auth' : 'express_session');
        setBootstrapConfigured(d.bootstrapConfigured !== false);
        setBootstrapMode(typeof d.bootstrapMode === 'string' ? d.bootstrapMode : 'none');
        setStatusWarning(typeof d.warning === 'string' && d.warning ? d.warning : null);
        if (
          d.authenticated &&
          d.trustBoundary === 'PLATFORM_DEVELOPER' &&
          d.auth
        ) {
          onDeveloperAuthenticated(d.auth);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setAuthStatusError(
            (err as Error).message || 'Network error reaching /api/v1/developer/auth/status.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setAuthStatusLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isPlatformDeveloper, isInstitutionalUserBlocked, onDeveloperAuthenticated]);

  const loadDeveloperData = useCallback(async () => {
    if (!isPlatformDeveloper) return;
    setLoadingData(true);
    try {
      const safeGet = async (url: string) => {
        const res = await fetch(url, { credentials: 'include' });
        const data = await parseApiJsonSafe(res);
        return data ?? { ok: false };
      };
      const [ovRes, hlRes, arRes, inRes, prRes, modRes, auRes] = await Promise.all([
        safeGet('/api/v1/developer/overview'),
        safeGet('/api/v1/developer/health'),
        safeGet('/api/v1/developer/institution-requests'),
        safeGet('/api/v1/developer/institutions'),
        safeGet('/api/v1/developer/requests'),
        safeGet('/api/v1/developer/modules'),
        safeGet('/api/v1/developer/audit?limit=80'),
      ]);
      if (ovRes.ok) setOverview(ovRes.overview);
      if (hlRes.ok) setHealth(hlRes.health);
      if (arRes.ok) setAccessRequests(arRes.institutionRequests || []);
      if (inRes.ok) setInstitutions(inRes.institutions || []);
      if (prRes.ok) {
        setPlatformRequests(prRes.requests || []);
        if (!selectedReqId && prRes.requests?.length > 0) {
          setSelectedReqId(prRes.requests[0].id);
        }
      }
      if (modRes.ok) {
        setStorageCaps(modRes.storageCapabilities || []);
        setModuleCatalog(modRes.modules || []);
      }
      if (auRes.ok) setAuditLogs(auRes.auditTrail || []);
    } catch (err) {
      setBanner({ type: 'err', text: (err as Error).message || 'Failed to load developer data.' });
    } finally {
      setLoadingData(false);
    }
  }, [isPlatformDeveloper, selectedReqId]);

  useEffect(() => {
    void loadDeveloperData();
  }, [loadDeveloperData]);

  useEffect(() => {
    if (isPlatformDeveloper || isInstitutionalUserBlocked || ownerConfigured || authMode !== 'firebase_auth') {
      return;
    }
    let cancelled = false;
    ensureFirebaseServices()
      .then(async (services) => {
        if (cancelled || !services?.auth.currentUser) return;
        const user = services.auth.currentUser;
        await user.reload().catch(() => {});
        if (cancelled) return;
        if (user.email) {
          setClaimEmail((prev) => prev || user.email || '');
        }
        if (user.emailVerified) {
          setPendingVerificationEmail(null);
          setAuthInfo(`Signed in as ${user.email || 'your account'} (email verified). Submit below to finish claiming ownership.`);
        } else {
          setPendingVerificationEmail(user.email || null);
          setAuthInfo(`Confirmation email pending for ${user.email || 'your account'}. Click the link in your inbox, then press "Check Verification & Claim".`);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isPlatformDeveloper, isInstitutionalUserBlocked, ownerConfigured, authMode]);

  const sendOwnerVerificationEmail = async (user: NonNullable<Awaited<ReturnType<typeof ensureFirebaseServices>>>['auth']['currentUser']) => {
    if (!user) return;
    const continueUrl = getCanonicalAppUrl() ? buildCanonicalPublicUrl('/devographics') : null;
    try {
      if (continueUrl) {
        await sendEmailVerification(user, { url: continueUrl, handleCodeInApp: false });
      } else {
        await sendEmailVerification(user);
      }
    } catch {
      // Fallback when Firebase Auth Authorized Domains has not yet added the continue URL origin
      await sendEmailVerification(user);
    }
  };

  const submitOwnerClaimRequest = async (idToken?: string) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const bodyPayload: Record<string, unknown> = {
      name: claimName.trim() || 'Platform Owner',
    };
    if (claimBootstrapSecret.trim()) {
      bodyPayload.bootstrapSecret = claimBootstrapSecret.trim();
    }
    if (authMode === 'firebase_auth') {
      const cleanToken = typeof idToken === 'string' ? idToken.trim() : '';
      if (!cleanToken) {
        setAuthError('Firebase Authentication did not return a valid ID token. Sign in and retry.');
        return false;
      }
      // Strictly pass the verified Firebase ID token via Authorization Bearer header.
      // Never send password, untrusted email, or duplicate idToken in the JSON body.
      headers.Authorization = `Bearer ${cleanToken}`;
    } else {
      bodyPayload.email = claimEmail.trim();
      bodyPayload.password = claimPassword;
    }

    const res = await fetch('/api/v1/developer/auth/claim-owner', {
      method: 'POST',
      headers,
      credentials: 'include',
      body: JSON.stringify(bodyPayload),
    });
    const data = await parseApiJsonSafe(res);
    if (!data) {
      setAuthError(describeNonJsonFailure(res, '/api/v1/developer/auth/claim-owner'));
      return false;
    }
    if (!res.ok || !data.ok) {
      if (data.error?.code === 'EMAIL_NOT_VERIFIED') {
        setPendingVerificationEmail(claimEmail.trim() || null);
      }
      const baseMsg = data.error?.message || 'Unable to claim platform developer ownership.';
      const refId = typeof data.error?.correlationId === 'string' ? data.error.correlationId : '';
      setAuthError(
        refId && !baseMsg.includes(refId) ? `${baseMsg} (Ref: ${refId})` : baseMsg
      );
      return false;
    }

    let finalAuth = data.auth;
    if (authMode === 'firebase_auth' && data.requiresTokenRefresh) {
      const services = await ensureFirebaseServices();
      const activeUser = services?.auth.currentUser;
      if (!activeUser) {
        setAuthError(
          'Ownership was claimed, but no active Firebase Auth session was found to refresh claims. Sign in again to open the Control Plane.'
        );
        return false;
      }
      const freshToken = await activeUser.getIdToken(true).catch(() => null);
      if (typeof freshToken !== 'string' || !freshToken.trim()) {
        setAuthError(
          'Ownership was claimed, but refreshing your Firebase ID token failed. Sign in again to open the Control Plane.'
        );
        return false;
      }
      const loginRes = await fetch('/api/v1/developer/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${freshToken.trim()}`,
        },
        credentials: 'include',
        body: JSON.stringify({}),
      }).catch(() => null);
      if (!loginRes) {
        setAuthError(
          'Ownership was claimed, but establishing your verified Platform Owner session failed due to a network error. Sign in again.'
        );
        return false;
      }
      const loginData = await parseApiJsonSafe(loginRes);
      if (
        !loginRes.ok ||
        !loginData?.ok ||
        loginData.trustBoundary !== 'PLATFORM_DEVELOPER' ||
        !loginData.auth
      ) {
        const msg =
          loginData?.error?.message ||
          'Ownership was claimed, but the server could not verify your refreshed Platform Owner session. Sign in again.';
        const refId =
          typeof loginData?.error?.correlationId === 'string'
            ? loginData.error.correlationId
            : '';
        setAuthError(refId && !msg.includes(refId) ? `${msg} (Ref: ${refId})` : msg);
        return false;
      }
      finalAuth = loginData.auth;
    }

    setPendingVerificationEmail(null);
    setAuthInfo(null);
    onDeveloperAuthenticated(finalAuth);
    return true;
  };

  const handleResendVerificationEmail = async () => {
    setAuthError(null);
    setAuthInfo(null);
    setAuthSubmitting(true);
    try {
      const services = await ensureFirebaseServices();
      if (!services) {
        setAuthError('Firebase client configuration is unavailable. Verify your deployment settings.');
        return;
      }
      let user = services.auth.currentUser;
      if (!user && claimEmail.trim() && claimPassword) {
        const cred = await signInWithEmailAndPassword(services.auth, claimEmail.trim(), claimPassword);
        user = cred.user;
      }
      if (!user) {
        setAuthError('Sign in with your email and password first so we can resend the confirmation email.');
        return;
      }
      await user.reload().catch(() => {});
      if (user.emailVerified) {
        setPendingVerificationEmail(null);
        setAuthInfo('Your email is already verified. Press "Check Verification & Claim" to finish setup.');
        return;
      }
      await sendOwnerVerificationEmail(user);
      setPendingVerificationEmail(user.email || claimEmail.trim());
      setAuthInfo(`A fresh confirmation email was sent to ${user.email || claimEmail.trim()}. Check your inbox and spam folder.`);
    } catch (err: any) {
      setAuthError(err?.message || 'Unable to resend confirmation email right now.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleCheckVerificationAndClaim = async () => {
    setAuthError(null);
    setAuthInfo(null);
    setAuthSubmitting(true);
    try {
      const services = await ensureFirebaseServices();
      if (!services) {
        setAuthError('Firebase client configuration is unavailable. Verify your deployment settings.');
        return;
      }
      let user = services.auth.currentUser;
      if (!user && claimEmail.trim() && claimPassword) {
        const cred = await signInWithEmailAndPassword(services.auth, claimEmail.trim(), claimPassword);
        user = cred.user;
      }
      if (!user) {
        setAuthError('Sign in with your email and password first to verify your account.');
        return;
      }
      await user.reload();
      if ((bootstrapMode === 'email_only' || bootstrapMode === 'email_and_secret') && !user.emailVerified) {
        setPendingVerificationEmail(user.email || claimEmail.trim());
        setAuthInfo('Your email is not marked verified yet. Click the link inside your confirmation email, then try again.');
        return;
      }
      const idToken = await user.getIdToken(true);
      if (typeof idToken !== 'string' || !idToken.trim()) {
        setAuthError('Firebase Authentication did not return a valid ID token. Sign in again and retry.');
        return;
      }
      await submitOwnerClaimRequest(idToken);
    } catch (err: any) {
      setAuthError(err?.message || 'Unable to check verification status.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleClaimOwner = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthInfo(null);
    setAuthSubmitting(true);
    try {
      if (authMode === 'firebase_auth') {
        const services = await ensureFirebaseServices();
        if (!services) {
          setAuthError('Firebase client configuration is unavailable. Verify your deployment settings.');
          return;
        }
        const normalizedEmail = claimEmail.trim().toLowerCase();
        const needsVerifiedEmail = bootstrapMode === 'email_only' || bootstrapMode === 'email_and_secret';

        let user =
          services.auth.currentUser &&
          (services.auth.currentUser.email || '').toLowerCase() === normalizedEmail
            ? services.auth.currentUser
            : null;

        if (claimAccountMode === 'create' && !user) {
          try {
            const created = await createUserWithEmailAndPassword(
              services.auth,
              normalizedEmail,
              claimPassword
            );
            user = created.user;
          } catch (createErr: any) {
            if (String(createErr?.code || '') === 'auth/email-already-in-use') {
              setClaimAccountMode('existing');
              setAuthInfo('An account already exists for this email. Switch to "Sign In & Claim" and submit with your password.');
              return;
            }
            setAuthError(createErr?.message || 'Unable to create Firebase Auth account.');
            return;
          }
          if (!user.emailVerified) {
            await sendOwnerVerificationEmail(user).catch(() => {});
            setPendingVerificationEmail(user.email || normalizedEmail);
            setClaimAccountMode('existing');
            if (needsVerifiedEmail) {
              setAuthInfo(
                `Confirmation email sent to ${user.email || normalizedEmail}. Click the link in your inbox, then press "Check Verification & Claim".`
              );
              return;
            }
          }
        } else if (!user) {
          try {
            const signedIn = await signInWithEmailAndPassword(
              services.auth,
              normalizedEmail,
              claimPassword
            );
            user = signedIn.user;
          } catch (signInErr: any) {
            const code = String(signInErr?.code || '');
            if (code === 'auth/user-not-found') {
              setClaimAccountMode('create');
              setAuthError('No account found for this email yet. Switch to "Create Account" to register and send a confirmation email.');
            } else if (code === 'auth/invalid-credential' || code === 'auth/wrong-password') {
              setAuthError('Invalid email or password. If you have not registered this email yet, switch to "Create Account".');
            } else {
              setAuthError(signInErr?.message || 'Unable to sign in with Firebase Auth.');
            }
            return;
          }
        }

        const activeUser = services.auth.currentUser || user;
        if (!activeUser) {
          setAuthError('Sign in with Firebase Authentication first before claiming ownership.');
          return;
        }
        await activeUser.reload().catch(() => {});
        if (needsVerifiedEmail && !activeUser.emailVerified) {
          setPendingVerificationEmail(activeUser.email || normalizedEmail);
          setAuthInfo(
            'Your email address has not been confirmed yet. Open the link in your confirmation email, then press "Check Verification & Claim".'
          );
          return;
        }
        const idToken = await activeUser.getIdToken(true);
        if (typeof idToken !== 'string' || !idToken.trim()) {
          setAuthError('Firebase Authentication did not return a valid ID token. Sign in again and retry.');
          return;
        }
        await submitOwnerClaimRequest(idToken);
        return;
      }

      await submitOwnerClaimRequest(undefined);
    } catch (err) {
      setAuthError((err as Error).message || 'Network error.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleDeveloperLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthSubmitting(true);
    try {
      const res = await fetch('/api/v1/developer/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ email: loginEmail, password: loginPassword }),
      });
      const data = await parseApiJsonSafe(res);
      if (!data) {
        setAuthError(describeNonJsonFailure(res, '/api/v1/developer/auth/login'));
      } else if (!res.ok || !data.ok) {
        setAuthError(data.error?.message || 'Invalid developer credentials.');
      } else {
        onDeveloperAuthenticated(data.auth);
      }
    } catch (err) {
      setAuthError((err as Error).message || 'Network error.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleAcceptPlatformInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthSubmitting(true);
    try {
      const res = await fetch('/api/v1/developer/auth/accept-invite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          email: inviteEmail,
          invitationToken: inviteToken,
          password: invitePassword,
        }),
      });
      const data = await parseApiJsonSafe(res);
      if (!data) {
        setAuthError(describeNonJsonFailure(res, '/api/v1/developer/auth/accept-invite'));
      } else if (!res.ok || !data.ok) {
        setAuthError(data.error?.message || 'Unable to activate invitation token.');
      } else {
        onDeveloperAuthenticated(data.auth);
      }
    } catch (err) {
      setAuthError((err as Error).message || 'Network error.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleReviewAccessRequest = async (reqId: string, status: 'UNDER_REVIEW' | 'APPROVED' | 'REJECTED') => {
    if (!currentAuth) return;
    setBanner(null);
    const res = await fetch(`/api/v1/developer/institution-requests/${encodeURIComponent(reqId)}/review`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': currentAuth.csrfToken,
      },
      credentials: 'include',
      body: JSON.stringify({ status }),
    });
    const data = await parseApiJsonSafe(res);
    if (!data) {
      setBanner({ type: 'err', text: describeNonJsonFailure(res, `/api/v1/developer/institution-requests/${reqId}/review`) });
    } else if (res.ok && data.ok) {
      setBanner({ type: 'ok', text: `Access request marked ${status}.` });
      await loadDeveloperData();
    } else {
      setBanner({ type: 'err', text: data.error?.message || 'Failed to review request.' });
    }
  };

  const startProvisionFromRequest = (req: DevAccessRequestRow) => {
    setProvSourceReqId(req.id);
    setProvInstName(req.institutionName);
    setProvSlug(req.requestedSlug);
    setProvDisplayName(`${req.institutionName} Accommodation Portal`);
    setProvLogoText(req.requestedSlug.toUpperCase().slice(0, 4));
    setProvAdminName(req.contactFullName);
    setProvAdminEmail(req.officialEmail);
    setProvAdminPassword('');
    setProvisionedCreds(null);
    setShowProvisionForm(true);
  };

  const handleProvisionInstitution = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentAuth) return;
    setBanner(null);
    const res = await fetch('/api/v1/developer/institutions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': currentAuth.csrfToken,
      },
      credentials: 'include',
      body: JSON.stringify({
        sourceRequestId: provSourceReqId || undefined,
        institutionName: provInstName,
        slug: provSlug,
        systemDisplayName: provDisplayName || undefined,
        institutionLogoText: provLogoText || undefined,
        adminFullName: provAdminName,
        adminEmail: provAdminEmail,
        adminPassword: provAdminPassword || undefined,
      }),
    });
    const data = await res.json();
    if (res.ok && data.ok) {
      setProvisionedCreds({
        institutionName: data.institution.institutionName,
        slug: data.institution.slug,
        email: data.initialAdmin.email,
        temporaryPassword: data.initialAdmin.temporaryPassword,
        loginPath: data.initialAdmin.loginPath,
      });
      setShowProvisionForm(false);
      setBanner({
        type: 'ok',
        text: `Provisioned '${data.institution.institutionName}' at /i/${data.institution.slug}/login.`,
      });
      await loadDeveloperData();
    } else {
      setBanner({ type: 'err', text: data.error?.message || 'Provisioning failed.' });
    }
  };

  const handleToggleInstitutionLifecycle = async (tenantId: string, action: 'suspend' | 'activate') => {
    if (!currentAuth) return;
    const res = await fetch(
      `/api/v1/developer/institutions/${encodeURIComponent(tenantId)}/${action}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': currentAuth.csrfToken,
        },
        credentials: 'include',
        body: JSON.stringify({
          reason: action === 'suspend' ? 'Suspended via /devographics portal.' : 'Reactivated via /devographics portal.',
        }),
      }
    );
    const data = await res.json();
    if (res.ok && data.ok) {
      setBanner({ type: 'ok', text: `Institution lifecycle updated to ${data.institution.lifecycleState}.` });
      await loadDeveloperData();
    } else {
      setBanner({ type: 'err', text: data.error?.message || 'Unable to update institution status.' });
    }
  };

  const handleDeveloperHandoverAction = async (
    tenantId: string,
    action: 'validate' | 'initiate' | 'request-support'
  ) => {
    if (!currentAuth) return;
    const url =
      action === 'request-support'
        ? `/api/v1/developer/institutions/${encodeURIComponent(tenantId)}/support-access/request`
        : `/api/v1/developer/institutions/${encodeURIComponent(tenantId)}/handover/${action}`;
    const body =
      action === 'request-support'
        ? {
            purpose: 'Time-limited technical diagnostics requested via Developer Control Plane.',
            scope: 'READ_DIAGNOSTICS',
            durationMinutes: 60,
          }
        : { notes: `Executed ${action} from Developer Control Plane.` };
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': currentAuth.csrfToken,
      },
      credentials: 'include',
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (res.ok && data.ok) {
      setBanner({
        type: 'ok',
        text:
          action === 'request-support'
            ? 'Submitted time-limited support access request awaiting institutional Chief Warden approval.'
            : `Handover transition '${action}' completed cleanly.`,
      });
      await loadDeveloperData();
    } else {
      setBanner({ type: 'err', text: data.message || data.error?.message || 'Handover action failed.' });
    }
  };

  const handleUpdatePlatformRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentAuth || !selectedReqId) return;
    const res = await fetch(`/api/v1/developer/requests/${encodeURIComponent(selectedReqId)}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': currentAuth.csrfToken,
      },
      credentials: 'include',
      body: JSON.stringify({
        lifecycleState: triageState,
        internalNote: triageNote || undefined,
        publicReply: triageReply || undefined,
        pullRequestUrl: triagePrUrl || undefined,
      }),
    });
    const data = await res.json();
    if (res.ok && data.ok) {
      setTriageNote('');
      setTriageReply('');
      setTriagePrUrl('');
      setBanner({ type: 'ok', text: `Updated ${data.request.requestRef} to ${data.request.lifecycleState}.` });
      await loadDeveloperData();
    } else {
      setBanner({ type: 'err', text: data.error?.message || 'Update failed.' });
    }
  };

  const handleRetryGitHubSync = async (reqId: string) => {
    if (!currentAuth) return;
    const res = await fetch(`/api/v1/developer/requests/${encodeURIComponent(reqId)}/sync-github`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': currentAuth.csrfToken,
      },
      credentials: 'include',
    });
    const data = await res.json();
    if (res.ok && data.ok) {
      setBanner({
        type: 'ok',
        text: `GitHub sync status: ${data.githubSync.syncStatus}${data.githubSync.lastSyncError ? ` — ${data.githubSync.lastSyncError}` : ''}`,
      });
      await loadDeveloperData();
    } else {
      setBanner({ type: 'err', text: data.error?.message || 'GitHub sync retry failed.' });
    }
  };

  const handleExportPortableJson = async () => {
    const res = await fetch('/api/developer/export-json', { credentials: 'include' });
    const data = await res.json();
    if (res.ok) {
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `dormex-portable-export-${Date.now()}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setBanner({ type: 'ok', text: 'Redacted portable JSON archive exported.' });
    }
  };

  // ============================================================================
  // GATE 1: INSTITUTIONAL ACCOUNT BLOCKED (403 TRUST BOUNDARY)
  // ============================================================================
  if (isInstitutionalUserBlocked && currentAuth) {
    const returnWorkspacePath = getDefaultWorkspacePath(currentAuth);
    return (
      <div className="min-h-screen bg-[#F8FAFC] dark:bg-[#020617] flex items-center justify-center p-6">
        <div className="max-w-lg w-full border border-rose-300 dark:border-rose-900 bg-white dark:bg-slate-950 p-8 space-y-5">
          <div className="flex items-center gap-2.5 text-rose-700 dark:text-rose-400 font-mono text-xs font-bold uppercase">
            <ShieldAlert className="w-5 h-5" />
            <span>403 · Restricted Platform Developer Boundary</span>
          </div>
          <h1 className="font-serif text-2xl text-slate-950 dark:text-white">
            Institutional accounts cannot access /dev or /devographics.
          </h1>
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            You are currently authenticated inside institutional tenant{' '}
            <strong className="font-mono">{currentAuth.tenant.slug}</strong> as{' '}
            <strong className="font-mono">{currentAuth.user.canonicalRole}</strong>. Institutional Chief Wardens and administrators are strictly isolated from platform developer operations.
          </p>
          <div className="flex flex-wrap gap-3 pt-2">
            <button
              type="button"
              onClick={() => onNavigate(returnWorkspacePath)}
              className="px-4 py-2 bg-slate-950 dark:bg-white text-white dark:text-slate-950 text-xs font-semibold cursor-pointer"
            >
              Return to Institutional Workspace ({returnWorkspacePath})
            </button>
            <button
              type="button"
              onClick={() => void onLogout()}
              className="px-4 py-2 border border-slate-300 dark:border-slate-700 text-xs font-semibold cursor-pointer"
            >
              Sign Out Institutional Session
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ============================================================================
  // GATE 2: DEVELOPER AUTHENTICATION OR ONE-TIME FIRST-RUN OWNER CLAIM
  // ============================================================================
  if (!isPlatformDeveloper) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] dark:bg-[#020617] flex items-center justify-center p-6">
        <div className="max-w-md w-full border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-8 space-y-6">
          <div className="flex items-center justify-between">
            <span className="font-mono text-xs font-bold uppercase tracking-wider text-slate-900 dark:text-white">
              {platformIdentity.productName} · /devographics
            </span>
            <Lock className="w-4 h-4 text-slate-500" />
          </div>

          {authStatusLoading ? (
            <div className="text-xs font-mono text-slate-500">Verifying platform developer boundary...</div>
          ) : authStatusError ? (
            <div role="alert" className="space-y-3 p-4 border border-rose-300 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-800 dark:text-rose-200">
              <div className="font-mono font-bold uppercase">Developer Auth Endpoint Error</div>
              <p className="leading-relaxed">{authStatusError}</p>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="px-3 py-1.5 bg-rose-800 text-white text-xs font-semibold cursor-pointer"
              >
                Retry Verification
              </button>
            </div>
          ) : !ownerConfigured ? (
            <form onSubmit={handleClaimOwner} className="space-y-4">
              <div>
                <h1 className="font-serif text-2xl text-slate-950 dark:text-white">
                  Claim Platform Developer Ownership
                </h1>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-1.5 leading-relaxed">
                  {authMode === 'firebase_auth'
                    ? 'First-run initialization: verify your Firebase Auth account and authorized bootstrap configuration. Once claimed, this setup flow locks permanently.'
                    : 'First-run initialization: set the primary platform developer credentials. Once claimed, this setup flow locks permanently.'}
                </p>
              </div>
              {statusWarning && (
                <div role="status" className="p-3 border border-amber-300 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-900 dark:text-amber-200">
                  {statusWarning}
                </div>
              )}
              {authMode === 'firebase_auth' && !bootstrapConfigured && (
                <div role="alert" className="p-3 border border-amber-300 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
                  <strong>Bootstrap locked:</strong> Configure the authorized owner email and/or one-time bootstrap secret in your deployment environment variables before claiming ownership.
                </div>
              )}
              {authMode === 'firebase_auth' && bootstrapConfigured && (
                <div className="flex border-b border-slate-200 dark:border-slate-800 font-mono text-[11px]">
                  <button
                    type="button"
                    onClick={() => {
                      setClaimAccountMode('existing');
                      setAuthError(null);
                    }}
                    className={`flex-1 py-2 border-b-2 cursor-pointer ${
                      claimAccountMode === 'existing'
                        ? 'border-slate-950 dark:border-white font-bold text-slate-950 dark:text-white'
                        : 'border-transparent text-slate-500'
                    }`}
                  >
                    Sign In &amp; Claim
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setClaimAccountMode('create');
                      setAuthError(null);
                    }}
                    className={`flex-1 py-2 border-b-2 cursor-pointer ${
                      claimAccountMode === 'create'
                        ? 'border-slate-950 dark:border-white font-bold text-slate-950 dark:text-white'
                        : 'border-transparent text-slate-500'
                    }`}
                  >
                    Create Account
                  </button>
                </div>
              )}
              {authInfo && (
                <div role="status" className="p-3 border border-blue-300 bg-blue-50 dark:bg-blue-950/30 text-xs text-blue-900 dark:text-blue-200 leading-relaxed">
                  {authInfo}
                </div>
              )}
              {authError && (
                <div role="alert" className="p-3 border border-rose-300 bg-rose-50 text-xs text-rose-800">
                  {authError}
                </div>
              )}
              {authMode === 'firebase_auth' && pendingVerificationEmail && (
                <div className="p-3 border border-amber-300 bg-amber-50 dark:bg-amber-950/30 space-y-2 text-xs text-amber-900 dark:text-amber-200">
                  <p className="leading-relaxed">
                    Waiting for email confirmation for <strong>{pendingVerificationEmail}</strong>.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={authSubmitting}
                      onClick={handleCheckVerificationAndClaim}
                      className="px-3 py-1.5 bg-slate-950 dark:bg-white text-white dark:text-slate-950 font-semibold cursor-pointer disabled:opacity-50"
                    >
                      Check Verification &amp; Claim
                    </button>
                    <button
                      type="button"
                      disabled={authSubmitting}
                      onClick={handleResendVerificationEmail}
                      className="px-3 py-1.5 border border-amber-700 text-amber-900 dark:text-amber-200 font-semibold cursor-pointer disabled:opacity-50"
                    >
                      Resend Confirmation Email
                    </button>
                  </div>
                </div>
              )}
              <div>
                <label htmlFor="dev-claim-name" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
                  Developer Full Name *
                </label>
                <input
                  id="dev-claim-name"
                  type="text"
                  required
                  value={claimName}
                  onChange={(e) => setClaimName(e.target.value)}
                  placeholder="Lead Platform Engineer"
                  className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </div>
              <div>
                <label htmlFor="dev-claim-email" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
                  Developer Email *
                </label>
                <input
                  id="dev-claim-email"
                  type="email"
                  required
                  value={claimEmail}
                  onChange={(e) => setClaimEmail(e.target.value)}
                  placeholder="platform.owner@dormex.dev"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </div>
              <div>
                <label htmlFor="dev-claim-pass" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
                  {authMode === 'firebase_auth'
                    ? 'Firebase Auth Password (10+ chars) *'
                    : 'Master Password (10+ chars) *'}
                </label>
                <input
                  id="dev-claim-pass"
                  type="password"
                  required
                  minLength={10}
                  value={claimPassword}
                  onChange={(e) => setClaimPassword(e.target.value)}
                  placeholder="Minimum 10 characters"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </div>
              {(bootstrapMode === 'secret_only' || bootstrapMode === 'email_and_secret') && (
                <div>
                  <label htmlFor="dev-claim-secret" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
                    One-Time Bootstrap Secret *
                  </label>
                  <input
                    id="dev-claim-secret"
                    type="password"
                    required
                    value={claimBootstrapSecret}
                    onChange={(e) => setClaimBootstrapSecret(e.target.value)}
                    placeholder="Enter configured one-time bootstrap secret"
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                </div>
              )}
              <button
                type="submit"
                disabled={authSubmitting || (authMode === 'firebase_auth' && !bootstrapConfigured)}
                className="w-full py-2.5 bg-slate-950 hover:bg-slate-800 disabled:opacity-50 dark:bg-white dark:text-slate-950 text-white text-xs font-semibold cursor-pointer"
              >
                {authSubmitting
                  ? claimAccountMode === 'create' && authMode === 'firebase_auth'
                    ? 'Creating Account...'
                    : 'Claiming Ownership...'
                  : claimAccountMode === 'create' && authMode === 'firebase_auth'
                    ? 'Create Account & Send Confirmation Email'
                    : 'Claim Ownership & Open /devographics'}
              </button>
            </form>
          ) : (
            <div className="space-y-4">
              <div className="flex border-b border-slate-200 dark:border-slate-800 font-mono text-[11px]">
                <button
                  type="button"
                  onClick={() => {
                    setAuthViewMode('login');
                    setAuthError(null);
                  }}
                  className={`flex-1 py-2 border-b-2 cursor-pointer ${
                    authViewMode === 'login'
                      ? 'border-slate-950 dark:border-white font-bold text-slate-950 dark:text-white'
                      : 'border-transparent text-slate-500'
                  }`}
                >
                  Staff Sign In
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAuthViewMode('accept-invite');
                    setAuthError(null);
                  }}
                  className={`flex-1 py-2 border-b-2 cursor-pointer ${
                    authViewMode === 'accept-invite'
                      ? 'border-slate-950 dark:border-white font-bold text-slate-950 dark:text-white'
                      : 'border-transparent text-slate-500'
                  }`}
                >
                  Accept Staff Invitation
                </button>
              </div>

              {authViewMode === 'login' ? (
                <form onSubmit={handleDeveloperLogin} className="space-y-4">
                  <div>
                    <h1 className="font-serif text-2xl text-slate-950 dark:text-white">
                      Platform Developer Sign In
                    </h1>
                    <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                      Restricted platform administration boundary. Institutional credentials are not accepted here.
                    </p>
                  </div>
                  {authError && (
                    <div role="alert" className="p-3 border border-rose-300 bg-rose-50 text-xs text-rose-800">
                      {authError}
                    </div>
                  )}
                  <div>
                    <label htmlFor="dev-login-email" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
                      Developer Email
                    </label>
                    <input
                      id="dev-login-email"
                      type="email"
                      required
                      value={loginEmail}
                      onChange={(e) => setLoginEmail(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                  </div>
                  <div>
                    <label htmlFor="dev-login-pass" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
                      Password
                    </label>
                    <input
                      id="dev-login-pass"
                      type="password"
                      required
                      value={loginPassword}
                      onChange={(e) => setLoginPassword(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={authSubmitting}
                    className="w-full py-2.5 bg-slate-950 hover:bg-slate-800 dark:bg-white dark:text-slate-950 text-white text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    <span>{authSubmitting ? 'Authenticating...' : 'Authenticate Developer Session'}</span>
                  </button>
                </form>
              ) : (
                <form onSubmit={handleAcceptPlatformInvite} className="space-y-4">
                  <div>
                    <h1 className="font-serif text-2xl text-slate-950 dark:text-white">
                      Activate Platform Staff Invitation
                    </h1>
                    <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                      Redeem a one-time invitation token issued inside __PLATFORM__ and set your password.
                    </p>
                  </div>
                  {authError && (
                    <div role="alert" className="p-3 border border-rose-300 bg-rose-50 text-xs text-rose-800">
                      {authError}
                    </div>
                  )}
                  <div>
                    <label htmlFor="dev-inv-email" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
                      Invited Staff Email
                    </label>
                    <input
                      id="dev-inv-email"
                      type="email"
                      required
                      value={inviteEmail}
                      onChange={(e) => setInviteEmail(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                  </div>
                  <div>
                    <label htmlFor="dev-inv-token" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
                      One-Time Invitation Token
                    </label>
                    <input
                      id="dev-inv-token"
                      type="text"
                      required
                      value={inviteToken}
                      onChange={(e) => setInviteToken(e.target.value)}
                      placeholder="plinv_..."
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                  </div>
                  <div>
                    <label htmlFor="dev-inv-pass" className="block font-mono text-[11px] uppercase text-slate-600 dark:text-slate-400 mb-1">
                      Set Password (Min 10 Chars)
                    </label>
                    <input
                      id="dev-inv-pass"
                      type="password"
                      required
                      minLength={10}
                      value={invitePassword}
                      onChange={(e) => setInvitePassword(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={authSubmitting}
                    className="w-full py-2.5 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>{authSubmitting ? 'Activating Account...' : 'Activate & Sign In to /dev'}</span>
                  </button>
                </form>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={() => onNavigate('/')}
            className="inline-flex items-center gap-1.5 text-xs font-mono text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Return to Public Site</span>
          </button>
        </div>
      </div>
    );
  }

  const selectedPlatformReq = platformRequests.find((r) => r.id === selectedReqId) || null;
  const filteredAudit = auditCorrFilter.trim()
    ? auditLogs.filter((l) => l.correlationId.toLowerCase().includes(auditCorrFilter.trim().toLowerCase()))
    : auditLogs;

  // ============================================================================
  // AUTHENTICATED PLATFORM DEVELOPER CONSOLE (/dev/*) — UNIFIED AppShell
  // ============================================================================
  const renderDevIcon = (iconKey: NavIconKey) => {
    switch (iconKey) {
      case 'activity':
        return <Activity className="w-4 h-4" />;
      case 'building':
        return <Building2 className="w-4 h-4" />;
      case 'network':
        return <Network className="w-4 h-4" />;
      case 'clipboard':
        return <ClipboardCheck className="w-4 h-4" />;
      case 'layers':
        return <Layers className="w-4 h-4" />;
      case 'users':
        return <Users className="w-4 h-4" />;
      case 'lifebuoy':
        return <LifeBuoy className="w-4 h-4" />;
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
      case 'sliders':
        return <Sliders className="w-4 h-4" />;
      case 'shield':
        return <Shield className="w-4 h-4" />;
      case 'lock':
      default:
        return <Lock className="w-4 h-4" />;
    }
  };

  const registryDevGroups = getDeveloperNavGroups(routeNotFoundPath ? ('overview' as DevRouteSection) : activeTab);
  const devNavGroups: AppNavGroup[] = registryDevGroups.map((group) => ({
    id: group.id,
    label: group.label,
    collapsible: group.collapsible,
    items: group.items.map((item) => ({
      id: item.id,
      path: item.path,
      label: item.label,
      icon: renderDevIcon(item.iconKey),
      active: !routeNotFoundPath && item.active,
      keywords: item.keywords,
      onSelect: () => {
        const targetSec = (item.path.split('/')[2] || 'overview') as DevRouteSection;
        setActiveTab(targetSec);
        onNavigate(item.path);
      },
    })),
  }));

  const activeNavMeta =
    devNavGroups.flatMap((g) => g.items).find((item) => item.active) || devNavGroups[0].items[0];

  return (
    <AppShell
      brandLogoText="DEV"
      brandTitle={platformIdentity.productName}
      brandSubtitle="Developer Control Plane"
      brandAccentHex="#0F172A"
      breadcrumbs={[
        { label: 'Developer Control Plane', path: '/dev' },
        { label: activeNavMeta.label },
      ]}
      navGroups={devNavGroups}
      onNavigate={onNavigate}
      identityCard={
        <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3 space-y-2 text-xs">
          <div>
            <div className="font-semibold text-slate-900 dark:text-white truncate">
              {currentAuth?.user.name || 'Platform Developer'}
            </div>
            <div className="font-mono text-[11px] text-slate-500 truncate">
              {currentAuth?.user.email}
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onNavigate('/')}
              className="flex-1 px-2 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium cursor-pointer"
            >
              Public Site
            </button>
            <button
              type="button"
              onClick={() => void onLogout()}
              className="flex-1 px-2 py-1.5 rounded-md bg-slate-900 dark:bg-white text-white dark:text-slate-950 text-xs font-semibold flex items-center justify-center gap-1 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      }
      topBarActions={
        <button
          type="button"
          onClick={() => void loadDeveloperData()}
          className="px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loadingData ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      }
      sidebarFooter={
        <div className="font-mono flex items-center gap-1.5">
          <ShieldCheck className="w-3.5 h-3.5 text-blue-600 shrink-0" />
          <span>Platform Scope · /dev</span>
        </div>
      }
    >
      <div className="space-y-6">
        {routeNotFoundPath ? (
          <RouteNotFoundView
            path={routeNotFoundPath}
            experience="DEVELOPER"
            platformIdentity={platformIdentity}
            isAuthenticated={true}
            isDeveloperSession={true}
            onNavigate={onNavigate}
            embeddedInShell={true}
          />
        ) : null}

        {!routeNotFoundPath && banner && (
          <div
            role="status"
            className={`p-3.5 border text-xs font-medium ${
              banner.type === 'ok'
                ? 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200'
                : 'border-rose-300 bg-rose-50 text-rose-900 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200'
            }`}
          >
            {banner.text}
          </div>
        )}

        {!routeNotFoundPath && provisionedCreds && (
          <div className="p-5 border border-emerald-400 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 space-y-2 text-xs">
            <div className="flex items-center gap-2 font-mono font-bold text-emerald-900 dark:text-emerald-300 uppercase">
              <CheckCircle2 className="w-4 h-4" />
              <span>Institution Provisioned — Save Founding Chief Warden Credentials</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 font-mono pt-1">
              <div>
                <div className="text-[10px] text-slate-500">INSTITUTION</div>
                <div className="font-semibold">{provisionedCreds.institutionName}</div>
              </div>
              <div>
                <div className="text-[10px] text-slate-500">PORTAL LOGIN PATH</div>
                <div className="font-semibold text-blue-700 dark:text-blue-400">{provisionedCreds.loginPath}</div>
              </div>
              <div>
                <div className="text-[10px] text-slate-500">CHIEF WARDEN EMAIL</div>
                <div className="font-semibold select-all">{provisionedCreds.email}</div>
              </div>
              <div>
                <div className="text-[10px] text-slate-500">INITIAL PASSWORD</div>
                <div className="font-semibold select-all">{provisionedCreds.temporaryPassword}</div>
              </div>
            </div>
          </div>
        )}

        {/* TAB 1: PLATFORM OPERATIONS CENTER & OVERVIEW (/dev) */}
        {!routeNotFoundPath && activeTab === 'overview' && (
          <div className="space-y-8">
            <OperationsCenterPanel
              csrfToken={currentAuth.csrfToken}
              onNavigate={onNavigate}
              onNotify={(type, text) => setBanner({ type, text })}
            />
            <div className="grid grid-cols-2 lg:grid-cols-4 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800">
              <div className="p-5">
                <div className="font-mono text-[10px] uppercase text-slate-500">Active Institutions</div>
                <div className="font-mono text-2xl font-bold tabular-nums mt-1">
                  {overview?.counts?.activeInstitutions ?? 0} / {overview?.counts?.totalInstitutions ?? 0}
                </div>
              </div>
              <div className="p-5">
                <div className="font-mono text-[10px] uppercase text-slate-500">Pending Onboarding Requests</div>
                <div className="font-mono text-2xl font-bold tabular-nums mt-1">
                  {overview?.counts?.pendingAccessRequests ?? 0}
                </div>
              </div>
              <div className="p-5">
                <div className="font-mono text-[10px] uppercase text-slate-500">Open Platform Requests</div>
                <div className="font-mono text-2xl font-bold tabular-nums mt-1">
                  {overview?.counts?.openPlatformRequests ?? 0}
                </div>
              </div>
              <div className="p-5">
                <div className="font-mono text-[10px] uppercase text-slate-500">Pending GitHub Sync (Optional)</div>
                <div className="font-mono text-2xl font-bold tabular-nums mt-1">
                  {overview?.counts?.pendingGitHubSync ?? 0}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-6 space-y-3 text-xs">
                <div className="flex items-center gap-2 font-mono font-bold uppercase text-slate-900 dark:text-white">
                  <Activity className="w-4 h-4 text-blue-700" />
                  <span>Runtime &amp; Storage Health</span>
                </div>
                <dl className="grid grid-cols-2 gap-3 font-mono">
                  <div>
                    <dt className="text-slate-500 text-[10px]">STATUS</dt>
                    <dd className="font-semibold">{health?.status || 'HEALTHY'}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500 text-[10px]">ACTIVE STORAGE ENGINE</dt>
                    <dd className="font-semibold">{health?.activeStorageProvider || 'firebase'}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500 text-[10px]">FIREBASE FIRESTORE</dt>
                    <dd className="font-semibold">
                      {health?.persistenceDiagnostics?.connected
                        ? `CONNECTED (${health.persistenceDiagnostics.appliedMigrations?.length || 0} schema steps)`
                        : health?.persistenceDiagnostics?.configured
                          ? 'CONFIGURED — SPARK CLIENT MODE'
                          : 'NOT CONFIGURED'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500 text-[10px]">SIGNED SESSIONS &amp; REALTIME</dt>
                    <dd className="font-semibold tabular-nums">
                      HMAC · {health?.connectedRealtimeClients ?? 0} sockets
                    </dd>
                  </div>
                </dl>
              </div>

              <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-6 space-y-3 text-xs">
                <div className="flex items-center gap-2 font-mono font-bold uppercase text-slate-900 dark:text-white">
                  <GitBranch className="w-4 h-4 text-blue-700" />
                  <span>Institutional Request Desk (Internal)</span>
                </div>
                <dl className="grid grid-cols-2 gap-3 font-mono">
                  <div>
                    <dt className="text-slate-500 text-[10px]">STORAGE MODE</dt>
                    <dd className="font-semibold">INTERNAL STATE</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500 text-[10px]">EXTERNAL GITHUB APP</dt>
                    <dd className="font-semibold">REMOVED (NOT REQUIRED)</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500 text-[10px]">WEBHOOK SECRETS</dt>
                    <dd className="font-semibold">NONE REQUIRED</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500 text-[10px]">OPEN REQUESTS</dt>
                    <dd className="font-semibold">{overview?.counts?.openPlatformRequests ?? 0}</dd>
                  </div>
                </dl>
              </div>
            </div>

            {/* Developer Highlights Panel (Lives exclusively inside /dev, never on public homepage) */}
            <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
                <div>
                  <h2 className="font-display text-base font-bold">Developer Highlights</h2>
                  <p className="text-xs text-slate-500">
                    Recent institutional requests, pending technical work, configuration alerts, and synchronization activity.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('/dev/requests')}
                  className="text-xs font-mono text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                >
                  Open Request Inbox →
                </button>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 text-xs">
                <div className="space-y-2">
                  <div className="font-mono text-[10px] uppercase text-slate-500">
                    Recent Institutional Requests ({platformRequests.length})
                  </div>
                  {platformRequests.length === 0 ? (
                    <div className="p-4 border border-slate-200 dark:border-slate-800 text-slate-500">
                      No institutional requests submitted yet.
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800">
                      {platformRequests.slice(0, 4).map((req) => (
                        <button
                          key={req.id}
                          type="button"
                          onClick={() => {
                            setSelectedReqId(req.id);
                            setTriageState(req.lifecycleState);
                            onNavigate(`/dev/requests/${encodeURIComponent(req.id)}`);
                          }}
                          className="w-full text-left p-3 hover:bg-slate-50 dark:hover:bg-slate-900 flex items-center justify-between gap-3 cursor-pointer"
                        >
                          <div className="min-w-0">
                            <div className="font-semibold truncate">{req.title}</div>
                            <div className="font-mono text-[10px] text-slate-500">
                              {req.requestRef} · {req.institutionName} · {req.category}
                            </div>
                          </div>
                          <span className="font-mono text-[10px] text-blue-700 dark:text-blue-400 shrink-0">
                            {req.githubIssue?.syncStatus || 'PENDING'}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="space-y-2">
                  <div className="font-mono text-[10px] uppercase text-slate-500">
                    Configuration &amp; Infrastructure Alerts
                  </div>
                  <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 font-mono text-[11px]">
                    <div className="p-3 flex items-center justify-between gap-2">
                      <span>Startup Config Validation</span>
                      <span className={health?.configValidation?.valid ? 'text-emerald-600 font-semibold' : 'text-rose-600 font-semibold'}>
                        {health?.configValidation?.valid ? 'VALID' : 'ISSUES DETECTED'}
                      </span>
                    </div>
                    <div className="p-3 flex items-center justify-between gap-2">
                      <span>Active Environment</span>
                      <span>{health?.configValidation?.environment || 'development'}</span>
                    </div>
                    <div className="p-3 flex items-center justify-between gap-2">
                      <span>Pending Onboarding Reviews</span>
                      <span className="tabular-nums">{overview?.counts?.pendingAccessRequests ?? 0}</span>
                    </div>
                    <div className="p-3 flex items-center justify-between gap-2">
                      <span>Config Warnings</span>
                      <span className="tabular-nums">{health?.configValidation?.warnings?.length ?? 0}</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: COMPLETE INSTITUTION LIFECYCLE & 10-STEP PROVISIONING (/dev/institutions) */}
        {!routeNotFoundPath && activeTab === 'institutions' && (
          <InstitutionLifecyclePanel
            csrfToken={currentAuth.csrfToken}
            institutions={institutions}
            accessRequests={accessRequests}
            onRefreshParent={loadDeveloperData}
            onNavigate={onNavigate}
            onNotify={(type, text) => setBanner({ type, text })}
            onReviewPublicAccessRequest={handleReviewAccessRequest}
          />
        )}

        {/* TAB 2B: ORGANIZATION & HIERARCHY BUILDER (/dev/hierarchy) */}
        {!routeNotFoundPath && activeTab === 'hierarchy' && (
          <OrganizationHierarchyPanel
            csrfToken={currentAuth.csrfToken}
            institutions={institutions}
            onNotify={(type, text) => setBanner({ type, text })}
          />
        )}

        {/* TAB 2C: CENTRALIZED PLATFORM APPROVAL CENTER (/dev/approvals) */}
        {!routeNotFoundPath && activeTab === 'approvals' && (
          <ApprovalCenterPanel
            csrfToken={currentAuth.csrfToken}
            currentUserId={currentAuth.user.id}
            institutions={institutions}
            onRefreshParent={loadDeveloperData}
            onNotify={(type, text) => setBanner({ type, text })}
          />
        )}

        {/* TAB 2D: PLATFORM CONFIGURATION STUDIO (/dev/studio) */}
        {!routeNotFoundPath && activeTab === 'studio' && (
          <PlatformConfigStudioPanel
            csrfToken={currentAuth.csrfToken}
            institutions={institutions}
            onNotify={(type, text) => setBanner({ type, text })}
          />
        )}

        {/* TAB 2E: PLATFORM STAFF & AUTHORITY GOVERNANCE (/dev/operators) */}
        {!routeNotFoundPath && activeTab === 'operators' && (
          <OperatorsAndSupportPanel
            mode="operators"
            csrfToken={currentAuth.csrfToken}
            institutions={institutions}
            onNotify={(type, text) => setBanner({ type, text })}
          />
        )}

        {/* TAB 2E2: INSTITUTIONAL OFFICE PERSONNEL (/dev/office-personnel) */}
        {!routeNotFoundPath && activeTab === 'office-personnel' && (
          <ThreeTierAccountsPanel
            mode="office-personnel"
            csrfToken={currentAuth.csrfToken}
            institutions={institutions}
            onNotify={(type, text) => setBanner({ type, text })}
          />
        )}

        {/* TAB 2E3: ORDINARY USERS & BULK IMPORT (/dev/users-directory) */}
        {!routeNotFoundPath && activeTab === 'users-directory' && (
          <ThreeTierAccountsPanel
            mode="users-directory"
            csrfToken={currentAuth.csrfToken}
            institutions={institutions}
            onNotify={(type, text) => setBanner({ type, text })}
          />
        )}

        {/* TAB 2G: FIRST-CLASS DATABASE ADMINISTRATION CENTER (/dev/database) */}
        {!routeNotFoundPath && activeTab === 'database' && (
          <DatabaseAdminPanel
            csrfToken={currentAuth.csrfToken}
            institutions={institutions}
            onNotify={(type, text) => setBanner({ type, text })}
          />
        )}

        {/* TAB 2F: SUPPORT & INSTITUTIONAL ASSISTANCE (/dev/support) */}
        {!routeNotFoundPath && activeTab === 'support' && (
          <OperatorsAndSupportPanel
            mode="support"
            csrfToken={currentAuth.csrfToken}
            institutions={institutions}
            onNotify={(type, text) => setBanner({ type, text })}
          />
        )}

        {/* TAB 3: INSTITUTIONAL REQUEST INBOX & GITHUB SYNC */}
        {activeTab === 'requests' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-5 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 divide-y divide-slate-200 dark:divide-slate-800">
              <div className="px-4 py-3 bg-slate-50 dark:bg-slate-900 font-mono text-[11px] uppercase text-slate-500 flex items-center gap-2">
                <Inbox className="w-3.5 h-3.5" />
                <span>Institutional Request Inbox ({platformRequests.length})</span>
              </div>
              {platformRequests.length === 0 ? (
                <div className="p-6 text-xs text-slate-500">No institutional change requests in inbox.</div>
              ) : (
                platformRequests.map((req) => (
                  <button
                    key={req.id}
                    type="button"
                    onClick={() => {
                      setSelectedReqId(req.id);
                      setTriageState(req.lifecycleState);
                      onNavigate(`/dev/requests/${encodeURIComponent(req.id)}`);
                    }}
                    className={`w-full text-left p-4 cursor-pointer ${
                      selectedReqId === req.id ? 'bg-blue-50/80 dark:bg-blue-950/40' : 'hover:bg-slate-50 dark:hover:bg-slate-900/60'
                    }`}
                  >
                    <div className="flex items-center justify-between font-mono text-[11px]">
                      <span className="font-bold text-blue-700 dark:text-blue-400">{req.requestRef}</span>
                      <span>{req.lifecycleState}</span>
                    </div>
                    <div className="font-semibold text-sm mt-1">{req.title}</div>
                    <div className="font-mono text-[11px] text-slate-500 mt-1 flex items-center justify-between">
                      <span>/{req.institutionSlug} · {req.category}</span>
                      <span>{req.githubIssue?.syncStatus || 'UNSYNCED'}</span>
                    </div>
                  </button>
                ))
              )}
            </div>

            <div className="lg:col-span-7 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-6">
              {!selectedPlatformReq ? (
                <div className="text-xs text-slate-500 font-mono">
                  Select a request to triage (GitHub issue synchronization is optional).
                </div>
              ) : (
                <div className="space-y-5">
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
                    <div>
                      <div className="font-mono text-xs text-blue-700 dark:text-blue-400 font-semibold">
                        {selectedPlatformReq.requestRef} · {selectedPlatformReq.institutionName} (/{selectedPlatformReq.institutionSlug})
                      </div>
                      <h3 className="font-display text-lg font-bold mt-1">{selectedPlatformReq.title}</h3>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleRetryGitHubSync(selectedPlatformReq.id)}
                      className="px-3 py-1.5 border border-slate-300 dark:border-slate-700 text-xs font-mono font-semibold flex items-center gap-1.5 cursor-pointer"
                    >
                      <GitBranch className="w-3.5 h-3.5" />
                      <span>Sync GitHub Issue (Optional)</span>
                    </button>
                  </div>

                  <div className="text-xs space-y-2 text-slate-700 dark:text-slate-300">
                    <p><strong>Summary:</strong> {selectedPlatformReq.summary}</p>
                    <p><strong>Problem Statement:</strong> {selectedPlatformReq.problemStatement}</p>
                    <p>
                      <strong>GitHub Sync:</strong>{' '}
                      <code className="font-mono">{selectedPlatformReq.githubIssue?.syncStatus || 'NONE'}</code>
                      {selectedPlatformReq.githubIssue?.lastSyncError
                        ? ` (${selectedPlatformReq.githubIssue.lastSyncError})`
                        : ''}
                    </p>
                  </div>

                  {selectedPlatformReq.internalDeveloperNotes.length > 0 && (
                    <div className="p-3 border border-amber-300 dark:border-amber-800 bg-amber-50/50 dark:bg-amber-950/20 space-y-2 text-xs">
                      <div className="font-mono text-[10px] uppercase font-bold text-amber-800 dark:text-amber-300">
                        Internal Developer Notes (Hidden from Institution)
                      </div>
                      {selectedPlatformReq.internalDeveloperNotes.map((n) => (
                        <div key={n.id} className="text-slate-700 dark:text-slate-300">
                          <span className="font-mono text-[10px] text-slate-500">[{n.authorName}]</span> {n.body}
                        </div>
                      ))}
                    </div>
                  )}

                  <form onSubmit={handleUpdatePlatformRequest} className="space-y-3 pt-3 border-t border-slate-200 dark:border-slate-800">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="dev-req-state" className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                          Lifecycle State
                        </label>
                        <select
                          id="dev-req-state"
                          value={triageState}
                          onChange={(e) => setTriageState(e.target.value as PlatformRequestLifecycleState)}
                          className="w-full px-3 py-2 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                        >
                          {['SUBMITTED', 'ISSUE_CREATED', 'UNDER_REVIEW', 'ACCEPTED', 'NEEDS_INFORMATION', 'REJECTED', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'].map(
                            (st) => (
                              <option key={st} value={st}>
                                {st}
                              </option>
                            )
                          )}
                        </select>
                      </div>
                      <div>
                        <label htmlFor="dev-req-pr" className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                          Link Pull Request URL
                        </label>
                        <input
                          id="dev-req-pr"
                          type="url"
                          value={triagePrUrl}
                          onChange={(e) => setTriagePrUrl(e.target.value)}
                          placeholder="https://github.com/org/repo/pull/123"
                          className="w-full px-3 py-2 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                    </div>
                    <div>
                      <label htmlFor="dev-req-internal" className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                        Internal Developer Note (Private to /devographics)
                      </label>
                      <input
                        id="dev-req-internal"
                        type="text"
                        value={triageNote}
                        onChange={(e) => setTriageNote(e.target.value)}
                        placeholder="Engineering notes not visible to institution"
                        className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                    </div>
                    <div>
                      <label htmlFor="dev-req-reply" className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                        Public Reply to Institution
                      </label>
                    <input
                      id="dev-req-reply"
                      type="text"
                      value={triageReply}
                      onChange={(e) => setTriageReply(e.target.value)}
                      placeholder="Visible to institution admins on /app/platform-requests"
                      className="w-full px-3 py-2 text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                  </div>
                  <button
                    type="submit"
                    className="px-4 py-2 bg-slate-950 dark:bg-white text-white dark:text-slate-950 text-xs font-semibold cursor-pointer"
                  >
                    Save Triage Update
                  </button>
                </form>
              </div>
            )}
          </div>
        </div>
        )}

        {/* TAB 4: REPOSITORY & GITHUB INTEGRATION (/dev/repository) */}
        {activeTab === 'repository' && (
          <div className="space-y-6">
            <h2 className="font-display text-lg font-bold">
              External GitHub App Integration (Removed)
            </h2>
            <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-6 text-xs font-mono text-slate-600 dark:text-slate-400">
              Optional GitHub App issue sync and webhook verification were removed to minimize environment variables and secrets. Institutional support requests are managed directly inside DORMEX.
            </div>
          </div>
        )}

        {/* TAB 5: DEPLOYMENTS (/dev/deployments) */}
        {activeTab === 'deployments' && (
          <div className="space-y-6">
            <h2 className="font-display text-lg font-bold">Runtime &amp; Deployment Telemetry</h2>
            <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-6">
              <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6 text-xs font-mono">
                <div>
                  <dt className="text-slate-500 uppercase">Environment</dt>
                  <dd className="font-semibold mt-1">{health?.configValidation?.environment || 'development'}</dd>
                </div>
                <div>
                  <dt className="text-slate-500 uppercase">Server Uptime</dt>
                  <dd className="font-semibold mt-1 tabular-nums">{health?.uptimeSeconds ?? 0}s</dd>
                </div>
                <div>
                  <dt className="text-slate-500 uppercase">Active Storage</dt>
                  <dd className="font-semibold mt-1">{health?.activeStorageProvider || 'firebase'}</dd>
                </div>
                <div>
                  <dt className="text-slate-500 uppercase">Schema Version</dt>
                  <dd className="font-semibold mt-1">{health?.schemaVersion || '20261206_002'}</dd>
                </div>
                <div>
                  <dt className="text-slate-500 uppercase">Canonical APP_URL</dt>
                  <dd className="font-semibold mt-1 break-all">{health?.canonicalAppUrl || health?.sessionSecurity?.appUrl || getCanonicalAppUrl() || 'Unconfigured'}</dd>
                </div>
                <div>
                  <dt className="text-slate-500 uppercase">Trusted Frontend Origin</dt>
                  <dd className="font-semibold mt-1 break-all">{health?.sessionSecurity?.frontendUrl || 'Same-origin'}</dd>
                </div>
                <div>
                  <dt className="text-slate-500 uppercase">Connected WebSockets</dt>
                  <dd className="font-semibold mt-1 tabular-nums">{health?.connectedRealtimeClients ?? 0}</dd>
                </div>
                <div>
                  <dt className="text-slate-500 uppercase">Last Verified</dt>
                  <dd className="font-semibold mt-1">{health?.timestamp ? new Date(health.timestamp).toLocaleTimeString() : '—'}</dd>
                </div>
              </dl>
            </div>
          </div>
        )}

        {/* TAB 6: DIAGNOSTICS & STORAGE PORTABILITY (/dev/diagnostics) */}
        {activeTab === 'diagnostics' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 font-display font-bold text-base">
                <Database className="w-4 h-4 text-blue-700" />
                <span>System Diagnostics &amp; Storage Adapter Capabilities</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onNavigate('/dev/database')}
                  className="px-3 py-2 border border-slate-300 dark:border-slate-700 text-xs font-mono font-semibold cursor-pointer"
                >
                  Open Database Admin Center →
                </button>
                <button
                  type="button"
                  onClick={() => void handleExportPortableJson()}
                  className="px-4 py-2 bg-slate-950 dark:bg-white text-white dark:text-slate-950 text-xs font-semibold cursor-pointer"
                >
                  Export Redacted JSON Archive
                </button>
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
              {storageCaps.map((cap) => (
                <div key={cap.provider} className="p-4 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 text-xs space-y-2">
                  <div className="font-semibold text-sm">{cap.displayName}</div>
                  <div className="font-mono text-[11px] text-slate-500">
                    {cap.activeReplicaSetOrPool} · {cap.connectionStatus}
                  </div>
                  <div className="font-mono text-[11px] space-y-0.5 pt-1">
                    <div>ACID: {cap.supportsAcidTransactions ? 'YES' : 'NO'}</div>
                    <div>Atomic Publish: {cap.supportsAtomicRevisionPublishing ? 'YES' : 'NO'}</div>
                    <div>Locking: {cap.supportsConcurrentProductionAllocation ? 'YES' : 'NO'}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* TAB 7: MODULE REGISTRY (/dev/modules) */}
        {activeTab === 'modules' && (
          <div className="space-y-4">
            <h2 className="font-display text-lg font-bold">Platform Module Registry &amp; Adoption</h2>
            <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 divide-y divide-slate-200 dark:divide-slate-800">
              {moduleCatalog.length === 0 ? (
                <div className="p-6 text-xs text-slate-500">Loading platform module catalog...</div>
              ) : (
                moduleCatalog.map((mod) => (
                  <div key={mod.key} className="p-4 flex items-center justify-between gap-4 text-xs">
                    <div>
                      <div className="font-semibold text-sm">{mod.label}</div>
                      <div className="font-mono text-[11px] text-slate-500 mt-0.5">{mod.key}</div>
                    </div>
                    <div className="font-mono text-right tabular-nums">
                      {mod.enabledInstitutionCount} active {mod.enabledInstitutionCount === 1 ? 'institution' : 'institutions'}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* TAB 8: DEVELOPER AUDIT LEDGER (/dev/audit) */}
        {!routeNotFoundPath && activeTab === 'audit' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-lg font-bold">Platform Security &amp; Developer Audit Ledger</h2>
                <p className="text-xs text-slate-500">
                  Application-enforced append-only audit trail with verifiable per-tenant SHA-256 hash chaining.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={verifyingChain}
                  onClick={() => void handleVerifyAuditChain()}
                  className="px-3 py-1.5 bg-slate-950 dark:bg-white text-white dark:text-slate-950 text-xs font-semibold cursor-pointer"
                >
                  {verifyingChain ? 'Verifying SHA-256 Chain...' : 'Verify Audit Hash Chain'}
                </button>
                <input
                  type="text"
                  value={auditCorrFilter}
                  onChange={(e) => setAuditCorrFilter(e.target.value)}
                  placeholder="Filter by Correlation ID..."
                  className="px-3 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 w-56"
                />
              </div>
            </div>
            {chainVerification && (
              <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 text-xs space-y-2">
                <div className="flex items-center justify-between font-mono font-bold">
                  <span>
                    HASH-CHAIN VERIFICATION:{' '}
                    <span className={chainVerification.allChainsValid ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700'}>
                      {chainVerification.allChainsValid ? 'ALL CHAINS VALID' : 'INTEGRITY MISMATCH'}
                    </span>
                  </span>
                  <span className="text-[10px] text-slate-500">
                    {chainVerification.immutabilityModel?.hashChainAlgorithm}
                  </span>
                </div>
                <div className="text-[11px] text-slate-600 dark:text-slate-400">
                  {chainVerification.immutabilityModel?.databasePrivilegeEnforcement}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 font-mono text-[10px] pt-1">
                  {(chainVerification.reports || []).map((r: any) => (
                    <div key={r.tenantId} className="p-2 border border-slate-200 dark:border-slate-800 flex justify-between">
                      <span>{r.tenantId}</span>
                      <span className={r.valid ? 'text-emerald-700 dark:text-emerald-400 font-semibold' : 'text-rose-700 font-semibold'}>
                        {r.valid ? `VALID (${r.eventCount})` : 'BROKEN'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 divide-y divide-slate-200 dark:divide-slate-800">
              {filteredAudit.length === 0 ? (
                <div className="p-6 text-xs text-slate-500">No audit records match filter.</div>
              ) : (
                filteredAudit.slice(0, 60).map((ev) => (
                  <div key={ev.id} className="p-3.5 text-xs flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-mono font-bold text-slate-900 dark:text-white">{ev.action}</span>{' '}
                      <span className="font-mono text-[11px] text-slate-500">({ev.outcome})</span>
                      <div className="text-slate-600 dark:text-slate-400 mt-0.5">{ev.reason}</div>
                    </div>
                    <div className="font-mono text-[10px] text-slate-500 text-right">
                      <div>{ev.correlationId}</div>
                      <div>{new Date(ev.timestamp).toLocaleString()}</div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* TAB 9: TECHNICAL CONFIGURATION (/dev/configuration) */}
        {activeTab === 'configuration' && (
          <div className="space-y-6">
            <div>
              <h2 className="font-display text-lg font-bold">Runtime Configuration Validation (Non-Secret)</h2>
              <p className="text-xs text-slate-500 mt-1">
                Reports verified environment variables configured at startup. Raw secret values are never exposed in diagnostics or APIs.
              </p>
            </div>
            <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-6 space-y-4 text-xs font-mono">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <div className="text-slate-500 text-[10px]">VALIDATION STATUS</div>
                  <div className="font-semibold mt-1">
                    {health?.configValidation?.valid ? 'PASSED' : 'FAILED'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 text-[10px]">FIREBASE CONFIGURED</div>
                  <div className="font-semibold mt-1">
                    {health?.configValidation?.firebaseConfigured ? 'YES (Firebase SDK)' : 'NO (Isolated Mode)'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 text-[10px]">FIREBASE ADMIN CONFIGURED</div>
                  <div className="font-semibold mt-1">
                    {health?.configValidation?.firebaseAdminConfigured
                      ? 'YES (Service Account)'
                      : 'NO (Client/Dev Only)'}
                  </div>
                </div>
              </div>
              <div>
                <div className="text-slate-500 text-[10px] uppercase mb-2">
                  Active Configured Variables ({health?.configValidation?.configuredVariables?.length ?? 0})
                </div>
                <div className="flex flex-wrap gap-2">
                  {(health?.configValidation?.configuredVariables || []).length === 0 ? (
                    <span className="text-slate-500">Default local runtime (no external overrides set)</span>
                  ) : (
                    (health?.configValidation?.configuredVariables || []).map((v: string) => (
                      <span key={v} className="px-2.5 py-1 border border-slate-300 dark:border-slate-700">
                        {v}
                      </span>
                    ))
                  )}
                </div>
              </div>
              {(health?.configValidation?.warnings || []).length > 0 && (
                <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
                  <div className="text-amber-700 dark:text-amber-400 text-[10px] uppercase font-bold">
                    Configuration Warnings
                  </div>
                  {(health?.configValidation?.warnings || []).map((w: any, idx: number) => (
                    <div key={idx} className="p-2.5 border border-amber-300 dark:border-amber-800 bg-amber-50/50 dark:bg-amber-950/30">
                      [{w.variable}] {w.message}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Live Integration Onboarding Checklist (Non-Secret) */}
            <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 overflow-hidden">
              <div className="px-5 py-3 bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800">
                <h3 className="font-mono text-xs font-bold uppercase">Integration Onboarding Checklist</h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Configure only the services your deployment requires. Secrets remain strictly server-side and are never returned to the browser.
                </p>
              </div>
              <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                {[
                  {
                    service: 'Firebase Web App (Auth / Firestore / RTDB)',
                    requirements: 'Web API key, Project ID, and App ID (see server .env.example)',
                    scope: 'Server config (public values served via /api/firebase-config)',
                    configured: Boolean(health?.configValidation?.firebaseConfigured),
                    verify: 'Open GET /api/firebase-config and confirm configured: true.',
                  },
                  {
                    service: 'Firebase Admin SDK (Service Account)',
                    requirements: 'Admin project ID, service-account email, and private key',
                    scope: 'Server secret only (Vercel / Node backend)',
                    configured: Boolean(health?.configValidation?.firebaseAdminConfigured),
                    verify: 'Call GET /api/v1/public/institutions and confirm live Firestore lookup.',
                  },
                  {
                    service: 'Firebase Realtime Database',
                    requirements: 'Realtime Database URL (client & admin settings)',
                    scope: 'Server config (mirrors livePools & liveSeats)',
                    configured: Boolean(
                      (health?.configValidation?.configuredVariables || []).some((v: string) =>
                        v.includes('DATABASE_URL')
                      )
                    ),
                    verify: 'Confirm database.rules.json is published in Firebase Console → Realtime Database.',
                  },
                  {
                    service: 'Canonical Origin & Session Signing',
                    requirements: 'Canonical app URL and persistent session signing key',
                    scope: 'Server config + server secret (Express production)',
                    configured: Boolean(
                      health?.sessionSecurity?.appUrl && health?.sessionSecurity?.sessionSecretConfigured
                    ),
                    verify: 'Check /api/health and verify untrusted cross-origin mutations are denied.',
                  },
                  {
                    service: 'Scheduled Turn Expiry (Optional)',
                    requirements: 'Bearer authorization secret for scheduled cron endpoint',
                    scope: 'Server secret only (POST /api/cron/expire-turns)',
                    configured: Boolean(health?.configValidation?.cronSecretConfigured),
                    verify: 'Confirm unauthenticated requests to the cron route are denied.',
                  },
                ].map((item) => (
                  <div key={item.service} className="px-5 py-3.5 grid grid-cols-1 md:grid-cols-12 gap-2 items-start">
                    <div className="md:col-span-4">
                      <div className="font-semibold text-slate-900 dark:text-white">{item.service}</div>
                      <div className="text-[11px] text-slate-500 mt-0.5">{item.scope}</div>
                    </div>
                    <div className="md:col-span-4 text-[11px] text-slate-700 dark:text-slate-300 break-words">
                      {item.requirements}
                    </div>
                    <div className="md:col-span-2 font-mono text-[11px] font-semibold">
                      <span
                        className={
                          item.configured
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-amber-700 dark:text-amber-400'
                        }
                      >
                        {item.configured ? 'CONFIGURED' : 'NOT CONFIGURED'}
                      </span>
                    </div>
                    <div className="md:col-span-2 text-[11px] text-slate-500">{item.verify}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* TAB 10: SECURITY EVENTS & CONTROLS (/dev/security) */}
        {activeTab === 'security' && (
          <div className="space-y-6">
            <h2 className="font-display text-lg font-bold">Security Controls &amp; Boundary Enforcement</h2>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs font-mono">
              <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-1.5">
                <div className="text-slate-500 text-[10px]">SESSION COOKIE SIGNING</div>
                <div className="font-semibold">
                  {health?.sessionSecurity?.sessionSecretConfigured ? 'PERSISTENT SIGNING KEY (HMAC-SHA256)' : 'EPHEMERAL PROCESS KEY (DEV)'}
                </div>
              </div>
              <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-1.5">
                <div className="text-slate-500 text-[10px]">CSRF TOKEN SUBKEY</div>
                <div className="font-semibold">
                  {health?.sessionSecurity?.csrfKeyDerivation || 'HMAC_SUBKEY_DERIVED'}
                </div>
              </div>
              <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-1.5">
                <div className="text-slate-500 text-[10px]">CONFIGURATION PROFILE</div>
                <div className="font-semibold">MINIMAL CORE (FIREBASE + VERCEL)</div>
              </div>
            </div>
            <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 divide-y divide-slate-200 dark:divide-slate-800">
              <div className="px-4 py-3 bg-slate-50 dark:bg-slate-900 font-mono text-[11px] uppercase text-slate-500">
                Recent Security &amp; Auth Audit Events
              </div>
              {auditLogs
                .filter((ev) => ev.category === 'SECURITY_EVENT' || ev.outcome !== 'SUCCESS')
                .slice(0, 25)
                .map((ev) => (
                  <div key={ev.id} className="p-3.5 text-xs flex items-center justify-between gap-3">
                    <div>
                      <span className="font-mono font-bold">{ev.action}</span>{' '}
                      <span className="font-mono text-[11px] text-slate-500">({ev.outcome})</span>
                      <div className="text-slate-600 dark:text-slate-400 mt-0.5">{ev.reason}</div>
                    </div>
                    <div className="font-mono text-[10px] text-slate-500 shrink-0">
                      {new Date(ev.timestamp).toLocaleString()}
                    </div>
                  </div>
                ))}
            </div>
          </div>
        )}
      </div>
    </AppShell>
  );
};
