/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Modular Persistence & Repository Adapter Layer for DORMEX Platform.
 * Standardized on Firebase (Cloud Firestore + Realtime Database + Authentication)
 * with isolated atomic local-file storage for unit/E2E verification harnesses.
 *
 * ZERO MONGODB DEPENDENCY.
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { PlatformStateSnapshot, StorageCapabilityContract, StorageProviderType } from './types';
import { buildRuntimeStorageCapabilities, createCleanSystemConfigurationState } from './seed';
import { DomainRuleError } from './engine';
import {
  buildFirebaseDiagnostics,
  FIREBASE_SCHEMA_MIGRATIONS,
  type FirebaseConnectionDiagnostics,
} from './firebaseStorageAdapter';

export interface DatabaseMigrationDefinition {
  version: string;
  description: string;
  provider: StorageProviderType | 'ALL';
  upSqlOrScript: string;
  downSqlOrScript: string;
  reversible: boolean;
  appliedAt?: string;
}

export const CANONICAL_MIGRATIONS: DatabaseMigrationDefinition[] = FIREBASE_SCHEMA_MIGRATIONS.map(
  (m) => ({
    version: m.version,
    description: m.description,
    provider: 'firebase',
    upSqlOrScript: `Firebase schema migration ${m.version} (${m.target}): ${m.description}`,
    downSqlOrScript: `Firebase schema rollback ${m.version}`,
    reversible: !m.destructiveDown,
  })
);

export interface RequiredTransactionCapabilities {
  requireAcidTransactions?: boolean;
  requireConcurrentAllocationSafety?: boolean;
  requireAtomicRevisionPublishing?: boolean;
}

export interface PlatformRepository {
  getStoragePath(): string;
  getStateSnapshot(): PlatformStateSnapshot;
  getActiveCapabilities(): StorageCapabilityContract;
  getAppliedMigrations(): DatabaseMigrationDefinition[];
  executeTransaction<T>(
    operationName: string,
    requirements: RequiredTransactionCapabilities,
    mutator: (draftState: PlatformStateSnapshot) => T | Promise<T>
  ): Promise<{ result: T; state: PlatformStateSnapshot }>;
  resetToBaselineSeed(): Promise<PlatformStateSnapshot>;
  reloadFromDisk(): PlatformStateSnapshot;
}

export interface RepositoryOptions {
  customStoragePath?: string;
}

export class DurableTransactionalRepository implements PlatformRepository {
  private readonly storageFilePath: string;
  private readonly isIsolatedLocalTestMode: boolean;
  private state: PlatformStateSnapshot;
  private appliedMigrations: DatabaseMigrationDefinition[];
  private lockPromise: Promise<void> = Promise.resolve();
  private lastDiskMtimeMs = 0;

  constructor(customStoragePathOrOptions?: string | RepositoryOptions) {
    const opts: RepositoryOptions =
      typeof customStoragePathOrOptions === 'string'
        ? { customStoragePath: customStoragePathOrOptions }
        : customStoragePathOrOptions || {};

    this.isIsolatedLocalTestMode = Boolean(opts.customStoragePath);
    if (opts.customStoragePath) {
      const dir = path.dirname(opts.customStoragePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      this.storageFilePath = opts.customStoragePath;
    } else {
      const dataDir = path.resolve(process.cwd(), '.data');
      this.storageFilePath = path.join(dataDir, 'dormex-local-state.json');
    }

    const bootIso = new Date().toISOString();
    this.appliedMigrations = CANONICAL_MIGRATIONS.map((m) => ({
      ...m,
      appliedAt: bootIso,
    }));

    this.state = this.isIsolatedLocalTestMode
      ? this.loadOrInitializeFromDisk()
      : createCleanSystemConfigurationState();
  }

  public async initializePersistence(): Promise<FirebaseConnectionDiagnostics> {
    const diag = buildFirebaseDiagnostics();
    this.state.storageCapabilities = buildRuntimeStorageCapabilities({
      firebaseConfigured: diag.configured,
      firebaseProjectIdRedacted: diag.projectIdRedacted,
      usingEmulators: diag.usingEmulators,
    });
    return diag;
  }

  public getPersistenceDiagnostics(): FirebaseConnectionDiagnostics {
    return buildFirebaseDiagnostics();
  }

  public async close(): Promise<void> {
    // No persistent MongoDB sockets to close under Firebase + local test repository model
  }

  public getStoragePath(): string {
    return this.storageFilePath;
  }

  private hydrateSnapshotDefaults(snapshot: PlatformStateSnapshot): void {
    snapshot.hierarchySchemas = snapshot.hierarchySchemas || [];
    snapshot.campuses = snapshot.campuses || [];
    snapshot.orgUnits = snapshot.orgUnits || [];
    snapshot.physicalContainmentEdges = snapshot.physicalContainmentEdges || [];
    snapshot.orgMembershipEdges = snapshot.orgMembershipEdges || [];
    snapshot.reportingEdges = snapshot.reportingEdges || [];
    snapshot.authorityEdges = snapshot.authorityEdges || [];
    snapshot.occupancyEdges = snapshot.occupancyEdges || [];
    snapshot.floorPlanRevisions = snapshot.floorPlanRevisions || [];
    snapshot.hierarchyRevisions = snapshot.hierarchyRevisions || [];
    snapshot.activeEditors = snapshot.activeEditors || [];
    snapshot.policyVersions = snapshot.policyVersions || [];
    snapshot.allocationDecisions = snapshot.allocationDecisions || [];
    snapshot.penaltyCases = snapshot.penaltyCases || [];
    snapshot.temporaryDelegations = snapshot.temporaryDelegations || [];
    snapshot.supportAccessGrants = snapshot.supportAccessGrants || [];
    snapshot.dbSnapshots = snapshot.dbSnapshots || [];
  }

  private syncFromDiskIfChanged(): void {
    if (!this.isIsolatedLocalTestMode) return;
    try {
      if (fs.existsSync(this.storageFilePath)) {
        const stat = fs.statSync(this.storageFilePath);
        if (stat.mtimeMs > this.lastDiskMtimeMs) {
          this.state = this.loadOrInitializeFromDisk();
        }
      }
    } catch {
      // Ignore transient stat race
    }
  }

  public async syncFromBackingStore(): Promise<void> {
    this.syncFromDiskIfChanged();
  }

  private loadOrInitializeFromDisk(): PlatformStateSnapshot {
    if (this.isIsolatedLocalTestMode && fs.existsSync(this.storageFilePath)) {
      try {
        const stat = fs.statSync(this.storageFilePath);
        const raw = fs.readFileSync(this.storageFilePath, 'utf-8');
        const parsed = JSON.parse(raw);
        if (
          parsed &&
          parsed.platformIdentity &&
          Array.isArray(parsed.tenants) &&
          parsed.dataOrigin === 'AUTHORITATIVE_RUNTIME'
        ) {
          this.hydrateSnapshotDefaults(parsed as PlatformStateSnapshot);
          parsed.storageCapabilities = buildRuntimeStorageCapabilities();
          this.lastDiskMtimeMs = stat.mtimeMs;
          return parsed as PlatformStateSnapshot;
        }
      } catch {
        // Fall through to clean state
      }
    }
    const initial = createCleanSystemConfigurationState();
    if (this.isIsolatedLocalTestMode) {
      this.persistAtomically(initial);
    }
    return initial;
  }

  private persistAtomically(snapshot: PlatformStateSnapshot): void {
    if (!this.isIsolatedLocalTestMode) {
      return;
    }
    const dir = path.dirname(this.storageFilePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmpPath = `${this.storageFilePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    const serialized = JSON.stringify(snapshot, null, 2);
    fs.writeFileSync(tmpPath, serialized, { encoding: 'utf-8', flag: 'w' });
    fs.renameSync(tmpPath, this.storageFilePath);
    try {
      this.lastDiskMtimeMs = fs.statSync(this.storageFilePath).mtimeMs;
    } catch {
      // Ignore
    }
  }

  public reloadFromDisk(): PlatformStateSnapshot {
    if (this.isIsolatedLocalTestMode) {
      this.state = this.loadOrInitializeFromDisk();
    }
    return this.getStateSnapshot();
  }

  public getStateSnapshot(): PlatformStateSnapshot {
    if (this.isIsolatedLocalTestMode) {
      this.syncFromDiskIfChanged();
    }
    return structuredClone(this.state);
  }

  public getActiveCapabilities(): StorageCapabilityContract {
    const found = this.state.storageCapabilities.find(
      (c) => c.provider === this.state.activeStorageProvider
    );
    return (
      found || {
        provider: 'firebase',
        displayName: 'Firebase (Firestore + RTDB + Auth)',
        supportsAcidTransactions: true,
        supportsRowOrDocLocking: true,
        supportsUniqueConstraints: true,
        supportsConcurrentProductionAllocation: true,
        supportsReversibleMigrations: true,
        supportsAtomicRevisionPublishing: true,
        connectionStatus: 'STANDBY_ADAPTER',
        activeReplicaSetOrPool: 'firebase-spark-client-sdk',
        schemaVersion: '20261222_005',
      }
    );
  }

  public getAppliedMigrations(): DatabaseMigrationDefinition[] {
    return [...this.appliedMigrations];
  }

  public async executeTransaction<T>(
    operationName: string,
    requirements: RequiredTransactionCapabilities,
    mutator: (draftState: PlatformStateSnapshot) => T | Promise<T>
  ): Promise<{ result: T; state: PlatformStateSnapshot }> {
    let releaseLock!: () => void;
    const nextLock = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    const previousLock = this.lockPromise;
    this.lockPromise = previousLock.then(() => nextLock);
    await previousLock;

    try {
      const capabilities = this.getActiveCapabilities();

      if (requirements.requireAcidTransactions && !capabilities.supportsAcidTransactions) {
        throw new DomainRuleError(
          'UNSAFE_STORAGE_ADAPTER',
          `Transaction '${operationName}' refused: Active adapter '${capabilities.displayName}' does not support ACID transactions.`,
          409
        );
      }

      if (
        requirements.requireConcurrentAllocationSafety &&
        !capabilities.supportsConcurrentProductionAllocation
      ) {
        throw new DomainRuleError(
          'UNSAFE_STORAGE_ADAPTER',
          `Transaction '${operationName}' refused: Active adapter '${capabilities.displayName}' does not guarantee concurrent seat-allocation safety.`,
          409
        );
      }

      if (
        requirements.requireAtomicRevisionPublishing &&
        !capabilities.supportsAtomicRevisionPublishing
      ) {
        throw new DomainRuleError(
          'UNSAFE_STORAGE_ADAPTER',
          `Transaction '${operationName}' refused: Active adapter '${capabilities.displayName}' does not support atomic revision publishing.`,
          409
        );
      }

      const workingCopy: PlatformStateSnapshot = structuredClone(this.state);
      const result = await mutator(workingCopy);
      this.verifyDataIntegrityInvariants(workingCopy);

      this.state = workingCopy;
      if (this.isIsolatedLocalTestMode) {
        this.persistAtomically(this.state);
      }

      return {
        result,
        state: structuredClone(this.state),
      };
    } finally {
      releaseLock();
    }
  }

  private verifyDataIntegrityInvariants(snapshot: PlatformStateSnapshot): void {
    const occupiedSeatOwners = new Map<string, string>();
    for (const seat of snapshot.seats) {
      if (seat.status === 'OCCUPIED') {
        if (!seat.occupiedByStudentId) {
          throw new DomainRuleError(
            'REFERENTIAL_INTEGRITY_VIOLATION',
            `Seat ${seat.id} is marked OCCUPIED without an occupying student ID.`,
            500
          );
        }
        const existingSeatForStudent = occupiedSeatOwners.get(seat.occupiedByStudentId);
        if (existingSeatForStudent && existingSeatForStudent !== seat.id) {
          throw new DomainRuleError(
            'UNIQUE_CONSTRAINT_VIOLATION',
            `Student ${seat.occupiedByStudentId} cannot simultaneously occupy seats ${existingSeatForStudent} and ${seat.id}.`,
            409
          );
        }
        occupiedSeatOwners.set(seat.occupiedByStudentId, seat.id);
      }
    }
  }

  public async resetToBaselineSeed(): Promise<PlatformStateSnapshot> {
    const initial = createCleanSystemConfigurationState();
    this.state = initial;
    if (this.isIsolatedLocalTestMode) {
      this.persistAtomically(this.state);
    }
    return structuredClone(this.state);
  }
}
