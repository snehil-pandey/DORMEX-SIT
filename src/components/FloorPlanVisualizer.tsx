/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Architectural CAD Studio & Transactional Floor Plan Revision Workspace.
 *
 * Design Architecture:
 * - Three-Pane Spatial Studio:
 *   1. Collapsible Left Structure & Layer Tree (Floor -> Wing -> Room -> Cot + CAD Layer Toggles)
 *   2. Expansive Central Architectural SVG Canvas with X/Y Coordinate Rulers, Doorway Swing Arcs,
 *      Pointer Drag/Resize with 5px Grid Snapping & Dynamic Alignment Guides, Live Baseline Diff Ghosting,
 *      and Interactive Bottom-Right SVG Minimap.
 *   3. Context-Sensitive Right Inspector Drawer (Geometry & Capacity, Active Allocation Protection Guard,
 *      and Atomic Transactional Publishing Lifecycle: DRAFT -> SUBMITTED -> UNDER_REVIEW -> APPROVED -> PUBLISHED).
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  ActiveEditorPresence,
  AllocationConflictResolution,
  CanonicalRoleKey,
  FloorPlanRevision,
  FloorRecord,
  HostelBuilding,
  RevisionValidationReport,
  RoomRecord,
  SeatRecord,
  StudentRecord,
  TerminologyDictionary,
} from '../domain/types';
import { sanitizeImportedSvg } from '../domain/revisionEngine';
import {
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Move,
  Edit3,
  Eye,
  Plus,
  Trash2,
  Undo2,
  Redo2,
  ShieldAlert,
  CheckCircle2,
  Send,
  FileCode,
  History,
  Users,
  Layers,
  PanelLeftClose,
  PanelLeftOpen,
  Grid,
  Ruler,
  GitCompare,
  Search,
  ChevronRight,
  ChevronDown,
  Maximize2,
  MousePointer,
  Lock,
} from 'lucide-react';

interface FloorPlanVisualizerProps {
  building: HostelBuilding;
  floors: FloorRecord[];
  rooms: RoomRecord[];
  seats: SeatRecord[];
  students?: StudentRecord[];
  revisions?: FloorPlanRevision[];
  activeEditors?: ActiveEditorPresence[];
  terminology: TerminologyDictionary;
  currentStudentId?: string | null;
  activeUserRole?: CanonicalRoleKey;
  selectedSeatId: string | null;
  onSelectSeat?: (seat: SeatRecord) => void;
  interactiveSelection?: boolean;
  onApiCall?: (
    endpoint: string,
    body: Record<string, unknown>,
    successMsg?: string
  ) => Promise<void>;
}

interface DraftSnapshot {
  rooms: RoomRecord[];
  seats: SeatRecord[];
  resolutions: AllocationConflictResolution[];
}

type InspectorTab = 'PROPERTIES' | 'PUBLISH_GUARD' | 'HISTORY';

export const FloorPlanVisualizer: React.FC<FloorPlanVisualizerProps> = ({
  building,
  floors,
  rooms,
  seats,
  students = [],
  revisions = [],
  activeEditors = [],
  terminology,
  currentStudentId,
  activeUserRole = 'STUDENT',
  selectedSeatId,
  onSelectSeat,
  interactiveSelection = false,
  onApiCall,
}) => {
  const buildingFloors = useMemo(
    () =>
      floors
        .filter((f) => f.buildingId === building.id)
        .sort((a, b) => a.floorNumber - b.floorNumber),
    [floors, building.id]
  );

  const [activeFloorNum, setActiveFloorNum] = useState<number>(
    buildingFloors[0]?.floorNumber || 1
  );

  const activeFloor = useMemo(
    () =>
      buildingFloors.find((f) => f.floorNumber === activeFloorNum) ||
      buildingFloors[0],
    [buildingFloors, activeFloorNum]
  );

  // Studio Panels & Layer Toggles
  const [showLeftTree, setShowLeftTree] = useState<boolean>(true);
  const [treeSearchQuery, setTreeSearchQuery] = useState<string>('');
  const [expandedRoomIdsInTree, setExpandedRoomIdsInTree] = useState<Record<string, boolean>>({});
  const [showRulers, setShowRulers] = useState<boolean>(true);
  const [showDimensions, setShowDimensions] = useState<boolean>(true);
  const [showBaselineGhost, setShowBaselineGhost] = useState<boolean>(true);
  const [snapToGrid, setSnapToGrid] = useState<boolean>(true);
  const [showMinimap, setShowMinimap] = useState<boolean>(true);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('PROPERTIES');

  // Viewport Zoom & Pan state
  const [zoomPercent, setZoomPercent] = useState<number>(100);
  const [panOffset, setPanOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [activeTool, setActiveTool] = useState<'SELECT' | 'PAN'>('SELECT');

  // Editor Mode vs Live Authoritative Mode
  const canUseGeometryEditor =
    activeUserRole === 'HOSTEL_OFFICE' ||
    activeUserRole === 'WARDEN' ||
    activeUserRole === 'CHIEF_WARDEN';

  const [editorMode, setEditorMode] = useState<boolean>(false);
  const [activeRevisionId, setActiveRevisionId] = useState<string | null>(null);
  const [revisionTitle, setRevisionTitle] = useState<string>('');
  const [revisionDescription, setRevisionDescription] = useState<string>('');
  const [expectedVersion, setExpectedVersion] = useState<number | undefined>(undefined);

  // Draft Rooms, Seats, and Conflict Resolutions
  const [draftRooms, setDraftRooms] = useState<RoomRecord[]>([]);
  const [draftSeats, setDraftSeats] = useState<SeatRecord[]>([]);
  const [conflictResolutions, setConflictResolutions] = useState<
    AllocationConflictResolution[]
  >([]);
  const [selectedRoomId, setSelectedRoomId] = useState<string | null>(null);
  const [selectedRoomIds, setSelectedRoomIds] = useState<string[]>([]);
  const [spatialViewMode, setSpatialViewMode] = useState<'SPLIT' | 'MAP' | 'LIST'>('SPLIT');
  const [hoveredRoomId, setHoveredRoomId] = useState<string | null>(null);
  const [confirmDeleteRoomId, setConfirmDeleteRoomId] = useState<string | null>(null);
  const [isDirty, setIsDirty] = useState<boolean>(false);

  const toggleRoomSelection = (roomId: string, multi: boolean) => {
    setSelectedRoomId(roomId);
    if (multi) {
      setSelectedRoomIds((prev) =>
        prev.includes(roomId) ? prev.filter((id) => id !== roomId) : [...prev, roomId]
      );
    } else {
      setSelectedRoomIds([roomId]);
    }
  };

  // Pointer Drag / Resize Interaction State on SVG Canvas
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [dragState, setDragState] = useState<{
    mode: 'MOVE_ROOM' | 'RESIZE_ROOM' | 'PAN_CANVAS';
    roomId?: string;
    startClientX: number;
    startClientY: number;
    initialBounds?: { x: number; y: number; width: number; height: number };
    initialPan?: { x: number; y: number };
  } | null>(null);
  const [alignmentGuides, setAlignmentGuides] = useState<{
    verticalX: number | null;
    horizontalY: number | null;
  }>({ verticalX: null, horizontalY: null });

  // Undo / Redo Stacks
  const [undoStack, setUndoStack] = useState<DraftSnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<DraftSnapshot[]>([]);

  // SVG Import Sanitizer Modal/Drawer
  const [showSvgSanitizer, setShowSvgSanitizer] = useState<boolean>(false);
  const [rawSvgInput, setRawSvgInput] = useState<string>('');
  const [svgSanitizeResult, setSvgSanitizeResult] = useState<{
    sanitizedSvg: string;
    removedThreats: string[];
    safe: boolean;
  } | null>(null);

  // Live floor rooms & seats
  const liveFloorRooms = useMemo(
    () =>
      rooms.filter(
        (r) => r.buildingId === building.id && r.floorNumber === activeFloorNum
      ),
    [rooms, building.id, activeFloorNum]
  );

  const liveFloorSeats = useMemo(
    () =>
      seats.filter(
        (s) =>
          s.buildingId === building.id &&
          liveFloorRooms.some((r) => r.id === s.roomId)
      ),
    [seats, building.id, liveFloorRooms]
  );

  // Ensure a room is selected in live view too for rich inspection
  useEffect(() => {
    if (!selectedRoomId && liveFloorRooms.length > 0) {
      setSelectedRoomId(liveFloorRooms[0].id);
    }
  }, [liveFloorRooms, selectedRoomId]);

  // Floor Revisions for the current floor
  const floorRevisions = useMemo(
    () =>
      revisions.filter(
        (rev) =>
          rev.buildingId === building.id && rev.floorNumber === activeFloorNum
      ),
    [revisions, building.id, activeFloorNum]
  );

  const activeRevisionObj = useMemo(
    () => floorRevisions.find((r) => r.id === activeRevisionId) || null,
    [floorRevisions, activeRevisionId]
  );

  // Initialize draft state when entering editor mode or switching floors
  const initializeDraftFromLive = () => {
    setDraftRooms(structuredClone(liveFloorRooms));
    setDraftSeats(structuredClone(liveFloorSeats));
    setConflictResolutions([]);
    setActiveRevisionId(null);
    setExpectedVersion(undefined);
    setRevisionTitle(
      `${building.code} Floor ${activeFloorNum} Geometry & Capacity Revision`
    );
    setRevisionDescription('Proposed floor layout and room capacity update');
    setSelectedRoomId(liveFloorRooms[0]?.id || null);
    setUndoStack([]);
    setRedoStack([]);
    setIsDirty(false);
  };

  const loadRevisionIntoEditor = (rev: FloorPlanRevision) => {
    setDraftRooms(structuredClone(rev.proposedRooms));
    setDraftSeats(structuredClone(rev.proposedSeats));
    setConflictResolutions(structuredClone(rev.conflictResolutions || []));
    setActiveRevisionId(rev.id);
    setExpectedVersion(rev.version);
    setRevisionTitle(rev.title);
    setRevisionDescription(rev.description);
    setSelectedRoomId(rev.proposedRooms[0]?.id || null);
    setUndoStack([]);
    setRedoStack([]);
    setIsDirty(false);
    setEditorMode(true);
    setInspectorTab('PUBLISH_GUARD');
  };

  useEffect(() => {
    if (editorMode && !activeRevisionId) {
      initializeDraftFromLive();
    } else if (!editorMode) {
      setSelectedRoomId(liveFloorRooms[0]?.id || null);
    }
  }, [activeFloorNum, building.id]);

  // Send presence heartbeat when in editor mode
  useEffect(() => {
    if (!editorMode || !activeFloor || !onApiCall) return;
    onApiCall('/api/collaboration/presence', {
      resourceType: 'FLOOR_PLAN',
      resourceId: activeFloor.id,
      revisionId: activeRevisionId,
    });
  }, [editorMode, activeFloor?.id, activeRevisionId]);

  const pushHistoryCheckpoint = () => {
    setUndoStack((prev) => [
      ...prev.slice(-19),
      {
        rooms: structuredClone(draftRooms),
        seats: structuredClone(draftSeats),
        resolutions: structuredClone(conflictResolutions),
      },
    ]);
    setRedoStack([]);
    setIsDirty(true);
  };

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    const previous = undoStack[undoStack.length - 1];
    setRedoStack((r) => [
      ...r,
      {
        rooms: structuredClone(draftRooms),
        seats: structuredClone(draftSeats),
        resolutions: structuredClone(conflictResolutions),
      },
    ]);
    setUndoStack((u) => u.slice(0, -1));
    setDraftRooms(previous.rooms);
    setDraftSeats(previous.seats);
    setConflictResolutions(previous.resolutions);
    setIsDirty(true);
  };

  const handleRedo = () => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setUndoStack((u) => [
      ...u,
      {
        rooms: structuredClone(draftRooms),
        seats: structuredClone(draftSeats),
        resolutions: structuredClone(conflictResolutions),
      },
    ]);
    setRedoStack((r) => r.slice(0, -1));
    setDraftRooms(next.rooms);
    setDraftSeats(next.seats);
    setConflictResolutions(next.resolutions);
    setIsDirty(true);
  };

  // Client-side live validation preview (mirrors server validateFloorPlanRevision)
  const localValidationReport: RevisionValidationReport = useMemo(() => {
    const geometryErrors: string[] = [];
    const overlapConflicts: string[] = [];
    const allocationImpacts: RevisionValidationReport['allocationImpacts'] = [];

    const seenNumbers = new Set<string>();
    for (const rm of draftRooms) {
      const norm = (rm.roomNumber || '').trim().toUpperCase();
      if (!norm) {
        geometryErrors.push(`Room ${rm.id} is missing a room number.`);
      } else if (seenNumbers.has(norm)) {
        geometryErrors.push(
          `Duplicate room number '${norm}' on Floor ${activeFloorNum}.`
        );
      }
      seenNumbers.add(norm);

      const b = rm.svgBounds;
      if (b.width < 40 || b.height < 40 || b.x < 0 || b.y < 0) {
        geometryErrors.push(`Room ${rm.roomNumber} has invalid dimensions.`);
      }
    }

    // Pairwise bounding-box overlap detection
    for (let i = 0; i < draftRooms.length; i++) {
      for (let j = i + 1; j < draftRooms.length; j++) {
        const rA = draftRooms[i];
        const rB = draftRooms[j];
        const a = rA.svgBounds;
        const b = rB.svgBounds;
        if (
          a.x < b.x + b.width &&
          a.x + a.width > b.x &&
          a.y < b.y + b.height &&
          a.y + a.height > b.y
        ) {
          overlapConflicts.push(
            `Room ${rA.roomNumber} overlaps with Room ${rB.roomNumber}.`
          );
        }
      }
    }

    // Allocation Protection Guard: check if occupied rooms were reduced below occupancy or removed
    for (const liveRoom of liveFloorRooms) {
      const occupiedInLive = liveFloorSeats.filter(
        (s) =>
          s.roomId === liveRoom.id &&
          s.status === 'OCCUPIED' &&
          s.occupiedByStudentId
      );
      if (occupiedInLive.length === 0) continue;

      const proposedRoom = draftRooms.find((r) => r.id === liveRoom.id);
      if (!proposedRoom || proposedRoom.status === 'OUT_OF_SERVICE') {
        for (const occSeat of occupiedInLive) {
          const stu = students.find((st) => st.id === occSeat.occupiedByStudentId);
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
            affectedRegistrationNumber: stu?.registrationNumber || 'RESIDENT',
            description: `Room ${liveRoom.roomNumber} houses ${
              stu?.fullName || occSeat.occupiedByStudentId
            } (Cot ${
              occSeat.seatLabel
            }) and cannot be removed or taken out of service without reassigning the student.`,
            requiresResolution: true,
          });
        }
        continue;
      }

      if (proposedRoom.capacity < occupiedInLive.length) {
        const displaced = occupiedInLive.filter(
          (ls) =>
            !draftSeats.some(
              (ds) => ds.id === ls.id && ds.roomId === liveRoom.id
            )
        );
        const targetList =
          displaced.length > 0
            ? displaced
            : occupiedInLive.slice(proposedRoom.capacity);
        for (const occSeat of targetList) {
          const stu = students.find((st) => st.id === occSeat.occupiedByStudentId);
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
            affectedRegistrationNumber: stu?.registrationNumber || 'RESIDENT',
            description: `Room ${liveRoom.roomNumber} has ${
              occupiedInLive.length
            } occupied beds; reducing capacity to ${
              proposedRoom.capacity
            } displaces ${
              stu?.fullName || occSeat.occupiedByStudentId
            } (Cot ${occSeat.seatLabel}).`,
            requiresResolution: true,
          });
        }
      }
    }

    let unresolvedCount = 0;
    for (const imp of allocationImpacts) {
      const res = conflictResolutions.find(
        (r) =>
          r.impactId === imp.impactId ||
          (imp.affectedStudentId && r.affectedStudentId === imp.affectedStudentId)
      );
      if (!res || !res.targetReplacementSeatId) {
        unresolvedCount += 1;
      }
    }

    return {
      valid:
        geometryErrors.length === 0 &&
        overlapConflicts.length === 0 &&
        unresolvedCount === 0,
      validatedAt: new Date().toISOString(),
      validatedAgainstLiveHash: activeFloor?.liveRevisionHash || 'live',
      geometryErrors,
      overlapConflicts,
      graphCycleErrors: [],
      privilegeEscalationErrors: [],
      allocationImpacts,
      unresolvedBlockingImpactsCount: unresolvedCount,
    };
  }, [
    draftRooms,
    draftSeats,
    conflictResolutions,
    liveFloorRooms,
    liveFloorSeats,
    students,
    activeFloorNum,
    activeFloor,
  ]);

  const displayedRooms = editorMode ? draftRooms : liveFloorRooms;
  const displayedSeats = editorMode ? draftSeats : liveFloorSeats;

  const selectedRoomObj = useMemo(
    () => displayedRooms.find((r) => r.id === selectedRoomId) || displayedRooms[0] || null,
    [displayedRooms, selectedRoomId]
  );

  const selectedDraftRoom = useMemo(
    () => (editorMode ? draftRooms.find((r) => r.id === selectedRoomId) || null : null),
    [editorMode, draftRooms, selectedRoomId]
  );

  // Snap helper
  const snapVal = (v: number) => (snapToGrid ? Math.round(v / 5) * 5 : Math.round(v));

  const updateSelectedRoomBounds = (delta: {
    dx?: number;
    dy?: number;
    dw?: number;
    dh?: number;
  }) => {
    if (!selectedDraftRoom) return;
    pushHistoryCheckpoint();
    setDraftRooms((prev) =>
      prev.map((r) => {
        if (r.id !== selectedDraftRoom.id) return r;
        return {
          ...r,
          svgBounds: {
            x: Math.max(20, Math.min(540, snapVal(r.svgBounds.x + (delta.dx || 0)))),
            y: Math.max(20, Math.min(260, snapVal(r.svgBounds.y + (delta.dy || 0)))),
            width: Math.max(
              60,
              Math.min(260, snapVal(r.svgBounds.width + (delta.dw || 0)))
            ),
            height: Math.max(
              60,
              Math.min(160, snapVal(r.svgBounds.height + (delta.dh || 0)))
            ),
          },
        };
      })
    );
  };

  // Pointer Drag & Resize Handlers on SVG Canvas
  const handleCanvasPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragState || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const scaleX = viewWidth / Math.max(1, rect.width);
    const scaleY = viewHeight / Math.max(1, rect.height);
    const deltaX = (e.clientX - dragState.startClientX) * scaleX;
    const deltaY = (e.clientY - dragState.startClientY) * scaleY;

    if (dragState.mode === 'PAN_CANVAS' && dragState.initialPan) {
      setPanOffset({
        x: Math.round(dragState.initialPan.x - deltaX),
        y: Math.round(dragState.initialPan.y - deltaY),
      });
      return;
    }

    if (!editorMode || !dragState.roomId || !dragState.initialBounds) return;

    const init = dragState.initialBounds;
    let nextX = init.x;
    let nextY = init.y;
    let nextW = init.width;
    let nextH = init.height;

    if (dragState.mode === 'MOVE_ROOM') {
      nextX = Math.max(20, Math.min(680 - init.width, snapVal(init.x + deltaX)));
      nextY = Math.max(20, Math.min(315 - init.height, snapVal(init.y + deltaY)));
    } else if (dragState.mode === 'RESIZE_ROOM') {
      nextW = Math.max(60, Math.min(280, snapVal(init.width + deltaX)));
      nextH = Math.max(60, Math.min(160, snapVal(init.height + deltaY)));
    }

    // Detect alignment with other rooms for visual CAD guide lines
    let guideX: number | null = null;
    let guideY: number | null = null;
    for (const other of draftRooms) {
      if (other.id === dragState.roomId) continue;
      if (Math.abs(other.svgBounds.x - nextX) <= 4) {
        nextX = other.svgBounds.x;
        guideX = nextX;
      }
      if (Math.abs(other.svgBounds.y - nextY) <= 4) {
        nextY = other.svgBounds.y;
        guideY = nextY;
      }
    }
    setAlignmentGuides({ verticalX: guideX, horizontalY: guideY });

    setDraftRooms((prev) =>
      prev.map((r) =>
        r.id === dragState.roomId
          ? {
              ...r,
              svgBounds: { x: nextX, y: nextY, width: nextW, height: nextH },
            }
          : r
      )
    );
  };

  const handleCanvasPointerUp = () => {
    if (dragState) {
      setDragState(null);
      setAlignmentGuides({ verticalX: null, horizontalY: null });
    }
  };

  const updateSelectedRoomCapacity = (newCapacity: number) => {
    if (!selectedDraftRoom) return;
    const clamped = Math.max(1, Math.min(4, newCapacity));
    pushHistoryCheckpoint();

    setDraftRooms((prev) =>
      prev.map((r) =>
        r.id === selectedDraftRoom.id
          ? {
              ...r,
              capacity: clamped,
              roomType:
                clamped === 1
                  ? 'SINGLE'
                  : clamped === 2
                  ? 'DOUBLE'
                  : clamped === 3
                  ? 'TRIPLE'
                  : 'QUAD',
            }
          : r
      )
    );

    const existingRoomSeats = draftSeats.filter(
      (s) => s.roomId === selectedDraftRoom.id
    );
    const otherSeats = draftSeats.filter(
      (s) => s.roomId !== selectedDraftRoom.id
    );
    const seatLabels = ['A', 'B', 'C', 'D'];
    const updatedRoomSeats: SeatRecord[] = [];

    for (let i = 0; i < clamped; i++) {
      if (existingRoomSeats[i]) {
        updatedRoomSeats.push(existingRoomSeats[i]);
      } else {
        const label = seatLabels[i] || `${i + 1}`;
        updatedRoomSeats.push({
          id: `seat_${selectedDraftRoom.id}_${label}`,
          tenantId: building.tenantId,
          buildingId: building.id,
          floorId: selectedDraftRoom.floorId,
          roomId: selectedDraftRoom.id,
          roomNumber: selectedDraftRoom.roomNumber,
          seatLabel: label,
          status: 'AVAILABLE',
          occupiedByStudentId: null,
          allocationId: null,
          features: ['Study Desk', 'LAN Port'],
        });
      }
    }

    setDraftSeats([...otherSeats, ...updatedRoomSeats]);
  };

  const handleAddNewDraftRoom = () => {
    if (!activeFloor) return;
    pushHistoryCheckpoint();
    const nextIdx = draftRooms.length + 1;
    const roomNumShort = `${activeFloorNum}0${nextIdx}`;
    const newRoomId = `rm_${building.id}_${roomNumShort}_${Date.now()
      .toString(36)
      .slice(-3)}`;
    const fullRoomNumber = `${building.code}-${roomNumShort}`;

    const newRoom: RoomRecord = {
      id: newRoomId,
      tenantId: building.tenantId,
      buildingId: building.id,
      floorId: activeFloor.id,
      floorNumber: activeFloorNum,
      roomNumber: fullRoomNumber,
      capacity: 2,
      occupiedCount: 0,
      genderRestriction: building.genderPolicy,
      roomType: 'DOUBLE',
      status: 'OPERATIONAL',
      svgBounds: {
        x: 40 + ((nextIdx - 1) % 3) * 165,
        y: nextIdx > 2 ? 196 : 36,
        width: 145,
        height: 105,
      },
    };

    const newSeats: SeatRecord[] = ['A', 'B'].map((label) => ({
      id: `seat_${newRoomId}_${label}`,
      tenantId: building.tenantId,
      buildingId: building.id,
      floorId: activeFloor.id,
      roomId: newRoomId,
      roomNumber: fullRoomNumber,
      seatLabel: label,
      status: 'AVAILABLE',
      occupiedByStudentId: null,
      allocationId: null,
      features: ['Study Desk', 'LAN Port'],
    }));

    setDraftRooms((prev) => [...prev, newRoom]);
    setDraftSeats((prev) => [...prev, ...newSeats]);
    setSelectedRoomId(newRoomId);
    setInspectorTab('PROPERTIES');
  };

  const handleConfirmDeleteRoom = (roomId: string) => {
    pushHistoryCheckpoint();
    setDraftRooms((prev) => prev.filter((r) => r.id !== roomId));
    setDraftSeats((prev) => prev.filter((s) => s.roomId !== roomId));
    setConfirmDeleteRoomId(null);
    if (selectedRoomId === roomId) {
      setSelectedRoomId(draftRooms.find((r) => r.id !== roomId)?.id || null);
    }
  };

  const handleAssignResolutionSeat = (
    impactId: string,
    affectedStudentId: string,
    targetReplacementSeatId: string
  ) => {
    setIsDirty(true);
    setConflictResolutions((prev) => {
      const filtered = prev.filter((r) => r.impactId !== impactId);
      if (!targetReplacementSeatId) return filtered;
      return [
        ...filtered,
        {
          impactId,
          affectedStudentId,
          action: 'REASSIGN_TO_SEAT',
          targetReplacementSeatId,
          authorizedByUserId: 'SESSION_AUTHORITY',
          resolutionNotes: `Authorized seat reassignment for displaced resident during revision.`,
        },
      ];
    });
  };

  // Available vacant seats in the building for conflict resolution dropdown
  const availableReplacementSeats = useMemo(() => {
    const activeFloorVacant = draftSeats.filter(
      (s) => s.status === 'AVAILABLE' && !s.occupiedByStudentId
    );
    const otherFloorsVacant = seats.filter(
      (s) =>
        s.buildingId === building.id &&
        s.floorId !== activeFloor?.id &&
        s.status === 'AVAILABLE' &&
        !s.occupiedByStudentId
    );
    return [...activeFloorVacant, ...otherFloorsVacant];
  }, [draftSeats, seats, building.id, activeFloor?.id]);

  // Dynamic SVG viewBox computed from zoom and pan
  const baseWidth = 720;
  const baseHeight = 350;
  const viewWidth = Math.round(baseWidth * (100 / zoomPercent));
  const viewHeight = Math.round(baseHeight * (100 / zoomPercent));
  const viewX = panOffset.x;
  const viewY = panOffset.y;

  const editorsOnThisFloor = useMemo(
    () =>
      activeEditors.filter(
        (e) =>
          e.resourceType === 'FLOOR_PLAN' && e.resourceId === activeFloor?.id
      ),
    [activeEditors, activeFloor?.id]
  );

  // Filtered rooms for Left Structure Tree
  const filteredTreeRooms = useMemo(() => {
    const q = treeSearchQuery.trim().toLowerCase();
    if (!q) return displayedRooms;
    return displayedRooms.filter((r) => {
      if (r.roomNumber.toLowerCase().includes(q) || r.roomType.toLowerCase().includes(q)) {
        return true;
      }
      const rSeats = displayedSeats.filter((s) => s.roomId === r.id);
      return rSeats.some((s) => {
        const stu = students.find((st) => st.id === s.occupiedByStudentId);
        return (
          s.seatLabel.toLowerCase().includes(q) ||
          (stu && stu.fullName.toLowerCase().includes(q))
        );
      });
    });
  }, [displayedRooms, displayedSeats, students, treeSearchQuery]);

  // Coordinate ruler ticks
  const xRulerTicks = [0, 80, 160, 240, 320, 400, 480, 560, 640, 720];
  const yRulerTicks = [0, 70, 140, 210, 280, 350];

  return (
    <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900 overflow-hidden">
      {/* =====================================================================
          1. COMPACT CONTEXTUAL STUDIO TOP BAR
         ===================================================================== */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => setShowLeftTree(!showLeftTree)}
            title={showLeftTree ? 'Collapse Structure & Layers Panel' : 'Expand Structure & Layers Panel'}
            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            {showLeftTree ? (
              <PanelLeftClose className="h-4 w-4" />
            ) : (
              <PanelLeftOpen className="h-4 w-4" />
            )}
          </button>

          <div className="min-w-0">
            <div className="flex items-center gap-2 text-[11px] font-mono text-slate-500 dark:text-slate-400">
              <span className="font-semibold text-slate-800 dark:text-slate-200">
                {building.code}
              </span>
              <span>·</span>
              <span className="truncate">{building.campusName}</span>
              <span>·</span>
              <span>Policy: {building.genderPolicy}</span>
              <span>·</span>
              <span>State: {building.lifecycleState}</span>
            </div>
            <h3 className="text-sm font-semibold font-display text-slate-900 dark:text-white truncate">
              {building.name} —{' '}
              {editorMode
                ? 'Architectural CAD Revision Studio'
                : `Authoritative Live ${terminology.floorSingular} Plan`}
            </h3>
          </div>
        </div>

        {/* Right Controls: Discreet Floor Switcher + Mode Toggle */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Floor Switcher Segmented Bar */}
          <div
            role="tablist"
            aria-label="Floor switcher"
            className="inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-0.5"
          >
            {buildingFloors.map((flr) => (
              <button
                key={flr.id}
                type="button"
                role="tab"
                aria-selected={activeFloorNum === flr.floorNumber}
                onClick={() => setActiveFloorNum(flr.floorNumber)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  activeFloorNum === flr.floorNumber
                    ? 'bg-slate-900 dark:bg-blue-600 text-white'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {terminology.floorSingular} {flr.floorNumber}
              </button>
            ))}
          </div>

          {/* Authoritative Live vs. Revision Editor Toggle */}
          {canUseGeometryEditor && (
            <button
              type="button"
              onClick={() => {
                if (!editorMode) {
                  initializeDraftFromLive();
                  setEditorMode(true);
                  setInspectorTab('PROPERTIES');
                } else {
                  setEditorMode(false);
                  setInspectorTab('PROPERTIES');
                }
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                editorMode
                  ? 'bg-amber-600 text-white hover:bg-amber-500'
                  : 'bg-slate-900 dark:bg-blue-600 text-white hover:bg-slate-800'
              }`}
            >
              {editorMode ? (
                <>
                  <Eye className="h-3.5 w-3.5" />
                  <span>Exit to Live View</span>
                </>
              ) : (
                <>
                  <Edit3 className="h-3.5 w-3.5" />
                  <span>Open Revision Editor</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {/* =====================================================================
          2. CONTEXTUAL CAD TOOLRIBBON & COLLABORATION PRESENCE BAR
         ===================================================================== */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs">
        {/* Left: Canvas Tools, Zoom, Pan, Layer Quick Toggles */}
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Pointer Select vs Pan Tool */}
          <div className="inline-flex items-center rounded-md border border-slate-200 dark:border-slate-800 p-0.5 bg-slate-50 dark:bg-slate-950">
            <button
              type="button"
              onClick={() => setActiveTool('SELECT')}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium ${
                activeTool === 'SELECT'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              <MousePointer className="h-3 w-3" />
              <span>Select</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTool('PAN')}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium ${
                activeTool === 'PAN'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              <Move className="h-3 w-3" />
              <span>Pan</span>
            </button>
          </div>

          <span className="text-slate-300 dark:text-slate-700">|</span>

          {/* Zoom Controls */}
          <button
            type="button"
            onClick={() => setZoomPercent((z) => Math.max(50, z - 25))}
            aria-label="Zoom out floor plan"
            className="rounded border border-slate-200 dark:border-slate-800 p-1 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <span className="font-mono tabular-nums text-[11px] font-semibold px-1">
            {zoomPercent}%
          </span>
          <button
            type="button"
            onClick={() => setZoomPercent((z) => Math.min(250, z + 25))}
            aria-label="Zoom in floor plan"
            className="rounded border border-slate-200 dark:border-slate-800 p-1 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              const targetRooms =
                selectedRoomIds.length > 1
                  ? displayedRooms.filter((r) => selectedRoomIds.includes(r.id))
                  : displayedRooms;
              if (targetRooms.length === 0) {
                setZoomPercent(100);
                setPanOffset({ x: 0, y: 0 });
                return;
              }
              const minX = Math.min(...targetRooms.map((r) => r.svgBounds.x));
              const minY = Math.min(...targetRooms.map((r) => r.svgBounds.y));
              const maxX = Math.max(...targetRooms.map((r) => r.svgBounds.x + r.svgBounds.width));
              const maxY = Math.max(...targetRooms.map((r) => r.svgBounds.y + r.svgBounds.height));
              const boxW = Math.max(120, maxX - minX + 48);
              const boxH = Math.max(80, maxY - minY + 48);
              const fitZoom = Math.min(
                225,
                Math.max(50, Math.round(Math.min(720 / boxW, 350 / boxH) * 100))
              );
              const centerX = (minX + maxX) / 2;
              const centerY = (minY + maxY) / 2;
              setZoomPercent(fitZoom);
              setPanOffset({
                x: Math.round(centerX - 360),
                y: Math.round(centerY - 175),
              });
            }}
            className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-800 px-2 py-1 text-[11px] hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <RotateCcw className="h-3 w-3" />
            <span>{selectedRoomIds.length > 1 ? `Fit (${selectedRoomIds.length})` : 'Fit'}</span>
          </button>

          <span className="text-slate-300 dark:text-slate-700">|</span>

          {/* Synchronized Map / Split / List View Switcher */}
          <div className="inline-flex items-center rounded-md border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-900 p-0.5">
            {(['SPLIT', 'MAP', 'LIST'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setSpatialViewMode(mode)}
                className={`px-2 py-0.5 rounded text-[11px] font-medium cursor-pointer ${
                  spatialViewMode === mode
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                {mode === 'SPLIT' ? 'Map + List' : mode === 'MAP' ? 'Map' : 'List'}
              </button>
            ))}
          </div>

          {/* CAD Layer Toggles */}
          <button
            type="button"
            onClick={() => setShowRulers(!showRulers)}
            className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] ${
              showRulers
                ? 'border-blue-600/40 bg-blue-50/60 dark:bg-blue-950/30 text-blue-700 dark:text-blue-300'
                : 'border-slate-200 dark:border-slate-800 text-slate-500'
            }`}
          >
            <Ruler className="h-3 w-3" />
            <span>Rulers</span>
          </button>

          <button
            type="button"
            onClick={() => setShowDimensions(!showDimensions)}
            className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] ${
              showDimensions
                ? 'border-blue-600/40 bg-blue-50/60 dark:bg-blue-950/30 text-blue-700 dark:text-blue-300'
                : 'border-slate-200 dark:border-slate-800 text-slate-500'
            }`}
          >
            <Maximize2 className="h-3 w-3" />
            <span>Dimensions</span>
          </button>

          {editorMode && (
            <>
              <button
                type="button"
                onClick={() => setSnapToGrid(!snapToGrid)}
                className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] ${
                  snapToGrid
                    ? 'border-blue-600/40 bg-blue-50/60 dark:bg-blue-950/30 text-blue-700 dark:text-blue-300'
                    : 'border-slate-200 dark:border-slate-800 text-slate-500'
                }`}
              >
                <Grid className="h-3 w-3" />
                <span>Snap 5px</span>
              </button>

              <button
                type="button"
                onClick={() => setShowBaselineGhost(!showBaselineGhost)}
                className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] ${
                  showBaselineGhost
                    ? 'border-blue-600/40 bg-blue-50/60 dark:bg-blue-950/30 text-blue-700 dark:text-blue-300'
                    : 'border-slate-200 dark:border-slate-800 text-slate-500'
                }`}
              >
                <GitCompare className="h-3 w-3" />
                <span>Live Baseline Diff</span>
              </button>
            </>
          )}
        </div>

        {/* Right: Editor Actions OR Live Occupancy Summary */}
        {editorMode ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={undoStack.length === 0}
              onClick={handleUndo}
              className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-800 px-2 py-1 text-[11px] disabled:opacity-40 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <Undo2 className="h-3 w-3" />
              <span>Undo ({undoStack.length})</span>
            </button>
            <button
              type="button"
              disabled={redoStack.length === 0}
              onClick={handleRedo}
              className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-800 px-2 py-1 text-[11px] disabled:opacity-40 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <Redo2 className="h-3 w-3" />
              <span>Redo ({redoStack.length})</span>
            </button>
            <button
              type="button"
              onClick={handleAddNewDraftRoom}
              className="inline-flex items-center gap-1 rounded bg-blue-600 text-white px-2.5 py-1 text-[11px] font-semibold hover:bg-blue-500"
            >
              <Plus className="h-3 w-3" />
              <span>Add {terminology.roomSingular}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowSvgSanitizer(!showSvgSanitizer)}
              className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-800 px-2 py-1 text-[11px] hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <FileCode className="h-3 w-3 text-blue-600" />
              <span>Import &amp; Sanitize SVG</span>
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-4 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-xs border border-emerald-600 bg-emerald-500/20" />
              <span>Available (OPEN)</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-xs border border-slate-500 bg-slate-300 dark:bg-slate-700" />
              <span>Occupied (TAKEN)</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-xs bg-blue-600" />
              <span>Selected / Yours</span>
            </span>
            <span className="font-semibold text-slate-800 dark:text-slate-200">
              Occupied: {building.occupiedSeats}/{building.totalPhysicalSeats}
            </span>
          </div>
        )}
      </div>

      {/* Untrusted SVG Security Sanitizer Drawer */}
      {editorMode && showSvgSanitizer && (
        <div className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 px-4 py-3 space-y-2.5 text-xs">
          <div className="flex items-center justify-between">
            <div className="font-semibold text-slate-900 dark:text-white">
              Untrusted SVG Import Security Sanitizer
            </div>
            <span className="font-mono text-[11px] text-slate-500">
              Strips &lt;script&gt;, foreignObject, inline on* handlers, and external URLs
            </span>
          </div>
          <textarea
            rows={2}
            value={rawSvgInput}
            onChange={(e) => setRawSvgInput(e.target.value)}
            aria-label="Raw SVG payload to sanitize"
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-2 font-mono text-xs"
          />
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                const localSanitized = sanitizeImportedSvg(rawSvgInput);
                setSvgSanitizeResult(localSanitized);
              }}
              className="rounded-lg bg-slate-900 dark:bg-blue-600 text-white px-3 py-1.5 font-semibold"
            >
              Run Server-Side SVG Sanitizer
            </button>
          </div>
          {svgSanitizeResult && (
            <div className="rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2.5 space-y-1 font-mono text-[11px]">
              <div
                className={
                  svgSanitizeResult.safe
                    ? 'text-emerald-600'
                    : 'text-amber-600 font-semibold'
                }
              >
                {svgSanitizeResult.safe
                  ? 'SVG Verified Clean (0 threats found)'
                  : `Sanitized & Blocked Threats: ${svgSanitizeResult.removedThreats.join(', ')}`}
              </div>
              <div className="text-slate-600 dark:text-slate-400 break-all">
                Output: {svgSanitizeResult.sanitizedSvg}
              </div>
            </div>
          )}
        </div>
      )}

      {/* =====================================================================
          3. THREE-PANE ARCHITECTURAL CAD WORKSPACE
         ===================================================================== */}
      <div className="grid grid-cols-1 lg:grid-cols-12 min-h-[480px]">
        {/* -----------------------------------------------------------------
            LEFT PANE: COLLAPSIBLE STRUCTURE & HIERARCHY LAYER TREE
           ----------------------------------------------------------------- */}
        {showLeftTree && (
          <div className="lg:col-span-3 border-b lg:border-b-0 lg:border-r border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40 flex flex-col justify-between p-3 text-xs">
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="inline-flex items-center gap-1.5 font-semibold text-slate-900 dark:text-white">
                  <Layers className="h-3.5 w-3.5 text-blue-600" />
                  <span>Spatial Structure Tree</span>
                </div>
                <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                  {displayedRooms.length} {terminology.roomSingular}s · {displayedSeats.length}{' '}
                  {terminology.seatPlural}
                </span>
              </div>

              {/* Search Filter */}
              <div className="relative">
                <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-2" />
                <input
                  type="text"
                  value={treeSearchQuery}
                  onChange={(e) => setTreeSearchQuery(e.target.value)}
                  placeholder={`Filter ${(terminology.roomSingular || 'room').toLowerCase()}s or ${(terminology.seatPlural || 'cots').toLowerCase()}...`}
                  aria-label="Filter spatial structure tree"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 pl-8 pr-2.5 py-1.5 text-xs"
                />
              </div>

              {/* Hierarchical Tree: Floor -> Wing -> Room -> Cots */}
              <div className="space-y-1 max-h-[340px] overflow-y-auto pr-1">
                <div className="font-mono text-[11px] font-semibold text-slate-500 px-1.5 py-1">
                  {building.code} / {terminology.floorSingular.toUpperCase()} {activeFloorNum}
                </div>

                {filteredTreeRooms.map((rm) => {
                  const rmSeats = displayedSeats.filter((s) => s.roomId === rm.id);
                  const isSelected = selectedRoomObj?.id === rm.id;
                  const isExpanded = expandedRoomIdsInTree[rm.id] ?? isSelected;
                  const occupiedCnt = liveFloorSeats.filter(
                    (ls) => ls.roomId === rm.id && ls.status === 'OCCUPIED'
                  ).length;
                  const hasConflict =
                    editorMode &&
                    (localValidationReport.overlapConflicts.some((m) =>
                      m.includes(rm.roomNumber)
                    ) ||
                      localValidationReport.allocationImpacts.some(
                        (imp) => imp.roomId === rm.id
                      ));

                  return (
                    <div
                      key={rm.id}
                      className={`rounded-lg border transition-colors ${
                        isSelected
                          ? 'border-blue-600/50 bg-blue-50/50 dark:bg-blue-950/30'
                          : 'border-transparent hover:bg-slate-100 dark:hover:bg-slate-800/60'
                      }`}
                    >
                      <div className="flex items-center justify-between px-2 py-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedRoomId(rm.id);
                            setExpandedRoomIdsInTree((prev) => ({
                              ...prev,
                              [rm.id]: !isExpanded,
                            }));
                          }}
                          className="flex items-center gap-1.5 text-left font-mono font-semibold text-slate-900 dark:text-white flex-1 min-w-0"
                        >
                          {isExpanded ? (
                            <ChevronDown className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                          )}
                          <span className="truncate">{rm.roomNumber}</span>
                          {hasConflict && (
                            <ShieldAlert className="h-3.5 w-3.5 text-red-500 shrink-0" />
                          )}
                        </button>
                        <span className="font-mono text-[11px] tabular-nums text-slate-500">
                          {occupiedCnt}/{rm.capacity}
                        </span>
                      </div>

                      {isExpanded && (
                        <div className="pl-6 pr-2 pb-2 space-y-1">
                          {rmSeats.map((st) => {
                            const liveSeat = liveFloorSeats.find((ls) => ls.id === st.id);
                            const occStudentId =
                              liveSeat?.occupiedByStudentId ?? st.occupiedByStudentId;
                            const occStudent = students.find(
                              (stu) => stu.id === occStudentId
                            );
                            const isAvailable =
                              (liveSeat?.status ?? st.status) === 'AVAILABLE';
                            const isPicked = selectedSeatId === st.id;

                            return (
                              <button
                                key={st.id}
                                type="button"
                                onClick={() => {
                                  setSelectedRoomId(rm.id);
                                  if (!editorMode && interactiveSelection && isAvailable && onSelectSeat) {
                                    onSelectSeat(st);
                                  }
                                }}
                                className={`w-full flex items-center justify-between rounded px-2 py-1 text-[11px] font-mono ${
                                  isPicked
                                    ? 'bg-blue-600 text-white'
                                    : isAvailable
                                    ? 'text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/10'
                                    : 'text-slate-500 dark:text-slate-400'
                                }`}
                              >
                                <span>Cot {st.seatLabel}</span>
                                <span className="truncate max-w-[110px]">
                                  {occStudent
                                    ? occStudent.fullName.split(' ')[0]
                                    : isAvailable
                                    ? 'OPEN'
                                    : 'TAKEN'}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Active Collaborator Presence Footer */}
            <div className="pt-3 mt-3 border-t border-slate-200 dark:border-slate-800 space-y-1 text-[11px]">
              <div className="flex items-center justify-between text-slate-500 font-mono">
                <span className="inline-flex items-center gap-1">
                  <Users className="h-3 w-3" />
                  <span>Collaborators ({editorsOnThisFloor.length || 1})</span>
                </span>
                <span>{editorMode ? (isDirty ? 'DRAFT_MODIFIED' : 'DRAFT_SYNCED') : 'LIVE'}</span>
              </div>
              <div className="text-[11px] text-slate-600 dark:text-slate-400 truncate">
                {editorsOnThisFloor.length > 0
                  ? editorsOnThisFloor.map((e) => `${e.userName}`).join(', ')
                  : 'Authoritative Session Active'}
              </div>
            </div>
          </div>
        )}

        {/* -----------------------------------------------------------------
            CENTER PANE: EXPANSIVE ARCHITECTURAL CAD SVG VIEWPORT
           ----------------------------------------------------------------- */}
        <div
          className={`${
            showLeftTree ? 'lg:col-span-5' : 'lg:col-span-8'
          } relative cad-blueprint-surface flex flex-col justify-between p-3 overflow-hidden select-none`}
        >
          {/* Floating Top-Left Canvas Status Indicator & Multi-Selection Summary */}
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2 text-[11px] font-mono text-slate-500 dark:text-slate-400">
            <div className="flex items-center gap-2 flex-wrap">
              <span>
                SCALE 1:100 · VIEWBOX [{viewX}, {viewY}, {viewWidth}, {viewHeight}]
              </span>
              {(zoomPercent < 75 || displayedRooms.length > 24) && (
                <span className="text-blue-700 dark:text-blue-300 font-semibold">
                  · OVERVIEW LOD
                </span>
              )}
              {selectedRoomIds.length > 1 && (
                <span className="inline-flex items-center gap-1.5 text-blue-700 dark:text-blue-300 font-semibold">
                  · {selectedRoomIds.length} rooms selected
                  <button
                    type="button"
                    onClick={() => setSelectedRoomIds(selectedRoomId ? [selectedRoomId] : [])}
                    className="underline cursor-pointer"
                  >
                    Clear
                  </button>
                </span>
              )}
            </div>
            {editorMode && (
              <div className="text-amber-700 dark:text-amber-400 font-semibold">
                ISOLATED REVISION CANVAS (Shift+Click multi-select · Drag to move · Wheel to zoom)
              </div>
            )}
          </div>

          {/* Primary SVG Architectural Viewport */}
          {spatialViewMode !== 'LIST' && (
          <div className="relative flex-1 flex items-center justify-center overflow-hidden rounded-lg border border-slate-200/80 dark:border-slate-800/80 bg-white/75 dark:bg-slate-950/75">
            <svg
              ref={svgRef}
              viewBox={`${viewX} ${viewY} ${viewWidth} ${viewHeight}`}
              onWheel={(e) => {
                if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) > 0) {
                  e.preventDefault();
                  setZoomPercent((z) =>
                    e.deltaY < 0 ? Math.min(250, z + 15) : Math.max(50, z - 15)
                  );
                }
              }}
              onPointerDown={(e) => {
                if (activeTool === 'PAN') {
                  setDragState({
                    mode: 'PAN_CANVAS',
                    startClientX: e.clientX,
                    startClientY: e.clientY,
                    initialPan: { ...panOffset },
                  });
                }
              }}
              onPointerMove={handleCanvasPointerMove}
              onPointerUp={handleCanvasPointerUp}
              onPointerLeave={handleCanvasPointerUp}
              className={`w-full h-full max-h-[430px] touch-none ${
                activeTool === 'PAN' ? 'cursor-grab active:cursor-grabbing' : ''
              }`}
              role="img"
              aria-label={`Architectural floor plan for ${building.name} Floor ${activeFloorNum}`}
            >
              {/* Coordinate Rulers along Top and Left */}
              {showRulers && (
                <g className="pointer-events-none">
                  <rect
                    x="0"
                    y="0"
                    width="720"
                    height="14"
                    className="fill-slate-100/90 dark:fill-slate-900/90"
                  />
                  <rect
                    x="0"
                    y="0"
                    width="14"
                    height="350"
                    className="fill-slate-100/90 dark:fill-slate-900/90"
                  />
                  {xRulerTicks.map((tick) => (
                    <g key={`x_${tick}`}>
                      <line
                        x1={tick}
                        y1={0}
                        x2={tick}
                        y2={14}
                        className="stroke-slate-300 dark:stroke-slate-700"
                        strokeWidth="1"
                      />
                      <text
                        x={tick + 3}
                        y={10}
                        className="fill-slate-400 dark:fill-slate-500 text-[7px] font-mono"
                      >
                        {tick}
                      </text>
                    </g>
                  ))}
                  {yRulerTicks.map((tick) => (
                    <g key={`y_${tick}`}>
                      <line
                        x1={0}
                        y1={tick}
                        x2={14}
                        y2={tick}
                        className="stroke-slate-300 dark:stroke-slate-700"
                        strokeWidth="1"
                      />
                      <text
                        x={2}
                        y={tick + 8}
                        className="fill-slate-400 dark:fill-slate-500 text-[7px] font-mono"
                      >
                        {tick}
                      </text>
                    </g>
                  ))}
                </g>
              )}

              {/* Outer Building Structural Slab & Perimeter Wall */}
              <rect
                x="18"
                y="18"
                width="684"
                height="314"
                rx="4"
                className="fill-white dark:fill-slate-900 stroke-slate-400 dark:stroke-slate-600"
                strokeWidth="2.5"
              />

              {/* Central Access Corridor & Fire Core */}
              <rect
                x="28"
                y="148"
                width="664"
                height="40"
                rx="2"
                className="fill-slate-100/80 dark:fill-slate-800/50 stroke-slate-300 dark:stroke-slate-700"
                strokeDasharray="4 4"
              />
              <text
                x="360"
                y="171"
                textAnchor="middle"
                className="fill-slate-400 dark:fill-slate-500 text-[9px] font-mono tracking-wider"
              >
                PRIMARY CIRCULATION CORRIDOR · PRESSURIZED FIRE CORE &amp; LIFT LOBBY
              </text>

              {/* Live Baseline Ghost Overlay (when comparing Draft vs Live Published Floor Plan) */}
              {editorMode &&
                showBaselineGhost &&
                liveFloorRooms.map((liveRm) => (
                  <g key={`ghost_${liveRm.id}`} className="pointer-events-none opacity-45">
                    <rect
                      x={liveRm.svgBounds.x}
                      y={liveRm.svgBounds.y}
                      width={liveRm.svgBounds.width}
                      height={liveRm.svgBounds.height}
                      rx="4"
                      fill="none"
                      stroke="#64748b"
                      strokeWidth="1.25"
                      strokeDasharray="3 3"
                    />
                  </g>
                ))}

              {/* Dynamic Alignment Snap Guide Lines */}
              {editorMode && alignmentGuides.verticalX !== null && (
                <line
                  x1={alignmentGuides.verticalX}
                  y1={18}
                  x2={alignmentGuides.verticalX}
                  y2={332}
                  stroke="#06b6d4"
                  strokeWidth="1.25"
                  strokeDasharray="3 3"
                />
              )}
              {editorMode && alignmentGuides.horizontalY !== null && (
                <line
                  x1={18}
                  y1={alignmentGuides.horizontalY}
                  x2={702}
                  y2={alignmentGuides.horizontalY}
                  stroke="#06b6d4"
                  strokeWidth="1.25"
                  strokeDasharray="3 3"
                />
              )}

              {/* Architectural Rooms & Individual Cot Blueprints */}
              {displayedRooms.map((room) => {
                const roomSeats = displayedSeats.filter((s) => s.roomId === room.id);
                const { x, y, width, height } = room.svgBounds;
                const isRoomSelected =
                  selectedRoomObj?.id === room.id || selectedRoomIds.includes(room.id);
                const isRoomHovered = hoveredRoomId === room.id;
                const isOverviewLod = zoomPercent < 75 || displayedRooms.length > 24;
                const hasOverlapError =
                  editorMode &&
                  localValidationReport.overlapConflicts.some((msg) =>
                    msg.includes(room.roomNumber)
                  );
                const hasAllocationImpact =
                  editorMode &&
                  localValidationReport.allocationImpacts.some(
                    (imp) => imp.roomId === room.id
                  );

                const liveOccupiedInRoom = liveFloorSeats.filter(
                  (ls) => ls.roomId === room.id && ls.status === 'OCCUPIED'
                ).length;

                // Architectural doorway position (facing central corridor at y=148..188)
                const isNorthWing = y < 148;
                const doorX = x + width - 26;
                const doorY = isNorthWing ? y + height : y;

                return (
                  <g
                    key={room.id}
                    onMouseEnter={() => setHoveredRoomId(room.id)}
                    onMouseLeave={() => setHoveredRoomId(null)}
                    onPointerDown={(e) => {
                      if (activeTool === 'PAN') return;
                      e.stopPropagation();
                      toggleRoomSelection(room.id, e.shiftKey || e.metaKey || e.ctrlKey);
                      if (editorMode && !e.shiftKey) {
                        pushHistoryCheckpoint();
                        setDragState({
                          mode: 'MOVE_ROOM',
                          roomId: room.id,
                          startClientX: e.clientX,
                          startClientY: e.clientY,
                          initialBounds: { ...room.svgBounds },
                        });
                      }
                    }}
                    className={
                      editorMode
                        ? 'cursor-move'
                        : 'cursor-pointer'
                    }
                  >
                    {/* Room Structural Envelope */}
                    <rect
                      x={x}
                      y={y}
                      width={width}
                      height={height}
                      rx="3"
                      className={
                        hasOverlapError || hasAllocationImpact
                          ? 'fill-red-500/12 stroke-red-600'
                          : isRoomSelected
                          ? 'fill-blue-500/8 dark:fill-blue-500/15 stroke-blue-600 dark:stroke-blue-400'
                          : isRoomHovered
                          ? 'fill-slate-100/90 dark:fill-slate-800/80 stroke-slate-500'
                          : 'fill-slate-50/95 dark:fill-slate-900 stroke-slate-300 dark:stroke-slate-700'
                      }
                      strokeWidth={
                        isRoomSelected || hasOverlapError || hasAllocationImpact
                          ? '2.25'
                          : '1.5'
                      }
                    />

                    {/* Architectural Doorway Swing Arc */}
                    <path
                      d={
                        isNorthWing
                          ? `M ${doorX} ${doorY} L ${doorX} ${doorY - 12} A 12 12 0 0 1 ${
                              doorX + 12
                            } ${doorY}`
                          : `M ${doorX} ${doorY} L ${doorX} ${doorY + 12} A 12 12 0 0 0 ${
                              doorX + 12
                            } ${doorY}`
                      }
                      fill="none"
                      className="stroke-slate-400 dark:stroke-slate-600"
                      strokeWidth="1"
                    />

                    {/* Room Header Bar: Label + Occupancy Ratio */}
                    <text
                      x={x + 8}
                      y={y + 15}
                      className="fill-slate-900 dark:fill-slate-100 text-[10px] font-bold font-mono"
                    >
                      {room.roomNumber}
                    </text>
                    <text
                      x={x + width - 8}
                      y={y + 15}
                      textAnchor="end"
                      className="fill-slate-500 dark:fill-slate-400 text-[8.5px] font-mono"
                    >
                      {liveOccupiedInRoom}/{room.capacity} BEDS
                    </text>

                    {/* Architectural Dimension Annotation */}
                    {showDimensions && (
                      <text
                        x={x + 8}
                        y={y + height - 5}
                        className="fill-slate-400 dark:fill-slate-500 text-[7.5px] font-mono pointer-events-none"
                      >
                        {width}×{height}px ({room.roomType})
                      </text>
                    )}

                    {/* Level-of-Detail (LOD): Overview Bar vs Individual Architectural Cots */}
                    {isOverviewLod ? (
                      <g className="pointer-events-none">
                        <rect
                          x={x + 8}
                          y={y + 24}
                          width={Math.max(12, width - 16)}
                          height={10}
                          rx="2"
                          className="fill-slate-200 dark:fill-slate-800"
                        />
                        <rect
                          x={x + 8}
                          y={y + 24}
                          width={
                            room.capacity > 0
                              ? Math.round((liveOccupiedInRoom / room.capacity) * Math.max(12, width - 16))
                              : 0
                          }
                          height={10}
                          rx="2"
                          className={
                            liveOccupiedInRoom >= room.capacity
                              ? 'fill-slate-600 dark:fill-slate-400'
                              : 'fill-emerald-600'
                          }
                        />
                        <text
                          x={x + 8}
                          y={y + 46}
                          className="fill-slate-500 dark:fill-slate-400 text-[8px] font-mono"
                        >
                          {roomSeats.some((s) => s.status === 'MAINTENANCE')
                            ? 'RESTRICTED · MAINT'
                            : liveOccupiedInRoom >= room.capacity
                            ? 'FULL'
                            : `${room.capacity - liveOccupiedInRoom} OPEN`}
                        </text>
                      </g>
                    ) : (
                    roomSeats.map((seat, idx) => {
                      const cols = Math.min(2, roomSeats.length);
                      const col = idx % cols;
                      const row = Math.floor(idx / cols);
                      const seatW = roomSeats.length > 2 ? 52 : 56;
                      const seatH = roomSeats.length > 2 ? 26 : 50;
                      const seatX = x + 8 + col * (seatW + 8);
                      const seatY = y + 23 + row * (seatH + 6);

                      const liveMatchingSeat = liveFloorSeats.find(
                        (ls) => ls.id === seat.id
                      );
                      const effectiveOccupiedBy =
                        liveMatchingSeat?.occupiedByStudentId ??
                        seat.occupiedByStudentId;
                      const effectiveStatus =
                        liveMatchingSeat?.status === 'OCCUPIED'
                          ? 'OCCUPIED'
                          : seat.status;

                      const isMine =
                        currentStudentId &&
                        effectiveOccupiedBy === currentStudentId;
                      const isSelected = selectedSeatId === seat.id;
                      const isAvailable = effectiveStatus === 'AVAILABLE';

                      let rectClasses =
                        'fill-slate-200/90 dark:fill-slate-800 stroke-slate-400 dark:stroke-slate-600';
                      let statusLabel = 'TAKEN';

                      if (isMine) {
                        rectClasses = 'fill-blue-600 stroke-blue-800';
                        statusLabel = 'YOURS';
                      } else if (isSelected) {
                        rectClasses = 'fill-blue-600 stroke-blue-800';
                        statusLabel = 'PICKED';
                      } else if (isAvailable) {
                        rectClasses =
                          'fill-emerald-500/15 dark:fill-emerald-500/20 stroke-emerald-600 dark:stroke-emerald-400 hover:fill-emerald-500/30';
                        statusLabel = 'OPEN';
                      }

                      return (
                        <g
                          key={seat.id}
                          onPointerDown={(e) => {
                            if (!editorMode) {
                              e.stopPropagation();
                              setSelectedRoomId(room.id);
                              if (interactiveSelection && isAvailable && onSelectSeat) {
                                onSelectSeat(seat);
                              }
                            }
                          }}
                          className={
                            !editorMode && interactiveSelection && isAvailable
                              ? 'cursor-pointer'
                              : 'cursor-default'
                          }
                        >
                          {/* Cot Frame */}
                          <rect
                            x={seatX}
                            y={seatY}
                            width={seatW}
                            height={seatH}
                            rx="3"
                            className={rectClasses}
                            strokeWidth={isSelected || isMine ? '2' : '1.25'}
                          />
                          {/* Architectural Pillow Detail */}
                          <rect
                            x={seatX + 3}
                            y={seatY + 3}
                            width={10}
                            height={seatH - 6}
                            rx="1.5"
                            className={
                              isSelected || isMine
                                ? 'fill-blue-400/50'
                                : isAvailable
                                ? 'fill-emerald-600/25'
                                : 'fill-slate-400/35'
                            }
                          />
                          <text
                            x={seatX + seatW / 2 + 4}
                            y={seatY + (seatH > 34 ? 19 : 11)}
                            textAnchor="middle"
                            className={`text-[9px] font-bold font-mono ${
                              isSelected || isMine
                                ? 'fill-white'
                                : isAvailable
                                ? 'fill-emerald-950 dark:fill-emerald-200'
                                : 'fill-slate-600 dark:fill-slate-300'
                            }`}
                          >
                            COT {seat.seatLabel}
                          </text>
                          <text
                            x={seatX + seatW / 2 + 4}
                            y={seatY + (seatH > 34 ? 33 : 21)}
                            textAnchor="middle"
                            className={`text-[7.5px] font-mono ${
                              isSelected || isMine
                                ? 'fill-blue-100'
                                : isAvailable
                                ? 'fill-emerald-700 dark:fill-emerald-400'
                                : 'fill-slate-400 dark:fill-slate-500'
                            }`}
                          >
                            {statusLabel}
                          </text>
                        </g>
                      );
                    })
                    )}

                    {/* Editor Corner Resize Handle */}
                    {editorMode && isRoomSelected && (
                      <rect
                        x={x + width - 9}
                        y={y + height - 9}
                        width={9}
                        height={9}
                        rx="1.5"
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          pushHistoryCheckpoint();
                          setDragState({
                            mode: 'RESIZE_ROOM',
                            roomId: room.id,
                            startClientX: e.clientX,
                            startClientY: e.clientY,
                            initialBounds: { ...room.svgBounds },
                          });
                        }}
                        className="fill-blue-600 stroke-white cursor-nwse-resize"
                        strokeWidth="1.5"
                      />
                    )}
                  </g>
                );
              })}
            </svg>

            {/* Bottom-Right Floating Interactive SVG Minimap */}
            {showMinimap && (
              <div className="absolute bottom-2.5 right-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 p-1.5 shadow-md">
                <div className="flex items-center justify-between text-[9px] font-mono text-slate-500 mb-1 px-0.5">
                  <span>MINIMAP</span>
                  <button
                    type="button"
                    onClick={() => setShowMinimap(false)}
                    className="hover:text-slate-900 dark:hover:text-white"
                  >
                    Hide
                  </button>
                </div>
                <svg
                  viewBox="0 0 720 350"
                  className="w-28 h-14 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950"
                >
                  <rect
                    x="18"
                    y="18"
                    width="684"
                    height="314"
                    className="fill-white dark:fill-slate-900 stroke-slate-300 dark:stroke-slate-700"
                    strokeWidth="4"
                  />
                  {displayedRooms.map((r) => (
                    <rect
                      key={`mm_${r.id}`}
                      x={r.svgBounds.x}
                      y={r.svgBounds.y}
                      width={r.svgBounds.width}
                      height={r.svgBounds.height}
                      className={
                        selectedRoomObj?.id === r.id
                          ? 'fill-blue-500/50 stroke-blue-600'
                          : 'fill-slate-300 dark:fill-slate-700'
                      }
                    />
                  ))}
                  {/* Current Viewport Indicator Box */}
                  <rect
                    x={Math.max(0, viewX)}
                    y={Math.max(0, viewY)}
                    width={Math.min(720, viewWidth)}
                    height={Math.min(350, viewHeight)}
                    fill="none"
                    stroke="#2563eb"
                    strokeWidth="8"
                  />
                </svg>
              </div>
            )}
          </div>
          )}

          {/* Synchronized Interactive Room & Occupancy List (Linked Bi-Directionally with SVG Map) */}
          {spatialViewMode !== 'MAP' && (
            <div className="mt-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto max-h-56 overflow-y-auto">
              <table className="w-full text-left text-[11px] border-collapse">
                <thead className="sticky top-0 bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="px-2.5 py-1.5 w-7">
                      <span className="sr-only">Multi-select</span>
                    </th>
                    <th className="px-2.5 py-1.5 font-semibold">{terminology.roomSingular}</th>
                    <th className="px-2.5 py-1.5 font-semibold">Type</th>
                    <th className="px-2.5 py-1.5 font-semibold text-right">Occupancy</th>
                    <th className="px-2.5 py-1.5 font-semibold text-right">Available</th>
                    <th className="px-2.5 py-1.5 font-semibold">Status &amp; Restrictions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredTreeRooms.map((room) => {
                    const rmLiveSeats = liveFloorSeats.filter((ls) => ls.roomId === room.id);
                    const occ = rmLiveSeats.filter((ls) => ls.status === 'OCCUPIED').length;
                    const reserved = rmLiveSeats.filter((ls) => ls.status === 'RESERVED_HOLD').length;
                    const maint = rmLiveSeats.filter((ls) => ls.status === 'MAINTENANCE').length;
                    const open = Math.max(0, room.capacity - occ - reserved - maint);
                    const isChecked = selectedRoomIds.includes(room.id);
                    const isPrimary = selectedRoomObj?.id === room.id;
                    const isHovered = hoveredRoomId === room.id;

                    return (
                      <tr
                        key={`sync_row_${room.id}`}
                        onMouseEnter={() => setHoveredRoomId(room.id)}
                        onMouseLeave={() => setHoveredRoomId(null)}
                        onClick={(e) => {
                          toggleRoomSelection(room.id, e.shiftKey || e.metaKey || e.ctrlKey);
                          setPanOffset({
                            x: Math.round(room.svgBounds.x + room.svgBounds.width / 2 - 360),
                            y: Math.round(room.svgBounds.y + room.svgBounds.height / 2 - 175),
                          });
                        }}
                        className={`cursor-pointer transition-colors ${
                          isPrimary || isChecked
                            ? 'bg-blue-50/80 dark:bg-blue-950/30'
                            : isHovered
                            ? 'bg-slate-100/80 dark:bg-slate-800/60'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                        }`}
                      >
                        <td
                          className="px-2.5 py-1.5"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleRoomSelection(room.id, true);
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => {}}
                            aria-label={`Select room ${room.roomNumber}`}
                            className="cursor-pointer"
                          />
                        </td>
                        <td className="px-2.5 py-1.5 font-mono font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                          {room.roomNumber}
                        </td>
                        <td className="px-2.5 py-1.5 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {room.roomType}
                        </td>
                        <td className="px-2.5 py-1.5 text-right font-mono tabular-nums text-slate-700 dark:text-slate-200">
                          {occ}/{room.capacity}
                        </td>
                        <td className="px-2.5 py-1.5 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                          {open}
                        </td>
                        <td className="px-2.5 py-1.5 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                          {maint > 0
                            ? `Maintenance (${maint})`
                            : reserved > 0
                            ? `${reserved} Reserved`
                            : open > 0
                            ? 'Available'
                            : 'Full Occupancy'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* Accessible Quick Cot Selection Strip (Bottom of Center Canvas) */}
          <div className="mt-2.5 flex items-center justify-between gap-2 overflow-x-auto py-1">
            <div className="flex items-center gap-1.5">
              {displayedRooms.flatMap((room) =>
                displayedSeats
                  .filter((s) => s.roomId === room.id)
                  .map((seat) => {
                    const liveMatching = liveFloorSeats.find(
                      (ls) => ls.id === seat.id
                    );
                    const isAvailable =
                      (liveMatching?.status ?? seat.status) === 'AVAILABLE';
                    const isSelected = selectedSeatId === seat.id;
                    const isMine =
                      currentStudentId &&
                      (liveMatching?.occupiedByStudentId ??
                        seat.occupiedByStudentId) === currentStudentId;

                    return (
                      <button
                        key={seat.id}
                        type="button"
                        disabled={!editorMode && (!interactiveSelection || !isAvailable)}
                        onClick={() => {
                          setSelectedRoomId(room.id);
                          if (!editorMode && interactiveSelection && isAvailable && onSelectSeat) {
                            onSelectSeat(seat);
                          }
                        }}
                        aria-label={`Select ${seat.roomNumber} Cot ${seat.seatLabel} (${
                          isAvailable ? 'Available' : 'Occupied'
                        })`}
                        className={`px-2 py-1 rounded border text-[11px] font-mono tabular-nums whitespace-nowrap transition-colors ${
                          isSelected || isMine
                            ? 'border-blue-600 bg-blue-600 text-white font-semibold'
                            : isAvailable
                            ? 'border-emerald-600/40 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-900 dark:text-emerald-200 hover:border-emerald-600'
                            : 'border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-900 text-slate-400 cursor-not-allowed'
                        }`}
                      >
                        {seat.roomNumber}-{seat.seatLabel}{' '}
                        <span className="text-[9px]">
                          ({isMine ? 'YOURS' : isSelected ? 'PICKED' : isAvailable ? 'OPEN' : 'TAKEN'})
                        </span>
                      </button>
                    );
                  })
              )}
            </div>
            {!showMinimap && (
              <button
                type="button"
                onClick={() => setShowMinimap(true)}
                className="text-[11px] font-mono text-blue-600 hover:underline shrink-0"
              >
                Show Minimap
              </button>
            )}
          </div>
        </div>

        {/* -----------------------------------------------------------------
            RIGHT PANE: CONTEXT-SENSITIVE ARCHITECTURAL INSPECTOR & PUBLISHER
           ----------------------------------------------------------------- */}
        <div className="lg:col-span-4 border-t lg:border-t-0 lg:border-l border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col justify-between p-4 text-xs">
          <div className="space-y-4">
            {/* Inspector Segmented Sub-Navigation */}
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2.5">
              <div className="inline-flex items-center rounded-lg bg-slate-100 dark:bg-slate-800 p-0.5">
                <button
                  type="button"
                  onClick={() => setInspectorTab('PROPERTIES')}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                    inspectorTab === 'PROPERTIES'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {terminology.roomSingular} Inspector
                </button>
                {editorMode && (
                  <button
                    type="button"
                    onClick={() => setInspectorTab('PUBLISH_GUARD')}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors flex items-center gap-1 ${
                      inspectorTab === 'PUBLISH_GUARD'
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    <span>Publish &amp; Guard</span>
                    {!localValidationReport.valid && (
                      <span className="h-2 w-2 rounded-full bg-red-500" />
                    )}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setInspectorTab('HISTORY')}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                    inspectorTab === 'HISTORY'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Revisions ({floorRevisions.length})
                </button>
              </div>
            </div>

            {/* TAB 1: CONTEXTUAL ROOM & COT PROPERTIES INSPECTOR */}
            {inspectorTab === 'PROPERTIES' && (
              <div className="space-y-3.5">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-900 dark:text-white">
                    Selected {terminology.roomSingular} Properties
                  </span>
                  <select
                    value={selectedRoomObj?.id || ''}
                    onChange={(e) => setSelectedRoomId(e.target.value)}
                    aria-label="Select room to inspect or edit"
                    className="rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2 py-1 text-xs font-mono"
                  >
                    {displayedRooms.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.roomNumber} ({r.capacity} beds)
                      </option>
                    ))}
                  </select>
                </div>

                {selectedRoomObj ? (
                  <div className="space-y-3">
                    <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-2.5 font-mono text-[11px] space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="text-slate-500">Immutable ID:</span>
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          {selectedRoomObj.id}
                        </span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-slate-500">Coordinates:</span>
                        <span className="tabular-nums">
                          X:{selectedRoomObj.svgBounds.x} Y:{selectedRoomObj.svgBounds.y} ·{' '}
                          {selectedRoomObj.svgBounds.width}×{selectedRoomObj.svgBounds.height}px
                        </span>
                      </div>
                    </div>

                    {editorMode && selectedDraftRoom ? (
                      /* Editable Room Geometry & Capacity Controls */
                      <div className="space-y-3">
                        <div className="grid grid-cols-2 gap-2.5">
                          <div>
                            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                              Display Room Label
                            </label>
                            <input
                              type="text"
                              value={selectedDraftRoom.roomNumber}
                              onChange={(e) => {
                                const val = e.target.value;
                                pushHistoryCheckpoint();
                                setDraftRooms((prev) =>
                                  prev.map((r) =>
                                    r.id === selectedDraftRoom.id
                                      ? { ...r, roomNumber: val }
                                      : r
                                  )
                                );
                                setDraftSeats((prev) =>
                                  prev.map((s) =>
                                    s.roomId === selectedDraftRoom.id
                                      ? { ...s, roomNumber: val }
                                      : s
                                  )
                                );
                              }}
                              className="w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-mono text-xs"
                            />
                          </div>

                          <div>
                            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                              Bed Capacity (1–4 Cots)
                            </label>
                            <div className="flex items-center gap-1">
                              {[1, 2, 3, 4].map((capNum) => (
                                <button
                                  key={capNum}
                                  type="button"
                                  onClick={() => updateSelectedRoomCapacity(capNum)}
                                  className={`flex-1 rounded border py-1.5 font-mono font-semibold ${
                                    selectedDraftRoom.capacity === capNum
                                      ? 'border-blue-600 bg-blue-600 text-white'
                                      : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900'
                                  }`}
                                >
                                  {capNum}
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>

                        {/* Precision Nudge Controls for X, Y, W, H */}
                        <div className="grid grid-cols-2 gap-2">
                          <div className="rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-2">
                            <div className="text-[10px] font-mono text-slate-500 mb-1">
                              Position X:{selectedDraftRoom.svgBounds.x} · Y:
                              {selectedDraftRoom.svgBounds.y}
                            </div>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => updateSelectedRoomBounds({ dx: -15 })}
                                className="flex-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 py-1 font-mono hover:bg-slate-100"
                              >
                                ← X
                              </button>
                              <button
                                type="button"
                                onClick={() => updateSelectedRoomBounds({ dx: 15 })}
                                className="flex-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 py-1 font-mono hover:bg-slate-100"
                              >
                                X →
                              </button>
                              <button
                                type="button"
                                onClick={() => updateSelectedRoomBounds({ dy: -15 })}
                                className="flex-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 py-1 font-mono hover:bg-slate-100"
                              >
                                ↑ Y
                              </button>
                              <button
                                type="button"
                                onClick={() => updateSelectedRoomBounds({ dy: 15 })}
                                className="flex-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 py-1 font-mono hover:bg-slate-100"
                              >
                                ↓ Y
                              </button>
                            </div>
                          </div>

                          <div className="rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-2">
                            <div className="text-[10px] font-mono text-slate-500 mb-1">
                              Size W:{selectedDraftRoom.svgBounds.width} · H:
                              {selectedDraftRoom.svgBounds.height}
                            </div>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => updateSelectedRoomBounds({ dw: -15 })}
                                className="flex-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 py-1 font-mono hover:bg-slate-100"
                              >
                                -W
                              </button>
                              <button
                                type="button"
                                onClick={() => updateSelectedRoomBounds({ dw: 15 })}
                                className="flex-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 py-1 font-mono hover:bg-slate-100"
                              >
                                +W
                              </button>
                              <button
                                type="button"
                                onClick={() => updateSelectedRoomBounds({ dh: -10 })}
                                className="flex-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 py-1 font-mono hover:bg-slate-100"
                              >
                                -H
                              </button>
                              <button
                                type="button"
                                onClick={() => updateSelectedRoomBounds({ dh: 10 })}
                                className="flex-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 py-1 font-mono hover:bg-slate-100"
                              >
                                +H
                              </button>
                            </div>
                          </div>
                        </div>

                        {/* Destructive Removal with Confirmation Safeguard */}
                        <div className="pt-1">
                          {confirmDeleteRoomId === selectedDraftRoom.id ? (
                            <div className="flex items-center justify-between gap-2 rounded border border-red-500/40 bg-red-950/15 p-2">
                              <span className="text-red-600 dark:text-red-300 font-medium">
                                Confirm removal of {selectedDraftRoom.roomNumber}?
                              </span>
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleConfirmDeleteRoom(selectedDraftRoom.id)
                                  }
                                  className="rounded bg-red-600 text-white px-2.5 py-1 font-semibold"
                                >
                                  Confirm Remove
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteRoomId(null)}
                                  className="rounded border border-slate-300 dark:border-slate-700 px-2 py-1"
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                setConfirmDeleteRoomId(selectedDraftRoom.id)
                              }
                              className="inline-flex items-center gap-1.5 text-red-600 dark:text-red-400 hover:underline font-medium"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              <span>
                                Remove {selectedDraftRoom.roomNumber} from Floor Proposal
                              </span>
                            </button>
                          )}
                        </div>
                      </div>
                    ) : (
                      /* Read-Only Live Inspector of Cots & Occupants in Selected Room */
                      <div className="space-y-2">
                        <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                          {selectedRoomObj.roomNumber} {terminology.seatPlural} &amp; Occupant Dossier
                        </div>
                        {displayedSeats
                          .filter((s) => s.roomId === selectedRoomObj.id)
                          .map((st) => {
                            const occStu = students.find(
                              (stu) => stu.id === st.occupiedByStudentId
                            );
                            const isAvail = st.status === 'AVAILABLE';
                            return (
                              <div
                                key={st.id}
                                className="flex items-center justify-between rounded-lg border border-slate-200 dark:border-slate-800 p-2.5"
                              >
                                <div>
                                  <div className="font-mono font-semibold text-slate-900 dark:text-white">
                                    Cot {st.seatLabel} ({st.id})
                                  </div>
                                  <div className="text-[11px] text-slate-500 mt-0.5">
                                    {occStu
                                      ? `${occStu.fullName} · ${occStu.registrationNumber}`
                                      : `Features: ${st.features.join(', ')}`}
                                  </div>
                                </div>
                                {isAvail ? (
                                  <span className="font-mono text-[11px] font-semibold text-emerald-600">
                                    AVAILABLE
                                  </span>
                                ) : (
                                  <span className="font-mono text-[11px] font-semibold text-slate-500">
                                    OCCUPIED
                                  </span>
                                )}
                              </div>
                            );
                          })}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="text-slate-500">
                    Select a room on the CAD canvas to inspect geometry and cots.
                  </div>
                )}
              </div>
            )}

            {/* TAB 2: ALLOCATION PROTECTION GUARD & TRANSACTIONAL PUBLISHING */}
            {(inspectorTab === 'PUBLISH_GUARD' || editorMode) && (
              <div
                className={`space-y-3 ${
                  inspectorTab !== 'PUBLISH_GUARD'
                    ? 'pt-3 border-t border-slate-200 dark:border-slate-800'
                    : ''
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-900 dark:text-white">
                    Allocation Guard &amp; Atomic Publishing
                  </span>
                  <span className="font-mono text-[10px] text-slate-500">
                    {activeRevisionObj
                      ? `${activeRevisionObj.lifecycleState} (v${activeRevisionObj.version})`
                      : 'WORKING_DRAFT'}
                  </span>
                </div>

                {/* Validation & Active Allocation Impact Report */}
                {!localValidationReport.valid ? (
                  <div className="rounded-lg border border-red-500/40 bg-red-50 dark:bg-red-950/30 p-3 space-y-2">
                    <div className="flex items-center gap-1.5 font-semibold text-red-800 dark:text-red-200">
                      <ShieldAlert className="h-4 w-4 text-red-600 shrink-0" />
                      <span>
                        Publication Blocked ({localValidationReport.unresolvedBlockingImpactsCount}{' '}
                        Allocation Impact,{' '}
                        {localValidationReport.geometryErrors.length +
                          localValidationReport.overlapConflicts.length}{' '}
                        Geometry)
                      </span>
                    </div>

                    {localValidationReport.overlapConflicts.map((err, i) => (
                      <div
                        key={i}
                        className="text-red-700 dark:text-red-300 font-mono text-[11px]"
                      >
                        • [OVERLAP]: {err}
                      </div>
                    ))}
                    {localValidationReport.geometryErrors.map((err, i) => (
                      <div
                        key={i}
                        className="text-red-700 dark:text-red-300 font-mono text-[11px]"
                      >
                        • [GEOMETRY]: {err}
                      </div>
                    ))}

                    {localValidationReport.allocationImpacts.map((imp) => {
                      const currentRes = conflictResolutions.find(
                        (r) => r.impactId === imp.impactId
                      );
                      return (
                        <div
                          key={imp.impactId}
                          className="rounded border border-red-400/40 bg-white dark:bg-slate-900 p-2.5 space-y-1.5"
                        >
                          <div className="font-medium text-slate-900 dark:text-white text-[11px]">
                            [{imp.conflictType}] {imp.description}
                          </div>
                          {imp.affectedStudentId && (
                            <div className="space-y-1">
                              <label className="block text-[10px] font-semibold text-slate-600 dark:text-slate-300">
                                Authorized Resolution (Reassign {imp.affectedStudentName}):
                              </label>
                              <select
                                value={currentRes?.targetReplacementSeatId || ''}
                                onChange={(e) =>
                                  handleAssignResolutionSeat(
                                    imp.impactId,
                                    imp.affectedStudentId!,
                                    e.target.value
                                  )
                                }
                                className="w-full rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2 py-1 text-xs font-mono"
                              >
                                <option value="">-- Select replacement vacant cot --</option>
                                {availableReplacementSeats.map((vs) => (
                                  <option key={vs.id} value={vs.id}>
                                    {vs.roomNumber} Cot {vs.seatLabel} ({vs.id})
                                  </option>
                                ))}
                              </select>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="rounded-lg border border-emerald-500/30 bg-emerald-50/60 dark:bg-emerald-950/20 p-2.5 flex items-center gap-2 text-emerald-900 dark:text-emerald-200 text-[11px]">
                    <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                    <span>
                      Geometry, overlap checks, and active resident allocations verified.
                    </span>
                  </div>
                )}

                {editorMode && (
                  <>
                    <div className="space-y-2">
                      <input
                        type="text"
                        value={revisionTitle}
                        onChange={(e) => setRevisionTitle(e.target.value)}
                        placeholder="Revision title..."
                        aria-label="Floor plan revision title"
                        className="w-full rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                      />
                      <input
                        type="text"
                        value={revisionDescription}
                        onChange={(e) => setRevisionDescription(e.target.value)}
                        placeholder="Change summary & justification..."
                        aria-label="Floor plan revision description"
                        className="w-full rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                      />
                    </div>

                    {/* Transactional State Machine Action Buttons */}
                    {onApiCall && activeFloor && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={async () => {
                            await onApiCall(
                              '/api/floorplan/revisions/save-draft',
                              {
                                revisionId: activeRevisionId || undefined,
                                tenantId: building.tenantId,
                                buildingId: building.id,
                                floorId: activeFloor.id,
                                title: revisionTitle,
                                description: revisionDescription,
                                expectedVersion,
                                proposedRooms: draftRooms,
                                proposedSeats: draftSeats,
                                conflictResolutions,
                              },
                              'Saved isolated Floor Plan Revision Draft.'
                            );
                            setIsDirty(false);
                          }}
                          className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-semibold hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          1. Save Draft ({activeRevisionId ? `v${expectedVersion || 1}` : 'New'})
                        </button>

                        {activeRevisionObj &&
                          activeRevisionObj.lifecycleState === 'DRAFT' && (
                            <button
                              type="button"
                              disabled={!localValidationReport.valid}
                              onClick={() =>
                                onApiCall(
                                  '/api/floorplan/revisions/transition',
                                  {
                                    tenantId: building.tenantId,
                                    revisionId: activeRevisionObj.id,
                                    targetState: 'SUBMITTED',
                                    expectedVersion: activeRevisionObj.version,
                                    reason:
                                      'Validated geometry and submitted proposal for review.',
                                  },
                                  'Floor plan revision validated and transitioned to SUBMITTED.'
                                )
                              }
                              className="inline-flex items-center gap-1 rounded-lg bg-blue-600 text-white px-2.5 py-1.5 font-semibold hover:bg-blue-500 disabled:opacity-40"
                            >
                              <Send className="h-3 w-3" />
                              <span>2. Validate &amp; Submit Proposal</span>
                            </button>
                          )}

                        {activeRevisionObj &&
                          (activeRevisionObj.lifecycleState === 'SUBMITTED' ||
                            activeRevisionObj.lifecycleState === 'UNDER_REVIEW') &&
                          (activeUserRole === 'WARDEN' ||
                            activeUserRole === 'CHIEF_WARDEN') && (
                            <>
                              {activeRevisionObj.lifecycleState === 'SUBMITTED' && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onApiCall(
                                      '/api/floorplan/revisions/transition',
                                      {
                                        tenantId: building.tenantId,
                                        revisionId: activeRevisionObj.id,
                                        targetState: 'UNDER_REVIEW',
                                        expectedVersion: activeRevisionObj.version,
                                        reason:
                                          'Opened formal Warden / Chief Warden review.',
                                      },
                                      'Revision marked UNDER_REVIEW.'
                                    )
                                  }
                                  className="rounded-lg border border-blue-600 text-blue-600 px-2.5 py-1.5 font-semibold"
                                >
                                  3. Mark Under Review
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  onApiCall(
                                    '/api/floorplan/revisions/transition',
                                    {
                                      tenantId: building.tenantId,
                                      revisionId: activeRevisionObj.id,
                                      targetState: 'APPROVED',
                                      expectedVersion: activeRevisionObj.version,
                                      reason:
                                        'Approved against live base revision hash.',
                                    },
                                    'Revision transitioned to APPROVED.'
                                  )
                                }
                                className="rounded-lg bg-emerald-600 text-white px-2.5 py-1.5 font-semibold hover:bg-emerald-500"
                              >
                                4. Approve Revision
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  onApiCall(
                                    '/api/floorplan/revisions/transition',
                                    {
                                      tenantId: building.tenantId,
                                      revisionId: activeRevisionObj.id,
                                      targetState: 'REJECTED',
                                      expectedVersion: activeRevisionObj.version,
                                      reason: 'Rejected during structural review.',
                                    },
                                    'Revision rejected.'
                                  )
                                }
                                className="rounded-lg border border-red-500 text-red-600 px-2.5 py-1.5 font-semibold"
                              >
                                Reject
                              </button>
                            </>
                          )}

                        {activeRevisionObj &&
                          activeRevisionObj.lifecycleState === 'APPROVED' &&
                          (activeUserRole === 'WARDEN' ||
                            activeUserRole === 'CHIEF_WARDEN') && (
                            <button
                              type="button"
                              onClick={() =>
                                onApiCall(
                                  '/api/floorplan/revisions/transition',
                                  {
                                    tenantId: building.tenantId,
                                    revisionId: activeRevisionObj.id,
                                    targetState: 'PUBLISHED',
                                    expectedVersion: activeRevisionObj.version,
                                    reason:
                                      'Atomically published approved floor plan revision to live inventory.',
                                  },
                                  'Revision atomically PUBLISHED to live floor state!'
                                )
                              }
                              className="rounded-lg bg-slate-900 dark:bg-blue-600 text-white px-3 py-1.5 font-semibold hover:bg-slate-800"
                            >
                              5. Publish Atomically to Live Database
                            </button>
                          )}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {/* TAB 3: FLOOR REVISION HISTORY & FORWARD-ONLY ROLLBACK */}
            {(inspectorTab === 'HISTORY' || floorRevisions.length > 0) && (
              <div
                className={`space-y-2 ${
                  inspectorTab !== 'HISTORY'
                    ? 'pt-3 border-t border-slate-200 dark:border-slate-800'
                    : ''
                }`}
              >
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                  <History className="h-3.5 w-3.5" />
                  <span>
                    Floor {activeFloorNum} Revision Ledger ({floorRevisions.length})
                  </span>
                </div>
                {floorRevisions.length === 0 ? (
                  <p className="text-[11px] text-slate-500">
                    No floor plan revisions recorded for this floor yet.
                  </p>
                ) : (
                  <div className="max-h-40 overflow-y-auto space-y-1.5">
                    {floorRevisions.map((rev) => (
                      <div
                        key={rev.id}
                        className="rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-2 text-[11px] space-y-1.5"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-mono font-semibold text-slate-900 dark:text-white">
                            {rev.id} · v{rev.version}
                          </span>
                          <span className="font-mono font-semibold text-blue-600 dark:text-blue-400">
                            {rev.lifecycleState}
                          </span>
                        </div>
                        <div className="text-slate-600 dark:text-slate-400 truncate">
                          {rev.title}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => loadRevisionIntoEditor(rev)}
                            className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-0.5 font-medium hover:bg-slate-100"
                          >
                            Load in Editor
                          </button>
                          {rev.lifecycleState === 'PUBLISHED' && onApiCall && (
                            <button
                              type="button"
                              onClick={() =>
                                onApiCall(
                                  '/api/floorplan/revisions/rollback',
                                  {
                                    tenantId: building.tenantId,
                                    sourceRevisionId: rev.id,
                                    reason: `Forward-only rollback to snapshot ${rev.id}`,
                                  },
                                  `Created forward-only rollback draft from ${rev.id}.`
                                )
                              }
                              className="rounded border border-amber-500/50 text-amber-700 dark:text-amber-300 px-2 py-0.5 font-medium"
                            >
                              Rollback to Snapshot
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Governance Footer */}
          <div className="pt-3 mt-4 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-[11px] text-slate-500 font-mono">
            <span className="inline-flex items-center gap-1">
              <Lock className="h-3 w-3" />
              <span>Base Hash: {activeFloor?.liveRevisionHash?.slice(0, 12) || 'LIVE_SYNC'}</span>
            </span>
            <span>ACID Guard: ON</span>
          </div>
        </div>
      </div>
    </div>
  );
};
