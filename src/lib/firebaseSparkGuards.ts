/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Explicit Firebase Spark Plan Capability & Trust-Boundary Registry.
 *
 * Non-Negotiable Security Rule:
 * DORMEX never weakens authorization or moves privileged allocation decisions
 * into untrusted browser code. Operations listed as `REQUIRES_TRUSTED_SERVER`
 * must fail closed until executed by a trusted server environment with Admin SDK.
 */

export type SparkSupportStatus =
  | 'SUPPORTED_ON_SPARK'
  | 'PARTIAL_ON_SPARK'
  | 'IMPLEMENTED_VIA_VERCEL_FUNCTIONS'
  | 'REQUIRES_TRUSTED_SERVER';

export interface SparkCapabilityEntry {
  operation: string;
  status: SparkSupportStatus;
  sparkBlocker?: string;
  securityRule: string;
}

export const FIREBASE_SPARK_CAPABILITY_MATRIX: readonly SparkCapabilityEntry[] = [
  {
    operation: 'frontend.static_hosting_vercel',
    status: 'SUPPORTED_ON_SPARK',
    securityRule: 'Hosted on Vercel CDN; zero privileged credentials or local dev storage adapters in VITE_* bundle.',
  },
  {
    operation: 'auth.email_password_google_signin',
    status: 'IMPLEMENTED_VIA_VERCEL_FUNCTIONS',
    sparkBlocker: 'Phone/SMS auth still requires Blaze; password resets capped at 150/day. Custom RBAC claims are minted by POST /api/admin/claims with token revocation.',
    securityRule: 'Custom claims (accountCategory, tenantId, canonicalRole, studentId) are strictly minted via Firebase Admin SDK in Vercel Functions.',
  },
  {
    operation: 'realtime.presence_and_live_feeds',
    status: 'PARTIAL_ON_SPARK',
    sparkBlocker: 'Realtime Database Spark hard-caps 100 simultaneous connections; 101st client drops. Authoritative reads fall back to /api/allocation/*.',
    securityRule: 'Only OFFICE_PERSONNEL in tenant may write /presence/*; livePools & liveSeats are read-only mirrors written by server.',
  },
  {
    operation: 'student.self_preferences_and_complaints',
    status: 'SUPPORTED_ON_SPARK',
    securityRule: 'Bounded self-scoped Firestore writes enforced by firestore.rules + firebase-blueprint.json.',
  },
  {
    operation: 'allocation.atomic_seat_claim_20_15_5',
    status: 'IMPLEMENTED_VIA_VERCEL_FUNCTIONS',
    sparkBlocker: 'No Cloud Functions on Spark; resolved via Vercel Functions (POST /api/allocation/waiting-room & /api/allocation/confirm) using Firebase Admin ACID Firestore transactions. Subject to Spark 50k reads/day & 20k writes/day.',
    securityRule: 'Firestore & RTDB rules deny all direct client writes to seats, cycles, pools, and waitingRoom.',
  },
  {
    operation: 'allocation.scheduled_turn_expiry_and_refill',
    status: 'PARTIAL_ON_SPARK',
    sparkBlocker: 'Vercel Hobby Cron is limited to once daily (0 0 * * *); GitHub Actions schedule has jitter. Mitigated deterministically via atomic lazy expiry inside every /api/allocation/* call.',
    securityRule: 'POST /api/cron/expire-turns requires timing-safe CRON_SECRET; never rely on an open student browser tab to expire another student turn.',
  },
  {
    operation: 'governance.penalties_roles_and_audit_chain',
    status: 'IMPLEMENTED_VIA_VERCEL_FUNCTIONS',
    sparkBlocker: 'Executed via POST /api/admin/governance and POST /api/admin/claims with due-process reasons and SHA-256 hash-chained auditEvents.',
    securityRule: 'Direct client writes to penaltyCases, roles, users, auditEvents, and platform/* are denied.',
  },
  {
    operation: 'storage.binary_uploads_5mib',
    status: 'REQUIRES_TRUSTED_SERVER',
    sparkBlocker: 'Cloud Storage for Firebase requires Blaze billing AND Vercel Serverless Functions cap request bodies at 4.5 MB. Base64-in-Firestore is prohibited (1 MiB doc cap & write quota burn).',
    securityRule: 'Binary uploads are disabled in production under the minimal zero-billing Spark configuration; store metadata pointers only.',
  },
];
