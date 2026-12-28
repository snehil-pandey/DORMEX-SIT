/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Safe, Idempotent CLI Utility for DORMEX SIT Synthetic Demo Seed Operations (`/i/demo-clg`).
 *
 * Usage:
 *   npm run seed:dry-run
 *   npm run seed:test
 *   npm run seed:verify
 *   npm run seed:cleanup
 *
 * Live Firebase Write (run from your machine with dormex-sit Admin credentials in env):
 *   npx tsx scripts/seed/sit-seed.ts --test --live --target-namespace=demo_sit_v1 --backup-confirmed
 *   npx tsx scripts/seed/sit-seed.ts --cleanup --live --target-namespace=demo_sit_v1 --backup-confirmed
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  generateNegativeTestFixtures,
  generateSitSyntheticDataset,
  SIT_DEMO_NAMESPACE,
  validateSitDataset,
  type SitSyntheticDataset,
} from './sitDataset';

export interface SeedRunReport {
  mode: 'dry-run' | 'test' | 'verify' | 'cleanup';
  namespace: string;
  target: 'memory' | 'local-artifact' | 'firebase-live';
  inserted: number;
  updated: number;
  skipped: number;
  rejected: number;
  removed: number;
  checksumSha256: string | null;
  artifactPath: string | null;
  rtdbImportPath: string | null;
  valid: boolean;
  issues: Array<{ code: string; entity: string; message: string }>;
  negativeFixturesIsolated: number;
}

const ARTIFACTS_DIR = path.resolve(process.cwd(), '.seed-artifacts');

function parseArgs(argv: string[]) {
  const flags = new Set<string>();
  const values = new Map<string, string>();
  for (const arg of argv) {
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq >= 0) {
        values.set(arg.slice(2, eq), arg.slice(eq + 1));
      } else {
        flags.add(arg.slice(2));
      }
    }
  }
  return { flags, values };
}

function getArtifactPath(namespace: string): string {
  if (!/^[a-z0-9_-]{3,48}$/i.test(namespace)) {
    throw new Error(`Unsafe seed namespace "${namespace}". Use only alphanumeric, _, or -.`);
  }
  return path.join(ARTIFACTS_DIR, `${namespace}.json`);
}

function getRtdbImportPath(namespace: string): string {
  if (!/^[a-z0-9_-]{3,48}$/i.test(namespace)) {
    throw new Error(`Unsafe seed namespace "${namespace}".`);
  }
  return path.join(ARTIFACTS_DIR, `${namespace}-rtdb-import.json`);
}

function buildRtdbMirrorPayload(dataset: SitSyntheticDataset): Record<string, unknown> {
  const tenantId = dataset.institution.tenantId;
  const now = Date.now();
  const liveSeats: Record<string, Record<string, unknown>> = {};
  for (const hostel of dataset.hostels) {
    const hSeats = dataset.seats.filter((s) => s.hostelId === hostel.id);
    liveSeats[hostel.id] = {
      buildingId: hostel.id,
      availableCount: hSeats.filter((s) => s.status === 'AVAILABLE').length,
      occupiedCount: hSeats.filter((s) => s.status === 'OCCUPIED').length,
      maintenanceCount: hSeats.filter((s) => s.status === 'MAINTENANCE').length,
      isSyntheticDemo: true,
      updatedAt: now,
    };
  }
  const livePools: Record<string, Record<string, unknown>> = {
    [`${dataset.institution.namespace}_pool_general`]: {
      cycleId: `${dataset.institution.namespace}_cycle_2026_27`,
      poolCode: 'GENERAL',
      maxTotalAdmissions: 20,
      standardCapBeforeRelease: 15,
      reservedPriorityPlaces: 5,
      admittedStandardCount: Math.min(15, dataset.allocations.length),
      admittedPriorityCount: 0,
      totalAdmittedCount: Math.min(15, dataset.allocations.length),
      priorityWindowOpen: true,
      activeTurnStudentId: null,
      turnExpiresAt: null,
      waitingCount: dataset.students.filter((s) => s.status === 'ACTIVE_WAITLIST').length,
      isSyntheticDemo: true,
      updatedAt: now,
    },
  };
  return {
    livePools: { [tenantId]: livePools },
    liveSeats: { [tenantId]: liveSeats },
  };
}

function countDatasetRecords(dataset: SitSyntheticDataset): number {
  return (
    1 +
    dataset.hostels.length +
    dataset.blocks.length +
    dataset.floors.length +
    dataset.rooms.length +
    dataset.seats.length +
    dataset.staff.length +
    dataset.students.length +
    dataset.allocations.length +
    dataset.notices.length +
    dataset.maintenanceRequests.length +
    dataset.complaints.length +
    dataset.studentRequests.length +
    dataset.notifications.length +
    dataset.activityHistory.length +
    dataset.auditRecords.length
  );
}

interface StoredArtifactEnvelope {
  namespace: string;
  checksumSha256: string;
  writtenAt: string;
  manifestIds: string[];
  dataset: SitSyntheticDataset;
}

function buildManifestIds(dataset: SitSyntheticDataset): string[] {
  return [
    dataset.institution.id,
    ...dataset.hostels.map((x) => x.id),
    ...dataset.blocks.map((x) => x.id),
    ...dataset.floors.map((x) => x.id),
    ...dataset.rooms.map((x) => x.id),
    ...dataset.seats.map((x) => x.id),
    ...dataset.staff.map((x) => x.id),
    ...dataset.students.map((x) => x.id),
    ...dataset.allocations.map((x) => x.id),
    ...dataset.notices.map((x) => x.id),
    ...dataset.maintenanceRequests.map((x) => x.id),
    ...dataset.complaints.map((x) => x.id),
    ...dataset.studentRequests.map((x) => x.id),
    ...dataset.notifications.map((x) => x.id),
    ...dataset.activityHistory.map((x) => x.id),
    ...dataset.auditRecords.map((x) => x.id),
  ];
}

function assertLiveSafeguards(backupConfirmed?: boolean): void {
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'Refusing live seed write when NODE_ENV=production. Run against staging or isolated demo namespace.'
    );
  }
  if (!backupConfirmed) {
    throw new Error(
      'Live seed requires explicit --backup-confirmed flag before writing to Firebase.'
    );
  }
  if (
    !process.env.FIREBASE_ADMIN_PROJECT_ID ||
    !process.env.FIREBASE_ADMIN_CLIENT_EMAIL ||
    !process.env.FIREBASE_ADMIN_PRIVATE_KEY
  ) {
    throw new Error(
      'Live Firebase Admin credentials are not configured in this environment. Use --dry-run or --test.'
    );
  }
  if (process.env.FIREBASE_ADMIN_PROJECT_ID.trim() === 'spheric-freehold-9drm3') {
    throw new Error(
      'Refusing live write: SIT seed script must never target the AI Studio testing project.'
    );
  }
}

async function initLiveAdmin() {
  const { initializeApp, getApps, getApp, cert } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  const { getDatabase } = await import('firebase-admin/database');

  const targetProjectId = process.env.FIREBASE_ADMIN_PROJECT_ID!.trim();
  const rawKey = (process.env.FIREBASE_ADMIN_PRIVATE_KEY || '').trim();
  const privateKey = rawKey.replace(/^["']|["']$/g, '').replace(/\\n/g, '\n');
  const databaseURL = (process.env.FIREBASE_ADMIN_DATABASE_URL || '').trim() || undefined;

  const existing = getApps();
  if (existing.length > 0) {
    const existingProjectId = String(getApp().options.projectId || '').trim();
    if (existingProjectId && existingProjectId !== targetProjectId) {
      throw new Error(
        `Refusing live write: existing Firebase app targets "${existingProjectId}" instead of "${targetProjectId}".`
      );
    }
  }

  const app =
    existing.length > 0
      ? getApp()
      : initializeApp({
          credential: cert({
            projectId: targetProjectId,
            clientEmail: process.env.FIREBASE_ADMIN_CLIENT_EMAIL!,
            privateKey,
          }),
          databaseURL,
        });

  return {
    db: getFirestore(app, '(default)'),
    rtdb: databaseURL ? getDatabase(app) : null,
  };
}

export async function runLiveSitSeed(options: {
  mode: 'test' | 'cleanup';
  namespace: string;
  backupConfirmed?: boolean;
}): Promise<SeedRunReport> {
  assertLiveSafeguards(options.backupConfirmed);
  const dataset = generateSitSyntheticDataset(options.namespace);
  const validation = validateSitDataset(dataset);
  const negativeFixtures = generateNegativeTestFixtures();
  if (options.mode === 'test' && !validation.valid) {
    return {
      mode: 'test',
      namespace: options.namespace,
      target: 'firebase-live',
      inserted: 0,
      updated: 0,
      skipped: 0,
      rejected: validation.issues.length,
      removed: 0,
      checksumSha256: dataset.checksumSha256,
      artifactPath: null,
      rtdbImportPath: null,
      valid: false,
      issues: validation.issues,
      negativeFixturesIsolated: negativeFixtures.length,
    };
  }

  const { db, rtdb } = await initLiveAdmin();
  const tenantId = dataset.institution.tenantId;
  const tenantRef = db.doc(`tenants/${tenantId}`);

  const docEntries: Array<[string, Record<string, unknown>]> = [
    [
      `tenants/${tenantId}`,
      {
        ...dataset.institution,
        activeBuildingCount: dataset.hostels.length,
        openCycleCount: 1,
        checksumSha256: dataset.checksumSha256,
      },
    ],
    ...dataset.hostels.map((h): [string, Record<string, unknown>] => [`tenants/${tenantId}/buildings/${h.id}`, { ...h }]),
    ...dataset.floors.map((f): [string, Record<string, unknown>] => [`tenants/${tenantId}/floors/${f.id}`, { ...f }]),
    ...dataset.rooms.map((r): [string, Record<string, unknown>] => [`tenants/${tenantId}/rooms/${r.id}`, { ...r }]),
    ...dataset.seats.map((s): [string, Record<string, unknown>] => [`tenants/${tenantId}/seats/${s.id}`, { ...s }]),
    ...dataset.students.map((st): [string, Record<string, unknown>] => [`tenants/${tenantId}/students/${st.id}`, { ...st }]),
    ...dataset.allocations.map((a): [string, Record<string, unknown>] => [`tenants/${tenantId}/allocationDecisions/${a.id}`, { ...a }]),
    ...dataset.complaints.map((c): [string, Record<string, unknown>] => [`tenants/${tenantId}/complaints/${c.id}`, { ...c }]),
    ...dataset.notifications.map((n): [string, Record<string, unknown>] => [`tenants/${tenantId}/notifications/${n.id}`, { ...n }]),
    ...dataset.auditRecords.map((ev): [string, Record<string, unknown>] => [
      `tenants/${tenantId}/auditEvents/${String(ev.seq).padStart(10, '0')}`,
      { ...ev },
    ]),
  ];

  const CHUNK_SIZE = 400;
  if (options.mode === 'cleanup') {
    for (let i = 0; i < docEntries.length; i += CHUNK_SIZE) {
      const batch = db.batch();
      for (const [docPath] of docEntries.slice(i, i + CHUNK_SIZE)) {
        batch.delete(db.doc(docPath));
      }
      await batch.commit();
    }
    if (rtdb) {
      await rtdb.ref(`livePools/${tenantId}`).remove();
      await rtdb.ref(`liveSeats/${tenantId}`).remove();
    }
    return {
      mode: 'cleanup',
      namespace: options.namespace,
      target: 'firebase-live',
      inserted: 0,
      updated: 0,
      skipped: 0,
      rejected: 0,
      removed: docEntries.length,
      checksumSha256: null,
      artifactPath: null,
      rtdbImportPath: null,
      valid: true,
      issues: [],
      negativeFixturesIsolated: negativeFixtures.length,
    };
  }

  const existingTenant = await tenantRef.get();
  const isUpdate = existingTenant.exists;
  for (let i = 0; i < docEntries.length; i += CHUNK_SIZE) {
    const batch = db.batch();
    for (const [docPath, payload] of docEntries.slice(i, i + CHUNK_SIZE)) {
      batch.set(db.doc(docPath), payload, { merge: true });
    }
    await batch.commit();
  }
  if (rtdb) {
    const rtdbPayload = buildRtdbMirrorPayload(dataset);
    await rtdb.ref(`livePools/${tenantId}`).set((rtdbPayload.livePools as Record<string, unknown>)[tenantId]);
    await rtdb.ref(`liveSeats/${tenantId}`).set((rtdbPayload.liveSeats as Record<string, unknown>)[tenantId]);
  }

  return {
    mode: 'test',
    namespace: options.namespace,
    target: 'firebase-live',
    inserted: isUpdate ? 0 : docEntries.length,
    updated: isUpdate ? docEntries.length : 0,
    skipped: 0,
    rejected: 0,
    removed: 0,
    checksumSha256: dataset.checksumSha256,
    artifactPath: null,
    rtdbImportPath: null,
    valid: true,
    issues: [],
    negativeFixturesIsolated: negativeFixtures.length,
  };
}

export function runSitSeedOperation(options: {
  mode: 'dry-run' | 'test' | 'verify' | 'cleanup';
  namespace?: string;
  live?: boolean;
  backupConfirmed?: boolean;
}): SeedRunReport {
  const namespace = options.namespace || SIT_DEMO_NAMESPACE;
  const artifactPath = getArtifactPath(namespace);
  const rtdbImportPath = getRtdbImportPath(namespace);
  const negativeFixtures = generateNegativeTestFixtures();

  if (options.live) {
    assertLiveSafeguards(options.backupConfirmed);
    throw new Error('Use the CLI entrypoint (npx tsx scripts/seed/sit-seed.ts --live ...) for async live writes.');
  }

  if (options.mode === 'dry-run') {
    const dataset = generateSitSyntheticDataset(namespace);
    const validation = validateSitDataset(dataset);
    return {
      mode: 'dry-run',
      namespace,
      target: 'memory',
      inserted: 0,
      updated: 0,
      skipped: countDatasetRecords(dataset),
      rejected: validation.issues.length,
      removed: 0,
      checksumSha256: dataset.checksumSha256,
      artifactPath: null,
      rtdbImportPath: null,
      valid: validation.valid,
      issues: validation.issues,
      negativeFixturesIsolated: negativeFixtures.length,
    };
  }

  if (options.mode === 'test') {
    const dataset = generateSitSyntheticDataset(namespace);
    const validation = validateSitDataset(dataset);
    if (!validation.valid) {
      return {
        mode: 'test',
        namespace,
        target: 'local-artifact',
        inserted: 0,
        updated: 0,
        skipped: 0,
        rejected: validation.issues.length,
        removed: 0,
        checksumSha256: dataset.checksumSha256,
        artifactPath,
        rtdbImportPath: null,
        valid: false,
        issues: validation.issues,
        negativeFixturesIsolated: negativeFixtures.length,
      };
    }

    fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
    let inserted = 0;
    let updated = 0;
    let skipped = 0;

    const total = countDatasetRecords(dataset);
    if (fs.existsSync(artifactPath)) {
      const existing = JSON.parse(fs.readFileSync(artifactPath, 'utf8')) as StoredArtifactEnvelope;
      if (existing.checksumSha256 === dataset.checksumSha256) {
        skipped = total;
      } else {
        updated = total;
      }
    } else {
      inserted = total;
    }

    const envelope: StoredArtifactEnvelope = {
      namespace,
      checksumSha256: dataset.checksumSha256,
      writtenAt: new Date().toISOString(),
      manifestIds: buildManifestIds(dataset),
      dataset,
    };
    fs.writeFileSync(artifactPath, JSON.stringify(envelope, null, 2), 'utf8');
    fs.writeFileSync(rtdbImportPath, JSON.stringify(buildRtdbMirrorPayload(dataset), null, 2), 'utf8');

    return {
      mode: 'test',
      namespace,
      target: 'local-artifact',
      inserted,
      updated,
      skipped,
      rejected: 0,
      removed: 0,
      checksumSha256: dataset.checksumSha256,
      artifactPath: path.relative(process.cwd(), artifactPath),
      rtdbImportPath: path.relative(process.cwd(), rtdbImportPath),
      valid: true,
      issues: [],
      negativeFixturesIsolated: negativeFixtures.length,
    };
  }

  if (options.mode === 'verify') {
    let dataset: SitSyntheticDataset;
    let target: SeedRunReport['target'] = 'memory';
    let relPath: string | null = null;
    if (fs.existsSync(artifactPath)) {
      const existing = JSON.parse(fs.readFileSync(artifactPath, 'utf8')) as StoredArtifactEnvelope;
      dataset = existing.dataset;
      target = 'local-artifact';
      relPath = path.relative(process.cwd(), artifactPath);
    } else {
      dataset = generateSitSyntheticDataset(namespace);
    }
    const validation = validateSitDataset(dataset);
    return {
      mode: 'verify',
      namespace,
      target,
      inserted: 0,
      updated: 0,
      skipped: countDatasetRecords(dataset),
      rejected: validation.issues.length,
      removed: 0,
      checksumSha256: dataset.checksumSha256,
      artifactPath: relPath,
      rtdbImportPath: fs.existsSync(rtdbImportPath)
        ? path.relative(process.cwd(), rtdbImportPath)
        : null,
      valid: validation.valid,
      issues: validation.issues,
      negativeFixturesIsolated: negativeFixtures.length,
    };
  }

  // cleanup (strictly scoped to single namespace manifest artifact)
  let removed = 0;
  if (fs.existsSync(artifactPath)) {
    const existing = JSON.parse(fs.readFileSync(artifactPath, 'utf8')) as StoredArtifactEnvelope;
    if (existing.namespace !== namespace) {
      throw new Error(
        `Refusing cleanup: artifact namespace (${existing.namespace}) != requested (${namespace}).`
      );
    }
    removed = existing.manifestIds.length;
    fs.unlinkSync(artifactPath);
  }
  if (fs.existsSync(rtdbImportPath)) {
    fs.unlinkSync(rtdbImportPath);
  }
  return {
    mode: 'cleanup',
    namespace,
    target: 'local-artifact',
    inserted: 0,
    updated: 0,
    skipped: 0,
    rejected: 0,
    removed,
    checksumSha256: null,
    artifactPath: path.relative(process.cwd(), artifactPath),
    rtdbImportPath: path.relative(process.cwd(), rtdbImportPath),
    valid: true,
    issues: [],
    negativeFixturesIsolated: negativeFixtures.length,
  };
}

const isMainModule =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1]?.includes('sit-seed');

if (isMainModule) {
  const { flags, values } = parseArgs(process.argv.slice(2));
  const mode: SeedRunReport['mode'] = flags.has('dry-run')
    ? 'dry-run'
    : flags.has('test')
      ? 'test'
      : flags.has('verify')
        ? 'verify'
        : flags.has('cleanup')
          ? 'cleanup'
          : 'dry-run';

  const namespace = values.get('target-namespace') || values.get('namespace') || SIT_DEMO_NAMESPACE;
  const run = async () => {
    const report = flags.has('live')
      ? await runLiveSitSeed({
          mode: mode === 'cleanup' ? 'cleanup' : 'test',
          namespace,
          backupConfirmed: flags.has('backup-confirmed'),
        })
      : runSitSeedOperation({
          mode,
          namespace,
          live: false,
          backupConfirmed: flags.has('backup-confirmed'),
        });
    console.log(JSON.stringify(report, null, 2));
    if (!report.valid) process.exit(1);
  };
  run().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
