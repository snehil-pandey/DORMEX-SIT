/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Platform Operations Center Panel (/dev)
 * Real-time read-only diagnostics + authorized failed-job safe retry.
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Database,
  HardDrive,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';

interface OperationsCenterPanelProps {
  csrfToken: string;
  onNavigate: (path: string) => void;
  onNotify: (type: 'ok' | 'err', text: string) => void;
}

export const OperationsCenterPanel: React.FC<OperationsCenterPanelProps> = ({
  csrfToken,
  onNavigate,
  onNotify,
}) => {
  const [loading, setLoading] = useState(true);
  const [ops, setOps] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [stateFilter, setStateFilter] = useState<string>('ALL');
  const [retryingJobId, setRetryingJobId] = useState<string | null>(null);

  const loadOperations = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/v1/developer/control-plane/operations', {
        credentials: 'include',
      });
      const raw = await res.text();
      let data: any = null;
      try {
        data = raw ? JSON.parse(raw) : null;
      } catch {
        data = null;
      }
      if (!res.ok || !data?.ok) {
        throw new Error(
          data?.error?.message ||
            `Failed to load platform operations snapshot (HTTP ${res.status}).`
        );
      }
      setOps(data.operations);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOperations();
  }, [loadOperations]);

  const handleRetryJob = async (jobId: string) => {
    setRetryingJobId(jobId);
    try {
      const res = await fetch(`/api/v1/developer/control-plane/jobs/${encodeURIComponent(jobId)}/retry`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrfToken,
        },
        credentials: 'include',
        body: JSON.stringify({ reason: 'Platform operator safe retry from Operations Center.' }),
      });
      const raw = await res.text();
      let data: any = null;
      try {
        data = raw ? JSON.parse(raw) : null;
      } catch {
        data = null;
      }
      if (!res.ok || !data?.ok) {
        onNotify('err', data?.error?.message || `Failed to retry background job (HTTP ${res.status}).`);
      } else {
        onNotify('ok', `Background job re-enqueued (${data.retriedJob?.id || jobId}).`);
        await loadOperations();
      }
    } catch (err) {
      onNotify('err', (err as Error).message);
    } finally {
      setRetryingJobId(null);
    }
  };

  if (loading && !ops) {
    return (
      <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-6 text-xs font-mono text-slate-500">
        Loading live platform operations diagnostics...
      </div>
    );
  }

  if (error) {
    return (
      <div className="border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 p-5 text-xs text-rose-800 dark:text-rose-200 flex items-center justify-between gap-4">
        <span>{error}</span>
        <button
          type="button"
          onClick={() => void loadOperations()}
          className="px-3 py-1.5 border border-rose-400 bg-white dark:bg-slate-900 font-mono text-[11px] cursor-pointer"
        >
          Retry
        </button>
      </div>
    );
  }

  const stats = ops?.stats || {};
  const db = ops?.database || {};
  const storage = ops?.storageHealth || {};
  const institutions: any[] = ops?.institutions || [];
  const jobs: any[] = ops?.jobs || [];
  const alerts: any[] = ops?.securityAlerts || [];

  const filteredInstitutions = institutions.filter((inst) => {
    const matchesSearch =
      !search.trim() ||
      String(inst.institutionName || '').toLowerCase().includes(search.trim().toLowerCase()) ||
      String(inst.slug || '').toLowerCase().includes(search.trim().toLowerCase());
    const matchesState = stateFilter === 'ALL' || inst.lifecycleState === stateFilter;
    return matchesSearch && matchesState;
  });

  return (
    <div className="space-y-6">
      {/* Header & Live Refresh */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-lg font-bold text-slate-950 dark:text-white">
            Platform Operations Center
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Live multi-institution runtime health, migration state, readiness scores, background jobs, and security telemetry.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadOperations()}
          disabled={loading}
          className="px-3 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono flex items-center gap-1.5 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Sync Live Telemetry</span>
        </button>
      </div>

      {/* Primary KPI Strip */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 divide-y md:divide-y-0 md:divide-x divide-slate-200 dark:divide-slate-800">
        <div className="p-4">
          <div className="font-mono text-[10px] uppercase text-slate-500">Active / Total Tenants</div>
          <div className="font-mono text-xl font-bold tabular-nums mt-1">
            {stats.activeInstitutions ?? 0} / {stats.totalInstitutions ?? 0}
          </div>
        </div>
        <div className="p-4">
          <div className="font-mono text-[10px] uppercase text-slate-500">Pending Approvals</div>
          <div className="font-mono text-xl font-bold tabular-nums mt-1 text-blue-700 dark:text-blue-400">
            {stats.pendingApprovals ?? 0}
          </div>
        </div>
        <div className="p-4">
          <div className="font-mono text-[10px] uppercase text-slate-500">Suspended / Drafts</div>
          <div className="font-mono text-xl font-bold tabular-nums mt-1">
            {stats.suspendedInstitutions ?? 0} / {stats.draftOrReviewInstitutions ?? 0}
          </div>
        </div>
        <div className="p-4">
          <div className="font-mono text-[10px] uppercase text-slate-500">Provisioning Runs</div>
          <div className="font-mono text-xl font-bold tabular-nums mt-1">
            {stats.completedProvisioningRuns ?? 0} OK · {stats.failedProvisioningRuns ?? 0} ERR
          </div>
        </div>
        <div className="p-4">
          <div className="font-mono text-[10px] uppercase text-slate-500">Canonical Roles</div>
          <div className="font-mono text-xl font-bold tabular-nums mt-1">
            {stats.canonicalGlobalRolesCount ?? 0} / {stats.persistedRolesCount ?? 0}
          </div>
        </div>
        <div className="p-4">
          <div className="font-mono text-[10px] uppercase text-slate-500">Active Support Grants</div>
          <div className="font-mono text-xl font-bold tabular-nums mt-1">
            {stats.activeSupportGrants ?? 0}
          </div>
        </div>
      </div>

      {/* Infrastructure & Audit Immutability Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-4 text-xs">
          <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2.5">
            <div className="flex items-center gap-2 font-mono font-bold uppercase text-slate-900 dark:text-white">
              <Database className="w-4 h-4 text-blue-700" />
              <span>Firebase Firestore &amp; Schema Migrations</span>
            </div>
            <span className="font-mono text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
              {db.firebaseConnected ? 'CONNECTED' : db.firebaseConfigured ? 'CONFIGURED' : db.connectionStatus || 'LOCAL'}
            </span>
          </div>
          <dl className="grid grid-cols-2 gap-3 font-mono">
            <div>
              <dt className="text-[10px] text-slate-500 uppercase">Schema Version</dt>
              <dd className="font-semibold mt-0.5">{db.schemaVersion || '—'}</dd>
            </div>
            <div>
              <dt className="text-[10px] text-slate-500 uppercase">Migrations Applied</dt>
              <dd className="font-semibold mt-0.5 tabular-nums">{db.appliedMigrationsCount ?? 0}</dd>
            </div>
            <div>
              <dt className="text-[10px] text-slate-500 uppercase">Project ID (Redacted)</dt>
              <dd className="font-semibold mt-0.5">{db.projectIdRedacted || 'Local Store'}</dd>
            </div>
            <div>
              <dt className="text-[10px] text-slate-500 uppercase">Uptime / Sockets</dt>
              <dd className="font-semibold mt-0.5 tabular-nums">
                {ops?.uptimeSeconds ?? 0}s · {ops?.realtimeConnections ?? 0} ws
              </dd>
            </div>
          </dl>
          <div className="border-t border-slate-200 dark:border-slate-800 pt-3 max-h-40 overflow-y-auto space-y-1 font-mono text-[11px]">
            {(db.appliedMigrations || []).map((m: any) => (
              <div key={m.version} className="flex items-center justify-between gap-2 text-slate-600 dark:text-slate-400">
                <span className="truncate font-semibold text-slate-800 dark:text-slate-200">{m.version}</span>
                <span className="text-[10px] shrink-0">
                  {m.appliedAt ? new Date(m.appliedAt).toLocaleDateString() : 'APPLIED'}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 space-y-4 text-xs">
          <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2.5">
            <div className="flex items-center gap-2 font-mono font-bold uppercase text-slate-900 dark:text-white">
              <HardDrive className="w-4 h-4 text-blue-700" />
              <span>Storage, Backup &amp; Audit Immutability</span>
            </div>
            <span className="font-mono text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
              {storage.healthy ? 'HEALTHY' : 'DEGRADED'}
            </span>
          </div>
          <dl className="grid grid-cols-2 gap-3 font-mono">
            <div>
              <dt className="text-[10px] text-slate-500 uppercase">File Storage Engine</dt>
              <dd className="font-semibold mt-0.5">{storage.provider || '—'}</dd>
            </div>
            <div>
              <dt className="text-[10px] text-slate-500 uppercase">ACID Transactions</dt>
              <dd className="font-semibold mt-0.5">
                {storage.backupReadiness?.replicaSetTransactionsEnabled ? 'ACTIVE' : 'SINGLE_DOC'}
              </dd>
            </div>
            <div>
              <dt className="text-[10px] text-slate-500 uppercase">Audit Hash Chain</dt>
              <dd className="font-semibold mt-0.5">
                {storage.backupReadiness?.auditImmutabilityLayer?.cryptographicHashChainActive
                  ? 'SHA-256 VERIFIABLE'
                  : 'INACTIVE'}
              </dd>
            </div>
            <div>
              <dt className="text-[10px] text-slate-500 uppercase">Total Audit Events</dt>
              <dd className="font-semibold mt-0.5 tabular-nums">{stats.totalAuditEvents ?? 0}</dd>
            </div>
          </dl>
          <div className="p-3 border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
            <div className="font-mono font-bold uppercase text-[10px] text-slate-800 dark:text-slate-200 mb-1 flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-blue-700" />
              <span>Immutability Boundary Clarification</span>
            </div>
            {storage.backupReadiness?.auditImmutabilityLayer?.databasePrivilegeWriteOnceNote}
          </div>
        </div>
      </div>

      {/* Institutions Operational Readiness Matrix */}
      <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950">
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-sm font-bold">Institutions Operational Readiness</h2>
            <p className="text-[11px] text-slate-500">
              Live database state across all registered institutions.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search institution or slug..."
              aria-label="Search institution or slug"
              className="px-2.5 py-1.5 text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
            <select
              value={stateFilter}
              onChange={(e) => setStateFilter(e.target.value)}
              aria-label="Filter institutions by lifecycle state"
              className="px-2.5 py-1.5 text-xs font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            >
              <option value="ALL">ALL STATES</option>
              <option value="ACTIVE">ACTIVE</option>
              <option value="DRAFT">DRAFT</option>
              <option value="SUBMITTED">SUBMITTED</option>
              <option value="APPROVED">APPROVED</option>
              <option value="PROVISIONING">PROVISIONING</option>
              <option value="SUSPENDED">SUSPENDED</option>
              <option value="ARCHIVED">ARCHIVED</option>
            </select>
            <button
              type="button"
              onClick={() => onNavigate('/dev/institutions')}
              className="px-3 py-1.5 bg-slate-950 dark:bg-white text-white dark:text-slate-950 text-xs font-semibold cursor-pointer"
            >
              Manage Lifecycle →
            </button>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 font-mono text-[10px] uppercase text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Institution</th>
                <th className="px-4 py-2.5">Lifecycle</th>
                <th className="px-4 py-2.5">Readiness</th>
                <th className="px-4 py-2.5">Campuses / Units</th>
                <th className="px-4 py-2.5">Buildings / Users</th>
                <th className="px-4 py-2.5">Students</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {filteredInstitutions.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-slate-500 text-center">
                    No institutions match the current filter.
                  </td>
                </tr>
              ) : (
                filteredInstitutions.map((inst) => (
                  <tr key={inst.tenantId} className="hover:bg-slate-50/70 dark:hover:bg-slate-900/40">
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-950 dark:text-white">{inst.institutionName}</div>
                      <div className="font-mono text-[10px] text-slate-500">
                        /i/{inst.slug} · {inst.tenantId}
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px] font-semibold">
                      {inst.lifecycleState}
                    </td>
                    <td className="px-4 py-3 font-mono tabular-nums">
                      <span
                        className={
                          inst.readinessScorePercent >= 80
                            ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                            : 'text-amber-700 dark:text-amber-400 font-semibold'
                        }
                      >
                        {inst.readinessScorePercent}%
                      </span>
                    </td>
                    <td className="px-4 py-3 font-mono tabular-nums">
                      {inst.counts?.campuses ?? 0} / {inst.counts?.orgUnits ?? 0}
                    </td>
                    <td className="px-4 py-3 font-mono tabular-nums">
                      {inst.counts?.buildings ?? 0} / {inst.counts?.users ?? 0}
                    </td>
                    <td className="px-4 py-3 font-mono tabular-nums">{inst.counts?.students ?? 0}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Background Jobs & Security Alerts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <div className="flex items-center gap-2 font-mono text-xs font-bold uppercase">
              <Activity className="w-3.5 h-3.5 text-blue-700" />
              <span>Background Jobs ({jobs.length})</span>
            </div>
            <span className="font-mono text-[10px] text-slate-500">
              {stats.failedJobsCount ?? 0} failed
            </span>
          </div>
          <div className="divide-y divide-slate-200 dark:divide-slate-800 max-h-72 overflow-y-auto text-xs">
            {jobs.length === 0 ? (
              <div className="p-5 text-slate-500">No background jobs queued yet.</div>
            ) : (
              jobs.map((job) => (
                <div key={job.id} className="p-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-mono font-semibold truncate">{job.jobType}</div>
                    <div className="font-mono text-[10px] text-slate-500 truncate">
                      {job.id} · {job.tenantId} · attempts {job.attempts}/{job.maxAttempts}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="font-mono text-[10px] font-semibold">{job.status}</span>
                    {['FAILED', 'DEAD_LETTER'].includes(job.status) && (
                      <button
                        type="button"
                        disabled={retryingJobId === job.id}
                        onClick={() => void handleRetryJob(job.id)}
                        className="px-2 py-1 border border-slate-300 dark:border-slate-700 text-[10px] font-mono flex items-center gap-1 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>{retryingJobId === job.id ? 'Retrying...' : 'Retry'}</span>
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <div className="flex items-center gap-2 font-mono text-xs font-bold uppercase">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
              <span>Security Alerts &amp; Denials ({alerts.length})</span>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('/dev/audit')}
              className="font-mono text-[10px] text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
            >
              Audit Ledger →
            </button>
          </div>
          <div className="divide-y divide-slate-200 dark:divide-slate-800 max-h-72 overflow-y-auto text-xs">
            {alerts.length === 0 ? (
              <div className="p-5 text-slate-500">No security alerts recorded.</div>
            ) : (
              alerts.slice(0, 12).map((ev) => (
                <div key={ev.id} className="p-3 space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-semibold text-[11px]">{ev.action}</span>
                    <span className="font-mono text-[10px] text-slate-500">{ev.outcome}</span>
                  </div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-400">{ev.reason}</div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
