/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Tenant-Aware & Permission-Aware Caching Engine for DORMEX.
 *
 * Architectural Guarantees:
 * 1. Cross-Tenant Isolation:
 *    Every cache key and stored envelope is strictly bound to `tenantId`. Retrieval verifies
 *    that the cached envelope's `tenantId` equals the caller's `tenantId`.
 * 2. Permission & Field-Visibility Isolation:
 *    Every user-facing cache key incorporates a deterministic `permissionScopeFingerprint`
 *    computed from the user's effective role union, effective permissions, building scope,
 *    and student self-scope. Users with different field visibility NEVER share cached payloads.
 * 3. Immediate Versioned Invalidation:
 *    Per-tenant and per-resource version counters (`dataVersion`) are bumped immediately upon
 *    mutations to institution config, field definitions, roles/delegations, hierarchy,
 *    student records, hostel capacities, or allocation policies.
 * 4. Cache Stampede Protection:
 *    Concurrent requests for the same uncached key coalesce onto a single in-flight promise.
 */

import crypto from 'crypto';
import { computeEffectivePermissionsForUser, resolveActorEffectiveRoleKeys } from './authorizationEngine';
import { PlatformStateSnapshot, PlatformUser } from './types';

export type CacheResourceType =
  | 'INSTITUTION_CONFIG'
  | 'HIERARCHY_TREE'
  | 'FIELD_DEFINITIONS'
  | 'IDENTIFIER_PROFILES'
  | 'ROLE_PERMISSIONS'
  | 'HOSTEL_CAPACITY_SUMMARY'
  | 'YEAR_WISE_STUDENT_COUNTS'
  | 'SAVED_FILTER_METADATA'
  | 'FILTER_QUERY_RESULT';

const DEFAULT_TTLS_BY_RESOURCE_MS: Record<CacheResourceType, number> = {
  INSTITUTION_CONFIG: 60_000,
  HIERARCHY_TREE: 60_000,
  FIELD_DEFINITIONS: 60_000,
  IDENTIFIER_PROFILES: 60_000,
  ROLE_PERMISSIONS: 30_000,
  HOSTEL_CAPACITY_SUMMARY: 15_000,
  YEAR_WISE_STUDENT_COUNTS: 15_000,
  SAVED_FILTER_METADATA: 30_000,
  FILTER_QUERY_RESULT: 10_000,
};

export interface CacheKeyDescriptor {
  tenantId: string;
  resourceType: CacheResourceType;
  academicSessionCode?: string;
  permissionScopeFingerprint: string;
  queryFingerprint: string;
}

interface CachedEnvelope<T> {
  key: string;
  tenantId: string;
  resourceType: CacheResourceType;
  permissionScopeFingerprint: string;
  dataVersion: number;
  value: T;
  createdAtMs: number;
  expiresAtMs: number;
}

export function hashCanonicalPayload(payload: unknown): string {
  const serialized = JSON.stringify(payload, (_, val) => {
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      return Object.keys(val as Record<string, unknown>)
        .sort()
        .reduce<Record<string, unknown>>((acc, k) => {
          acc[k] = (val as Record<string, unknown>)[k];
          return acc;
        }, {});
    }
    return val;
  });
  return crypto.createHash('sha256').update(serialized || '').digest('hex').slice(0, 24);
}

/**
 * Computes a deterministic permission & scope fingerprint for an actor within a tenant.
 * Ensures two users with different roles, permissions, building scopes, or student self-scopes
 * NEVER share cached records or filtered projections.
 */
export function buildPermissionScopeFingerprint(
  state: PlatformStateSnapshot,
  actor: PlatformUser | null | undefined,
  tenantId: string
): string {
  if (!actor) {
    return 'anonymous_no_access';
  }
  const effectiveRoles = resolveActorEffectiveRoleKeys(state, actor, tenantId).sort();
  const effectivePerms = computeEffectivePermissionsForUser(state, actor).sort();
  // Also include the tenant's active fieldDefinitions version sum so changing field visibility
  // immediately changes the permission scope fingerprint.
  const fieldDefsVersionSum = (state.fieldDefinitions || [])
    .filter((fd) => fd.tenantId === tenantId && fd.active)
    .reduce((sum, fd) => sum + (fd.version || 1), 0);

  return hashCanonicalPayload({
    actorTenantId: actor.tenantId,
    targetTenantId: tenantId,
    effectiveRoles,
    effectivePerms,
    assignedBuildingId: actor.assignedBuildingId || null,
    studentId:
      effectiveRoles.length === 1 && effectiveRoles[0] === 'STUDENT'
        ? actor.studentId || actor.id
        : null,
    fieldDefsVersionSum,
  });
}

export class TenantPermissionAwareCache {
  private store = new Map<string, CachedEnvelope<unknown>>();
  private inFlight = new Map<string, Promise<unknown>>();
  private tenantResourceVersions = new Map<string, number>();
  private hits = 0;
  private misses = 0;
  private coalescedHits = 0;
  private invalidations = 0;

  private getVersionMapKey(tenantId: string, resourceType: CacheResourceType): string {
    return `${tenantId}::${resourceType}`;
  }

  public getResourceVersion(tenantId: string, resourceType: CacheResourceType): number {
    const key = this.getVersionMapKey(tenantId, resourceType);
    return this.tenantResourceVersions.get(key) || 1;
  }

  public formatCacheKey(desc: CacheKeyDescriptor): string {
    const cleanTenant = desc.tenantId.trim();
    if (!cleanTenant) {
      throw new Error('Cache key requires a non-empty tenantId.');
    }
    const version = this.getResourceVersion(cleanTenant, desc.resourceType);
    const session = (desc.academicSessionCode || 'ALL').trim();
    return [
      `tenant:${cleanTenant}`,
      `res:${desc.resourceType}`,
      `ver:${version}`,
      `sess:${session}`,
      `perm:${desc.permissionScopeFingerprint}`,
      `q:${desc.queryFingerprint}`,
    ].join('|');
  }

  public get<T>(desc: CacheKeyDescriptor, nowMs: number = Date.now()): T | undefined {
    const key = this.formatCacheKey(desc);
    const entry = this.store.get(key);
    if (!entry) {
      this.misses += 1;
      return undefined;
    }
    if (
      entry.tenantId !== desc.tenantId ||
      entry.permissionScopeFingerprint !== desc.permissionScopeFingerprint ||
      entry.dataVersion !== this.getResourceVersion(desc.tenantId, desc.resourceType) ||
      nowMs >= entry.expiresAtMs
    ) {
      this.store.delete(key);
      this.misses += 1;
      return undefined;
    }
    this.hits += 1;
    return structuredClone(entry.value) as T;
  }

  public set<T>(
    desc: CacheKeyDescriptor,
    value: T,
    customTtlMs?: number,
    nowMs: number = Date.now()
  ): T {
    const ttlMs = customTtlMs ?? DEFAULT_TTLS_BY_RESOURCE_MS[desc.resourceType] ?? 15_000;
    const key = this.formatCacheKey(desc);
    const version = this.getResourceVersion(desc.tenantId, desc.resourceType);

    this.store.set(key, {
      key,
      tenantId: desc.tenantId,
      resourceType: desc.resourceType,
      permissionScopeFingerprint: desc.permissionScopeFingerprint,
      dataVersion: version,
      value: structuredClone(value),
      createdAtMs: nowMs,
      expiresAtMs: nowMs + Math.max(100, ttlMs),
    });

    return value;
  }

  public getOrComputeSync<T>(
    desc: CacheKeyDescriptor,
    computeFn: () => T,
    customTtlMs?: number,
    nowMs: number = Date.now()
  ): { value: T; cacheHit: boolean; cacheKey: string } {
    const key = this.formatCacheKey(desc);
    const cached = this.get<T>(desc, nowMs);
    if (cached !== undefined) {
      return { value: cached, cacheHit: true, cacheKey: key };
    }
    const fresh = computeFn();
    this.set(desc, fresh, customTtlMs, nowMs);
    return { value: structuredClone(fresh), cacheHit: false, cacheKey: key };
  }

  /**
   * Stampede-protected async cache evaluation: concurrent callers for the same
   * tenant + permissionScope + query coalesce onto a single in-flight computation.
   */
  public async getOrComputeCoalesced<T>(
    desc: CacheKeyDescriptor,
    computeFn: () => Promise<T>,
    customTtlMs?: number,
    nowMs: number = Date.now()
  ): Promise<{ value: T; cacheHit: boolean; coalesced: boolean; cacheKey: string }> {
    const key = this.formatCacheKey(desc);
    const cached = this.get<T>(desc, nowMs);
    if (cached !== undefined) {
      return { value: cached, cacheHit: true, coalesced: false, cacheKey: key };
    }

    const existingPromise = this.inFlight.get(key) as Promise<T> | undefined;
    if (existingPromise) {
      this.coalescedHits += 1;
      const val = await existingPromise;
      return { value: structuredClone(val), cacheHit: true, coalesced: true, cacheKey: key };
    }

    const promise = (async () => {
      try {
        const fresh = await computeFn();
        this.set(desc, fresh, customTtlMs, Date.now());
        return fresh;
      } finally {
        this.inFlight.delete(key);
      }
    })();

    this.inFlight.set(key, promise);
    const result = await promise;
    return { value: structuredClone(result), cacheHit: false, coalesced: false, cacheKey: key };
  }

  public invalidateTenantResource(tenantId: string, resourceType: CacheResourceType): void {
    const mapKey = this.getVersionMapKey(tenantId, resourceType);
    const nextVersion = (this.tenantResourceVersions.get(mapKey) || 1) + 1;
    this.tenantResourceVersions.set(mapKey, nextVersion);
    this.invalidations += 1;

    for (const [k, env] of this.store.entries()) {
      if (env.tenantId === tenantId && env.resourceType === resourceType) {
        this.store.delete(k);
      }
    }
  }

  public invalidateAllForTenant(tenantId: string): void {
    const resourceTypes: CacheResourceType[] = [
      'INSTITUTION_CONFIG',
      'HIERARCHY_TREE',
      'FIELD_DEFINITIONS',
      'IDENTIFIER_PROFILES',
      'ROLE_PERMISSIONS',
      'HOSTEL_CAPACITY_SUMMARY',
      'YEAR_WISE_STUDENT_COUNTS',
      'SAVED_FILTER_METADATA',
      'FILTER_QUERY_RESULT',
    ];
    for (const rt of resourceTypes) {
      this.invalidateTenantResource(tenantId, rt);
    }
  }

  public onConfigurationChanged(tenantId: string): void {
    this.invalidateTenantResource(tenantId, 'INSTITUTION_CONFIG');
    this.invalidateTenantResource(tenantId, 'FIELD_DEFINITIONS');
    this.invalidateTenantResource(tenantId, 'IDENTIFIER_PROFILES');
    this.invalidateTenantResource(tenantId, 'FILTER_QUERY_RESULT');
  }

  public onRoleOrDelegationChanged(tenantId: string): void {
    this.invalidateTenantResource(tenantId, 'ROLE_PERMISSIONS');
    this.invalidateTenantResource(tenantId, 'FILTER_QUERY_RESULT');
  }

  public onHierarchyOrCapacityChanged(tenantId: string): void {
    this.invalidateTenantResource(tenantId, 'HIERARCHY_TREE');
    this.invalidateTenantResource(tenantId, 'HOSTEL_CAPACITY_SUMMARY');
    this.invalidateTenantResource(tenantId, 'FILTER_QUERY_RESULT');
  }

  public onStudentOrOccupancyChanged(tenantId: string): void {
    this.invalidateTenantResource(tenantId, 'HOSTEL_CAPACITY_SUMMARY');
    this.invalidateTenantResource(tenantId, 'YEAR_WISE_STUDENT_COUNTS');
    this.invalidateTenantResource(tenantId, 'FILTER_QUERY_RESULT');
  }

  public onAllocationOrPolicyChanged(tenantId: string): void {
    this.invalidateTenantResource(tenantId, 'HOSTEL_CAPACITY_SUMMARY');
    this.invalidateTenantResource(tenantId, 'YEAR_WISE_STUDENT_COUNTS');
    this.invalidateTenantResource(tenantId, 'FILTER_QUERY_RESULT');
  }

  public getDiagnostics(tenantId?: string): {
    totalEntries: number;
    tenantEntries: number;
    hits: number;
    misses: number;
    coalescedHits: number;
    invalidations: number;
  } {
    let tenantEntries = 0;
    if (tenantId) {
      for (const env of this.store.values()) {
        if (env.tenantId === tenantId) tenantEntries += 1;
      }
    } else {
      tenantEntries = this.store.size;
    }
    return {
      totalEntries: this.store.size,
      tenantEntries,
      hits: this.hits,
      misses: this.misses,
      coalescedHits: this.coalescedHits,
      invalidations: this.invalidations,
    };
  }
}

export const platformRuntimeCache = new TenantPermissionAwareCache();

/**
 * Helper to compute and cache year-wise student counts and hostel capacity summaries
 * for an institution with strict tenant and permission scope isolation.
 */
export function getCachedHostelAndYearSummary(
  state: PlatformStateSnapshot,
  actor: PlatformUser,
  tenantId: string,
  academicSessionCode?: string,
  cacheInstance: TenantPermissionAwareCache = platformRuntimeCache
): {
  cacheHit: boolean;
  cacheKey: string;
  yearWiseCounts: Array<{
    academicYear: number;
    academicYearCode: string;
    label: string;
    totalStudents: number;
    allocatedStudents: number;
    unallocatedStudents: number;
  }>;
  hostelCapacitySummaries: Array<{
    hostelBuildingId: string;
    code: string;
    name: string;
    eligibleAcademicYearCodes: string[];
    totalPhysicalSeats: number;
    occupiedSeats: number;
    availableSeats: number;
    occupancyPercent: number;
  }>;
} {
  if (!actor.active || actor.tenantId !== tenantId) {
    throw new Error('TENANT_ISOLATION_VIOLATION: Cannot query cached summary across tenants.');
  }

  const permFingerprint = buildPermissionScopeFingerprint(state, actor, tenantId);
  const desc: CacheKeyDescriptor = {
    tenantId,
    resourceType: 'HOSTEL_CAPACITY_SUMMARY',
    academicSessionCode: academicSessionCode || 'ALL',
    permissionScopeFingerprint: permFingerprint,
    queryFingerprint: hashCanonicalPayload({ session: academicSessionCode || 'ALL' }),
  };

  const result = cacheInstance.getOrComputeSync(desc, () => {
    const yearDefs = (state.academicYearDefinitions || [])
      .filter((y) => y.tenantId === tenantId && y.active)
      .sort((a, b) => a.numericOrder - b.numericOrder);

    const students = state.students.filter(
      (s) =>
        s.tenantId === tenantId &&
        (!academicSessionCode ||
          !s.academicSessionCode ||
          s.academicSessionCode === academicSessionCode)
    );
    const seats = state.seats.filter((s) => s.tenantId === tenantId);
    const occupiedSeatByStudent = new Set(
      seats
        .filter((s) => s.status === 'OCCUPIED' && s.occupiedByStudentId)
        .map((s) => s.occupiedByStudentId!)
    );

    const yearNumbers =
      yearDefs.length > 0
        ? yearDefs.map((y) => ({
            numericOrder: y.numericOrder,
            code: y.code,
            label: y.label,
          }))
        : [1, 2, 3, 4].map((n) => ({
            numericOrder: n,
            code: `YEAR_${n}`,
            label: `Year ${n}`,
          }));

    const yearWiseCounts = yearNumbers.map((yn) => {
      const matching = students.filter(
        (st) => st.academicYear === yn.numericOrder || st.academicYearCode === yn.code
      );
      const allocated = matching.filter(
        (st) => Boolean(st.allocatedSeatId) || occupiedSeatByStudent.has(st.id)
      ).length;
      return {
        academicYear: yn.numericOrder,
        academicYearCode: yn.code,
        label: yn.label,
        totalStudents: matching.length,
        allocatedStudents: allocated,
        unallocatedStudents: matching.length - allocated,
      };
    });

    const buildings = state.buildings.filter((b) => b.tenantId === tenantId);
    const profileByBuildingId = new Map(
      (state.hostelProfiles || [])
        .filter((hp) => hp.tenantId === tenantId)
        .map((hp) => [hp.buildingId, hp])
    );

    const hostelCapacitySummaries = buildings.map((b) => {
      const bSeats = seats.filter((s) => s.buildingId === b.id);
      const occupied = bSeats.filter((s) => s.status === 'OCCUPIED').length;
      const available = bSeats.filter((s) => s.status === 'AVAILABLE').length;
      const total = bSeats.length || b.totalPhysicalSeats || 0;
      const hp = profileByBuildingId.get(b.id);
      return {
        hostelBuildingId: b.id,
        code: hp?.code || b.code,
        name: hp?.name || b.name,
        eligibleAcademicYearCodes: hp?.eligibleAcademicYearCodes || [],
        totalPhysicalSeats: total,
        occupiedSeats: occupied,
        availableSeats: available,
        occupancyPercent: total > 0 ? Number(((occupied / total) * 100).toFixed(1)) : 0,
      };
    });

    return { yearWiseCounts, hostelCapacitySummaries };
  });

  return {
    cacheHit: result.cacheHit,
    cacheKey: result.cacheKey,
    ...result.value,
  };
}
