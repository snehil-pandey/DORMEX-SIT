/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Non-Destructive MongoDB -> Firebase (Firestore + RTDB) Migration Planner & Verifier.
 *
 * SAFETY GUARANTEES:
 * - Read-only toward MongoDB (never deletes, updates, or drops MongoDB collections).
 * - Never writes to Firebase unless a future approved importer explicitly receives
 *   service-account credentials and --confirm-import.
 * - Default mode (--dry-run) runs completely offline against either the baseline
 *   schema mapping or a user-supplied JSON export directory.
 * - Rejects oversized Firestore documents (> 900 KiB safety margin below 1 MiB limit),
 *   flags embedded base64 binary payloads, and redacts scrypt password hashes,
 *   session tokens, recovery tokens, and rate-limit records from portable exports.
 *
 * Usage:
 *   npx tsx scripts/migration/mongo-to-firebase-plan.ts --dry-run
 *   npx tsx scripts/migration/mongo-to-firebase-plan.ts --validate-export ./export-dir
 *   MONGODB_URI="..." npx tsx scripts/migration/mongo-to-firebase-plan.ts --export-json ./export-dir
 */

import fs from 'node:fs';
import path from 'node:path';
import { MongoClient } from 'mongodb';

export type FirebaseTargetPlane =
  | 'FIRESTORE_TENANT_SCOPED'
  | 'FIRESTORE_PLATFORM_SCOPED'
  | 'RTDB_LIVE_STATE'
  | 'FIREBASE_AUTH_ONLY'
  | 'SERVER_ONLY_BLOCKED_ON_SPARK'
  | 'EXTERNAL_OBJECT_STORAGE';

export interface CollectionMigrationSpec {
  mongoCollection: string;
  targetPlane: FirebaseTargetPlane;
  targetPath: string;
  idempotencyKeyField: string;
  containsSensitiveSecrets: boolean;
  notes: string;
}

export const FIRESTORE_SAFE_DOC_BYTES = 900 * 1024; // Safety margin below 1 MiB Firestore hard cap

const TENANT_SCOPED_COLLECTIONS: Array<[string, string, string]> = [
  ['dormex_hierarchy_schemas', 'tenants/{tenantId}/hierarchySchemas/{id}', 'id'],
  ['dormex_campuses', 'tenants/{tenantId}/campuses/{id}', 'id'],
  ['dormex_org_units', 'tenants/{tenantId}/orgUnits/{id}', 'id'],
  ['dormex_buildings', 'tenants/{tenantId}/buildings/{id}', 'id'],
  ['dormex_floors', 'tenants/{tenantId}/floors/{id}', 'id'],
  ['dormex_rooms', 'tenants/{tenantId}/rooms/{id}', 'id'],
  ['dormex_seats', 'tenants/{tenantId}/seats/{id}', 'id'],
  ['dormex_physical_containment_edges', 'tenants/{tenantId}/graphPhysical/{id}', 'id'],
  ['dormex_org_membership_edges', 'tenants/{tenantId}/graphMembership/{id}', 'id'],
  ['dormex_reporting_edges', 'tenants/{tenantId}/graphReporting/{id}', 'id'],
  ['dormex_authority_assignments', 'tenants/{tenantId}/graphAuthority/{id}', 'id'],
  ['dormex_occupancy_edges', 'tenants/{tenantId}/graphOccupancy/{id}', 'id'],
  ['dormex_roles', 'tenants/{tenantId}/roles/{id}', 'id'],
  ['dormex_users', 'tenants/{tenantId}/users/{id}', 'id'],
  ['dormex_temporary_delegations', 'tenants/{tenantId}/delegations/{id}', 'id'],
  ['dormex_institution_handover_records', 'tenants/{tenantId}/handovers/{id}', 'id'],
  ['dormex_support_access_grants', 'tenants/{tenantId}/supportGrants/{id}', 'id'],
  ['dormex_audit_events', 'tenants/{tenantId}/auditEvents/{seq}', 'id'],
  ['dormex_audit_chain_heads', 'tenants/{tenantId}/auditMeta/chainHead', 'tenantId'],
  ['dormex_notifications', 'tenants/{tenantId}/notifications/{id}', 'id'],
  ['dormex_idempotency_keys', 'tenants/{tenantId}/idempotencyKeys/{key}', 'key'],
  ['dormex_students', 'tenants/{tenantId}/students/{id}', 'id'],
  ['dormex_allocation_cycles', 'tenants/{tenantId}/allocationCycles/{id}', 'id'],
  ['dormex_allocation_pools', 'tenants/{tenantId}/allocationPools/{id}', 'id'],
  ['dormex_waiting_room_entries', 'tenants/{tenantId}/waitingRoom/{id}', 'id'],
  ['dormex_complaints', 'tenants/{tenantId}/complaints/{id}', 'id'],
  ['dormex_room_changes', 'tenants/{tenantId}/roomChanges/{id}', 'id'],
  ['dormex_deputy_actions', 'tenants/{tenantId}/deputyActions/{id}', 'id'],
  ['dormex_floor_plan_revisions', 'tenants/{tenantId}/floorPlanRevisions/{id}', 'id'],
  ['dormex_hierarchy_revisions', 'tenants/{tenantId}/hierarchyRevisions/{id}', 'id'],
  ['dormex_resource_governance', 'tenants/{tenantId}/resourceGovernance/{id}', 'id'],
  ['dormex_resource_assignments', 'tenants/{tenantId}/resourceAssignments/{id}', 'id'],
  ['dormex_resource_sharing_agreements', 'tenants/{tenantId}/resourceSharing/{id}', 'id'],
  ['dormex_saved_filter_views', 'tenants/{tenantId}/savedFilterViews/{id}', 'id'],
  ['dormex_policy_nodes', 'tenants/{tenantId}/policyNodes/{id}', 'id'],
  ['dormex_policy_versions', 'tenants/{tenantId}/policyVersions/{id}', 'id'],
  ['dormex_allocation_decisions', 'tenants/{tenantId}/allocationDecisions/{id}', 'id'],
  ['dormex_penalty_cases', 'tenants/{tenantId}/penaltyCases/{id}', 'id'],
  ['dormex_field_definitions', 'tenants/{tenantId}/fieldDefinitions/{id}', 'id'],
  ['dormex_identifier_validation_profiles', 'tenants/{tenantId}/identifierProfiles/{id}', 'id'],
  ['dormex_academic_sessions', 'tenants/{tenantId}/academicSessions/{id}', 'id'],
  ['dormex_academic_year_definitions', 'tenants/{tenantId}/academicYears/{id}', 'id'],
  ['dormex_academic_departments', 'tenants/{tenantId}/academicDepartments/{id}', 'id'],
  ['dormex_student_categories', 'tenants/{tenantId}/studentCategories/{id}', 'id'],
  ['dormex_hostel_profiles', 'tenants/{tenantId}/hostelProfiles/{id}', 'id'],
  ['dormex_allocation_exceptions', 'tenants/{tenantId}/allocationExceptions/{id}', 'id'],
  ['dormex_allocation_rounds', 'tenants/{tenantId}/allocationRounds/{id}', 'id'],
  ['dormex_seed_manifests', 'tenants/{tenantId}/seedManifests/{id}', 'id'],
];

const PLATFORM_SCOPED_COLLECTIONS: Array<[string, string, string]> = [
  ['dormex_schema_migrations', 'platform/meta/schemaMigrations/{id}', 'id'],
  ['dormex_platform_config', 'platform/config', 'id'],
  ['dormex_developer_principals', 'platform/security/developers/{id}', 'id'],
  ['dormex_institutions', 'tenants/{tenantId}', 'tenantId'],
  ['dormex_institution_access_requests', 'platform/requests/accessRequests/{id}', 'id'],
  ['dormex_onboarding_templates', 'platform/templates/onboarding/{id}', 'id'],
  ['dormex_platform_requests', 'platform/requests/intake/{id}', 'id'],
  ['dormex_platform_approvals', 'platform/governance/approvals/{id}', 'id'],
  ['dormex_provisioning_runs', 'platform/governance/provisioningRuns/{id}', 'id'],
  ['dormex_platform_operators', 'platform/security/operators/{id}', 'id'],
  ['dormex_platform_feature_flags', 'platform/config/featureFlags/{key}', 'key'],
  ['dormex_db_snapshots', 'platform/backups/snapshots/{id}', 'id'],
];

export const MIGRATION_SPECS: CollectionMigrationSpec[] = [
  ...TENANT_SCOPED_COLLECTIONS.map(([mongoCollection, targetPath, idempotencyKeyField]) => ({
    mongoCollection,
    targetPlane: 'FIRESTORE_TENANT_SCOPED' as const,
    targetPath,
    idempotencyKeyField,
    containsSensitiveSecrets: false,
    notes: 'Preserve original ID, tenantId, timestamps, and status fields; enforce rules via custom claims.',
  })),
  ...PLATFORM_SCOPED_COLLECTIONS.map(([mongoCollection, targetPath, idempotencyKeyField]) => ({
    mongoCollection,
    targetPlane: 'FIRESTORE_PLATFORM_SCOPED' as const,
    targetPath,
    idempotencyKeyField,
    containsSensitiveSecrets: false,
    notes: 'Accessible only to PLATFORM_STAFF custom claims (tenantId=__PLATFORM__); deny all institutional clients.',
  })),
  {
    mongoCollection: 'dormex_active_editors',
    targetPlane: 'RTDB_LIVE_STATE',
    targetPath: '/presence/{tenantId}/{editorScope}/{uid}',
    idempotencyKeyField: 'uid',
    containsSensitiveSecrets: false,
    notes: 'Use RTDB onDisconnect() to avoid Firestore write-quota burn on ephemeral presence heartbeats.',
  },
  {
    mongoCollection: 'dormex_user_credentials',
    targetPlane: 'FIREBASE_AUTH_ONLY',
    targetPath: 'Firebase Auth (scrypt password import requires Admin SDK importUsers)',
    idempotencyKeyField: 'userId',
    containsSensitiveSecrets: true,
    notes: 'Never export scrypt salt/hash to Firestore or client bundles. Re-invite users or import via Admin SDK once approved.',
  },
  {
    mongoCollection: 'dormex_sessions',
    targetPlane: 'FIREBASE_AUTH_ONLY',
    targetPath: 'Firebase Auth ID Tokens (stateless JWT + revocation check)',
    idempotencyKeyField: 'sessionId',
    containsSensitiveSecrets: true,
    notes: 'Legacy HttpOnly cookie sessions are superseded by Firebase Auth tokens; do not migrate.',
  },
  {
    mongoCollection: 'dormex_password_recovery_tokens',
    targetPlane: 'FIREBASE_AUTH_ONLY',
    targetPath: 'Firebase Auth sendPasswordResetEmail (Spark cap: 150/day)',
    idempotencyKeyField: 'tokenHashHex',
    containsSensitiveSecrets: true,
    notes: 'Do not migrate short-lived password reset tokens.',
  },
  {
    mongoCollection: 'dormex_auth_rate_limits',
    targetPlane: 'SERVER_ONLY_BLOCKED_ON_SPARK',
    targetPath: 'Firebase Auth built-in throttling + App Check / server middleware',
    idempotencyKeyField: 'rateKey',
    containsSensitiveSecrets: true,
    notes: 'Custom brute-force bucket tracking requires trusted server execution.',
  },
  {
    mongoCollection: 'dormex_background_jobs',
    targetPlane: 'SERVER_ONLY_BLOCKED_ON_SPARK',
    targetPath: 'Requires Cloud Scheduler + Cloud Functions (Blaze) or external cron worker',
    idempotencyKeyField: 'id',
    containsSensitiveSecrets: false,
    notes: '5 job types (POLICY_SCHEDULED_ACTIVATION, SESSION_CLEANUP, WAITLIST_TURN_EXPIRY, GITHUB_REQUEST_SYNC, OPERATIONAL_MAINTENANCE) cannot run autonomously on Spark.',
  },
  {
    mongoCollection: 'dormex_distributed_locks',
    targetPlane: 'SERVER_ONLY_BLOCKED_ON_SPARK',
    targetPath: 'Firestore transactions (single-doc/small-batch) or server lease manager',
    idempotencyKeyField: 'key',
    containsSensitiveSecrets: false,
    notes: 'RTDB/Firestore transactions replace short locks for atomic claims, not long-running server cron leases.',
  },
  {
    mongoCollection: 'dormex_github_webhook_events',
    targetPlane: 'SERVER_ONLY_BLOCKED_ON_SPARK',
    targetPath: 'Requires HTTPS webhook receiver with HMAC-SHA256 verification (Blaze Functions / external API)',
    idempotencyKeyField: 'deliveryId',
    containsSensitiveSecrets: true,
    notes: 'Cannot verify GitHub X-Hub-Signature-256 or mint RS256 GitHub App JWTs in browser clients.',
  },
  {
    mongoCollection: 'dormex_stored_files',
    targetPlane: 'EXTERNAL_OBJECT_STORAGE',
    targetPath: 'Cloud Storage requires Blaze; evaluate Cloudflare R2 / Google Drive OAuth / Blaze Storage metadata pointer',
    idempotencyKeyField: 'id',
    containsSensitiveSecrets: false,
    notes: 'Only store metadata pointers in Firestore. Do NOT base64-encode 5 MiB files into Firestore documents.',
  },
];

const BASE64_LARGE_REGEX = /data:[a-z0-9/+.+-]+;base64,[A-Za-z0-9+/=]{16384,}/i;

function summarizeMapping() {
  const byPlane: Record<string, number> = {};
  for (const spec of MIGRATION_SPECS) {
    byPlane[spec.targetPlane] = (byPlane[spec.targetPlane] || 0) + 1;
  }
  return {
    totalCollectionsMapped: MIGRATION_SPECS.length,
    byPlane,
    sensitiveExcludedFromClientExport: MIGRATION_SPECS.filter((s) => s.containsSensitiveSecrets).map(
      (s) => s.mongoCollection
    ),
  };
}

function validateExportDir(exportDir: string) {
  if (!fs.existsSync(exportDir)) {
    throw new Error(`Export directory not found: ${exportDir}`);
  }
  const issues: string[] = [];
  let totalDocs = 0;
  let oversizedDocs = 0;
  let base64Warnings = 0;

  for (const spec of MIGRATION_SPECS) {
    if (spec.containsSensitiveSecrets) continue;
    const filePath = path.join(exportDir, `${spec.mongoCollection}.json`);
    if (!fs.existsSync(filePath)) continue;
    const raw = fs.readFileSync(filePath, 'utf8');
    const docs = JSON.parse(raw) as unknown[];
    if (!Array.isArray(docs)) {
      issues.push(`${spec.mongoCollection}: expected JSON array`);
      continue;
    }
    totalDocs += docs.length;
    for (let i = 0; i < docs.length; i++) {
      const serialized = JSON.stringify(docs[i]);
      const byteLen = Buffer.byteLength(serialized, 'utf8');
      if (byteLen > FIRESTORE_SAFE_DOC_BYTES) {
        oversizedDocs++;
        issues.push(
          `${spec.mongoCollection}[${i}]: ${byteLen} bytes exceeds ${FIRESTORE_SAFE_DOC_BYTES} byte Firestore safety limit`
        );
      }
      if (BASE64_LARGE_REGEX.test(serialized)) {
        base64Warnings++;
        issues.push(
          `${spec.mongoCollection}[${i}]: contains embedded base64 payload > 16 KiB (move binary to object storage)`
        );
      }
    }
  }

  return { exportDir, totalDocs, oversizedDocs, base64Warnings, issues };
}

async function exportReadOnlyFromMongo(exportDir: string) {
  const uri = (process.env.MONGODB_URI || '').trim();
  if (!uri) {
    throw new Error('MONGODB_URI environment variable is required for --export-json (read-only export).');
  }
  fs.mkdirSync(exportDir, { recursive: true });
  const client = new MongoClient(uri, { readPreference: 'secondaryPreferred' });
  const manifest: Record<string, { count: number; targetPlane: FirebaseTargetPlane; exported: boolean }> = {};

  try {
    await client.connect();
    const db = client.db();
    for (const spec of MIGRATION_SPECS) {
      if (spec.containsSensitiveSecrets) {
        manifest[spec.mongoCollection] = {
          count: 0,
          targetPlane: spec.targetPlane,
          exported: false,
        };
        continue;
      }
      const docs = await db.collection(spec.mongoCollection).find({}).toArray();
      const cleaned = docs.map((d) => {
        const copy: Record<string, unknown> = { ...d };
        delete copy._id; // Preserve domain id/tenantId rather than BSON ObjectId internals
        return copy;
      });
      fs.writeFileSync(
        path.join(exportDir, `${spec.mongoCollection}.json`),
        JSON.stringify(cleaned, null, 2),
        'utf8'
      );
      manifest[spec.mongoCollection] = {
        count: cleaned.length,
        targetPlane: spec.targetPlane,
        exported: true,
      };
    }
    fs.writeFileSync(
      path.join(exportDir, '_migration_manifest.json'),
      JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          mode: 'READ_ONLY_NON_DESTRUCTIVE',
          totalCollections: MIGRATION_SPECS.length,
          manifest,
        },
        null,
        2
      ),
      'utf8'
    );
    return manifest;
  } finally {
    await client.close();
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--export-json')) {
    const idx = args.indexOf('--export-json');
    const outDir = args[idx + 1] || './tmp-firebase-export';
    const manifest = await exportReadOnlyFromMongo(outDir);
    console.log(JSON.stringify({ action: 'EXPORT_COMPLETE', outDir, collections: Object.keys(manifest).length }, null, 2));
    return;
  }

  if (args.includes('--validate-export')) {
    const idx = args.indexOf('--validate-export');
    const inDir = args[idx + 1] || './tmp-firebase-export';
    const report = validateExportDir(inDir);
    console.log(JSON.stringify({ action: 'VALIDATE_EXPORT', ...report }, null, 2));
    if (report.issues.length > 0) process.exitCode = 1;
    return;
  }

  // Default: safe offline --dry-run summary
  console.log(
    JSON.stringify(
      {
        action: 'DRY_RUN_MAPPING_PLAN',
        nonDestructive: true,
        firestoreDocLimitBytes: FIRESTORE_SAFE_DOC_BYTES,
        summary: summarizeMapping(),
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error('Migration planner error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
