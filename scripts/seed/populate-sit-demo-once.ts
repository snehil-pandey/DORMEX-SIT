/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * One-Time Live Population Script for `dormex-sit` (`/i/demo-clg` — SIT Synthetic Demo).
 *
 * SAFETY CONTRACT:
 * - Strictly manual, one-time execution. Never runs during tests, builds, linting, or CI.
 * - Requires explicit `--confirm-project=dormex-sit`.
 * - Verifies `FIREBASE_ADMIN_PROJECT_ID === 'dormex-sit'` EXACTLY.
 * - Checks BOTH `tenants/tenant_sit_demo_v1` and `tenants where slug == 'demo-clg'` and
 *   REFUSES duplicate population by default (never overwrites or deletes existing data).
 * - Leaves all demo records in Firebase after completion (zero auto-cleanup, zero cron).
 * - Never creates Firebase Auth passwords in source code; prints controlled setup instructions.
 *
 * Run:
 *   npm run seed:sit-demo -- --confirm-project=dormex-sit
 * Dry-run schema check (zero network calls):
 *   npm run seed:sit-demo -- --plan-only
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  generateSitSyntheticDataset,
  SIT_DEMO_NAMESPACE,
  validateSitDataset,
  type SitSyntheticDataset,
} from './sitDataset';

export const TARGET_FIREBASE_PROJECT_ID = 'dormex-sit' as const;
export const DEMO_CLG_SLUG = 'demo-clg' as const;

export interface FirestoreDocEntry {
  path: string;
  collection: string;
  data: Record<string, unknown>;
}

export interface DemoClgSeedPlan {
  projectId: string;
  tenantId: string;
  slug: string;
  checksumSha256: string;
  firestoreDocs: FirestoreDocEntry[];
  collectionCounts: Record<string, number>;
  rtdbPaths: {
    livePools: Record<string, Record<string, unknown>>;
    liveSeats: Record<string, Record<string, unknown>>;
  };
}

export interface LivePopulationReport {
  ok: boolean;
  executedAt: string;
  projectId: string;
  tenantId: string;
  slug: string;
  portalPath: string;
  loginPath: string;
  checksumSha256: string;
  collectionCounts: Record<string, number>;
  totalFirestoreDocsWritten: number;
  rtdbPathsWritten: string[];
  verification: {
    tenantExistsWithActiveDemoClgSlug: boolean;
    studentCount: number;
    departmentCount: number;
    buildingCount: number;
    roomCount: number;
    seatCount: number;
    auditHeadPresent: boolean;
    rtdbPoolsPresent: boolean;
    rtdbSeatsPresent: boolean;
  };
  authSetupNote: string;
}

export function buildDemoClgFirestorePlan(
  namespace: string = SIT_DEMO_NAMESPACE
): DemoClgSeedPlan {
  const dataset: SitSyntheticDataset = generateSitSyntheticDataset(namespace);
  const validation = validateSitDataset(dataset);
  if (!validation.valid) {
    throw new Error(
      `SIT dataset failed validation before plan creation: ${JSON.stringify(validation.issues)}`
    );
  }

  const tenantId = dataset.institution.tenantId;
  const cycleId = `${namespace}_cycle_2026_27`;
  const generalPoolId = `${namespace}_pool_general`;
  const meritPoolId = `${namespace}_pool_merit`;
  const nowIso = dataset.institution.createdAt;
  const nowMs = Date.parse(nowIso);

  const docs: FirestoreDocEntry[] = [];
  const push = (collection: string, docPath: string, data: Record<string, unknown>) => {
    docs.push({ path: docPath, collection, data });
  };

  // 1. Root tenant doc (matches api/v1/public/institutions.ts contract)
  push('tenants', `tenants/${tenantId}`, {
    tenantId,
    slug: DEMO_CLG_SLUG,
    lifecycleState: 'ACTIVE',
    institutionName: dataset.institution.institutionName,
    systemDisplayName: dataset.institution.systemDisplayName,
    institutionLogoText: dataset.institution.institutionLogoText,
    accentColorHex: dataset.institution.accentColorHex,
    loginPageSubtitle: dataset.institution.loginPageSubtitle,
    portalPath: '/i/demo-clg',
    loginPath: '/i/demo-clg/login',
    campusAddress: dataset.institution.campusAddress,
    location: dataset.institution.location,
    institutionCode: dataset.institution.institutionCode,
    terminology: {
      student: 'Student',
      hostel: 'Hostel',
      room: 'Room',
      seat: 'Bed',
      warden: 'Warden',
    },
    activeBuildingCount: dataset.hostels.length,
    openCycleCount: 1,
    isSyntheticDemo: true,
    seedVersion: dataset.institution.seedVersion,
    checksumSha256: dataset.checksumSha256,
    createdAt: nowIso,
  });

  // 2. All 13 official SIT departments
  for (const dept of dataset.departments) {
    push('academicDepartments', `tenants/${tenantId}/academicDepartments/${dept.code}`, {
      id: dept.code,
      tenantId,
      code: dept.code,
      name: dept.name,
      targetSyntheticStudents: dept.targetStudents,
      isSyntheticDemo: true,
    });
  }

  // 3. Physical hierarchy: buildings, floors, rooms, seats (matching firestore.indexes.json)
  for (const h of dataset.hostels) {
    push('buildings', `tenants/${tenantId}/buildings/${h.id}`, {
      ...h,
      lifecycleState: 'ACTIVE',
      campusName: dataset.institution.location,
    });
  }
  for (const f of dataset.floors) {
    push('floors', `tenants/${tenantId}/floors/${f.id}`, {
      ...f,
      buildingId: f.hostelId,
    });
  }
  for (const r of dataset.rooms) {
    push('rooms', `tenants/${tenantId}/rooms/${r.id}`, {
      ...r,
      buildingId: r.hostelId,
    });
  }
  for (const s of dataset.seats) {
    push('seats', `tenants/${tenantId}/seats/${s.id}`, {
      ...s,
      buildingId: s.hostelId,
      seatLabel: s.seatCode,
    });
  }

  // 4. Allocation cycle & pools (enforces 20 = 15 Standard + 5 Priority invariant)
  const waitlistStudents = dataset.students.filter((st) => st.status === 'ACTIVE_WAITLIST');
  push('allocationCycles', `tenants/${tenantId}/allocationCycles/${cycleId}`, {
    id: cycleId,
    tenantId,
    name: '2026-27 Demo Allocation Cycle (SYNTHETIC)',
    academicSession: '2026-27',
    status: 'ACTIVE',
    maxTotalAdmissions: 20,
    standardCapBeforeRelease: 15,
    reservedPriorityPlaces: 5,
    priorityWindowOpen: true,
    priorityWindowClosesAt: '2026-09-15T18:00:00.000Z',
    admittedStandardCount: 0,
    admittedPriorityCount: 0,
    totalAdmittedCount: 0,
    isSyntheticDemo: true,
  });

  const poolBase = {
    tenantId,
    cycleId,
    maxTotalAdmissions: 20,
    standardCapBeforeRelease: 15,
    reservedPriorityPlaces: 5,
    admittedStandardCount: 0,
    admittedPriorityCount: 0,
    totalAdmittedCount: 0,
    priorityWindowOpen: true,
    activeTurnStudentId: null,
    activeTurnEntryId: null,
    turnExpiresAt: null,
    turnDurationSeconds: 900,
    isSyntheticDemo: true,
    updatedAt: nowMs,
  };
  push('allocationPools', `tenants/${tenantId}/allocationPools/${generalPoolId}`, {
    id: generalPoolId,
    poolCode: 'GENERAL',
    ...poolBase,
  });
  push('allocationPools', `tenants/${tenantId}/allocationPools/${meritPoolId}`, {
    id: meritPoolId,
    poolCode: 'MERIT',
    ...poolBase,
  });

  // 5. All 300 synthetic students (matching firestore.rules & firestore.indexes.json)
  dataset.students.forEach((st, idx) => {
    const isPriority = (idx + 1) % 4 === 0;
    const verified = st.status !== 'PENDING_VERIFICATION';
    const eligible = st.status === 'ACTIVE_WAITLIST' || st.status === 'ALLOCATED';
    push('students', `tenants/${tenantId}/students/${st.id}`, {
      ...st,
      applicationStatus:
        st.status === 'ALLOCATED'
          ? 'ALLOCATED'
          : st.status === 'PENDING_VERIFICATION'
            ? 'PENDING_VERIFICATION'
            : st.status === 'WITHDRAWN'
              ? 'WITHDRAWN'
              : st.status === 'SUSPENDED'
                ? 'SUSPENDED'
                : 'VERIFIED',
      documentsVerified: verified,
      isEligibleForAllocation: eligible,
      assignedPriorityRank: idx + 1,
      quotaCategory: isPriority ? 'PRIORITY' : 'STANDARD',
      allocatedSeatId: st.seatId,
      preferredPool: isPriority ? 'MERIT' : 'GENERAL',
      wishlistRoomNumbers: [],
      invitedRoommateStudentId: null,
    });
  });

  // 6. Waiting room entries (sample waitlisted students matching composite indexes)
  waitlistStudents.slice(0, 12).forEach((st, idx) => {
    const entryId = `${namespace}_wait_${String(idx + 1).padStart(3, '0')}`;
    const poolCode = idx % 3 === 0 ? 'MERIT' : 'GENERAL';
    push('waitingRoom', `tenants/${tenantId}/waitingRoom/${entryId}`, {
      id: entryId,
      tenantId,
      cycleId,
      poolId: poolCode === 'MERIT' ? meritPoolId : generalPoolId,
      poolCode,
      studentId: st.id,
      usn: st.usn,
      quotaCategory: poolCode === 'MERIT' ? 'PRIORITY' : 'STANDARD',
      deterministicRankScore: 1000 - idx,
      priorityRank: idx + 1,
      status: 'WAITING',
      joinedAt: st.createdAt,
      joinedSeq: idx + 1,
      activatedAt: null,
      turnExpiresAt: null,
      confirmedSeatId: null,
      idempotencyKey: `seed_wait_${entryId}`,
      isSyntheticDemo: true,
    });
  });

  // 7. Allocation decisions (1:1 with allocated students & occupied seats)
  for (const alloc of dataset.allocations) {
    push('allocationDecisions', `tenants/${tenantId}/allocationDecisions/${alloc.id}`, {
      ...alloc,
    });
  }

  // 8. Complaints (strictly matches firestore.rules allowed keys)
  for (const c of dataset.complaints) {
    push('complaints', `tenants/${tenantId}/complaints/${c.id}`, {
      id: c.id,
      tenantId,
      studentId: c.studentId,
      category: c.category,
      title: c.title,
      description: c.description,
      status: c.status === 'OPEN' ? 'OPEN' : 'OPEN',
      createdAt: c.createdAt,
    });
  }

  // 9. Notifications (matches firestore.indexes.json)
  for (const n of dataset.notifications) {
    push('notifications', `tenants/${tenantId}/notifications/${n.id}`, {
      ...n,
    });
  }

  // 10. Canonical role metadata & staff pointers (zero passwords / hashes)
  for (const role of [
    { id: 'CHIEF_WARDEN', label: 'Chief Warden', accountCategory: 'OFFICE_PERSONNEL' },
    { id: 'HOSTEL_OFFICE', label: 'Hostel Office', accountCategory: 'OFFICE_PERSONNEL' },
    { id: 'WARDEN', label: 'Warden', accountCategory: 'OFFICE_PERSONNEL' },
    { id: 'DEPUTY_WARDEN', label: 'Deputy Warden', accountCategory: 'OFFICE_PERSONNEL' },
    { id: 'STUDENT', label: 'Student', accountCategory: 'ORDINARY_USER' },
  ]) {
    push('roles', `tenants/${tenantId}/roles/${role.id}`, {
      ...role,
      tenantId,
      isSyntheticDemo: true,
    });
  }
  for (const staff of dataset.staff) {
    push('users', `tenants/${tenantId}/users/${staff.id}`, {
      id: staff.id,
      tenantId,
      staffCode: staff.staffCode,
      fullName: staff.fullName,
      canonicalRole: staff.role,
      accountCategory: 'OFFICE_PERSONNEL',
      assignedHostelId: staff.assignedHostelId,
      email: staff.email,
      isSyntheticDemo: true,
    });
  }

  // 11. Hash-chained audit ledger + auditMeta/head (matches firebaseAdminAllocation.ts)
  for (const ev of dataset.auditRecords) {
    const padded = String(ev.seq).padStart(10, '0');
    push('auditEvents', `tenants/${tenantId}/auditEvents/${padded}`, {
      seq: ev.seq,
      id: ev.id,
      tenantId,
      actorId: ev.actorId,
      eventType: ev.eventType,
      category: 'SEED',
      sequenceNumber: ev.seq,
      entityId: ev.entityId,
      previousHash: ev.previousHash,
      hash: ev.eventHash,
      timestamp: ev.timestamp,
      isSyntheticDemo: true,
    });
  }
  const lastAudit = dataset.auditRecords[dataset.auditRecords.length - 1];
  push('auditMeta', `tenants/${tenantId}/auditMeta/head`, {
    seq: lastAudit.seq,
    hash: lastAudit.eventHash,
    updatedAt: lastAudit.timestamp,
  });

  const collectionCounts: Record<string, number> = {};
  for (const d of docs) {
    collectionCounts[d.collection] = (collectionCounts[d.collection] || 0) + 1;
  }

  // 12. Only required RTDB live-mirror paths (zero presence / fake userSignals)
  const liveSeats: Record<string, Record<string, unknown>> = {};
  for (const h of dataset.hostels) {
    const hSeats = dataset.seats.filter((s) => s.hostelId === h.id);
    liveSeats[h.id] = {
      buildingId: h.id,
      availableCount: hSeats.filter((s) => s.status === 'AVAILABLE').length,
      occupiedCount: hSeats.filter((s) => s.status === 'OCCUPIED').length,
      updatedAt: nowMs,
    };
  }
  const livePools: Record<string, Record<string, unknown>> = {
    [generalPoolId]: {
      cycleId,
      poolCode: 'GENERAL',
      maxTotalAdmissions: 20,
      standardCapBeforeRelease: 15,
      reservedPriorityPlaces: 5,
      admittedStandardCount: 0,
      admittedPriorityCount: 0,
      totalAdmittedCount: 0,
      priorityWindowOpen: true,
      activeTurnStudentId: null,
      turnExpiresAt: null,
      waitingCount: Math.min(12, waitlistStudents.length),
      updatedAt: nowMs,
    },
    [meritPoolId]: {
      cycleId,
      poolCode: 'MERIT',
      maxTotalAdmissions: 20,
      standardCapBeforeRelease: 15,
      reservedPriorityPlaces: 5,
      admittedStandardCount: 0,
      admittedPriorityCount: 0,
      totalAdmittedCount: 0,
      priorityWindowOpen: true,
      activeTurnStudentId: null,
      turnExpiresAt: null,
      waitingCount: 4,
      updatedAt: nowMs,
    },
  };

  return {
    projectId: TARGET_FIREBASE_PROJECT_ID,
    tenantId,
    slug: DEMO_CLG_SLUG,
    checksumSha256: dataset.checksumSha256,
    firestoreDocs: docs,
    collectionCounts,
    rtdbPaths: { livePools, liveSeats },
  };
}

export function assertExactDormexSitLiveEnv(params: {
  confirmProject?: string;
  projectId?: string;
  clientEmail?: string;
  privateKey?: string;
  databaseURL?: string;
}): void {
  if (params.confirmProject !== TARGET_FIREBASE_PROJECT_ID) {
    throw new Error(
      `Refusing live write: pass --confirm-project=${TARGET_FIREBASE_PROJECT_ID} explicitly.`
    );
  }
  if ((params.projectId || '').trim() !== TARGET_FIREBASE_PROJECT_ID) {
    throw new Error(
      `Refusing live write: FIREBASE_ADMIN_PROJECT_ID must be exactly "${TARGET_FIREBASE_PROJECT_ID}".`
    );
  }
  if (!(params.clientEmail || '').trim()) {
    throw new Error('Missing FIREBASE_ADMIN_CLIENT_EMAIL.');
  }
  const key = (params.privateKey || '').trim().replace(/^["']|["']$/g, '').replace(/\\n/g, '\n');
  if (!key.includes('BEGIN') || !key.includes('PRIVATE KEY')) {
    throw new Error('Missing or invalid FIREBASE_ADMIN_PRIVATE_KEY.');
  }
  if (!(params.databaseURL || '').trim().startsWith('https://')) {
    throw new Error('Missing or invalid FIREBASE_ADMIN_DATABASE_URL.');
  }
}

async function executeOneTimeLivePopulation(confirmProject: string): Promise<LivePopulationReport> {
  const projectId = process.env.FIREBASE_ADMIN_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_ADMIN_CLIENT_EMAIL;
  const rawPrivateKey = process.env.FIREBASE_ADMIN_PRIVATE_KEY;
  const databaseURL = process.env.FIREBASE_ADMIN_DATABASE_URL;

  assertExactDormexSitLiveEnv({
    confirmProject,
    projectId,
    clientEmail,
    privateKey: rawPrivateKey,
    databaseURL,
  });

  const plan = buildDemoClgFirestorePlan(SIT_DEMO_NAMESPACE);

  const { initializeApp, getApps, getApp, cert } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  const { getDatabase } = await import('firebase-admin/database');

  const privateKey = rawPrivateKey!.trim().replace(/^["']|["']$/g, '').replace(/\\n/g, '\n');
  const existing = getApps();
  if (existing.length > 0) {
    const existingProjectId = String(getApp().options.projectId || '').trim();
    if (existingProjectId && existingProjectId !== TARGET_FIREBASE_PROJECT_ID) {
      throw new Error(
        `Refusing live write: existing Firebase app targets "${existingProjectId}" instead of "${TARGET_FIREBASE_PROJECT_ID}".`
      );
    }
  }

  const app =
    existing.length > 0
      ? getApp()
      : initializeApp({
          credential: cert({
            projectId: projectId!.trim(),
            clientEmail: clientEmail!.trim(),
            privateKey,
          }),
          databaseURL: databaseURL!.trim(),
        });

  const db = getFirestore(app, '(default)');
  const rtdb = getDatabase(app);

  // Refuse duplicate population by default
  const existingById = await db.doc(`tenants/${plan.tenantId}`).get();
  const existingBySlug = await db
    .collection('tenants')
    .where('slug', '==', DEMO_CLG_SLUG)
    .limit(1)
    .get();
  if (existingById.exists || !existingBySlug.empty) {
    throw new Error(
      `DEMO_CLG_ALREADY_EXISTS: tenant "${plan.tenantId}" or slug "${DEMO_CLG_SLUG}" is already populated in ${TARGET_FIREBASE_PROJECT_ID}. Refusing duplicate write.`
    );
  }

  // Write Firestore docs in chunked batches (400 docs/batch < 500 hard limit)
  const CHUNK_SIZE = 400;
  for (let i = 0; i < plan.firestoreDocs.length; i += CHUNK_SIZE) {
    const batch = db.batch();
    for (const entry of plan.firestoreDocs.slice(i, i + CHUNK_SIZE)) {
      batch.set(db.doc(entry.path), entry.data, { merge: false });
    }
    await batch.commit();
  }

  // Write only required RTDB live-mirror paths
  const rtdbPathsWritten: string[] = [];
  for (const [poolId, payload] of Object.entries(plan.rtdbPaths.livePools)) {
    const p = `livePools/${plan.tenantId}/${poolId}`;
    await rtdb.ref(p).set(payload);
    rtdbPathsWritten.push(p);
  }
  for (const [buildingId, payload] of Object.entries(plan.rtdbPaths.liveSeats)) {
    const p = `liveSeats/${plan.tenantId}/${buildingId}`;
    await rtdb.ref(p).set(payload);
    rtdbPathsWritten.push(p);
  }

  // Verify writes after completion (read back live records)
  const [tenantSnap, studentsSnap, deptsSnap, bldgsSnap, roomsSnap, seatsSnap, auditMetaSnap, rtdbPoolsSnap, rtdbSeatsSnap] =
    await Promise.all([
      db.doc(`tenants/${plan.tenantId}`).get(),
      db.collection(`tenants/${plan.tenantId}/students`).count().get(),
      db.collection(`tenants/${plan.tenantId}/academicDepartments`).count().get(),
      db.collection(`tenants/${plan.tenantId}/buildings`).count().get(),
      db.collection(`tenants/${plan.tenantId}/rooms`).count().get(),
      db.collection(`tenants/${plan.tenantId}/seats`).count().get(),
      db.doc(`tenants/${plan.tenantId}/auditMeta/head`).get(),
      rtdb.ref(`livePools/${plan.tenantId}`).get(),
      rtdb.ref(`liveSeats/${plan.tenantId}`).get(),
    ]);

  const tenantData = tenantSnap.data();
  const verification = {
    tenantExistsWithActiveDemoClgSlug:
      tenantSnap.exists &&
      tenantData?.slug === DEMO_CLG_SLUG &&
      tenantData?.lifecycleState === 'ACTIVE',
    studentCount: studentsSnap.data().count,
    departmentCount: deptsSnap.data().count,
    buildingCount: bldgsSnap.data().count,
    roomCount: roomsSnap.data().count,
    seatCount: seatsSnap.data().count,
    auditHeadPresent: auditMetaSnap.exists,
    rtdbPoolsPresent: rtdbPoolsSnap.exists(),
    rtdbSeatsPresent: rtdbSeatsSnap.exists(),
  };

  const ok =
    verification.tenantExistsWithActiveDemoClgSlug &&
    verification.studentCount === 300 &&
    verification.departmentCount === 13 &&
    verification.auditHeadPresent &&
    verification.rtdbPoolsPresent &&
    verification.rtdbSeatsPresent;

  const report: LivePopulationReport = {
    ok,
    executedAt: new Date().toISOString(),
    projectId: TARGET_FIREBASE_PROJECT_ID,
    tenantId: plan.tenantId,
    slug: DEMO_CLG_SLUG,
    portalPath: '/i/demo-clg',
    loginPath: '/i/demo-clg/login',
    checksumSha256: plan.checksumSha256,
    collectionCounts: plan.collectionCounts,
    totalFirestoreDocsWritten: plan.firestoreDocs.length,
    rtdbPathsWritten,
    verification,
    authSetupNote:
      'No Firebase Auth passwords were created or stored in source code. To enable demo logins, create a user in Firebase Console -> Authentication using a synthetic email (e.g. 1si23cs001@synthetic.sit-demo.dormex.local), then assign scoped claims via POST /api/admin/claims with tenantId="tenant_sit_demo_v1", accountCategory="ORDINARY_USER", canonicalRole="STUDENT", studentId="demo_sit_v1_stu_1si23cs001".',
  };

  const reportDir = path.resolve(process.cwd(), '.seed-artifacts');
  fs.mkdirSync(reportDir, { recursive: true });
  fs.writeFileSync(
    path.join(reportDir, 'dormex-sit-demo-clg-report.json'),
    JSON.stringify(report, null, 2),
    'utf8'
  );
  return report;
}

const isMain =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1]?.includes('populate-sit-demo-once');

if (isMain) {
  const args = process.argv.slice(2);
  const planOnly = args.includes('--plan-only');
  const confirmArg = args.find((a) => a.startsWith('--confirm-project='));
  const confirmProject = confirmArg ? confirmArg.split('=')[1] : '';

  if (planOnly) {
    const plan = buildDemoClgFirestorePlan(SIT_DEMO_NAMESPACE);
    console.log(
      JSON.stringify(
        {
          mode: 'plan-only',
          projectId: plan.projectId,
          tenantId: plan.tenantId,
          slug: plan.slug,
          checksumSha256: plan.checksumSha256,
          totalFirestoreDocs: plan.firestoreDocs.length,
          collectionCounts: plan.collectionCounts,
          rtdbPaths: [
            ...Object.keys(plan.rtdbPaths.livePools).map((k) => `livePools/${plan.tenantId}/${k}`),
            ...Object.keys(plan.rtdbPaths.liveSeats).map((k) => `liveSeats/${plan.tenantId}/${k}`),
          ],
          liveWriteExecuted: false,
        },
        null,
        2
      )
    );
    process.exit(0);
  }

  executeOneTimeLivePopulation(confirmProject)
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
      if (!report.ok) process.exit(1);
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
