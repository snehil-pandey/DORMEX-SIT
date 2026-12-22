/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Modular Persistence & Repository Adapter Layer for DORMEX Platform.
 * Uses MongoDB Atlas (`MongoStorageAdapter`) as the sole authoritative operational database
 * with ACID replica-set transactions, schema validation, optimistic locking, and versioned
 * reversible migrations. Supports isolated file paths solely for unit test harnesses.
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { PlatformStateSnapshot, StorageCapabilityContract, StorageProviderType } from './types';
import { buildRuntimeStorageCapabilities, createCleanSystemConfigurationState } from './seed';
import { DomainRuleError } from './engine';
import {
  MONGO_MIGRATIONS,
  MongoConnectionDiagnostics,
  MongoStorageAdapter,
} from './mongoAdapter';

export interface DatabaseMigrationDefinition {
  version: string;
  description: string;
  provider: StorageProviderType | 'ALL';
  upSqlOrScript: string;
  downSqlOrScript: string;
  reversible: boolean;
  appliedAt?: string;
}

export const CANONICAL_MIGRATIONS: DatabaseMigrationDefinition[] = MONGO_MIGRATIONS.map((m) => ({
  version: m.version,
  description: m.description,
  provider: 'mongodb',
  upSqlOrScript: `MongoDB migration ${m.version}: ${m.description}`,
  downSqlOrScript: `MongoDB rollback ${m.version}`,
  reversible: !m.destructiveDown,
}));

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
  mongoTestDbName?: string;
  mongoUri?: string;
}

export class DurableTransactionalRepository implements PlatformRepository {
  private readonly storageFilePath: string;
  private readonly isIsolatedLocalTestMode: boolean;
  private readonly mongoAdapter: MongoStorageAdapter | null;
  private state: PlatformStateSnapshot;
  private appliedMigrations: DatabaseMigrationDefinition[];
  private lockPromise: Promise<void> = Promise.resolve();
  private lastDiskMtimeMs = 0;

  constructor(customStoragePathOrOptions?: string | RepositoryOptions) {
    const opts: RepositoryOptions =
      typeof customStoragePathOrOptions === 'string'
        ? { customStoragePath: customStoragePathOrOptions }
        : customStoragePathOrOptions || {};

    this.isIsolatedLocalTestMode = Boolean(opts.customStoragePath && !opts.mongoTestDbName);
    if (opts.customStoragePath) {
      const dir = path.dirname(opts.customStoragePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      this.storageFilePath = opts.customStoragePath;
      this.mongoAdapter = opts.mongoTestDbName
        ? new MongoStorageAdapter({ testDbName: opts.mongoTestDbName, connectionUri: opts.mongoUri })
        : null;
    } else {
      const dataDir = path.resolve(process.cwd(), '.data');
      this.storageFilePath = path.join(dataDir, 'dormex-local-fallback.json');
      this.mongoAdapter = new MongoStorageAdapter({
        testDbName: opts.mongoTestDbName,
        connectionUri: opts.mongoUri,
      });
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

  public getMongoAdapter(): MongoStorageAdapter | null {
    return this.mongoAdapter;
  }

  /**
   * Initializes authoritative MongoDB Atlas connectivity and runs versioned collection/index migrations.
   * In production, fails startup immediately if MongoDB Atlas is not connected.
   * Never uses local disk JSON files as operational storage when MongoDB is active.
   */
  public async initializePersistence(): Promise<MongoConnectionDiagnostics> {
    if (!this.mongoAdapter) {
      return {
        configured: false,
        connected: false,
        reusedPooledClient: false,
        databaseNameRedacted: null,
        appliedMigrations: [],
        lastError: 'Isolated custom storage path mode (MongoDB bypassed for unit test harness).',
      };
    }

    const autoMigrateDisabled =
      (process.env.AUTO_MIGRATE_ON_STARTUP || '').trim().toLowerCase() === 'false';
    const diag = await this.mongoAdapter.connectAndMigrate({ runMigrations: !autoMigrateDisabled });
    this.state.storageCapabilities = buildRuntimeStorageCapabilities({
      mongoConnected: diag.connected,
      mongoDbName: diag.databaseNameRedacted,
      mongoError: diag.lastError,
      reusedPooledClient: diag.reusedPooledClient,
    });

    const isDeployed =
      (process.env.NODE_ENV || 'development').trim().toLowerCase() === 'production' ||
      (process.env.APP_ENV || '').trim().toLowerCase() === 'staging';
    if (isDeployed && !diag.connected) {
      throw new Error(
        `DORMEX startup halted: Authoritative MongoDB Atlas connection failed (${diag.lastError || 'MONGODB_URI missing or unreachable'}). Refusing to fall back to ephemeral instance filesystem.`
      );
    }

    if (diag.connected) {
      const appliedByVersion = new Map(diag.appliedMigrations.map((a) => [a.version, a]));
      this.appliedMigrations = (
        autoMigrateDisabled
          ? MONGO_MIGRATIONS.filter((mm) => appliedByVersion.has(mm.version))
          : MONGO_MIGRATIONS
      ).map((mm) => ({
        version: mm.version,
        description: mm.description,
        provider: 'mongodb' as const,
        upSqlOrScript: `MongoDB migration ${mm.version}`,
        downSqlOrScript: `MongoDB rollback ${mm.version}`,
        reversible: !mm.destructiveDown,
        appliedAt: appliedByVersion.get(mm.version)?.appliedAt || new Date().toISOString(),
      }));

      const existingMongoSnapshot = await this.mongoAdapter.loadNormalizedSnapshot();
      if (existingMongoSnapshot && existingMongoSnapshot.dataOrigin === 'AUTHORITATIVE_RUNTIME') {
        this.hydrateSnapshotDefaults(existingMongoSnapshot);
        existingMongoSnapshot.activeStorageProvider = 'mongodb';
        existingMongoSnapshot.storageCapabilities = this.state.storageCapabilities;
        this.state = existingMongoSnapshot;
      } else {
        this.state.activeStorageProvider = 'mongodb';
        await this.mongoAdapter.commitNormalizedSnapshot(this.state);
      }
    }

    return diag;
  }

  public getMongoDiagnostics(): MongoConnectionDiagnostics {
    if (!this.mongoAdapter) {
      return {
        configured: false,
        connected: false,
        reusedPooledClient: false,
        databaseNameRedacted: null,
        appliedMigrations: [],
        lastError: 'Isolated local test repository mode.',
      };
    }
    return this.mongoAdapter.getDiagnostics();
  }

  public async close(): Promise<void> {
    if (this.mongoAdapter) {
      await this.mongoAdapter.close();
    }
  }

  public getStoragePath(): string {
    return this.mongoAdapter?.isConnected()
      ? `mongodb://${this.mongoAdapter.getDiagnostics().databaseNameRedacted || 'atlas_configured_db'}`
      : this.storageFilePath;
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
    if (this.mongoAdapter && this.mongoAdapter.isConnected()) {
      const latest = await this.mongoAdapter.loadNormalizedSnapshot();
      if (latest && latest.dataOrigin === 'AUTHORITATIVE_RUNTIME') {
        this.hydrateSnapshotDefaults(latest);
        latest.activeStorageProvider = 'mongodb';
        latest.storageCapabilities = this.state.storageCapabilities;
        this.state = latest;
      }
      return;
    }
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
        provider: 'mongodb',
        displayName: 'MongoDB Atlas Authoritative Document Engine',
        supportsAcidTransactions: true,
        supportsRowOrDocLocking: true,
        supportsUniqueConstraints: true,
        supportsConcurrentProductionAllocation: true,
        supportsReversibleMigrations: true,
        supportsAtomicRevisionPublishing: true,
        connectionStatus: this.mongoAdapter?.isConnected() ? 'CONNECTED' : 'STANDBY_ADAPTER',
        activeReplicaSetOrPool: 'atlas-replica-set',
        schemaVersion: '20261207_008',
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

      // Refresh latest state from MongoDB Atlas before executing mutation if connected
      if (this.mongoAdapter && this.mongoAdapter.isConnected()) {
        const fresh = await this.mongoAdapter.loadNormalizedSnapshot();
        if (fresh && fresh.dataOrigin === 'AUTHORITATIVE_RUNTIME') {
          this.hydrateSnapshotDefaults(fresh);
          fresh.activeStorageProvider = 'mongodb';
          fresh.storageCapabilities = this.state.storageCapabilities;
          this.state = fresh;
        }
      }

      const workingCopy: PlatformStateSnapshot = structuredClone(this.state);
      const result = await mutator(workingCopy);
      this.verifyDataIntegrityInvariants(workingCopy);

      if (this.mongoAdapter && this.mongoAdapter.isConnected()) {
        await this.mongoAdapter.commitNormalizedSnapshot(workingCopy);
      } else if (
        (process.env.NODE_ENV || 'development').trim().toLowerCase() === 'production' ||
        (process.env.APP_ENV || '').trim().toLowerCase() === 'staging'
      ) {
        throw new DomainRuleError(
          'MONGODB_NOT_CONNECTED',
          'Cannot commit mutation in deployed staging/production without an active MongoDB Atlas connection.',
          503
        );
      }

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
    if (this.mongoAdapter && this.mongoAdapter.isConnected()) {
      initial.activeStorageProvider = 'mongodb';
      initial.storageCapabilities = this.state.storageCapabilities;
      await this.mongoAdapter.commitNormalizedSnapshot(initial);
    }
    this.state = initial;
    if (this.isIsolatedLocalTestMode) {
      this.persistAtomically(this.state);
    }
    return structuredClone(this.state);
  }
}
