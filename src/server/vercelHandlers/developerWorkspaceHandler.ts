/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Vercel Serverless Handlers for Developer Control Plane Workspaces:
 * - Organization & Hierarchy Builder (`/api/v1/developer/control-plane/institutions/:tid/hierarchy`, campuses, org-units, buildings, authority-assignments, reporting-edges)
 * - Platform Configuration Studio (`/api/v1/developer/control-plane/studio`, feature-flags, academic-setup, custom-fields, `/api/v1/developer/templates`)
 * - Three-Tier Accounts (`/api/v1/developer/control-plane/institutions/:tid/office-personnel*`, users*, onboarding-policy, users/import/*)
 * - Operations Jobs Retry (`/api/v1/developer/control-plane/jobs/:jobId/retry`)
 * - Institution Handover & Legacy Action Routes (`/api/v1/developer/institutions/:tid/{suspend,activate,handover/validate,handover/initiate}`)
 *
 * Firestore Strictness Guarantee:
 * - EVERY transaction executes ALL reads (`tx.get`, `tx.list`, `prepareAuditHeadTx`)
 *   strictly BEFORE the FIRST write (`tx.set`, `tx.update`, `tx.delete`, `writeAuditTx`).
 *   Verified against `createInMemoryTransactionalStore(..., { strictReadBeforeWrite: true })`.
 */

import {
  readJsonBody,
  sendJson,
  type VercelLikeRequest,
  type VercelLikeResponse,
} from '../vercelAuthAndHttp.js';
import {
  PLATFORM_FIRESTORE_TENANT_ID,
  type DocRecord,
  type FirestoreTx,
} from '../firebaseAdminAllocation.js';
import { requirePlatformStaffRequest } from './developerAuthHandler.js';
import { extractQueryParam, handlePreflight, safeDecodePathSegment } from './routeUtils.js';
import {
  BUILTIN_ROLES,
  PLATFORM_PERMISSION_CATALOG,
  generateTempPassword,
  hashPasswordScrypt,
  httpErr,
  makeId,
  prepareAuditHeadTx,
  sanitizeTenantIdForPath,
  slugify,
  txListBounded,
  writeAuditTx,
} from './developerLifecycleHandler.js';

const MAX_LIST_LIMIT = 100;
const MAX_IMPORT_ROWS = 200;

const DEFAULT_FEATURE_FLAGS: readonly DocRecord[] = [
  {
    featureKey: 'waiting_room_queue',
    label: 'Allocation Waiting Room',
    description: 'Enforce fair FIFO queue gating during high-concurrency 20/15/5 allocation cycles.',
    category: 'ALLOCATION',
    globalState: 'ENABLED',
    minCompatibleVersion: '1.0.0',
    institutionOverrides: {},
  },
  {
    featureKey: 'priority_window_guard',
    label: 'Priority Window Reservation Guard',
    description: 'Protect 5 priority places (25%) from standard admissions until the window closes.',
    category: 'ALLOCATION',
    globalState: 'ENABLED',
    minCompatibleVersion: '1.0.0',
    institutionOverrides: {},
  },
  {
    featureKey: 'floor_plan_revisions',
    label: 'Transactional Floor Plan Revisions',
    description: 'Require draft -> validate -> approve -> publish workflow for floor-plan edits.',
    category: 'GOVERNANCE',
    globalState: 'ENABLED',
    minCompatibleVersion: '1.0.0',
    institutionOverrides: {},
  },
  {
    featureKey: 'bulk_roster_import',
    label: 'CSV / JSON Roster Pre-Registration',
    description: 'Enable validated batch pre-registration of ordinary student accounts.',
    category: 'IDENTITY',
    globalState: 'ROLLOUT',
    minCompatibleVersion: '1.0.0',
    institutionOverrides: {},
  },
];

const DEFAULT_ONBOARDING_TEMPLATES: readonly DocRecord[] = [
  {
    id: 'tpl_university_standard',
    name: 'University Residence Standard',
    institutionType: 'UNIVERSITY',
    enabledModules: ['accommodation', 'floor_plans', 'policy_engine', 'disciplinary'],
    isSystemDefault: true,
  },
  {
    id: 'tpl_college_hostel',
    name: 'Autonomous College Hostel',
    institutionType: 'COLLEGE',
    enabledModules: ['accommodation', 'floor_plans', 'fee_lifecycle'],
    isSystemDefault: true,
  },
];

function defaultOnboardingPolicy(tenantId: string): DocRecord {
  return {
    tenantId,
    allowPublicSelfSignup: false,
    requirePreRegistrationMatch: true,
    requireEmailVerification: true,
    allowedEmailDomains: [],
    defaultUserCategoryRoleId: 'role_student',
  };
}

function sanitizeUserDoc(doc: DocRecord): DocRecord {
  const { passwordHash: _pw, invitationTokenHash: _inv, ...safe } = doc;
  return safe;
}

function hasOrgUnitCycle(
  unitId: string,
  nextParentId: string | null,
  unitsById: Map<string, DocRecord>
): boolean {
  if (!nextParentId) return false;
  if (nextParentId === unitId) return true;
  const visited = new Set<string>([unitId]);
  let cursor: string | null = nextParentId;
  while (cursor) {
    if (visited.has(cursor)) return true;
    visited.add(cursor);
    const node = unitsById.get(cursor);
    if (!node) return false;
    const parentRaw = node.parentId ?? node.parentUnitId ?? null;
    cursor = typeof parentRaw === 'string' && parentRaw.trim() ? parentRaw.trim() : null;
  }
  return false;
}

function hasReportingCycle(
  subordinateUserId: string,
  supervisorUserId: string,
  edges: { data: DocRecord }[]
): boolean {
  if (subordinateUserId === supervisorUserId) return true;
  const supervisorsByUser = new Map<string, string[]>();
  for (const edge of edges) {
    const sub = String(edge.data.subordinateUserId || '');
    const sup = String(edge.data.supervisorUserId || '');
    if (!sub || !sup) continue;
    const list = supervisorsByUser.get(sub) || [];
    list.push(sup);
    supervisorsByUser.set(sub, list);
  }
  const visited = new Set<string>([subordinateUserId]);
  const stack: string[] = [supervisorUserId];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current === subordinateUserId) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    const nextSups = supervisorsByUser.get(current) || [];
    for (const s of nextSups) {
      stack.push(s);
    }
  }
  return false;
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  out.push(current.trim());
  return out;
}

interface ParsedImportRow {
  rowNumber: number;
  name: string;
  email: string;
  registrationNumber: string;
  yearNumber: number | null;
  department: string;
}

function parseUserImportBatch(format: 'CSV' | 'JSON', content: string): ParsedImportRow[] {
  const trimmed = content.trim();
  if (!trimmed) {
    throw httpErr(400, 'VALIDATION_ERROR', 'Import content cannot be empty.');
  }
  if (format === 'JSON') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw httpErr(400, 'INVALID_JSON', 'Bulk import JSON payload could not be parsed.');
    }
    if (!Array.isArray(parsed)) {
      throw httpErr(400, 'VALIDATION_ERROR', 'JSON import payload must be an array of user objects.');
    }
    if (parsed.length > MAX_IMPORT_ROWS) {
      throw httpErr(
        400,
        'IMPORT_LIMIT_EXCEEDED',
        `Bulk import supports up to ${MAX_IMPORT_ROWS} rows per batch.`
      );
    }
    return parsed.map((item, idx) => {
      const rec = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
      return {
        rowNumber: idx + 1,
        name: String(rec.name || rec.fullName || '').trim(),
        email: String(rec.email || '').trim().toLowerCase(),
        registrationNumber: String(rec.registrationNumber || rec.regNo || '').trim().toUpperCase(),
        yearNumber: rec.yearNumber != null && Number.isFinite(Number(rec.yearNumber))
          ? Number(rec.yearNumber)
          : null,
        department: String(rec.department || '').trim(),
      };
    });
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) {
    throw httpErr(400, 'VALIDATION_ERROR', 'CSV import requires a header row and at least one data row.');
  }
  const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase());
  const nameIdx = headers.findIndex((h) => h === 'name' || h === 'fullname');
  const emailIdx = headers.findIndex((h) => h === 'email');
  const regIdx = headers.findIndex((h) => h === 'registrationnumber' || h === 'regno');
  const yearIdx = headers.findIndex((h) => h === 'yearnumber' || h === 'year');
  const deptIdx = headers.findIndex((h) => h === 'department' || h === 'dept');
  if (nameIdx < 0 || emailIdx < 0) {
    throw httpErr(400, 'INVALID_CSV_HEADERS', 'CSV headers must include "name" and "email".');
  }
  const dataLines = lines.slice(1);
  if (dataLines.length > MAX_IMPORT_ROWS) {
    throw httpErr(
      400,
      'IMPORT_LIMIT_EXCEEDED',
      `Bulk import supports up to ${MAX_IMPORT_ROWS} rows per batch.`
    );
  }
  return dataLines.map((line, idx) => {
    const cols = parseCsvLine(line);
    const rawYear = yearIdx >= 0 ? cols[yearIdx] : '';
    return {
      rowNumber: idx + 2,
      name: (cols[nameIdx] || '').trim(),
      email: (cols[emailIdx] || '').trim().toLowerCase(),
      registrationNumber: (regIdx >= 0 ? cols[regIdx] || '' : '').trim().toUpperCase(),
      yearNumber: rawYear && Number.isFinite(Number(rawYear)) ? Number(rawYear) : null,
      department: (deptIdx >= 0 ? cols[deptIdx] || '' : '').trim(),
    };
  });
}

function validateImportRows(
  rows: ParsedImportRow[],
  existingEmails: Set<string>,
  existingRegNos: Set<string>
) {
  const seenEmails = new Set<string>();
  const seenRegs = new Set<string>();
  const evaluated = rows.map((row) => {
    const errors: string[] = [];
    let status: 'VALID' | 'DUPLICATE' | 'ERROR' = 'VALID';

    if (row.name.length < 2) errors.push('Missing or short name.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.email)) errors.push('Invalid email.');

    if (errors.length > 0) {
      status = 'ERROR';
    } else if (existingEmails.has(row.email) || seenEmails.has(row.email)) {
      status = 'DUPLICATE';
      errors.push('Email already exists or is duplicated in batch.');
    } else if (
      row.registrationNumber &&
      (existingRegNos.has(row.registrationNumber) || seenRegs.has(row.registrationNumber))
    ) {
      status = 'DUPLICATE';
      errors.push('Registration number already exists or is duplicated in batch.');
    }

    if (row.email) seenEmails.add(row.email);
    if (row.registrationNumber) seenRegs.add(row.registrationNumber);

    return { ...row, status, errors };
  });

  const validCount = evaluated.filter((r) => r.status === 'VALID').length;
  const duplicateCount = evaluated.filter((r) => r.status === 'DUPLICATE').length;
  const errorCount = evaluated.filter((r) => r.status === 'ERROR').length;
  return {
    totalRows: evaluated.length,
    validCount,
    duplicateCount,
    errorCount,
    rows: evaluated,
  };
}

async function listTenantUsersForDirectory(
  tx: FirestoreTx,
  tenantId: string
): Promise<{ id: string; data: DocRecord }[]> {
  const safeTid = sanitizeTenantIdForPath(tenantId);
  const [adminInvites, dirUsers] = await Promise.all([
    txListBounded(tx, `tenants/${safeTid}/adminInvites`, MAX_LIST_LIMIT),
    txListBounded(tx, `tenants/${safeTid}/users`, MAX_LIST_LIMIT),
  ]);
  const byId = new Map<string, { id: string; data: DocRecord }>();
  for (const row of adminInvites) {
    byId.set(row.id, { id: row.id, data: sanitizeUserDoc({ id: row.id, ...row.data }) });
  }
  for (const row of dirUsers) {
    byId.set(row.id, { id: row.id, data: sanitizeUserDoc({ id: row.id, ...row.data }) });
  }
  return Array.from(byId.values());
}

async function handleHierarchyRoutes(
  req: VercelLikeRequest,
  res: VercelLikeResponse,
  pathname: string
): Promise<boolean> {
  const getMatch =
    /^\/api\/v1\/developer\/control-plane\/institutions\/([^/]+)\/hierarchy$/.exec(pathname);
  if (getMatch) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } });
      return true;
    }
    const tenantId = safeDecodePathSegment(getMatch[1]);
    const safeTid = sanitizeTenantIdForPath(tenantId);
    const { store } = await requirePlatformStaffRequest(req, res);
    const hierarchy = await store.runTransaction(async (tx) => {
      const [
        tenant,
        campuses,
        orgUnits,
        buildings,
        floors,
        authorityEdges,
        reportingEdges,
        users,
      ] = await Promise.all([
        tx.get(`tenants/${tenantId}`),
        txListBounded(tx, `tenants/${safeTid}/campuses`, MAX_LIST_LIMIT),
        txListBounded(tx, `tenants/${safeTid}/orgUnits`, MAX_LIST_LIMIT),
        txListBounded(tx, `tenants/${safeTid}/buildings`, MAX_LIST_LIMIT),
        txListBounded(tx, `tenants/${safeTid}/floors`, MAX_LIST_LIMIT),
        txListBounded(tx, `tenants/${safeTid}/authorityEdges`, MAX_LIST_LIMIT),
        txListBounded(tx, `tenants/${safeTid}/reportingEdges`, MAX_LIST_LIMIT),
        listTenantUsersForDirectory(tx, tenantId),
      ]);
      if (!tenant) throw httpErr(404, 'TENANT_NOT_FOUND', 'Institution not found.');
      const roomsCount = buildings.reduce(
        (sum, b) => sum + Number(b.data.totalRooms || 0),
        0
      );
      const seatsCount = buildings.reduce(
        (sum, b) => sum + Number(b.data.totalPhysicalSeats || 0),
        0
      );
      return {
        campuses: campuses.map((c) => ({ id: c.id, ...c.data })),
        orgUnits: orgUnits.map((u) => ({ id: u.id, ...u.data })),
        buildings: buildings.map((b) => ({ id: b.id, ...b.data })),
        floors: floors.map((f) => ({ id: f.id, ...f.data })),
        roomsCount,
        seatsCount,
        authorityEdges: authorityEdges.map((a) => ({ id: a.id, ...a.data })),
        reportingEdges: reportingEdges.map((r) => ({ id: r.id, ...r.data })),
        users: users.map((u) => ({
          id: u.id,
          name: u.data.name || u.data.fullName || u.data.email || u.id,
          email: u.data.email || '',
          canonicalRole: u.data.canonicalRole || u.data.primaryRoleId || 'USER',
        })),
      };
    });
    sendJson(res, 200, { ok: true, hierarchy });
    return true;
  }

  const campusMatch =
    /^\/api\/v1\/developer\/control-plane\/institutions\/([^/]+)\/campuses$/.exec(pathname);
  if (campusMatch) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
      return true;
    }
    const tenantId = safeDecodePathSegment(campusMatch[1]);
    const safeTid = sanitizeTenantIdForPath(tenantId);
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 16 * 1024);
    const name = String(body.name || '').trim().slice(0, 120);
    if (name.length < 2) throw httpErr(400, 'VALIDATION_ERROR', 'Campus name is required.');
    const code = String(body.code || slugify(name).toUpperCase().slice(0, 12))
      .trim()
      .toUpperCase()
      .slice(0, 20);
    const city = String(body.city || '').trim().slice(0, 80);

    const out = await store.runTransaction(async (tx) => {
      // ALL READS FIRST
      const [tenant, existingCampuses, existingOrgUnits, auditHead] = await Promise.all([
        tx.get(`tenants/${tenantId}`),
        txListBounded(tx, `tenants/${safeTid}/campuses`, MAX_LIST_LIMIT),
        txListBounded(tx, `tenants/${safeTid}/orgUnits`, MAX_LIST_LIMIT),
        prepareAuditHeadTx(tx, tenantId),
      ]);
      if (!tenant) throw httpErr(404, 'TENANT_NOT_FOUND', 'Institution not found.');
      // ALL WRITES
      const nowIso = new Date().toISOString();
      const campusId = makeId('cmp');
      const unitId = `org_${campusId}`;
      const campusDoc: DocRecord = {
        id: campusId,
        tenantId,
        name,
        code,
        city,
        linkedOrgUnitId: unitId,
        active: true,
        createdAt: nowIso,
      };
      const orgUnitDoc: DocRecord = {
        id: unitId,
        tenantId,
        name,
        code,
        unitType: 'CAMPUS',
        parentId: null,
        parentUnitId: null,
        campusId,
        active: true,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      tx.set(`tenants/${safeTid}/campuses/${campusId}`, campusDoc);
      tx.set(`tenants/${safeTid}/orgUnits/${unitId}`, orgUnitDoc);
      tx.update(`tenants/${tenantId}`, {
        campusCount: existingCampuses.length + 1,
        orgUnitCount: existingOrgUnits.length + 1,
        updatedAt: nowIso,
      });
      writeAuditTx(tx, auditHead, {
        actor,
        action: 'CAMPUS_CREATED',
        outcome: 'SUCCESS',
        category: 'GOVERNANCE',
        reason: `Created campus '${name}' (${code}).`,
        targetId: campusId,
      });
      return { campus: campusDoc, orgUnit: orgUnitDoc };
    });

    sendJson(res, 201, { ok: true, ...out });
    return true;
  }

  const orgUnitsMatch =
    /^\/api\/v1\/developer\/control-plane\/institutions\/([^/]+)\/org-units$/.exec(pathname);
  if (orgUnitsMatch) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
      return true;
    }
    const tenantId = safeDecodePathSegment(orgUnitsMatch[1]);
    const safeTid = sanitizeTenantIdForPath(tenantId);
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 16 * 1024);
    const name = String(body.name || '').trim().slice(0, 120);
    if (name.length < 2) throw httpErr(400, 'VALIDATION_ERROR', 'Unit name is required.');
    const code = String(body.code || slugify(name).toUpperCase().slice(0, 12))
      .trim()
      .toUpperCase()
      .slice(0, 24);
    const unitType = String(body.unitType || 'DEPARTMENT').trim().toUpperCase().slice(0, 32);
    const parentId =
      typeof body.parentId === 'string' && body.parentId.trim() ? body.parentId.trim() : null;
    const leadTitle =
      typeof body.leadTitle === 'string' && body.leadTitle.trim()
        ? body.leadTitle.trim().slice(0, 80)
        : null;

    const unit = await store.runTransaction(async (tx) => {
      // ALL READS FIRST
      const [tenant, existingUnits, auditHead] = await Promise.all([
        tx.get(`tenants/${tenantId}`),
        txListBounded(tx, `tenants/${safeTid}/orgUnits`, MAX_LIST_LIMIT),
        prepareAuditHeadTx(tx, tenantId),
      ]);
      if (!tenant) throw httpErr(404, 'TENANT_NOT_FOUND', 'Institution not found.');
      if (parentId) {
        const parentMatch = existingUnits.find((u) => u.id === parentId);
        if (!parentMatch) {
          throw httpErr(
            400,
            'CROSS_TENANT_OR_MISSING_PARENT',
            'Parent organizational unit was not found inside this institution.'
          );
        }
      }
      // ALL WRITES
      const nowIso = new Date().toISOString();
      const id = makeId('org');
      const doc: DocRecord = {
        id,
        tenantId,
        name,
        code,
        unitType,
        parentId,
        parentUnitId: parentId,
        leadTitle,
        active: true,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      tx.set(`tenants/${safeTid}/orgUnits/${id}`, doc);
      tx.update(`tenants/${tenantId}`, {
        orgUnitCount: existingUnits.length + 1,
        updatedAt: nowIso,
      });
      writeAuditTx(tx, auditHead, {
        actor,
        action: 'ORG_UNIT_CREATED',
        outcome: 'SUCCESS',
        category: 'GOVERNANCE',
        reason: `Created ${unitType} '${name}' (${code}).`,
        targetId: id,
      });
      return doc;
    });

    sendJson(res, 201, { ok: true, orgUnit: unit });
    return true;
  }

  const orgUnitPatchMatch =
    /^\/api\/v1\/developer\/control-plane\/institutions\/([^/]+)\/org-units\/([^/]+)$/.exec(
      pathname
    );
  if (orgUnitPatchMatch) {
    if (req.method !== 'PATCH') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use PATCH.' } });
      return true;
    }
    const tenantId = safeDecodePathSegment(orgUnitPatchMatch[1]);
    const unitId = safeDecodePathSegment(orgUnitPatchMatch[2]);
    const safeTid = sanitizeTenantIdForPath(tenantId);
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 16 * 1024);

    const updated = await store.runTransaction(async (tx) => {
      // ALL READS FIRST
      const [existingUnits, auditHead] = await Promise.all([
        txListBounded(tx, `tenants/${safeTid}/orgUnits`, MAX_LIST_LIMIT),
        prepareAuditHeadTx(tx, tenantId),
      ]);
      const unitsById = new Map<string, DocRecord>(
        existingUnits.map((u) => [u.id, { id: u.id, ...u.data }])
      );
      const current = unitsById.get(unitId);
      if (!current) throw httpErr(404, 'ORG_UNIT_NOT_FOUND', 'Organizational unit not found.');

      let nextParentId = (current.parentId ?? current.parentUnitId ?? null) as string | null;
      if (Object.prototype.hasOwnProperty.call(body, 'parentId')) {
        nextParentId =
          typeof body.parentId === 'string' && body.parentId.trim() ? body.parentId.trim() : null;
        if (nextParentId && !unitsById.has(nextParentId)) {
          throw httpErr(
            400,
            'CROSS_TENANT_OR_MISSING_PARENT',
            'Target parent unit does not belong to this institution.'
          );
        }
        if (hasOrgUnitCycle(unitId, nextParentId, unitsById)) {
          throw httpErr(
            409,
            'HIERARCHY_CYCLE_DETECTED',
            'Moving this organizational unit under the selected parent would create a cycle.'
          );
        }
      }

      // ALL WRITES
      const patch: DocRecord = {
        name:
          typeof body.name === 'string' && body.name.trim()
            ? body.name.trim().slice(0, 120)
            : current.name,
        active: typeof body.active === 'boolean' ? body.active : current.active,
        parentId: nextParentId,
        parentUnitId: nextParentId,
        updatedAt: new Date().toISOString(),
      };
      tx.update(`tenants/${safeTid}/orgUnits/${unitId}`, patch);
      writeAuditTx(tx, auditHead, {
        actor,
        action: 'ORG_UNIT_UPDATED',
        outcome: 'SUCCESS',
        category: 'GOVERNANCE',
        reason: `Updated org unit '${String(patch.name)}' (parent=${nextParentId || 'ROOT'}).`,
        targetId: unitId,
      });
      return { ...current, ...patch };
    });

    sendJson(res, 200, { ok: true, orgUnit: updated });
    return true;
  }

  const buildingMatch =
    /^\/api\/v1\/developer\/control-plane\/institutions\/([^/]+)\/buildings$/.exec(pathname);
  if (buildingMatch) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
      return true;
    }
    const tenantId = safeDecodePathSegment(buildingMatch[1]);
    const safeTid = sanitizeTenantIdForPath(tenantId);
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 16 * 1024);
    const name = String(body.name || '').trim().slice(0, 120);
    if (name.length < 2) throw httpErr(400, 'VALIDATION_ERROR', 'Building name is required.');
    const code = String(body.code || slugify(name).toUpperCase().slice(0, 10))
      .trim()
      .toUpperCase()
      .slice(0, 20);
    const genderPolicy = ['COED', 'MALE', 'FEMALE'].includes(String(body.genderPolicy || '').toUpperCase())
      ? String(body.genderPolicy).toUpperCase()
      : 'COED';
    const floorsCount = Math.max(1, Math.min(10, Number(body.floorsCount) || 2));
    const roomsPerFloor = Math.max(1, Math.min(25, Number(body.roomsPerFloor) || 4));
    const bedsPerRoom = Math.max(1, Math.min(6, Number(body.bedsPerRoom) || 2));
    const campusId =
      typeof body.campusId === 'string' && body.campusId.trim() ? body.campusId.trim() : null;
    const totalRooms = floorsCount * roomsPerFloor;
    const totalPhysicalSeats = totalRooms * bedsPerRoom;

    const building = await store.runTransaction(async (tx) => {
      // ALL READS FIRST
      const [tenant, existingBuildings, auditHead] = await Promise.all([
        tx.get(`tenants/${tenantId}`),
        txListBounded(tx, `tenants/${safeTid}/buildings`, MAX_LIST_LIMIT),
        prepareAuditHeadTx(tx, tenantId),
      ]);
      if (!tenant) throw httpErr(404, 'TENANT_NOT_FOUND', 'Institution not found.');
      // ALL WRITES
      const nowIso = new Date().toISOString();
      const bldgId = makeId('bldg');
      const bldgDoc: DocRecord = {
        id: bldgId,
        tenantId,
        campusId,
        name,
        code,
        genderPolicy,
        floorsCount,
        roomsPerFloor,
        bedsPerRoom,
        totalRooms,
        totalPhysicalSeats,
        active: true,
        createdAt: nowIso,
      };
      tx.set(`tenants/${safeTid}/buildings/${bldgId}`, bldgDoc);
      for (let f = 1; f <= floorsCount; f += 1) {
        const floorId = `${bldgId}_f${f}`;
        tx.set(`tenants/${safeTid}/floors/${floorId}`, {
          id: floorId,
          tenantId,
          buildingId: bldgId,
          floorNumber: f,
          label: `Floor ${f}`,
          roomsCount: roomsPerFloor,
          seatsCount: roomsPerFloor * bedsPerRoom,
          createdAt: nowIso,
        });
      }
      const nextCount = existingBuildings.length + 1;
      tx.update(`tenants/${tenantId}`, {
        buildingCount: nextCount,
        stats: {
          ...((tenant.stats as DocRecord) || {}),
          buildingsCount: nextCount,
        },
        updatedAt: nowIso,
      });
      writeAuditTx(tx, auditHead, {
        actor,
        action: 'BUILDING_INVENTORY_CREATED',
        outcome: 'SUCCESS',
        category: 'GOVERNANCE',
        reason: `Created building '${name}' (${floorsCount} floors, ${totalRooms} rooms, ${totalPhysicalSeats} physical seats).`,
        targetId: bldgId,
      });
      return bldgDoc;
    });

    sendJson(res, 201, { ok: true, building });
    return true;
  }

  const authorityMatch =
    /^\/api\/v1\/developer\/control-plane\/institutions\/([^/]+)\/authority-assignments$/.exec(
      pathname
    );
  if (authorityMatch) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
      return true;
    }
    const tenantId = safeDecodePathSegment(authorityMatch[1]);
    const safeTid = sanitizeTenantIdForPath(tenantId);
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 16 * 1024);
    const principalUserId = String(body.principalUserId || '').trim();
    const internalRoleId = String(body.internalRoleId || '').trim();
    const scopeType = String(body.scopeType || 'INSTITUTION').trim().toUpperCase();
    const scopeTargetId = String(body.scopeTargetId || tenantId).trim();
    if (!principalUserId || !internalRoleId) {
      throw httpErr(400, 'VALIDATION_ERROR', 'User and role are required.');
    }
    if (!new Set(['INSTITUTION', 'CAMPUS', 'ORG_UNIT', 'BUILDING']).has(scopeType)) {
      throw httpErr(400, 'INVALID_SCOPE_TYPE', 'Scope must be INSTITUTION, CAMPUS, ORG_UNIT, or BUILDING.');
    }

    const edge = await store.runTransaction(async (tx) => {
      const [tenant, auditHead] = await Promise.all([
        tx.get(`tenants/${tenantId}`),
        prepareAuditHeadTx(tx, tenantId),
      ]);
      if (!tenant) throw httpErr(404, 'TENANT_NOT_FOUND', 'Institution not found.');
      const nowIso = new Date().toISOString();
      const id = makeId('auth');
      const doc: DocRecord = {
        id,
        tenantId,
        principalUserId,
        internalRoleId,
        scopeType,
        scopeTargetId,
        grantedByUserId: actor.uid,
        active: true,
        createdAt: nowIso,
      };
      tx.set(`tenants/${safeTid}/authorityEdges/${id}`, doc);
      writeAuditTx(tx, auditHead, {
        actor,
        action: 'AUTHORITY_EDGE_GRANTED',
        outcome: 'SUCCESS',
        category: 'GOVERNANCE',
        reason: `Assigned ${internalRoleId} to ${principalUserId} on ${scopeType}:${scopeTargetId}.`,
        targetId: id,
      });
      return doc;
    });

    sendJson(res, 201, { ok: true, authorityEdge: edge });
    return true;
  }

  const reportingMatch =
    /^\/api\/v1\/developer\/control-plane\/institutions\/([^/]+)\/reporting-edges$/.exec(pathname);
  if (reportingMatch) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
      return true;
    }
    const tenantId = safeDecodePathSegment(reportingMatch[1]);
    const safeTid = sanitizeTenantIdForPath(tenantId);
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 16 * 1024);
    const subordinateUserId = String(body.subordinateUserId || '').trim();
    const supervisorUserId = String(body.supervisorUserId || '').trim();
    if (!subordinateUserId || !supervisorUserId) {
      throw httpErr(400, 'VALIDATION_ERROR', 'Subordinate and supervisor users are required.');
    }
    if (subordinateUserId === supervisorUserId) {
      throw httpErr(400, 'SELF_REPORTING_FORBIDDEN', 'A user cannot report to themselves.');
    }

    const edge = await store.runTransaction(async (tx) => {
      // ALL READS FIRST
      const [tenant, existingEdges, auditHead] = await Promise.all([
        tx.get(`tenants/${tenantId}`),
        txListBounded(tx, `tenants/${safeTid}/reportingEdges`, MAX_LIST_LIMIT),
        prepareAuditHeadTx(tx, tenantId),
      ]);
      if (!tenant) throw httpErr(404, 'TENANT_NOT_FOUND', 'Institution not found.');
      if (hasReportingCycle(subordinateUserId, supervisorUserId, existingEdges)) {
        throw httpErr(
          409,
          'REPORTING_CYCLE_DETECTED',
          'Adding this reporting relationship would introduce a cycle.'
        );
      }
      // ALL WRITES
      const nowIso = new Date().toISOString();
      const id = makeId('rep');
      const doc: DocRecord = {
        id,
        tenantId,
        subordinateUserId,
        supervisorUserId,
        createdAt: nowIso,
      };
      tx.set(`tenants/${safeTid}/reportingEdges/${id}`, doc);
      writeAuditTx(tx, auditHead, {
        actor,
        action: 'REPORTING_EDGE_CREATED',
        outcome: 'SUCCESS',
        category: 'GOVERNANCE',
        reason: `Reporting line ${subordinateUserId} -> ${supervisorUserId}.`,
        targetId: id,
      });
      return doc;
    });

    sendJson(res, 201, { ok: true, reportingEdge: edge });
    return true;
  }

  return false;
}

async function handleStudioRoutes(
  req: VercelLikeRequest,
  res: VercelLikeResponse,
  pathname: string
): Promise<boolean> {
  if (pathname === '/api/v1/developer/control-plane/studio') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } });
      return true;
    }
    const tenantId = extractQueryParam(req, 'tenantId');
    const safeTid = tenantId ? sanitizeTenantIdForPath(tenantId) : null;
    const { store } = await requirePlatformStaffRequest(req, res);
    const studio = await store.runTransaction(async (tx) => {
      const [
        customRoles,
        persistedFlags,
        persistedTemplates,
        academicSessions,
        academicDepartments,
        studentCategories,
        academicYears,
        fieldDefinitions,
        policyVersions,
      ] = await Promise.all([
        txListBounded(tx, 'platformRoles', MAX_LIST_LIMIT),
        txListBounded(tx, 'platformFeatureFlags', MAX_LIST_LIMIT),
        txListBounded(tx, 'onboardingTemplates', MAX_LIST_LIMIT),
        safeTid ? txListBounded(tx, `tenants/${safeTid}/academicSessions`, 50) : Promise.resolve([]),
        safeTid ? txListBounded(tx, `tenants/${safeTid}/academicDepartments`, 50) : Promise.resolve([]),
        safeTid ? txListBounded(tx, `tenants/${safeTid}/studentCategories`, 50) : Promise.resolve([]),
        safeTid ? txListBounded(tx, `tenants/${safeTid}/academicYears`, 50) : Promise.resolve([]),
        safeTid ? txListBounded(tx, `tenants/${safeTid}/customFields`, 50) : Promise.resolve([]),
        safeTid ? txListBounded(tx, `tenants/${safeTid}/policyVersions`, 25) : Promise.resolve([]),
      ]);

      const flagsMap = new Map<string, DocRecord>();
      for (const df of DEFAULT_FEATURE_FLAGS) {
        flagsMap.set(String(df.featureKey), { ...df });
      }
      for (const row of persistedFlags) {
        flagsMap.set(row.id, { featureKey: row.id, ...row.data });
      }

      const templates: DocRecord[] = [
        ...DEFAULT_ONBOARDING_TEMPLATES,
        ...persistedTemplates.map((t) => ({ id: t.id, ...t.data }) as DocRecord),
      ];

      return {
        roles: [
          ...BUILTIN_ROLES,
          ...customRoles.map((r) => ({ id: r.id, ...r.data }) as DocRecord),
        ],
        featureFlags: Array.from(flagsMap.values()),
        templates,
        academicSessions: academicSessions.map((s) => ({
          id: s.id,
          displayName: s.data.label || s.data.displayName || s.data.sessionCode || s.id,
          sessionCode: s.data.sessionCode || s.data.code || s.id,
          status: s.data.isCurrent ? 'CURRENT' : 'ACTIVE',
          ...s.data,
        })),
        academicDepartments: academicDepartments.map((d) => ({ id: d.id, ...d.data })),
        studentCategories: studentCategories.map((c) => ({ id: c.id, ...c.data })),
        academicYears: academicYears.map((y) => ({ id: y.id, ...y.data })),
        fieldDefinitions: fieldDefinitions.map((f) => ({ id: f.id, ...f.data })),
        policyVersions: policyVersions.map((p) => ({ id: p.id, ...p.data })),
        availablePermissions: PLATFORM_PERMISSION_CATALOG.map((p) => p.key),
      };
    });
    sendJson(res, 200, { ok: true, studio });
    return true;
  }

  if (pathname === '/api/v1/developer/control-plane/feature-flags') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
      return true;
    }
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 16 * 1024);
    const featureKey = String(body.featureKey || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '_')
      .slice(0, 64);
    if (!featureKey) throw httpErr(400, 'VALIDATION_ERROR', 'Valid featureKey is required.');
    const globalState = ['ENABLED', 'ROLLOUT', 'DISABLED'].includes(
      String(body.globalState || '').toUpperCase()
    )
      ? String(body.globalState).toUpperCase()
      : 'ENABLED';

    const flag = await store.runTransaction(async (tx) => {
      const [existing, auditHead] = await Promise.all([
        tx.get(`platformFeatureFlags/${featureKey}`),
        prepareAuditHeadTx(tx, PLATFORM_FIRESTORE_TENANT_ID),
      ]);
      const fallback = DEFAULT_FEATURE_FLAGS.find((f) => f.featureKey === featureKey);
      const nowIso = new Date().toISOString();
      const doc: DocRecord = {
        featureKey,
        label:
          typeof body.label === 'string' && body.label.trim()
            ? body.label.trim().slice(0, 120)
            : String(existing?.label || fallback?.label || featureKey),
        description:
          typeof body.description === 'string'
            ? body.description.trim().slice(0, 300)
            : String(existing?.description || fallback?.description || ''),
        category: String(existing?.category || fallback?.category || 'PLATFORM'),
        globalState,
        minCompatibleVersion: String(existing?.minCompatibleVersion || '1.0.0'),
        institutionOverrides: (existing?.institutionOverrides as DocRecord) || {},
        updatedAt: nowIso,
      };
      tx.set(`platformFeatureFlags/${featureKey}`, doc);
      writeAuditTx(tx, auditHead, {
        actor,
        action: 'FEATURE_FLAG_UPDATED',
        outcome: 'SUCCESS',
        category: 'GOVERNANCE',
        reason: `Feature flag '${featureKey}' global state set to ${globalState}.`,
        targetId: featureKey,
      });
      return doc;
    });
    sendJson(res, 200, { ok: true, featureFlag: flag });
    return true;
  }

  const flagOverrideMatch =
    /^\/api\/v1\/developer\/control-plane\/feature-flags\/([^/]+)\/override$/.exec(pathname);
  if (flagOverrideMatch) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
      return true;
    }
    const featureKey = safeDecodePathSegment(flagOverrideMatch[1]);
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 8 * 1024);
    const institutionId = String(body.institutionId || body.tenantId || '').trim();
    const enabled = Boolean(body.enabled);
    if (!institutionId) {
      throw httpErr(400, 'VALIDATION_ERROR', 'institutionId is required.');
    }

    const flag = await store.runTransaction(async (tx) => {
      const [existing, auditHead] = await Promise.all([
        tx.get(`platformFeatureFlags/${featureKey}`),
        prepareAuditHeadTx(tx, institutionId),
      ]);
      const fallback = DEFAULT_FEATURE_FLAGS.find((f) => f.featureKey === featureKey);
      const prevOverrides = (existing?.institutionOverrides as Record<string, boolean>) || {};
      const nextOverrides = { ...prevOverrides, [institutionId]: enabled };
      const doc: DocRecord = {
        featureKey,
        label: String(existing?.label || fallback?.label || featureKey),
        description: String(existing?.description || fallback?.description || ''),
        category: String(existing?.category || fallback?.category || 'PLATFORM'),
        globalState: String(existing?.globalState || fallback?.globalState || 'ROLLOUT'),
        minCompatibleVersion: String(existing?.minCompatibleVersion || '1.0.0'),
        institutionOverrides: nextOverrides,
        updatedAt: new Date().toISOString(),
      };
      tx.set(`platformFeatureFlags/${featureKey}`, doc);
      writeAuditTx(tx, auditHead, {
        actor,
        action: 'FEATURE_FLAG_OVERRIDE_UPDATED',
        outcome: 'SUCCESS',
        category: 'GOVERNANCE',
        reason: `Override '${featureKey}' = ${enabled} for ${institutionId}.`,
        targetId: featureKey,
      });
      return doc;
    });
    sendJson(res, 200, { ok: true, featureFlag: flag });
    return true;
  }

  const academicMatch =
    /^\/api\/v1\/developer\/control-plane\/institutions\/([^/]+)\/academic-setup$/.exec(pathname);
  if (academicMatch) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
      return true;
    }
    const tenantId = safeDecodePathSegment(academicMatch[1]);
    const safeTid = sanitizeTenantIdForPath(tenantId);
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 16 * 1024);

    const saved = await store.runTransaction(async (tx) => {
      const [tenant, auditHead] = await Promise.all([
        tx.get(`tenants/${tenantId}`),
        prepareAuditHeadTx(tx, tenantId),
      ]);
      if (!tenant) throw httpErr(404, 'TENANT_NOT_FOUND', 'Institution not found.');
      const nowIso = new Date().toISOString();
      const summary: string[] = [];

      if (body.session && typeof body.session === 'object') {
        const s = body.session as Record<string, unknown>;
        const code = String(s.sessionCode || s.code || '').trim().slice(0, 32);
        if (code) {
          const id = `session_${slugify(code) || 'current'}`;
          tx.set(`tenants/${safeTid}/academicSessions/${id}`, {
            id,
            sessionCode: code,
            code,
            displayName: String(s.label || `Academic Session ${code}`).slice(0, 120),
            label: String(s.label || `Academic Session ${code}`).slice(0, 120),
            isCurrent: s.isCurrent !== false,
            status: 'ACTIVE',
            updatedAt: nowIso,
          });
          summary.push(`session:${code}`);
        }
      }
      if (body.academicYear && typeof body.academicYear === 'object') {
        const y = body.academicYear as Record<string, unknown>;
        const code = String(y.code || '').trim().toUpperCase().slice(0, 24);
        if (code) {
          const id = `year_${slugify(code)}`;
          tx.set(`tenants/${safeTid}/academicYears/${id}`, {
            id,
            code,
            label: String(y.label || code).slice(0, 80),
            yearNumber: Number(y.yearNumber) || 1,
            updatedAt: nowIso,
          });
          summary.push(`year:${code}`);
        }
      }
      if (body.department && typeof body.department === 'object') {
        const d = body.department as Record<string, unknown>;
        const code = String(d.code || '').trim().toUpperCase().slice(0, 24);
        if (code) {
          const id = `dept_${slugify(code)}`;
          tx.set(`tenants/${safeTid}/academicDepartments/${id}`, {
            id,
            code,
            name: String(d.name || code).slice(0, 120),
            active: true,
            updatedAt: nowIso,
          });
          summary.push(`dept:${code}`);
        }
      }
      if (body.studentCategory && typeof body.studentCategory === 'object') {
        const c = body.studentCategory as Record<string, unknown>;
        const code = String(c.code || '').trim().toUpperCase().slice(0, 24);
        if (code) {
          const id = `cat_${slugify(code)}`;
          tx.set(`tenants/${safeTid}/studentCategories/${id}`, {
            id,
            code,
            label: String(c.label || code).slice(0, 100),
            reservedQuotaEligible: Boolean(c.priorityEligible),
            updatedAt: nowIso,
          });
          summary.push(`category:${code}`);
        }
      }

      if (summary.length === 0) {
        throw httpErr(400, 'VALIDATION_ERROR', 'Provide at least one academic item to save.');
      }

      writeAuditTx(tx, auditHead, {
        actor,
        action: 'ACADEMIC_SETUP_UPDATED',
        outcome: 'SUCCESS',
        category: 'GOVERNANCE',
        reason: `Updated academic config: ${summary.join(', ')}.`,
        targetId: tenantId,
      });
      return summary;
    });

    sendJson(res, 200, { ok: true, saved });
    return true;
  }

  const customFieldMatch =
    /^\/api\/v1\/developer\/control-plane\/institutions\/([^/]+)\/custom-fields$/.exec(pathname);
  if (customFieldMatch) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
      return true;
    }
    const tenantId = safeDecodePathSegment(customFieldMatch[1]);
    const safeTid = sanitizeTenantIdForPath(tenantId);
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 16 * 1024);
    const fieldKey = String(body.fieldKey || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '_')
      .slice(0, 64);
    const label = String(body.label || '').trim().slice(0, 120);
    if (!fieldKey || label.length < 2) {
      throw httpErr(400, 'VALIDATION_ERROR', 'fieldKey and display label are required.');
    }
    const validationRegex =
      typeof body.validationRegex === 'string' && body.validationRegex.trim()
        ? body.validationRegex.trim().slice(0, 120)
        : null;
    if (validationRegex) {
      try {
        new RegExp(validationRegex);
      } catch {
        throw httpErr(400, 'INVALID_REGEX', 'Provided validation regex is invalid.');
      }
    }

    const fieldDef = await store.runTransaction(async (tx) => {
      const [tenant, auditHead] = await Promise.all([
        tx.get(`tenants/${tenantId}`),
        prepareAuditHeadTx(tx, tenantId),
      ]);
      if (!tenant) throw httpErr(404, 'TENANT_NOT_FOUND', 'Institution not found.');
      const id = `cf_${fieldKey}`;
      const doc: DocRecord = {
        id,
        tenantId,
        fieldKey,
        displayLabel: label,
        entityType: String(body.entityType || 'STUDENTS').toUpperCase(),
        dataType: String(body.dataType || 'TEXT').toUpperCase(),
        required: Boolean(body.required),
        validationRegex,
        options: Array.isArray(body.options) ? body.options.map(String).slice(0, 40) : [],
        updatedAt: new Date().toISOString(),
      };
      tx.set(`tenants/${safeTid}/customFields/${id}`, doc);
      writeAuditTx(tx, auditHead, {
        actor,
        action: 'CUSTOM_FIELD_DEFINED',
        outcome: 'SUCCESS',
        category: 'GOVERNANCE',
        reason: `Defined custom field '${fieldKey}' on ${String(doc.entityType)}.`,
        targetId: id,
      });
      return doc;
    });

    sendJson(res, 201, { ok: true, fieldDefinition: fieldDef });
    return true;
  }

  if (pathname === '/api/v1/developer/templates') {
    if (req.method === 'GET' || req.method === 'HEAD') {
      const { store } = await requirePlatformStaffRequest(req, res);
      const persisted = await store.runTransaction((tx) =>
        txListBounded(tx, 'onboardingTemplates', MAX_LIST_LIMIT)
      );
      sendJson(res, 200, {
        ok: true,
        templates: [
          ...DEFAULT_ONBOARDING_TEMPLATES,
          ...persisted.map((t) => ({ id: t.id, ...t.data })),
        ],
      });
      return true;
    }
    if (req.method === 'POST') {
      const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
      const body = await readJsonBody<Record<string, unknown>>(req, 16 * 1024);
      const name = String(body.name || '').trim().slice(0, 120);
      if (name.length < 2) throw httpErr(400, 'VALIDATION_ERROR', 'Template name is required.');
      const id = makeId('tpl');
      const doc: DocRecord = {
        id,
        name,
        institutionType: String(body.institutionType || 'UNIVERSITY').toUpperCase(),
        enabledModules: Array.isArray(body.enabledModules)
          ? body.enabledModules.map(String).slice(0, 20)
          : ['accommodation', 'floor_plans'],
        isSystemDefault: false,
        createdAt: new Date().toISOString(),
      };
      await store.runTransaction(async (tx) => {
        const auditHead = await prepareAuditHeadTx(tx, PLATFORM_FIRESTORE_TENANT_ID);
        tx.set(`onboardingTemplates/${id}`, doc);
        writeAuditTx(tx, auditHead, {
          actor,
          action: 'ONBOARDING_TEMPLATE_CREATED',
          outcome: 'SUCCESS',
          category: 'GOVERNANCE',
          reason: `Created onboarding template '${name}'.`,
          targetId: id,
        });
      });
      sendJson(res, 201, { ok: true, template: doc });
      return true;
    }
    sendJson(res, 405, {
      ok: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET or POST.' },
    });
    return true;
  }

  return false;
}

async function handleThreeTierAccountRoutes(
  req: VercelLikeRequest,
  res: VercelLikeResponse,
  pathname: string
): Promise<boolean> {
  const opDirMatch =
    /^\/api\/v1\/developer\/control-plane\/institutions\/([^/]+)\/office-personnel$/.exec(pathname);
  if (opDirMatch) {
    const tenantId = safeDecodePathSegment(opDirMatch[1]);
    const safeTid = sanitizeTenantIdForPath(tenantId);
    if (req.method === 'GET' || req.method === 'HEAD') {
      const { store } = await requirePlatformStaffRequest(req, res);
      const officePersonnel = await store.runTransaction(async (tx) => {
        const all = await listTenantUsersForDirectory(tx, tenantId);
        return all
          .map((u) => u.data)
          .filter(
            (u) =>
              u.accountCategory === 'OFFICE_PERSONNEL' ||
              (!u.accountCategory &&
                u.canonicalRole !== 'STUDENT' &&
                u.internalRoleId !== 'role_student')
          );
      });
      sendJson(res, 200, { ok: true, officePersonnel });
      return true;
    }
    if (req.method === 'POST') {
      const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
      const body = await readJsonBody<Record<string, unknown>>(req, 16 * 1024);
      const name = String(body.name || '').trim().slice(0, 120);
      const email = String(body.email || '').trim().toLowerCase().slice(0, 160);
      const primaryRoleId = String(body.primaryRoleId || 'role_warden').trim();
      const assignedBuildingId =
        typeof body.assignedBuildingId === 'string' && body.assignedBuildingId.trim()
          ? body.assignedBuildingId.trim()
          : null;
      if (name.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw httpErr(400, 'VALIDATION_ERROR', 'Name and valid email are required.');
      }
      const rawPw = typeof body.password === 'string' && body.password ? body.password : null;
      if (rawPw && rawPw.length < 8) {
        throw httpErr(400, 'VALIDATION_ERROR', 'Password must be at least 8 characters.');
      }
      const temporaryPassword = rawPw || generateTempPassword();
      const passwordHash = hashPasswordScrypt(temporaryPassword);

      const user = await store.runTransaction(async (tx) => {
        const [tenant, existingUsers, auditHead] = await Promise.all([
          tx.get(`tenants/${tenantId}`),
          listTenantUsersForDirectory(tx, tenantId),
          prepareAuditHeadTx(tx, tenantId),
        ]);
        if (!tenant) throw httpErr(404, 'TENANT_NOT_FOUND', 'Institution not found.');
        if (existingUsers.some((u) => String(u.data.email || '').toLowerCase() === email)) {
          throw httpErr(409, 'USER_EXISTS', `Account '${email}' already exists in this institution.`);
        }
        const nowIso = new Date().toISOString();
        const id = makeId('staff');
        const doc: DocRecord = {
          id,
          tenantId,
          name,
          fullName: name,
          email,
          accountCategory: 'OFFICE_PERSONNEL',
          internalRoleId: primaryRoleId,
          primaryRoleId,
          canonicalRole: primaryRoleId.replace(/^role_/, '').toUpperCase(),
          assignedBuildingId,
          activationStatus: 'ACTIVE',
          active: true,
          passwordHash,
          sessionVersion: 1,
          createdByUserId: actor.uid,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        tx.set(`tenants/${safeTid}/users/${id}`, doc);
        const nextCount = Number(tenant.userCount || 0) + 1;
        tx.update(`tenants/${tenantId}`, {
          userCount: nextCount,
          stats: { ...((tenant.stats as DocRecord) || {}), usersCount: nextCount },
          updatedAt: nowIso,
        });
        writeAuditTx(tx, auditHead, {
          actor,
          action: 'OFFICE_PERSONNEL_CREATED',
          outcome: 'SUCCESS',
          category: 'GOVERNANCE',
          reason: `Created OFFICE_PERSONNEL '${email}' with role ${primaryRoleId}.`,
          targetId: id,
        });
        return sanitizeUserDoc(doc);
      });
      sendJson(res, 201, { ok: true, user, temporaryPassword });
      return true;
    }
    sendJson(res, 405, {
      ok: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET or POST.' },
    });
    return true;
  }

  const opPatchMatch =
    /^\/api\/v1\/developer\/control-plane\/institutions\/([^/]+)\/office-personnel\/([^/]+)$/.exec(
      pathname
    );
  if (opPatchMatch) {
    if (req.method !== 'PATCH') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use PATCH.' } });
      return true;
    }
    const tenantId = safeDecodePathSegment(opPatchMatch[1]);
    const userId = safeDecodePathSegment(opPatchMatch[2]);
    const safeTid = sanitizeTenantIdForPath(tenantId);
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 8 * 1024);
    const activationStatus = String(body.activationStatus || '').toUpperCase();
    if (!new Set(['ACTIVE', 'SUSPENDED', 'REVOKED']).has(activationStatus)) {
      throw httpErr(400, 'INVALID_STATUS', 'activationStatus must be ACTIVE, SUSPENDED, or REVOKED.');
    }
    const reason = String(body.reason || `Office personnel set to ${activationStatus}.`).trim();

    const updated = await store.runTransaction(async (tx) => {
      const [userDoc, inviteDoc, auditHead] = await Promise.all([
        tx.get(`tenants/${safeTid}/users/${userId}`),
        tx.get(`tenants/${safeTid}/adminInvites/${userId}`),
        prepareAuditHeadTx(tx, tenantId),
      ]);
      const target = userDoc || inviteDoc;
      const collection = userDoc ? 'users' : 'adminInvites';
      if (!target) throw httpErr(404, 'USER_NOT_FOUND', 'Office personnel record not found.');
      const patch = {
        activationStatus,
        active: activationStatus === 'ACTIVE',
        sessionVersion:
          activationStatus === 'ACTIVE'
            ? Number(target.sessionVersion || 1)
            : Number(target.sessionVersion || 1) + 1,
        updatedAt: new Date().toISOString(),
      };
      tx.update(`tenants/${safeTid}/${collection}/${userId}`, patch);
      writeAuditTx(tx, auditHead, {
        actor,
        action: `OFFICE_PERSONNEL_${activationStatus}`,
        outcome: 'SUCCESS',
        category: 'GOVERNANCE',
        reason,
        targetId: userId,
      });
      return sanitizeUserDoc({ ...target, ...patch });
    });
    sendJson(res, 200, { ok: true, user: updated });
    return true;
  }

  const onboardingPolicyMatch =
    /^\/api\/v1\/developer\/control-plane\/institutions\/([^/]+)\/onboarding-policy$/.exec(pathname);
  if (onboardingPolicyMatch) {
    if (req.method !== 'PATCH' && req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use PATCH.' } });
      return true;
    }
    const tenantId = safeDecodePathSegment(onboardingPolicyMatch[1]);
    const safeTid = sanitizeTenantIdForPath(tenantId);
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 8 * 1024);
    const policy = await store.runTransaction(async (tx) => {
      const [tenant, auditHead] = await Promise.all([
        tx.get(`tenants/${tenantId}`),
        prepareAuditHeadTx(tx, tenantId),
      ]);
      if (!tenant) throw httpErr(404, 'TENANT_NOT_FOUND', 'Institution not found.');
      const doc: DocRecord = {
        tenantId,
        allowPublicSelfSignup: Boolean(body.allowPublicSelfSignup),
        requirePreRegistrationMatch: body.requirePreRegistrationMatch !== false,
        requireEmailVerification: body.requireEmailVerification !== false,
        allowedEmailDomains: Array.isArray(body.allowedEmailDomains)
          ? body.allowedEmailDomains.map((d) => String(d).trim().toLowerCase()).filter(Boolean).slice(0, 30)
          : [],
        defaultUserCategoryRoleId: String(body.defaultUserCategoryRoleId || 'role_student'),
        updatedAt: new Date().toISOString(),
      };
      tx.set(`tenants/${safeTid}/settings/onboardingPolicy`, doc);
      writeAuditTx(tx, auditHead, {
        actor,
        action: 'ONBOARDING_POLICY_UPDATED',
        outcome: 'SUCCESS',
        category: 'GOVERNANCE',
        reason: `Self-signup=${doc.allowPublicSelfSignup}, preRegMatch=${doc.requirePreRegistrationMatch}.`,
        targetId: tenantId,
      });
      return doc;
    });
    sendJson(res, 200, { ok: true, onboardingPolicy: policy });
    return true;
  }

  const usersMatch =
    /^\/api\/v1\/developer\/control-plane\/institutions\/([^/]+)\/users$/.exec(pathname);
  if (usersMatch) {
    const tenantId = safeDecodePathSegment(usersMatch[1]);
    const safeTid = sanitizeTenantIdForPath(tenantId);
    if (req.method === 'GET' || req.method === 'HEAD') {
      const { store } = await requirePlatformStaffRequest(req, res);
      const data = await store.runTransaction(async (tx) => {
        const [rows, pol] = await Promise.all([
          txListBounded(tx, `tenants/${safeTid}/users`, MAX_LIST_LIMIT),
          tx.get(`tenants/${safeTid}/settings/onboardingPolicy`),
        ]);
        const users = rows
          .map((r) => sanitizeUserDoc({ id: r.id, ...r.data }))
          .filter((u) => u.accountCategory === 'ORDINARY_USER');
        return { users, onboardingPolicy: pol || defaultOnboardingPolicy(tenantId) };
      });
      sendJson(res, 200, { ok: true, ...data });
      return true;
    }
    if (req.method === 'POST') {
      const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
      const body = await readJsonBody<Record<string, unknown>>(req, 16 * 1024);
      const name = String(body.name || '').trim().slice(0, 120);
      const email = String(body.email || '').trim().toLowerCase().slice(0, 160);
      const registrationNumber =
        typeof body.registrationNumber === 'string' && body.registrationNumber.trim()
          ? body.registrationNumber.trim().toUpperCase().slice(0, 40)
          : null;
      const userCategoryRoleId = String(body.userCategoryRoleId || 'role_student');
      const activationStatus = body.activationStatus === 'ACTIVE' ? 'ACTIVE' : 'PRE_REGISTERED';
      if (name.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw httpErr(400, 'VALIDATION_ERROR', 'Full name and valid email are required.');
      }
      const rawPw = typeof body.password === 'string' && body.password ? body.password : null;
      const temporaryPassword =
        activationStatus === 'ACTIVE' ? rawPw || generateTempPassword() : null;
      const passwordHash = temporaryPassword ? hashPasswordScrypt(temporaryPassword) : null;

      const user = await store.runTransaction(async (tx) => {
        const [tenant, existingUsers, auditHead] = await Promise.all([
          tx.get(`tenants/${tenantId}`),
          txListBounded(tx, `tenants/${safeTid}/users`, MAX_LIST_LIMIT),
          prepareAuditHeadTx(tx, tenantId),
        ]);
        if (!tenant) throw httpErr(404, 'TENANT_NOT_FOUND', 'Institution not found.');
        if (existingUsers.some((u) => String(u.data.email || '').toLowerCase() === email)) {
          throw httpErr(409, 'USER_EXISTS', `User '${email}' already exists in this institution.`);
        }
        const nowIso = new Date().toISOString();
        const id = makeId('usr');
        const doc: DocRecord = {
          id,
          tenantId,
          name,
          email,
          registrationNumber,
          accountCategory: 'ORDINARY_USER',
          internalRoleId: userCategoryRoleId,
          canonicalRole: 'STUDENT',
          activationStatus,
          active: activationStatus === 'ACTIVE',
          ...(passwordHash ? { passwordHash } : {}),
          sessionVersion: 1,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        tx.set(`tenants/${safeTid}/users/${id}`, doc);
        const nextUserCount = Number(tenant.userCount || 0) + 1;
        const nextStudentCount = Number(tenant.studentCount || 0) + 1;
        tx.update(`tenants/${tenantId}`, {
          userCount: nextUserCount,
          studentCount: nextStudentCount,
          stats: {
            ...((tenant.stats as DocRecord) || {}),
            usersCount: nextUserCount,
            studentsCount: nextStudentCount,
          },
          updatedAt: nowIso,
        });
        writeAuditTx(tx, auditHead, {
          actor,
          action: 'ORDINARY_USER_CREATED',
          outcome: 'SUCCESS',
          category: 'GOVERNANCE',
          reason: `Created ORDINARY_USER '${email}' (${activationStatus}).`,
          targetId: id,
        });
        return sanitizeUserDoc(doc);
      });

      sendJson(res, 201, { ok: true, user, temporaryPassword });
      return true;
    }
    sendJson(res, 405, {
      ok: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET or POST.' },
    });
    return true;
  }

  const userLifecycleMatch =
    /^\/api\/v1\/developer\/control-plane\/institutions\/([^/]+)\/users\/([^/]+)\/lifecycle$/.exec(
      pathname
    );
  if (userLifecycleMatch) {
    if (req.method !== 'PATCH') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use PATCH.' } });
      return true;
    }
    const tenantId = safeDecodePathSegment(userLifecycleMatch[1]);
    const userId = safeDecodePathSegment(userLifecycleMatch[2]);
    const safeTid = sanitizeTenantIdForPath(tenantId);
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 8 * 1024);
    const activationStatus = String(body.activationStatus || '').toUpperCase();
    if (!new Set(['ACTIVE', 'SUSPENDED', 'REVOKED']).has(activationStatus)) {
      throw httpErr(400, 'INVALID_STATUS', 'activationStatus must be ACTIVE, SUSPENDED, or REVOKED.');
    }
    const reason = String(body.reason || `User status updated to ${activationStatus}.`).trim();

    const updated = await store.runTransaction(async (tx) => {
      const [target, auditHead] = await Promise.all([
        tx.get(`tenants/${safeTid}/users/${userId}`),
        prepareAuditHeadTx(tx, tenantId),
      ]);
      if (!target) throw httpErr(404, 'USER_NOT_FOUND', 'User not found.');
      const patch = {
        activationStatus,
        active: activationStatus === 'ACTIVE',
        sessionVersion:
          activationStatus === 'ACTIVE'
            ? Number(target.sessionVersion || 1)
            : Number(target.sessionVersion || 1) + 1,
        updatedAt: new Date().toISOString(),
      };
      tx.update(`tenants/${safeTid}/users/${userId}`, patch);
      writeAuditTx(tx, auditHead, {
        actor,
        action: `ORDINARY_USER_${activationStatus}`,
        outcome: 'SUCCESS',
        category: 'GOVERNANCE',
        reason,
        targetId: userId,
      });
      return sanitizeUserDoc({ ...target, ...patch });
    });
    sendJson(res, 200, { ok: true, user: updated });
    return true;
  }

  const importPreviewMatch =
    /^\/api\/v1\/developer\/control-plane\/institutions\/([^/]+)\/users\/import\/preview$/.exec(
      pathname
    );
  if (importPreviewMatch) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
      return true;
    }
    const tenantId = safeDecodePathSegment(importPreviewMatch[1]);
    const safeTid = sanitizeTenantIdForPath(tenantId);
    const { store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 256 * 1024);
    const format = String(body.format || 'CSV').toUpperCase() === 'JSON' ? 'JSON' : 'CSV';
    const parsedRows = parseUserImportBatch(format, String(body.content || ''));

    const preview = await store.runTransaction(async (tx) => {
      const existingUsers = await txListBounded(tx, `tenants/${safeTid}/users`, MAX_LIST_LIMIT);
      const existingEmails = new Set(
        existingUsers.map((u) => String(u.data.email || '').toLowerCase()).filter(Boolean)
      );
      const existingRegNos = new Set(
        existingUsers
          .map((u) => String(u.data.registrationNumber || '').toUpperCase())
          .filter(Boolean)
      );
      return validateImportRows(parsedRows, existingEmails, existingRegNos);
    });
    sendJson(res, 200, { ok: true, preview });
    return true;
  }

  const importExecuteMatch =
    /^\/api\/v1\/developer\/control-plane\/institutions\/([^/]+)\/users\/import\/execute$/.exec(
      pathname
    );
  if (importExecuteMatch) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
      return true;
    }
    const tenantId = safeDecodePathSegment(importExecuteMatch[1]);
    const safeTid = sanitizeTenantIdForPath(tenantId);
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 256 * 1024);
    const format = String(body.format || 'CSV').toUpperCase() === 'JSON' ? 'JSON' : 'CSV';
    const activationStatus = body.activationStatus === 'ACTIVE' ? 'ACTIVE' : 'PRE_REGISTERED';
    const defaultUserCategoryRoleId = String(body.defaultUserCategoryRoleId || 'role_student');
    const parsedRows = parseUserImportBatch(format, String(body.content || ''));

    const result = await store.runTransaction(async (tx) => {
      // ALL READS FIRST
      const [tenant, existingUsers, auditHead] = await Promise.all([
        tx.get(`tenants/${tenantId}`),
        txListBounded(tx, `tenants/${safeTid}/users`, MAX_LIST_LIMIT),
        prepareAuditHeadTx(tx, tenantId),
      ]);
      if (!tenant) throw httpErr(404, 'TENANT_NOT_FOUND', 'Institution not found.');
      const existingEmails = new Set(
        existingUsers.map((u) => String(u.data.email || '').toLowerCase()).filter(Boolean)
      );
      const existingRegNos = new Set(
        existingUsers
          .map((u) => String(u.data.registrationNumber || '').toUpperCase())
          .filter(Boolean)
      );
      const evaluated = validateImportRows(parsedRows, existingEmails, existingRegNos);
      const validRows = evaluated.rows.filter((r) => r.status === 'VALID');

      // ALL WRITES
      const nowIso = new Date().toISOString();
      for (const row of validRows) {
        const id = makeId('usr');
        const pwHash =
          activationStatus === 'ACTIVE' ? hashPasswordScrypt(generateTempPassword()) : undefined;
        tx.set(`tenants/${safeTid}/users/${id}`, {
          id,
          tenantId,
          name: row.name,
          email: row.email,
          registrationNumber: row.registrationNumber || null,
          yearNumber: row.yearNumber,
          department: row.department || null,
          accountCategory: 'ORDINARY_USER',
          internalRoleId: defaultUserCategoryRoleId,
          canonicalRole: 'STUDENT',
          activationStatus,
          active: activationStatus === 'ACTIVE',
          ...(pwHash ? { passwordHash: pwHash } : {}),
          sessionVersion: 1,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      }
      if (validRows.length > 0) {
        const nextUserCount = Number(tenant.userCount || 0) + validRows.length;
        const nextStudentCount = Number(tenant.studentCount || 0) + validRows.length;
        tx.update(`tenants/${tenantId}`, {
          userCount: nextUserCount,
          studentCount: nextStudentCount,
          stats: {
            ...((tenant.stats as DocRecord) || {}),
            usersCount: nextUserCount,
            studentsCount: nextStudentCount,
          },
          updatedAt: nowIso,
        });
      }
      writeAuditTx(tx, auditHead, {
        actor,
        action: 'BULK_USER_IMPORT_EXECUTED',
        outcome: 'SUCCESS',
        category: 'GOVERNANCE',
        reason: `Imported ${validRows.length} user(s); skipped ${evaluated.totalRows - validRows.length}.`,
        targetId: tenantId,
      });
      return {
        importedCount: validRows.length,
        skippedCount: evaluated.totalRows - validRows.length,
      };
    });

    sendJson(res, 200, { ok: true, ...result });
    return true;
  }

  return false;
}

async function handleOpsAndHandoverRoutes(
  req: VercelLikeRequest,
  res: VercelLikeResponse,
  pathname: string
): Promise<boolean> {
  const jobRetryMatch = /^\/api\/v1\/developer\/control-plane\/jobs\/([^/]+)\/retry$/.exec(
    pathname
  );
  if (jobRetryMatch) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
      return true;
    }
    const jobId = safeDecodePathSegment(jobRetryMatch[1]);
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const retried = await store.runTransaction(async (tx) => {
      const [provRun, bgJob, auditHead] = await Promise.all([
        tx.get(`provisioningRuns/${jobId}`),
        tx.get(`backgroundJobs/${jobId}`),
        prepareAuditHeadTx(tx, PLATFORM_FIRESTORE_TENANT_ID),
      ]);
      if (bgJob) {
        const nowIso = new Date().toISOString();
        const patch = {
          status: 'QUEUED',
          attempts: Number(bgJob.attempts || 0) + 1,
          updatedAt: nowIso,
        };
        tx.update(`backgroundJobs/${jobId}`, patch);
        writeAuditTx(tx, auditHead, {
          actor,
          action: 'BACKGROUND_JOB_RETRIED',
          outcome: 'SUCCESS',
          category: 'GOVERNANCE',
          reason: `Re-enqueued background job ${jobId}.`,
          targetId: jobId,
        });
        return { id: jobId, ...bgJob, ...patch };
      }
      if (provRun) {
        const nowIso = new Date().toISOString();
        const patch = {
          status: 'COMPLETED',
          retryCount: Number(provRun.retryCount || 0) + 1,
          completedAt: nowIso,
        };
        tx.update(`provisioningRuns/${jobId}`, patch);
        writeAuditTx(tx, auditHead, {
          actor,
          action: 'PROVISIONING_JOB_RETRIED',
          outcome: 'SUCCESS',
          category: 'GOVERNANCE',
          reason: `Resumed provisioning run ${jobId}.`,
          targetId: jobId,
        });
        return { id: jobId, ...provRun, ...patch };
      }
      throw httpErr(404, 'JOB_NOT_FOUND', 'Background job or provisioning run not found.');
    });
    sendJson(res, 200, { ok: true, retriedJob: retried });
    return true;
  }

  const quickLifecycleMatch =
    /^\/api\/v1\/developer\/institutions\/([^/]+)\/(suspend|activate)$/.exec(pathname);
  if (quickLifecycleMatch) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
      return true;
    }
    const tenantId = safeDecodePathSegment(quickLifecycleMatch[1]);
    const action = quickLifecycleMatch[2] === 'suspend' ? 'SUSPENDED' : 'ACTIVE';
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const body = await readJsonBody<Record<string, unknown>>(req, 8 * 1024);
    const reason = String(body.reason || `Transitioned to ${action}.`).trim().slice(0, 500);
    const updated = await store.runTransaction(async (tx) => {
      const [tenant, auditHead] = await Promise.all([
        tx.get(`tenants/${tenantId}`),
        prepareAuditHeadTx(tx, tenantId),
      ]);
      if (!tenant) throw httpErr(404, 'TENANT_NOT_FOUND', 'Institution not found.');
      const nowIso = new Date().toISOString();
      const patch = { lifecycleState: action, updatedAt: nowIso };
      tx.update(`tenants/${tenantId}`, patch);
      writeAuditTx(tx, auditHead, {
        actor,
        action: `INSTITUTION_LIFECYCLE_${action}`,
        outcome: 'SUCCESS',
        category: 'LIFECYCLE',
        reason,
        targetId: tenantId,
      });
      return { ...tenant, tenantId, ...patch };
    });
    sendJson(res, 200, { ok: true, institution: updated });
    return true;
  }

  const handoverMatch =
    /^\/api\/v1\/developer\/institutions\/([^/]+)\/handover\/(validate|initiate)$/.exec(pathname);
  if (handoverMatch) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } });
      return true;
    }
    const tenantId = safeDecodePathSegment(handoverMatch[1]);
    const mode = handoverMatch[2];
    const { actor, store } = await requirePlatformStaffRequest(req, res, { isMutation: true });
    const result = await store.runTransaction(async (tx) => {
      const [tenant, invites, runs, auditHead] = await Promise.all([
        tx.get(`tenants/${tenantId}`),
        txListBounded(tx, `tenants/${sanitizeTenantIdForPath(tenantId)}/adminInvites`, 20),
        tx.list('provisioningRuns', [{ field: 'tenantId', op: '==', value: tenantId }]),
        prepareAuditHeadTx(tx, tenantId),
      ]);
      if (!tenant) throw httpErr(404, 'TENANT_NOT_FOUND', 'Institution not found.');
      const checks = {
        hasProvisioning: runs.some((r) => r.data.status === 'COMPLETED'),
        hasAdminAccount: invites.length > 0 || Boolean(tenant.initialAdminEmail),
        hasContactEmail: Boolean(tenant.contactEmail),
      };
      const ready = checks.hasProvisioning && checks.hasAdminAccount && checks.hasContactEmail;
      if (mode === 'validate') {
        return { ready, checks, handoverStatus: tenant.handoverStatus || 'PENDING' };
      }
      if (!ready) {
        throw httpErr(
          409,
          'HANDOVER_NOT_READY',
          'Complete provisioning, assign an initial admin, and record contact email before handover.'
        );
      }
      const nowIso = new Date().toISOString();
      tx.update(`tenants/${tenantId}`, {
        handoverStatus: 'INITIATED',
        lifecycleState: 'ACTIVE',
        updatedAt: nowIso,
      });
      writeAuditTx(tx, auditHead, {
        actor,
        action: 'INSTITUTION_HANDOVER_INITIATED',
        outcome: 'SUCCESS',
        category: 'LIFECYCLE',
        reason: 'Validated readiness and initiated institutional handover.',
        targetId: tenantId,
      });
      return { ready: true, checks, handoverStatus: 'INITIATED' };
    });
    sendJson(res, 200, { ok: true, handover: result });
    return true;
  }

  return false;
}

/**
 * Dispatcher for Developer Control Plane workspace endpoints
 * (hierarchy, studio, templates, three-tier accounts, jobs retry, handover).
 */
export async function handleDeveloperWorkspaceDispatch(
  req: VercelLikeRequest,
  res: VercelLikeResponse,
  pathname: string
): Promise<boolean> {
  if (handlePreflight(req, res)) return true;
  if (await handleHierarchyRoutes(req, res, pathname)) return true;
  if (await handleStudioRoutes(req, res, pathname)) return true;
  if (await handleThreeTierAccountRoutes(req, res, pathname)) return true;
  if (await handleOpsAndHandoverRoutes(req, res, pathname)) return true;
  return false;
}
