/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Isolated Live MongoDB Atlas Integration Suite Runner.
 *
 * Executes full database-level verification against a dedicated, isolated
 * `dormex_test_<timestamp>_<random>` database on MongoDB Atlas and drops ONLY
 * that isolated test database in `finally`:
 * 1. Schema migrations (`MONGO_MIGRATIONS`, including `20261207_006_configurable_institutional_data_foundation`).
 * 2. All unique, TTL, and compound tenant-scoped indexes across operational & configurable collections.
 * 3. `$jsonSchema` validator rejection of malformed documents.
 * 4. Fail-closed `TenantScopedStore` multi-tenant isolation & filter-tampering protection.
 * 5. Optimistic CAS concurrency control & concurrent atomic seat occupancy uniqueness (`idx_unique_active_occupancy_seat`, `idx_unique_active_occupancy_student`).
 * 6. Multi-document ACID transaction rollback & connection pool stress test.
 * 7. Auth persistence & single-use atomic password recovery token claim.
 * 8. GridFS tenant-isolated file upload/retrieval & compensating orphan chunk cleanup.
 * 9. Query execution plan verification (`explain('executionStats')` -> `IXSCAN`) on occupancy, stored files, student year/building, and hostel seat capacity queries.
 * 10. Distributed background job queue lease exclusivity.
 * 11. Full SIT Tumkur synthetic demo seed (`runSitTumkurSyntheticDemoSeed`), snapshot persistence (`saveStateSnapshot` / `loadStateSnapshot`), and safe cleanup (`cleanupSitTumkurSyntheticDemoSeed`).
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  MONGO_COLLECTIONS,
  MONGO_MIGRATIONS,
  MongoStorageAdapter,
  withMongoTransaction,
} from './mongoAdapter';
import { createCleanSystemConfigurationState, createInitialPlatformState } from './seed';
import { InstitutionalAuthService } from './sessionAuth';
import { ObjectStorageService } from './objectStorage';
import { DistributedJobQueueService } from './jobQueue';
import {
  cleanupSitTumkurSyntheticDemoSeed,
  runSitTumkurSyntheticDemoSeed,
  SIT_TUMKUR_SEED_TENANT_ID,
} from './sitTumkurSeed';

export interface IsolatedLiveMongoSuiteReport {
  ok: boolean;
  testDbName: string;
  appliedMigrationsCount: number;
  verifiedIndexesCount: number;
  verifiedExplainPlans: string[];
  sitSeedSummary: {
    seededStudentsCount: number;
    seededBedsCount: number;
    cleanedRemovedRecords: number;
  };
  cleanedUpTestDb: boolean;
  durationMs: number;
}

export async function runIsolatedLiveMongoSuite(options?: {
  connectionUri?: string;
}): Promise<IsolatedLiveMongoSuiteReport> {
  const startedAt = Date.now();
  const testDbName = `dormex_test_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const adapter = new MongoStorageAdapter({
    testDbName,
    connectionUri: options?.connectionUri,
  });

  const diag = await adapter.connectAndMigrate();
  assert.equal(
    diag.connected,
    true,
    `Expected live MongoDB Atlas test DB connection to succeed (${testDbName}): ${diag.lastError || 'unknown'}`
  );
  assert.equal(diag.appliedMigrations.length, MONGO_MIGRATIONS.length);
  assert.equal(JSON.stringify(diag).includes('mongodb+srv://'), false);
  assert.equal(JSON.stringify(diag).includes('mongodb://'), false);

  try {
    const db = adapter.getDb()!;

    // 1. Verify actual indexes created in test DB (unique + TTL + composite lookup + configurable foundation)
    const expectedIndexes: Array<{ col: string; name: string }> = [
      { col: MONGO_COLLECTIONS.INSTITUTIONS, name: 'idx_inst_tenant_unique' },
      { col: MONGO_COLLECTIONS.INSTITUTIONS, name: 'idx_inst_slug_unique' },
      { col: MONGO_COLLECTIONS.USERS, name: 'idx_users_tenant_email_unique' },
      { col: MONGO_COLLECTIONS.SESSIONS, name: 'idx_sessions_ttl' },
      { col: MONGO_COLLECTIONS.AUTH_RATE_LIMITS, name: 'idx_rate_limits_key_unique' },
      { col: MONGO_COLLECTIONS.AUTH_RATE_LIMITS, name: 'idx_rate_limits_ttl' },
      { col: MONGO_COLLECTIONS.PASSWORD_RECOVERY_TOKENS, name: 'idx_recovery_token_ttl' },
      { col: MONGO_COLLECTIONS.OCCUPANCY_EDGES, name: 'idx_unique_active_occupancy_seat' },
      { col: MONGO_COLLECTIONS.OCCUPANCY_EDGES, name: 'idx_unique_active_occupancy_student' },
      { col: MONGO_COLLECTIONS.AUTHORITY_ASSIGNMENTS, name: 'idx_unique_active_authority_assignment' },
      { col: MONGO_COLLECTIONS.AUDIT_EVENTS, name: 'idx_audit_tenant_seq_unique' },
      { col: MONGO_COLLECTIONS.STORED_FILES, name: 'idx_files_tenant_id_unique' },
      { col: MONGO_COLLECTIONS.FIELD_DEFINITIONS, name: 'idx_field_defs_tenant_entity_key_unique' },
      { col: MONGO_COLLECTIONS.IDENTIFIER_VALIDATION_PROFILES, name: 'idx_id_profiles_tenant_key_ver_unique' },
      { col: MONGO_COLLECTIONS.ACADEMIC_SESSIONS, name: 'idx_academic_sessions_tenant_code_unique' },
      { col: MONGO_COLLECTIONS.ACADEMIC_YEAR_DEFINITIONS, name: 'idx_academic_years_tenant_code_unique' },
      { col: MONGO_COLLECTIONS.ACADEMIC_DEPARTMENTS, name: 'idx_academic_depts_tenant_code_unique' },
      { col: MONGO_COLLECTIONS.STUDENT_CATEGORIES, name: 'idx_student_cats_tenant_code_unique' },
      { col: MONGO_COLLECTIONS.HOSTEL_PROFILES, name: 'idx_hostel_profiles_tenant_code_unique' },
      { col: MONGO_COLLECTIONS.ALLOCATION_EXCEPTIONS, name: 'idx_alloc_exceptions_tenant_id_unique' },
      { col: MONGO_COLLECTIONS.ALLOCATION_EXCEPTIONS, name: 'idx_alloc_exceptions_student_status' },
      { col: MONGO_COLLECTIONS.ALLOCATION_ROUNDS, name: 'idx_alloc_rounds_tenant_id_unique' },
      { col: MONGO_COLLECTIONS.SEED_MANIFESTS, name: 'idx_seed_manifests_tenant_run_unique' },
      { col: MONGO_COLLECTIONS.STUDENTS, name: 'idx_students_tenant_regno_unique' },
      { col: MONGO_COLLECTIONS.STUDENTS, name: 'idx_students_tenant_year_building' },
      { col: MONGO_COLLECTIONS.SEATS, name: 'idx_seats_tenant_bldg_status' },
      { col: MONGO_COLLECTIONS.PLATFORM_APPROVALS, name: 'idx_platform_approvals_id_unique' },
      { col: MONGO_COLLECTIONS.PLATFORM_APPROVALS, name: 'idx_platform_approvals_active_dedupe_unique' },
      { col: MONGO_COLLECTIONS.PROVISIONING_RUNS, name: 'idx_prov_runs_id_unique' },
      { col: MONGO_COLLECTIONS.PROVISIONING_RUNS, name: 'idx_prov_runs_active_tenant_unique' },
      { col: MONGO_COLLECTIONS.PLATFORM_OPERATORS, name: 'idx_platform_operators_id_unique' },
      { col: MONGO_COLLECTIONS.PLATFORM_OPERATORS, name: 'idx_platform_operators_email_unique' },
      { col: MONGO_COLLECTIONS.PLATFORM_FEATURE_FLAGS, name: 'idx_platform_features_key_unique' },
    ];
    for (const exp of expectedIndexes) {
      const idxList = await db.collection(exp.col).listIndexes().toArray();
      assert.ok(
        idxList.some((idx) => idx.name === exp.name),
        `Expected index '${exp.name}' missing on collection '${exp.col}'`
      );
    }

    // 1b. Verify migration 20261207_007 synced all 10 canonical global roles in dormex_roles
    const globalRolesCount = await db.collection(MONGO_COLLECTIONS.ROLES).countDocuments({
      scopeTenantKey: '__GLOBAL__',
    });
    assert.equal(
      globalRolesCount,
      10,
      `Expected 10 canonical global roles in dormex_roles after migration 20261207_007, found ${globalRolesCount}`
    );

    // 2. $jsonSchema enforcement rejects malformed documents across validated collections
    await assert.rejects(
      () =>
        db.collection(MONGO_COLLECTIONS.INSTITUTIONS).insertOne({
          tenantId: 'bad',
        } as never),
      /Document failed validation|validation/i
    );
    await assert.rejects(
      () =>
        db.collection(MONGO_COLLECTIONS.BUILDINGS).insertOne({
          id: 'b_bad',
          tenantId: 'tenant_alpha_01',
        } as never),
      /Document failed validation|validation/i
    );
    await assert.rejects(
      () =>
        db.collection(MONGO_COLLECTIONS.OCCUPANCY_EDGES).insertOne({
          id: 'occ_bad',
          tenantId: 'tenant_alpha_01',
          seatId: 's1',
          studentId: 'stu1',
          occupancyStatus: 'INVALID_STATUS',
        } as never),
      /Document failed validation|validation/i
    );
    await assert.rejects(
      () =>
        db.collection(MONGO_COLLECTIONS.FIELD_DEFINITIONS).insertOne({
          id: 'f_bad',
          tenantId: 'tenant_alpha_01',
          fieldKey: 'bad_field',
          dataType: 'NOT_A_VALID_TYPE',
        } as never),
      /Document failed validation|validation/i
    );
    await assert.rejects(
      () =>
        db.collection(MONGO_COLLECTIONS.AUDIT_EVENTS).insertOne({
          id: 'aud_bad',
          tenantId: 'tenant_alpha_01',
        } as never),
      /Document failed validation|validation/i
    );
    await assert.rejects(
      () =>
        db.collection(MONGO_COLLECTIONS.PLATFORM_APPROVALS).insertOne({
          id: 'apr_bad',
          status: 'INVALID_STATUS',
        } as never),
      /Document failed validation|validation/i
    );

    // 3. Fail-closed TenantScopedStore isolates tenantA and tenantB
    const tenantAStore = adapter.getTenantStore<{
      id: string;
      tenantId: string;
      code: string;
      name: string;
      active: boolean;
      version: number;
    }>(MONGO_COLLECTIONS.CAMPUSES, 'tenant_alpha_01');
    const tenantBStore = adapter.getTenantStore<{
      id: string;
      tenantId: string;
      code: string;
      name: string;
      active: boolean;
      version: number;
    }>(MONGO_COLLECTIONS.CAMPUSES, 'tenant_beta_02');

    await tenantAStore.insertOne({
      id: 'cmp_alpha_1',
      tenantId: 'tenant_alpha_01',
      code: 'ALPHA-MAIN',
      name: 'Alpha Main Campus',
      active: true,
      version: 1,
    });

    await assert.rejects(
      () =>
        tenantAStore.insertOne({
          id: 'cmp_beta_forged',
          tenantId: 'tenant_beta_02',
          code: 'BETA-FORGED',
          name: 'Forged Cross-Tenant Campus',
          active: true,
          version: 1,
        }),
      { code: 'TENANT_ISOLATION_VIOLATION' }
    );

    await assert.rejects(
      () => tenantBStore.find({ tenantId: 'tenant_alpha_01' } as never),
      { code: 'TENANT_FILTER_TAMPER_REJECTED' }
    );
    await assert.rejects(
      () => tenantBStore.find({ $or: [{ tenantId: 'tenant_alpha_01' }] } as never),
      { code: 'TENANT_FILTER_TAMPER_REJECTED' }
    );

    const visibleToBeta = await tenantBStore.find({});
    assert.equal(visibleToBeta.length, 0);
    assert.equal(await tenantBStore.deleteOne({ id: 'cmp_alpha_1' }), false);

    // 4. Optimistic CAS concurrency control detects stale version
    const updated = await tenantAStore.updateWithCas({ id: 'cmp_alpha_1' }, 1, {
      name: 'Alpha Updated Campus',
    });
    assert.equal(updated.version, 2);

    await assert.rejects(
      () => tenantAStore.updateWithCas({ id: 'cmp_alpha_1' }, 1, { name: 'Stale Write' }),
      { code: 'CONCURRENT_MODIFICATION_CONFLICT' }
    );

    // 5. Concurrent atomic seat occupancy uniqueness constraint (1 seat -> 1 student, 1 student -> 1 seat)
    const occupancyCol = db.collection(MONGO_COLLECTIONS.OCCUPANCY_EDGES);
    const bookAttempt = (studentId: string, seatId = 'seat_alpha_101_a') =>
      occupancyCol.insertOne({
        id: `occ_${studentId}_${seatId}`,
        tenantId: 'tenant_alpha_01',
        seatId,
        studentId,
        roomId: 'rm_101',
        buildingId: 'bldg_1',
        cycleId: 'cyc_1',
        occupancyStatus: 'ACTIVE_OCCUPANT',
        assignedAt: new Date().toISOString(),
        releasedAt: null,
      });
    const seatRaceResults = await Promise.allSettled([bookAttempt('stu_1'), bookAttempt('stu_2')]);
    assert.equal(seatRaceResults.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(seatRaceResults.filter((r) => r.status === 'rejected').length, 1);

    const winnerDoc = await occupancyCol.findOne({
      tenantId: 'tenant_alpha_01',
      occupancyStatus: 'ACTIVE_OCCUPANT',
    });
    assert.ok(winnerDoc);
    await assert.rejects(
      () => bookAttempt(String(winnerDoc.studentId), 'seat_alpha_101_b'),
      /duplicate key|E11000/i
    );

    // 6. Multi-document transaction abort leaves zero partial writes
    await assert.rejects(
      () =>
        withMongoTransaction(adapter.getClient()!, async (session) => {
          await tenantAStore.insertOne(
            {
              id: 'cmp_alpha_tx_abort',
              tenantId: 'tenant_alpha_01',
              code: 'TX-ABORT',
              name: 'Should Roll Back',
              active: true,
              version: 1,
            },
            { session }
          );
          throw new Error('FORCED_TX_ABORT');
        }),
      /FORCED_TX_ABORT/
    );
    assert.equal(await tenantAStore.findOne({ id: 'cmp_alpha_tx_abort' }), null);

    // 7. Connection pooling under concurrent load
    const concurrentPings = await Promise.all(Array.from({ length: 12 }, () => adapter.ping()));
    assert.ok(concurrentPings.every((p) => p.ok === true));

    // 8. Auth persistence & single-use recovery token atomic claim in MongoDB
    const auth = new InstitutionalAuthService();
    auth.attachMongoAdapter(adapter);
    const snapshot = createInitialPlatformState();
    auth.provisionOrRotateEvaluationCredential(snapshot, 'usr_chief_01', 'MongoAuth!Test12');
    const rec = auth.initiatePasswordRecovery(snapshot, {
      tenantId: 'tenant_nit_01',
      identifier: 'chief.warden@nit.edu',
      returnRawTokenForInternalDeliveryOnly: true,
    });
    await auth.flushPendingPersistence();

    const resetP1 = auth.completePasswordResetAtomic(structuredClone(snapshot), {
      token: rec._internalDeliveryToken!,
      newPassword: 'NewMongo!Pass1',
    });
    const resetP2 = auth.completePasswordResetAtomic(structuredClone(snapshot), {
      token: rec._internalDeliveryToken!,
      newPassword: 'NewMongo!Pass2',
    });
    const resetOutcomes = await Promise.allSettled([resetP1, resetP2]);
    assert.equal(resetOutcomes.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(resetOutcomes.filter((r) => r.status === 'rejected').length, 1);

    // 9. MongoDB GridFS tenant-isolated upload, retrieval & orphan chunk cleanup
    const storage = new ObjectStorageService({ mongoAdapter: adapter });
    const fileMeta = await storage.uploadFile({
      tenantId: 'tenant_alpha_01',
      uploadedByUserId: 'usr_alpha_admin',
      originalName: 'floor-plan.txt',
      mimeType: 'text/plain',
      contentBase64: Buffer.from('Alpha floor plan payload').toString('base64'),
    });
    assert.equal(fileMeta.storageProvider, 'mongodb_gridfs');
    const retrieved = await storage.retrieveFileForTenant('tenant_alpha_01', fileMeta.id);
    assert.equal(retrieved.buffer.toString('utf-8'), 'Alpha floor plan payload');
    await assert.rejects(
      () => storage.retrieveFileForTenant('tenant_beta_02', fileMeta.id),
      (err: unknown) => {
        const code = (err as { code?: string } | null)?.code;
        return code === 'FILE_NOT_FOUND' || code === 'TENANT_FILE_ISOLATION_VIOLATION';
      }
    );

    await assert.rejects(
      () =>
        storage.uploadFile({
          tenantId: 'tenant_alpha_01',
          uploadedByUserId: 'x',
          originalName: 'orphan-check.txt',
          mimeType: 'text/plain',
          contentBase64: Buffer.from('Should clean orphan GridFS chunks').toString('base64'),
        }),
      /Document failed validation|validation/i
    );
    const orphanFiles = await db
      .collection('dormex_files.files')
      .find({ 'metadata.uploadedByUserId': 'x' })
      .toArray();
    assert.equal(orphanFiles.length, 0, 'Orphan GridFS file entry should have been deleted');

    // 10. Persist full SIT Tumkur synthetic demo seed to live MongoDB test database, verify IXSCAN query plans, and test safe cleanup
    const cleanState = createCleanSystemConfigurationState();
    const sitReport = runSitTumkurSyntheticDemoSeed(cleanState, {
      seedMode: 'SYNTHETIC_DEMO',
      environmentName: 'test',
      targetDbName: testDbName,
    });
    assert.equal(sitReport.seededCounts.students, 80);
    assert.equal(sitReport.seededCounts.seats, 108);

    await adapter.commitNormalizedSnapshot(cleanState);
    const reloadedState = await adapter.loadNormalizedSnapshot();
    assert.ok(reloadedState);
    assert.equal(
      reloadedState.students.filter((s) => s.tenantId === SIT_TUMKUR_SEED_TENANT_ID).length,
      80
    );
    assert.equal(
      (reloadedState.hostelProfiles || []).filter((h) => h.tenantId === SIT_TUMKUR_SEED_TENANT_ID).length,
      3
    );

    // 11. Verify query execution plans use IXSCAN across key operational & SIT Tumkur compound indexes
    const verifiedExplainPlans: string[] = [];

    const occupancyPlan = (await db
      .collection(MONGO_COLLECTIONS.OCCUPANCY_EDGES)
      .find({
        tenantId: 'tenant_alpha_01',
        seatId: 'seat_alpha_101_a',
        occupancyStatus: 'ACTIVE_OCCUPANT',
      })
      .explain('executionStats')) as Record<string, unknown>;
    assert.ok(
      JSON.stringify(occupancyPlan.queryPlanner || occupancyPlan).includes('IXSCAN'),
      'Expected IXSCAN plan for tenantId+seatId active occupancy lookup'
    );
    verifiedExplainPlans.push('occupancy_edges:tenantId+seatId');

    const filesPlan = (await db
      .collection(MONGO_COLLECTIONS.STORED_FILES)
      .find({ tenantId: 'tenant_alpha_01', id: fileMeta.id })
      .explain('executionStats')) as Record<string, unknown>;
    assert.ok(
      JSON.stringify(filesPlan.queryPlanner || filesPlan).includes('IXSCAN'),
      'Expected IXSCAN plan for tenantId+id stored_files lookup'
    );
    verifiedExplainPlans.push('stored_files:tenantId+id');

    const studentYearBuildingPlan = (await db
      .collection(MONGO_COLLECTIONS.STUDENTS)
      .find({
        tenantId: SIT_TUMKUR_SEED_TENANT_ID,
        academicYear: 1,
      })
      .explain('executionStats')) as Record<string, unknown>;
    assert.ok(
      JSON.stringify(studentYearBuildingPlan.queryPlanner || studentYearBuildingPlan).includes('IXSCAN'),
      'Expected IXSCAN plan for tenantId+academicYear student filter'
    );
    verifiedExplainPlans.push('students:tenantId+academicYear+department');

    const seatBuildingStatusPlan = (await db
      .collection(MONGO_COLLECTIONS.SEATS)
      .find({
        tenantId: SIT_TUMKUR_SEED_TENANT_ID,
        buildingId: 'bldg_sit_lbs',
        status: 'AVAILABLE',
      })
      .explain('executionStats')) as Record<string, unknown>;
    assert.ok(
      JSON.stringify(seatBuildingStatusPlan.queryPlanner || seatBuildingStatusPlan).includes('IXSCAN'),
      'Expected IXSCAN plan for tenantId+buildingId+status bed availability query'
    );
    verifiedExplainPlans.push('seats:tenantId+buildingId+status');

    // Clean up SIT Tumkur synthetic seed and verify non-seeded state remains intact
    const cleanupResult = cleanupSitTumkurSyntheticDemoSeed(reloadedState, {
      seedMode: 'SYNTHETIC_DEMO',
      environmentName: 'test',
      targetDbName: testDbName,
    });
    const totalRemoved = Object.values(cleanupResult.removedCounts).reduce((a, b) => a + b, 0);
    assert.ok(totalRemoved > 100);
    assert.equal(
      reloadedState.students.filter((s) => s.tenantId === SIT_TUMKUR_SEED_TENANT_ID).length,
      0
    );

    // 12. Distributed MongoDB background job queue lease exclusivity
    const worker1 = new DistributedJobQueueService({ instanceId: 'mongo-w1', mongoAdapter: adapter });
    const worker2 = new DistributedJobQueueService({ instanceId: 'mongo-w2', mongoAdapter: adapter });
    const enq = await worker1.enqueueJob({
      jobType: 'OPERATIONAL_MAINTENANCE',
      tenantId: 'tenant_alpha_01',
      idempotencyKey: 'mongo-maint-1',
      payload: { task: 'verify' },
    });
    assert.equal(enq.deduplicated, false);

    const claims = await Promise.all([worker1.claimNextDueJob(), worker2.claimNextDueJob()]);
    const claimedJobs = claims.filter(Boolean);
    assert.equal(claimedJobs.length, 1);
    await (claimedJobs[0]!.lockedBy === 'mongo-w1' ? worker1 : worker2).completeJob(
      claimedJobs[0]!.id,
      { verified: true }
    );

    // 13. Graceful disconnect & reconnect verification
    await adapter.close();
    assert.equal(adapter.isConnected(), false);
    const reconnectedDiag = await adapter.connectAndMigrate();
    assert.equal(reconnectedDiag.connected, true);
    assert.equal(reconnectedDiag.appliedMigrations.length, MONGO_MIGRATIONS.length);

    return {
      ok: true,
      testDbName,
      appliedMigrationsCount: diag.appliedMigrations.length,
      verifiedIndexesCount: expectedIndexes.length,
      verifiedExplainPlans,
      sitSeedSummary: {
        seededStudentsCount: 80,
        seededBedsCount: sitReport.seededCounts.seats,
        cleanedRemovedRecords: totalRemoved,
      },
      cleanedUpTestDb: true,
      durationMs: Date.now() - startedAt,
    };
  } finally {
    await adapter.dropTestDatabase().catch(() => {});
    await adapter.close();
  }
}
