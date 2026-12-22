/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Comprehensive Automated Verification & Forensic Invariant Test Suite (via node:test).
 *
 * Covers all 9 mandatory verification categories:
 * 1. Geometry, overlap validation, and untrusted SVG sanitization (<script>, onload, foreignObject).
 * 2. Capacity & occupancy invariants (20/15/5 rule + blocking floor-plan revisions that reduce room
 *    capacity below active occupied bed count unless an authorized seat reassignment resolution is attached,
 *    plus blocking occupied building deactivation).
 * 3. Cross-tenant access rejection & tenant-scoped state filtering.
 * 4. Unauthorized hierarchy & floor plan modification rejection (separation of duties).
 * 5. Circular reporting relationships (A -> B -> A) and circular organizational containment detection.
 * 6. Privilege escalation prevention through custom role creation or role reassignment.
 * 7. Concurrent editing and publishing conflict detection (409 REVISION_CONFLICT & STALE_BASE_REVISION).
 * 8. Failed publishing and atomic transaction rollback (0% partial mutation on mid-transaction failure).
 * 9. Persistence after server restart (DurableTransactionalRepository & InstitutionalAuthService reload from disk).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createDormexServer } from '../../server';
import {
  buildGitHubIssuePayload,
  clearGitHubInstallationTokenCache,
  createGitHubAppJwt,
  redactSensitiveTextForGitHub,
  verifyGitHubWebhookSignature,
} from './githubIntegration';
import {
  AUTHORITATIVE_ENV_REGISTRY,
  validateEnvironmentIsolation,
  validateStartupConfiguration,
} from './envConfig';
import { ObjectStorageService } from './objectStorage';
import { DistributedJobQueueService } from './jobQueue';
import { MONGO_MIGRATIONS, MongoStorageAdapter } from './mongoAdapter';
import {
  createCleanSystemConfigurationState,
  createDefaultTenantConfig,
  createInitialPlatformState,
} from './seed';
import {
  approveRoomChangeTransfer,
  authorizeOperation,
  confirmSeatAllocation,
  createRollbackFloorPlanRevision,
  detectOrgUnitContainmentCycles,
  detectReportingGraphCycles,
  evaluateCycleCapacity,
  overrideDeputyAction,
  revokeWardenAuthority,
  sanitizeImportedSvg,
  saveFloorPlanRevisionDraft,
  saveHierarchyRevisionDraft,
  setPriorityWindowState,
  switchStorageProvider,
  transitionBuildingLifecycle,
  transitionFloorPlanRevision,
  transitionHierarchyRevision,
  validateAndApplyBrandingConfig,
  validateFloorPlanRevision,
  validateHierarchyRevision,
} from './engine';
import { DurableTransactionalRepository } from './repository';
import { InstitutionalAuthService, filterStateForTenantScope } from './sessionAuth';

test('1. 20 / 15 / 5 capacity rules enforce standard cap at 15 before priority window closes and release unused places after close', () => {
  const state = createInitialPlatformState();
  const cycle = state.cycles[0];

  const capInitial = evaluateCycleCapacity(cycle);
  assert.equal(capInitial.totalRemaining, 16);
  assert.equal(capInitial.standardRemaining, 13);
  assert.equal(capInitial.priorityReservedRemaining, 3);
  assert.equal(capInitial.canAdmitStandardCandidate, true);

  cycle.admittedStandardCount = 15;
  cycle.admittedPriorityCount = 2;
  cycle.totalAdmittedCount = 17;

  const capAt15Standard = evaluateCycleCapacity(cycle);
  assert.equal(capAt15Standard.totalRemaining, 3);
  assert.equal(capAt15Standard.standardRemaining, 0);
  assert.equal(capAt15Standard.priorityReservedRemaining, 3);
  assert.equal(capAt15Standard.canAdmitStandardCandidate, false);
  assert.equal(capAt15Standard.canAdmitPriorityCandidate, true);

  setPriorityWindowState(state, 'usr_chief_01', {
    tenantId: 'tenant_nit_01',
    cycleId: cycle.id,
    priorityWindowOpen: false,
  });

  const capAfterRelease = evaluateCycleCapacity(cycle);
  assert.equal(capAfterRelease.totalRemaining, 3);
  assert.equal(capAfterRelease.standardRemaining, 3);
  assert.equal(capAfterRelease.priorityReservedRemaining, 0);
  assert.equal(capAfterRelease.canAdmitStandardCandidate, true);
});

test('2. Multi-tenant isolation and RBAC+ABAC scope boundaries block cross-tenant, cross-building, and IDOR access', () => {
  const state = createInitialPlatformState();

  assert.throws(
    () =>
      authorizeOperation(state, 'usr_chief_01', 'tenant:configure_branding', {
        targetTenantId: 'tenant_westlake_02',
      }),
    /Cross-tenant access is strictly prohibited/
  );

  assert.throws(
    () =>
      authorizeOperation(state, 'usr_warden_ary', 'complaint:manage', {
        targetTenantId: 'tenant_nit_01',
        targetBuildingId: 'bldg_gargi',
      }),
    /Building-level authority cannot access or modify another building/
  );

  assert.throws(
    () =>
      authorizeOperation(state, 'usr_stu_03', 'allocation:confirm_seat', {
        targetTenantId: 'tenant_nit_01',
        targetStudentId: 'stu_nit_01',
      }),
    /Students may only access or modify their own/
  );

  assert.throws(
    () =>
      transitionBuildingLifecycle(state, 'usr_office_01', {
        tenantId: 'tenant_nit_01',
        buildingId: 'bldg_kalam',
        targetState: 'APPROVED',
        reason: 'Self-approving building',
      }),
    /requiredPermission|not granted|cannot approve/i
  );

  // Verify tenant-scoped snapshot filter strips other tenant buildings/students
  const filteredNit = filterStateForTenantScope(state, 'tenant_nit_01');
  assert.equal(
    filteredNit.buildings.every((b) => b.tenantId === 'tenant_nit_01'),
    true
  );
  assert.equal(
    filteredNit.students.every((s) => s.tenantId === 'tenant_nit_01'),
    true
  );
});

test('3. Cascading revocation & Warden override preserve append-only audit trail', () => {
  const state = createInitialPlatformState();

  const updated = overrideDeputyAction(state, 'usr_warden_ary', {
    tenantId: 'tenant_nit_01',
    deputyActionId: 'dep_act_01',
    decision: 'WARDEN_OVERRIDDEN',
    overrideReason: 'Window latch repaired by maintenance team; room cleared for occupancy.',
    overrideOutcome: 'HOLD_RELEASED_BY_WARDEN',
  });
  assert.equal(updated.status, 'WARDEN_OVERRIDDEN');
  assert.equal(updated.originalOutcome, 'HOLD_APPLIED_BY_DEPUTY');
  assert.equal(updated.overrideOutcome, 'HOLD_RELEASED_BY_WARDEN');

  const res = revokeWardenAuthority(state, 'usr_chief_01', {
    tenantId: 'tenant_nit_01',
    wardenUserId: 'usr_warden_ary',
    reason: 'End of term rotation',
  });

  assert.equal(res.revokedWardenId, 'usr_warden_ary');
  assert.deepEqual(res.cascadedDeputyIds, ['usr_deputy_ary']);
  const deputy = state.users.find((u) => u.id === 'usr_deputy_ary')!;
  assert.equal(deputy.active, false);
});

test('4. Atomic seat confirmation, idempotent retry, rolling refill, room change transfer, and branding rename', () => {
  const state = createInitialPlatformState();

  switchStorageProvider(state, 'usr_dev_01', 'json');
  assert.throws(
    () =>
      confirmSeatAllocation(state, 'usr_stu_03', {
        tenantId: 'tenant_nit_01',
        cycleId: 'cyc_nit_2026_autumn',
        poolCode: 'GENERAL',
        studentId: 'stu_nit_03',
        seatId: 'seat_bldg_aryabhatta_102_B',
      }),
    /does not provide atomic concurrent seat-claim guarantees/
  );

  switchStorageProvider(state, 'usr_dev_01', 'mongodb');

  const confirm1 = confirmSeatAllocation(state, 'usr_stu_03', {
    tenantId: 'tenant_nit_01',
    cycleId: 'cyc_nit_2026_autumn',
    poolCode: 'GENERAL',
    studentId: 'stu_nit_03',
    seatId: 'seat_bldg_aryabhatta_102_B',
    idempotencyKey: 'idem_aarav_102b',
  });
  assert.equal(confirm1.idempotentReplay, false);

  const confirmRetry = confirmSeatAllocation(state, 'usr_stu_03', {
    tenantId: 'tenant_nit_01',
    cycleId: 'cyc_nit_2026_autumn',
    poolCode: 'GENERAL',
    studentId: 'stu_nit_03',
    seatId: 'seat_bldg_aryabhatta_102_B',
    idempotencyKey: 'idem_aarav_102b',
  });
  assert.equal(confirmRetry.idempotentReplay, true);

  const generalPool = state.pools.find((p) => p.poolCode === 'GENERAL')!;
  assert.equal(generalPool.activeTurnStudentId, 'stu_nit_04');

  approveRoomChangeTransfer(state, 'usr_warden_ary', {
    tenantId: 'tenant_nit_01',
    roomChangeId: 'rc_nit_01',
    decision: 'APPROVED',
    decisionNotes: 'Approved move from ARY-101-A to ARY-201-A.',
  });

  // Institutional Chief Warden cannot mutate platform-wide identity (privilege separation)
  assert.throws(
    () =>
      validateAndApplyBrandingConfig(state, 'usr_chief_01', {
        tenantId: 'tenant_nit_01',
        platformUpdates: { productName: 'HIJACKED PLATFORM', logoMonogram: 'HP' },
      }),
    /INSUFFICIENT_PERMISSIONS|requires platform-level permission|not granted/i
  );

  // Institutional Chief Warden can brand their own tenant while Developer mutates platform identity
  const tenantValidation = validateAndApplyBrandingConfig(state, 'usr_chief_01', {
    tenantId: 'tenant_nit_01',
    tenantUpdates: { systemDisplayName: 'Campus Living Portal' },
  });
  assert.equal(tenantValidation.valid, true);

  const platformValidation = validateAndApplyBrandingConfig(state, 'usr_dev_01', {
    tenantId: '__PLATFORM__',
    platformUpdates: { productName: 'CAMPUS LIVING CORE', logoMonogram: 'CL' },
  });
  assert.equal(platformValidation.valid, true);
  assert.equal(state.platformIdentity.internalPlatformId, 'plat_core_v1');
});

test('5. Geometry overlap validation, untrusted SVG sanitization, and active allocation protection during floor plan revisions', () => {
  const state = createInitialPlatformState();

  // 5A. Untrusted SVG sanitizer strips <script>, foreignObject, onload, and javascript: URIs
  const untrustedSvg =
    '<svg viewBox="0 0 800 320"><script>alert(1)</script><foreignObject><iframe></iframe></foreignObject><rect x="20" y="20" width="120" height="80" onload="evil()" href="javascript:pwn()" /></svg>';
  const sanitized = sanitizeImportedSvg(untrustedSvg);
  assert.equal(sanitized.safe, false);
  assert.equal(sanitized.sanitizedSvg.includes('<script'), false);
  assert.equal(sanitized.sanitizedSvg.includes('foreignObject'), false);
  assert.equal(sanitized.sanitizedSvg.includes('onload'), false);
  assert.equal(sanitized.sanitizedSvg.includes('javascript:'), false);

  // 5B. Deactivating an occupied building (bldg_aryabhatta has active occupied beds) is blocked
  assert.throws(
    () =>
      transitionBuildingLifecycle(state, 'usr_chief_01', {
        tenantId: 'tenant_nit_01',
        buildingId: 'bldg_aryabhatta',
        targetState: 'INACTIVE',
        reason: 'Attempt to deactivate occupied building',
      }),
    /Cannot deactivate building .* while .* student bed\(s\) remain actively occupied/i
  );

  // 5C. Floor Plan Revision: Room overlap detection & occupied seat protection
  const floor1Rooms = state.rooms
    .filter((r) => r.buildingId === 'bldg_aryabhatta' && r.floorId === 'flr_bldg_aryabhatta_1')
    .map((r) => ({ ...r, svgBounds: { ...r.svgBounds } }));
  const floor1Seats = state.seats
    .filter((s) => s.buildingId === 'bldg_aryabhatta' && s.floorId === 'flr_bldg_aryabhatta_1')
    .map((s) => ({ ...s }));

  // Make Room 102 overlap Room 101
  const overlappingRooms = floor1Rooms.map((r, i) =>
    i === 1 ? { ...r, svgBounds: { ...floor1Rooms[0].svgBounds } } : r
  );
  const overlapReport = validateFloorPlanRevision(state, {
    tenantId: 'tenant_nit_01',
    buildingId: 'bldg_aryabhatta',
    floorId: 'flr_bldg_aryabhatta_1',
    proposedRooms: overlappingRooms,
    proposedSeats: floor1Seats,
  });
  assert.equal(overlapReport.valid, false);
  assert.equal(overlapReport.overlapConflicts.length > 0, true);

  // 5D. Reduce occupied Room ARY-101 (occupied by stu_nit_01 on seat_bldg_aryabhatta_101_A) to 0 seats (removing occupied seat)
  const seatsWithoutOccupied101A = floor1Seats.filter(
    (s) => s.id !== 'seat_bldg_aryabhatta_101_A'
  );
  const impactReportUnresolved = validateFloorPlanRevision(state, {
    tenantId: 'tenant_nit_01',
    buildingId: 'bldg_aryabhatta',
    floorId: 'flr_bldg_aryabhatta_1',
    proposedRooms: floor1Rooms,
    proposedSeats: seatsWithoutOccupied101A,
    conflictResolutions: [],
  });
  assert.equal(impactReportUnresolved.valid, false);
  assert.equal(impactReportUnresolved.allocationImpacts.length > 0, true);

  // Drafting and attempting to submit without resolving the displaced student must throw 409
  const draftRev = saveFloorPlanRevisionDraft(state, 'usr_office_01', {
    tenantId: 'tenant_nit_01',
    buildingId: 'bldg_aryabhatta',
    floorId: 'flr_bldg_aryabhatta_1',
    title: 'Remove Cot 101-A',
    description: 'Testing allocation protection guard',
    proposedRooms: floor1Rooms,
    proposedSeats: seatsWithoutOccupied101A,
    conflictResolutions: [],
  });

  assert.throws(
    () =>
      transitionFloorPlanRevision(state, 'usr_office_01', {
        tenantId: 'tenant_nit_01',
        revisionId: draftRev.id,
        targetState: 'SUBMITTED',
        reason: 'Try submitting with unresolved resident impact',
      }),
    /Cannot advance revision to SUBMITTED.*without an authorized reassignment resolution/i
  );

  // Attach an authorized REASSIGN_TO_SEAT resolution moving stu_nit_01 to vacant seat_bldg_aryabhatta_102_B
  const resolvedDraft = saveFloorPlanRevisionDraft(state, 'usr_office_01', {
    revisionId: draftRev.id,
    tenantId: 'tenant_nit_01',
    buildingId: 'bldg_aryabhatta',
    floorId: 'flr_bldg_aryabhatta_1',
    title: 'Remove Cot 101-A with Reassignment to 102-B',
    description: 'Resolved resident reassignment',
    expectedVersion: draftRev.version,
    proposedRooms: floor1Rooms.map((r) =>
      r.roomNumber === 'ARY-101' ? { ...r, capacity: 1, roomType: 'SINGLE' } : r
    ),
    proposedSeats: seatsWithoutOccupied101A,
    conflictResolutions: [
      {
        impactId: `imp_cap_${floor1Rooms[0].id}_seat_bldg_aryabhatta_101_A`,
        affectedStudentId: 'stu_nit_01',
        action: 'REASSIGN_TO_SEAT',
        targetReplacementSeatId: 'seat_bldg_aryabhatta_102_B',
        authorizedByUserId: 'usr_office_01',
        resolutionNotes: 'Reassign Rohan Deshmukh from 101-A to vacant 102-B',
      },
    ],
  });
  assert.equal(resolvedDraft.validationReport?.valid, true);

  // Optimistic concurrency conflict check (passing outdated expectedVersion throws 409 REVISION_CONFLICT)
  assert.throws(
    () =>
      saveFloorPlanRevisionDraft(state, 'usr_office_01', {
        revisionId: resolvedDraft.id,
        tenantId: 'tenant_nit_01',
        buildingId: 'bldg_aryabhatta',
        floorId: 'flr_bldg_aryabhatta_1',
        title: 'Stale write attempt',
        description: '',
        expectedVersion: 1, // current version is 2
        proposedRooms: floor1Rooms,
        proposedSeats: seatsWithoutOccupied101A,
      }),
    /Concurrency conflict/i
  );

  // Progress through full transactional lifecycle: DRAFT -> SUBMITTED -> UNDER_REVIEW -> APPROVED -> PUBLISHED
  transitionFloorPlanRevision(state, 'usr_office_01', {
    tenantId: 'tenant_nit_01',
    revisionId: resolvedDraft.id,
    targetState: 'SUBMITTED',
    reason: 'Submitted by Hostel Office',
  });
  transitionFloorPlanRevision(state, 'usr_chief_01', {
    tenantId: 'tenant_nit_01',
    revisionId: resolvedDraft.id,
    targetState: 'UNDER_REVIEW',
    reason: 'Under review by Chief Warden',
  });
  transitionFloorPlanRevision(state, 'usr_chief_01', {
    tenantId: 'tenant_nit_01',
    revisionId: resolvedDraft.id,
    targetState: 'APPROVED',
    reason: 'Approved by Chief Warden',
  });
  const publishedRev = transitionFloorPlanRevision(state, 'usr_chief_01', {
    tenantId: 'tenant_nit_01',
    revisionId: resolvedDraft.id,
    targetState: 'PUBLISHED',
    reason: 'Published atomically by Chief Warden',
  });
  assert.equal(publishedRev.lifecycleState, 'PUBLISHED');

  // Verify student stu_nit_01 was atomically reassigned to seat_bldg_aryabhatta_102_B
  const stu01 = state.students.find((s) => s.id === 'stu_nit_01')!;
  assert.equal(stu01.allocatedSeatId, 'seat_bldg_aryabhatta_102_B');

  // Forward-only Rollback creates a new revision without erasing published history
  const rollbackRev = createRollbackFloorPlanRevision(state, 'usr_chief_01', {
    tenantId: 'tenant_nit_01',
    sourceRevisionId: publishedRev.id,
    reason: 'Forward-only rollback verification',
  });
  assert.equal(rollbackRev.rollbackOfRevisionId, publishedRev.id);
  assert.equal(
    (state.floorPlanRevisions || []).some(
      (r) => r.id === publishedRev.id && r.lifecycleState === 'PUBLISHED'
    ),
    true
  );
});

test('6. Five-Graph Hierarchy Builder detects reporting cycles, org containment cycles, and privilege escalation', () => {
  const state = createInitialPlatformState();

  // 6A. Reporting cycle detection: A -> B -> A
  const cycleEdges = [
    ...(state.reportingEdges || []).filter((e) => e.tenantId === 'tenant_nit_01'),
    {
      id: 'edge_cycle_back',
      tenantId: 'tenant_nit_01',
      subordinateUserId: 'usr_chief_01',
      supervisorUserId: 'usr_deputy_ary',
      relationshipType: 'EXECUTIVE_REPORTING' as const,
      scopeBuildingId: null,
      active: true,
      establishedAt: new Date().toISOString(),
    },
  ];
  const reportingCycles = detectReportingGraphCycles(cycleEdges);
  assert.equal(reportingCycles.length > 0, true);

  // 6B. Org unit containment cycle detection: Unit A parentId is Unit B, Unit B parentId is Unit A
  const orgCycleUnits = [
    {
      id: 'org_a',
      tenantId: 'tenant_nit_01',
      unitType: 'CAMPUS' as const,
      code: 'A',
      name: 'Unit A',
      parentId: 'org_b',
      linkedPhysicalTargetId: null,
      active: true,
    },
    {
      id: 'org_b',
      tenantId: 'tenant_nit_01',
      unitType: 'DEPARTMENT' as const,
      code: 'B',
      name: 'Unit B',
      parentId: 'org_a',
      linkedPhysicalTargetId: null,
      active: true,
    },
  ];
  const orgCycles = detectOrgUnitContainmentCycles(orgCycleUnits);
  assert.equal(orgCycles.length > 0, true);

  // 6C. Privilege escalation prevention: Hostel Office (non-SUPER_ADMIN) attempting to create a custom role with SUPER_ADMIN permission 'warden:appoint'
  const escalationReport = validateHierarchyRevision(state, 'usr_office_01', {
    tenantId: 'tenant_nit_01',
    proposedRoles: [
      ...state.roles,
      {
        internalRoleId: 'role_escalated',
        canonicalKey: 'HOSTEL_OFFICE',
        displayName: 'Escalated Office Role',
        description: 'Unauthorized role escalation attempt',
        scopeLevel: 'INSTITUTION',
        permissions: ['warden:appoint', 'building:approve'],
        isSystemProtected: false,
      },
    ],
    proposedOrgUnits: state.orgUnits.filter((u) => u.tenantId === 'tenant_nit_01'),
    proposedReportingEdges: (state.reportingEdges || []).filter((e) => e.tenantId === 'tenant_nit_01'),
    proposedAuthorityEdges: (state.authorityEdges || []).filter((e) => e.tenantId === 'tenant_nit_01'),
  });
  assert.equal(escalationReport.valid, false);
  assert.equal(escalationReport.privilegeEscalationErrors.length > 0, true);

  // 6D. Valid custom role creation & atomic publishing by Chief Warden
  const validHierarchyDraft = saveHierarchyRevisionDraft(state, 'usr_chief_01', {
    tenantId: 'tenant_nit_01',
    title: 'Add Fire & Safety Compliance Officer Role',
    description: 'Scoped building safety inspection role',
    proposedRoles: [
      ...state.roles,
      {
        internalRoleId: 'role_safety_officer',
        canonicalKey: 'CUSTOM_ROLE',
        displayName: 'Fire & Safety Officer',
        description: 'Building fire and safety inspection role',
        scopeLevel: 'BUILDING',
        permissions: ['complaint:manage', 'deputy:act'],
        isSystemProtected: false,
      },
    ],
    proposedOrgUnits: state.orgUnits.filter((u) => u.tenantId === 'tenant_nit_01'),
    proposedReportingEdges: (state.reportingEdges || []).filter((e) => e.tenantId === 'tenant_nit_01'),
    proposedAuthorityEdges: (state.authorityEdges || []).filter((e) => e.tenantId === 'tenant_nit_01'),
  });
  assert.equal(validHierarchyDraft.validationReport?.valid, true);

  transitionHierarchyRevision(state, 'usr_chief_01', {
    tenantId: 'tenant_nit_01',
    revisionId: validHierarchyDraft.id,
    targetState: 'SUBMITTED',
    reason: 'Submit hierarchy revision',
  });
  transitionHierarchyRevision(state, 'usr_chief_01', {
    tenantId: 'tenant_nit_01',
    revisionId: validHierarchyDraft.id,
    targetState: 'UNDER_REVIEW',
    reason: 'Review hierarchy revision',
  });
  transitionHierarchyRevision(state, 'usr_chief_01', {
    tenantId: 'tenant_nit_01',
    revisionId: validHierarchyDraft.id,
    targetState: 'APPROVED',
    reason: 'Approve hierarchy revision',
  });
  transitionHierarchyRevision(state, 'usr_chief_01', {
    tenantId: 'tenant_nit_01',
    revisionId: validHierarchyDraft.id,
    targetState: 'PUBLISHED',
    reason: 'Publish hierarchy revision',
  });
  assert.equal(
    state.roles.some((r) => r.internalRoleId === 'role_safety_officer'),
    true
  );
});

test('7. DurableTransactionalRepository enforces atomic rollback on mid-transaction failure and persists across restart', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dormex-repo-test-'));
  const dbPath = path.join(tmpDir, 'test-db.json');

  const repo1 = new DurableTransactionalRepository(dbPath);
  const initialBldgCount = repo1.getStateSnapshot().buildings.length;

  // 7A. Mid-transaction error rolls back 100% of partial mutations
  await assert.rejects(async () => {
    await repo1.executeTransaction(
      'TEST_ATOMIC_ROLLBACK',
      { requireAcidTransactions: true },
      (draft) => {
        draft.buildings.push({
          id: 'bldg_partial_should_rollback',
          tenantId: 'tenant_test',
          code: 'RBL',
          name: 'Partial Building That Must Roll Back',
          campusName: 'Test Campus',
          genderPolicy: 'COED',
          lifecycleState: 'PROPOSED',
          proposedByUserId: 'usr_test',
          approvedByUserId: null,
          decisionReason: null,
          assignedWardenId: null,
          assignedDeputyWardenId: null,
          totalFloors: 1,
          totalRooms: 1,
          totalPhysicalSeats: 1,
          occupiedSeats: 0,
          floorPlanSvgType: 'COURTYARD_WING',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
        throw new Error('SIMULATED_MID_PUBLISH_FAILURE');
      }
    );
  }, /SIMULATED_MID_PUBLISH_FAILURE/);

  assert.equal(repo1.getStateSnapshot().buildings.length, initialBldgCount);
  assert.equal(
    repo1.getStateSnapshot().buildings.some((b) => b.id === 'bldg_partial_should_rollback'),
    false
  );

  // 7B. Successful transaction persists to disk and survives repository restart
  await repo1.executeTransaction(
    'TEST_PERSISTENT_COMMIT',
    { requireAcidTransactions: true },
    (draft) => {
      draft.platformIdentity.productName = 'RESTART_SAFE_DORMEX';
    }
  );

  const repo2AfterRestart = new DurableTransactionalRepository(dbPath);
  assert.equal(
    repo2AfterRestart.getStateSnapshot().platformIdentity.productName,
    'RESTART_SAFE_DORMEX'
  );

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('8. InstitutionalAuthService enforces scrypt credential provisioning, CSRF tokens, and immediate session revocation', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dormex-auth-test-'));
  const credPath = path.join(tmpDir, 'test-creds.json');
  const state = createInitialPlatformState();

  const authService = new InstitutionalAuthService(credPath);

  // 8A. Provision evaluation credential for Deputy Warden (usr_deputy_ary)
  const provisioned = authService.provisionOrRotateEvaluationCredential(state, 'usr_deputy_ary');
  assert.equal(provisioned.email, 'a.kulkarni@nit.edu');
  assert.equal(provisioned.ephemeralPassword.length >= 10, true);

  // 8B. Authenticate via authenticateLogin -> receives 256-bit sessionId & csrfToken
  const loginRes = authService.authenticateLogin(state, {
    tenantId: 'tenant_nit_01',
    identifier: provisioned.email,
    password: provisioned.ephemeralPassword,
    userAgent: 'node-test',
    ipAddress: '127.0.0.1',
  });
  assert.equal(loginRes.session.sessionId.length, 64);
  assert.match(loginRes.authInfo.csrfToken, /^[0-9a-f]{48}\.[0-9a-f]{64}$/);

  // 8C. Validate session with matching CSRF token succeeds; mismatched CSRF fails with 403
  const validSession = authService.validateSession(
    state,
    loginRes.session.sessionId,
    { requireCsrfToken: loginRes.authInfo.csrfToken }
  );
  assert.equal(validSession.user.id, 'usr_deputy_ary');

  assert.throws(
    () =>
      authService.validateSession(state, loginRes.session.sessionId, {
        requireCsrfToken: 'invalid_csrf_token',
      }),
    /Missing or invalid X-CSRF-Token/i
  );

  // 8D. Chief Warden revokes supervising Warden (usr_warden_ary) -> Deputy Warden's active session is immediately rejected!
  revokeWardenAuthority(state, 'usr_chief_01', {
    tenantId: 'tenant_nit_01',
    wardenUserId: 'usr_warden_ary',
    reason: 'Supervisor revocation test',
  });

  assert.throws(
    () => authService.validateSession(state, loginRes.session.sessionId),
    /revoked|deactivated/i
  );

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('9. Zero-Dummy-Data Enforcement: createCleanSystemConfigurationState starts with 0 fabricated operational records and supports real tenant onboarding', async () => {
  const cleanState = createCleanSystemConfigurationState();

  // Verify system configuration is present
  assert.equal(cleanState.dataOrigin, 'AUTHORITATIVE_RUNTIME');
  assert.equal(cleanState.platformIdentity.internalPlatformId, 'plat_core_v1');
  assert.equal(cleanState.roles.length, 10);

  // Verify 100% of operational collections start empty (0 dummy records)
  assert.equal(cleanState.tenants.length, 0);
  assert.equal(cleanState.orgUnits.length, 0);
  assert.equal(cleanState.users.length, 0);
  assert.equal(cleanState.buildings.length, 0);
  assert.equal(cleanState.floors.length, 0);
  assert.equal(cleanState.rooms.length, 0);
  assert.equal(cleanState.seats.length, 0);
  assert.equal(cleanState.students.length, 0);
  assert.equal(cleanState.cycles.length, 0);
  assert.equal(cleanState.pools.length, 0);
  assert.equal(cleanState.waitingRoom.length, 0);
  assert.equal(cleanState.complaints.length, 0);
  assert.equal(cleanState.roomChanges.length, 0);
  assert.equal(cleanState.deputyActions.length, 0);
  assert.equal(cleanState.auditTrail.length, 0);
  assert.equal(cleanState.notifications.length, 0);
  assert.equal(cleanState.githubControlPlane.recentCommits.length, 0);
  assert.equal(cleanState.githubControlPlane.pullRequests.length, 0);

  // Verify real tenant onboarding helper creates a clean tenant configuration
  const onboardedTenant = createDefaultTenantConfig({
    tenantId: 'tenant_iisc_01',
    institutionName: 'Indian Institute of Science',
    systemDisplayName: 'IISc Residence Central',
    institutionLogoText: 'IISC',
  });
  assert.equal(onboardedTenant.tenantId, 'tenant_iisc_01');
  assert.equal(onboardedTenant.institutionLogoText, 'IISC');
});

test('10. Multi-Tenant Trust Boundaries, /devographics Developer Isolation, Platform Requests & GitHub Redaction/Webhook HMAC', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dormex-v1-e2e-'));
  const customDbPath = path.join(tmpDir, 'db.json');
  const customAuthPath = path.join(tmpDir, 'auth.json');

  const { httpServer, wss } = await createDormexServer({
    customDbPath,
    customAuthPath,
    skipViteMiddleware: true,
  });

  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const { port } = httpServer.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  const extractSessionCookie = (res: Response): string => {
    const raw = res.headers.get('set-cookie') || '';
    const match = raw.match(/dormex_session=[^;]+/);
    return match ? match[0] : '';
  };

  try {
    // 1. Legacy public institution self-bootstrap must be permanently blocked
    const legacyBootstrapRes = await fetch(`${baseUrl}/api/onboarding/bootstrap-institution`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        institutionName: 'Rogue Campus',
        adminName: 'Attacker',
        adminEmail: 'attacker@rogue.edu',
        adminPassword: 'Password123!',
      }),
    });
    assert.equal(legacyBootstrapRes.status, 403);
    const legacyBody = (await legacyBootstrapRes.json()) as { error?: { code?: string } };
    assert.equal(legacyBody.error?.code, 'PUBLIC_PROVISIONING_DISABLED');

    // 2. Public institutional access request submission + verification code lookup
    const reqSubmitRes = await fetch(`${baseUrl}/api/v1/institution-requests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        institutionName: 'Siddaganga Institute of Technology',
        requestedSlug: 'sit',
        institutionType: 'COLLEGE',
        officialEmail: 'registrar@sit.ac.in',
        contactFullName: 'Dr. Ramesh Rao',
        contactRoleTitle: 'Chief Warden',
        estimatedStudents: 1200,
        estimatedBuildings: 6,
        notes: 'Requesting governed hostel allocation deployment.',
      }),
    });
    assert.equal(reqSubmitRes.status, 201);
    const reqSubmitJson = (await reqSubmitRes.json()) as {
      ok: boolean;
      request: { id: string; requestRef: string; requestedSlug: string; status: string };
      accessCode: string;
    };
    assert.equal(reqSubmitJson.ok, true);
    assert.equal(reqSubmitJson.request.requestedSlug, 'sit');
    assert.equal(reqSubmitJson.request.status, 'REQUESTED');
    assert.ok(reqSubmitJson.accessCode.startsWith('DXR-'));

    const statusOkRes = await fetch(
      `${baseUrl}/api/v1/institution-requests/${encodeURIComponent(reqSubmitJson.request.requestRef)}?accessCode=${encodeURIComponent(reqSubmitJson.accessCode)}`
    );
    assert.equal(statusOkRes.status, 200);
    const statusOkJson = (await statusOkRes.json()) as { request: { status: string } };
    assert.equal(statusOkJson.request.status, 'REQUESTED');

    const statusBadRes = await fetch(
      `${baseUrl}/api/v1/institution-requests/${encodeURIComponent(reqSubmitJson.request.requestRef)}?accessCode=DXR-INVALID`
    );
    assert.equal(statusBadRes.status, 404);

    // 3. One-time Platform Developer Owner Claim + second-claim lockout
    const claimRes = await fetch(`${baseUrl}/api/v1/developer/auth/claim-owner`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Platform Lead Engineer',
        email: 'owner@dormex.internal',
        password: 'DevOwnerStrongPassword123!',
      }),
    });
    assert.equal(claimRes.status, 201);
    const devCookie = extractSessionCookie(claimRes);
    const claimJson = (await claimRes.json()) as {
      ok: boolean;
      trustBoundary: string;
      auth: { csrfToken: string };
    };
    assert.equal(claimJson.trustBoundary, 'PLATFORM_DEVELOPER');
    assert.ok(devCookie.includes('dormex_session='));

    const secondClaimRes = await fetch(`${baseUrl}/api/v1/developer/auth/claim-owner`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Unauthorized Claimer',
        email: 'hacker@evil.test',
        password: 'AnotherPassword123!',
      }),
    });
    assert.equal(secondClaimRes.status, 409);
    const secondClaimJson = (await secondClaimRes.json()) as { error?: { code?: string } };
    assert.equal(secondClaimJson.error?.code, 'DEVELOPER_OWNER_ALREADY_CLAIMED');

    // 4. Developer provisions SIT institution from the access request
    const provisionRes = await fetch(`${baseUrl}/api/v1/developer/institutions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: devCookie,
        'X-CSRF-Token': claimJson.auth.csrfToken,
      },
      body: JSON.stringify({
        sourceRequestId: reqSubmitJson.request.id,
        institutionName: 'Siddaganga Institute of Technology',
        slug: 'sit',
        systemDisplayName: 'SIT Hostel Governance',
        institutionLogoText: 'SIT',
        adminFullName: 'Dr. Ramesh Rao',
        adminEmail: 'chief@sit.ac.in',
      }),
    });
    assert.equal(provisionRes.status, 201);
    const provisionJson = (await provisionRes.json()) as {
      ok: boolean;
      institution: { tenantId: string; slug: string; lifecycleState: string };
      initialAdmin: { email: string; temporaryPassword: string; loginPath: string };
    };
    assert.equal(provisionJson.institution.slug, 'sit');
    assert.equal(provisionJson.institution.lifecycleState, 'ACTIVE');
    assert.equal(provisionJson.initialAdmin.loginPath, '/sit/login');
    assert.ok(provisionJson.initialAdmin.temporaryPassword.length >= 10);

    // 5. Chief Warden logs in via /api/v1/auth/login (slug-scoped)
    const cwLoginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        institutionSlug: 'sit',
        identifier: 'chief@sit.ac.in',
        password: provisionJson.initialAdmin.temporaryPassword,
      }),
    });
    assert.equal(cwLoginRes.status, 200);
    const cwCookie = extractSessionCookie(cwLoginRes);
    const cwLoginJson = (await cwLoginRes.json()) as {
      ok: boolean;
      redirectPath: string;
      auth: { csrfToken: string; user: { canonicalRole: string } };
    };
    assert.equal(cwLoginJson.redirectPath, '/sit/admin');
    assert.equal(cwLoginJson.auth.user.canonicalRole, 'CHIEF_WARDEN');

    // 6. CRITICAL TRUST BOUNDARY: Chief Warden MUST receive 403 on ALL /api/v1/developer/* endpoints
    const cwDevOverviewRes = await fetch(`${baseUrl}/api/v1/developer/overview`, {
      headers: { Cookie: cwCookie },
    });
    assert.equal(cwDevOverviewRes.status, 403);
    const cwDevOverviewJson = (await cwDevOverviewRes.json()) as { error?: { code?: string } };
    assert.equal(cwDevOverviewJson.error?.code, 'DEVELOPER_TRUST_BOUNDARY_REQUIRED');

    const cwDevInstRes = await fetch(`${baseUrl}/api/v1/developer/institutions`, {
      headers: { Cookie: cwCookie },
    });
    assert.equal(cwDevInstRes.status, 403);

    // 7. Chief Warden submits a FEATURE_REQUEST (with sensitive token/email) + a SECURITY_ISSUE
    const featureReqRes = await fetch(`${baseUrl}/api/v1/institutions/sit/platform-requests`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cwCookie,
        'X-CSRF-Token': cwLoginJson.auth.csrfToken,
      },
      body: JSON.stringify({
        category: 'FEATURE_REQUEST',
        priority: 'HIGH',
        title: 'Add Mess Allocation Module for SIT',
        summary: 'Support mess dining seat planning alongside hostel rooms.',
        problemStatement: 'Contact student@sit.ac.in leaked token ghp_SecretToken1234567890 in logs.',
        desiredOutcome: 'Dedicated mess allotment tab for wardens.',
        businessJustification: 'Streamlines onboarding for 1200 residents.',
      }),
    });
    assert.equal(featureReqRes.status, 201);
    const featureReqJson = (await featureReqRes.json()) as {
      ok: boolean;
      request: {
        id: string;
        githubIssue: { syncStatus: string };
      };
    };
    assert.equal(featureReqJson.request.githubIssue.syncStatus, 'PENDING_SYNC');

    const secReqRes = await fetch(`${baseUrl}/api/v1/institutions/sit/platform-requests`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cwCookie,
        'X-CSRF-Token': cwLoginJson.auth.csrfToken,
      },
      body: JSON.stringify({
        category: 'SECURITY_ISSUE',
        priority: 'CRITICAL',
        title: 'Potential session header inspection report',
        summary: 'Confidential security inquiry from campus IT team.',
        problemStatement: 'Please audit reverse proxy header forwarding privately.',
      }),
    });
    assert.equal(secReqRes.status, 201);
    const secReqJson = (await secReqRes.json()) as {
      request: { githubIssue: { syncStatus: string } };
    };
    assert.equal(secReqJson.request.githubIssue.syncStatus, 'RESTRICTED_LOCAL_ONLY');

    // Verify GitHub redaction helper strips tokens and email addresses
    const redacted = redactSensitiveTextForGitHub(
      'Reach student@sit.ac.in with ghp_SecretToken1234567890 and password=MySecretValue'
    );
    assert.ok(!redacted.includes('student@sit.ac.in'));
    assert.ok(!redacted.includes('ghp_SecretToken1234567890'));
    assert.ok(!redacted.includes('MySecretValue'));
    assert.ok(redacted.includes('[REDACTED_EMAIL]'));
    assert.ok(redacted.includes('[REDACTED_GITHUB_TOKEN]'));

    // 8. Developer adds an internal note + public reply; institutional view MUST strip internal notes
    const devPatchRes = await fetch(
      `${baseUrl}/api/v1/developer/requests/${encodeURIComponent(featureReqJson.request.id)}`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Cookie: devCookie,
          'X-CSRF-Token': claimJson.auth.csrfToken,
        },
        body: JSON.stringify({
          lifecycleState: 'UNDER_REVIEW',
          internalNote: 'INTERNAL ONLY: Needs schema migration review before Q3 sprint.',
          publicReply: 'Thank you — our platform engineering team is reviewing your mess module request.',
        }),
      }
    );
    assert.equal(devPatchRes.status, 200);
    const devPatchJson = (await devPatchRes.json()) as {
      request: {
        internalDeveloperNotes: { body: string }[];
        comments: { body: string }[];
      };
    };
    assert.equal(devPatchJson.request.internalDeveloperNotes.length, 1);

    // Verify buildGitHubIssuePayload redacts sensitive details from the persisted request
    const builtPayload = buildGitHubIssuePayload(
      devPatchJson.request as unknown as Parameters<typeof buildGitHubIssuePayload>[0],
      undefined
    );
    assert.ok(!builtPayload.body.includes('ghp_SecretToken1234567890'));
    assert.ok(!builtPayload.body.includes('student@sit.ac.in'));

    const cwListRes = await fetch(`${baseUrl}/api/v1/institutions/sit/platform-requests`, {
      headers: { Cookie: cwCookie },
    });
    assert.equal(cwListRes.status, 200);
    const cwListJson = (await cwListRes.json()) as {
      requests: {
        id: string;
        lifecycleState: string;
        comments: { body: string }[];
        internalDeveloperNotes: unknown[];
      }[];
    };
    const cwFeatureReq = cwListJson.requests.find((r) => r.id === featureReqJson.request.id)!;
    assert.equal(cwFeatureReq.lifecycleState, 'UNDER_REVIEW');
    assert.equal(cwFeatureReq.comments.length, 1);
    assert.ok(cwFeatureReq.comments[0].body.includes('reviewing your mess module request'));
    assert.equal(cwFeatureReq.internalDeveloperNotes.length, 0);

    // 9. GitHub Webhook HMAC-SHA256 verification (unit + HTTP endpoint)
    const testSecret = 'whsec_dormex_test_secret_2026';
    const rawWebhookPayload = JSON.stringify({ action: 'closed', issue: { number: 42 } });
    const validSig =
      'sha256=' +
      crypto.createHmac('sha256', testSecret).update(rawWebhookPayload).digest('hex');

    assert.equal(verifyGitHubWebhookSignature(rawWebhookPayload, validSig, testSecret).valid, true);
    assert.equal(
      verifyGitHubWebhookSignature(rawWebhookPayload + ' ', validSig, testSecret).valid,
      false
    );
    assert.equal(verifyGitHubWebhookSignature(rawWebhookPayload, 'sha256=deadbeef', testSecret).valid, false);

    const unsignedWebhookRes = await fetch(`${baseUrl}/api/v1/webhooks/github`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-GitHub-Event': 'issues',
        'X-GitHub-Delivery': 'deliv_test_1',
      },
      body: rawWebhookPayload,
    });
    assert.ok(unsignedWebhookRes.status === 401 || unsignedWebhookRes.status === 503);
  } finally {
    wss.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('11. GitHub App RS256 JWT -> Installation Token -> /api/institution/requests -> Issue Creation -> Idempotent Sync -> Signed Webhook Close & Session HMAC Integrity', async () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  // Save and restore environment variables cleanly
  const envKeys = [
    'GITHUB_APP_ID',
    'GITHUB_PRIVATE_KEY',
    'GITHUB_APP_INSTALLATION_ID',
    'GITHUB_REPOSITORY',
    'GITHUB_WEBHOOK_SECRET',
    'SESSION_SECRET',
  ] as const;
  const savedEnv: Record<string, string | undefined> = {};
  for (const k of envKeys) savedEnv[k] = process.env[k];

  const webhookSecret = 'whsec_dormex_nonprod_e2e_secret_2026';
  process.env.GITHUB_APP_ID = '543210';
  // Test single-line escaped \n PEM key format (common in cloud secret managers)
  process.env.GITHUB_PRIVATE_KEY = privateKey.replace(/\n/g, '\\n');
  process.env.GITHUB_APP_INSTALLATION_ID = '998877';
  process.env.GITHUB_REPOSITORY = 'dormex-org/platform-requests';
  process.env.GITHUB_WEBHOOK_SECRET = webhookSecret;
  process.env.SESSION_SECRET = 'test_session_signing_secret_minimum_32_chars!';
  clearGitHubInstallationTokenCache();

  // 1. Verify RS256 GitHub App JWT signature & claims directly
  const jwt = createGitHubAppJwt('543210', process.env.GITHUB_PRIVATE_KEY);
  const parts = jwt.split('.');
  assert.equal(parts.length, 3);
  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${parts[0]}.${parts[1]}`);
  verifier.end();
  assert.equal(verifier.verify(publicKey, Buffer.from(parts[2], 'base64url')), true);
  const decodedPayload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf-8')) as {
    iss: string;
    iat: number;
    exp: number;
  };
  assert.equal(decodedPayload.iss, '543210');
  assert.ok(decodedPayload.exp - decodedPayload.iat <= 600);

  // 2. Non-production mock GitHub transport verifying JWT exchange, caching, and issue payload
  let tokenExchangeCalls = 0;
  let issueCreateCalls = 0;
  let capturedIssuePayload: Record<string, unknown> | null = null;

  const mockGitHubFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    const headers = (init?.headers || {}) as Record<string, string>;
    const authHeader = headers.Authorization || headers.authorization || '';

    if (url === 'https://api.github.com/app/installations/998877/access_tokens') {
      tokenExchangeCalls += 1;
      assert.ok(authHeader.startsWith('Bearer '));
      const bearerJwt = authHeader.slice('Bearer '.length);
      const jwtParts = bearerJwt.split('.');
      assert.equal(jwtParts.length, 3);
      const v = crypto.createVerify('RSA-SHA256');
      v.update(`${jwtParts[0]}.${jwtParts[1]}`);
      v.end();
      assert.equal(v.verify(publicKey, Buffer.from(jwtParts[2], 'base64url')), true);

      return new Response(
        JSON.stringify({
          token: 'ghs_short_lived_install_token_001',
          expires_at: new Date(Date.now() + 55 * 60 * 1000).toISOString(),
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url === 'https://api.github.com/repos/dormex-org/platform-requests/issues') {
      issueCreateCalls += 1;
      assert.equal(authHeader, 'Bearer ghs_short_lived_install_token_001');
      capturedIssuePayload = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      // Verify branch is NOT passed during issue creation
      assert.equal('branch' in capturedIssuePayload, false);
      assert.equal('base' in capturedIssuePayload, false);

      return new Response(
        JSON.stringify({
          number: 108,
          html_url: 'https://github.com/dormex-org/platform-requests/issues/108',
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      );
    }

    throw new Error(`Unexpected outbound URL in mock GitHub fetch: ${url}`);
  };

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dormex-gh-e2e-'));
  const { httpServer, wss, repository } = await createDormexServer({
    customDbPath: path.join(tmpDir, 'db.json'),
    customAuthPath: path.join(tmpDir, 'auth.json'),
    skipViteMiddleware: true,
    githubFetchImpl: mockGitHubFetch,
  });

  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const { port } = httpServer.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  const extractSessionCookie = (res: Response): string => {
    const raw = res.headers.get('set-cookie') || '';
    const match = raw.match(/dormex_session=[^;]+/);
    return match ? match[0] : '';
  };

  try {
    // 3. Claim Platform Developer Owner & provision MIT campus
    const devClaimRes = await fetch(`${baseUrl}/api/v1/developer/auth/claim-owner`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Platform Architect',
        email: 'architect@dormex.internal',
        password: 'DevArchitectPassword123!',
      }),
    });
    assert.equal(devClaimRes.status, 201);
    const devCookie = extractSessionCookie(devClaimRes);
    const devClaimJson = (await devClaimRes.json()) as { auth: { csrfToken: string } };

    // Verify signed session cookie tampering is immediately rejected
    const tamperedCookie = `${devCookie.slice(0, -4)}dead`;
    const tamperedRes = await fetch(`${baseUrl}/api/v1/developer/health`, {
      headers: { Cookie: tamperedCookie },
    });
    assert.equal(tamperedRes.status, 401);

    // Verify Developer Health reports GitHub App JWT mode, base branch unused for issues, and honest MongoDB status
    const healthRes = await fetch(`${baseUrl}/api/v1/developer/health`, {
      headers: { Cookie: devCookie },
    });
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as {
      health: {
        githubIntegration: { authMode: string; configured: boolean };
        sessionSecurity: { sessionSecretConfigured: boolean; csrfKeyDerivation: string };
        configValidation: { valid: boolean; errors: unknown[] };
      };
    };
    assert.equal(healthJson.health.githubIntegration.authMode, 'GITHUB_APP_INSTALLATION_JWT');
    assert.equal(healthJson.health.githubIntegration.configured, true);
    assert.equal(healthJson.health.sessionSecurity.sessionSecretConfigured, true);
    assert.equal(healthJson.health.sessionSecurity.csrfKeyDerivation, 'DERIVED_FROM_SESSION_SECRET');
    assert.equal(healthJson.health.configValidation.valid, true);

    const mongoCap = repository
      .getStateSnapshot()
      .storageCapabilities.find((c) => c.provider === 'mongodb');
    const jsonCap = repository
      .getStateSnapshot()
      .storageCapabilities.find((c) => c.provider === 'json');
    assert.equal(mongoCap?.supportsAcidTransactions, true);
    assert.equal(jsonCap?.supportsAcidTransactions, false);

    // Provision tenant 'mit'
    const provRes = await fetch(`${baseUrl}/api/v1/developer/institutions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: devCookie,
        'X-CSRF-Token': devClaimJson.auth.csrfToken,
      },
      body: JSON.stringify({
        institutionName: 'Manipal Institute of Technology',
        slug: 'mit',
        adminFullName: 'Dr. Kavita Shetty',
        adminEmail: 'chief@mit.edu',
        adminPassword: 'MitChiefPassword123!',
      }),
    });
    assert.equal(provRes.status, 201);

    // Login as Chief Warden
    const cwLoginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        institutionSlug: 'mit',
        identifier: 'chief@mit.edu',
        password: 'MitChiefPassword123!',
      }),
    });
    assert.equal(cwLoginRes.status, 200);
    const cwCookie = extractSessionCookie(cwLoginRes);
    const cwLoginJson = (await cwLoginRes.json()) as { auth: { csrfToken: string } };

    // 4. Submit institutional request via POST /api/institution/requests -> auto-creates GitHub Issue #108 via App JWT
    const createReqRes = await fetch(`${baseUrl}/api/institution/requests`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cwCookie,
        'X-CSRF-Token': cwLoginJson.auth.csrfToken,
      },
      body: JSON.stringify({
        category: 'BUG_REPORT',
        priority: 'HIGH',
        title: 'Waiting room timer drift after laptop sleep',
        summary: 'Student turn countdown falls behind after OS suspend.',
        problemStatement: 'Reported by student@mit.edu with leaked token ghp_LeakedToken9876543210.',
        expectedBehavior: 'Countdown re-syncs from server timestamp on tab focus.',
        reproductionSteps: '1. Join queue 2. Sleep laptop 2 min 3. Wake tab.',
        sanitizedErrorInfo: 'Client delta +118s vs server expiresAt.',
      }),
    });
    assert.equal(createReqRes.status, 201);
    const createReqJson = (await createReqRes.json()) as {
      request: {
        id: string;
        lifecycleState: string;
        githubIssue: { issueNumber: number; syncStatus: string };
      };
    };
    assert.equal(createReqJson.request.lifecycleState, 'ISSUE_CREATED');
    assert.equal(createReqJson.request.githubIssue.issueNumber, 108);
    assert.equal(createReqJson.request.githubIssue.syncStatus, 'SYNCED');
    assert.equal(tokenExchangeCalls, 1);
    assert.equal(issueCreateCalls, 1);

    // Inspect captured GitHub Issue body for required fields & strict redaction
    const issuePayload = capturedIssuePayload as Record<string, unknown> | null;
    assert.ok(issuePayload, 'Expected outbound GitHub issue payload to be captured');
    const issueBodyText = String(issuePayload.body || '');
    assert.ok(issueBodyText.includes('Request ID / Reference'));
    assert.ok(issueBodyText.includes('Application Version & Environment'));
    assert.ok(issueBodyText.includes('Expected Behavior'));
    assert.ok(issueBodyText.includes('Reproduction Steps'));
    assert.ok(!issueBodyText.includes('student@mit.edu'));
    assert.ok(!issueBodyText.includes('ghp_LeakedToken9876543210'));
    assert.ok(issueBodyText.includes('[REDACTED_EMAIL]'));
    assert.ok(issueBodyText.includes('[REDACTED_GITHUB_TOKEN]'));

    // 5. Institutional GET /api/institution/requests & GET /api/institution/requests/:id
    const instListRes = await fetch(`${baseUrl}/api/institution/requests`, {
      headers: { Cookie: cwCookie },
    });
    assert.equal(instListRes.status, 200);
    const instListJson = (await instListRes.json()) as { requests: { id: string }[] };
    assert.equal(instListJson.requests.length, 1);

    const instDetailRes = await fetch(
      `${baseUrl}/api/institution/requests/${encodeURIComponent(createReqJson.request.id)}`,
      { headers: { Cookie: cwCookie } }
    );
    assert.equal(instDetailRes.status, 200);

    // 6. Developer GET /api/dev/requests, GET /api/dev/requests/:id & idempotent POST /api/dev/requests/:id/sync
    const devListRes = await fetch(`${baseUrl}/api/dev/requests`, {
      headers: { Cookie: devCookie },
    });
    assert.equal(devListRes.status, 200);
    const devListJson = (await devListRes.json()) as { requests: { id: string }[] };
    assert.equal(devListJson.requests.length, 1);

    const retrySyncRes = await fetch(
      `${baseUrl}/api/dev/requests/${encodeURIComponent(createReqJson.request.id)}/sync`,
      {
        method: 'POST',
        headers: {
          Cookie: devCookie,
          'X-CSRF-Token': devClaimJson.auth.csrfToken,
        },
      }
    );
    assert.equal(retrySyncRes.status, 200);
    // Idempotency verified: GitHub Issues API was NOT called a second time!
    assert.equal(issueCreateCalls, 1);

    // 7. Signed GitHub Webhook (POST /api/webhooks/github) closes issue #108 -> transitions request to RESOLVED
    const webhookPayload = JSON.stringify({
      action: 'closed',
      issue: { number: 108, state: 'closed' },
    });
    const validWebhookSig =
      'sha256=' + crypto.createHmac('sha256', webhookSecret).update(webhookPayload).digest('hex');

    const whRes = await fetch(`${baseUrl}/api/webhooks/github`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-GitHub-Event': 'issues',
        'X-GitHub-Delivery': 'delivery_e2e_108_close',
        'X-Hub-Signature-256': validWebhookSig,
      },
      body: webhookPayload,
    });
    assert.equal(whRes.status, 200);
    const whJson = (await whRes.json()) as { deduplicated: boolean; linkedRequestId: string };
    assert.equal(whJson.deduplicated, false);
    assert.equal(whJson.linkedRequestId, createReqJson.request.id);

    // Replay same delivery ID -> safely deduplicated
    const whReplayRes = await fetch(`${baseUrl}/api/webhooks/github`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-GitHub-Event': 'issues',
        'X-GitHub-Delivery': 'delivery_e2e_108_close',
        'X-Hub-Signature-256': validWebhookSig,
      },
      body: webhookPayload,
    });
    assert.equal(whReplayRes.status, 200);
    const whReplayJson = (await whReplayRes.json()) as { deduplicated: boolean };
    assert.equal(whReplayJson.deduplicated, true);

    // Verify Developer Portal now shows RESOLVED + closed issue state
    const devDetailRes = await fetch(
      `${baseUrl}/api/dev/requests/${encodeURIComponent(createReqJson.request.id)}`,
      { headers: { Cookie: devCookie } }
    );
    assert.equal(devDetailRes.status, 200);
    const devDetailJson = (await devDetailRes.json()) as {
      request: { lifecycleState: string; githubIssue: { issueState: string } };
    };
    assert.equal(devDetailJson.request.lifecycleState, 'RESOLVED');
    assert.equal(devDetailJson.request.githubIssue.issueState, 'closed');
  } finally {
    clearGitHubInstallationTokenCache();
    for (const k of envKeys) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    await repository.close();
    wss.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('12. Environment Variable & Secret Management Policy: Every Configured Variable Has a Real Consumer & Startup Validation Catches Misconfigurations', () => {
  const repoRoot = process.cwd();
  const collectSourceFiles = (dir: string, files: string[] = []): string[] => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) {
        continue;
      }
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        collectSourceFiles(fullPath, files);
      } else if (/\.(ts|tsx)$/.test(entry.name)) {
        const rel = path.relative(repoRoot, fullPath);
        if (rel !== 'src/domain/envConfig.ts' && rel !== 'src/domain/engine.test.ts') {
          files.push(fullPath);
        }
      }
    }
    return files;
  };

  const sourceFiles = [
    path.join(repoRoot, 'server.ts'),
    path.join(repoRoot, 'vite.config.ts'),
    ...collectSourceFiles(path.join(repoRoot, 'src')),
  ].filter((f) => fs.existsSync(f));

  const combinedSource = sourceFiles.map((f) => fs.readFileSync(f, 'utf-8')).join('\n');

  // 1. Every registered variable must have a verified consumer in actual runtime code
  for (const spec of AUTHORITATIVE_ENV_REGISTRY) {
    assert.ok(
      combinedSource.includes(spec.name),
      `Registered environment variable ${spec.name} has no runtime consumer in codebase.`
    );
  }

  // 2. Parse .env.example and verify zero undocumented or disallowed/duplicate variables exist
  const envExamplePath = path.join(repoRoot, '.env.example');
  const envExampleRaw = fs.readFileSync(envExamplePath, 'utf-8');
  const exampleVarNames = envExampleRaw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#') && line.includes('='))
    .map((line) => line.split('=')[0].trim());

  const registeredNames = new Set(AUTHORITATIVE_ENV_REGISTRY.map((s) => s.name));
  for (const varName of exampleVarNames) {
    assert.ok(
      registeredNames.has(varName),
      `Variable ${varName} in .env.example is not in AUTHORITATIVE_ENV_REGISTRY.`
    );
  }

  const disallowedVars = [
    'APP_BASE_URL',
    'CSRF_SECRET',
    'GITHUB_APP_TOKEN',
    'GITHUB_TOKEN',
    'GITHUB_BASE_BRANCH',
    'GITHUB_BRANCH',
    'DORMEX_APP_VERSION',
    'REDIS_URL',
  ];
  for (const forbidden of disallowedVars) {
    assert.equal(
      exampleVarNames.includes(forbidden),
      false,
      `Disallowed/duplicate variable ${forbidden} must not appear in .env.example.`
    );
    assert.equal(
      combinedSource.includes(`process.env.${forbidden}`),
      false,
      `Disallowed/duplicate variable process.env.${forbidden} must not be read in runtime code.`
    );
  }

  // Verify MONGODB_URI is never exposed to frontend/browser code
  const clientFiles = [
    path.join(repoRoot, 'vite.config.ts'),
    ...collectSourceFiles(path.join(repoRoot, 'src/components')),
    ...collectSourceFiles(path.join(repoRoot, 'src/lib')),
  ].filter((f) => fs.existsSync(f));
  const clientSource = clientFiles.map((f) => fs.readFileSync(f, 'utf-8')).join('\n');
  assert.equal(
    clientSource.includes('MONGODB_URI'),
    false,
    'MONGODB_URI must never be referenced in React components, client utilities, or Vite config.'
  );

  // 3. Startup validation catches missing production essentials, placeholder secrets, and incomplete conditional groups
  const missingProdResult = validateStartupConfiguration({ NODE_ENV: 'production' });
  assert.equal(missingProdResult.valid, false);
  assert.ok(missingProdResult.errors.some((e) => e.variable === 'MONGODB_URI'));
  assert.ok(missingProdResult.errors.some((e) => e.variable === 'SESSION_SECRET'));
  assert.ok(missingProdResult.errors.some((e) => e.variable === 'APP_URL'));

  const placeholderResult = validateStartupConfiguration({
    NODE_ENV: 'production',
    MONGODB_URI: 'mongodb+srv://user:pass@cluster.mongodb.net/dormex',
    SESSION_SECRET: 'changeme_placeholder_secret_value_123456',
    APP_URL: 'https://dormex.example.edu',
  });
  assert.equal(placeholderResult.valid, false);
  assert.ok(placeholderResult.errors.some((e) => e.message.toLowerCase().includes('placeholder')));

  const partialGithubResult = validateStartupConfiguration({
    NODE_ENV: 'development',
    GITHUB_REPOSITORY: 'dormex-org/platform-requests',
    GITHUB_APP_ID: '123456',
  });
  assert.equal(partialGithubResult.valid, false);
  assert.ok(partialGithubResult.errors.some((e) => e.variable === 'GITHUB_PRIVATE_KEY'));

  const validProdResult = validateStartupConfiguration({
    NODE_ENV: 'production',
    MONGODB_URI: 'mongodb+srv://dormex_app:s3cur3Pass@cluster0.example.mongodb.net/dormex_prod',
    SESSION_SECRET: 'a9f4c28e7b110d5e83a91c4f62d8e0b7a3c1f94d8e2b5a6c',
    APP_URL: 'https://accommodation.example.edu',
  });
  assert.equal(validProdResult.valid, true);
  assert.equal(validProdResult.errors.length, 0);
});

test('13. Three-Experience Separation: Public Discovery, Institution Public Site, Route-Agnostic Session Context & Developer Isolation', async () => {
  // 1. Verify public HomePage.tsx does not leak developer/infrastructure terminology
  const homePageSource = fs.readFileSync(
    path.join(process.cwd(), 'src/components/HomePage.tsx'),
    'utf-8'
  );
  for (const forbiddenPublicTerm of [
    'Storage Engine',
    'Durable WAL',
    '/devographics',
    '/dev/',
    'GITHUB_APP_ID',
    'WEBHOOK',
    'PLANE 01',
  ]) {
    assert.equal(
      homePageSource.includes(forbiddenPublicTerm),
      false,
      `Public HomePage.tsx must not expose developer/internal term: ${forbiddenPublicTerm}`
    );
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dormex-three-exp-'));
  const { httpServer, wss, repository } = await createDormexServer({
    customDbPath: path.join(tmpDir, 'db.json'),
    customAuthPath: path.join(tmpDir, 'auth.json'),
    skipViteMiddleware: true,
  });

  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const { port } = httpServer.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  const extractSessionCookie = (res: Response): string => {
    const raw = res.headers.get('set-cookie') || '';
    const match = raw.match(/dormex_session=[^;]+/);
    return match ? match[0] : '';
  };

  try {
    // 2. Claim developer owner and provision an active institution
    const devClaimRes = await fetch(`${baseUrl}/api/v1/developer/auth/claim-owner`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Platform Lead',
        email: 'lead@dormex.internal',
        password: 'DevLeadPassword123!',
      }),
    });
    assert.equal(devClaimRes.status, 201);
    const devCookie = extractSessionCookie(devClaimRes);
    const devClaimJson = (await devClaimRes.json()) as { auth: { csrfToken: string } };

    // Developer session-context resolves to /dev
    const devCtxRes = await fetch(`${baseUrl}/api/v1/app/session-context`, {
      headers: { Cookie: devCookie },
    });
    assert.equal(devCtxRes.status, 200);
    const devCtxJson = (await devCtxRes.json()) as {
      context: { isDeveloper: boolean; recommendedPath: string };
    };
    assert.equal(devCtxJson.context.isDeveloper, true);
    assert.equal(devCtxJson.context.recommendedPath, '/dev');

    const provRes = await fetch(`${baseUrl}/api/v1/developer/institutions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: devCookie,
        'X-CSRF-Token': devClaimJson.auth.csrfToken,
      },
      body: JSON.stringify({
        institutionName: 'National Institute of Technology Calicut',
        slug: 'nitc',
        adminFullName: 'Prof. Ramesh Nair',
        adminEmail: 'chief@nitc.ac.in',
        adminPassword: 'NitcChiefPassword123!',
      }),
    });
    assert.equal(provRes.status, 201);

    // 3. Public Institution Directory returns safe active institution listing with zero PII/dev data
    const dirRes = await fetch(`${baseUrl}/api/v1/public/institutions`);
    assert.equal(dirRes.status, 200);
    const dirJson = (await dirRes.json()) as {
      institutions: Array<{ slug: string; institutionName: string; portalPath: string; loginPath: string }>;
    };
    assert.equal(dirJson.institutions.length, 1);
    assert.equal(dirJson.institutions[0].slug, 'nitc');
    assert.equal(dirJson.institutions[0].portalPath, '/i/nitc');
    assert.equal(dirJson.institutions[0].loginPath, '/i/nitc/login');
    assert.equal(JSON.stringify(dirJson).includes('chief@nitc.ac.in'), false);

    // 4. Institution Public Site endpoint returns branding, terminology, and guidance without PII
    const instPubRes = await fetch(`${baseUrl}/api/v1/public/institutions/nitc`);
    assert.equal(instPubRes.status, 200);
    const instPubJson = (await instPubRes.json()) as {
      institution: {
        slug: string;
        institutionName: string;
        terminology: { buildingSingular: string };
        supportGuidance: string;
      };
    };
    assert.equal(instPubJson.institution.slug, 'nitc');
    assert.ok(instPubJson.institution.terminology.buildingSingular.length > 0);
    assert.ok(instPubJson.institution.supportGuidance.length > 0);
    assert.equal(JSON.stringify(instPubJson).includes('chief@nitc.ac.in'), false);

    // 5. Institutional Chief Warden login -> route-agnostic /api/v1/app/session-context -> /app/chief-warden
    const cwLoginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        institutionSlug: 'nitc',
        identifier: 'chief@nitc.ac.in',
        password: 'NitcChiefPassword123!',
      }),
    });
    assert.equal(cwLoginRes.status, 200);
    const cwCookie = extractSessionCookie(cwLoginRes);

    const cwCtxRes = await fetch(`${baseUrl}/api/v1/app/session-context`, {
      headers: { Cookie: cwCookie },
    });
    assert.equal(cwCtxRes.status, 200);
    const cwCtxJson = (await cwCtxRes.json()) as {
      context: {
        isDeveloper: boolean;
        canonicalRole: string;
        recommendedPath: string;
        institutionSlug: string;
      };
    };
    assert.equal(cwCtxJson.context.isDeveloper, false);
    assert.equal(cwCtxJson.context.canonicalRole, 'CHIEF_WARDEN');
    assert.equal(cwCtxJson.context.recommendedPath, '/app/chief-warden');
    assert.equal(cwCtxJson.context.institutionSlug, 'nitc');

    // 6. Strict Developer Boundary: Institutional Chief Warden gets 403 on all developer APIs
    for (const devApi of [
      '/api/v1/developer/overview',
      '/api/v1/developer/health',
      '/api/v1/developer/modules',
      '/api/dev/requests',
    ]) {
      const forbiddenRes = await fetch(`${baseUrl}${devApi}`, {
        headers: { Cookie: cwCookie },
      });
      assert.equal(
        forbiddenRes.status,
        403,
        `Chief Warden must receive 403 on ${devApi}, got ${forbiddenRes.status}`
      );
    }
  } finally {
    await repository.close();
    wss.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('14. Formal 10-Step Developer-to-Institution Handover, Failure/Recovery, Post-Handover Developer Lock, Templates & Time-Limited Support Access', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dormex-handover-'));
  const { httpServer, wss, repository } = await createDormexServer({
    customDbPath: path.join(tmpDir, 'db.json'),
    customAuthPath: path.join(tmpDir, 'auth.json'),
    skipViteMiddleware: true,
  });

  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const { port } = httpServer.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const extractCookie = (res: Response): string => {
    const m = (res.headers.get('set-cookie') || '').match(/dormex_session=[^;]+/);
    return m ? m[0] : '';
  };

  try {
    // 1. Claim Platform Developer owner
    const claimRes = await fetch(`${baseUrl}/api/v1/developer/auth/claim-owner`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Platform Architect',
        email: 'dev@dormex.internal',
        password: 'DevPassword123!',
      }),
    });
    assert.equal(claimRes.status, 201);
    const devCookie = extractCookie(claimRes);
    const devCsrf = ((await claimRes.json()) as { auth: { csrfToken: string } }).auth.csrfToken;

    // 2. Create reusable Onboarding Template
    const tplRes = await fetch(`${baseUrl}/api/v1/developer/templates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: devCookie, 'X-CSRF-Token': devCsrf },
      body: JSON.stringify({
        name: 'University Residential Standard',
        description: 'Multi-campus residential governance defaults',
        resourceCategories: ['Residence Hall', 'Accessible Suite', 'Graduate Block'],
      }),
    });
    assert.equal(tplRes.status, 201);
    const tplId = ((await tplRes.json()) as { template: { id: string } }).template.id;

    // 3. Provision institution in explicit PROVISIONING stage using template
    const provRes = await fetch(`${baseUrl}/api/v1/developer/institutions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: devCookie, 'X-CSRF-Token': devCsrf },
      body: JSON.stringify({
        institutionName: 'Indian Institute of Science',
        slug: 'iisc',
        adminFullName: 'Prof. Meera Rao',
        adminEmail: 'chief@iisc.ac.in',
        adminPassword: 'IiscChiefPassword123!',
        startInProvisioning: true,
        templateId: tplId,
      }),
    });
    assert.equal(provRes.status, 201);
    const provJson = (await provRes.json()) as {
      institution: { tenantId: string; lifecycleState: string; appliedTemplateId: string };
    };
    const tenantId = provJson.institution.tenantId;
    assert.equal(provJson.institution.lifecycleState, 'PROVISIONING');
    assert.equal(provJson.institution.appliedTemplateId, tplId);

    // 4. Developer HAS setup authority during PROVISIONING
    const devPatchDuringProv = await fetch(`${baseUrl}/api/v1/developer/institutions/${tenantId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: devCookie, 'X-CSRF-Token': devCsrf },
      body: JSON.stringify({ systemDisplayName: 'IISc Residential Governance' }),
    });
    assert.equal(devPatchDuringProv.status, 200);

    // 5. Handover failure & recovery: deactivate org unit -> validate fails 409 -> restore -> validate passes 200
    await repository.executeTransaction('SIMULATE_MISSING_ORG', { requireAcidTransactions: true }, (s) => {
      for (const u of s.orgUnits) if (u.tenantId === tenantId) u.active = false;
    });
    const failValRes = await fetch(`${baseUrl}/api/v1/developer/institutions/${tenantId}/handover/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: devCookie, 'X-CSRF-Token': devCsrf },
      body: JSON.stringify({ notes: 'Pre-handover check' }),
    });
    assert.equal(failValRes.status, 409);

    await repository.executeTransaction('RESTORE_ORG', { requireAcidTransactions: true }, (s) => {
      for (const u of s.orgUnits) if (u.tenantId === tenantId) u.active = true;
    });
    const okValRes = await fetch(`${baseUrl}/api/v1/developer/institutions/${tenantId}/handover/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: devCookie, 'X-CSRF-Token': devCsrf },
      body: JSON.stringify({ notes: 'Recovered and re-validated' }),
    });
    assert.equal(okValRes.status, 200);

    // 6. Initiate handover -> HANDOVER_PENDING -> Chief Warden signs in and accepts -> ACTIVE_INSTITUTION
    const initRes = await fetch(`${baseUrl}/api/v1/developer/institutions/${tenantId}/handover/initiate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: devCookie, 'X-CSRF-Token': devCsrf },
      body: JSON.stringify({ notes: 'Handing over to IISc administration' }),
    });
    assert.equal(initRes.status, 200);

    const cwLoginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        institutionSlug: 'iisc',
        identifier: 'chief@iisc.ac.in',
        password: 'IiscChiefPassword123!',
      }),
    });
    assert.equal(cwLoginRes.status, 200);
    const cwCookie = extractCookie(cwLoginRes);
    const cwCsrf = ((await cwLoginRes.json()) as { auth: { csrfToken: string } }).auth.csrfToken;

    const acceptRes = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/handover/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cwCookie, 'X-CSRF-Token': cwCsrf },
      body: JSON.stringify({ notes: 'Accepted formal institutional ownership' }),
    });
    assert.equal(acceptRes.status, 200);
    const acceptJson = (await acceptRes.json()) as {
      handover: { toState: string; provisioningAuthorityRevoked: boolean };
    };
    assert.equal(acceptJson.handover.toState, 'ACTIVE_INSTITUTION');
    assert.equal(acceptJson.handover.provisioningAuthorityRevoked, true);

    // 7. POST-HANDOVER LOCK: Developer can NO LONGER mutate institutional config or read diagnostics without grant!
    const blockedPatch = await fetch(`${baseUrl}/api/v1/developer/institutions/${tenantId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: devCookie, 'X-CSRF-Token': devCsrf },
      body: JSON.stringify({ systemDisplayName: 'Unauthorized Silent Override' }),
    });
    assert.equal(blockedPatch.status, 403);

    const blockedDiag = await fetch(
      `${baseUrl}/api/v1/developer/institutions/${tenantId}/support-diagnostics`,
      { headers: { Cookie: devCookie } }
    );
    assert.equal(blockedDiag.status, 403);

    // 8. Time-Limited Support Access Grant: Request -> Approve -> Read Diagnostics -> Revoke -> Blocked again
    const reqGrantRes = await fetch(
      `${baseUrl}/api/v1/developer/institutions/${tenantId}/support-access/request`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: devCookie, 'X-CSRF-Token': devCsrf },
        body: JSON.stringify({
          purpose: 'Investigating allocation queue timeout diagnostics',
          scope: 'READ_DIAGNOSTICS',
          durationMinutes: 30,
        }),
      }
    );
    assert.equal(reqGrantRes.status, 201);
    const grantId = ((await reqGrantRes.json()) as { grant: { id: string } }).grant.id;

    const approveGrantRes = await fetch(
      `${baseUrl}/api/v1/institutions/${tenantId}/support-access/${grantId}/decide`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cwCookie, 'X-CSRF-Token': cwCsrf },
        body: JSON.stringify({ decision: 'APPROVED', durationMinutes: 30 }),
      }
    );
    assert.equal(approveGrantRes.status, 200);

    const okDiag = await fetch(
      `${baseUrl}/api/v1/developer/institutions/${tenantId}/support-diagnostics`,
      { headers: { Cookie: devCookie } }
    );
    assert.equal(okDiag.status, 200);

    const revokeGrantRes = await fetch(
      `${baseUrl}/api/v1/institutions/${tenantId}/support-access/${grantId}/decide`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cwCookie, 'X-CSRF-Token': cwCsrf },
        body: JSON.stringify({ decision: 'REVOKED' }),
      }
    );
    assert.equal(revokeGrantRes.status, 200);

    const revokedDiag = await fetch(
      `${baseUrl}/api/v1/developer/institutions/${tenantId}/support-diagnostics`,
      { headers: { Cookie: devCookie } }
    );
    assert.equal(revokedDiag.status, 403);

    // 9. Reopening provisioning requires explicit institutionalApprovalRef + reason
    const badReopen = await fetch(
      `${baseUrl}/api/v1/developer/institutions/${tenantId}/handover/reopen-provisioning`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: devCookie, 'X-CSRF-Token': devCsrf },
        body: JSON.stringify({ reason: 'short' }),
      }
    );
    assert.equal(badReopen.status, 400);

    const okReopen = await fetch(
      `${baseUrl}/api/v1/developer/institutions/${tenantId}/handover/reopen-provisioning`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: devCookie, 'X-CSRF-Token': devCsrf },
        body: JSON.stringify({
          institutionalApprovalRef: 'IISC-SENATE-2026-09',
          reason: 'Authorized migration to new campus module bundle',
        }),
      }
    );
    assert.equal(okReopen.status, 200);
  } finally {
    await repository.close();
    wss.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('15. Independent Ownership/Visibility/Sharing, Hidden-Resource Security, Assignment Revocation, Cross-Tenant Isolation & Active Occupant Deactivation Protection', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dormex-vis-share-'));
  const { httpServer, wss, repository, authService } = await createDormexServer({
    customDbPath: path.join(tmpDir, 'db.json'),
    customAuthPath: path.join(tmpDir, 'auth.json'),
    skipViteMiddleware: true,
  });

  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const { port } = httpServer.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const extractCookie = (res: Response): string => {
    const m = (res.headers.get('set-cookie') || '').match(/dormex_session=[^;]+/);
    return m ? m[0] : '';
  };

  try {
    // Claim developer & provision Tenant A and Tenant B
    const claimRes = await fetch(`${baseUrl}/api/v1/developer/auth/claim-owner`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Dev', email: 'dev@dormex.internal', password: 'DevPassword123!' }),
    });
    const devCookie = extractCookie(claimRes);
    const devCsrf = ((await claimRes.json()) as { auth: { csrfToken: string } }).auth.csrfToken;

    const provA = await fetch(`${baseUrl}/api/v1/developer/institutions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: devCookie, 'X-CSRF-Token': devCsrf },
      body: JSON.stringify({
        institutionName: 'Alpha University',
        slug: 'alpha',
        adminFullName: 'Alpha Chief',
        adminEmail: 'chief@alpha.edu',
        adminPassword: 'AlphaPassword123!',
      }),
    });
    const tenantAId = ((await provA.json()) as { institution: { tenantId: string } }).institution.tenantId;

    const provB = await fetch(`${baseUrl}/api/v1/developer/institutions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: devCookie, 'X-CSRF-Token': devCsrf },
      body: JSON.stringify({
        institutionName: 'Beta College',
        slug: 'beta',
        adminFullName: 'Beta Chief',
        adminEmail: 'chief@beta.edu',
        adminPassword: 'BetaPassword123!',
      }),
    });
    const tenantBId = ((await provB.json()) as { institution: { tenantId: string } }).institution.tenantId;

    // Seed real persistent buildings, warden, student, and an occupied seat inside Tenant A
    let b1Id = '';
    let b2Id = '';
    let wardenAId = '';
    await repository.executeTransaction('SEED_TENANT_A_RESOURCES', { requireAcidTransactions: true }, (s) => {
      const nowIso = new Date().toISOString();
      b1Id = 'bldg_alpha_main';
      b2Id = 'bldg_alpha_private';
      wardenAId = 'usr_warden_alpha';
      s.buildings.push(
        {
          id: b1Id,
          tenantId: tenantAId,
          code: 'AL-1',
          name: 'Alpha Main Hall',
          campusName: 'North Campus',
          genderPolicy: 'COED',
          lifecycleState: 'ACTIVE',
          proposedByUserId: 'seed',
          approvedByUserId: 'seed',
          decisionReason: null,
          assignedWardenId: wardenAId,
          assignedDeputyWardenId: null,
          totalFloors: 1,
          totalRooms: 1,
          totalPhysicalSeats: 2,
          occupiedSeats: 1,
          floorPlanSvgType: 'LINEAR_CORRIDOR',
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        {
          id: b2Id,
          tenantId: tenantAId,
          code: 'AL-SEC',
          name: 'Alpha Administrative Annex',
          campusName: 'North Campus',
          genderPolicy: 'COED',
          lifecycleState: 'ACTIVE',
          proposedByUserId: 'seed',
          approvedByUserId: 'seed',
          decisionReason: null,
          assignedWardenId: null,
          assignedDeputyWardenId: null,
          totalFloors: 1,
          totalRooms: 1,
          totalPhysicalSeats: 2,
          occupiedSeats: 0,
          floorPlanSvgType: 'LINEAR_CORRIDOR',
          createdAt: nowIso,
          updatedAt: nowIso,
        }
      );
      s.seats.push({
        id: 'seat_alpha_1',
        tenantId: tenantAId,
        buildingId: b1Id,
        floorId: 'fl_alpha_1',
        roomId: 'rm_alpha_1',
        roomNumber: '101',
        seatLabel: 'A',
        status: 'OCCUPIED',
        occupiedByStudentId: 'stu_alpha_1',
        allocationId: 'alloc_alpha_1',
        features: [],
      });
      s.users.push(
        {
          id: wardenAId,
          tenantId: tenantAId,
          name: 'Alpha Warden',
          email: 'warden@alpha.edu',
          internalRoleId: 'role_warden',
          canonicalRole: 'WARDEN',
          assignedBuildingId: b1Id,
          supervisingWardenId: null,
          studentId: null,
          active: true,
          appointedBy: 'chief',
          appointedAt: nowIso,
          sessionVersion: 1,
        },
        {
          id: 'usr_stu_alpha_1',
          tenantId: tenantAId,
          name: 'Asha Student',
          email: 'asha@alpha.edu',
          registrationNumber: 'AL2026001',
          internalRoleId: 'role_student',
          canonicalRole: 'STUDENT',
          assignedBuildingId: null,
          supervisingWardenId: null,
          studentId: 'stu_alpha_1',
          active: true,
          appointedBy: null,
          appointedAt: nowIso,
          sessionVersion: 1,
        }
      );
      s.students.push({
        id: 'stu_alpha_1',
        tenantId: tenantAId,
        userId: 'usr_stu_alpha_1',
        registrationNumber: 'AL2026001',
        fullName: 'Asha Student',
        email: 'asha@alpha.edu',
        department: 'CSE',
        academicYear: 2,
        gender: 'FEMALE',
        cgpa: 9.1,
        distanceKm: 120,
        quotaCategory: 'GENERAL',
        assignedPriorityRank: null,
        applicationStatus: 'APPROVED',
        documentsVerified: true,
        isEligibleForAllocation: true,
        eligibilityNotes: '',
        preferredPool: 'GENERAL',
        wishlistRoomNumbers: [],
        invitedRoommateStudentId: null,
        allocatedSeatId: 'seat_alpha_1',
        allocatedRoomId: 'rm_alpha_1',
        allocatedBuildingId: b1Id,
        allocationConfirmedAt: nowIso,
        feeTotalAmount: 1000,
        feePaidAmount: 1000,
        feeCleared: true,
        keyStatus: 'RECEIVED',
        checkInCompleted: true,
        clearanceStatus: 'NONE',
        clearanceCertificateId: null,
        documents: [],
        accommodationHistory: [],
      });
    });

    authService.provisionOrRotateEvaluationCredential(repository.getStateSnapshot(), wardenAId, 'WardenPass123!');
    authService.provisionOrRotateEvaluationCredential(repository.getStateSnapshot(), 'usr_stu_alpha_1', 'StudentPass123!');

    const login = async (slug: string, identifier: string, password: string) => {
      const r = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ institutionSlug: slug, identifier, password }),
      });
      assert.equal(r.status, 200);
      const cookie = extractCookie(r);
      const csrf = ((await r.json()) as { auth: { csrfToken: string } }).auth.csrfToken;
      return { cookie, csrf };
    };

    const chiefA = await login('alpha', 'chief@alpha.edu', 'AlphaPassword123!');
    const wardenA = await login('alpha', 'warden@alpha.edu', 'WardenPass123!');
    const studentA = await login('alpha', 'asha@alpha.edu', 'StudentPass123!');
    const chiefB = await login('beta', 'chief@beta.edu', 'BetaPassword123!');

    // 1. Configure B2 as PRIVATE_ADMINISTRATIVE + staff-only
    const setGovRes = await fetch(
      `${baseUrl}/api/v1/institutions/${tenantAId}/resources/BUILDING/${b2Id}/governance`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: chiefA.cookie, 'X-CSRF-Token': chiefA.csrf },
        body: JSON.stringify({
          visibility: { policy: 'PRIVATE_ADMINISTRATIVE', discoverableInPublicCatalog: false },
          access: { restrictedToStaffOnly: true },
          reservation: { reserved: true, eligibleCategories: ['FACULTY_VISITING'] },
        }),
      }
    );
    assert.equal(setGovRes.status, 200);

    // 2. Hidden-resource security: Student & unassigned Warden knowing exact B2 ID get 403
    const stuHiddenRes = await fetch(
      `${baseUrl}/api/v1/institutions/${tenantAId}/resources/BUILDING/${b2Id}/governance`,
      { headers: { Cookie: studentA.cookie } }
    );
    assert.equal(stuHiddenRes.status, 403);

    const wardenHiddenBefore = await fetch(
      `${baseUrl}/api/v1/institutions/${tenantAId}/resources/BUILDING/${b2Id}/governance`,
      { headers: { Cookie: wardenA.cookie } }
    );
    assert.equal(wardenHiddenBefore.status, 403);

    // 3. Controlled Resource Assignment & Immediate Revocation
    const asgnRes = await fetch(`${baseUrl}/api/v1/institutions/${tenantAId}/assignments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chiefA.cookie, 'X-CSRF-Token': chiefA.csrf },
      body: JSON.stringify({
        resourceType: 'BUILDING',
        resourceId: b2Id,
        receivingEntityType: 'USER',
        receivingEntityId: wardenAId,
        receivingEntityName: 'Alpha Warden',
      }),
    });
    assert.equal(asgnRes.status, 201);
    const asgnId = ((await asgnRes.json()) as { assignment: { id: string } }).assignment.id;

    const wardenAllowed = await fetch(
      `${baseUrl}/api/v1/institutions/${tenantAId}/resources/BUILDING/${b2Id}/governance`,
      { headers: { Cookie: wardenA.cookie } }
    );
    assert.equal(wardenAllowed.status, 200);

    const revAsgnRes = await fetch(
      `${baseUrl}/api/v1/institutions/${tenantAId}/assignments/${asgnId}/revoke`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: chiefA.cookie, 'X-CSRF-Token': chiefA.csrf },
        body: JSON.stringify({ reason: 'Completed inspection' }),
      }
    );
    assert.equal(revAsgnRes.status, 200);

    const wardenBlockedAfterRevoke = await fetch(
      `${baseUrl}/api/v1/institutions/${tenantAId}/resources/BUILDING/${b2Id}/governance`,
      { headers: { Cookie: wardenA.cookie } }
    );
    assert.equal(wardenBlockedAfterRevoke.status, 403);

    // 4. Cross-Tenant Isolation & Inter-Institutional Sharing Boundary
    const betaBeforeShare = await fetch(
      `${baseUrl}/api/v1/institutions/${tenantBId}/resources/BUILDING/${b1Id}/governance`,
      { headers: { Cookie: chiefB.cookie } }
    );
    assert.equal(betaBeforeShare.status, 403);

    const shareRes = await fetch(`${baseUrl}/api/v1/institutions/${tenantAId}/sharing-agreements`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chiefA.cookie, 'X-CSRF-Token': chiefA.csrf },
      body: JSON.stringify({
        receivingTenantId: tenantBId,
        resourceType: 'BUILDING',
        resourceId: b1Id,
        agreementTitle: 'Joint Summer Exchange Hall',
        purpose: 'Shared summer accommodation for exchange scholars',
        allowedOperations: ['VIEW'],
        activateImmediately: true,
      }),
    });
    assert.equal(shareRes.status, 201);
    const agreementId = ((await shareRes.json()) as { agreement: { id: string } }).agreement.id;

    // Beta can now access shared B1, but STILL gets 403 on unshared B2!
    const betaOnSharedB1 = await fetch(
      `${baseUrl}/api/v1/institutions/${tenantBId}/resources/BUILDING/${b1Id}/governance`,
      { headers: { Cookie: chiefB.cookie } }
    );
    assert.equal(betaOnSharedB1.status, 200);

    const betaOnUnsharedB2 = await fetch(
      `${baseUrl}/api/v1/institutions/${tenantBId}/resources/BUILDING/${b2Id}/governance`,
      { headers: { Cookie: chiefB.cookie } }
    );
    assert.equal(betaOnUnsharedB2.status, 403);

    // Revoke sharing agreement -> Beta immediately loses access to B1
    const revokeShareRes = await fetch(
      `${baseUrl}/api/v1/institutions/${tenantAId}/sharing-agreements/${agreementId}/revoke`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: chiefA.cookie, 'X-CSRF-Token': chiefA.csrf },
        body: JSON.stringify({ reason: 'Exchange semester concluded' }),
      }
    );
    assert.equal(revokeShareRes.status, 200);

    const betaAfterRevoke = await fetch(
      `${baseUrl}/api/v1/institutions/${tenantBId}/resources/BUILDING/${b1Id}/governance`,
      { headers: { Cookie: chiefB.cookie } }
    );
    assert.equal(betaAfterRevoke.status, 403);

    // 5. Resource Deactivation with Active Occupants MUST be blocked (409), unoccupied succeeds (200)
    const deactivateOccupied = await fetch(
      `${baseUrl}/api/v1/institutions/${tenantAId}/buildings/${b1Id}/lifecycle`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: chiefA.cookie, 'X-CSRF-Token': chiefA.csrf },
        body: JSON.stringify({ targetState: 'INACTIVE', reason: 'Attempt while occupied' }),
      }
    );
    assert.equal(deactivateOccupied.status, 409);

    const deactivateEmpty = await fetch(
      `${baseUrl}/api/v1/institutions/${tenantAId}/buildings/${b2Id}/lifecycle`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: chiefA.cookie, 'X-CSRF-Token': chiefA.csrf },
        body: JSON.stringify({ targetState: 'INACTIVE', reason: 'Planned renovation' }),
      }
    );
    assert.equal(deactivateEmpty.status, 200);
  } finally {
    await repository.close();
    wss.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('16. Allowlisted Filtering, Zero Aggregate Leakage, Policy Inheritance & Overrides, Concurrency Conflicts, Temporary Delegations & Audit Integrity', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dormex-pol-filter-'));
  const { httpServer, wss, repository, authService } = await createDormexServer({
    customDbPath: path.join(tmpDir, 'db.json'),
    customAuthPath: path.join(tmpDir, 'auth.json'),
    skipViteMiddleware: true,
  });

  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const { port } = httpServer.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const extractCookie = (res: Response): string => {
    const m = (res.headers.get('set-cookie') || '').match(/dormex_session=[^;]+/);
    return m ? m[0] : '';
  };

  try {
    const claimRes = await fetch(`${baseUrl}/api/v1/developer/auth/claim-owner`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Dev', email: 'dev@dormex.internal', password: 'DevPassword123!' }),
    });
    const devCookie = extractCookie(claimRes);
    const devCsrf = ((await claimRes.json()) as { auth: { csrfToken: string } }).auth.csrfToken;

    const provRes = await fetch(`${baseUrl}/api/v1/developer/institutions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: devCookie, 'X-CSRF-Token': devCsrf },
      body: JSON.stringify({
        institutionName: 'Gamma Institute',
        slug: 'gamma',
        adminFullName: 'Gamma Chief',
        adminEmail: 'chief@gamma.edu',
        adminPassword: 'GammaPassword123!',
      }),
    });
    const tenantId = ((await provRes.json()) as { institution: { tenantId: string } }).institution.tenantId;

    const bOpen = 'bldg_gamma_open';
    const bHidden = 'bldg_gamma_hidden';
    const wardenId = 'usr_gamma_warden';
    const deputyId = 'usr_gamma_deputy';
    const studentUserId = 'usr_gamma_student';

    await repository.executeTransaction('SEED_GAMMA', { requireAcidTransactions: true }, (s) => {
      const nowIso = new Date().toISOString();
      s.buildings.push(
        {
          id: bOpen,
          tenantId,
          code: 'GM-1',
          name: 'Gamma Open Hall',
          campusName: 'West Campus',
          genderPolicy: 'COED',
          lifecycleState: 'ACTIVE',
          proposedByUserId: 'seed',
          approvedByUserId: 'seed',
          decisionReason: null,
          assignedWardenId: wardenId,
          assignedDeputyWardenId: deputyId,
          totalFloors: 2,
          totalRooms: 4,
          totalPhysicalSeats: 8,
          occupiedSeats: 2,
          floorPlanSvgType: 'LINEAR_CORRIDOR',
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        {
          id: bHidden,
          tenantId,
          code: 'GM-PRIV',
          name: 'Gamma Private Wing',
          campusName: 'West Campus',
          genderPolicy: 'COED',
          lifecycleState: 'ACTIVE',
          proposedByUserId: 'seed',
          approvedByUserId: 'seed',
          decisionReason: null,
          assignedWardenId: null,
          assignedDeputyWardenId: null,
          totalFloors: 1,
          totalRooms: 2,
          totalPhysicalSeats: 4,
          occupiedSeats: 0,
          floorPlanSvgType: 'LINEAR_CORRIDOR',
          createdAt: nowIso,
          updatedAt: nowIso,
        }
      );
      s.users.push(
        {
          id: wardenId,
          tenantId,
          name: 'Gamma Warden',
          email: 'warden@gamma.edu',
          internalRoleId: 'role_warden',
          canonicalRole: 'WARDEN',
          assignedBuildingId: bOpen,
          supervisingWardenId: null,
          studentId: null,
          active: true,
          appointedBy: 'chief',
          appointedAt: nowIso,
          sessionVersion: 1,
        },
        {
          id: deputyId,
          tenantId,
          name: 'Gamma Deputy',
          email: 'deputy@gamma.edu',
          internalRoleId: 'role_deputy_warden',
          canonicalRole: 'DEPUTY_WARDEN',
          assignedBuildingId: bOpen,
          supervisingWardenId: wardenId,
          studentId: null,
          active: true,
          appointedBy: wardenId,
          appointedAt: nowIso,
          sessionVersion: 1,
        },
        {
          id: studentUserId,
          tenantId,
          name: 'Gamma Student',
          email: 'student@gamma.edu',
          internalRoleId: 'role_student',
          canonicalRole: 'STUDENT',
          assignedBuildingId: null,
          supervisingWardenId: null,
          studentId: 'stu_gamma_1',
          active: true,
          appointedBy: null,
          appointedAt: nowIso,
          sessionVersion: 1,
        }
      );
    });
    authService.provisionOrRotateEvaluationCredential(repository.getStateSnapshot(), wardenId, 'WardenPass123!');
    authService.provisionOrRotateEvaluationCredential(repository.getStateSnapshot(), deputyId, 'DeputyPass123!');
    authService.provisionOrRotateEvaluationCredential(repository.getStateSnapshot(), studentUserId, 'StudentPass123!');

    const login = async (identifier: string, password: string) => {
      const r = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ institutionSlug: 'gamma', identifier, password }),
      });
      assert.equal(r.status, 200);
      const cookie = extractCookie(r);
      const csrf = ((await r.json()) as { auth: { csrfToken: string } }).auth.csrfToken;
      return { cookie, csrf };
    };

    const chief = await login('chief@gamma.edu', 'GammaPassword123!');
    const warden = await login('warden@gamma.edu', 'WardenPass123!');
    const deputy = await login('deputy@gamma.edu', 'DeputyPass123!');
    const student = await login('student@gamma.edu', 'StudentPass123!');

    // Hide bHidden as PRIVATE_ADMINISTRATIVE
    const hideRes = await fetch(
      `${baseUrl}/api/v1/institutions/${tenantId}/resources/BUILDING/${bHidden}/governance`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: chief.cookie, 'X-CSRF-Token': chief.csrf },
        body: JSON.stringify({ visibility: { policy: 'PRIVATE_ADMINISTRATIVE' } }),
      }
    );
    assert.equal(hideRes.status, 200);

    // 1. Concurrent modification conflict check (stale expectedVersion -> 409)
    const conflictRes = await fetch(
      `${baseUrl}/api/v1/institutions/${tenantId}/resources/BUILDING/${bHidden}/governance`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: chief.cookie, 'X-CSRF-Token': chief.csrf },
        body: JSON.stringify({ expectedVersion: 99, availability: { state: 'MAINTENANCE' } }),
      }
    );
    assert.equal(conflictRes.status, 409);

    // 2. Allowlisted Filter Engine, Named View & ZERO Aggregate-Data Leakage
    const badFieldRes = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chief.cookie, 'X-CSRF-Token': chief.csrf },
      body: JSON.stringify({
        entityType: 'BUILDINGS',
        rootGroup: {
          kind: 'group',
          combinator: 'AND',
          conditions: [{ kind: 'condition', field: '$where', operator: 'eq', value: '1==1' }],
        },
      }),
    });
    assert.equal(badFieldRes.status, 400);

    const sharedViewQuery = {
      entityType: 'BUILDINGS',
      rootGroup: {
        kind: 'group',
        combinator: 'AND',
        conditions: [{ kind: 'condition', field: 'campusName', operator: 'eq', value: 'West Campus' }],
      },
      groupBy: 'campusName',
    };
    const saveViewRes = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/views`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chief.cookie, 'X-CSRF-Token': chief.csrf },
      body: JSON.stringify({
        name: 'West Campus Halls',
        scope: 'INSTITUTION_SHARED',
        query: sharedViewQuery,
      }),
    });
    assert.equal(saveViewRes.status, 201);

    // Chief sees 2 buildings; Student running same shared view sees ONLY 1 (aggregate count = 1, zero leakage of bHidden!)
    const chiefQueryRes = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chief.cookie, 'X-CSRF-Token': chief.csrf },
      body: JSON.stringify(sharedViewQuery),
    });
    assert.equal(chiefQueryRes.status, 200);
    const chiefQueryJson = (await chiefQueryRes.json()) as {
      result: { totalAuthorizedMatches: number; groups: Array<{ key: string; count: number }> };
    };
    assert.equal(chiefQueryJson.result.totalAuthorizedMatches, 2);
    assert.equal(chiefQueryJson.result.groups[0].count, 2);

    const stuQueryRes = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: student.cookie, 'X-CSRF-Token': student.csrf },
      body: JSON.stringify(sharedViewQuery),
    });
    assert.equal(stuQueryRes.status, 200);
    const stuQueryJson = (await stuQueryRes.json()) as {
      result: { totalAuthorizedMatches: number; groups: Array<{ key: string; count: number }> };
    };
    assert.equal(stuQueryJson.result.totalAuthorizedMatches, 1);
    assert.equal(stuQueryJson.result.groups[0].count, 1);

    // 3. Hierarchical Policy Inheritance, Child Override & Immutable Security Invariant Protection
    const badInvariantRes = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/policies`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: chief.cookie, 'X-CSRF-Token': chief.csrf },
      body: JSON.stringify({
        scopeLevel: 'INSTITUTION',
        targetId: tenantId,
        policyKey: 'security.enforceTenantIsolation',
        value: false,
      }),
    });
    assert.equal(badInvariantRes.status, 403);

    const setParentPol = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/policies`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: chief.cookie, 'X-CSRF-Token': chief.csrf },
      body: JSON.stringify({
        scopeLevel: 'INSTITUTION',
        targetId: tenantId,
        policyKey: 'residence.quietHoursStart',
        value: '22:00',
        overridable: true,
      }),
    });
    assert.equal(setParentPol.status, 200);

    const setLockedParentPol = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/policies`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: chief.cookie, 'X-CSRF-Token': chief.csrf },
      body: JSON.stringify({
        scopeLevel: 'INSTITUTION',
        targetId: tenantId,
        policyKey: 'residence.visitorCurfew',
        value: '20:00',
        overridable: false,
      }),
    });
    assert.equal(setLockedParentPol.status, 200);

    // Locked parent policy cannot be overridden at BUILDING level
    const blockedOverride = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/policies`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: warden.cookie, 'X-CSRF-Token': warden.csrf },
      body: JSON.stringify({
        scopeLevel: 'BUILDING',
        targetId: bOpen,
        policyKey: 'residence.visitorCurfew',
        value: '23:00',
      }),
    });
    assert.equal(blockedOverride.status, 403);

    // Authorized child override on overridable policy succeeds and resolves properly
    const okOverride = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/policies`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: warden.cookie, 'X-CSRF-Token': warden.csrf },
      body: JSON.stringify({
        scopeLevel: 'BUILDING',
        targetId: bOpen,
        policyKey: 'residence.quietHoursStart',
        value: '23:00',
      }),
    });
    assert.equal(okOverride.status, 200);

    const resolveRes = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/policies/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chief.cookie, 'X-CSRF-Token': chief.csrf },
      body: JSON.stringify({ chain: [{ scopeLevel: 'BUILDING', targetId: bOpen }] }),
    });
    assert.equal(resolveRes.status, 200);
    const resolveJson = (await resolveRes.json()) as {
      effectivePolicies: Array<{ policyKey: string; effectiveValue: unknown; overridden: boolean }>;
    };
    const quietPol = resolveJson.effectivePolicies.find((p) => p.policyKey === 'residence.quietHoursStart');
    assert.equal(quietPol?.effectiveValue, '23:00');
    assert.equal(quietPol?.overridden, true);

    // 4. Temporary Delegation: Subset Bound, Circular Block, Active Grant & Immediate Revocation
    const escalateDel = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/delegations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: warden.cookie, 'X-CSRF-Token': warden.csrf },
      body: JSON.stringify({
        delegateUserId: deputyId,
        grantedPermissions: ['tenant:configure_branding'],
        scopeType: 'BUILDING',
        scopeTargetId: bOpen,
        reason: 'Attempted escalation',
        effectiveEnd: new Date(Date.now() + 3600_000).toISOString(),
      }),
    });
    assert.equal(escalateDel.status, 403);

    const okDel = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/delegations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: warden.cookie, 'X-CSRF-Token': warden.csrf },
      body: JSON.stringify({
        delegateUserId: deputyId,
        grantedPermissions: ['room_change:approve'],
        scopeType: 'BUILDING',
        scopeTargetId: bOpen,
        reason: 'Warden conference travel coverage',
        effectiveEnd: new Date(Date.now() + 3600_000).toISOString(),
      }),
    });
    assert.equal(okDel.status, 201);
    const delId = ((await okDel.json()) as { delegation: { id: string } }).delegation.id;

    // Deputy session immediately reflects delegated permission
    const depCtx1 = await fetch(`${baseUrl}/api/v1/app/session-context`, {
      headers: { Cookie: deputy.cookie },
    });
    const depCtx1Json = (await depCtx1.json()) as { context: { permissions: string[] } };
    assert.ok(depCtx1Json.context.permissions.includes('room_change:approve'));

    // Circular delegation (Deputy -> Warden) rejected with 409
    const circDel = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/delegations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: deputy.cookie, 'X-CSRF-Token': deputy.csrf },
      body: JSON.stringify({
        delegateUserId: wardenId,
        grantedPermissions: ['deputy:act'],
        scopeType: 'BUILDING',
        scopeTargetId: bOpen,
        reason: 'Circular loop',
        effectiveEnd: new Date(Date.now() + 3600_000).toISOString(),
      }),
    });
    assert.equal(circDel.status, 409);

    // Revoke delegation -> Deputy loses delegated permission immediately
    const revDel = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/delegations/${delId}/revoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: warden.cookie, 'X-CSRF-Token': warden.csrf },
      body: JSON.stringify({ reason: 'Warden returned' }),
    });
    assert.equal(revDel.status, 200);

    const depCtx2 = await fetch(`${baseUrl}/api/v1/app/session-context`, {
      headers: { Cookie: deputy.cookie },
    });
    const depCtx2Json = (await depCtx2.json()) as { context: { permissions: string[] } };
    assert.equal(depCtx2Json.context.permissions.includes('room_change:approve'), false);

    // 5. Separated Notifications & Persistent Audit Attribution
    const devNotifRes = await fetch(`${baseUrl}/api/v1/developer/notifications`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: devCookie, 'X-CSRF-Token': devCsrf },
      body: JSON.stringify({
        tenantId,
        title: 'Scheduled Platform Maintenance',
        message: 'Database index maintenance window Sunday 02:00 UTC.',
      }),
    });
    assert.equal(devNotifRes.status, 201);

    const instNotifRes = await fetch(
      `${baseUrl}/api/v1/institutions/${tenantId}/notifications/operational`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: chief.cookie, 'X-CSRF-Token': chief.csrf },
        body: JSON.stringify({
          recipientRole: 'ALL',
          title: 'Hostel Mess Timings Updated',
          message: 'Dinner service begins at 19:30 starting Monday.',
        }),
      }
    );
    assert.equal(instNotifRes.status, 201);

    const auditSnapshot = repository.getStateSnapshot().auditTrail;
    assert.ok(
      auditSnapshot.some(
        (e) =>
          (e.action === 'TEMPORARY_DELEGATION_CREATED' || e.action === 'TEMPORARY_DELEGATION_GRANTED') &&
          e.actingAuthority === 'INSTITUTIONAL_STAFF'
      )
    );
    assert.ok(auditSnapshot.some((e) => e.action === 'PLATFORM_NOTIFICATION_SENT' && e.actingAuthority === 'PLATFORM_DEVELOPER'));
  } finally {
    await repository.close();
    wss.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('17. Configurable Multi-Institution Allocation Policy Engine: Lifecycle, Conflicts, Invariants, Zero-Mutation Simulation, Distinct Execution & Allocation Preservation', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dormex-policy-alloc-'));
  const { httpServer, wss, repository, authService } = await createDormexServer({
    customDbPath: path.join(tmpDir, 'db.json'),
    customAuthPath: path.join(tmpDir, 'auth.json'),
    skipViteMiddleware: true,
  });

  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const { port } = httpServer.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const extractCookie = (res: Response): string => {
    const m = (res.headers.get('set-cookie') || '').match(/dormex_session=[^;]+/);
    return m ? m[0] : '';
  };

  try {
    // 1. Claim developer and provision Institution A (Alpha) & Institution B (Beta)
    const claimRes = await fetch(`${baseUrl}/api/v1/developer/auth/claim-owner`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Platform Dev', email: 'dev@dormex.internal', password: 'DevPassword123!' }),
    });
    assert.equal(claimRes.status, 201);
    const devCookie = extractCookie(claimRes);
    const devCsrf = ((await claimRes.json()) as { auth: { csrfToken: string } }).auth.csrfToken;

    const provA = await fetch(`${baseUrl}/api/v1/developer/institutions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: devCookie, 'X-CSRF-Token': devCsrf },
      body: JSON.stringify({
        institutionName: 'Orion Institute',
        slug: 'orion',
        adminFullName: 'Orion Chief',
        adminEmail: 'chief@orion.edu',
        adminPassword: 'OrionPassword123!',
      }),
    });
    assert.equal(provA.status, 201);
    const tenantAId = ((await provA.json()) as { institution: { tenantId: string } }).institution.tenantId;

    const provB = await fetch(`${baseUrl}/api/v1/developer/institutions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: devCookie, 'X-CSRF-Token': devCsrf },
      body: JSON.stringify({
        institutionName: 'Vega University',
        slug: 'vega',
        adminFullName: 'Vega Chief',
        adminEmail: 'chief@vega.edu',
        adminPassword: 'VegaPassword123!',
      }),
    });
    assert.equal(provB.status, 201);
    const tenantBId = ((await provB.json()) as { institution: { tenantId: string } }).institution.tenantId;

    // Seed real seats (1 already occupied by stu_seated + 3 available) and a student account in Tenant A
    const existingSeatId = 'seat_orion_occupied_1';
    await repository.executeTransaction('SEED_POLICY_TEST_BEDS', { requireAcidTransactions: true }, (s) => {
      const nowIso = new Date().toISOString();
      s.seats.push(
        {
          id: existingSeatId,
          tenantId: tenantAId,
          buildingId: 'bldg_orion_1',
          floorId: 'fl_orion_1',
          roomId: 'rm_orion_1',
          roomNumber: '101',
          seatLabel: 'A',
          status: 'OCCUPIED',
          occupiedByStudentId: 'stu_seated',
          allocationId: 'alloc_existing_1',
          features: [],
        },
        {
          id: 'seat_orion_avail_1',
          tenantId: tenantAId,
          buildingId: 'bldg_orion_1',
          floorId: 'fl_orion_1',
          roomId: 'rm_orion_1',
          roomNumber: '101',
          seatLabel: 'B',
          status: 'AVAILABLE',
          occupiedByStudentId: null,
          allocationId: null,
          features: [],
        },
        {
          id: 'seat_orion_avail_2',
          tenantId: tenantAId,
          buildingId: 'bldg_orion_1',
          floorId: 'fl_orion_1',
          roomId: 'rm_orion_2',
          roomNumber: '102',
          seatLabel: 'A',
          status: 'AVAILABLE',
          occupiedByStudentId: null,
          allocationId: null,
          features: [],
        },
        {
          id: 'seat_orion_avail_3',
          tenantId: tenantAId,
          buildingId: 'bldg_orion_1',
          floorId: 'fl_orion_1',
          roomId: 'rm_orion_2',
          roomNumber: '102',
          seatLabel: 'B',
          status: 'AVAILABLE',
          occupiedByStudentId: null,
          allocationId: null,
          features: [],
        }
      );
      s.users.push({
        id: 'usr_orion_student',
        tenantId: tenantAId,
        name: 'Student Orion',
        email: 'student@orion.edu',
        registrationNumber: 'OR2026001',
        internalRoleId: 'role_student',
        canonicalRole: 'STUDENT',
        assignedBuildingId: null,
        supervisingWardenId: null,
        studentId: 'stu_seated',
        active: true,
        appointedBy: null,
        appointedAt: nowIso,
        sessionVersion: 1,
      });
    });
    authService.provisionOrRotateEvaluationCredential(repository.getStateSnapshot(), 'usr_orion_student', 'StudentPass123!');

    const login = async (slug: string, identifier: string, password: string) => {
      const r = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ institutionSlug: slug, identifier, password }),
      });
      assert.equal(r.status, 200);
      return {
        cookie: extractCookie(r),
        csrf: ((await r.json()) as { auth: { csrfToken: string } }).auth.csrfToken,
      };
    };

    const chiefA = await login('orion', 'chief@orion.edu', 'OrionPassword123!');
    const studentA = await login('orion', 'student@orion.edu', 'StudentPass123!');
    const chiefB = await login('vega', 'chief@vega.edu', 'VegaPassword123!');

    // Shared test cohort applied identically to both institutions
    const sharedApplicants = [
      {
        studentId: 'stu_distance',
        studentName: 'Far Distance Scholar',
        academicYear: 1,
        gender: 'FEMALE',
        documentsVerified: true,
        feeCleared: true,
        meritScore: 95,
        distanceKm: 1600,
        priorityCategoryCodes: [],
        submittedAt: '2026-07-01T09:00:00.000Z',
      },
      {
        studentId: 'stu_senior',
        studentName: 'Senior Academic Applicant',
        academicYear: 4,
        gender: 'MALE',
        documentsVerified: true,
        feeCleared: true,
        meritScore: 78,
        distanceKm: 40,
        priorityCategoryCodes: [],
        submittedAt: '2026-07-01T09:05:00.000Z',
      },
      {
        studentId: 'stu_priority',
        studentName: 'PWD Priority Applicant',
        academicYear: 2,
        gender: 'FEMALE',
        documentsVerified: true,
        feeCleared: true,
        meritScore: 72,
        distanceKm: 120,
        priorityCategoryCodes: ['PWD'],
        submittedAt: '2026-07-01T09:10:00.000Z',
      },
      {
        studentId: 'stu_seated',
        studentName: 'Already Seated Student',
        academicYear: 3,
        gender: 'FEMALE',
        documentsVerified: true,
        feeCleared: true,
        meritScore: 99,
        distanceKm: 1900,
        priorityCategoryCodes: ['PWD'],
        submittedAt: '2026-07-01T08:00:00.000Z',
      },
    ];

    const weightedConfigA = {
      strategy: 'WEIGHTED_SCORING',
      eligibility: {
        minAcademicYear: 1,
        maxAcademicYear: 5,
        requireVerifiedDocuments: true,
        requireFeeClearance: true,
        maxActiveBlockingPenalties: 0,
      },
      priorityCategories: [{ code: 'PWD', label: 'Accessibility Priority', rankOrder: 1, weightBonus: 10, quotaSeats: 1 }],
      scoringWeights: {
        academicYearWeight: 2,
        distanceKmWeight: 10,
        meritScoreWeight: 2,
        priorityCategoryWeight: 1,
        seniorYearPreferenceBonus: 0,
      },
      tieBreakChain: ['EARLIEST_SUBMISSION', 'HIGHER_MERIT_SCORE'],
      capacitySplit: { maxCycleAdmissions: 2, reservedCapacityPercent: 50, generalCapacityPercent: 50 },
    };

    const lexicographicConfigB = {
      strategy: 'LEXICOGRAPHIC',
      eligibility: {
        minAcademicYear: 1,
        maxAcademicYear: 5,
        requireVerifiedDocuments: true,
        requireFeeClearance: true,
        maxActiveBlockingPenalties: 0,
      },
      priorityCategories: [{ code: 'PWD', label: 'Accessibility Priority', rankOrder: 1, weightBonus: 20, quotaSeats: 1 }],
      scoringWeights: {
        academicYearWeight: 1,
        distanceKmWeight: 1,
        meritScoreWeight: 1,
        priorityCategoryWeight: 1,
        seniorYearPreferenceBonus: 0,
      },
      lexicographicOrder: ['PRIORITY_CATEGORY', 'ACADEMIC_YEAR', 'MERIT_SCORE'],
      tieBreakChain: ['EARLIEST_SUBMISSION'],
      capacitySplit: { maxCycleAdmissions: 2, reservedCapacityPercent: 50, generalCapacityPercent: 50 },
    };

    // 2. Unauthorized mutations blocked (403): Student, Cross-Tenant Admin, and Platform Developer
    const stuCreate = await fetch(`${baseUrl}/api/v1/institutions/${tenantAId}/policies/versions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: studentA.cookie, 'X-CSRF-Token': studentA.csrf },
      body: JSON.stringify({ domain: 'ALLOCATION_PRIORITY', title: 'Illegal', config: weightedConfigA }),
    });
    assert.equal(stuCreate.status, 403);

    const crossTenantCreate = await fetch(`${baseUrl}/api/v1/institutions/${tenantAId}/policies/versions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chiefB.cookie, 'X-CSRF-Token': chiefB.csrf },
      body: JSON.stringify({ domain: 'ALLOCATION_PRIORITY', title: 'Cross Tenant', config: weightedConfigA }),
    });
    assert.equal(crossTenantCreate.status, 403);

    const devBlockedCreate = await fetch(`${baseUrl}/api/v1/institutions/${tenantAId}/policies/versions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: devCookie, 'X-CSRF-Token': devCsrf },
      body: JSON.stringify({ domain: 'ALLOCATION_PRIORITY', title: 'Dev Override', config: weightedConfigA }),
    });
    assert.equal(devBlockedCreate.status, 403);

    // 3. Developer-enforced security invariant violation & invalid capacity split blocked (409 on submit)
    const badDraftRes = await fetch(`${baseUrl}/api/v1/institutions/${tenantAId}/policies/versions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chiefA.cookie, 'X-CSRF-Token': chiefA.csrf },
      body: JSON.stringify({
        domain: 'ALLOCATION_PRIORITY',
        policyFamilyKey: 'alloc_bad',
        title: 'Forbidden Invariant Policy',
        config: {
          ...weightedConfigA,
          bypassTenantIsolation: true,
          capacitySplit: { maxCycleAdmissions: 10, reservedCapacityPercent: 70, generalCapacityPercent: 60 },
        },
      }),
    });
    assert.equal(badDraftRes.status, 201);
    const badPolicyId = ((await badDraftRes.json()) as { policy: { id: string } }).policy.id;

    const badValRes = await fetch(`${baseUrl}/api/v1/institutions/${tenantAId}/policies/versions/${badPolicyId}/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chiefA.cookie, 'X-CSRF-Token': chiefA.csrf },
    });
    assert.equal(badValRes.status, 200);
    const badValJson = (await badValRes.json()) as { policy: { validationPassed: boolean; conflicts: Array<{ code: string }> } };
    assert.equal(badValJson.policy.validationPassed, false);
    assert.ok(badValJson.policy.conflicts.some((c) => c.code === 'PLATFORM_SECURITY_INVARIANT_VIOLATION'));
    assert.ok(badValJson.policy.conflicts.some((c) => c.code === 'CAPACITY_SPLIT_EXCEEDS_100'));

    const badSubmitRes = await fetch(`${baseUrl}/api/v1/institutions/${tenantAId}/policies/versions/${badPolicyId}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chiefA.cookie, 'X-CSRF-Token': chiefA.csrf },
    });
    assert.equal(badSubmitRes.status, 409);

    // 4. Full lifecycle for Institution A (Weighted Scoring v1) & Institution B (Lexicographic v1)
    const publishPolicy = async (
      tenantId: string,
      auth: { cookie: string; csrf: string },
      payload: Record<string, unknown>,
      schedule = false
    ) => {
      const c = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/policies/versions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: auth.cookie, 'X-CSRF-Token': auth.csrf },
        body: JSON.stringify(payload),
      });
      assert.equal(c.status, 201);
      const id = ((await c.json()) as { policy: { id: string } }).policy.id;

      const v = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/policies/versions/${id}/validate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: auth.cookie, 'X-CSRF-Token': auth.csrf },
      });
      assert.equal(v.status, 200);
      assert.equal(((await v.json()) as { policy: { validationPassed: boolean } }).policy.validationPassed, true);

      const sub = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/policies/versions/${id}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: auth.cookie, 'X-CSRF-Token': auth.csrf },
      });
      assert.equal(sub.status, 200);

      const app = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/policies/versions/${id}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: auth.cookie, 'X-CSRF-Token': auth.csrf },
        body: JSON.stringify({ approve: true, schedule }),
      });
      assert.equal(app.status, 200);
      const appJson = (await app.json()) as { policy: { lifecycleState: string } };
      assert.equal(appJson.policy.lifecycleState, schedule ? 'SCHEDULED' : 'APPROVED');

      const act = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/policies/versions/${id}/activate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: auth.cookie, 'X-CSRF-Token': auth.csrf },
      });
      assert.equal(act.status, 200);
      return (await act.json()) as { policy: { id: string; version: number; lifecycleState: string }; supersededIds: string[] };
    };

    const activeA1 = await publishPolicy(tenantAId, chiefA, {
      domain: 'ALLOCATION_PRIORITY',
      policyFamilyKey: 'main_allocation',
      title: 'Orion Weighted Merit & Distance',
      effectiveFrom: '2026-07-01T00:00:00.000Z',
      config: weightedConfigA,
    });
    assert.equal(activeA1.policy.version, 1);
    assert.equal(activeA1.policy.lifecycleState, 'ACTIVE');

    const activeB1 = await publishPolicy(tenantBId, chiefB, {
      domain: 'ALLOCATION_PRIORITY',
      policyFamilyKey: 'main_allocation',
      title: 'Vega Lexicographic Priority',
      effectiveFrom: '2026-07-01T00:00:00.000Z',
      config: lexicographicConfigB,
    });
    assert.equal(activeB1.policy.version, 1);

    // 5. Execute policies on IDENTICAL applicants -> Institution A & B produce distinct, deterministic, explainable outcomes
    const execA1 = await fetch(`${baseUrl}/api/v1/institutions/${tenantAId}/policies/execute-allocation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chiefA.cookie, 'X-CSRF-Token': chiefA.csrf },
      body: JSON.stringify({ applicants: sharedApplicants }),
    });
    assert.equal(execA1.status, 201);
    const execA1Json = (await execA1.json()) as {
      policyVersion: number;
      decisions: Array<{ studentId: string; rank: number | null; outcome: string; explanationReasons: string[]; policyVersion: number }>;
    };
    assert.equal(execA1Json.policyVersion, 1);
    // In Orion (WEIGHTED_SCORING heavy distance+merit): stu_distance ranks #1; stu_seated is ALREADY_ALLOCATED
    const orionRank1 = execA1Json.decisions.find((d) => d.rank === 1);
    assert.equal(orionRank1?.studentId, 'stu_distance');
    assert.ok((orionRank1?.explanationReasons.length || 0) >= 2);
    const orionSeated = execA1Json.decisions.find((d) => d.studentId === 'stu_seated');
    assert.equal(orionSeated?.outcome, 'ALREADY_ALLOCATED');

    // Reproducibility check: second run on Orion gives exact same rank ordering
    const execA1Repeat = await fetch(`${baseUrl}/api/v1/institutions/${tenantAId}/policies/execute-allocation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chiefA.cookie, 'X-CSRF-Token': chiefA.csrf },
      body: JSON.stringify({ applicants: sharedApplicants }),
    });
    assert.equal(execA1Repeat.status, 201);
    const execA1RepeatJson = (await execA1Repeat.json()) as { decisions: Array<{ studentId: string; rank: number | null }> };
    assert.deepEqual(
      execA1RepeatJson.decisions.filter((d) => d.rank !== null).map((d) => d.studentId),
      execA1Json.decisions.filter((d) => d.rank !== null).map((d) => d.studentId)
    );

    const execB1 = await fetch(`${baseUrl}/api/v1/institutions/${tenantBId}/policies/execute-allocation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chiefB.cookie, 'X-CSRF-Token': chiefB.csrf },
      body: JSON.stringify({ applicants: sharedApplicants }),
    });
    assert.equal(execB1.status, 201);
    const execB1Json = (await execB1.json()) as {
      decisions: Array<{ studentId: string; rank: number | null; outcome: string }>;
    };
    // In Vega (LEXICOGRAPHIC PRIORITY_CATEGORY -> ACADEMIC_YEAR -> MERIT_SCORE): stu_priority (PWD) or stu_seated (PWD & year 3) ranks #1, NOT stu_distance!
    const vegaRank1 = execB1Json.decisions.find((d) => d.rank === 1);
    assert.notEqual(vegaRank1?.studentId, 'stu_distance');
    assert.equal(vegaRank1?.outcome, 'ADMITTED_RESERVED');

    // 6. Isolated Simulation (Draft v2): MUST NOT mutate persistent DB snapshot
    const draftA2Res = await fetch(`${baseUrl}/api/v1/institutions/${tenantAId}/policies/versions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chiefA.cookie, 'X-CSRF-Token': chiefA.csrf },
      body: JSON.stringify({
        domain: 'ALLOCATION_PRIORITY',
        policyFamilyKey: 'main_allocation',
        title: 'Orion v2 Hybrid Seniority',
        effectiveFrom: '2026-08-01T00:00:00.000Z',
        config: {
          ...weightedConfigA,
          strategy: 'HYBRID',
          scoringWeights: {
            academicYearWeight: 50,
            distanceKmWeight: 1,
            meritScoreWeight: 1,
            priorityCategoryWeight: 5,
            seniorYearPreferenceBonus: 100,
          },
        },
      }),
    });
    assert.equal(draftA2Res.status, 201);
    const draftA2Id = ((await draftA2Res.json()) as { policy: { id: string } }).policy.id;

    const decisionsCountBeforeSim = (repository.getStateSnapshot().allocationDecisions || []).length;
    const auditCountBeforeSim = repository.getStateSnapshot().auditTrail.length;
    const seatBeforeSim = repository.getStateSnapshot().seats.find((s) => s.id === existingSeatId);

    const simRes = await fetch(`${baseUrl}/api/v1/institutions/${tenantAId}/policies/versions/${draftA2Id}/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chiefA.cookie, 'X-CSRF-Token': chiefA.csrf },
      body: JSON.stringify({ applicants: sharedApplicants }),
    });
    assert.equal(simRes.status, 200);
    const simJson = (await simRes.json()) as {
      simulation: { productionMutated: boolean; comparisonToActive: { rankShiftCount: number } };
    };
    assert.equal(simJson.simulation.productionMutated, false);
    assert.ok(simJson.simulation.comparisonToActive.rankShiftCount > 0);

    // Zero DB mutation verified
    assert.equal((repository.getStateSnapshot().allocationDecisions || []).length, decisionsCountBeforeSim);
    assert.equal(repository.getStateSnapshot().auditTrail.length, auditCountBeforeSim);
    assert.equal(repository.getStateSnapshot().seats.find((s) => s.id === existingSeatId)?.occupiedByStudentId, seatBeforeSim?.occupiedByStudentId);

    // 7. Activate v2 -> supersedes v1, preserves existing confirmed seat allocation, then test scheduled overlap & retire
    await fetch(`${baseUrl}/api/v1/institutions/${tenantAId}/policies/versions/${draftA2Id}/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chiefA.cookie, 'X-CSRF-Token': chiefA.csrf },
    });
    await fetch(`${baseUrl}/api/v1/institutions/${tenantAId}/policies/versions/${draftA2Id}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chiefA.cookie, 'X-CSRF-Token': chiefA.csrf },
    });
    await fetch(`${baseUrl}/api/v1/institutions/${tenantAId}/policies/versions/${draftA2Id}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chiefA.cookie, 'X-CSRF-Token': chiefA.csrf },
      body: JSON.stringify({ approve: true }),
    });
    const actA2Res = await fetch(`${baseUrl}/api/v1/institutions/${tenantAId}/policies/versions/${draftA2Id}/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chiefA.cookie, 'X-CSRF-Token': chiefA.csrf },
    });
    assert.equal(actA2Res.status, 200);
    const actA2Json = (await actA2Res.json()) as { supersededIds: string[] };
    assert.ok(actA2Json.supersededIds.includes(activeA1.policy.id));

    // Existing confirmed allocation is completely untouched after activating v2
    const preservedSeat = repository.getStateSnapshot().seats.find((s) => s.id === existingSeatId);
    assert.equal(preservedSeat?.status, 'OCCUPIED');
    assert.equal(preservedSeat?.occupiedByStudentId, 'stu_seated');

    // Overlapping SCHEDULED window detection
    const sched1 = await fetch(`${baseUrl}/api/v1/institutions/${tenantAId}/policies/versions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chiefA.cookie, 'X-CSRF-Token': chiefA.csrf },
      body: JSON.stringify({
        domain: 'ALLOCATION_PRIORITY',
        policyFamilyKey: 'future_window',
        title: 'Scheduled Term 1',
        effectiveFrom: '2027-01-01T00:00:00.000Z',
        effectiveUntil: '2027-06-01T00:00:00.000Z',
        config: weightedConfigA,
      }),
    });
    const sched1Id = ((await sched1.json()) as { policy: { id: string } }).policy.id;
    await fetch(`${baseUrl}/api/v1/institutions/${tenantAId}/policies/versions/${sched1Id}/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chiefA.cookie, 'X-CSRF-Token': chiefA.csrf },
    });
    await fetch(`${baseUrl}/api/v1/institutions/${tenantAId}/policies/versions/${sched1Id}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chiefA.cookie, 'X-CSRF-Token': chiefA.csrf },
    });
    await fetch(`${baseUrl}/api/v1/institutions/${tenantAId}/policies/versions/${sched1Id}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chiefA.cookie, 'X-CSRF-Token': chiefA.csrf },
      body: JSON.stringify({ approve: true, schedule: true }),
    });

    const sched2 = await fetch(`${baseUrl}/api/v1/institutions/${tenantAId}/policies/versions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chiefA.cookie, 'X-CSRF-Token': chiefA.csrf },
      body: JSON.stringify({
        domain: 'ALLOCATION_PRIORITY',
        policyFamilyKey: 'future_window',
        title: 'Overlapping Term 2',
        effectiveFrom: '2027-03-01T00:00:00.000Z',
        effectiveUntil: '2027-08-01T00:00:00.000Z',
        config: weightedConfigA,
      }),
    });
    const sched2Id = ((await sched2.json()) as { policy: { id: string } }).policy.id;
    const overlapVal = await fetch(`${baseUrl}/api/v1/institutions/${tenantAId}/policies/versions/${sched2Id}/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chiefA.cookie, 'X-CSRF-Token': chiefA.csrf },
    });
    const overlapJson = (await overlapVal.json()) as { policy: { validationPassed: boolean; conflicts: Array<{ code: string }> } };
    assert.equal(overlapJson.policy.validationPassed, false);
    assert.ok(overlapJson.policy.conflicts.some((c) => c.code === 'SCHEDULED_WINDOW_OVERLAP'));

    const retireRes = await fetch(`${baseUrl}/api/v1/institutions/${tenantAId}/policies/versions/${draftA2Id}/retire`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chiefA.cookie, 'X-CSRF-Token': chiefA.csrf },
      body: JSON.stringify({ reason: 'End of academic cycle' }),
    });
    assert.equal(retireRes.status, 200);
    assert.equal(((await retireRes.json()) as { policy: { lifecycleState: string } }).policy.lifecycleState, 'RETIRED');
  } finally {
    await repository.close();
    wss.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('18. Configurable Penalty & Disciplinary Engine: Arbitrary Safeguards, Evidence Enforcement, Approval Hold, Repeat Escalation, Allocation Impact & Appeal Overturn', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dormex-policy-penalty-'));
  const { httpServer, wss, repository, authService } = await createDormexServer({
    customDbPath: path.join(tmpDir, 'db.json'),
    customAuthPath: path.join(tmpDir, 'auth.json'),
    skipViteMiddleware: true,
  });

  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const { port } = httpServer.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const extractCookie = (res: Response): string => {
    const m = (res.headers.get('set-cookie') || '').match(/dormex_session=[^;]+/);
    return m ? m[0] : '';
  };

  try {
    const claimRes = await fetch(`${baseUrl}/api/v1/developer/auth/claim-owner`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Platform Dev', email: 'dev@dormex.internal', password: 'DevPassword123!' }),
    });
    const devCookie = extractCookie(claimRes);
    const devCsrf = ((await claimRes.json()) as { auth: { csrfToken: string } }).auth.csrfToken;

    const provRes = await fetch(`${baseUrl}/api/v1/developer/institutions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: devCookie, 'X-CSRF-Token': devCsrf },
      body: JSON.stringify({
        institutionName: 'Delta Residential Institute',
        slug: 'delta',
        adminFullName: 'Delta Chief',
        adminEmail: 'chief@delta.edu',
        adminPassword: 'DeltaPassword123!',
      }),
    });
    assert.equal(provRes.status, 201);
    const tenantId = ((await provRes.json()) as { institution: { tenantId: string } }).institution.tenantId;

    // Seed warden and student
    const studentId = 'stu_delta_1';
    const studentUserId = 'usr_delta_student_1';
    const wardenUserId = 'usr_delta_warden_1';
    await repository.executeTransaction('SEED_DELTA_DISCIPLINARY', { requireAcidTransactions: true }, (s) => {
      const nowIso = new Date().toISOString();
      s.users.push(
        {
          id: wardenUserId,
          tenantId,
          name: 'Delta Warden',
          email: 'warden@delta.edu',
          internalRoleId: 'role_warden',
          canonicalRole: 'WARDEN',
          assignedBuildingId: null,
          supervisingWardenId: null,
          studentId: null,
          active: true,
          appointedBy: 'chief',
          appointedAt: nowIso,
          sessionVersion: 1,
        },
        {
          id: studentUserId,
          tenantId,
          name: 'Rohan Resident',
          email: 'rohan@delta.edu',
          registrationNumber: 'DL2026001',
          internalRoleId: 'role_student',
          canonicalRole: 'STUDENT',
          assignedBuildingId: null,
          supervisingWardenId: null,
          studentId,
          active: true,
          appointedBy: null,
          appointedAt: nowIso,
          sessionVersion: 1,
        }
      );
      s.students.push({
        id: studentId,
        tenantId,
        userId: studentUserId,
        registrationNumber: 'DL2026001',
        fullName: 'Rohan Resident',
        email: 'rohan@delta.edu',
        department: 'ECE',
        academicYear: 2,
        gender: 'MALE',
        cgpa: 8.9,
        distanceKm: 420,
        quotaCategory: 'GENERAL',
        assignedPriorityRank: null,
        applicationStatus: 'APPROVED',
        documentsVerified: true,
        isEligibleForAllocation: true,
        eligibilityNotes: '',
        preferredPool: 'GENERAL',
        wishlistRoomNumbers: [],
        invitedRoommateStudentId: null,
        allocatedSeatId: null,
        allocatedRoomId: null,
        allocatedBuildingId: null,
        allocationConfirmedAt: null,
        feeTotalAmount: 1000,
        feePaidAmount: 1000,
        feeCleared: true,
        keyStatus: 'NOT_READY',
        checkInCompleted: false,
        clearanceStatus: 'NONE',
        clearanceCertificateId: null,
        documents: [],
        accommodationHistory: [],
      });
    });
    authService.provisionOrRotateEvaluationCredential(repository.getStateSnapshot(), wardenUserId, 'WardenPass123!');
    authService.provisionOrRotateEvaluationCredential(repository.getStateSnapshot(), studentUserId, 'StudentPass123!');

    const login = async (identifier: string, password: string) => {
      const r = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ institutionSlug: 'delta', identifier, password }),
      });
      assert.equal(r.status, 200);
      return {
        cookie: extractCookie(r),
        csrf: ((await r.json()) as { auth: { csrfToken: string } }).auth.csrfToken,
      };
    };

    const chief = await login('chief@delta.edu', 'DeltaPassword123!');
    const warden = await login('warden@delta.edu', 'WardenPass123!');
    const student = await login('rohan@delta.edu', 'StudentPass123!');

    const activatePolicy = async (payload: Record<string, unknown>) => {
      const c = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/policies/versions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: chief.cookie, 'X-CSRF-Token': chief.csrf },
        body: JSON.stringify(payload),
      });
      assert.equal(c.status, 201);
      const id = ((await c.json()) as { policy: { id: string } }).policy.id;
      await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/policies/versions/${id}/validate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: chief.cookie, 'X-CSRF-Token': chief.csrf },
      });
      await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/policies/versions/${id}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: chief.cookie, 'X-CSRF-Token': chief.csrf },
      });
      await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/policies/versions/${id}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: chief.cookie, 'X-CSRF-Token': chief.csrf },
        body: JSON.stringify({ approve: true }),
      });
      const act = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/policies/versions/${id}/activate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: chief.cookie, 'X-CSRF-Token': chief.csrf },
      });
      assert.equal(act.status, 200);
      return id;
    };

    // 1. Activate Allocation policy for Delta
    await activatePolicy({
      domain: 'ALLOCATION_PRIORITY',
      policyFamilyKey: 'delta_alloc',
      title: 'Delta Standard Allocation',
      config: {
        strategy: 'WEIGHTED_SCORING',
        eligibility: {
          minAcademicYear: 1,
          maxAcademicYear: 5,
          requireVerifiedDocuments: true,
          requireFeeClearance: true,
          maxActiveBlockingPenalties: 0,
        },
        priorityCategories: [],
        scoringWeights: {
          academicYearWeight: 5,
          distanceKmWeight: 2,
          meritScoreWeight: 1,
          priorityCategoryWeight: 1,
          seniorYearPreferenceBonus: 10,
        },
        tieBreakChain: ['EARLIEST_SUBMISSION'],
        capacitySplit: { maxCycleAdmissions: 5, reservedCapacityPercent: 0, generalCapacityPercent: 100 },
      },
    });

    // 2. Arbitrary auto-applied high-severity penalty policy MUST be rejected by safeguard validator
    const badPenDraft = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/policies/versions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chief.cookie, 'X-CSRF-Token': chief.csrf },
      body: JSON.stringify({
        domain: 'PENALTY_DISCIPLINARY',
        policyFamilyKey: 'delta_bad_pen',
        title: 'Unsafe Auto-Apply Penalty Policy',
        config: {
          rules: [
            {
              violationCode: 'CURFEW_VIOLATION',
              label: 'Curfew Breach',
              severity: 'HIGH',
              monetaryFineAmount: 500,
              nonMonetaryConsequence: 'Allocation block',
              impactsAllocationEligibility: true,
              allocationScorePenalty: 0,
              evidenceRequired: false,
              minimumEvidenceCount: 0,
              requiresApprovalRole: 'CHIEF_WARDEN',
              autoApplyProhibited: false,
              appealWindowDays: 0,
              defaultExpiryDays: 90,
              repeatOffenceThreshold: 2,
              repeatEscalatedConsequence: 'Committee hearing',
            },
          ],
        },
      }),
    });
    const badPenId = ((await badPenDraft.json()) as { policy: { id: string } }).policy.id;
    const badPenVal = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/policies/versions/${badPenId}/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chief.cookie, 'X-CSRF-Token': chief.csrf },
    });
    const badPenValJson = (await badPenVal.json()) as { policy: { validationPassed: boolean; conflicts: Array<{ code: string }> } };
    assert.equal(badPenValJson.policy.validationPassed, false);
    assert.ok(badPenValJson.policy.conflicts.some((c) => c.code === 'ARBITRARY_PENALTY_SAFEGUARD_VIOLATION'));
    assert.ok(badPenValJson.policy.conflicts.some((c) => c.code === 'MISSING_APPEAL_WINDOW'));

    // 3. Activate safeguarded Penalty policy
    await activatePolicy({
      domain: 'PENALTY_DISCIPLINARY',
      policyFamilyKey: 'delta_penalties',
      title: 'Delta Safeguarded Disciplinary Code',
      config: {
        rules: [
          {
            violationCode: 'CURFEW_VIOLATION',
            label: 'Unauthorized Curfew Breach',
            severity: 'HIGH',
            monetaryFineAmount: 500,
            nonMonetaryConsequence: 'Temporary allocation hold',
            impactsAllocationEligibility: true,
            allocationScorePenalty: 0,
            evidenceRequired: true,
            minimumEvidenceCount: 1,
            requiresApprovalRole: 'CHIEF_WARDEN',
            autoApplyProhibited: true,
            appealWindowDays: 7,
            defaultExpiryDays: 90,
            repeatOffenceThreshold: 2,
            repeatEscalatedConsequence: 'Disciplinary Board Review',
          },
        ],
      },
    });

    // 4. Proposing penalty WITHOUT evidence is blocked (400 EVIDENCE_REQUIRED)
    const noEvidenceRes = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/penalties`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: warden.cookie, 'X-CSRF-Token': warden.csrf },
      body: JSON.stringify({
        studentId,
        violationCode: 'CURFEW_VIOLATION',
        evidenceRefs: [],
      }),
    });
    assert.equal(noEvidenceRes.status, 400);

    // 5. Propose penalty WITH evidence -> starts in PENDING_APPROVAL and does NOT block allocation yet!
    const proposeRes = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/penalties`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: warden.cookie, 'X-CSRF-Token': warden.csrf },
      body: JSON.stringify({
        studentId,
        violationCode: 'CURFEW_VIOLATION',
        evidenceRefs: ['GATE_LOG_2026_11_02_2345'],
        notes: 'Logged returning after curfew without pass',
      }),
    });
    assert.equal(proposeRes.status, 201);
    const caseId1 = ((await proposeRes.json()) as { penaltyCase: { id: string; status: string } }).penaltyCase.id;

    // Run allocation while penalty is still PENDING_APPROVAL -> student remains eligible & admitted!
    const allocWhilePending = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/policies/execute-allocation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chief.cookie, 'X-CSRF-Token': chief.csrf },
      body: JSON.stringify({}),
    });
    assert.equal(allocWhilePending.status, 201);
    const pendingDec = ((await allocWhilePending.json()) as { decisions: Array<{ studentId: string; outcome: string }> }).decisions.find(
      (d) => d.studentId === studentId
    );
    assert.equal(pendingDec?.outcome, 'ADMITTED_GENERAL');

    // Warden cannot approve a CHIEF_WARDEN-level penalty (403)
    const wardenApproveBlocked = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/penalties/${caseId1}/decide`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: warden.cookie, 'X-CSRF-Token': warden.csrf },
      body: JSON.stringify({ approve: true }),
    });
    assert.equal(wardenApproveBlocked.status, 403);

    // 6. Chief Warden approves -> ACTIVE -> student becomes INELIGIBLE under allocation policy
    const approveRes = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/penalties/${caseId1}/decide`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chief.cookie, 'X-CSRF-Token': chief.csrf },
      body: JSON.stringify({ approve: true, notes: 'Verified against biometric gate register' }),
    });
    assert.equal(approveRes.status, 200);
    assert.equal(((await approveRes.json()) as { penaltyCase: { status: string } }).penaltyCase.status, 'ACTIVE');

    const allocWhenActive = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/policies/execute-allocation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chief.cookie, 'X-CSRF-Token': chief.csrf },
      body: JSON.stringify({}),
    });
    const activeDec = ((await allocWhenActive.json()) as { decisions: Array<{ studentId: string; outcome: string }> }).decisions.find(
      (d) => d.studentId === studentId
    );
    assert.equal(activeDec?.outcome, 'INELIGIBLE');

    // 7. Repeat offence escalation: proposing a 2nd CURFEW_VIOLATION escalates nonMonetaryConsequence
    const repeatRes = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/penalties`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: warden.cookie, 'X-CSRF-Token': warden.csrf },
      body: JSON.stringify({
        studentId,
        violationCode: 'CURFEW_VIOLATION',
        evidenceRefs: ['GATE_LOG_2026_11_09_0030'],
      }),
    });
    assert.equal(repeatRes.status, 201);
    const repeatJson = (await repeatRes.json()) as {
      penaltyCase: { repeatOffenceCount: number; nonMonetaryConsequence: string };
    };
    assert.equal(repeatJson.penaltyCase.repeatOffenceCount, 2);
    assert.ok(repeatJson.penaltyCase.nonMonetaryConsequence.includes('Disciplinary Board Review'));

    // 8. Student appeals caseId1 -> Chief Warden overturns -> allocation eligibility immediately restored!
    const fileAppealRes = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/penalties/${caseId1}/appeal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: student.cookie, 'X-CSRF-Token': student.csrf },
      body: JSON.stringify({
        mode: 'FILE_APPEAL',
        reason: 'Medical emergency at campus clinic; doctor slip attached.',
      }),
    });
    assert.equal(fileAppealRes.status, 200);
    assert.equal(((await fileAppealRes.json()) as { penaltyCase: { status: string } }).penaltyCase.status, 'APPEALED');

    const overturnRes = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/penalties/${caseId1}/appeal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chief.cookie, 'X-CSRF-Token': chief.csrf },
      body: JSON.stringify({
        mode: 'RESOLVE_APPEAL',
        overturn: true,
        notes: 'Verified clinic timestamp; penalty overturned.',
      }),
    });
    assert.equal(overturnRes.status, 200);
    assert.equal(((await overturnRes.json()) as { penaltyCase: { status: string } }).penaltyCase.status, 'REVIEWED_OVERTURNED');

    const allocAfterOverturn = await fetch(`${baseUrl}/api/v1/institutions/${tenantId}/policies/execute-allocation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: chief.cookie, 'X-CSRF-Token': chief.csrf },
      body: JSON.stringify({}),
    });
    const restoredDec = ((await allocAfterOverturn.json()) as { decisions: Array<{ studentId: string; outcome: string }> }).decisions.find(
      (d) => d.studentId === studentId
    );
    assert.equal(restoredDec?.outcome, 'ADMITTED_GENERAL');
  } finally {
    await repository.close();
    wss.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('19. Multi-Instance Sessions, Health/Readiness Probes, Durable File Uploads (Local & S3 SigV4), Tenant Isolation & Restart Recovery', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dormex-multi-inst-'));
  const sharedDb = path.join(tmpDir, 'shared-db.json');
  const sharedAuth = path.join(tmpDir, 'shared-auth.json');
  const sharedUploads = path.join(tmpDir, 'shared-uploads');
  const sharedQueue = path.join(tmpDir, 'shared-queue.json');

  const prevSessionSecret = process.env.SESSION_SECRET;
  const testSecret = `shared_multi_instance_secret_${crypto.randomBytes(16).toString('hex')}`;
  process.env.SESSION_SECRET = testSecret;

  const instA = await createDormexServer({
    customDbPath: sharedDb,
    customAuthPath: sharedAuth,
    customUploadsDir: sharedUploads,
    customQueuePath: sharedQueue,
    instanceId: 'replica-a',
    skipViteMiddleware: true,
  });
  const instB = await createDormexServer({
    customDbPath: sharedDb,
    customAuthPath: sharedAuth,
    customUploadsDir: sharedUploads,
    customQueuePath: sharedQueue,
    instanceId: 'replica-b',
    skipViteMiddleware: true,
  });

  await new Promise<void>((resolve) => instA.httpServer.listen(0, '127.0.0.1', resolve));
  await new Promise<void>((resolve) => instB.httpServer.listen(0, '127.0.0.1', resolve));
  const urlA = `http://127.0.0.1:${(instA.httpServer.address() as AddressInfo).port}`;
  const urlB = `http://127.0.0.1:${(instB.httpServer.address() as AddressInfo).port}`;

  let instC: Awaited<ReturnType<typeof createDormexServer>> | null = null;
  try {
    // 1. Verify /healthz and /readyz on both replicas and confirm zero secret leakage
    const healthRes = await fetch(`${urlA}/healthz`);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as { ok: boolean; status: string };
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.status, 'ALIVE');

    const readyRes = await fetch(`${urlB}/readyz`);
    assert.equal(readyRes.status, 200);
    const readyText = await readyRes.text();
    assert.equal(readyText.includes(testSecret), false, '/readyz must never leak secrets');
    const readyJson = JSON.parse(readyText) as { ok: boolean; status: string; readiness: string };
    assert.equal(readyJson.ok, true);
    assert.equal(readyJson.readiness, 'READY');

    // 2. Claim developer on Instance A & provision two separate institutions
    const claimRes = await fetch(`${urlA}/api/v1/developer/auth/claim-owner`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Platform Deploy Owner',
        email: 'deploy.owner@dormex.test',
        password: 'DeployOwnerStrong#2026',
      }),
    });
    assert.equal(claimRes.status, 201);
    const devCookie = claimRes.headers.get('set-cookie')!.split(';')[0];
    const devCsrf = ((await claimRes.json()) as { auth: { csrfToken: string } }).auth.csrfToken;

    const provisionInstitution = async (slug: string, name: string, adminEmail: string) => {
      const res = await fetch(`${urlA}/api/v1/developer/institutions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: devCookie, 'X-CSRF-Token': devCsrf },
        body: JSON.stringify({
          institutionName: name,
          slug,
          systemDisplayName: `${name} Portal`,
          adminFullName: `${name} Chief`,
          adminEmail,
          adminPassword: 'InstAdminStrong#2026',
        }),
      });
      assert.equal(res.status, 201);
      const data = (await res.json()) as {
        tenant?: { tenantId: string };
        institution?: { tenantId: string };
      };
      return (data.tenant || data.institution)!.tenantId;
    };

    const tenantAlphaId = await provisionInstitution('alpha-inst', 'Alpha Institute', 'chief@alpha.edu');
    const tenantBetaId = await provisionInstitution('beta-inst', 'Beta Institute', 'chief@beta.edu');

    // 3. Log in Chief Warden Alpha on Instance A -> verify session seamlessly works on Instance B!
    const loginAlpha = await fetch(`${urlA}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        institutionSlug: 'alpha-inst',
        identifier: 'chief@alpha.edu',
        password: 'InstAdminStrong#2026',
      }),
    });
    assert.equal(loginAlpha.status, 200);
    const alphaCookie = loginAlpha.headers.get('set-cookie')!.split(';')[0];
    const alphaCsrf = ((await loginAlpha.json()) as { auth: { csrfToken: string } }).auth.csrfToken;

    const ctxOnB = await fetch(`${urlB}/api/v1/app/session-context`, {
      headers: { Cookie: alphaCookie },
    });
    assert.equal(ctxOnB.status, 200);
    const ctxJson = (await ctxOnB.json()) as {
      ok: boolean;
      context: { institutionSlug: string; canonicalRole: string };
    };
    assert.equal(ctxJson.ok, true);
    assert.equal(ctxJson.context.institutionSlug, 'alpha-inst');
    assert.equal(ctxJson.context.canonicalRole, 'CHIEF_WARDEN');

    // Log in Chief Warden Beta on Instance B
    const loginBeta = await fetch(`${urlB}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        institutionSlug: 'beta-inst',
        identifier: 'chief@beta.edu',
        password: 'InstAdminStrong#2026',
      }),
    });
    assert.equal(loginBeta.status, 200);
    const betaCookie = loginBeta.headers.get('set-cookie')!.split(';')[0];

    // 4. Upload sanitized SVG & text file on Instance A -> retrieve & verify on Instance B
    const untrustedSvg = `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>evil()</script><rect width="100" height="50"/></svg>`;
    const uploadSvgRes = await fetch(`${urlA}/api/v1/institutions/${tenantAlphaId}/files`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: alphaCookie, 'X-CSRF-Token': alphaCsrf },
      body: JSON.stringify({
        originalName: '../../floor-plan.svg',
        mimeType: 'image/svg+xml',
        contentBase64: Buffer.from(untrustedSvg, 'utf-8').toString('base64'),
      }),
    });
    assert.equal(uploadSvgRes.status, 201);
    const uploadedSvg = ((await uploadSvgRes.json()) as { file: { id: string; originalName: string; sha256Hex: string } }).file;
    assert.equal(uploadedSvg.originalName, 'floor-plan.svg');

    // Retrieve from Instance B
    const dlOnB = await fetch(`${urlB}/api/v1/institutions/${tenantAlphaId}/files/${uploadedSvg.id}`, {
      headers: { Cookie: alphaCookie },
    });
    assert.equal(dlOnB.status, 200);
    assert.equal(dlOnB.headers.get('x-content-sha256'), uploadedSvg.sha256Hex);
    const cleanSvgBody = await dlOnB.text();
    assert.equal(cleanSvgBody.toLowerCase().includes('<script'), false);
    assert.equal(cleanSvgBody.toLowerCase().includes('onload'), false);
    assert.ok(cleanSvgBody.includes('<rect'));

    // Reject disallowed MIME type
    const badMimeRes = await fetch(`${urlA}/api/v1/institutions/${tenantAlphaId}/files`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: alphaCookie, 'X-CSRF-Token': alphaCsrf },
      body: JSON.stringify({
        originalName: 'malware.exe',
        mimeType: 'application/x-msdownload',
        contentBase64: Buffer.from('MZ', 'utf-8').toString('base64'),
      }),
    });
    assert.equal(badMimeRes.status, 400);

    // Cross-tenant download must be blocked (403)
    const crossTenantDl = await fetch(`${urlB}/api/v1/institutions/${tenantAlphaId}/files/${uploadedSvg.id}`, {
      headers: { Cookie: betaCookie },
    });
    assert.equal(crossTenantDl.status, 403);
    assert.notEqual(tenantBetaId, tenantAlphaId);

    // 5. Verify replaceable S3-compatible AWS SigV4 upload & retrieval adapter
    const s3Objects = new Map<string, Buffer>();
    const s3Calls: Array<{ method: string; auth: string; sha: string }> = [];
    const mockS3Fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = String(input);
      const method = String(init?.method || 'GET').toUpperCase();
      const headers = (init?.headers || {}) as Record<string, string>;
      s3Calls.push({
        method,
        auth: headers.Authorization || '',
        sha: headers['x-amz-content-sha256'] || '',
      });
      if (method === 'PUT') {
        const bodyBuf = Buffer.isBuffer(init?.body)
          ? init.body
          : Buffer.from(init?.body as Uint8Array);
        s3Objects.set(urlStr, bodyBuf);
        return new Response(null, { status: 200 });
      }
      if (method === 'GET') {
        const stored = s3Objects.get(urlStr);
        if (!stored) return new Response('Not Found', { status: 404 });
        return new Response(new Uint8Array(stored), { status: 200 });
      }
      return new Response(null, { status: 405 });
    }) as typeof fetch;

    const prevObjVars = {
      OBJECT_STORAGE_ENDPOINT: process.env.OBJECT_STORAGE_ENDPOINT,
      OBJECT_STORAGE_BUCKET: process.env.OBJECT_STORAGE_BUCKET,
      OBJECT_STORAGE_REGION: process.env.OBJECT_STORAGE_REGION,
      OBJECT_STORAGE_ACCESS_KEY_ID: process.env.OBJECT_STORAGE_ACCESS_KEY_ID,
      OBJECT_STORAGE_SECRET_ACCESS_KEY: process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY,
    };
    try {
      process.env.OBJECT_STORAGE_ENDPOINT = 'https://s3.mock.internal';
      process.env.OBJECT_STORAGE_BUCKET = 'dormex-prod-files';
      process.env.OBJECT_STORAGE_REGION = 'auto';
      process.env.OBJECT_STORAGE_ACCESS_KEY_ID = 'AKIA_TEST_KEY_987654';
      process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY = 's3_super_secret_signing_key_987654321';

      const s3Service = new ObjectStorageService({
        customLocalDir: sharedUploads,
        fetchImpl: mockS3Fetch,
      });
      assert.equal(s3Service.getActiveProviderType(), 's3_compatible');

      const docContent = 'Hostel allocation circular 2026-27';
      const meta = await s3Service.uploadFile({
        tenantId: tenantAlphaId,
        uploadedByUserId: 'usr_test',
        originalName: 'circular.txt',
        mimeType: 'text/plain',
        contentBase64: Buffer.from(docContent, 'utf-8').toString('base64'),
      });
      assert.equal(meta.storageProvider, 's3_compatible');

      const downloaded = await s3Service.retrieveFileForTenant(tenantAlphaId, meta.id);
      assert.equal(downloaded.buffer.toString('utf-8'), docContent);
      assert.equal(s3Calls.length, 2);
      assert.ok(s3Calls[0].auth.startsWith('AWS4-HMAC-SHA256 Credential=AKIA_TEST_KEY_987654/'));
      assert.equal(s3Calls[0].method, 'PUT');
      assert.equal(s3Calls[1].method, 'GET');
    } finally {
      for (const [k, v] of Object.entries(prevObjVars)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }

    // 6. Graceful Shutdown on Instance A & Restart Recovery on fresh Instance C
    await instA.gracefulShutdown('SIGTERM');
    assert.equal(instA.isShuttingDown(), true);

    instC = await createDormexServer({
      customDbPath: sharedDb,
      customAuthPath: sharedAuth,
      customUploadsDir: sharedUploads,
      customQueuePath: sharedQueue,
      instanceId: 'replica-c-recovered',
      skipViteMiddleware: true,
    });
    await new Promise<void>((resolve) => instC!.httpServer.listen(0, '127.0.0.1', resolve));
    const urlC = `http://127.0.0.1:${(instC.httpServer.address() as AddressInfo).port}`;

    const recoveredCtx = await fetch(`${urlC}/api/v1/app/session-context`, {
      headers: { Cookie: alphaCookie },
    });
    assert.equal(recoveredCtx.status, 200);
    const recoveredFile = await fetch(`${urlC}/api/v1/institutions/${tenantAlphaId}/files/${uploadedSvg.id}`, {
      headers: { Cookie: alphaCookie },
    });
    assert.equal(recoveredFile.status, 200);
  } finally {
    if (prevSessionSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = prevSessionSecret;
    await instA.gracefulShutdown('TEST_CLEANUP');
    await instB.gracefulShutdown('TEST_CLEANUP');
    if (instC) await instC.gracefulShutdown('TEST_CLEANUP');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('20. Distributed Jobs, Retries, Scheduled Policy Activation, Cron Secret, Fail-Fast Startup & Rollback Safeguards', async () => {
  // 1. Startup fail-fast checks for hosting portability & secrets
  const badPort = validateStartupConfiguration({ NODE_ENV: 'development', PORT: '99999' });
  assert.equal(badPort.valid, false);
  assert.ok(badPort.errors.some((e) => e.variable === 'PORT'));

  const partialS3 = validateStartupConfiguration({
    NODE_ENV: 'development',
    OBJECT_STORAGE_ENDPOINT: 'https://r2.example.com',
    OBJECT_STORAGE_BUCKET: 'dormex',
  });
  assert.equal(partialS3.valid, false);
  assert.ok(partialS3.errors.some((e) => e.code === 'PARTIAL_OBJECT_STORAGE_CONFIG'));

  const placeholderCron = validateStartupConfiguration({
    NODE_ENV: 'development',
    CRON_SECRET: 'changeme_cron_secret_1234',
  });
  assert.equal(placeholderCron.valid, false);
  assert.ok(placeholderCron.errors.some((e) => e.variable === 'CRON_SECRET'));

  const badViteApi = validateStartupConfiguration({
    NODE_ENV: 'development',
    VITE_API_BASE_URL: 'ftp://invalid-scheme.example.com',
  });
  assert.equal(badViteApi.valid, false);
  assert.ok(badViteApi.errors.some((e) => e.variable === 'VITE_API_BASE_URL'));

  const missingStaging = validateStartupConfiguration({
    NODE_ENV: 'development',
    APP_ENV: 'staging',
  });
  assert.equal(missingStaging.valid, false);
  assert.ok(
    missingStaging.errors.some(
      (e) => e.variable === 'MONGODB_URI' && e.code === 'MISSING_REQUIRED_STAGING_VAR'
    )
  );
  assert.ok(
    missingStaging.errors.some(
      (e) => e.variable === 'SESSION_SECRET' && e.code === 'MISSING_REQUIRED_STAGING_VAR'
    )
  );
  assert.ok(
    missingStaging.errors.some(
      (e) => e.variable === 'APP_URL' && e.code === 'MISSING_REQUIRED_STAGING_VAR'
    )
  );

  const isolationCollision = validateEnvironmentIsolation(
    {
      APP_URL: 'https://api.dormex.example.edu',
      VITE_API_BASE_URL: 'https://api.dormex.example.edu',
      MONGODB_URI: 'mongodb+srv://u:p@shared-cluster.example.net/dormex',
      SESSION_SECRET: 'shared_secret_32_characters_minimum_0001',
    },
    {
      APP_URL: 'https://api.dormex.example.edu',
      VITE_API_BASE_URL: 'https://api.dormex.example.edu',
      MONGODB_URI: 'mongodb+srv://u:p@shared-cluster.example.net/dormex',
      SESSION_SECRET: 'shared_secret_32_characters_minimum_0001',
    }
  );
  assert.equal(isolationCollision.isolated, false);
  assert.equal(isolationCollision.violations.length, 4);

  const isolationClean = validateEnvironmentIsolation(
    {
      APP_URL: 'https://staging-api.dormex.example.edu',
      VITE_API_BASE_URL: 'https://staging-api.dormex.example.edu',
      MONGODB_URI: 'mongodb+srv://stg:p@staging-cluster.example.net/dormex_staging',
      SESSION_SECRET: 'staging_secret_32_characters_minimum_0001',
    },
    {
      APP_URL: 'https://api.dormex.example.edu',
      VITE_API_BASE_URL: 'https://api.dormex.example.edu',
      MONGODB_URI: 'mongodb+srv://prd:p@prod-cluster.example.net/dormex',
      SESSION_SECRET: 'production_secret_32_characters_minimum_0002',
    }
  );
  assert.equal(isolationClean.isolated, true);

  // Refuse production local-disk fallback in DurableTransactionalRepository and ObjectStorageService
  const prevNodeEnv = process.env.NODE_ENV;
  const prevMongoUri = process.env.MONGODB_URI;
  try {
    process.env.NODE_ENV = 'production';
    delete process.env.MONGODB_URI;
    const prodRepo = new DurableTransactionalRepository();
    await assert.rejects(
      () => prodRepo.initializePersistence(),
      /Refusing to fall back to ephemeral instance filesystem/i
    );
    const prodStorage = new ObjectStorageService();
    await assert.rejects(
      () =>
        prodStorage.uploadFile({
          tenantId: 'tenant_x',
          uploadedByUserId: 'usr_x',
          originalName: 'doc.txt',
          mimeType: 'text/plain',
          contentBase64: Buffer.from('hello').toString('base64'),
        }),
      /Local instance filesystem storage is disabled in production/i
    );
  } finally {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevMongoUri === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = prevMongoUri;
  }

  // 2. Controlled Migration Registry & Destructive Rollback Safeguard
  assert.ok(MONGO_MIGRATIONS.length >= 4);
  assert.ok(MONGO_MIGRATIONS.every((m) => m.destructiveDown === true));
  const mongoAdapter = new MongoStorageAdapter();
  await assert.rejects(
    () => mongoAdapter.rollbackLastMigration({ confirmDestructive: false }),
    /not connected|Refusing destructive migration rollback/i
  );

  // 3. Distributed Job Queue: Idempotency, Multi-Worker Lease Exclusivity, Retries & Dead-Lettering
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dormex-jobs-'));
  const dbPath = path.join(tmpDir, 'db.json');
  const authPath = path.join(tmpDir, 'auth.json');
  const queuePath = path.join(tmpDir, 'queue.json');
  const uploadsDir = path.join(tmpDir, 'uploads');

  const prevCronSecret = process.env.CRON_SECRET;
  delete process.env.CRON_SECRET;

  const workerA = new DistributedJobQueueService({ instanceId: 'worker-a', customQueuePath: queuePath });
  const workerB = new DistributedJobQueueService({ instanceId: 'worker-b', customQueuePath: queuePath });
  const repo = new DurableTransactionalRepository(dbPath);
  const auth = new InstitutionalAuthService(authPath);

  try {
    const first = await workerA.enqueueJob({
      jobType: 'OPERATIONAL_MAINTENANCE',
      idempotencyKey: 'maint:2026-12-06:01',
      payload: { task: 'audit_compaction' },
      maxAttempts: 2,
    });
    assert.equal(first.deduplicated, false);

    const dup = await workerB.enqueueJob({
      jobType: 'OPERATIONAL_MAINTENANCE',
      idempotencyKey: 'maint:2026-12-06:01',
      payload: { task: 'audit_compaction' },
      maxAttempts: 2,
    });
    assert.equal(dup.deduplicated, true);
    assert.equal(dup.job.id, first.job.id);

    // Lease exclusivity: workerA claims job; workerB sees nothing to claim
    const claimedByA = await workerA.claimNextDueJob(30);
    assert.ok(claimedByA);
    assert.equal(claimedByA!.lockedBy, 'worker-a');
    const claimedByB = await workerB.claimNextDueJob(30);
    assert.equal(claimedByB, null, 'Second worker must not double-claim a leased job');

    // Retry with backoff then succeed on attempt 2
    let flakyCount = 0;
    workerB.registerCustomHandler('GITHUB_REQUEST_SYNC', async () => {
      flakyCount += 1;
      if (flakyCount === 1) throw new Error('Transient upstream 502');
      return { synced: true, attempt: flakyCount };
    });
    await workerA.enqueueJob({
      jobType: 'GITHUB_REQUEST_SYNC',
      idempotencyKey: 'flaky-sync-1',
      maxAttempts: 3,
    });
    const attempt1 = await workerB.processNextJob({ repository: repo, authService: auth }, { retryDelayMs: 0 });
    assert.equal(attempt1?.status, 'PENDING');
    assert.equal(attempt1?.attempts, 1);
    assert.ok(attempt1?.lastError?.includes('Transient upstream 502'));

    const attempt2 = await workerB.processNextJob({ repository: repo, authService: auth }, { retryDelayMs: 0 });
    assert.equal(attempt2?.status, 'COMPLETED');
    assert.equal(attempt2?.attempts, 2);

    // Exhaust retries into terminal FAILED dead-letter state
    workerB.registerCustomHandler('WAITLIST_TURN_EXPIRY', async () => {
      throw new Error('Permanent invariant fault');
    });
    await workerA.enqueueJob({
      jobType: 'WAITLIST_TURN_EXPIRY',
      idempotencyKey: 'dead-letter-1',
      maxAttempts: 2,
    });
    await workerB.processNextJob({ repository: repo, authService: auth }, { retryDelayMs: 0 });
    const deadLetter = await workerB.processNextJob({ repository: repo, authService: auth }, { retryDelayMs: 0 });
    assert.equal(deadLetter?.status, 'FAILED');
    assert.equal(deadLetter?.attempts, 2);
    assert.ok(deadLetter?.lastError?.includes('Permanent invariant fault'));

    // 4. HTTP Scheduler Tick Endpoint: CRON_SECRET Protection & Scheduled Policy Auto-Activation
    const srv = await createDormexServer({
      customDbPath: dbPath,
      customAuthPath: authPath,
      customUploadsDir: uploadsDir,
      customQueuePath: path.join(tmpDir, 'http-queue.json'),
      skipViteMiddleware: true,
    });
    await new Promise<void>((resolve) => srv.httpServer.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${(srv.httpServer.address() as AddressInfo).port}`;

    try {
      // Unconfigured CRON_SECRET rejects with 503
      const unconfRes = await fetch(`${baseUrl}/api/v1/internal/scheduler/tick`, { method: 'POST' });
      assert.equal(unconfRes.status, 503);

      // Configured CRON_SECRET rejects wrong secret with 401
      const validCronSecret = 'prod_cron_secret_token_2026_verified';
      process.env.CRON_SECRET = validCronSecret;
      const badCronRes = await fetch(`${baseUrl}/api/v1/internal/scheduler/tick`, {
        method: 'POST',
        headers: { Authorization: 'Bearer wrong_secret' },
      });
      assert.equal(badCronRes.status, 401);

      // Seed a SCHEDULED policy with effectiveFrom in the past
      const pastIso = new Date(Date.now() - 60_000).toISOString();
      await srv.repository.executeTransaction('TEST_SEED_SCHEDULED_POLICY', {}, (state) => {
        if (!state.policyVersions) state.policyVersions = [];
        state.policyVersions.push({
          id: 'pol_sched_auto_1',
          tenantId: 'tenant_sched_test',
          policyFamilyKey: 'ALLOCATION_CYCLE',
          domain: 'ALLOCATION_PRIORITY',
          title: 'Autumn 2026 Allocation Policy',
          version: 2,
          lifecycleState: 'SCHEDULED',
          effectiveFrom: pastIso,
          effectiveUntil: null,
          previousVersionId: null,
          description: 'Scheduled cycle policy',
          validationPassed: true,
          conflicts: [],
          config: {
            strategy: 'WEIGHTED_SCORING',
            eligibility: {
              minAcademicYear: 1,
              maxAcademicYear: 4,
              requireVerifiedDocuments: true,
              requireFeeClearance: true,
              maxActiveBlockingPenalties: 0,
            },
            priorityCategories: [],
            scoringWeights: {
              academicYearWeight: 1,
              distanceKmWeight: 1,
              meritScoreWeight: 1,
              priorityCategoryWeight: 1,
              seniorYearPreferenceBonus: 0,
            },
            lexicographicOrder: ['PRIORITY_CATEGORY', 'MERIT_SCORE', 'SUBMISSION_TIME'],
            capacitySplit: {
              maxCycleAdmissions: 20,
              reservedCapacityPercent: 25,
              generalCapacityPercent: 75,
              waitingRoomBatchSize: 5,
              allowAuthorizedExceptions: true,
            },
            tieBreakChain: ['EARLIEST_SUBMISSION'],
            windows: {
              applicationWindowLabel: 'Autumn 2026',
              allocationRound: 1,
              priorityWindowHours: 48,
            },
          },
          createdByUserId: 'usr_chief',
          createdAt: pastIso,
          updatedAt: pastIso,
          submittedByUserId: 'usr_chief',
          approvedByUserId: 'usr_chief',
          approvedAt: pastIso,
          activatedAt: null,
          retiredAt: null,
          revisionNotes: 'Scheduled activation test',
        });
      });

      const tickRes = await fetch(`${baseUrl}/api/v1/internal/scheduler/tick`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${validCronSecret}`,
        },
        body: JSON.stringify({ tickBucketKey: 'test-bucket-2026-12-06-01' }),
      });
      assert.equal(tickRes.status, 200);
      const tickJson = (await tickRes.json()) as {
        ok: boolean;
        acquiredLock: boolean;
        enqueuedJobs: string[];
        processedJobs: Array<{ jobType: string; status: string }>;
      };
      assert.equal(tickJson.ok, true);
      assert.equal(tickJson.acquiredLock, true);
      assert.equal(tickJson.enqueuedJobs.length, 3);

      // Confirm scheduled policy transitioned to ACTIVE
      const updatedPol = (srv.repository.getStateSnapshot().policyVersions || []).find(
        (p) => p.id === 'pol_sched_auto_1'
      );
      assert.equal(updatedPol?.lifecycleState, 'ACTIVE');

      // Re-invoking the exact same bucket deduplicates all scheduled jobs (0 new enqueues)
      const secondTick = await fetch(`${baseUrl}/api/v1/internal/scheduler/tick`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${validCronSecret}`,
        },
        body: JSON.stringify({ tickBucketKey: 'test-bucket-2026-12-06-01' }),
      });
      assert.equal(secondTick.status, 200);
      const secondTickJson = (await secondTick.json()) as { enqueuedJobs: string[] };
      assert.equal(secondTickJson.enqueuedJobs.length, 0);
    } finally {
      await srv.gracefulShutdown('TEST_CLEANUP');
    }
  } finally {
    if (prevCronSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevCronSecret;
    await repo.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});




