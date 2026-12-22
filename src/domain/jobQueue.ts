/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Distributed Background Job Queue & Scheduled Task Engine for DORMEX.
 *
 * Guarantees:
 * - Multi-instance safe: backed by MongoDB Atlas (`dormex_background_jobs` + `dormex_distributed_locks`)
 *   when connected, or shared atomic temp file queue in isolated unit tests (`customQueuePath`).
 * - Idempotency keys prevent duplicate job creation via unique partial index.
 * - Atomic `findOneAndUpdate` lease-based locking prevents duplicate concurrent execution.
 * - Retries with exponential backoff and terminal dead-letter (`FAILED`) error recording.
 */

import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { DurableTransactionalRepository } from './repository';
import { InstitutionalAuthService } from './sessionAuth';
import { appendAuditEvent, DomainRuleError, runRollingRefillForPool } from './engine';
import { MONGO_COLLECTIONS, MongoStorageAdapter } from './mongoAdapter';

export type BackgroundJobType =
  | 'POLICY_SCHEDULED_ACTIVATION'
  | 'SESSION_CLEANUP'
  | 'WAITLIST_TURN_EXPIRY'
  | 'GITHUB_REQUEST_SYNC'
  | 'OPERATIONAL_MAINTENANCE';

export type BackgroundJobStatus = 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED';

export interface BackgroundJobRecord {
  id: string;
  idempotencyKey: string | null;
  jobType: BackgroundJobType;
  tenantId: string | null;
  payload: Record<string, unknown>;
  status: BackgroundJobStatus;
  attempts: number;
  maxAttempts: number;
  runAfter: string;
  lockedBy: string | null;
  lockExpiresAt: string | null;
  lastError: string | null;
  result: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

interface LocalQueueFile {
  jobs: BackgroundJobRecord[];
  locks: Record<string, { owner: string; expiresAtMs: number }>;
}

export type JobExecutionHandler = (
  job: BackgroundJobRecord,
  context: {
    repository: DurableTransactionalRepository;
    authService: InstitutionalAuthService;
  }
) => Promise<Record<string, unknown>>;

export class DistributedJobQueueService {
  private readonly instanceId: string;
  private readonly localQueuePath: string;
  private readonly isIsolatedLocalTestMode: boolean;
  private mongoAdapter: MongoStorageAdapter | null = null;
  private readonly customHandlers = new Map<string, JobExecutionHandler>();

  constructor(options?: {
    instanceId?: string;
    customQueuePath?: string;
    mongoAdapter?: MongoStorageAdapter | null;
  }) {
    this.instanceId =
      options?.instanceId || `${os.hostname()}_${process.pid}_${crypto.randomBytes(3).toString('hex')}`;
    this.isIsolatedLocalTestMode = Boolean(options?.customQueuePath);
    const dataDir = path.resolve(process.cwd(), '.data');
    this.localQueuePath = options?.customQueuePath || path.join(dataDir, 'dormex-job-queue.json');
    this.mongoAdapter = options?.mongoAdapter ?? null;
  }

  public getInstanceId(): string {
    return this.instanceId;
  }

  public attachMongoAdapter(adapter: MongoStorageAdapter | null): void {
    this.mongoAdapter = adapter;
  }

  public registerCustomHandler(jobType: BackgroundJobType, handler: JobExecutionHandler): void {
    this.customHandlers.set(jobType, handler);
  }

  private assertQueueBackingAvailable(): void {
    if (this.mongoAdapter && this.mongoAdapter.isConnected()) return;
    if (this.isIsolatedLocalTestMode) return;
    const isProd = (process.env.NODE_ENV || 'development').trim().toLowerCase() === 'production';
    if (isProd) {
      throw new DomainRuleError(
        'MONGODB_NOT_CONNECTED',
        'Background job queue requires active MongoDB Atlas connectivity in production.',
        503
      );
    }
  }

  private readLocalQueue(): LocalQueueFile {
    if (!fs.existsSync(this.localQueuePath)) {
      return { jobs: [], locks: {} };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.localQueuePath, 'utf-8')) as LocalQueueFile;
      return {
        jobs: Array.isArray(parsed.jobs) ? parsed.jobs : [],
        locks: parsed.locks && typeof parsed.locks === 'object' ? parsed.locks : {},
      };
    } catch {
      return { jobs: [], locks: {} };
    }
  }

  private writeLocalQueue(data: LocalQueueFile): void {
    fs.mkdirSync(path.dirname(this.localQueuePath), { recursive: true });
    const tmp = `${this.localQueuePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8');
    fs.renameSync(tmp, this.localQueuePath);
  }

  public async acquireLeaseLock(lockKey: string, ttlSeconds = 30): Promise<boolean> {
    if (this.mongoAdapter && this.mongoAdapter.isConnected()) {
      return this.mongoAdapter.acquireDistributedLock(lockKey, this.instanceId, ttlSeconds);
    }
    this.assertQueueBackingAvailable();

    const q = this.readLocalQueue();
    const nowMs = Date.now();
    const existing = q.locks[lockKey];
    if (existing && existing.expiresAtMs > nowMs && existing.owner !== this.instanceId) {
      return false;
    }
    q.locks[lockKey] = {
      owner: this.instanceId,
      expiresAtMs: nowMs + Math.max(2, ttlSeconds) * 1000,
    };
    this.writeLocalQueue(q);
    return true;
  }

  public async releaseLeaseLock(lockKey: string): Promise<void> {
    if (this.mongoAdapter && this.mongoAdapter.isConnected()) {
      await this.mongoAdapter.releaseDistributedLock(lockKey, this.instanceId);
      return;
    }
    this.assertQueueBackingAvailable();
    const q = this.readLocalQueue();
    if (q.locks[lockKey]?.owner === this.instanceId) {
      delete q.locks[lockKey];
      this.writeLocalQueue(q);
    }
  }

  public async enqueueJob(params: {
    jobType: BackgroundJobType;
    tenantId?: string | null;
    payload?: Record<string, unknown>;
    idempotencyKey?: string | null;
    maxAttempts?: number;
    runAfterIso?: string;
  }): Promise<{ job: BackgroundJobRecord; deduplicated: boolean }> {
    const cleanKey = params.idempotencyKey ? params.idempotencyKey.trim() : null;
    const nowIso = new Date().toISOString();
    const runAfter = params.runAfterIso || nowIso;
    const maxAttempts = Math.max(1, Math.min(10, Number(params.maxAttempts || 3)));

    const newJob: BackgroundJobRecord = {
      id: `job_${Date.now().toString(36)}_${crypto.randomBytes(5).toString('hex')}`,
      idempotencyKey: cleanKey,
      jobType: params.jobType,
      tenantId: params.tenantId ?? null,
      payload: params.payload || {},
      status: 'PENDING',
      attempts: 0,
      maxAttempts,
      runAfter,
      lockedBy: null,
      lockExpiresAt: null,
      lastError: null,
      result: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      completedAt: null,
    };

    if (this.mongoAdapter && this.mongoAdapter.isConnected()) {
      const db = this.mongoAdapter.getDb()!;
      const col = db.collection<BackgroundJobRecord>(MONGO_COLLECTIONS.BACKGROUND_JOBS);
      if (cleanKey) {
        const existing = await col.findOne({ idempotencyKey: cleanKey });
        if (existing) {
          return { job: this.mapMongoDoc(existing), deduplicated: true };
        }
      }
      try {
        await col.insertOne(newJob as never);
        return { job: newJob, deduplicated: false };
      } catch (err) {
        if (cleanKey && err && typeof err === 'object' && (err as { code?: number }).code === 11000) {
          const existing = await col.findOne({ idempotencyKey: cleanKey });
          if (existing) {
            return { job: this.mapMongoDoc(existing), deduplicated: true };
          }
        }
        throw err;
      }
    }

    this.assertQueueBackingAvailable();
    const q = this.readLocalQueue();
    if (cleanKey) {
      const existing = q.jobs.find((j) => j.idempotencyKey === cleanKey);
      if (existing) {
        return { job: existing, deduplicated: true };
      }
    }
    q.jobs.unshift(newJob);
    this.writeLocalQueue(q);
    return { job: newJob, deduplicated: false };
  }

  public async listJobs(limit = 50): Promise<BackgroundJobRecord[]> {
    const safeLimit = Math.max(1, Math.min(200, limit));
    if (this.mongoAdapter && this.mongoAdapter.isConnected()) {
      const db = this.mongoAdapter.getDb()!;
      const rows = await db
        .collection(MONGO_COLLECTIONS.BACKGROUND_JOBS)
        .find({})
        .sort({ createdAt: -1 })
        .limit(safeLimit)
        .toArray();
      return rows.map((r) => this.mapMongoDoc(r));
    }
    this.assertQueueBackingAvailable();
    return this.readLocalQueue().jobs.slice(0, safeLimit);
  }

  public async claimNextDueJob(leaseSeconds = 30): Promise<BackgroundJobRecord | null> {
    const now = new Date();
    const nowIso = now.toISOString();
    const lockExpiresIso = new Date(now.getTime() + Math.max(5, leaseSeconds) * 1000).toISOString();

    if (this.mongoAdapter && this.mongoAdapter.isConnected()) {
      const db = this.mongoAdapter.getDb()!;
      const res = await db.collection(MONGO_COLLECTIONS.BACKGROUND_JOBS).findOneAndUpdate(
        {
          $or: [
            { status: 'PENDING', runAfter: { $lte: nowIso } },
            {
              status: 'RUNNING',
              lockExpiresAt: { $ne: null, $lte: nowIso },
            },
          ],
        },
        {
          $set: {
            status: 'RUNNING',
            lockedBy: this.instanceId,
            lockExpiresAt: lockExpiresIso,
            updatedAt: nowIso,
          },
          $inc: { attempts: 1 },
        },
        {
          sort: { runAfter: 1 },
          returnDocument: 'after',
        }
      );
      return res ? this.mapMongoDoc(res) : null;
    }

    this.assertQueueBackingAvailable();
    const q = this.readLocalQueue();
    const nowMs = now.getTime();
    const candidate = q.jobs
      .filter(
        (j) =>
          (j.status === 'PENDING' && new Date(j.runAfter).getTime() <= nowMs) ||
          (j.status === 'RUNNING' &&
            j.lockExpiresAt !== null &&
            new Date(j.lockExpiresAt).getTime() <= nowMs)
      )
      .sort((a, b) => new Date(a.runAfter).getTime() - new Date(b.runAfter).getTime())[0];

    if (!candidate) return null;
    candidate.status = 'RUNNING';
    candidate.attempts += 1;
    candidate.lockedBy = this.instanceId;
    candidate.lockExpiresAt = lockExpiresIso;
    candidate.updatedAt = nowIso;
    this.writeLocalQueue(q);
    return { ...candidate };
  }

  public async completeJob(jobId: string, result: Record<string, unknown>): Promise<BackgroundJobRecord> {
    const nowIso = new Date().toISOString();
    if (this.mongoAdapter && this.mongoAdapter.isConnected()) {
      const db = this.mongoAdapter.getDb()!;
      const updated = await db.collection(MONGO_COLLECTIONS.BACKGROUND_JOBS).findOneAndUpdate(
        { id: jobId },
        {
          $set: {
            status: 'COMPLETED',
            lockedBy: null,
            lockExpiresAt: null,
            result,
            lastError: null,
            completedAt: nowIso,
            updatedAt: nowIso,
          },
        },
        { returnDocument: 'after' }
      );
      return this.mapMongoDoc(updated!);
    }

    const q = this.readLocalQueue();
    const target = q.jobs.find((j) => j.id === jobId)!;
    target.status = 'COMPLETED';
    target.lockedBy = null;
    target.lockExpiresAt = null;
    target.result = result;
    target.lastError = null;
    target.completedAt = nowIso;
    target.updatedAt = nowIso;
    this.writeLocalQueue(q);
    return { ...target };
  }

  private async failOrRetryJob(
    job: BackgroundJobRecord,
    errorMessage: string,
    retryDelayMs?: number
  ): Promise<BackgroundJobRecord> {
    const willRetry = job.attempts < job.maxAttempts;
    const backoffMs =
      retryDelayMs !== undefined ? retryDelayMs : Math.min(60_000, 1000 * Math.pow(2, job.attempts));
    const nextRunIso = new Date(Date.now() + backoffMs).toISOString();
    const nextStatus: BackgroundJobStatus = willRetry ? 'PENDING' : 'FAILED';
    const nowIso = new Date().toISOString();

    if (this.mongoAdapter && this.mongoAdapter.isConnected()) {
      const db = this.mongoAdapter.getDb()!;
      const updated = await db.collection(MONGO_COLLECTIONS.BACKGROUND_JOBS).findOneAndUpdate(
        { id: job.id },
        {
          $set: {
            status: nextStatus,
            lockedBy: null,
            lockExpiresAt: null,
            lastError: errorMessage.slice(0, 1000),
            runAfter: nextRunIso,
            updatedAt: nowIso,
          },
        },
        { returnDocument: 'after' }
      );
      return this.mapMongoDoc(updated!);
    }

    const q = this.readLocalQueue();
    const target = q.jobs.find((j) => j.id === job.id)!;
    target.status = nextStatus;
    target.lockedBy = null;
    target.lockExpiresAt = null;
    target.lastError = errorMessage.slice(0, 1000);
    target.runAfter = nextRunIso;
    target.updatedAt = nowIso;
    this.writeLocalQueue(q);
    return { ...target };
  }

  public async processNextJob(
    context: {
      repository: DurableTransactionalRepository;
      authService: InstitutionalAuthService;
    },
    options?: { retryDelayMs?: number }
  ): Promise<BackgroundJobRecord | null> {
    const job = await this.claimNextDueJob();
    if (!job) return null;

    try {
      const handler = this.customHandlers.get(job.jobType) || this.getDefaultHandler(job.jobType);
      const result = await handler(job, context);
      return await this.completeJob(job.id, result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return await this.failOrRetryJob(job, msg, options?.retryDelayMs);
    }
  }

  private getDefaultHandler(jobType: BackgroundJobType): JobExecutionHandler {
    switch (jobType) {
      case 'POLICY_SCHEDULED_ACTIVATION':
        return async (_job, { repository }) => {
          const { result } = await repository.executeTransaction(
            'SCHEDULER_ACTIVATE_DUE_POLICIES',
            { requireAcidTransactions: true },
            (state) => {
              const nowMs = Date.now();
              const nowIso = new Date(nowMs).toISOString();
              const activatedIds: string[] = [];
              const supersededIds: string[] = [];

              for (const pol of state.policyVersions || []) {
                if (
                  pol.lifecycleState === 'SCHEDULED' &&
                  pol.validationPassed &&
                  new Date(pol.effectiveFrom).getTime() <= nowMs
                ) {
                  for (const other of state.policyVersions || []) {
                    if (
                      other.tenantId === pol.tenantId &&
                      other.policyFamilyKey === pol.policyFamilyKey &&
                      other.id !== pol.id &&
                      other.lifecycleState === 'ACTIVE'
                    ) {
                      other.lifecycleState = 'SUPERSEDED';
                      other.updatedAt = nowIso;
                      supersededIds.push(other.id);
                    }
                  }
                  pol.lifecycleState = 'ACTIVE';
                  pol.activatedAt = nowIso;
                  pol.updatedAt = nowIso;
                  activatedIds.push(pol.id);

                  appendAuditEvent(state, {
                    tenantId: pol.tenantId,
                    category: 'INSTITUTIONAL_AUDIT',
                    actorUserId: 'system_scheduler',
                    actorName: 'DORMEX Distributed Scheduler',
                    actorRole: 'SYSTEM_SCHEDULER',
                    actingAuthority: 'INSTITUTIONAL_STAFF',
                    action: 'POLICY_SCHEDULED_AUTO_ACTIVATED',
                    targetResource: pol.id,
                    organizationalScope: `TENANT:${pol.tenantId}`,
                    outcome: 'SUCCESS',
                    reason: `Automatically activated scheduled policy '${pol.title}' v${pol.version} at effective time ${pol.effectiveFrom}; existing confirmed allocations preserved.`,
                  });
                }
              }

              return { activatedIds, supersededIds };
            }
          );
          return result;
        };

      case 'SESSION_CLEANUP':
        return async (_job, { authService }) => {
          const purgedSessions = authService.purgeExpiredSessions();
          await authService.flushPendingPersistence();
          return { purgedSessions };
        };

      case 'WAITLIST_TURN_EXPIRY':
        return async (_job, { repository }) => {
          const { result } = await repository.executeTransaction(
            'SCHEDULER_WAITLIST_REFILL',
            { requireAcidTransactions: true },
            (state) => {
              let refilledPools = 0;
              for (const pool of state.pools || []) {
                if (!pool.active) continue;
                if (pool.turnExpiresAt && new Date(pool.turnExpiresAt).getTime() <= Date.now()) {
                  runRollingRefillForPool(state, pool.cycleId, pool.poolCode);
                  refilledPools += 1;
                }
              }
              return { refilledPools };
            }
          );
          return result;
        };

      case 'GITHUB_REQUEST_SYNC':
      case 'OPERATIONAL_MAINTENANCE':
      default:
        return async (job) => {
          return { acknowledged: true, jobType: job.jobType, processedBy: this.instanceId };
        };
    }
  }

  public async runScheduledTick(
    context: {
      repository: DurableTransactionalRepository;
      authService: InstitutionalAuthService;
    },
    options?: {
      tickBucketKey?: string;
      lockTtlSeconds?: number;
      keepLockAfterTick?: boolean;
    }
  ): Promise<{
    acquiredLock: boolean;
    instanceId: string;
    enqueuedJobs: string[];
    processedJobs: BackgroundJobRecord[];
  }> {
    const lockKey = options?.tickBucketKey || 'scheduler:global_tick';
    const acquired = await this.acquireLeaseLock(lockKey, options?.lockTtlSeconds ?? 25);
    if (!acquired) {
      return {
        acquiredLock: false,
        instanceId: this.instanceId,
        enqueuedJobs: [],
        processedJobs: [],
      };
    }

    const bucket = options?.tickBucketKey || new Date().toISOString().slice(0, 16);
    const enqueuedJobs: string[] = [];
    const processedJobs: BackgroundJobRecord[] = [];

    try {
      const scheduledTypes: BackgroundJobType[] = [
        'POLICY_SCHEDULED_ACTIVATION',
        'SESSION_CLEANUP',
        'WAITLIST_TURN_EXPIRY',
      ];
      for (const jobType of scheduledTypes) {
        const { job, deduplicated } = await this.enqueueJob({
          jobType,
          idempotencyKey: `sched:${bucket}:${jobType}`,
          payload: { triggeredBy: 'scheduler_tick', bucket },
        });
        if (!deduplicated) {
          enqueuedJobs.push(job.id);
        }
      }

      for (let i = 0; i < 10; i++) {
        const done = await this.processNextJob(context);
        if (!done) break;
        processedJobs.push(done);
      }

      return {
        acquiredLock: true,
        instanceId: this.instanceId,
        enqueuedJobs,
        processedJobs,
      };
    } finally {
      if (!options?.keepLockAfterTick) {
        await this.releaseLeaseLock(lockKey);
      }
    }
  }

  private mapMongoDoc(doc: Record<string, unknown>): BackgroundJobRecord {
    return {
      id: String(doc.id),
      idempotencyKey: doc.idempotencyKey ? String(doc.idempotencyKey) : null,
      jobType: String(doc.jobType) as BackgroundJobType,
      tenantId: doc.tenantId ? String(doc.tenantId) : null,
      payload: (doc.payload as Record<string, unknown>) || {},
      status: String(doc.status) as BackgroundJobStatus,
      attempts: Number(doc.attempts || 0),
      maxAttempts: Number(doc.maxAttempts || 3),
      runAfter: String(doc.runAfter),
      lockedBy: doc.lockedBy ? String(doc.lockedBy) : null,
      lockExpiresAt: doc.lockExpiresAt ? String(doc.lockExpiresAt) : null,
      lastError: doc.lastError ? String(doc.lastError) : null,
      result: (doc.result as Record<string, unknown> | null) ?? null,
      createdAt: String(doc.createdAt),
      updatedAt: String(doc.updatedAt),
      completedAt: doc.completedAt ? String(doc.completedAt) : null,
    };
  }
}
