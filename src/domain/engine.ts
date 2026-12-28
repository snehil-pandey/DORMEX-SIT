/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Pure Domain Business Logic Engine for DORMEX Platform.
 * Enforces RBAC + ABAC + Relationship authorization, multi-tenant isolation,
 * 20/15/5 capacity rules, pool isolation, rolling refill, building lifecycles,
 * cascading Deputy revocation, Warden overrides, and safe white-label identity renaming.
 */

import {
  AllocationCycle,
  BuildingLifecycleState,
  ConfigurationDraftValidation,
  HostelBuilding,
  PermissionKey,
  PlatformIdentityConfig,
  PlatformStateSnapshot,
  PlatformUser,
  StorageProviderType,
  TenantBrandingConfig,
  WaitingRoomEntry,
} from './types';
import { appendAuditEvent, DomainRuleError, generateCorrelationId } from './auditChain';
import { authorizeMultiRoleOperation, AuthorizationContext } from './authorizationEngine';

export { appendAuditEvent, DomainRuleError, generateCorrelationId };

/**
 * RBAC + ABAC + Relationship-Based Authorization Evaluator (multi-role + scoped delegation aware).
 * Validates active status, tenant isolation, multi-role authority assignments,
 * active temporary delegations, hierarchical scope targets, and supervision chains.
 */
export function authorizeOperation(
  state: PlatformStateSnapshot,
  actorUserId: string,
  requiredPermission: PermissionKey,
  context: AuthorizationContext
): PlatformUser {
  return authorizeMultiRoleOperation(state, actorUserId, requiredPermission, context);
}

/**
 * Calculates remaining admission slots under the established 20 / 15 / 5 capacity policy.
 */
export function evaluateCycleCapacity(cycle: AllocationCycle): {
  totalRemaining: number;
  standardRemaining: number;
  priorityReservedRemaining: number;
  canAdmitStandardCandidate: boolean;
  canAdmitPriorityCandidate: boolean;
} {
  const totalRemaining = Math.max(0, cycle.maxTotalAdmissions - cycle.totalAdmittedCount);

  if (cycle.priorityWindowOpen) {
    // Before priority window closes: standard capped at 15, 5 places protected for priority
    const standardRemaining = Math.max(
      0,
      Math.min(totalRemaining, cycle.standardCapBeforeRelease - cycle.admittedStandardCount)
    );
    const priorityReservedRemaining = Math.max(
      0,
      Math.min(totalRemaining, cycle.reservedPriorityPlaces - cycle.admittedPriorityCount)
    );
    return {
      totalRemaining,
      standardRemaining,
      priorityReservedRemaining,
      canAdmitStandardCandidate: standardRemaining > 0 && totalRemaining > 0,
      canAdmitPriorityCandidate: (priorityReservedRemaining > 0 || standardRemaining > 0) && totalRemaining > 0,
    };
  } else {
    // After priority window closes: unused reserved capacity is released to general pool; total cap remains 20
    return {
      totalRemaining,
      standardRemaining: totalRemaining,
      priorityReservedRemaining: 0,
      canAdmitStandardCandidate: totalRemaining > 0,
      canAdmitPriorityCandidate: totalRemaining > 0,
    };
  }
}

/**
 * Computes deterministic ranking score for priority and waiting room ordering.
 * Separates eligibility from priority qualification and queue rank.
 */
export function computeDeterministicRankScore(params: {
  isPriorityQualified: boolean;
  assignedPriorityRank: number | null;
  cgpa: number;
  academicYear: number;
}): number {
  const priorityBonus = params.isPriorityQualified ? 1000 : 0;
  const rankBonus =
    params.assignedPriorityRank !== null && params.assignedPriorityRank > 0
      ? Math.max(0, 200 - params.assignedPriorityRank * 10)
      : 0;
  const cgpaScore = Math.round(params.cgpa * 80);
  const yearBonus = params.academicYear * 25;
  return priorityBonus + rankBonus + cgpaScore + yearBonus;
}

/**
 * Rolling Refill Engine:
 * Inspects a specific pool in an allocation cycle, expires stale turns, and advances
 * the next eligible waiting candidate according to 20/15/5 capacity rules while keeping
 * separate pools strictly isolated.
 */
export function runRollingRefillForPool(
  state: PlatformStateSnapshot,
  cycleId: string,
  poolCode: 'GENERAL' | 'MERIT',
  nowIso = new Date().toISOString()
): { expiredTurnStudentId: string | null; advancedStudentId: string | null } {
  const cycle = state.cycles.find((c) => c.id === cycleId);
  const pool = state.pools.find(
    (p) => p.cycleId === cycleId && p.poolCode === poolCode && (!cycle || p.tenantId === cycle.tenantId)
  );
  if (!cycle || !pool || cycle.status !== 'ACTIVE' || !pool.active) {
    return { expiredTurnStudentId: null, advancedStudentId: null };
  }

  let expiredTurnStudentId: string | null = null;

  // 1. Check if current active turn in this pool has expired
  const currentActiveEntry = state.waitingRoom.find(
    (e) =>
      e.tenantId === cycle.tenantId &&
      e.cycleId === cycleId &&
      e.poolCode === poolCode &&
      e.status === 'ACTIVE_TURN'
  );

  if (currentActiveEntry) {
    if (currentActiveEntry.turnExpiresAt && new Date(nowIso).getTime() >= new Date(currentActiveEntry.turnExpiresAt).getTime()) {
      currentActiveEntry.status = 'EXPIRED';
      expiredTurnStudentId = currentActiveEntry.studentId;
      pool.activeTurnStudentId = null;
      pool.turnStartedAt = null;
      pool.turnExpiresAt = null;
    } else {
      // Active turn is still valid
      return { expiredTurnStudentId: null, advancedStudentId: currentActiveEntry.studentId };
    }
  } else {
    pool.activeTurnStudentId = null;
    pool.turnStartedAt = null;
    pool.turnExpiresAt = null;
  }

  // 2. Check cycle capacity rules (20 total / 15 standard / 5 reserved priority)
  const cap = evaluateCycleCapacity(cycle);
  if (cap.totalRemaining <= 0) {
    return { expiredTurnStudentId, advancedStudentId: null };
  }

  // 3. Re-order WAITING entries in this isolated pool deterministically
  const waitingInPool = state.waitingRoom
    .filter(
      (e) =>
        e.tenantId === cycle.tenantId &&
        e.cycleId === cycleId &&
        e.poolCode === poolCode &&
        e.status === 'WAITING'
    )
    .sort((a, b) => {
      if (b.deterministicRankScore !== a.deterministicRankScore) {
        return b.deterministicRankScore - a.deterministicRankScore;
      }
      return new Date(a.joinedAt).getTime() - new Date(b.joinedAt).getTime();
    });

  waitingInPool.forEach((entry, idx) => {
    entry.queuePosition = idx + 1;
  });

  // 4. Find the first candidate permitted by the current priority window and capacity rules
  const nextCandidate = waitingInPool.find((entry) => {
    const stu = state.students.find((s) => s.id === entry.studentId && s.tenantId === cycle.tenantId);
    if (!stu || !stu.isEligibleForAllocation || stu.applicationStatus !== 'APPROVED' || !stu.documentsVerified) {
      return false;
    }
    if (entry.isPriorityQualified) {
      return cap.canAdmitPriorityCandidate;
    }
    return cap.canAdmitStandardCandidate;
  });

  if (!nextCandidate) {
    return { expiredTurnStudentId, advancedStudentId: null };
  }

  // 5. Assign time-limited turn to next candidate
  const startMs = new Date(nowIso).getTime();
  const expiresIso = new Date(startMs + pool.turnDurationSeconds * 1000).toISOString();

  nextCandidate.status = 'ACTIVE_TURN';
  nextCandidate.turnAssignedAt = nowIso;
  nextCandidate.turnExpiresAt = expiresIso;

  pool.activeTurnStudentId = nextCandidate.studentId;
  pool.turnStartedAt = nowIso;
  pool.turnExpiresAt = expiresIso;

  state.notifications.unshift({
    id: `notif_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
    tenantId: cycle.tenantId,
    recipientStudentId: nextCandidate.studentId,
    recipientRole: 'STUDENT',
    eventType: 'TURN_ASSIGNED',
    title: `Active Turn Assigned (${poolCode} Pool)`,
    message: `Your seat selection turn is now active for ${pool.turnDurationSeconds / 60} minutes.`,
    linkedResourceId: nextCandidate.id,
    createdAt: nowIso,
    read: false,
  });

  return { expiredTurnStudentId, advancedStudentId: nextCandidate.studentId };
}

/**
 * Joins an eligible student to a cycle pool waiting room.
 * Prevents duplicate entries and enforces eligibility + pool isolation.
 */
export function joinWaitingRoomQueue(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: {
    tenantId: string;
    cycleId: string;
    poolCode: 'GENERAL' | 'MERIT';
    studentId: string;
  }
): WaitingRoomEntry {
  const actor = authorizeOperation(state, actorUserId, 'allocation:join_queue', {
    targetTenantId: params.tenantId,
    targetStudentId: params.studentId,
  });

  const student = state.students.find((s) => s.id === params.studentId && s.tenantId === params.tenantId);
  if (!student) {
    throw new DomainRuleError('STUDENT_NOT_FOUND', 'Student record not found.', 404);
  }

  if (student.allocatedSeatId) {
    throw new DomainRuleError('ALREADY_ALLOCATED', 'Student already holds a confirmed seat allocation.', 409);
  }

  if (student.applicationStatus !== 'APPROVED' || !student.documentsVerified || !student.isEligibleForAllocation) {
    throw new DomainRuleError(
      'STUDENT_NOT_ELIGIBLE',
      'Application approval, document verification, and eligibility clearance are required before joining the waiting room.',
      403
    );
  }

  const cycle = state.cycles.find((c) => c.id === params.cycleId && c.tenantId === params.tenantId);
  if (!cycle || cycle.status !== 'ACTIVE') {
    throw new DomainRuleError('CYCLE_NOT_ACTIVE', 'Selected allocation cycle is not active.', 400);
  }

  const pool = state.pools.find((p) => p.cycleId === params.cycleId && p.poolCode === params.poolCode);
  if (!pool || !pool.active) {
    throw new DomainRuleError('POOL_NOT_ACTIVE', `Allocation pool ${params.poolCode} is currently inactive.`, 400);
  }

  // Duplicate check within the same pool/cycle
  const existingEntry = state.waitingRoom.find(
    (e) =>
      e.cycleId === params.cycleId &&
      e.poolCode === params.poolCode &&
      e.studentId === params.studentId &&
      (e.status === 'WAITING' || e.status === 'ACTIVE_TURN' || e.status === 'CONFIRMED')
  );
  if (existingEntry) {
    throw new DomainRuleError(
      'DUPLICATE_QUEUE_ENTRY',
      `Student is already registered in the ${params.poolCode} waiting room with status ${existingEntry.status}.`,
      409
    );
  }

  const isPriorityQualified =
    student.quotaCategory !== 'GENERAL' ||
    (student.assignedPriorityRank !== null && student.assignedPriorityRank > 0);

  const deterministicRankScore = computeDeterministicRankScore({
    isPriorityQualified,
    assignedPriorityRank: student.assignedPriorityRank,
    cgpa: student.cgpa,
    academicYear: student.academicYear,
  });

  const newEntry: WaitingRoomEntry = {
    id: `wr_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
    tenantId: params.tenantId,
    cycleId: params.cycleId,
    poolCode: params.poolCode,
    studentId: student.id,
    studentName: student.fullName,
    registrationNumber: student.registrationNumber,
    isPriorityQualified,
    deterministicRankScore,
    queuePosition: state.waitingRoom.filter((e) => e.cycleId === params.cycleId && e.poolCode === params.poolCode && e.status === 'WAITING').length + 1,
    status: 'WAITING',
    joinedAt: new Date().toISOString(),
    turnAssignedAt: null,
    turnExpiresAt: null,
    confirmedSeatId: null,
  };

  state.waitingRoom.push(newEntry);

  // Run rolling refill in case the pool has no active turn yet
  runRollingRefillForPool(state, params.cycleId, params.poolCode);

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    action: 'WAITING_ROOM_JOINED',
    targetResource: `${params.poolCode}:${student.registrationNumber}`,
    organizationalScope: params.tenantId,
    outcome: 'SUCCESS',
    reason: `Joined ${params.poolCode} waiting room (Priority Qualified: ${isPriorityQualified}, Rank Score: ${deterministicRankScore}).`,
  });

  return newEntry;
}

/**
 * Atomic Seat Selection & Confirmation.
 * Validates storage capability contract, active turn ownership, turn expiration,
 * building lifecycle state (must be ACTIVE), gender/room eligibility, seat availability,
 * 20/15/5 capacity rules, and idempotent retry safety.
 */
export function confirmSeatAllocation(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: {
    tenantId: string;
    cycleId: string;
    poolCode: 'GENERAL' | 'MERIT';
    studentId: string;
    seatId: string;
    idempotencyKey?: string;
    nowIso?: string;
  }
): { allocationId: string; seatId: string; roomNumber: string; buildingName: string; idempotentReplay: boolean } {
  const actor = authorizeOperation(state, actorUserId, 'allocation:confirm_seat', {
    targetTenantId: params.tenantId,
    targetStudentId: params.studentId,
  });

  // Storage capability contract guard: refuse production concurrent allocation if storage adapter lacks guarantees
  const activeAdapter = state.storageCapabilities.find((c) => c.provider === state.activeStorageProvider);
  if (activeAdapter && !activeAdapter.supportsConcurrentProductionAllocation) {
    throw new DomainRuleError(
      'UNSAFE_STORAGE_ADAPTER',
      `Active storage adapter (${activeAdapter.displayName}) does not provide atomic concurrent seat-claim guarantees. Use the isolated local transactional engine for dev/test or a trusted server-authoritative backend for production allocation confirmation.`,
      409
    );
  }

  const student = state.students.find((s) => s.id === params.studentId && s.tenantId === params.tenantId);
  if (!student) {
    throw new DomainRuleError('STUDENT_NOT_FOUND', 'Student record not found.', 404);
  }

  // Idempotent retry handling: if student already confirmed this exact seat or same idempotencyKey, return existing success
  const existingEntry = state.waitingRoom.find(
    (e) => e.cycleId === params.cycleId && e.poolCode === params.poolCode && e.studentId === params.studentId
  );

  if (
    existingEntry &&
    existingEntry.status === 'CONFIRMED' &&
    (existingEntry.confirmedSeatId === params.seatId ||
      (params.idempotencyKey && existingEntry.idempotencyKey === params.idempotencyKey))
  ) {
    const confirmedSeat = state.seats.find((s) => s.id === existingEntry.confirmedSeatId);
    const confirmedBldg = state.buildings.find((b) => b.id === confirmedSeat?.buildingId);
    return {
      allocationId: confirmedSeat?.allocationId || 'alloc_idempotent',
      seatId: confirmedSeat?.id || params.seatId,
      roomNumber: confirmedSeat?.roomNumber || '',
      buildingName: confirmedBldg?.name || '',
      idempotentReplay: true,
    };
  }

  if (student.allocatedSeatId) {
    throw new DomainRuleError('STUDENT_ALREADY_ALLOCATED', 'Student already has an active seat allocation.', 409);
  }

  if (!existingEntry || existingEntry.status !== 'ACTIVE_TURN') {
    throw new DomainRuleError(
      'NO_ACTIVE_TURN',
      `Student does not hold an active seat-selection turn in the ${params.poolCode} pool.`,
      403
    );
  }

  const nowIso = params.nowIso || new Date().toISOString();
  if (existingEntry.turnExpiresAt && new Date(nowIso).getTime() >= new Date(existingEntry.turnExpiresAt).getTime()) {
    runRollingRefillForPool(state, params.cycleId, params.poolCode, nowIso);
    throw new DomainRuleError(
      'TURN_EXPIRED',
      'Your seat selection turn has expired. The waiting room has automatically advanced to the next candidate.',
      409
    );
  }

  const cycle = state.cycles.find((c) => c.id === params.cycleId && c.tenantId === params.tenantId);
  if (!cycle || cycle.status !== 'ACTIVE') {
    throw new DomainRuleError('CYCLE_INACTIVE', 'Allocation cycle is no longer active.', 400);
  }

  // Verify 20/15/5 capacity rules
  const cap = evaluateCycleCapacity(cycle);
  if (existingEntry.isPriorityQualified) {
    if (!cap.canAdmitPriorityCandidate) {
      throw new DomainRuleError('CAPACITY_EXHAUSTED', 'Cycle admission capacity (20 places) has been reached.', 409);
    }
  } else {
    if (!cap.canAdmitStandardCandidate) {
      throw new DomainRuleError(
        'STANDARD_CAPACITY_CAPPED',
        'Standard admission capacity (15 places) is full while the 5 reserved priority places remain protected.',
        409
      );
    }
  }

  // Validate Seat, Room, and Building constraints
  const seat = state.seats.find((s) => s.id === params.seatId && s.tenantId === params.tenantId);
  if (!seat) {
    throw new DomainRuleError('SEAT_NOT_FOUND', 'Requested seat does not exist.', 404);
  }

  if (seat.status !== 'AVAILABLE' || seat.occupiedByStudentId !== null) {
    throw new DomainRuleError(
      'SEAT_ALREADY_CLAIMED',
      `Seat ${seat.roomNumber}-${seat.seatLabel} is no longer available.`,
      409
    );
  }

  const room = state.rooms.find((r) => r.id === seat.roomId);
  if (!room || room.status !== 'OPERATIONAL' || room.occupiedCount >= room.capacity) {
    throw new DomainRuleError('ROOM_UNAVAILABLE', 'Room is either at maximum occupancy or out of service.', 409);
  }

  const building = state.buildings.find((b) => b.id === seat.buildingId);
  if (!building || building.lifecycleState !== 'ACTIVE') {
    throw new DomainRuleError(
      'BUILDING_NOT_ACTIVE',
      `Building ${building?.name || seat.buildingId} is in state ${building?.lifecycleState || 'UNKNOWN'} and cannot accept allocations.`,
      409
    );
  }

  if (building.genderPolicy !== 'COED' && building.genderPolicy !== student.gender) {
    throw new DomainRuleError(
      'GENDER_POLICY_MISMATCH',
      `Student gender (${student.gender}) does not match building policy (${building.genderPolicy}).`,
      403
    );
  }

  // Perform Atomic State Transition
  const allocationId = `alloc_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
  seat.status = 'OCCUPIED';
  seat.occupiedByStudentId = student.id;
  seat.allocationId = allocationId;

  room.occupiedCount += 1;
  building.occupiedSeats += 1;

  student.allocatedSeatId = seat.id;
  student.allocatedRoomId = room.id;
  student.allocatedBuildingId = building.id;
  student.allocationConfirmedAt = nowIso;
  student.keyStatus = 'READY';
  student.accommodationHistory.unshift({
    id: `hist_${Date.now()}`,
    action: 'INITIAL_ALLOCATION',
    buildingName: building.name,
    roomNumber: room.roomNumber,
    seatLabel: seat.seatLabel,
    timestamp: nowIso,
    notes: `Confirmed via ${params.poolCode} pool (${existingEntry.isPriorityQualified ? 'Priority' : 'Standard'}).`,
  });

  // Update cycle capacity counters (20 / 15 / 5 rule)
  if (
    cycle.priorityWindowOpen &&
    existingEntry.isPriorityQualified &&
    cycle.admittedPriorityCount < cycle.reservedPriorityPlaces
  ) {
    cycle.admittedPriorityCount += 1;
  } else {
    cycle.admittedStandardCount += 1;
  }
  cycle.totalAdmittedCount = cycle.admittedStandardCount + cycle.admittedPriorityCount;

  // Mark waiting room entry confirmed & clear pool active turn
  existingEntry.status = 'CONFIRMED';
  existingEntry.confirmedSeatId = seat.id;
  existingEntry.idempotencyKey = params.idempotencyKey;

  const pool = state.pools.find((p) => p.cycleId === params.cycleId && p.poolCode === params.poolCode);
  if (pool && pool.activeTurnStudentId === student.id) {
    pool.activeTurnStudentId = null;
    pool.turnStartedAt = null;
    pool.turnExpiresAt = null;
  }

  // Trigger rolling refill to immediately advance the next eligible candidate in this pool
  runRollingRefillForPool(state, params.cycleId, params.poolCode, nowIso);

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    action: 'ALLOCATION_CONFIRMED',
    targetResource: `${building.code}:${room.roomNumber}-${seat.seatLabel}`,
    organizationalScope: `${params.tenantId}/${building.id}`,
    outcome: 'SUCCESS',
    reason: `Confirmed seat ${room.roomNumber}-${seat.seatLabel} for ${student.fullName} (${student.registrationNumber}). Cycle admitted: ${cycle.totalAdmittedCount}/${cycle.maxTotalAdmissions}.`,
    afterState: {
      allocationId,
      studentId: student.id,
      seatId: seat.id,
      admittedStandard: cycle.admittedStandardCount,
      admittedPriority: cycle.admittedPriorityCount,
    },
  });

  return {
    allocationId,
    seatId: seat.id,
    roomNumber: room.roomNumber,
    buildingName: building.name,
    idempotentReplay: false,
  };
}

/**
 * Toggles the Priority Window on an Allocation Cycle.
 * When closed, unused reserved priority places are released to the general pool while keeping total cap at 20.
 */
export function setPriorityWindowState(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: { tenantId: string; cycleId: string; priorityWindowOpen: boolean }
): AllocationCycle {
  const actor = authorizeOperation(state, actorUserId, 'allocation:configure_cycle', {
    targetTenantId: params.tenantId,
  });

  const cycle = state.cycles.find((c) => c.id === params.cycleId && c.tenantId === params.tenantId);
  if (!cycle) {
    throw new DomainRuleError('CYCLE_NOT_FOUND', 'Allocation cycle not found.', 404);
  }

  const prevOpen = cycle.priorityWindowOpen;
  cycle.priorityWindowOpen = params.priorityWindowOpen;

  // Run rolling refill across active pools in case closing the priority window unlocked seats for standard candidates
  for (const pool of state.pools.filter((p) => p.cycleId === cycle.id && p.active)) {
    runRollingRefillForPool(state, cycle.id, pool.poolCode);
  }

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    action: params.priorityWindowOpen ? 'PRIORITY_WINDOW_OPENED' : 'PRIORITY_WINDOW_CLOSED_CAPACITY_RELEASED',
    targetResource: cycle.id,
    organizationalScope: params.tenantId,
    outcome: 'SUCCESS',
    reason: params.priorityWindowOpen
      ? 'Protected 5 priority places enforced; standard admissions capped at 15.'
      : 'Priority window closed; unused reserved places released to standard pool within 20 total cap.',
    beforeState: { priorityWindowOpen: prevOpen },
    afterState: { priorityWindowOpen: cycle.priorityWindowOpen },
  });

  return cycle;
}

/**
 * Building Lifecycle Management:
 * Hostel Office proposes (PROPOSED -> SUBMITTED).
 * Only Chief Warden approves/activates (SUBMITTED -> APPROVED -> ACTIVE or REJECTED/INACTIVE).
 */
export function transitionBuildingLifecycle(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: {
    tenantId: string;
    buildingId: string;
    targetState: BuildingLifecycleState;
    reason: string;
  }
): HostelBuilding {
  const building = state.buildings.find((b) => b.id === params.buildingId && b.tenantId === params.tenantId);
  if (!building) {
    throw new DomainRuleError('BUILDING_NOT_FOUND', 'Building not found.', 404);
  }

  // Submitting a proposal requires building:propose; approving/activating/rejecting requires building:approve
  const requiredPerm: PermissionKey =
    params.targetState === 'SUBMITTED' || params.targetState === 'PROPOSED'
      ? 'building:propose'
      : 'building:approve';

  const actor = authorizeOperation(state, actorUserId, requiredPerm, {
    targetTenantId: params.tenantId,
  });

  // Prevent Hostel Office from approving its own building proposal
  if (
    (params.targetState === 'APPROVED' || params.targetState === 'ACTIVE') &&
    actor.canonicalRole === 'HOSTEL_OFFICE'
  ) {
    throw new DomainRuleError(
      'SEPARATION_OF_DUTIES_VIOLATION',
      'Hostel Office can propose and submit buildings, but cannot approve or activate its own proposal.',
      403
    );
  }

  // Validate state machine transition
  const validTransitions: Record<BuildingLifecycleState, BuildingLifecycleState[]> = {
    DRAFT: ['PROPOSED', 'SUBMITTED', 'ARCHIVED'],
    PROPOSED: ['SUBMITTED', 'ARCHIVED'],
    SUBMITTED: ['APPROVED', 'REJECTED'],
    APPROVED: ['ACTIVE', 'INACTIVE', 'RESERVED', 'RESTRICTED'],
    ACTIVE: ['INACTIVE', 'RESERVED', 'RESTRICTED', 'RETIRED'],
    RESERVED: ['ACTIVE', 'INACTIVE', 'RESTRICTED'],
    RESTRICTED: ['ACTIVE', 'INACTIVE'],
    REJECTED: ['PROPOSED', 'SUBMITTED', 'ARCHIVED'],
    INACTIVE: ['ACTIVE', 'RETIRED', 'ARCHIVED'],
    RETIRED: ['ARCHIVED'],
    ARCHIVED: [],
  };

  if (!validTransitions[building.lifecycleState].includes(params.targetState)) {
    throw new DomainRuleError(
      'INVALID_BUILDING_TRANSITION',
      `Cannot transition building from ${building.lifecycleState} directly to ${params.targetState}.`,
      400
    );
  }

  // Allocation Protection Guard: block deactivating a building that still has occupied beds
  if (params.targetState === 'INACTIVE') {
    const activeOccupiedCount = state.seats.filter(
      (s) => s.buildingId === building.id && s.status === 'OCCUPIED' && s.occupiedByStudentId !== null
    ).length;
    if (activeOccupiedCount > 0 || building.occupiedSeats > 0) {
      throw new DomainRuleError(
        'OCCUPIED_BUILDING_DEACTIVATION_BLOCKED',
        `Cannot deactivate building '${building.name}' while ${Math.max(activeOccupiedCount, building.occupiedSeats)} student bed(s) remain actively occupied. Reassign or discharge all residents before deactivating.`,
        409
      );
    }
  }

  const prevState = building.lifecycleState;
  building.lifecycleState = params.targetState;
  building.decisionReason = params.reason;
  building.updatedAt = new Date().toISOString();
  if (params.targetState === 'APPROVED' || params.targetState === 'ACTIVE') {
    building.approvedByUserId = actor.id;
  }

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    action: `BUILDING_LIFECYCLE_${params.targetState}`,
    targetResource: `${building.id} (${building.name})`,
    organizationalScope: params.tenantId,
    outcome: 'SUCCESS',
    reason: params.reason,
    beforeState: { lifecycleState: prevState },
    afterState: { lifecycleState: building.lifecycleState },
  });

  return building;
}

/**
 * Revokes a Warden and cascades revocation to any subordinate Deputy Warden,
 * updating authorityEdges, reportingEdges, and incrementing sessionVersion for immediate session invalidation.
 */
export function revokeWardenAuthority(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: { tenantId: string; wardenUserId: string; reason: string }
): { revokedWardenId: string; cascadedDeputyIds: string[] } {
  const actor = authorizeOperation(state, actorUserId, 'warden:revoke', {
    targetTenantId: params.tenantId,
  });

  const warden = state.users.find(
    (u) => u.id === params.wardenUserId && u.tenantId === params.tenantId && u.canonicalRole === 'WARDEN'
  );
  if (!warden) {
    throw new DomainRuleError('WARDEN_NOT_FOUND', 'Target Warden user record not found.', 404);
  }

  const nowIso = new Date().toISOString();
  warden.active = false;
  warden.revokedAt = nowIso;
  warden.sessionVersion = (warden.sessionVersion || 1) + 1;

  // Clear building assignment
  const building = state.buildings.find((b) => b.assignedWardenId === warden.id);
  if (building) {
    building.assignedWardenId = null;
    building.assignedDeputyWardenId = null;
  }

  // Cascade revocation to all Deputy Wardens supervised by this Warden
  const cascadedDeputyIds: string[] = [];
  for (const user of state.users) {
    if (
      user.tenantId === params.tenantId &&
      user.canonicalRole === 'DEPUTY_WARDEN' &&
      user.supervisingWardenId === warden.id &&
      user.active
    ) {
      user.active = false;
      user.revokedAt = nowIso;
      user.sessionVersion = (user.sessionVersion || 1) + 1;
      cascadedDeputyIds.push(user.id);
    }
  }

  const allRevokedIds = new Set([warden.id, ...cascadedDeputyIds]);
  if (state.authorityEdges) {
    for (const edge of state.authorityEdges) {
      if (allRevokedIds.has(edge.principalUserId) && edge.active) {
        edge.active = false;
        edge.revokedAt = nowIso;
      }
    }
  }
  if (state.reportingEdges) {
    for (const edge of state.reportingEdges) {
      if ((allRevokedIds.has(edge.subordinateUserId) || allRevokedIds.has(edge.supervisorUserId)) && edge.active) {
        edge.active = false;
      }
    }
  }

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    action: 'WARDEN_REVOKED_WITH_DEPUTY_CASCADE',
    targetResource: warden.id,
    organizationalScope: params.tenantId,
    outcome: 'SUCCESS',
    reason: `${params.reason}. Cascaded revocation to ${cascadedDeputyIds.length} subordinate Deputy Warden(s).`,
    beforeState: { wardenActive: true, activeDeputies: cascadedDeputyIds },
    afterState: { wardenActive: false, cascadedRevokedDeputies: cascadedDeputyIds },
  });

  return { revokedWardenId: warden.id, cascadedDeputyIds };
}

/**
 * Warden review and override of a Deputy Warden's action.
 * Preserves the original action in the record and append-only audit trail.
 */
export function overrideDeputyAction(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: {
    tenantId: string;
    deputyActionId: string;
    decision: 'WARDEN_APPROVED' | 'WARDEN_OVERRIDDEN';
    overrideReason: string;
    overrideOutcome: string;
  }
) {
  const actionRecord = state.deputyActions.find(
    (a) => a.id === params.deputyActionId && a.tenantId === params.tenantId
  );
  if (!actionRecord) {
    throw new DomainRuleError('DEPUTY_ACTION_NOT_FOUND', 'Deputy action record not found.', 404);
  }

  const actor = authorizeOperation(state, actorUserId, 'deputy:override', {
    targetTenantId: params.tenantId,
    targetBuildingId: actionRecord.buildingId,
  });

  const previousStatus = actionRecord.status;
  actionRecord.status = params.decision;
  actionRecord.overriddenByWardenId = actor.id;
  actionRecord.overrideReason = params.overrideReason;
  actionRecord.overrideOutcome = params.overrideOutcome;
  actionRecord.reviewedAt = new Date().toISOString();

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    action: `DEPUTY_ACTION_${params.decision}`,
    targetResource: `${actionRecord.id} (Deputy: ${actionRecord.deputyName})`,
    organizationalScope: `${params.tenantId}/${actionRecord.buildingId}`,
    outcome: params.decision === 'WARDEN_OVERRIDDEN' ? 'OVERRIDDEN' : 'SUCCESS',
    reason: params.overrideReason,
    beforeState: {
      status: previousStatus,
      originalOutcome: actionRecord.originalOutcome,
      actingDeputyId: actionRecord.deputyUserId,
    },
    afterState: {
      status: actionRecord.status,
      originalOutcomePreserved: actionRecord.originalOutcome,
      overrideOutcome: actionRecord.overrideOutcome,
      reviewedByWardenId: actor.id,
    },
  });

  return actionRecord;
}

/**
 * Executes a Room Change Transfer:
 * Releases old seat, assigns new seat, updates occupancy counts, and preserves historical transfer log.
 */
export function approveRoomChangeTransfer(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: {
    tenantId: string;
    roomChangeId: string;
    decision: 'APPROVED' | 'REJECTED';
    decisionNotes: string;
  }
) {
  const req = state.roomChanges.find((r) => r.id === params.roomChangeId && r.tenantId === params.tenantId);
  if (!req) {
    throw new DomainRuleError('ROOM_CHANGE_NOT_FOUND', 'Room change request not found.', 404);
  }
  if (req.status !== 'PENDING') {
    throw new DomainRuleError('ROOM_CHANGE_ALREADY_DECIDED', 'Room change request has already been processed.', 409);
  }

  const actor = authorizeOperation(state, actorUserId, 'room_change:approve', {
    targetTenantId: params.tenantId,
    targetBuildingId: req.currentBuildingId,
  });

  const nowIso = new Date().toISOString();
  if (params.decision === 'REJECTED') {
    req.status = 'REJECTED';
    req.reviewedByUserId = actor.id;
    req.decisionNotes = params.decisionNotes;
    req.decidedAt = nowIso;
    return req;
  }

  const student = state.students.find((s) => s.id === req.studentId && s.tenantId === params.tenantId);
  const oldSeat = state.seats.find((s) => s.id === req.currentSeatId);
  const newSeat = state.seats.find((s) => s.id === req.targetSeatId);

  if (!student || !oldSeat || !newSeat) {
    throw new DomainRuleError('TRANSFER_RESOURCE_MISSING', 'Student, origin seat, or destination seat not found.', 404);
  }
  if (newSeat.status !== 'AVAILABLE' || newSeat.occupiedByStudentId !== null) {
    throw new DomainRuleError('TARGET_SEAT_UNAVAILABLE', 'Requested destination seat is no longer vacant.', 409);
  }

  const oldRoom = state.rooms.find((r) => r.id === oldSeat.roomId);
  const newRoom = state.rooms.find((r) => r.id === newSeat.roomId);
  const oldBldg = state.buildings.find((b) => b.id === oldSeat.buildingId);
  const newBldg = state.buildings.find((b) => b.id === newSeat.buildingId);

  // Release old seat
  oldSeat.status = 'AVAILABLE';
  oldSeat.occupiedByStudentId = null;
  oldSeat.allocationId = null;
  if (oldRoom && oldRoom.occupiedCount > 0) oldRoom.occupiedCount -= 1;
  if (oldBldg && oldBldg.occupiedSeats > 0) oldBldg.occupiedSeats -= 1;

  // Occupy new seat
  const transferAllocId = `alloc_xfer_${Date.now()}`;
  newSeat.status = 'OCCUPIED';
  newSeat.occupiedByStudentId = student.id;
  newSeat.allocationId = transferAllocId;
  if (newRoom) newRoom.occupiedCount += 1;
  if (newBldg) newBldg.occupiedSeats += 1;

  student.allocatedSeatId = newSeat.id;
  student.allocatedRoomId = newSeat.roomId;
  student.allocatedBuildingId = newSeat.buildingId;
  // Preserve historical allocation record and prepend transfer event
  student.accommodationHistory.unshift({
    id: `hist_${Date.now()}`,
    action: 'ROOM_TRANSFER',
    buildingName: newBldg?.name || newSeat.buildingId,
    roomNumber: newSeat.roomNumber,
    seatLabel: newSeat.seatLabel,
    timestamp: nowIso,
    notes: `Transferred from ${oldSeat.roomNumber}-${oldSeat.seatLabel} to ${newSeat.roomNumber}-${newSeat.seatLabel}. ${params.decisionNotes}`,
  });

  req.status = 'APPROVED';
  req.reviewedByUserId = actor.id;
  req.decisionNotes = params.decisionNotes;
  req.decidedAt = nowIso;

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    action: 'ROOM_CHANGE_TRANSFER_COMPLETED',
    targetResource: `${student.registrationNumber}: ${oldSeat.roomNumber}-${oldSeat.seatLabel} -> ${newSeat.roomNumber}-${newSeat.seatLabel}`,
    organizationalScope: `${params.tenantId}/${req.currentBuildingId}`,
    outcome: 'SUCCESS',
    reason: params.decisionNotes,
    beforeState: { seatId: oldSeat.id, roomNumber: oldSeat.roomNumber },
    afterState: { seatId: newSeat.id, roomNumber: newSeat.roomNumber },
  });

  return req;
}

/**
 * Validates and applies Platform Identity & Tenant Branding updates without breaking
 * stable internal IDs, permissions, URLs, allocations, or audit history.
 */
export function validateAndApplyBrandingConfig(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: {
    tenantId: string;
    platformUpdates?: Partial<Pick<PlatformIdentityConfig, 'productName' | 'productTagline' | 'logoMonogram' | 'loginPageTitle' | 'loginPageSubtitle' | 'emailSenderName' | 'customDomainPrimary'>>;
    tenantUpdates?: Partial<Pick<TenantBrandingConfig, 'institutionName' | 'systemDisplayName' | 'institutionLogoText' | 'primaryColorHex' | 'accentColorHex' | 'customDomain' | 'terminology' | 'roleLabels' | 'navigationLabels' | 'enabledModules'>>;
    dryRunOnly?: boolean;
  }
): ConfigurationDraftValidation {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (params.platformUpdates) {
    authorizeOperation(state, actorUserId, 'platform:configure_identity', {
      targetTenantId: params.tenantId,
    });
    if (params.platformUpdates.productName !== undefined && params.platformUpdates.productName.trim().length < 2) {
      errors.push('Platform product name must be at least 2 characters.');
    }
  }

  if (params.tenantUpdates) {
    authorizeOperation(state, actorUserId, 'tenant:configure_branding', {
      targetTenantId: params.tenantId,
    });
    if (params.tenantUpdates.institutionName !== undefined && params.tenantUpdates.institutionName.trim().length < 3) {
      errors.push('Institution display name must be at least 3 characters.');
    }
    if (params.tenantUpdates.systemDisplayName !== undefined && params.tenantUpdates.systemDisplayName.trim().length < 2) {
      errors.push('Institution system display title must be at least 2 characters.');
    }
  }

  const tenant = state.tenants.find((t) => t.tenantId === params.tenantId);
  if (params.tenantUpdates && !tenant) {
    errors.push(`Tenant ${params.tenantId} not found.`);
  }

  const affectedUsersCount = state.users.filter((u) => u.tenantId === params.tenantId).length;
  const affectedBuildingsCount = state.buildings.filter((b) => b.tenantId === params.tenantId).length;
  const activeAllocationTurnsCount = state.waitingRoom.filter(
    (w) => w.tenantId === params.tenantId && w.status === 'ACTIVE_TURN'
  ).length;

  if (activeAllocationTurnsCount > 0 && params.tenantUpdates?.enabledModules?.allocationEngine === false) {
    errors.push(
      `Cannot disable Allocation Engine module while ${activeAllocationTurnsCount} student(s) hold an active seat-selection turn.`
    );
  }

  const validation: ConfigurationDraftValidation = {
    valid: errors.length === 0,
    errors,
    warnings,
    impactSummary: {
      affectedUsersCount,
      affectedBuildingsCount,
      activeAllocationTurnsCount,
      requiresExecutiveApproval: false,
      preservesInternalIds: true,
    },
  };

  if (!validation.valid || params.dryRunOnly || (params.tenantUpdates && !tenant)) {
    return validation;
  }

  const actor = state.users.find((u) => u.id === actorUserId)!;
  const nowIso = new Date().toISOString();

  if (params.platformUpdates) {
    const beforePlat = {
      productName: state.platformIdentity.productName,
      logoMonogram: state.platformIdentity.logoMonogram,
    };
    Object.assign(state.platformIdentity, params.platformUpdates, {
      updatedAt: nowIso,
      updatedBy: actor.id,
      version: state.platformIdentity.version + 1,
    });

    appendAuditEvent(state, {
      tenantId: params.tenantId,
      category: 'DEVELOPER_ACTIVITY',
      actor,
      actingAuthority: 'PLATFORM_DEVELOPER',
      action: 'PLATFORM_DISPLAY_IDENTITY_UPDATED',
      targetResource: state.platformIdentity.internalPlatformId,
      organizationalScope: 'PLATFORM_GLOBAL',
      outcome: 'SUCCESS',
      reason: `Updated platform display identity to "${state.platformIdentity.productName}" while preserving internalPlatformId ${state.platformIdentity.internalPlatformId}.`,
      beforeState: beforePlat,
      afterState: {
        productName: state.platformIdentity.productName,
        internalPlatformId: state.platformIdentity.internalPlatformId,
        version: state.platformIdentity.version,
      },
    });
  }

  if (params.tenantUpdates && tenant) {
    const beforeTenant = {
      institutionName: tenant.institutionName,
      systemDisplayName: tenant.systemDisplayName,
    };
    if (params.tenantUpdates.terminology) {
      tenant.terminology = { ...tenant.terminology, ...params.tenantUpdates.terminology };
    }
    if (params.tenantUpdates.roleLabels) {
      tenant.roleLabels = { ...tenant.roleLabels, ...params.tenantUpdates.roleLabels };
    }
    if (params.tenantUpdates.navigationLabels) {
      tenant.navigationLabels = { ...tenant.navigationLabels, ...params.tenantUpdates.navigationLabels };
    }
    if (params.tenantUpdates.enabledModules) {
      tenant.enabledModules = { ...tenant.enabledModules, ...params.tenantUpdates.enabledModules };
    }
    const {
      terminology: _terminology,
      roleLabels: _roleLabels,
      navigationLabels: _navigationLabels,
      enabledModules: _enabledModules,
      ...scalarUpdates
    } = params.tenantUpdates;
    Object.assign(tenant, scalarUpdates, {
      updatedAt: nowIso,
      version: tenant.version + 1,
    });

    appendAuditEvent(state, {
      tenantId: params.tenantId,
      category: 'INSTITUTIONAL_AUDIT',
      actor,
      action: 'TENANT_BRANDING_AND_TERMINOLOGY_UPDATED',
      targetResource: tenant.tenantId,
      organizationalScope: tenant.tenantId,
      outcome: 'SUCCESS',
      reason: `Updated tenant display identity to "${tenant.systemDisplayName}" (${tenant.institutionName}) without altering internal IDs or audit references.`,
      beforeState: beforeTenant,
      afterState: {
        tenantId: tenant.tenantId,
        institutionName: tenant.institutionName,
        systemDisplayName: tenant.systemDisplayName,
        version: tenant.version,
      },
    });
  }

  return validation;
}

/**
 * Switches active Storage Adapter after checking capability contracts.
 */
export function switchStorageProvider(
  state: PlatformStateSnapshot,
  actorUserId: string,
  provider: StorageProviderType
) {
  const actor = state.users.find((u) => u.id === actorUserId);
  if (!actor) {
    throw new DomainRuleError('AUTH_REQUIRED', 'Authentication required.', 401);
  }
  const contract = state.storageCapabilities.find((c) => c.provider === provider);
  if (!contract) {
    throw new DomainRuleError('UNKNOWN_PROVIDER', `Storage provider ${provider} is not registered.`, 400);
  }

  const prev = state.activeStorageProvider;
  state.activeStorageProvider = provider;

  appendAuditEvent(state, {
    tenantId: actor.tenantId,
    category: 'DATA_GOVERNANCE',
    actor,
    action: 'STORAGE_ADAPTER_SWITCHED',
    targetResource: `database_provider:${provider}`,
    organizationalScope: 'PLATFORM_INFRASTRUCTURE',
    outcome: 'SUCCESS',
    reason: `Switched storage adapter from ${prev} to ${provider} (Concurrent allocation safe: ${contract.supportsConcurrentProductionAllocation}).`,
    beforeState: { activeStorageProvider: prev },
    afterState: {
      activeStorageProvider: provider,
      supportsConcurrentProductionAllocation: contract.supportsConcurrentProductionAllocation,
    },
  });

  return contract;
}

export * from './revisionEngine';

