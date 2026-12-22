/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Interactive Visual Multi-Graph Organizational Hierarchy, Reporting Line & Custom Role Builder.
 *
 * Features:
 * - Visual SVG + HTML Node-and-Connector Graph Canvas across all 5 relationship graphs:
 *     1. Physical Containment Graph (Building -> Floor -> Room -> Cot)
 *     2. Organizational Structure & Membership Graph (Institution -> Campus/Zone/Unit -> Staff)
 *     3. Reporting Relationship Graph (Subordinate --reportsTo--> Supervisor with DFS cycle detection)
 *     4. Authority & Permission Scope Graph (Principal --assignedRole--> Role --scopedTo--> Target)
 *     5. Resource Occupancy & Assignment Graph (Resident --occupies--> Cot)
 * - Cubic Bezier SVG connectors, topological depth layout, zoom controls, and node search.
 * - Right-hand Contextual Inspector & Draft Mutation Forms with zero hardcoded dummy defaults.
 * - Full Transactional Publishing Workflow:
 *     DRAFT -> VALIDATING -> SUBMITTED -> UNDER_REVIEW -> APPROVED -> PUBLISHED
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  AuthorityAssignmentEdge,
  CanonicalRoleKey,
  HierarchyRevision,
  OrganizationalUnitNode,
  PermissionKey,
  PlatformStateSnapshot,
  ReportingRelationshipEdge,
  RevisionLifecycleState,
  RevisionValidationReport,
  RoleDisplayDefinition,
  TenantBrandingConfig,
} from '../domain/types';
import { validateHierarchyRevision } from '../domain/revisionEngine';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  FileCheck,
  GitBranch,
  Key,
  Layers,
  Lock,
  Network,
  Plus,
  Search,
  Send,
  Shield,
  ShieldAlert,
  Trash2,
  UserCheck,
  Users,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

interface HierarchyAndRoleBuilderProps {
  state: PlatformStateSnapshot;
  tenant: TenantBrandingConfig;
  actorRole: CanonicalRoleKey;
  onSaveDraft: (payload: {
    revisionId?: string;
    title: string;
    description: string;
    expectedVersion?: number;
    proposedOrgUnits: OrganizationalUnitNode[];
    proposedRoles: RoleDisplayDefinition[];
    proposedReportingEdges: ReportingRelationshipEdge[];
    proposedAuthorityEdges: AuthorityAssignmentEdge[];
  }) => Promise<unknown>;
  onTransitionRevision: (payload: {
    revisionId: string;
    targetState: RevisionLifecycleState;
    expectedVersion?: number;
    reason: string;
  }) => Promise<unknown>;
}

type GraphTabKey =
  | 'ORG_MEMBERSHIP'
  | 'REPORTING_LINES'
  | 'AUTHORITY_SCOPES'
  | 'PHYSICAL_CONTAINMENT'
  | 'RESOURCE_OCCUPANCY';

interface VisualGraphNode {
  id: string;
  title: string;
  subtitle: string;
  badge: string;
  column: number;
  row: number;
  x: number;
  y: number;
  statusColor: 'slate' | 'blue' | 'emerald' | 'amber' | 'rose';
  metadata: Record<string, string>;
}

interface VisualGraphEdge {
  id: string;
  sourceId: string;
  targetId: string;
  label: string;
  isWarning?: boolean;
}

const ALL_AVAILABLE_PERMISSIONS: { key: PermissionKey; label: string; executiveProtected: boolean }[] = [
  { key: 'building:propose', label: 'Propose Building', executiveProtected: false },
  { key: 'building:manage_inventory', label: 'Manage Inventory', executiveProtected: false },
  { key: 'floorplan:edit_draft', label: 'Edit Floor Plan Drafts', executiveProtected: false },
  { key: 'floorplan:submit_proposal', label: 'Submit Floor Plan Proposals', executiveProtected: false },
  { key: 'complaint:manage', label: 'Manage Maintenance Complaints', executiveProtected: false },
  { key: 'deputy:act', label: 'Execute Deputy Inspections', executiveProtected: false },
  { key: 'application:verify_documents', label: 'Verify Student Documents', executiveProtected: false },
  { key: 'fee:record_payment', label: 'Record Fee Payments', executiveProtected: false },
  { key: 'key:dispatch', label: 'Dispatch Room Keys', executiveProtected: false },
  { key: 'building:approve', label: 'Approve Buildings (Executive)', executiveProtected: true },
  { key: 'building:activate', label: 'Activate Buildings (Executive)', executiveProtected: true },
  { key: 'floorplan:approve_publish', label: 'Publish Floor Plans (Executive)', executiveProtected: true },
  { key: 'tenant:approve_hierarchy', label: 'Approve Hierarchy (Executive)', executiveProtected: true },
  { key: 'warden:appoint', label: 'Appoint Wardens (Executive)', executiveProtected: true },
  { key: 'warden:revoke', label: 'Revoke Wardens (Executive)', executiveProtected: true },
];

export const HierarchyAndRoleBuilder: React.FC<HierarchyAndRoleBuilderProps> = ({
  state,
  tenant,
  actorRole,
  onSaveDraft,
  onTransitionRevision,
}) => {
  const [activeGraphTab, setActiveGraphTab] = useState<GraphTabKey>('ORG_MEMBERSHIP');
  const [selectedRevisionId, setSelectedRevisionId] = useState<string>('LIVE_BASELINE');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [canvasZoom, setCanvasZoom] = useState<number>(1);

  const [draftOrgUnits, setDraftOrgUnits] = useState<OrganizationalUnitNode[]>([]);
  const [draftRoles, setDraftRoles] = useState<RoleDisplayDefinition[]>([]);
  const [draftReportingEdges, setDraftReportingEdges] = useState<ReportingRelationshipEdge[]>([]);
  const [draftAuthorityEdges, setDraftAuthorityEdges] = useState<AuthorityAssignmentEdge[]>([]);
  const [revisionTitle, setRevisionTitle] = useState<string>('Organizational & Authority Graph Revision');
  const [revisionDescription, setRevisionDescription] = useState<string>('');
  const [transitionReason, setTransitionReason] = useState<string>(
    'Verified reporting lines, authority boundaries, and zero circular containment.'
  );
  const [liveValidation, setLiveValidation] = useState<RevisionValidationReport | null>(null);

  // Clean Creation Form States (Zero hardcoded dummy names)
  const [newUnitName, setNewUnitName] = useState('');
  const [newUnitCode, setNewUnitCode] = useState('');
  const [newUnitType, setNewUnitType] = useState<OrganizationalUnitNode['unitType']>('CAMPUS');
  const [newUnitParentId, setNewUnitParentId] = useState<string>('');

  const [newRoleName, setNewRoleName] = useState('');
  const [newRoleDescription, setNewRoleDescription] = useState('');
  const [newRoleScope, setNewRoleScope] = useState<RoleDisplayDefinition['scopeLevel']>('BUILDING');
  const [newRolePerms, setNewRolePerms] = useState<PermissionKey[]>(['complaint:manage']);

  const [subordinateUserId, setSubordinateUserId] = useState('');
  const [supervisorUserId, setSupervisorUserId] = useState('');
  const [reportingScopeBuildingId, setReportingScopeBuildingId] = useState('');

  const tenantRevisions = useMemo(
    () => (state.hierarchyRevisions || []).filter((r) => r.tenantId === tenant.tenantId),
    [state.hierarchyRevisions, tenant.tenantId]
  );

  const activeRevision: HierarchyRevision | null = useMemo(() => {
    if (selectedRevisionId === 'LIVE_BASELINE') return null;
    return tenantRevisions.find((r) => r.id === selectedRevisionId) || null;
  }, [selectedRevisionId, tenantRevisions]);

  const tenantUsers = useMemo(
    () => state.users.filter((u) => u.tenantId === tenant.tenantId),
    [state.users, tenant.tenantId]
  );

  const tenantBuildings = useMemo(
    () => state.buildings.filter((b) => b.tenantId === tenant.tenantId),
    [state.buildings, tenant.tenantId]
  );

  // Sync working draft state when switching between LIVE_BASELINE and a saved revision
  useEffect(() => {
    if (activeRevision) {
      setDraftOrgUnits(activeRevision.proposedOrgUnits.map((u) => ({ ...u })));
      setDraftRoles(activeRevision.proposedRoles.map((r) => ({ ...r, permissions: [...r.permissions] })));
      setDraftReportingEdges(activeRevision.proposedReportingEdges.map((e) => ({ ...e })));
      setDraftAuthorityEdges(activeRevision.proposedAuthorityEdges.map((e) => ({ ...e })));
      setRevisionTitle(activeRevision.title);
      setRevisionDescription(activeRevision.description);
      setLiveValidation(activeRevision.validationReport);
    } else {
      const liveUnits = state.orgUnits.filter((u) => u.tenantId === tenant.tenantId).map((u) => ({ ...u }));
      setDraftOrgUnits(liveUnits);
      setDraftRoles(state.roles.map((r) => ({ ...r, permissions: [...r.permissions] })));
      setDraftReportingEdges(
        (state.reportingEdges || []).filter((e) => e.tenantId === tenant.tenantId).map((e) => ({ ...e }))
      );
      setDraftAuthorityEdges(
        (state.authorityEdges || []).filter((e) => e.tenantId === tenant.tenantId).map((e) => ({ ...e }))
      );
      setRevisionTitle(`${tenant.institutionLogoText} Organizational & Authority Revision`);
      setRevisionDescription('Proposed organizational units, reporting lines, and scoped role definitions.');
      setLiveValidation(null);
      if (liveUnits.length > 0 && !newUnitParentId) {
        setNewUnitParentId(liveUnits[0].id);
      }
    }
  }, [
    selectedRevisionId,
    activeRevision?.version,
     activeRevision?.lifecycleState,
    tenant.tenantId,
    state.orgUnits,
    state.roles,
    state.reportingEdges,
    state.authorityEdges,
  ]);

  // Run deterministic domain validation preview on draft mutations
  useEffect(() => {
    try {
      const actorUserId =
        state.users.find((u) => u.tenantId === tenant.tenantId && u.canonicalRole === actorRole)?.id ||
        state.users[0]?.id ||
        'system';
      const report = validateHierarchyRevision(state, actorUserId, {
        tenantId: tenant.tenantId,
        proposedOrgUnits: draftOrgUnits,
        proposedRoles: draftRoles,
        proposedReportingEdges: draftReportingEdges,
        proposedAuthorityEdges: draftAuthorityEdges,
      });
      setLiveValidation(report);
    } catch {
      // Ignore validation error during initial state load
    }
  }, [state, actorRole, tenant.tenantId, draftOrgUnits, draftRoles, draftReportingEdges, draftAuthorityEdges]);

  const canEditDraft =
    (!activeRevision ||
      activeRevision.lifecycleState === 'DRAFT' ||
      activeRevision.lifecycleState === 'REJECTED') &&
    (actorRole === 'CHIEF_WARDEN' || actorRole === 'HOSTEL_OFFICE');

  const canApproveAndPublish = actorRole === 'CHIEF_WARDEN';

  // ============================================================================
  // BUILD VISUAL GRAPH NODES & CUBIC BEZIER EDGES FOR ACTIVE GRAPH LENS
  // ============================================================================
  const visualGraph = useMemo((): {
    nodes: VisualGraphNode[];
    edges: VisualGraphEdge[];
    canvasWidth: number;
    canvasHeight: number;
  } => {
    const NODE_WIDTH = 210;
    const COL_GAP = 275;
    const ROW_GAP = 104;
    const PADDING_X = 44;
    const PADDING_Y = 44;

    const nodes: VisualGraphNode[] = [];
    const edges: VisualGraphEdge[] = [];

    if (activeGraphTab === 'ORG_MEMBERSHIP') {
      // Compute tree depth for each org unit
      const unitById = new Map(draftOrgUnits.map((u) => [u.id, u]));
      const getDepth = (u: OrganizationalUnitNode): number => {
        let depth = 0;
        const visited = new Set<string>([u.id]);
        let curr = u;
        while (curr.parentId && unitById.has(curr.parentId) && !visited.has(curr.parentId)) {
          visited.add(curr.parentId);
          curr = unitById.get(curr.parentId)!;
          depth += 1;
        }
        return depth;
      };

      const columns = new Map<number, OrganizationalUnitNode[]>();
      for (const u of draftOrgUnits) {
        const d = getDepth(u);
        const list = columns.get(d) || [];
        list.push(u);
        columns.set(d, list);
      }

      for (const [colIdx, unitList] of columns.entries()) {
        unitList.forEach((u, rowIdx) => {
          nodes.push({
            id: u.id,
            title: u.name,
            subtitle: `Code: ${u.code}`,
            badge: u.unitType,
            column: colIdx,
            row: rowIdx,
            x: PADDING_X + colIdx * COL_GAP,
            y: PADDING_Y + rowIdx * ROW_GAP,
            statusColor: u.unitType === 'INSTITUTION' ? 'slate' : u.unitType === 'BUILDING' ? 'blue' : 'emerald',
            metadata: {
              'Internal Unit ID': u.id,
              'Unit Classification': u.unitType,
              'Unit Code': u.code,
              'Parent Unit ID': u.parentId || 'ROOT_NODE',
            },
          });

          if (u.parentId && unitById.has(u.parentId)) {
            edges.push({
              id: `edge_org_${u.parentId}_${u.id}`,
              sourceId: u.parentId,
              targetId: u.id,
              label: 'CONTAINS',
            });
          }
        });
      }
    } else if (activeGraphTab === 'REPORTING_LINES') {
      const staffUsers = tenantUsers.filter((u) => u.canonicalRole !== 'STUDENT');
      const roleColumn = (role: CanonicalRoleKey): number => {
        if (role === 'CHIEF_WARDEN') return 0;
        if (role === 'WARDEN' || role === 'HOSTEL_OFFICE') return 1;
        return 2;
      };

      const colBuckets = new Map<number, typeof staffUsers>();
      for (const u of staffUsers) {
        const c = roleColumn(u.canonicalRole);
        const list = colBuckets.get(c) || [];
        list.push(u);
        colBuckets.set(c, list);
      }

      for (const [colIdx, list] of colBuckets.entries()) {
        list.forEach((u, rowIdx) => {
          nodes.push({
            id: u.id,
            title: u.name,
            subtitle: u.email,
            badge: u.canonicalRole,
            column: colIdx,
            row: rowIdx,
            x: PADDING_X + colIdx * COL_GAP,
            y: PADDING_Y + rowIdx * ROW_GAP,
            statusColor: !u.active ? 'rose' : u.canonicalRole === 'CHIEF_WARDEN' ? 'slate' : 'blue',
            metadata: {
              'Principal User ID': u.id,
              'Canonical Role': u.canonicalRole,
              'Account Status': u.active ? 'ACTIVE' : 'REVOKED',
              'Assigned Building': u.assignedBuildingId || 'Institution-Wide',
            },
          });
        });
      }

      const hasCycleWarning = (liveValidation?.graphCycleErrors.length || 0) > 0;
      for (const rep of draftReportingEdges) {
        edges.push({
          id: rep.id,
          sourceId: rep.subordinateUserId,
          targetId: rep.supervisorUserId,
          label: rep.relationshipType,
          isWarning: hasCycleWarning,
        });
      }
    } else if (activeGraphTab === 'AUTHORITY_SCOPES') {
      // Col 0: Principals, Col 1: Roles, Col 2: Scope Targets
      const activeAuthority = draftAuthorityEdges.filter((e) => e.active);
      const uniquePrincipals = Array.from(new Set(activeAuthority.map((e) => e.principalUserId)));
      const uniqueRoles = Array.from(new Set(activeAuthority.map((e) => e.internalRoleId)));
      const uniqueTargets = Array.from(new Set(activeAuthority.map((e) => `${e.scopeType}:${e.scopeTargetId}`)));

      uniquePrincipals.forEach((uid, idx) => {
        const user = tenantUsers.find((u) => u.id === uid);
        nodes.push({
          id: `prin_${uid}`,
          title: user?.name || uid,
          subtitle: user?.email || 'Principal Identity',
          badge: 'PRINCIPAL',
          column: 0,
          row: idx,
          x: PADDING_X,
          y: PADDING_Y + idx * ROW_GAP,
          statusColor: 'slate',
          metadata: {
            'Principal ID': uid,
            'Principal Name': user?.name || uid,
          },
        });
      });

      uniqueRoles.forEach((rid, idx) => {
        const rDef = draftRoles.find((r) => r.internalRoleId === rid);
        nodes.push({
          id: `role_${rid}`,
          title: rDef?.displayName || rid,
          subtitle: `${rDef?.permissions.length || 0} permissions`,
          badge: rDef?.scopeLevel || 'ROLE',
          column: 1,
          row: idx,
          x: PADDING_X + COL_GAP,
          y: PADDING_Y + idx * ROW_GAP,
          statusColor: 'blue',
          metadata: {
            'Internal Role ID': rid,
            'Scope Level': rDef?.scopeLevel || 'INSTITUTION',
            'Permissions Count': String(rDef?.permissions.length || 0),
          },
        });
      });

      uniqueTargets.forEach((tKey, idx) => {
        const [sType, sId] = tKey.split(':');
        const bldg = tenantBuildings.find((b) => b.id === sId);
        nodes.push({
          id: `target_${tKey}`,
          title: bldg ? `${bldg.name} (${bldg.code})` : sId === tenant.tenantId ? tenant.institutionName : sId,
          subtitle: `Scope: ${sType}`,
          badge: sType,
          column: 2,
          row: idx,
          x: PADDING_X + COL_GAP * 2,
          y: PADDING_Y + idx * ROW_GAP,
          statusColor: 'emerald',
          metadata: {
            'Scope Type': sType,
            'Target Resource ID': sId,
          },
        });
      });

      activeAuthority.forEach((edge) => {
        edges.push({
          id: `${edge.id}_p_r`,
          sourceId: `prin_${edge.principalUserId}`,
          targetId: `role_${edge.internalRoleId}`,
          label: 'ASSIGNED_ROLE',
        });
        edges.push({
          id: `${edge.id}_r_t`,
          sourceId: `role_${edge.internalRoleId}`,
          targetId: `target_${edge.scopeType}:${edge.scopeTargetId}`,
          label: `SCOPED_TO_${edge.scopeType}`,
        });
      });
    } else if (activeGraphTab === 'PHYSICAL_CONTAINMENT') {
      const floors = state.floors.filter((f) => f.tenantId === tenant.tenantId);
      const rooms = state.rooms.filter((r) => r.tenantId === tenant.tenantId).slice(0, 10);

      tenantBuildings.forEach((b, idx) => {
        nodes.push({
          id: b.id,
          title: `${b.name} (${b.code})`,
          subtitle: `${b.totalFloors} Floors · ${b.totalPhysicalSeats} Cots`,
          badge: b.lifecycleState,
          column: 0,
          row: idx,
          x: PADDING_X,
          y: PADDING_Y + idx * ROW_GAP,
          statusColor: b.lifecycleState === 'ACTIVE' ? 'emerald' : 'amber',
          metadata: {
            'Building ID': b.id,
            'Lifecycle State': b.lifecycleState,
            'Gender Policy': b.genderPolicy,
            'Occupied / Total Cots': `${b.occupiedSeats} / ${b.totalPhysicalSeats}`,
          },
        });
      });

      floors.forEach((flr, idx) => {
        nodes.push({
          id: flr.id,
          title: flr.label,
          subtitle: `Floor #${flr.floorNumber} · ${flr.wing}`,
          badge: 'FLOOR',
          column: 1,
          row: idx,
          x: PADDING_X + COL_GAP,
          y: PADDING_Y + idx * ROW_GAP,
          statusColor: 'blue',
          metadata: {
            'Floor ID': flr.id,
            'Building ID': flr.buildingId,
            'Floor Number': String(flr.floorNumber),
          },
        });
        edges.push({
          id: `pce_${flr.buildingId}_${flr.id}`,
          sourceId: flr.buildingId,
          targetId: flr.id,
          label: 'CONTAINS_FLOOR',
        });
      });

      rooms.forEach((rm, idx) => {
        nodes.push({
          id: rm.id,
          title: `Room ${rm.roomNumber}`,
          subtitle: `Occupancy: ${rm.occupiedCount}/${rm.capacity}`,
          badge: rm.roomType,
          column: 2,
          row: idx,
          x: PADDING_X + COL_GAP * 2,
          y: PADDING_Y + idx * ROW_GAP,
          statusColor: rm.occupiedCount > 0 ? 'blue' : 'slate',
          metadata: {
            'Room ID': rm.id,
            'Room Number': rm.roomNumber,
            'Capacity': `${rm.occupiedCount} / ${rm.capacity}`,
            'SVG Bounds': `X:${rm.svgBounds.x} Y:${rm.svgBounds.y} (${rm.svgBounds.width}x${rm.svgBounds.height})`,
          },
        });
        edges.push({
          id: `pce_${rm.floorId}_${rm.id}`,
          sourceId: rm.floorId,
          targetId: rm.id,
          label: 'CONTAINS_ROOM',
        });
      });
    } else if (activeGraphTab === 'RESOURCE_OCCUPANCY') {
      const occupiedSeats = state.seats.filter(
        (s) => s.tenantId === tenant.tenantId && s.status === 'OCCUPIED' && s.occupiedByStudentId
      );

      occupiedSeats.forEach((seat, idx) => {
        const student = state.students.find((st) => st.id === seat.occupiedByStudentId);
        const bldg = tenantBuildings.find((b) => b.id === seat.buildingId);

        const stuNodeId = `occ_stu_${seat.occupiedByStudentId}`;
        const seatNodeId = `occ_seat_${seat.id}`;

        nodes.push({
          id: stuNodeId,
          title: student?.fullName || seat.occupiedByStudentId!,
          subtitle: student?.registrationNumber || 'Resident',
          badge: student?.quotaCategory || 'RESIDENT',
          column: 0,
          row: idx,
          x: PADDING_X,
          y: PADDING_Y + idx * ROW_GAP,
          statusColor: 'slate',
          metadata: {
            'Student ID': seat.occupiedByStudentId!,
            'Registration No': student?.registrationNumber || '—',
            'Department': student?.department || '—',
          },
        });

        nodes.push({
          id: seatNodeId,
          title: `Cot ${seat.roomNumber}-${seat.seatLabel}`,
          subtitle: bldg?.name || seat.buildingId,
          badge: 'ACTIVE_OCCUPANT',
          column: 1,
          row: idx,
          x: PADDING_X + COL_GAP,
          y: PADDING_Y + idx * ROW_GAP,
          statusColor: 'emerald',
          metadata: {
            'Cot ID': seat.id,
            'Room Number': seat.roomNumber,
            'Allocation ID': seat.allocationId || '—',
          },
        });

        edges.push({
          id: `edge_occ_${seat.id}`,
          sourceId: stuNodeId,
          targetId: seatNodeId,
          label: 'OCCUPIES_COT',
        });
      });
    }

    const maxX = nodes.reduce((acc, n) => Math.max(acc, n.x + NODE_WIDTH + 60), 760);
    const maxY = nodes.reduce((acc, n) => Math.max(acc, n.y + 96), 420);

    return {
      nodes,
      edges,
      canvasWidth: maxX,
      canvasHeight: maxY,
    };
  }, [
    activeGraphTab,
    draftOrgUnits,
    draftRoles,
    draftReportingEdges,
    draftAuthorityEdges,
    tenantUsers,
    tenantBuildings,
    state.floors,
    state.rooms,
    state.seats,
    state.students,
    tenant.tenantId,
    tenant.institutionName,
    liveValidation,
  ]);

  const selectedNode = useMemo(
    () => visualGraph.nodes.find((n) => n.id === selectedNodeId) || visualGraph.nodes[0] || null,
    [visualGraph.nodes, selectedNodeId]
  );

  // ============================================================================
  // DRAFT MUTATION HANDLERS
  // ============================================================================
  const handleAddOrgUnit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEditDraft || !newUnitName.trim() || !newUnitCode.trim()) return;
    const newId = `org_${newUnitCode.toLowerCase().replace(/[^a-z0-9]/g, '')}_${Date.now().toString(36)}`;
    const unit: OrganizationalUnitNode = {
      id: newId,
      tenantId: tenant.tenantId,
      unitType: newUnitType,
      name: newUnitName.trim(),
      code: newUnitCode.trim().toUpperCase(),
      parentId: newUnitParentId || null,
      linkedPhysicalTargetId: null,
      active: true,
    };
    setDraftOrgUnits((prev) => [...prev, unit]);
    setSelectedNodeId(newId);
    setNewUnitName('');
    setNewUnitCode('');
  };

  const handleRemoveOrgUnit = (unitId: string) => {
    if (!canEditDraft) return;
    setDraftOrgUnits((prev) => prev.filter((u) => u.id !== unitId));
  };

  const handleAddReportingEdge = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEditDraft || !subordinateUserId || !supervisorUserId) return;
    const newEdge: ReportingRelationshipEdge = {
      id: `rep_${Date.now().toString(36)}`,
      tenantId: tenant.tenantId,
      subordinateUserId,
      supervisorUserId,
      relationshipType: 'DIRECT_SUPERVISION',
      scopeBuildingId: reportingScopeBuildingId || null,
      active: true,
      establishedAt: new Date().toISOString(),
    };
    setDraftReportingEdges((prev) => [...prev, newEdge]);
  };

  const handleRemoveReportingEdge = (edgeId: string) => {
    if (!canEditDraft) return;
    setDraftReportingEdges((prev) => prev.filter((e) => e.id !== edgeId));
  };

  const handleAddCustomRole = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEditDraft || !newRoleName.trim()) return;
    const internalRoleId = `role_custom_${newRoleName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')}_${Date.now().toString(36).slice(-4)}`;
    const newRole: RoleDisplayDefinition = {
      internalRoleId,
      tenantId: tenant.tenantId,
      canonicalKey: 'CUSTOM_ROLE',
      displayName: newRoleName.trim(),
      description: newRoleDescription.trim() || 'Institution-configured custom operational role.',
      scopeLevel: newRoleScope,
      permissions: newRolePerms,
      isSystemProtected: false,
    };
    setDraftRoles((prev) => [...prev, newRole]);
    setNewRoleName('');
    setNewRoleDescription('');
  };

  const togglePermissionInNewRole = (perm: PermissionKey) => {
    setNewRolePerms((prev) => (prev.includes(perm) ? prev.filter((p) => p !== perm) : [...prev, perm]));
  };

  const handleSaveDraftClick = async () => {
    await onSaveDraft({
      revisionId:
        activeRevision &&
        (activeRevision.lifecycleState === 'DRAFT' || activeRevision.lifecycleState === 'REJECTED')
          ? activeRevision.id
          : undefined,
      title: revisionTitle,
      description: revisionDescription,
      expectedVersion: activeRevision?.version,
      proposedOrgUnits: draftOrgUnits,
      proposedRoles: draftRoles,
      proposedReportingEdges: draftReportingEdges,
      proposedAuthorityEdges: draftAuthorityEdges,
    });
  };

  const handleTransitionClick = async (targetState: RevisionLifecycleState) => {
    if (!activeRevision) return;
    await onTransitionRevision({
      revisionId: activeRevision.id,
      targetState,
      expectedVersion: activeRevision.version,
      reason: transitionReason,
    });
  };

  return (
    <div className="space-y-5">
      {/* =====================================================================
          TOP COMMAND BAR: REVISION LIFECYCLE & GRAPH LENS SWITCHER
         ===================================================================== */}
      <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950">
        <div className="p-4 sm:px-6 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="font-mono text-[10px] uppercase tracking-widest px-2 py-0.5 bg-slate-900 text-white dark:bg-white dark:text-slate-950 font-semibold">
                FIVE-GRAPH GOVERNANCE STUDIO
              </span>
              <span className="font-mono text-[11px] text-slate-500">
                DFS Cycle Detection · Privilege Escalation Guard · Transactional Revisions
              </span>
            </div>
            <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white mt-1">
              Visual Organizational Hierarchy, Reporting Lines &amp; Authority Graph Builder
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="hierarchy-rev-select" className="sr-only">
              Select Hierarchy Revision
            </label>
            <select
              id="hierarchy-rev-select"
              value={selectedRevisionId}
              onChange={(e) => setSelectedRevisionId(e.target.value)}
              className="px-3 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-white"
            >
              <option value="LIVE_BASELINE">LIVE PUBLISHED GRAPH (New Draft Workspace)</option>
              {tenantRevisions.map((r) => (
                <option key={r.id} value={r.id}>
                  [{r.lifecycleState}] {r.title} (v{r.version})
                </option>
              ))}
            </select>

            {canEditDraft && (
              <button
                type="button"
                onClick={handleSaveDraftClick}
                className="px-3.5 py-1.5 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold font-mono uppercase tracking-wider transition-colors cursor-pointer"
              >
                {activeRevision ? `Save Draft (v${activeRevision.version + 1})` : 'Create Hierarchy Revision Draft'}
              </button>
            )}
          </div>
        </div>

        {/* Transactional Lifecycle Pipeline Strip */}
        <div className="px-4 sm:px-6 py-2.5 bg-slate-50 dark:bg-slate-900/70 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
            {(
              ['DRAFT', 'VALIDATING', 'SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'PUBLISHED'] as RevisionLifecycleState[]
            ).map((step, idx) => {
              const isCurrent = activeRevision
                ? activeRevision.lifecycleState === step
                : step === 'PUBLISHED';
              return (
                <React.Fragment key={step}>
                  <span
                    className={`px-2 py-0.5 border ${
                      isCurrent
                        ? 'border-blue-700 bg-blue-700 text-white font-semibold'
                        : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-slate-500'
                    }`}
                  >
                    {idx + 1}.{step}
                  </span>
                  {idx < 5 && <span className="text-slate-400">→</span>}
                </React.Fragment>
              );
            })}
          </div>

          {activeRevision && (
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={transitionReason}
                onChange={(e) => setTransitionReason(e.target.value)}
                placeholder="Audit reason..."
                aria-label="Revision transition reason"
                className="px-2.5 py-1 text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 w-52"
              />
              {activeRevision.lifecycleState === 'DRAFT' && (
                <button
                  type="button"
                  onClick={() => handleTransitionClick('SUBMITTED')}
                  disabled={liveValidation ? !liveValidation.valid : false}
                  className="px-3 py-1 bg-indigo-700 hover:bg-indigo-800 disabled:opacity-40 text-white text-xs font-semibold cursor-pointer"
                >
                  Submit Proposal
                </button>
              )}
              {activeRevision.lifecycleState === 'SUBMITTED' && canApproveAndPublish && (
                <button
                  type="button"
                  onClick={() => handleTransitionClick('UNDER_REVIEW')}
                  className="px-3 py-1 bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold cursor-pointer"
                >
                  Start Executive Review
                </button>
              )}
              {activeRevision.lifecycleState === 'UNDER_REVIEW' && canApproveAndPublish && (
                <button
                  type="button"
                  onClick={() => handleTransitionClick('APPROVED')}
                  className="px-3 py-1 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold cursor-pointer"
                >
                  Approve Graph
                </button>
              )}
              {activeRevision.lifecycleState === 'APPROVED' && canApproveAndPublish && (
                <button
                  type="button"
                  onClick={() => handleTransitionClick('PUBLISHED')}
                  className="px-3 py-1 bg-slate-900 hover:bg-slate-800 dark:bg-white dark:text-slate-950 text-white text-xs font-semibold cursor-pointer"
                >
                  Publish Atomically
                </button>
              )}
            </div>
          )}
        </div>

        {/* 5 Relationship Graph Lens Switcher Tabs */}
        <div className="px-4 sm:px-6 flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-slate-950">
          <div className="flex flex-wrap items-center gap-1 py-2">
            {[
              {
                key: 'ORG_MEMBERSHIP' as GraphTabKey,
                label: '1. Org Structure & Units',
                count: draftOrgUnits.length,
              },
              {
                key: 'REPORTING_LINES' as GraphTabKey,
                label: '2. Reporting Lines',
                count: draftReportingEdges.length,
              },
              {
                key: 'AUTHORITY_SCOPES' as GraphTabKey,
                label: '3. Authority & Custom Roles',
                count: draftRoles.length,
              },
              {
                key: 'PHYSICAL_CONTAINMENT' as GraphTabKey,
                label: '4. Physical Containment',
                count: tenantBuildings.length,
              },
              {
                key: 'RESOURCE_OCCUPANCY' as GraphTabKey,
                label: '5. Resource Occupancy',
                count: state.seats.filter((s) => s.tenantId === tenant.tenantId && s.status === 'OCCUPIED').length,
              },
            ].map((tab) => {
              const active = activeGraphTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => {
                    setActiveGraphTab(tab.key);
                    setSelectedNodeId(null);
                  }}
                  className={`px-3 py-1.5 text-xs font-mono border transition-colors cursor-pointer flex items-center gap-2 ${
                    active
                      ? 'border-slate-900 bg-slate-900 text-white dark:border-white dark:bg-white dark:text-slate-950 font-semibold'
                      : 'border-transparent text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-900'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span className="px-1.5 py-0.2 bg-slate-200/70 dark:bg-slate-800 text-[10px] tabular-nums">
                    {tab.count}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Search & Zoom Controls */}
          <div className="flex items-center gap-2 py-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Locate node..."
                aria-label="Filter graph nodes"
                className="pl-8 pr-2.5 py-1 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 w-40"
              />
            </div>
            <div className="flex items-center border border-slate-300 dark:border-slate-700">
              <button
                type="button"
                onClick={() => setCanvasZoom((z) => Math.max(0.75, Number((z - 0.15).toFixed(2))))}
                aria-label="Zoom out graph"
                className="p-1.5 hover:bg-slate-100 dark:hover:bg-slate-900 cursor-pointer"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <span className="px-2 font-mono text-[11px] tabular-nums">
                {Math.round(canvasZoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setCanvasZoom((z) => Math.min(1.3, Number((z + 0.15).toFixed(2))))}
                aria-label="Zoom in graph"
                className="p-1.5 hover:bg-slate-100 dark:hover:bg-slate-900 cursor-pointer"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* =====================================================================
          VALIDATION BANNER: CYCLE DETECTION & PRIVILEGE ESCALATION REPORT
         ===================================================================== */}
      {liveValidation &&
        (liveValidation.graphCycleErrors.length > 0 ||
          liveValidation.privilegeEscalationErrors.length > 0) && (
          <div
            role="alert"
            className="p-4 border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-900 dark:text-rose-200 space-y-1"
          >
            <div className="font-mono font-semibold uppercase flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
              <span>BLOCKING GRAPH INVARIANT VIOLATION DETECTED</span>
            </div>
            {liveValidation.graphCycleErrors.map((err, i) => (
              <div key={i} className="font-mono">
                • [CYCLE_DETECTED] {err}
              </div>
            ))}
            {liveValidation.privilegeEscalationErrors.map((err, i) => (
              <div key={i} className="font-mono">
                • [PRIVILEGE_ESCALATION_BLOCKED] {err}
              </div>
            ))}
          </div>
        )}

      {/* =====================================================================
          MAIN WORKSPACE: VISUAL NODE-AND-CONNECTOR CANVAS (LEFT 8 COLS) +
          CONTEXTUAL INSPECTOR & MUTATION STUDIO (RIGHT 4 COLS)
         ===================================================================== */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Center Visual Graph Canvas (8 cols) */}
        <div className="lg:col-span-8 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 overflow-hidden">
          <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 flex items-center justify-between text-[11px] font-mono">
            <span className="font-semibold text-slate-800 dark:text-slate-200">
              INTERACTIVE TOPOLOGICAL GRAPH CANVAS // {activeGraphTab}
            </span>
            <span className="text-slate-500 tabular-nums">
              {visualGraph.nodes.length} Nodes · {visualGraph.edges.length} Directed Edges
            </span>
          </div>

          {visualGraph.nodes.length === 0 ? (
            <div className="p-12 text-center graph-dot-surface min-h-[380px] flex flex-col items-center justify-center">
              <Network className="w-8 h-8 text-slate-400 mb-3" />
              <div className="font-mono text-xs font-semibold uppercase text-slate-800 dark:text-slate-200">
                0 Nodes Recorded in {activeGraphTab} Graph
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mt-1">
                No operational records exist in this graph plane yet. Use the creation inspector on the right to add organizational units, reporting relationships,buildings, or resident allocations.
              </p>
            </div>
          ) : (
            <div className="overflow-auto graph-dot-surface max-h-[540px] p-2">
              <svg
                width={Math.round(visualGraph.canvasWidth * canvasZoom)}
                height={Math.round(visualGraph.canvasHeight * canvasZoom)}
                viewBox={`0 0 ${visualGraph.canvasWidth} ${visualGraph.canvasHeight}`}
                className="select-none"
                role="img"
                aria-label={`Visual graph canvas for ${activeGraphTab}`}
              >
                <defs>
                  <marker
                    id="graph-arrow-normal"
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1 L 10 5 L 0 9 z" fill="#64748B" />
                  </marker>
                  <marker
                    id="graph-arrow-warning"
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1 L 10 5 L 0 9 z" fill="#DC2626" />
                  </marker>
                </defs>

                {/* Render Cubic Bezier Connector Paths */}
                {visualGraph.edges.map((edge) => {
                  const src = visualGraph.nodes.find((n) => n.id === edge.sourceId);
                  const dst = visualGraph.nodes.find((n) => n.id === edge.targetId);
                  if (!src || !dst) return null;

                  const x1 = src.x + 210;
                  const y1 = src.y + 34;
                  const x2 = dst.x;
                  const y2 = dst.y + 34;
                  const dx = Math.max(60, Math.abs(x2 - x1) * 0.5);
                  const pathD =
                    x2 >= x1
                      ? `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`
                      : `M ${src.x} ${y1} C ${src.x - 70} ${y1 - 50}, ${dst.x + 210 + 70} ${y2 - 50}, ${dst.x + 210} ${y2}`;

                  const midX = (x1 + x2) / 2;
                  const midY = (y1 + y2) / 2 - 6;

                  return (
                    <g key={edge.id}>
                      <path
                        d={pathD}
                        fill="none"
                        stroke={edge.isWarning ? '#DC2626' : '#64748B'}
                        strokeWidth={edge.isWarning ? '2' : '1.5'}
                        strokeDasharray={edge.isWarning ? '5 3' : undefined}
                        markerEnd={edge.isWarning ? 'url(#graph-arrow-warning)' : 'url(#graph-arrow-normal)'}
                      />
                      <text
                        x={midX}
                        y={midY}
                        textAnchor="middle"
                        fontSize="8.5"
                        fontFamily="JetBrains Mono"
                        fill={edge.isWarning ? '#DC2626' : '#475569'}
                      >
                        {edge.label}
                      </text>
                    </g>
                  );
                })}

                {/* Render Interactive Topological Nodes */}
                {visualGraph.nodes.map((node) => {
                  const isSelected = selectedNode?.id === node.id;
                  const matchesSearch =
                    searchQuery.trim().length > 0 &&
                    (node.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
                      node.subtitle.toLowerCase().includes(searchQuery.toLowerCase()));

                  const headerFill =
                    node.statusColor === 'slate'
                      ? '#0F172A'
                      : node.statusColor === 'blue'
                      ? '#1D4ED8'
                      : node.statusColor === 'emerald'
                      ? '#047857'
                      : node.statusColor === 'amber'
                      ? '#B45309'
                      : '#BE123C';

                  return (
                    <g
                      key={node.id}
                      transform={`translate(${node.x}, ${node.y})`}
                      onClick={() => setSelectedNodeId(node.id)}
                      className="cursor-pointer"
                    >
                      <rect
                        x="0"
                        y="0"
                        width="210"
                        height="68"
                        fill="#FFFFFF"
                        stroke={matchesSearch ? '#D97706' : isSelected ? '#1D4ED8' : '#334155'}
                        strokeWidth={isSelected || matchesSearch ? '2.25' : '1.25'}
                      />
                      <rect x="0" y="0" width="210" height="20" fill={headerFill} />
                      <text
                        x="8"
                        y="13.5"
                        fontSize="9"
                        fontFamily="JetBrains Mono"
                        fontWeight="600"
                        fill="#FFFFFF"
                      >
                        {node.badge}
                      </text>
                      <text
                        x="10"
                        y="39"
                        fontSize="11.5"
                        fontFamily="Plus Jakarta Sans"
                        fontWeight="700"
                        fill="#0F172A"
                      >
                        {node.title.length > 23 ? `${node.title.slice(0, 22)}…` : node.title}
                      </text>
                      <text
                        x="10"
                        y="55"
                        fontSize="9.5"
                        fontFamily="JetBrains Mono"
                        fill="#475569"
                      >
                        {node.subtitle.length > 26 ? `${node.subtitle.slice(0, 25)}…` : node.subtitle}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>
          )}
        </div>

        {/* Right Contextual Inspector & Graph Mutation Studio (4 cols) */}
        <div className="lg:col-span-4 space-y-4">
          {/* Selected Node Inspector Card */}
          <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950">
            <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-900 text-white font-mono text-[11px] flex items-center justify-between">
              <span>SELECTED NODE INSPECTOR</span>
              <span>{selectedNode ? selectedNode.badge : 'NONE'}</span>
            </div>

            {selectedNode ? (
              <div className="p-4 space-y-3 text-xs">
                <div>
                  <div className="font-display font-bold text-sm text-slate-900 dark:text-white">
                    {selectedNode.title}
                  </div>
                  <div className="font-mono text-[11px] text-slate-500 mt-0.5">
                    {selectedNode.subtitle}
                  </div>
                </div>

                <div className="border-t border-slate-200 dark:border-slate-800 pt-2.5 space-y-1.5">
                  {Object.entries(selectedNode.metadata).map(([k, v]) => (
                    <div key={k} className="flex items-center justify-between gap-2 font-mono text-[11px]">
                      <span className="text-slate-500">{k}:</span>
                      <span className="text-slate-900 dark:text-white font-medium truncate max-w-[180px]">
                        {v}
                      </span>
                    </div>
                  ))}
                </div>

                {activeGraphTab === 'ORG_MEMBERSHIP' &&
                  canEditDraft &&
                  selectedNode.badge !== 'INSTITUTION' && (
                    <button
                      type="button"
                      onClick={() => handleRemoveOrgUnit(selectedNode.id)}
                      className="w-full mt-2 px-3 py-1.5 border border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 font-mono text-[11px] flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Remove Unit from Draft</span>
                    </button>
                  )}
              </div>
            ) : (
              <div className="p-4 text-xs text-slate-500">
                Select any node on the graph canvas to inspect its canonical identifiers and scope bindings.
              </div>
            )}
          </div>

          {/* Contextual Draft Mutation Form for Active Graph Tab */}
          {activeGraphTab === 'ORG_MEMBERSHIP' && (
            <form
              onSubmit={handleAddOrgUnit}
              className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-3"
            >
              <div className="font-mono text-[11px] font-semibold uppercase text-slate-900 dark:text-white border-b border-slate-200 dark:border-slate-800 pb-2">
                + Add Organizational Unit Node
              </div>

              <div>
                <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                  Unit Name *
                </label>
                <input
                  type="text"
                  required
                  value={newUnitName}
                  onChange={(e) => setNewUnitName(e.target.value)}
                  placeholder="e.g. North Research Campus"
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                    Short Code *
                  </label>
                  <input
                    type="text"
                    required
                    value={newUnitCode}
                    onChange={(e) => setNewUnitCode(e.target.value.toUpperCase())}
                    placeholder="e.g. NRC"
                    className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                </div>
                <div>
                  <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                    Unit Type
                  </label>
                  <select
                    value={newUnitType}
                    onChange={(e) =>
                      setNewUnitType(e.target.value as OrganizationalUnitNode['unitType'])
                    }
                    className="w-full px-2 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  >
                    <option value="CAMPUS">CAMPUS</option>
                    <option value="HOSTEL_ZONE">HOSTEL_ZONE</option>
                    <option value="DIVISION">DIVISION</option>
                    <option value="DEPARTMENT">DEPARTMENT</option>
                    <option value="BUILDING">BUILDING</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                  Parent Unit (Containment)
                </label>
                <select
                  value={newUnitParentId}
                  onChange={(e) => setNewUnitParentId(e.target.value)}
                  className="w-full px-2 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="">— Root Level —</option>
                  {draftOrgUnits.map((u) => (
                    <option key={u.id} value={u.id}>
                      [{u.unitType}] {u.name} ({u.code})
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="submit"
                disabled={!canEditDraft}
                className="w-full py-2 bg-slate-900 hover:bg-slate-800 dark:bg-white dark:text-slate-950 disabled:opacity-40 text-white text-xs font-mono font-semibold uppercase cursor-pointer"
              >
                Append Node to Draft Graph
              </button>
            </form>
          )}

          {activeGraphTab === 'REPORTING_LINES' && (
            <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-3">
              <div className="font-mono text-[11px] font-semibold uppercase text-slate-900 dark:text-white border-b border-slate-200 dark:border-slate-800 pb-2">
                + Add Directed Reporting Line
              </div>

              <form onSubmit={handleAddReportingEdge} className="space-y-3">
                <div>
                  <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                    Subordinate Staff Account *
                  </label>
                  <select
                    required
                    value={subordinateUserId}
                    onChange={(e) => setSubordinateUserId(e.target.value)}
                    className="w-full px-2 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  >
                    <option value="">Select subordinate...</option>
                    {tenantUsers
                      .filter((u) => u.canonicalRole !== 'STUDENT')
                      .map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name} ({u.canonicalRole})
                        </option>
                      ))}
                  </select>
                </div>

                <div>
                  <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                    Supervising Authority *
                  </label>
                  <select
                    required
                    value={supervisorUserId}
                    onChange={(e) => setSupervisorUserId(e.target.value)}
                    className="w-full px-2 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  >
                    <option value="">Select supervisor...</option>
                    {tenantUsers
                      .filter((u) => u.canonicalRole !== 'STUDENT')
                      .map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name} ({u.canonicalRole})
                        </option>
                      ))}
                  </select>
                </div>

                <button
                  type="submit"
                  disabled={!canEditDraft}
                  className="w-full py-2 bg-slate-900 hover:bg-slate-800 dark:bg-white dark:text-slate-950 disabled:opacity-40 text-white text-xs font-mono font-semibold uppercase cursor-pointer"
                >
                  Add Reporting Edge (Cycle-Checked)
                </button>
              </form>

              {draftReportingEdges.length > 0 && (
                <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
                  <div className="font-mono text-[10px] uppercase text-slate-500">
                    Active Draft Reporting Edges ({draftReportingEdges.length})
                  </div>
                  {draftReportingEdges.map((edge) => {
                    const sub = tenantUsers.find((u) => u.id === edge.subordinateUserId);
                    const sup = tenantUsers.find((u) => u.id === edge.supervisorUserId);
                    return (
                      <div
                        key={edge.id}
                        className="p-2 border border-slate-200 dark:border-slate-800 flex items-center justify-between text-[11px] font-mono"
                      >
                        <span className="truncate">
                          {sub?.name || edge.subordinateUserId} → {sup?.name || edge.supervisorUserId}
                        </span>
                        {canEditDraft && (
                          <button
                            type="button"
                            onClick={() => handleRemoveReportingEdge(edge.id)}
                            className="text-rose-600 hover:text-rose-800 ml-2 cursor-pointer"
                          >
                            Remove
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {activeGraphTab === 'AUTHORITY_SCOPES' && (
            <form
              onSubmit={handleAddCustomRole}
              className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-3"
            >
              <div className="font-mono text-[11px] font-semibold uppercase text-slate-900 dark:text-white border-b border-slate-200 dark:border-slate-800 pb-2">
                + Define Custom Scoped Role
              </div>

              <div>
                <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                  Role Display Title *
                </label>
                <input
                  type="text"
                  required
                  value={newRoleName}
                  onChange={(e) => setNewRoleName(e.target.value)}
                  placeholder="e.g. Fire & Safety Compliance Officer"
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </div>

              <div>
                <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                  Authority Scope Boundary
                </label>
                <select
                  value={newRoleScope}
                  onChange={(e) =>
                    setNewRoleScope(e.target.value as RoleDisplayDefinition['scopeLevel'])
                  }
                  className="w-full px-2 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="BUILDING">BUILDING (ABAC Building-Scoped)</option>
                  <option value="OPERATIONAL">OPERATIONAL (Hostel Office Scope)</option>
                  <option value="CAMPUS">CAMPUS (Campus Zone Scope)</option>
                  <option value="INSTITUTION">INSTITUTION (Executive Scope)</option>
                </select>
              </div>

              <div>
                <div className="font-mono text-[10px] uppercase text-slate-500 mb-1">
                  Granted Permissions (Escalation-Checked)
                </div>
                <div className="max-h-40 overflow-y-auto border border-slate-200 dark:border-slate-800 p-2 space-y-1">
                  {ALL_AVAILABLE_PERMISSIONS.map((p) => (
                    <label
                      key={p.key}
                      className="flex items-center justify-between gap-2 text-[11px] font-mono cursor-pointer py-0.5"
                    >
                      <span className="flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={newRolePerms.includes(p.key)}
                          onChange={() => togglePermissionInNewRole(p.key)}
                        />
                        <span>{p.key}</span>
                      </span>
                      {p.executiveProtected && (
                        <span className="text-[9px] px-1 bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300">
                          EXEC
                        </span>
                      )}
                    </label>
                  ))}
                </div>
              </div>

              <button
                type="submit"
                disabled={!canEditDraft}
                className="w-full py-2 bg-slate-900 hover:bg-slate-800 dark:bg-white dark:text-slate-950 disabled:opacity-40 text-white text-xs font-mono font-semibold uppercase cursor-pointer"
              >
                Add Custom Role to Draft
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
