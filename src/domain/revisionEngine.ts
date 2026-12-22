/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Transactional Revision Publishing, Allocation Protection & Five-Graph Validation Engine.
 *
 * Governing Principle:
 * "The visual editor is never the authority. The database and domain rules are the authority;
 *  the editor is simply the interface through which authorized people propose and manage changes."
 */

import crypto from 'crypto';
import {
  ActiveEditorPresence,
  AllocationConflictResolution,
  AllocationImpactItem,
  AuthorityAssignmentEdge,
  FloorPlanRevision,
  HierarchyRevision,
  OrganizationalUnitNode,
  PermissionKey,
  PlatformStateSnapshot,
  ReportingRelationshipEdge,
  RevisionLifecycleState,
  RevisionValidationReport,
  RoleDisplayDefinition,
  RoomRecord,
  SeatRecord,
} from './types';
import { appendAuditEvent, authorizeOperation, DomainRuleError } from './engine';

/**
 * Computes a deterministic cryptographic hash of the authoritative live rooms and seats on a floor.
 * Used for base-revision optimistic concurrency and stale-snapshot detection at approval & publish time.
 */
export function computeLiveFloorHash(state: PlatformStateSnapshot, floorId: string): string {
  const liveRooms = state.rooms
    .filter((r) => r.floorId === floorId)
    .map((r) => ({
      id: r.id,
      roomNumber: r.roomNumber,
      capacity: r.capacity,
      occupiedCount: r.occupiedCount,
      status: r.status,
      svgBounds: r.svgBounds,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));

  const liveSeats = state.seats
    .filter((s) => s.floorId === floorId)
    .map((s) => ({
      id: s.id,
      roomId: s.roomId,
      seatLabel: s.seatLabel,
      status: s.status,
      occupiedByStudentId: s.occupiedByStudentId,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));

  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ floorId, liveRooms, liveSeats }))
    .digest('hex')
    .slice(0, 16);
}

/**
 * Computes a deterministic cryptographic hash of the authoritative live organizational hierarchy,
 * custom roles, reporting lines, and authority assignments for a tenant.
 */
export function computeLiveHierarchyHash(state: PlatformStateSnapshot, tenantId: string): string {
  const units = state.orgUnits
    .filter((u) => u.tenantId === tenantId)
    .map((u) => ({ id: u.id, parentId: u.parentId, code: u.code, name: u.name, active: u.active }))
    .sort((a, b) => a.id.localeCompare(b.id));

  const reporting = (state.reportingEdges || [])
    .filter((e) => e.tenantId === tenantId && e.active)
    .map((e) => ({ id: e.id, sub: e.subordinateUserId, sup: e.supervisorUserId }))
    .sort((a, b) => a.id.localeCompare(b.id));

  const authority = (state.authorityEdges || [])
    .filter((e) => e.tenantId === tenantId && e.active)
    .map((e) => ({ id: e.id, user: e.principalUserId, role: e.internalRoleId, target: e.scopeTargetId }))
    .sort((a, b) => a.id.localeCompare(b.id));

  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ tenantId, units, reporting, authority }))
    .digest('hex')
    .slice(0, 16);
}

/**
 * Untrusted SVG Sanitizer.
 * Treats imported SVG payloads as untrusted input: blocks or strips <script>, <foreignObject>,
 * inline on* event handlers, external references (http/https/javascript:), and unsafe tags.
 */
export function sanitizeImportedSvg(rawSvg: string): {
  sanitizedSvg: string;
  removedThreats: string[];
  safe: boolean;
} {
  const removedThreats: string[] = [];
  let working = String(rawSvg || '');

  const checks: { pattern: RegExp; label: string }[] = [
    { pattern: /<\s*script[\s\S]*?>[\s\S]*?<\s*\/\s*script\s*>/gi, label: 'EMBEDDED_SCRIPT_TAG' },
    { pattern: /<\s*script[^>]*\/?>/gi, label: 'SELF_CLOSING_SCRIPT_TAG' },
    { pattern: /<\s*foreignObject[\s\S]*?>[\s\S]*?<\s*\/\s*foreignObject\s*>/gi, label: 'FOREIGN_OBJECT_TAG' },
    { pattern: /<\s*(iframe|object|embed|handler)[^>]*>([\s\S]*?<\s*\/\s*\1\s*>)?/gi, label: 'EMBEDDED_ACTIVE_OBJECT' },
    { pattern: /<\s*(animate|animateMotion|animateTransform|set)[^>]*\battributeName\s*=\s*["']?\s*(href|xlink:href|on[a-z]+)[^>]*(?:\/>|>[\s\S]*?<\s*\/\s*\1\s*>)/gi, label: 'ANIMATION_ATTRIBUTE_INJECTION' },
    { pattern: /\bon[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, label: 'INLINE_EVENT_HANDLER' },
    { pattern: /\bsrcdoc\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, label: 'SRCDOC_ATTRIBUTE' },
    { pattern: /(?:xlink:href|href|src)\s*=\s*(?:"\s*(?:javascript:|vbscript:|data:text\/html|data:image\/svg\+xml|https?:\/\/)[^"]*"|'\s*(?:javascript:|vbscript:|data:text\/html|data:image\/svg\+xml|https?:\/\/)[^']*'|[^\s"'>]*(?:javascript:|vbscript:|data:text\/html|data:image\/svg\+xml|https?:\/\/)[^\s>]*)/gi, label: 'UNTRUSTED_EXTERNAL_OR_JS_HREF' },
    { pattern: /<\s*use\b[^>]*\b(?:xlink:href|href)\s*=\s*["']\s*(?!#)[^"']*["'][^>]*>/gi, label: 'EXTERNAL_SVG_USE_REF' },
    { pattern: /@import\b[^;]*;|expression\s*\([^)]*\)|url\s*\(\s*["']?\s*(?:javascript:|data:text\/html|https?:\/\/)[^)]*\)/gi, label: 'CSS_EXECUTION_OR_EXTERNAL_URL' },
  ];

  for (const check of checks) {
    if (check.pattern.test(working)) {
      removedThreats.push(check.label);
      working = working.replace(check.pattern, '');
    }
  }

  return {
    sanitizedSvg: working.trim(),
    removedThreats,
    safe: removedThreats.length === 0,
  };
}

/**
 * Validates a Floor Plan Revision against:
 * 1. Geometric bounds, minimum room dimensions, and room bounding-box overlaps.
 * 2. Room capacity vs. seat count consistency and stable internal ID integrity.
 * 3. Allocation & Occupancy Protection Guard:
 *    - Detects if a room with N occupied beds in live state has its capacity reduced to K < N.
 *    - Detects if any currently occupied seat or occupied room is removed or taken out of service.
 *    - Verifies whether attached conflictResolutions provide valid, vacant replacement seats.
 */
export function validateFloorPlanRevision(
  state: PlatformStateSnapshot,
  params: {
    tenantId: string;
    buildingId: string;
    floorId: string;
    proposedRooms: RoomRecord[];
    proposedSeats: SeatRecord[];
    conflictResolutions?: AllocationConflictResolution[];
  }
): RevisionValidationReport {
  const geometryErrors: string[] = [];
  const overlapConflicts: string[] = [];
  const allocationImpacts: AllocationImpactItem[] = [];
  const resolutions = params.conflictResolutions || [];

  const liveFloorHash = computeLiveFloorHash(state, params.floorId);

  // 1. Validate room geometry and uniqueness
  const seenRoomNumbers = new Set<string>();
  const seenRoomIds = new Set<string>();

  for (const room of params.proposedRooms) {
    if (!room.id || !room.id.trim()) {
      geometryErrors.push('Every room must retain a non-empty stable internal room ID.');
    }
    if (seenRoomIds.has(room.id)) {
      geometryErrors.push(`Duplicate internal room ID detected: ${room.id}.`);
    }
    seenRoomIds.add(room.id);

    const normNum = (room.roomNumber || '').trim().toUpperCase();
    if (!normNum) {
      geometryErrors.push(`Room ${room.id} is missing a display room number.`);
    } else if (seenRoomNumbers.has(normNum)) {
      geometryErrors.push(`Duplicate room number '${normNum}' on the same floor.`);
    }
    seenRoomNumbers.add(normNum);

    if (room.capacity < 1 || room.capacity > 8) {
      geometryErrors.push(`Room ${room.roomNumber} capacity (${room.capacity}) must be between 1 and 8 beds.`);
    }

    const b = room.svgBounds;
    if (!b || b.width < 40 || b.height < 40 || b.x < 0 || b.y < 0 || b.x + b.width > 1200 || b.y + b.height > 800) {
      geometryErrors.push(
        `Room ${room.roomNumber} has invalid or out-of-canvas SVG bounds (x:${b?.x}, y:${b?.y}, w:${b?.width}, h:${b?.height}).`
      );
    }

    const seatsForRoom = params.proposedSeats.filter((s) => s.roomId === room.id);
    if (seatsForRoom.length !== room.capacity) {
      geometryErrors.push(
        `Room ${room.roomNumber} declares capacity ${room.capacity} but contains ${seatsForRoom.length} configured seat objects.`
      );
    }
  }

  // 2. Check pairwise room bounding-box overlaps
  for (let i = 0; i < params.proposedRooms.length; i++) {
    for (let j = i + 1; j < params.proposedRooms.length; j++) {
      const rA = params.proposedRooms[i];
      const rB = params.proposedRooms[j];
      const a = rA.svgBounds;
      const b = rB.svgBounds;
      if (!a || !b) continue;

      const overlapsX = a.x < b.x + b.width && a.x + a.width > b.x;
      const overlapsY = a.y < b.y + b.height && a.y + a.height > b.y;
      if (overlapsX && overlapsY) {
        overlapConflicts.push(
          `Geometric overlap detected between Room ${rA.roomNumber} (${rA.id}) and Room ${rB.roomNumber} (${rB.id}).`
        );
      }
    }
  }

  // 3. Allocation & Occupancy Protection Guard against Authoritative Live State
  const liveFloorRooms = state.rooms.filter((r) => r.floorId === params.floorId && r.tenantId === params.tenantId);
  const liveFloorSeats = state.seats.filter((s) => s.floorId === params.floorId && s.tenantId === params.tenantId);

  for (const liveRoom of liveFloorRooms) {
    const occupiedSeatsInLiveRoom = liveFloorSeats.filter(
      (s) => s.roomId === liveRoom.id && s.status === 'OCCUPIED' && s.occupiedByStudentId !== null
    );
    if (occupiedSeatsInLiveRoom.length === 0) continue;

    const proposedRoom = params.proposedRooms.find((r) => r.id === liveRoom.id);
    if (!proposedRoom || proposedRoom.status === 'OUT_OF_SERVICE') {
      // Entire occupied room removed or placed out of service
      for (const occSeat of occupiedSeatsInLiveRoom) {
        const stu = state.students.find((st) => st.id === occSeat.occupiedByStudentId);
        allocationImpacts.push({
          impactId: `imp_room_${liveRoom.id}_${occSeat.id}`,
          severity: 'BLOCKING',
          conflictType: 'OCCUPIED_ROOM_REMOVED',
          roomId: liveRoom.id,
          roomNumber: liveRoom.roomNumber,
          seatId: occSeat.id,
          seatLabel: occSeat.seatLabel,
          affectedStudentId: occSeat.occupiedByStudentId || undefined,
          affectedStudentName: stu?.fullName || 'Occupied Resident',
          affectedRegistrationNumber: stu?.registrationNumber || 'UNKNOWN',
          description: `Room ${liveRoom.roomNumber} is currently occupied by ${stu?.fullName || occSeat.occupiedByStudentId} (Seat ${occSeat.seatLabel}) and cannot be removed or taken out of service without an authorized seat reassignment.`,
          requiresResolution: true,
        });
      }
      continue;
    }

    // Check if room capacity was reduced below active occupied count
    if (proposedRoom.capacity < occupiedSeatsInLiveRoom.length) {
      // Identify which occupied seats are displaced
      const displacedSeats = occupiedSeatsInLiveRoom.filter(
        (liveSeat) => !params.proposedSeats.some((ps) => ps.id === liveSeat.id && ps.roomId === liveRoom.id)
      );
      const affectedList = displacedSeats.length > 0 ? displacedSeats : occupiedSeatsInLiveRoom.slice(proposedRoom.capacity);

      for (const occSeat of affectedList) {
        const stu = state.students.find((st) => st.id === occSeat.occupiedByStudentId);
        allocationImpacts.push({
          impactId: `imp_cap_${liveRoom.id}_${occSeat.id}`,
          severity: 'BLOCKING',
          conflictType: 'CAPACITY_REDUCED_BELOW_OCCUPANCY',
          roomId: liveRoom.id,
          roomNumber: liveRoom.roomNumber,
          seatId: occSeat.id,
          seatLabel: occSeat.seatLabel,
          affectedStudentId: occSeat.occupiedByStudentId || undefined,
          affectedStudentName: stu?.fullName || 'Occupied Resident',
          affectedRegistrationNumber: stu?.registrationNumber || 'UNKNOWN',
          description: `Room ${liveRoom.roomNumber} has ${occupiedSeatsInLiveRoom.length} occupied beds in live state, so reducing capacity to ${proposedRoom.capacity} displaces ${stu?.fullName || occSeat.occupiedByStudentId} (Seat ${occSeat.seatLabel}).`,
          requiresResolution: true,
        });
      }
    } else {
      // Even if capacity >= occupied count, check if any specific occupied seat ID was removed
      for (const occSeat of occupiedSeatsInLiveRoom) {
        const stillExists = params.proposedSeats.find((ps) => ps.id === occSeat.id && ps.roomId === liveRoom.id);
        if (!stillExists || stillExists.status === 'MAINTENANCE') {
          const stu = state.students.find((st) => st.id === occSeat.occupiedByStudentId);
          allocationImpacts.push({
            impactId: `imp_seat_${occSeat.id}`,
            severity: 'BLOCKING',
            conflictType: 'OCCUPIED_SEAT_REMOVED',
            roomId: liveRoom.id,
            roomNumber: liveRoom.roomNumber,
            seatId: occSeat.id,
            seatLabel: occSeat.seatLabel,
            affectedStudentId: occSeat.occupiedByStudentId || undefined,
            affectedStudentName: stu?.fullName || 'Occupied Resident',
            affectedRegistrationNumber: stu?.registrationNumber || 'UNKNOWN',
            description: `Occupied Seat ${liveRoom.roomNumber}-${occSeat.seatLabel} (${stu?.fullName || occSeat.occupiedByStudentId}) cannot be deleted or placed in maintenance without an authorized reassignment resolution.`,
            requiresResolution: true,
          });
        }
      }
    }
  }

  // 4. Verify whether attached conflictResolutions resolve blocking allocation impacts
  let unresolvedBlockingImpactsCount = 0;
  const usedReplacementSeats = new Set<string>();

  for (const impact of allocationImpacts) {
    if (impact.severity !== 'BLOCKING') continue;
    const resolution = resolutions.find(
      (r) => r.impactId === impact.impactId || (impact.affectedStudentId && r.affectedStudentId === impact.affectedStudentId)
    );
    if (!resolution || resolution.action !== 'REASSIGN_TO_SEAT' || !resolution.targetReplacementSeatId) {
      unresolvedBlockingImpactsCount += 1;
      continue;
    }

    // Check replacement seat validity in either proposed floor seats or other live building seats
    const targetSeatInProposed = params.proposedSeats.find((s) => s.id === resolution.targetReplacementSeatId);
    const targetSeatInOtherFloor = state.seats.find(
      (s) => s.id === resolution.targetReplacementSeatId && s.floorId !== params.floorId && s.tenantId === params.tenantId
    );
    const candidateSeat = targetSeatInProposed || targetSeatInOtherFloor;

    if (
      !candidateSeat ||
      candidateSeat.status !== 'AVAILABLE' ||
      candidateSeat.occupiedByStudentId !== null ||
      usedReplacementSeats.has(candidateSeat.id)
    ) {
      unresolvedBlockingImpactsCount += 1;
    } else {
      usedReplacementSeats.add(candidateSeat.id);
    }
  }

  const valid =
    geometryErrors.length === 0 &&
    overlapConflicts.length === 0 &&
    unresolvedBlockingImpactsCount === 0;

  return {
    valid,
    validatedAt: new Date().toISOString(),
    validatedAgainstLiveHash: liveFloorHash,
    geometryErrors,
    overlapConflicts,
    graphCycleErrors: [],
    privilegeEscalationErrors: [],
    allocationImpacts,
    unresolvedBlockingImpactsCount,
  };
}

/**
 * Creates or updates a Floor Plan Revision draft with optimistic concurrency protection.
 * Never mutates live rooms or seats.
 */
export function saveFloorPlanRevisionDraft(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: {
    revisionId?: string;
    tenantId: string;
    buildingId: string;
    floorId: string;
    title: string;
    description: string;
    expectedVersion?: number;
    proposedRooms: RoomRecord[];
    proposedSeats: SeatRecord[];
    conflictResolutions?: AllocationConflictResolution[];
    rawImportedSvg?: string;
  }
): FloorPlanRevision {
  const actor = authorizeOperation(state, actorUserId, 'floorplan:edit_draft', {
    targetTenantId: params.tenantId,
    targetBuildingId: params.buildingId,
  });

  const floor = state.floors.find(
    (f) => f.id === params.floorId && f.buildingId === params.buildingId && f.tenantId === params.tenantId
  );
  if (!floor) {
    throw new DomainRuleError('FLOOR_NOT_FOUND', 'Target floor record does not exist.', 404);
  }

  state.floorPlanRevisions = state.floorPlanRevisions || [];

  let sanitizedSvgSource: string | null = null;
  if (params.rawImportedSvg) {
    const svgCheck = sanitizeImportedSvg(params.rawImportedSvg);
    sanitizedSvgSource = svgCheck.sanitizedSvg;
    if (!svgCheck.safe) {
      appendAuditEvent(state, {
        tenantId: params.tenantId,
        category: 'SECURITY_EVENT',
        actor,
        action: 'UNTRUSTED_SVG_SANITIZED',
        targetResource: params.floorId,
        organizationalScope: `${params.tenantId}/${params.buildingId}`,
        outcome: 'SUCCESS',
        reason: `Sanitized imported SVG and stripped active threats: ${svgCheck.removedThreats.join(', ')}`,
      });
    }
  }

  const validationReport = validateFloorPlanRevision(state, {
    tenantId: params.tenantId,
    buildingId: params.buildingId,
    floorId: params.floorId,
    proposedRooms: params.proposedRooms,
    proposedSeats: params.proposedSeats,
    conflictResolutions: params.conflictResolutions,
  });

  const nowIso = new Date().toISOString();

  if (params.revisionId) {
    const existing = state.floorPlanRevisions.find(
      (r) => r.id === params.revisionId && r.tenantId === params.tenantId
    );
    if (!existing) {
      throw new DomainRuleError('REVISION_NOT_FOUND', 'Floor plan revision draft not found.', 404);
    }
    if (existing.lifecycleState === 'PUBLISHED') {
      throw new DomainRuleError(
        'IMMUTABLE_PUBLISHED_REVISION',
        'Published revisions are immutable historical records. Create a new revision draft instead.',
        409
      );
    }
    if (params.expectedVersion !== undefined && params.expectedVersion !== existing.version) {
      throw new DomainRuleError(
        'REVISION_CONFLICT',
        `Optimistic concurrency conflict: expected revision version ${params.expectedVersion}, but authoritative version is ${existing.version}. Another administrator modified this revision.`,
        409
      );
    }

    existing.title = params.title.trim() || existing.title;
    existing.description = params.description.trim();
    existing.proposedRooms = structuredClone(params.proposedRooms);
    existing.proposedSeats = structuredClone(params.proposedSeats);
    existing.conflictResolutions = structuredClone(params.conflictResolutions || existing.conflictResolutions);
    existing.validationReport = validationReport;
    if (sanitizedSvgSource !== null) {
      existing.sanitizedSvgSource = sanitizedSvgSource;
    }
    existing.version += 1;
    existing.updatedAt = nowIso;
    if (existing.lifecycleState !== 'DRAFT') {
      existing.lifecycleState = 'DRAFT';
      existing.history.push({
        id: `rev_hist_${Date.now()}`,
        fromState: existing.lifecycleState,
        toState: 'DRAFT',
        actorUserId: actor.id,
        actorName: actor.name,
        actorRole: actor.canonicalRole,
        reason: 'Modified geometry/resolutions; returned to DRAFT for re-validation.',
        timestamp: nowIso,
      });
    }
    return existing;
  }

  const liveHash = computeLiveFloorHash(state, params.floorId);
  const newRevision: FloorPlanRevision = {
    id: `fprev_${Date.now().toString(36)}_${Math.random().toString(36).substring(2, 6)}`,
    tenantId: params.tenantId,
    buildingId: params.buildingId,
    floorId: params.floorId,
    floorNumber: floor.floorNumber,
    title: params.title.trim() || `Floor ${floor.floorNumber} Layout Revision`,
    description: params.description.trim() || 'Proposed geometric and capacity revision',
    baseLiveHash: liveHash,
    version: 1,
    lifecycleState: 'DRAFT',
    proposedRooms: structuredClone(params.proposedRooms),
    proposedSeats: structuredClone(params.proposedSeats),
    conflictResolutions: structuredClone(params.conflictResolutions || []),
    validationReport,
    sanitizedSvgSource,
    createdByUserId: actor.id,
    createdByName: actor.name,
    submittedByUserId: null,
    reviewedByUserId: null,
    approvedByUserId: null,
    publishedByUserId: null,
    rollbackOfRevisionId: null,
    createdAt: nowIso,
    updatedAt: nowIso,
    publishedAt: null,
    history: [
      {
        id: `rev_hist_${Date.now()}`,
        fromState: null,
        toState: 'DRAFT',
        actorUserId: actor.id,
        actorName: actor.name,
        actorRole: actor.canonicalRole,
        reason: 'Created isolated floor plan revision draft.',
        timestamp: nowIso,
      },
    ],
  };

  state.floorPlanRevisions.unshift(newRevision);

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    action: 'FLOOR_PLAN_REVISION_DRAFT_CREATED',
    targetResource: `${newRevision.id} (${floor.label})`,
    organizationalScope: `${params.tenantId}/${params.buildingId}`,
    outcome: 'SUCCESS',
    reason: newRevision.title,
  });

  return newRevision;
}

/**
 * Transitions a Floor Plan Revision through the transactional lifecycle:
 * DRAFT -> VALIDATING -> SUBMITTED -> UNDER_REVIEW -> APPROVED -> PUBLISHED
 * (with REJECTED and WITHDRAWN as alternative outcomes).
 */
export function transitionFloorPlanRevision(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: {
    tenantId: string;
    revisionId: string;
    targetState: RevisionLifecycleState;
    expectedVersion?: number;
    reason: string;
    simulatePublishFailureForTest?: boolean;
  }
): FloorPlanRevision {
  state.floorPlanRevisions = state.floorPlanRevisions || [];
  const rev = state.floorPlanRevisions.find(
    (r) => r.id === params.revisionId && r.tenantId === params.tenantId
  );
  if (!rev) {
    throw new DomainRuleError('REVISION_NOT_FOUND', 'Floor plan revision not found.', 404);
  }

  if (params.expectedVersion !== undefined && params.expectedVersion !== rev.version) {
    throw new DomainRuleError(
      'REVISION_CONFLICT',
      `Concurrency conflict: expected revision version ${params.expectedVersion}, actual is ${rev.version}.`,
      409
    );
  }

  // Determine required permission based on target lifecycle state
  let requiredPerm: PermissionKey = 'floorplan:edit_draft';
  if (params.targetState === 'SUBMITTED' || params.targetState === 'VALIDATING' || params.targetState === 'WITHDRAWN') {
    requiredPerm = 'floorplan:submit_proposal';
  } else if (
    params.targetState === 'UNDER_REVIEW' ||
    params.targetState === 'APPROVED' ||
    params.targetState === 'PUBLISHED' ||
    params.targetState === 'REJECTED'
  ) {
    requiredPerm = 'floorplan:approve_publish';
  }

  const actor = authorizeOperation(state, actorUserId, requiredPerm, {
    targetTenantId: params.tenantId,
    targetBuildingId: rev.buildingId,
  });

  // Separation of duties: Hostel Office can submit proposals, but cannot approve or publish
  if (
    (params.targetState === 'APPROVED' || params.targetState === 'PUBLISHED') &&
    actor.canonicalRole === 'HOSTEL_OFFICE'
  ) {
    throw new DomainRuleError(
      'SEPARATION_OF_DUTIES_VIOLATION',
      'Hostel Office may draft and submit floor plan proposals, but approval and publication require Warden or Chief Warden authority.',
      403
    );
  }

  const allowedTransitions: Record<RevisionLifecycleState, RevisionLifecycleState[]> = {
    DRAFT: ['VALIDATING', 'SUBMITTED', 'WITHDRAWN'],
    VALIDATING: ['SUBMITTED', 'DRAFT', 'WITHDRAWN'],
    SUBMITTED: ['UNDER_REVIEW', 'APPROVED', 'REJECTED', 'WITHDRAWN'],
    UNDER_REVIEW: ['APPROVED', 'REJECTED', 'WITHDRAWN'],
    APPROVED: ['PUBLISHED', 'REJECTED', 'WITHDRAWN'],
    PUBLISHED: [],
    REJECTED: ['DRAFT'],
    WITHDRAWN: ['DRAFT'],
  };

  if (!allowedTransitions[rev.lifecycleState].includes(params.targetState)) {
    throw new DomainRuleError(
      'INVALID_REVISION_TRANSITION',
      `Cannot transition floor plan revision from ${rev.lifecycleState} to ${params.targetState}.`,
      400
    );
  }

  // Re-run live validation against current authoritative state for VALIDATING, SUBMITTED, APPROVED, PUBLISHED
  const freshReport = validateFloorPlanRevision(state, {
    tenantId: rev.tenantId,
    buildingId: rev.buildingId,
    floorId: rev.floorId,
    proposedRooms: rev.proposedRooms,
    proposedSeats: rev.proposedSeats,
    conflictResolutions: rev.conflictResolutions,
  });
  rev.validationReport = freshReport;

  if (
    ['SUBMITTED', 'APPROVED', 'PUBLISHED'].includes(params.targetState) &&
    !freshReport.valid
  ) {
    const reasons = [
      ...freshReport.geometryErrors,
      ...freshReport.overlapConflicts,
      ...freshReport.allocationImpacts
        .filter((i) => i.severity === 'BLOCKING')
        .map((i) => i.description),
    ].join(' | ');
    throw new DomainRuleError(
      'REVISION_VALIDATION_FAILED',
      `Cannot advance revision to ${params.targetState}: ${reasons || 'Unresolved validation or allocation conflicts.'}`,
      409
    );
  }

  // Verify base revision hash hasn't drifted before APPROVED or PUBLISHED
  const currentLiveHash = computeLiveFloorHash(state, rev.floorId);
  if (
    (params.targetState === 'APPROVED' || params.targetState === 'PUBLISHED') &&
    rev.baseLiveHash !== currentLiveHash
  ) {
    throw new DomainRuleError(
      'STALE_BASE_REVISION',
      `Live floor state (hash ${currentLiveHash}) has diverged from this revision's base snapshot (hash ${rev.baseLiveHash}). Rebase or re-validate before publishing.`,
      409
    );
  }

  const nowIso = new Date().toISOString();
  const prevState = rev.lifecycleState;

  if (params.targetState === 'PUBLISHED') {
    // Execute atomic activation into live rooms, seats, and student allocations
    applyFloorPlanRevisionToLiveState(
      state,
      rev,
      actor.id,
      nowIso,
      Boolean(params.simulatePublishFailureForTest)
    );
    rev.publishedByUserId = actor.id;
    rev.publishedAt = nowIso;
  } else if (params.targetState === 'SUBMITTED') {
    rev.submittedByUserId = actor.id;
  } else if (params.targetState === 'UNDER_REVIEW') {
    rev.reviewedByUserId = actor.id;
  } else if (params.targetState === 'APPROVED') {
    rev.approvedByUserId = actor.id;
  }

  rev.lifecycleState = params.targetState;
  rev.version += 1;
  rev.updatedAt = nowIso;
  rev.history.push({
    id: `rev_hist_${Date.now()}_${Math.random().toString(36).substring(2, 5)}`,
    fromState: prevState,
    toState: params.targetState,
    actorUserId: actor.id,
    actorName: actor.name,
    actorRole: actor.canonicalRole,
    reason: params.reason || `Transitioned to ${params.targetState}`,
    timestamp: nowIso,
  });

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    action: `FLOOR_PLAN_REVISION_${params.targetState}`,
    targetResource: `${rev.id} (${rev.title})`,
    organizationalScope: `${params.tenantId}/${rev.buildingId}`,
    outcome: 'SUCCESS',
    reason: params.reason || `Revision transitioned from ${prevState} to ${params.targetState}.`,
    beforeState: { lifecycleState: prevState, version: rev.version - 1 },
    afterState: { lifecycleState: rev.lifecycleState, version: rev.version },
  });

  return rev;
}

/**
 * Internal helper that atomically applies an approved Floor Plan Revision to live state.
 * Preserves existing unaffected seat allocations, executes authorized student seat reassignments
 * for any resolved conflicts, updates building metrics, and updates the floor's liveRevisionHash.
 */
function applyFloorPlanRevisionToLiveState(
  state: PlatformStateSnapshot,
  rev: FloorPlanRevision,
  actorUserId: string,
  nowIso: string,
  simulateFailure: boolean
): void {
  const building = state.buildings.find((b) => b.id === rev.buildingId && b.tenantId === rev.tenantId);
  const floor = state.floors.find((f) => f.id === rev.floorId && f.tenantId === rev.tenantId);
  if (!building || !floor) {
    throw new DomainRuleError('TARGET_FLOOR_MISSING', 'Building or floor no longer exists.', 404);
  }

  const liveFloorSeats = state.seats.filter((s) => s.floorId === rev.floorId && s.tenantId === rev.tenantId);

  // Clone proposed rooms & seats and carry over existing live occupancy for preserved seats
  const activatedRooms: RoomRecord[] = structuredClone(rev.proposedRooms).map((r) => ({
    ...r,
    occupiedCount: 0,
  }));
  const activatedSeats: SeatRecord[] = structuredClone(rev.proposedSeats).map((s) => {
    const existingLiveSeat = liveFloorSeats.find((ls) => ls.id === s.id);
    if (existingLiveSeat && existingLiveSeat.status === 'OCCUPIED' && existingLiveSeat.occupiedByStudentId) {
      return {
        ...s,
        status: 'OCCUPIED',
        occupiedByStudentId: existingLiveSeat.occupiedByStudentId,
        allocationId: existingLiveSeat.allocationId,
      };
    }
    return {
      ...s,
      status: s.status === 'OCCUPIED' ? 'AVAILABLE' : s.status,
      occupiedByStudentId: null,
      allocationId: null,
    };
  });

  // Replace floor rooms & seats in state
  state.rooms = [
    ...state.rooms.filter((r) => r.floorId !== rev.floorId),
    ...activatedRooms,
  ];
  state.seats = [
    ...state.seats.filter((s) => s.floorId !== rev.floorId),
    ...activatedSeats,
  ];

  // Execute any attached conflictResolutions (reassigning displaced students to target seats)
  for (const resolution of rev.conflictResolutions) {
    if (resolution.action === 'REASSIGN_TO_SEAT' && resolution.targetReplacementSeatId) {
      const student = state.students.find(
        (st) => st.id === resolution.affectedStudentId && st.tenantId === rev.tenantId
      );
      const targetSeat = state.seats.find(
        (s) => s.id === resolution.targetReplacementSeatId && s.tenantId === rev.tenantId
      );
      if (!student || !targetSeat || targetSeat.status !== 'AVAILABLE') {
        throw new DomainRuleError(
          'RESOLUTION_SEAT_UNAVAILABLE',
          `Cannot complete atomic publication: Replacement seat ${resolution.targetReplacementSeatId} for student ${resolution.affectedStudentId} is not available.`,
          409
        );
      }

      targetSeat.status = 'OCCUPIED';
      targetSeat.occupiedByStudentId = student.id;
      targetSeat.allocationId = `alloc_rev_${Date.now()}`;

      student.allocatedSeatId = targetSeat.id;
      student.allocatedRoomId = targetSeat.roomId;
      student.allocatedBuildingId = targetSeat.buildingId;
      student.accommodationHistory.unshift({
        id: `hist_rev_${Date.now()}`,
        action: 'REVISION_REASSIGNMENT',
        buildingName: building.name,
        roomNumber: targetSeat.roomNumber,
        seatLabel: targetSeat.seatLabel,
        timestamp: nowIso,
        notes: `Reassigned during Floor Plan Revision ${rev.id} (${resolution.resolutionNotes || 'Authorized conflict resolution'}). Check-in by ${actorUserId}.`,
      });
    }
  }

  if (simulateFailure) {
    throw new DomainRuleError(
      'SIMULATED_PUBLISH_COMMIT_FAILURE',
      'Simulated mid-publish commit failure triggered to verify atomic transaction rollback.',
      500
    );
  }

  // Recompute room and building occupancy counts from authoritative seat state
  for (const room of state.rooms.filter((r) => r.buildingId === building.id)) {
    const occCount = state.seats.filter(
      (s) => s.roomId === room.id && s.status === 'OCCUPIED' && s.occupiedByStudentId !== null
    ).length;
    if (occCount > room.capacity) {
      throw new DomainRuleError(
        'ROOM_CAPACITY_INVARIANT_VIOLATION',
        `Room ${room.roomNumber} has ${occCount} occupied seats exceeding capacity ${room.capacity}.`,
        409
      );
    }
    room.occupiedCount = occCount;
  }

  const buildingRooms = state.rooms.filter((r) => r.buildingId === building.id);
  const buildingSeats = state.seats.filter((s) => s.buildingId === building.id);
  building.totalRooms = buildingRooms.length;
  building.totalPhysicalSeats = buildingSeats.length;
  building.occupiedSeats = buildingSeats.filter((s) => s.status === 'OCCUPIED').length;

  floor.activePublishedRevisionId = rev.id;
  floor.liveRevisionHash = computeLiveFloorHash(state, floor.id);
  rev.baseLiveHash = floor.liveRevisionHash;
}

/**
 * Forward-Only Floor Plan Rollback:
 * Creates a new revision from a historical published revision snapshot without erasing history.
 */
export function createRollbackFloorPlanRevision(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: {
    tenantId: string;
    sourceRevisionId: string;
    reason: string;
  }
): FloorPlanRevision {
  state.floorPlanRevisions = state.floorPlanRevisions || [];
  const sourceRev = state.floorPlanRevisions.find(
    (r) => r.id === params.sourceRevisionId && r.tenantId === params.tenantId
  );
  if (!sourceRev) {
    throw new DomainRuleError('SOURCE_REVISION_NOT_FOUND', 'Historical revision to roll back to was not found.', 404);
  }

  const draft = saveFloorPlanRevisionDraft(state, actorUserId, {
    tenantId: params.tenantId,
    buildingId: sourceRev.buildingId,
    floorId: sourceRev.floorId,
    title: `Rollback to ${sourceRev.title} (${sourceRev.id})`,
    description: params.reason || `Forward-only rollback restoring layout from revision ${sourceRev.id}.`,
    proposedRooms: sourceRev.proposedRooms,
    proposedSeats: sourceRev.proposedSeats,
  });

  draft.rollbackOfRevisionId = sourceRev.id;
  return draft;
}

// ============================================================================
// MULTI-GRAPH ORGANIZATIONAL HIERARCHY, REPORTING & CUSTOM ROLE REVISION ENGINE
// ============================================================================

/**
 * Detects cycles in Organizational Unit parent-child containment (`parentId`).
 */
export function detectOrgUnitContainmentCycles(units: OrganizationalUnitNode[]): string[] {
  const errors: string[] = [];
  const byId = new Map<string, OrganizationalUnitNode>();
  for (const u of units) {
    byId.set(u.id, u);
  }

  for (const unit of units) {
    const visited = new Set<string>([unit.id]);
    let currParentId = unit.parentId;
    while (currParentId) {
      if (visited.has(currParentId)) {
        errors.push(
          `Circular organizational containment detected involving node '${unit.name}' (${unit.id}) -> '${currParentId}'.`
        );
        break;
      }
      visited.add(currParentId);
      const parentNode = byId.get(currParentId);
      if (!parentNode) {
        errors.push(
          `Orphaned organizational node: '${unit.name}' (${unit.id}) references non-existent parent '${currParentId}'.`
        );
        break;
      }
      currParentId = parentNode.parentId;
    }
  }
  return errors;
}

/**
 * Detects cycles in the Reporting Relationship Graph (`subordinateUserId -> supervisorUserId`).
 */
export function detectReportingGraphCycles(edges: ReportingRelationshipEdge[]): string[] {
  const errors: string[] = [];
  const activeEdges = edges.filter((e) => e.active);
  const adj = new Map<string, string[]>();

  for (const e of activeEdges) {
    if (e.subordinateUserId === e.supervisorUserId) {
      errors.push(`Self-reporting cycle rejected: User '${e.subordinateUserId}' cannot report to themselves.`);
      continue;
    }
    const list = adj.get(e.subordinateUserId) || [];
    list.push(e.supervisorUserId);
    adj.set(e.subordinateUserId, list);
  }

  for (const startUser of adj.keys()) {
    const stack: { node: string; path: string[] }[] = [{ node: startUser, path: [startUser] }];
    const visitedInSearch = new Set<string>();

    while (stack.length > 0) {
      const { node, path } = stack.pop()!;
      const supervisors = adj.get(node) || [];
      for (const sup of supervisors) {
        if (sup === startUser) {
          errors.push(`Circular reporting chain detected: ${[...path, sup].join(' -> ')}.`);
          break;
        }
        if (!visitedInSearch.has(sup)) {
          visitedInSearch.add(sup);
          stack.push({ node: sup, path: [...path, sup] });
        }
      }
    }
  }

  return errors;
}

/**
 * Validates a Multi-Graph Hierarchy & Custom Role Revision.
 * Checks:
 * 1. Organizational unit containment cycles & orphaned nodes.
 * 2. Reporting relationship cycles (A -> B -> A).
 * 3. Privilege escalation prevention (actor cannot grant permissions they do not possess).
 * 4. Protection of active allocations, active buildings, and active staff supervision chains.
 */
export function validateHierarchyRevision(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: {
    tenantId: string;
    proposedOrgUnits: OrganizationalUnitNode[];
    proposedRoles: RoleDisplayDefinition[];
    proposedReportingEdges: ReportingRelationshipEdge[];
    proposedAuthorityEdges: AuthorityAssignmentEdge[];
  }
): RevisionValidationReport {
  const graphCycleErrors: string[] = [];
  const privilegeEscalationErrors: string[] = [];
  const allocationImpacts: AllocationImpactItem[] = [];

  const actor = state.users.find((u) => u.id === actorUserId);
  const actorRole = state.roles.find((r) => r.internalRoleId === actor?.internalRoleId);
  const actorPermissions = new Set<PermissionKey>(actorRole?.permissions || []);

  // 1. Cycle detection on Graph 2 (Org Units) and Graph 3 (Reporting Relationships)
  graphCycleErrors.push(...detectOrgUnitContainmentCycles(params.proposedOrgUnits));
  graphCycleErrors.push(...detectReportingGraphCycles(params.proposedReportingEdges));

  // 2. Privilege Escalation Check on Custom Roles & Authority Assignments
  for (const proposedRole of params.proposedRoles) {
    const existingRole = state.roles.find((r) => r.internalRoleId === proposedRole.internalRoleId);

    for (const perm of proposedRole.permissions) {
      // If this is a new role or a newly added permission, a non-SUPER_ADMIN actor MUST possess that permission themselves
      const wasAlreadyInRole = existingRole?.permissions.includes(perm);
      const isSuperAdmin = actor?.canonicalRole === 'CHIEF_WARDEN';
      if (!isSuperAdmin && !wasAlreadyInRole && !actorPermissions.has(perm)) {
        privilegeEscalationErrors.push(
          `Privilege escalation blocked: Actor (${actor?.name || actorUserId}) attempted to grant permission '${perm}' to role '${proposedRole.displayName}', which exceeds the actor's own permission set.`
        );
      }
    }

    // Check if removing permissions from an existing system role breaks active workflows
    if (existingRole) {
      const removedPerms = existingRole.permissions.filter((p) => !proposedRole.permissions.includes(p));
      if (removedPerms.length > 0 && existingRole.isSystemProtected) {
        allocationImpacts.push({
          impactId: `imp_role_perm_${existingRole.internalRoleId}`,
          severity: 'BLOCKING',
          conflictType: 'ACTIVE_PERMISSION_REMOVED',
          description: `Cannot remove protected core permissions (${removedPerms.join(', ')}) from system role '${existingRole.displayName}' while active institutional workflows depend on them.`,
          requiresResolution: true,
        });
      }
    }
  }

  // Check if any authority assignment grants a role whose permissions exceed the actor's permissions
  const existingEdgeIds = new Set((state.authorityEdges || []).map((e) => e.id));
  for (const edge of params.proposedAuthorityEdges) {
    if (!existingEdgeIds.has(edge.id) && edge.active) {
      const assignedRole =
        params.proposedRoles.find((r) => r.internalRoleId === edge.internalRoleId) ||
        state.roles.find((r) => r.internalRoleId === edge.internalRoleId);
      if (assignedRole) {
        const unauthorizedPerms = assignedRole.permissions.filter((p) => !actorPermissions.has(p));
        if (unauthorizedPerms.length > 0) {
          privilegeEscalationErrors.push(
            `Privilege escalation blocked: Actor cannot assign role '${assignedRole.displayName}' to user '${edge.principalUserId}' because it grants permissions (${unauthorizedPerms.join(', ')}) not held by the actor.`
          );
        }
      }
    }
  }

  // 3. Check if deactivating organizational nodes impacts active occupied buildings
  for (const unit of params.proposedOrgUnits) {
    if (!unit.active) {
      const linkedBuildings = state.buildings.filter(
        (b) =>
          b.tenantId === params.tenantId &&
          (b.campusName === unit.name || b.id === unit.linkedPhysicalTargetId) &&
          b.occupiedSeats > 0
      );
      for (const bldg of linkedBuildings) {
        allocationImpacts.push({
          impactId: `imp_org_bldg_${unit.id}_${bldg.id}`,
          severity: 'BLOCKING',
          conflictType: 'BUILDING_DEACTIVATED_WITH_OCCUPANTS',
          description: `Organizational node '${unit.name}' (${unit.code}) cannot be deactivated because linked building '${bldg.name}' currently houses ${bldg.occupiedSeats} active student allocations.`,
          requiresResolution: true,
        });
      }
    }
  }

  // 4. Check if active Deputy Wardens still have an active reporting edge to a supervising Warden
  const activeDeputies = state.users.filter(
    (u) => u.tenantId === params.tenantId && u.canonicalRole === 'DEPUTY_WARDEN' && u.active
  );
  for (const deputy of activeDeputies) {
    const hasSupervisor = params.proposedReportingEdges.some(
      (e) => e.active && e.subordinateUserId === deputy.id && e.supervisorUserId
    );
    if (!hasSupervisor) {
      allocationImpacts.push({
        impactId: `imp_deputy_orphan_${deputy.id}`,
        severity: 'BLOCKING',
        conflictType: 'STAFF_ORPHANED_BY_NODE_CHANGE',
        affectedUserId: deputy.id,
        description: `Active Deputy Warden '${deputy.name}' (${deputy.id}) would be left without an active supervising Warden reporting line.`,
        requiresResolution: true,
      });
    }
  }

  const unresolvedBlockingImpactsCount = allocationImpacts.filter((i) => i.severity === 'BLOCKING').length;
  const valid =
    graphCycleErrors.length === 0 &&
    privilegeEscalationErrors.length === 0 &&
    unresolvedBlockingImpactsCount === 0;

  return {
    valid,
    validatedAt: new Date().toISOString(),
    validatedAgainstLiveHash: computeLiveHierarchyHash(state, params.tenantId),
    geometryErrors: [],
    overlapConflicts: [],
    graphCycleErrors,
    privilegeEscalationErrors,
    allocationImpacts,
    unresolvedBlockingImpactsCount,
  };
}

/**
 * Creates or updates a Multi-Graph Hierarchy & Custom Role Revision Draft.
 */
export function saveHierarchyRevisionDraft(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: {
    revisionId?: string;
    tenantId: string;
    title: string;
    description: string;
    expectedVersion?: number;
    proposedOrgUnits: OrganizationalUnitNode[];
    proposedRoles: RoleDisplayDefinition[];
    proposedReportingEdges: ReportingRelationshipEdge[];
    proposedAuthorityEdges: AuthorityAssignmentEdge[];
  }
): HierarchyRevision {
  const actor = authorizeOperation(state, actorUserId, 'tenant:configure_hierarchy', {
    targetTenantId: params.tenantId,
  });

  state.hierarchyRevisions = state.hierarchyRevisions || [];

  const validationReport = validateHierarchyRevision(state, actorUserId, {
    tenantId: params.tenantId,
    proposedOrgUnits: params.proposedOrgUnits,
    proposedRoles: params.proposedRoles,
    proposedReportingEdges: params.proposedReportingEdges,
    proposedAuthorityEdges: params.proposedAuthorityEdges,
  });

  if (validationReport.privilegeEscalationErrors.length > 0) {
    appendAuditEvent(state, {
      tenantId: params.tenantId,
      category: 'SECURITY_EVENT',
      actor,
      action: 'PRIVILEGE_ESCALATION_ATTEMPT_BLOCKED',
      targetResource: `hierarchy_revision:${params.tenantId}`,
      organizationalScope: params.tenantId,
      outcome: 'DENIED',
      reason: validationReport.privilegeEscalationErrors.join(' | '),
    });
    throw new DomainRuleError(
      'PRIVILEGE_ESCALATION_BLOCKED',
      validationReport.privilegeEscalationErrors[0],
      403
    );
  }

  const nowIso = new Date().toISOString();

  if (params.revisionId) {
    const existing = state.hierarchyRevisions.find(
      (r) => r.id === params.revisionId && r.tenantId === params.tenantId
    );
    if (!existing) {
      throw new DomainRuleError('REVISION_NOT_FOUND', 'Hierarchy revision draft not found.', 404);
    }
    if (existing.lifecycleState === 'PUBLISHED') {
      throw new DomainRuleError('IMMUTABLE_PUBLISHED_REVISION', 'Published revisions cannot be modified.', 409);
    }
    if (params.expectedVersion !== undefined && params.expectedVersion !== existing.version) {
      throw new DomainRuleError(
        'REVISION_CONFLICT',
        `Concurrency conflict on hierarchy revision: expected version ${params.expectedVersion}, actual is ${existing.version}.`,
        409
      );
    }

    existing.title = params.title.trim() || existing.title;
    existing.description = params.description.trim();
    existing.proposedOrgUnits = structuredClone(params.proposedOrgUnits);
    existing.proposedRoles = structuredClone(params.proposedRoles);
    existing.proposedReportingEdges = structuredClone(params.proposedReportingEdges);
    existing.proposedAuthorityEdges = structuredClone(params.proposedAuthorityEdges);
    existing.validationReport = validationReport;
    existing.version += 1;
    existing.updatedAt = nowIso;
    existing.lifecycleState = 'DRAFT';
    return existing;
  }

  const newRev: HierarchyRevision = {
    id: `hrev_${Date.now().toString(36)}_${Math.random().toString(36).substring(2, 6)}`,
    tenantId: params.tenantId,
    title: params.title.trim() || 'Organizational & Authority Graph Revision',
    description: params.description.trim() || 'Proposed hierarchy and custom role update',
    baseLiveHash: computeLiveHierarchyHash(state, params.tenantId),
    version: 1,
    lifecycleState: 'DRAFT',
    proposedOrgUnits: structuredClone(params.proposedOrgUnits),
    proposedRoles: structuredClone(params.proposedRoles),
    proposedReportingEdges: structuredClone(params.proposedReportingEdges),
    proposedAuthorityEdges: structuredClone(params.proposedAuthorityEdges),
    validationReport,
    createdByUserId: actor.id,
    createdByName: actor.name,
    submittedByUserId: null,
    reviewedByUserId: null,
    approvedByUserId: null,
    publishedByUserId: null,
    rollbackOfRevisionId: null,
    createdAt: nowIso,
    updatedAt: nowIso,
    publishedAt: null,
    history: [
      {
        id: `hrev_hist_${Date.now()}`,
        fromState: null,
        toState: 'DRAFT',
        actorUserId: actor.id,
        actorName: actor.name,
        actorRole: actor.canonicalRole,
        reason: 'Created multi-graph hierarchy and authority revision draft.',
        timestamp: nowIso,
      },
    ],
  };

  state.hierarchyRevisions.unshift(newRev);
  return newRev;
}

/**
 * Transitions and atomically publishes a Multi-Graph Hierarchy & Custom Role Revision:
 * DRAFT -> VALIDATING -> SUBMITTED -> UNDER_REVIEW -> APPROVED -> PUBLISHED
 */
export function transitionHierarchyRevision(
  state: PlatformStateSnapshot,
  actorUserId: string,
  params: {
    tenantId: string;
    revisionId: string;
    targetState: RevisionLifecycleState;
    expectedVersion?: number;
    reason: string;
  }
): HierarchyRevision {
  state.hierarchyRevisions = state.hierarchyRevisions || [];
  const rev = state.hierarchyRevisions.find(
    (r) => r.id === params.revisionId && r.tenantId === params.tenantId
  );
  if (!rev) {
    throw new DomainRuleError('REVISION_NOT_FOUND', 'Hierarchy revision not found.', 404);
  }

  if (params.expectedVersion !== undefined && params.expectedVersion !== rev.version) {
    throw new DomainRuleError(
      'REVISION_CONFLICT',
      `Concurrency conflict: expected version ${params.expectedVersion}, actual is ${rev.version}.`,
      409
    );
  }

  const requiredPerm: PermissionKey =
    params.targetState === 'APPROVED' ||
    params.targetState === 'PUBLISHED' ||
    params.targetState === 'REJECTED' ||
    params.targetState === 'UNDER_REVIEW'
      ? 'tenant:approve_hierarchy'
      : 'tenant:configure_hierarchy';

  const actor = authorizeOperation(state, actorUserId, requiredPerm, {
    targetTenantId: params.tenantId,
  });

  const freshReport = validateHierarchyRevision(state, actorUserId, {
    tenantId: rev.tenantId,
    proposedOrgUnits: rev.proposedOrgUnits,
    proposedRoles: rev.proposedRoles,
    proposedReportingEdges: rev.proposedReportingEdges,
    proposedAuthorityEdges: rev.proposedAuthorityEdges,
  });
  rev.validationReport = freshReport;

  if (
    ['SUBMITTED', 'APPROVED', 'PUBLISHED'].includes(params.targetState) &&
    !freshReport.valid
  ) {
    const allErrors = [
      ...freshReport.graphCycleErrors,
      ...freshReport.privilegeEscalationErrors,
      ...freshReport.allocationImpacts.map((i) => i.description),
    ].join(' | ');
    throw new DomainRuleError(
      'HIERARCHY_VALIDATION_FAILED',
      `Cannot transition hierarchy revision to ${params.targetState}: ${allErrors}`,
      409
    );
  }

  const liveHash = computeLiveHierarchyHash(state, rev.tenantId);
  if (
    (params.targetState === 'APPROVED' || params.targetState === 'PUBLISHED') &&
    rev.baseLiveHash !== liveHash
  ) {
    throw new DomainRuleError(
      'STALE_BASE_REVISION',
      `Live institutional hierarchy has changed since this revision was branched (${rev.baseLiveHash} vs ${liveHash}).`,
      409
    );
  }

  const nowIso = new Date().toISOString();
  const prevState = rev.lifecycleState;

  if (params.targetState === 'PUBLISHED') {
    // Atomically apply org units, custom roles, reporting edges, and authority edges for this tenant
    state.orgUnits = [
      ...state.orgUnits.filter((u) => u.tenantId !== rev.tenantId),
      ...structuredClone(rev.proposedOrgUnits),
    ];
    state.roles = structuredClone(rev.proposedRoles);
    state.reportingEdges = [
      ...(state.reportingEdges || []).filter((e) => e.tenantId !== rev.tenantId),
      ...structuredClone(rev.proposedReportingEdges),
    ];
    state.authorityEdges = [
      ...(state.authorityEdges || []).filter((e) => e.tenantId !== rev.tenantId),
      ...structuredClone(rev.proposedAuthorityEdges),
    ];
    rev.publishedByUserId = actor.id;
    rev.publishedAt = nowIso;
    rev.baseLiveHash = computeLiveHierarchyHash(state, rev.tenantId);
  } else if (params.targetState === 'SUBMITTED') {
    rev.submittedByUserId = actor.id;
  } else if (params.targetState === 'APPROVED') {
    rev.approvedByUserId = actor.id;
  }

  rev.lifecycleState = params.targetState;
  rev.version += 1;
  rev.updatedAt = nowIso;
  rev.history.push({
    id: `hrev_hist_${Date.now()}`,
    fromState: prevState,
    toState: params.targetState,
    actorUserId: actor.id,
    actorName: actor.name,
    actorRole: actor.canonicalRole,
    reason: params.reason || `Transitioned to ${params.targetState}`,
    timestamp: nowIso,
  });

  appendAuditEvent(state, {
    tenantId: params.tenantId,
    category: 'INSTITUTIONAL_AUDIT',
    actor,
    action: `HIERARCHY_REVISION_${params.targetState}`,
    targetResource: `${rev.id} (${rev.title})`,
    organizationalScope: params.tenantId,
    outcome: 'SUCCESS',
    reason: params.reason || `Hierarchy revision transitioned to ${params.targetState}.`,
  });

  return rev;
}

/**
 * Updates active editor presence for real-time collaboration awareness.
 */
export function upsertActiveEditorPresence(
  state: PlatformStateSnapshot,
  presence: ActiveEditorPresence
): ActiveEditorPresence[] {
  const cutoffMs = Date.now() - 120_000; // expire heartbeats older than 2 minutes
  const filtered = (state.activeEditors || []).filter(
    (p) =>
      p.sessionId !== presence.sessionId &&
      new Date(p.lastHeartbeatAt).getTime() >= cutoffMs
  );
  state.activeEditors = [presence, ...filtered];
  return state.activeEditors.filter(
    (p) => p.tenantId === presence.tenantId && p.resourceId === presence.resourceId
  );
}
