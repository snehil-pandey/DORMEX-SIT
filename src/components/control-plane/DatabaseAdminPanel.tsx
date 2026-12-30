/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * First-Class Database Administration Center (/dev/database).
 *
 * Connected strictly to `/api/v1/developer/control-plane/database/*` backed by
 * Firebase Firestore & transactional domain rules.
 * - Never fabricates Firestore metrics or PITR claims.
 * - Sensitive credential/session/token fields are redacted server-side.
 * - Protected ledgers reject direct modification (403 PROTECTED_LEDGER_IMMUTABLE).
 * - Snapshot restore requires explicit preview + "CONFIRM_RESTORE" + audit reason
 *   and automatically creates a pre-restore safeguard checkpoint.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArchiveRestore,
  CheckCircle2,
  Database,
  Download,
  Eye,
  FileSearch,
  HardDrive,
  Lock,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Terminal,
  Trash2,
  Upload,
} from 'lucide-react';
import { TenantBrandingConfig } from '../../domain/types';

interface DatabaseAdminPanelProps {
  csrfToken: string;
  institutions: TenantBrandingConfig[];
  onNotify: (type: 'ok' | 'err', text: string) => void;
}

async function parseDbJsonSafe(res: Response): Promise<Record<string, any> | null> {
  const ct = res.headers.get('content-type') || '';
  if (!ct.toLowerCase().includes('application/json')) return null;
  try {
    return (await res.json()) as Record<string, any>;
  } catch {
    return null;
  }
}

type DbSubTab = 'overview' | 'explorer' | 'query' | 'integrity' | 'transfer' | 'snapshots';

function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || Number.isNaN(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function parseJsonSafe(res: Response): Promise<any> {
  const raw = await res.text();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export const DatabaseAdminPanel: React.FC<DatabaseAdminPanelProps> = ({
  csrfToken,
  institutions,
  onNotify,
}) => {
  const [subTab, setSubTab] = useState<DbSubTab>('overview');
  const [loading, setLoading] = useState(true);
  const [overview, setOverview] = useState<any>(null);

  const onNotifyRef = useRef(onNotify);
  onNotifyRef.current = onNotify;

  // Collection Explorer State
  const [selectedCollection, setSelectedCollection] = useState<string>('tenants');
  const [filterTenantId, setFilterTenantId] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [sortBy, setSortBy] = useState<string>('');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState<number>(1);
  const [explorerData, setExplorerData] = useState<any>(null);
  const [loadingExplorer, setLoadingExplorer] = useState(false);

  // Document Inspector / Create / Edit / Delete Modal State
  const [inspectedDoc, setInspectedDoc] = useState<Record<string, unknown> | null>(null);
  const [docModalMode, setDocModalMode] = useState<'create' | 'edit' | null>(null);
  const [docEditTargetId, setDocEditTargetId] = useState<string>('');
  const [docJsonInput, setDocJsonInput] = useState<string>('{}');
  const [docReason, setDocReason] = useState<string>('');
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [deleteReason, setDeleteReason] = useState<string>('');

  // Query & Aggregate Workbench State
  const [queryCollection, setQueryCollection] = useState<string>('tenants');
  const [queryConditions, setQueryConditions] = useState<
    Array<{ field: string; operator: string; value: string }>
  >([{ field: 'lifecycleState', operator: 'eq', value: 'ACTIVE' }]);
  const [queryProjection, setQueryProjection] = useState<string>('');
  const [queryLimit, setQueryLimit] = useState<number>(25);
  const [queryResults, setQueryResults] = useState<any>(null);
  const [aggPipelineText, setAggPipelineText] = useState<string>(
    JSON.stringify(
      [
        { $group: { _id: '$tenantId', totalCount: { $sum: 1 } } },
        { $sort: { totalCount: -1 } },
      ],
      null,
      2
    )
  );
  const [aggResults, setAggResults] = useState<any>(null);

  // Integrity, Indexes & Maintenance State
  const [integrityReport, setIntegrityReport] = useState<any>(null);
  const [indexCollection, setIndexCollection] = useState<string>('tenants');
  const [indexField, setIndexField] = useState<string>('');
  const [indexDirection, setIndexDirection] = useState<1 | -1>(1);
  const [indexUnique, setIndexUnique] = useState<boolean>(false);
  const [indexReason, setIndexReason] = useState<string>('');
  const [maintenanceReason, setMaintenanceReason] = useState<string>(
    'Scheduled Database Administration maintenance'
  );

  // Export & Import State
  const [transferCollection, setTransferCollection] = useState<string>('tenants');
  const [exportFormat, setExportFormat] = useState<'json' | 'csv'>('json');
  const [exportTenantId, setExportTenantId] = useState<string>('');
  const [importFormat, setImportFormat] = useState<'json' | 'csv'>('json');
  const [importDupMode, setImportDupMode] = useState<'SKIP' | 'UPSERT' | 'REJECT'>('SKIP');
  const [importContent, setImportContent] = useState<string>('[]');
  const [importReason, setImportReason] = useState<string>('Verified batch import via /dev/database');
  const [importPreview, setImportPreview] = useState<any>(null);

  // Snapshots & Restore State
  const [snapshots, setSnapshots] = useState<any[]>([]);
  const [snapLabel, setSnapLabel] = useState<string>('');
  const [snapScope, setSnapScope] = useState<'FULL_PLATFORM' | 'TENANT_SCOPED' | 'COLLECTIONS_SELECTED'>(
    'FULL_PLATFORM'
  );
  const [snapTenantId, setSnapTenantId] = useState<string>(institutions[0]?.tenantId || '');
  const [snapSelectedCols, setSnapSelectedCols] = useState<string[]>(['tenants', 'institutionAccessRequests']);
  const [snapReason, setSnapReason] = useState<string>('');
  const [restorePreview, setRestorePreview] = useState<any>(null);
  const [confirmRestoreToken, setConfirmRestoreToken] = useState<string>('');
  const [restoreReason, setRestoreReason] = useState<string>('');

  const loadOverviewAndSnapshots = useCallback(async () => {
    setLoading(true);
    try {
      const [ovRes, snapRes] = await Promise.all([
        fetch('/api/v1/developer/control-plane/database/overview', { credentials: 'include' }),
        fetch('/api/v1/developer/control-plane/database/snapshots', { credentials: 'include' }),
      ]);
      const ovData = await parseJsonSafe(ovRes);
      const snapData = await parseJsonSafe(snapRes);
      if (ovRes.ok && ovData?.ok) {
        setOverview(ovData.overview);
        const colNames = new Set<string>(
          (ovData.overview?.collections || []).map((c: any) => String(c.collectionName))
        );
        const firstCol = ovData.overview?.collections?.[0]?.collectionName;
        if (firstCol) {
          setSelectedCollection((prev) => (colNames.has(prev) ? prev : firstCol));
          setQueryCollection((prev) => (colNames.has(prev) ? prev : firstCol));
          setIndexCollection((prev) => (colNames.has(prev) ? prev : firstCol));
          setTransferCollection((prev) => (colNames.has(prev) ? prev : firstCol));
        }
      } else {
        onNotifyRef.current(
          'err',
          ovData?.error?.message || `Unable to load Database Overview (HTTP ${ovRes.status}).`
        );
      }
      if (snapRes.ok && snapData?.ok) {
        setSnapshots(snapData.snapshots || []);
      }
    } catch (err) {
      onNotifyRef.current('err', (err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverviewAndSnapshots();
  }, [loadOverviewAndSnapshots]);

  const loadExplorer = useCallback(async () => {
    if (!selectedCollection) return;
    setLoadingExplorer(true);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: '20',
        sortDir,
      });
      if (filterTenantId) qs.set('tenantId', filterTenantId);
      if (searchQuery.trim()) qs.set('search', searchQuery.trim());
      if (sortBy.trim()) qs.set('sortBy', sortBy.trim());

      const res = await fetch(
        `/api/v1/developer/control-plane/database/collections/${encodeURIComponent(
          selectedCollection
        )}/documents?${qs.toString()}`,
        { credentials: 'include' }
      );
      const data = await parseJsonSafe(res);
      if (res.ok && data?.ok) {
        setExplorerData(data);
      } else {
        onNotifyRef.current(
          'err',
          data?.error?.message || `Failed to browse collection (HTTP ${res.status}).`
        );
      }
    } catch (err) {
      onNotifyRef.current('err', (err as Error).message);
    } finally {
      setLoadingExplorer(false);
    }
  }, [selectedCollection, filterTenantId, searchQuery, sortBy, sortDir, page]);

  useEffect(() => {
    if (subTab === 'explorer') {
      void loadExplorer();
    }
  }, [subTab, loadExplorer]);

  const activeCollectionMeta = useMemo(
    () => (overview?.collections || []).find((c: any) => c.collectionName === selectedCollection) || null,
    [overview, selectedCollection]
  );

  const sendMutation = async (url: string, method: 'POST' | 'PATCH' | 'DELETE', body?: unknown) => {
    const res = await fetch(url, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': csrfToken,
      },
      credentials: 'include',
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await parseDbJsonSafe(res);
    if (!data) {
      throw new Error(`Database endpoint returned non-JSON response (HTTP ${res.status}).`);
    }
    if (!res.ok || !data.ok) {
      throw new Error(data.error?.message || `Database request failed (${res.status}).`);
    }
    return data;
  };

  // Document CRUD Handlers
  const handleInspectDocument = async (docId: string) => {
    try {
      const res = await fetch(
        `/api/v1/developer/control-plane/database/collections/${encodeURIComponent(
          selectedCollection
        )}/documents/${encodeURIComponent(docId)}`,
        { credentials: 'include' }
      );
      const data = await parseDbJsonSafe(res);
      if (!data) throw new Error(`Document endpoint returned non-JSON response (HTTP ${res.status}).`);
      if (!res.ok || !data.ok) throw new Error(data.error?.message || 'Unable to inspect document.');
      setInspectedDoc(data.document);
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleSaveDocumentModal = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const parsed = JSON.parse(docJsonInput);
      if (docModalMode === 'create') {
        await sendMutation(
          `/api/v1/developer/control-plane/database/collections/${encodeURIComponent(
            selectedCollection
          )}/documents`,
          'POST',
          { document: parsed, reason: docReason }
        );
        onNotify('ok', `Document created in ${selectedCollection}.`);
      } else if (docModalMode === 'edit' && docEditTargetId) {
        await sendMutation(
          `/api/v1/developer/control-plane/database/collections/${encodeURIComponent(
            selectedCollection
          )}/documents/${encodeURIComponent(docEditTargetId)}`,
          'PATCH',
          { updates: parsed, reason: docReason }
        );
        onNotify('ok', `Document '${docEditTargetId}' updated in ${selectedCollection}.`);
      }
      setDocModalMode(null);
      setDocReason('');
      await Promise.all([loadExplorer(), loadOverviewAndSnapshots()]);
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleConfirmDeleteDocument = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deleteTargetId) return;
    try {
      await sendMutation(
        `/api/v1/developer/control-plane/database/collections/${encodeURIComponent(
          selectedCollection
        )}/documents/${encodeURIComponent(deleteTargetId)}`,
        'DELETE',
        { reason: deleteReason }
      );
      onNotify('ok', `Document '${deleteTargetId}' deleted cleanly.`);
      setDeleteTargetId(null);
      setDeleteReason('');
      await Promise.all([loadExplorer(), loadOverviewAndSnapshots()]);
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  // Query & Aggregate Handlers
  const handleRunQuery = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const parsedConditions = queryConditions
        .filter((c) => c.field.trim().length > 0)
        .map((c) => {
          let val: unknown = c.value;
          if (c.value === 'true') val = true;
          else if (c.value === 'false') val = false;
          else if (c.value !== '' && !Number.isNaN(Number(c.value)) && (c.operator === 'gte' || c.operator === 'lte')) {
            val = Number(c.value);
          }
          return { field: c.field.trim(), operator: c.operator, value: val };
        });

      const projectionFields = queryProjection
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      const data = await sendMutation('/api/v1/developer/control-plane/database/query', 'POST', {
        collectionName: queryCollection,
        conditions: parsedConditions,
        projectionFields: projectionFields.length > 0 ? projectionFields : undefined,
        limit: queryLimit,
      });
      setQueryResults(data);
      onNotify('ok', `Query matched ${data.matchedCount} record(s) in ${data.collectionName}.`);
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleRunAggregation = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const pipeline = JSON.parse(aggPipelineText);
      const data = await sendMutation('/api/v1/developer/control-plane/database/aggregate', 'POST', {
        collectionName: queryCollection,
        pipeline,
      });
      setAggResults(data);
      onNotify('ok', `Read-only aggregation completed (${data.stageCount} stages).`);
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  // Integrity, Indexes & Maintenance
  const handleRunIntegrityChecks = async () => {
    try {
      const res = await fetch('/api/v1/developer/control-plane/database/integrity-checks', {
        credentials: 'include',
      });
      const data = await parseDbJsonSafe(res);
      if (!data) throw new Error(`Integrity check returned non-JSON response (HTTP ${res.status}).`);
      if (!res.ok || !data.ok) throw new Error(data.error?.message || 'Integrity check failed.');
      setIntegrityReport(data.report);
      onNotify(
        data.report.healthy ? 'ok' : 'err',
        data.report.healthy
          ? 'Database Integrity Scanner passed with 0 orphan or referential anomalies.'
          : `Integrity Scanner flagged ${data.report.totalIssues} issue(s).`
      );
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleCreateIndex = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const data = await sendMutation(
        `/api/v1/developer/control-plane/database/collections/${encodeURIComponent(indexCollection)}/indexes`,
        'POST',
        { field: indexField, direction: indexDirection, unique: indexUnique, reason: indexReason }
      );
      setIndexField('');
      setIndexReason('');
      onNotify('ok', `Index '${data.indexName}' created on ${data.collectionName}.`);
      await loadOverviewAndSnapshots();
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleRunMaintenance = async (actionType: 'PRUNE_STALE_EDITORS' | 'RECONCILE_VALIDATORS') => {
    try {
      const data = await sendMutation('/api/v1/developer/control-plane/database/maintenance', 'POST', {
        actionType,
        reason: maintenanceReason,
      });
      onNotify('ok', `Maintenance '${actionType}' completed: ${JSON.stringify(data.details)}`);
      await loadOverviewAndSnapshots();
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  // Export & Import
  const handleExportSlice = async () => {
    try {
      const qs = new URLSearchParams({
        collectionName: transferCollection,
        format: exportFormat,
      });
      if (exportTenantId) qs.set('tenantId', exportTenantId);
      const res = await fetch(`/api/v1/developer/control-plane/database/export?${qs.toString()}`, {
        credentials: 'include',
      });
      const data = await parseDbJsonSafe(res);
      if (!data) throw new Error(`Export returned non-JSON response (HTTP ${res.status}).`);
      if (!res.ok || !data.ok) throw new Error(data.error?.message || 'Export failed.');
      const blob = new Blob([data.content], { type: data.contentType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = data.filename;
      a.click();
      URL.revokeObjectURL(url);
      onNotify('ok', `Exported ${data.recordCount} redacted record(s) from ${data.collectionName}.`);
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handlePreviewImport = async () => {
    try {
      const data = await sendMutation('/api/v1/developer/control-plane/database/import/preview', 'POST', {
        collectionName: transferCollection,
        format: importFormat,
        rawContent: importContent,
        duplicateMode: importDupMode,
      });
      setImportPreview(data.preview);
      onNotify(
        'ok',
        `Dry-run validated ${data.preview.totalRows} row(s): ${data.preview.validRows} ready, ${data.preview.invalidRows} invalid.`
      );
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleExecuteImport = async () => {
    try {
      const data = await sendMutation('/api/v1/developer/control-plane/database/import/execute', 'POST', {
        collectionName: transferCollection,
        format: importFormat,
        rawContent: importContent,
        duplicateMode: importDupMode,
        reason: importReason,
      });
      setImportPreview(null);
      onNotify(
        'ok',
        `Imported into ${data.collectionName}: ${data.insertedCount} inserted, ${data.updatedCount} updated, ${data.skippedCount} skipped.`
      );
      await loadOverviewAndSnapshots();
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  // Snapshots & Restore
  const handleCreateSnapshot = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const data = await sendMutation('/api/v1/developer/control-plane/database/snapshots', 'POST', {
        label: snapLabel,
        scopeType: snapScope,
        targetTenantId: snapScope === 'TENANT_SCOPED' ? snapTenantId : null,
        selectedCollections: snapScope === 'COLLECTIONS_SELECTED' ? snapSelectedCols : undefined,
        reason: snapReason || 'Verified snapshot checkpoint',
      });
      setSnapLabel('');
      setSnapReason('');
      onNotify('ok', `Snapshot '${data.snapshot.label}' created (${data.snapshot.totalDocuments} docs).`);
      await loadOverviewAndSnapshots();
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handlePreviewRestore = async (snapshotId: string) => {
    try {
      const data = await sendMutation(
        `/api/v1/developer/control-plane/database/snapshots/${encodeURIComponent(snapshotId)}/restore-preview`,
        'POST',
        {}
      );
      setRestorePreview(data.preview);
      setConfirmRestoreToken('');
      setRestoreReason('');
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const handleExecuteRestore = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!restorePreview) return;
    try {
      const data = await sendMutation(
        `/api/v1/developer/control-plane/database/snapshots/${encodeURIComponent(
          restorePreview.snapshotId
        )}/restore`,
        'POST',
        { confirmRestoreToken, reason: restoreReason }
      );
      setRestorePreview(null);
      setConfirmRestoreToken('');
      setRestoreReason('');
      onNotify(
        'ok',
        `Snapshot restored cleanly. Automatic safeguard '${data.safeguardSnapshotId}' recorded.`
      );
      await loadOverviewAndSnapshots();
    } catch (err) {
      onNotify('err', (err as Error).message);
    }
  };

  const primaryKeyOfSelected = explorerData?.collection?.primaryKey || activeCollectionMeta?.primaryKey || 'id';

  return (
    <div className="space-y-6 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-3 min-w-0">
        <div className="min-w-0">
          <h1 className="font-display text-lg font-bold text-slate-950 dark:text-white">
            Database Administration Center
          </h1>
          <p className="text-xs text-slate-500 mt-0.5 break-words">
            Authoritative database diagnostics, normalized collection browser, safe query workbench, integrity checks, and verified snapshot restore.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadOverviewAndSnapshots()}
          className="px-3 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono flex items-center gap-1.5 shrink-0 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh Cluster Stats</span>
        </button>
      </div>

      {/* Sub-Navigation */}
      <div className="flex flex-wrap border-b border-slate-300 dark:border-slate-800 text-xs font-mono">
        {[
          { id: 'overview', label: 'Cluster & Collections' },
          { id: 'explorer', label: 'Collection Explorer' },
          { id: 'query', label: 'Query & Aggregate' },
          { id: 'integrity', label: 'Integrity & Indexes' },
          { id: 'transfer', label: 'Export & Import' },
          { id: 'snapshots', label: `Snapshots & Restore (${snapshots.length})` },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setSubTab(tab.id as DbSubTab)}
            className={`px-3 sm:px-4 py-2.5 border-b-2 transition-colors cursor-pointer ${
              subTab === tab.id
                ? 'border-blue-700 text-blue-700 dark:text-blue-400 font-bold'
                : 'border-transparent text-slate-500 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* 1. CLUSTER OVERVIEW */}
      {subTab === 'overview' && (
        <div className="space-y-6 text-xs min-w-0">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800 min-w-0">
            <div className="p-4 min-w-0">
              <div className="font-mono text-[10px] uppercase text-slate-500">
                {overview?.connection?.provider === 'firebase_firestore'
                  ? 'Firestore Connection'
                  : 'Database Connection'}
              </div>
              <div className="font-mono text-sm font-bold mt-1 break-words">
                {overview?.connection?.connected ? 'CONNECTED' : 'UNCONFIGURED'}
              </div>
              <div className="font-mono text-[10px] text-slate-500 mt-1 break-words">
                {overview?.connection?.provider === 'firebase_firestore'
                  ? `DB ${overview?.connection?.firestoreDatabaseId || '—'} · ${overview?.connection?.schemaVersion || 'firebase_v1'}`
                  : `Schema ${overview?.connection?.schemaVersion || '—'} · Pool ${overview?.connection?.minPoolSize ?? 0}–${overview?.connection?.maxPoolSize ?? 0}`}
              </div>
            </div>
            <div className="p-4 min-w-0">
              <div className="font-mono text-[10px] uppercase text-slate-500">Normalized Collections</div>
              <div className="font-mono text-xl font-bold tabular-nums mt-1">
                {overview?.dbStats?.collectionsCount ?? 0}
              </div>
              <div className="font-mono text-[10px] text-slate-500 mt-1 tabular-nums break-words">
                {overview?.dbStats?.totalDocuments ?? 0} total docs · {overview?.dbStats?.totalIndexes ?? 0} indexes
              </div>
            </div>
            <div className="p-4 min-w-0">
              <div className="font-mono text-[10px] uppercase text-slate-500">Storage &amp; Index Footprint</div>
              <div className="font-mono text-xl font-bold tabular-nums mt-1">
                {formatBytes(overview?.dbStats?.dataSizeBytes)}
              </div>
              <div className="font-mono text-[10px] text-slate-500 mt-1 tabular-nums break-words">
                Disk {formatBytes(overview?.dbStats?.storageSizeBytes)} · Indexes{' '}
                {formatBytes(overview?.dbStats?.indexSizeBytes)}
              </div>
            </div>
            <div className="p-4 min-w-0">
              <div className="font-mono text-[10px] uppercase text-slate-500">Evidence Object Store</div>
              <div className="font-mono text-xl font-bold tabular-nums mt-1">
                {overview?.objectStoreSummary?.fileCount ?? overview?.gridFsSummary?.fileCount ?? 0} files
              </div>
              <div className="font-mono text-[10px] text-slate-500 mt-1 tabular-nums break-words">
                {formatBytes(overview?.objectStoreSummary?.totalBytes ?? overview?.gridFsSummary?.totalBytes)} ·{' '}
                {overview?.objectStoreSummary?.metadataRecordCount ?? overview?.gridFsSummary?.metadataRecordCount ?? 0}{' '}
                meta rows
              </div>
            </div>
          </div>

          {overview?.backupPolicyHonestyNote && (
            <div className="p-3.5 border border-slate-300 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 font-mono text-[11px] text-slate-700 dark:text-slate-300 flex items-start gap-2.5">
              <HardDrive className="w-4 h-4 text-blue-700 shrink-0 mt-0.5" />
              <span>{overview.backupPolicyHonestyNote}</span>
            </div>
          )}

          {/* Collections Table */}
          <div className="w-full max-w-full min-w-0 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950">
            <div className="px-4 py-3 bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 font-mono text-[10px] uppercase text-slate-500 flex items-center justify-between gap-2">
              <span className="truncate">Collection Catalog &amp; Active Schema Validators</span>
              <Database className="w-3.5 h-3.5 text-blue-700 shrink-0" />
            </div>
            <div className="w-full max-w-full overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 font-mono text-[10px] uppercase text-slate-500">
                  <th className="py-2.5 px-4">Collection</th>
                  <th className="py-2.5 px-4">Module</th>
                  <th className="py-2.5 px-4 text-right">Docs</th>
                  <th className="py-2.5 px-4 text-right">Size</th>
                  <th className="py-2.5 px-4 text-right">Indexes</th>
                  <th className="py-2.5 px-4">Governance</th>
                  <th className="py-2.5 px-4 text-right">Inspect</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800 font-mono text-[11px]">
                {(overview?.collections || []).map((col: any) => (
                  <tr key={col.collectionName} className="hover:bg-slate-50 dark:hover:bg-slate-900/50">
                    <td className="py-2.5 px-4">
                      <div className="font-semibold text-slate-950 dark:text-white">{col.collectionName}</div>
                      <div className="text-[10px] text-slate-500 font-sans">{col.title}</div>
                    </td>
                    <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400">{col.module}</td>
                    <td className="py-2.5 px-4 text-right tabular-nums font-semibold">{col.documentCount}</td>
                    <td className="py-2.5 px-4 text-right tabular-nums text-slate-500">
                      {formatBytes(col.storageBytes)}
                    </td>
                    <td className="py-2.5 px-4 text-right tabular-nums">{col.indexCount}</td>
                    <td className="py-2.5 px-4 text-[10px]">
                      {col.mutable ? (
                        <span className="text-emerald-700 dark:text-emerald-400">
                          MUTABLE · {col.hasJsonSchemaValidator ? '$jsonSchema' : 'STANDARD'}
                        </span>
                      ) : (
                        <span className="text-amber-700 dark:text-amber-400 inline-flex items-center gap-1">
                          <Lock className="w-3 h-3" /> PROTECTED LEDGER
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedCollection(col.collectionName);
                          setPage(1);
                          setSubTab('explorer');
                        }}
                        className="text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                      >
                        Browse →
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </div>

          {/* Applied Migrations */}
          <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950">
            <div className="px-4 py-3 bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 font-mono text-[10px] uppercase text-slate-500">
              Applied Schema Migrations ({overview?.migrations?.length ?? 0})
            </div>
            <div className="divide-y divide-slate-200 dark:divide-slate-800 font-mono text-[11px]">
              {(overview?.migrations || []).map((m: any) => (
                <div key={m.version} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-bold text-slate-950 dark:text-white">{m.version}</span>{' '}
                    <span className="text-slate-600 dark:text-slate-400 font-sans">— {m.description}</span>
                  </div>
                  <span className="text-[10px] text-slate-500">
                    {m.appliedAt ? new Date(m.appliedAt).toLocaleString() : 'APPLIED'}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 2. COLLECTION EXPLORER */}
      {subTab === 'explorer' && (
        <div className="space-y-4 text-xs">
          <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <div className="md:col-span-4">
              <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                Collection
              </label>
              <select
                value={selectedCollection}
                onChange={(e) => {
                  setSelectedCollection(e.target.value);
                  setPage(1);
                }}
                className="w-full px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                {(overview?.collections || []).map((c: any) => (
                  <option key={c.collectionName} value={c.collectionName}>
                    {c.collectionName} ({c.documentCount})
                  </option>
                ))}
              </select>
            </div>
            <div className="md:col-span-3">
              <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                Tenant Filter
              </label>
              <select
                value={filterTenantId}
                onChange={(e) => {
                  setFilterTenantId(e.target.value);
                  setPage(1);
                }}
                className="w-full px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="">All Tenants / Global</option>
                <option value="__PLATFORM__">__PLATFORM__</option>
                {institutions.map((inst) => (
                  <option key={inst.tenantId} value={inst.tenantId}>
                    {inst.institutionName} ({inst.slug})
                  </option>
                ))}
              </select>
            </div>
            <div className="md:col-span-3">
              <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">
                Search Document Content
              </label>
              <div className="relative">
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setPage(1);
                  }}
                  placeholder="ID, email, slug..."
                  className="w-full px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </div>
            </div>
            <div className="md:col-span-2 flex gap-2">
              <button
                type="button"
                onClick={() => void loadExplorer()}
                className="flex-1 py-1.5 border border-slate-300 dark:border-slate-700 font-mono cursor-pointer flex items-center justify-center gap-1"
              >
                <Search className="w-3.5 h-3.5" />
                <span>Find</span>
              </button>
              {activeCollectionMeta?.mutable && (
                <button
                  type="button"
                  onClick={() => {
                    setDocModalMode('create');
                    setDocEditTargetId('');
                    setDocJsonInput(JSON.stringify({ [primaryKeyOfSelected]: '' }, null, 2));
                    setDocReason('');
                  }}
                  className="px-3 py-1.5 bg-blue-700 text-white font-mono font-semibold cursor-pointer flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>New</span>
                </button>
              )}
            </div>
          </div>

          {!activeCollectionMeta?.mutable && activeCollectionMeta?.protectionReason && (
            <div className="p-3 border border-amber-300 dark:border-amber-800 bg-amber-50/50 dark:bg-amber-950/20 font-mono text-[11px] text-amber-900 dark:text-amber-300 flex items-center gap-2">
              <Lock className="w-4 h-4 shrink-0" />
              <span>
                Protected Security / Audit Ledger — direct create/update/delete blocked ({activeCollectionMeta.protectionReason}). Sensitive fields remain redacted.
              </span>
            </div>
          )}

          {/* Explorer Records Table */}
          <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 overflow-x-auto">
            <div className="px-4 py-2.5 bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
              <span>
                {selectedCollection} · {explorerData?.total ?? 0} matching record(s)
              </span>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value)}
                  placeholder={`Sort field (${primaryKeyOfSelected})`}
                  className="px-2 py-1 text-[10px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 w-36"
                />
                <select
                  value={sortDir}
                  onChange={(e) => setSortDir(e.target.value as 'asc' | 'desc')}
                  className="px-2 py-1 text-[10px] border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  <option value="desc">DESC</option>
                  <option value="asc">ASC</option>
                </select>
              </div>
            </div>
            {loadingExplorer ? (
              <div className="p-6 font-mono text-slate-500">Loading redacted documents...</div>
            ) : (explorerData?.documents || []).length === 0 ? (
              <div className="p-6 text-slate-500">No matching documents found.</div>
            ) : (
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 font-mono text-[10px] uppercase text-slate-500">
                    <th className="py-2 px-4">{primaryKeyOfSelected}</th>
                    <th className="py-2 px-4">Tenant / Scope</th>
                    <th className="py-2 px-4">Summary</th>
                    <th className="py-2 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800 font-mono text-[11px]">
                  {(explorerData?.documents || []).map((doc: Record<string, unknown>, idx: number) => {
                    const docId = String(doc[primaryKeyOfSelected] || doc.id || idx);
                    const summaryFields = Object.entries(doc)
                      .filter(([k]) => k !== primaryKeyOfSelected && k !== 'tenantId' && k !== '_id')
                      .slice(0, 4)
                      .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
                      .join(' · ');
                    return (
                      <tr key={docId} className="hover:bg-slate-50 dark:hover:bg-slate-900/40">
                        <td className="py-2 px-4 font-semibold text-slate-950 dark:text-white">{docId}</td>
                        <td className="py-2 px-4 text-slate-500">{String(doc.tenantId || 'GLOBAL')}</td>
                        <td className="py-2 px-4 text-slate-600 dark:text-slate-400 max-w-md truncate">
                          {summaryFields}
                        </td>
                        <td className="py-2 px-4 text-right whitespace-nowrap space-x-2">
                          <button
                            type="button"
                            onClick={() => void handleInspectDocument(docId)}
                            className="text-blue-700 dark:text-blue-400 hover:underline cursor-pointer inline-flex items-center gap-1"
                          >
                            <Eye className="w-3 h-3" />
                            <span>Inspect</span>
                          </button>
                          {activeCollectionMeta?.mutable && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setDocModalMode('edit');
                                  setDocEditTargetId(docId);
                                  setDocJsonInput(JSON.stringify(doc, null, 2));
                                  setDocReason('');
                                }}
                                className="text-slate-800 dark:text-slate-200 hover:underline cursor-pointer"
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setDeleteTargetId(docId);
                                  setDeleteReason('');
                                }}
                                className="text-rose-700 dark:text-rose-400 hover:underline cursor-pointer inline-flex items-center gap-1"
                              >
                                <Trash2 className="w-3 h-3" />
                                <span>Delete</span>
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}

            {/* Pagination */}
            {(explorerData?.total ?? 0) > 20 && (
              <div className="px-4 py-2.5 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between font-mono text-[11px]">
                <span>Page {page}</span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="px-2.5 py-1 border border-slate-300 dark:border-slate-700 disabled:opacity-40 cursor-pointer"
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    disabled={page * 20 >= (explorerData?.total ?? 0)}
                    onClick={() => setPage((p) => p + 1)}
                    className="px-2.5 py-1 border border-slate-300 dark:border-slate-700 disabled:opacity-40 cursor-pointer"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Single Document Inspector */}
          {inspectedDoc && (
            <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-2">
              <div className="flex items-center justify-between font-mono text-[11px] font-bold">
                <span>Redacted Document Detail ({selectedCollection})</span>
                <button
                  type="button"
                  onClick={() => setInspectedDoc(null)}
                  className="underline text-[10px] cursor-pointer"
                >
                  Close
                </button>
              </div>
              <pre className="p-3 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-[11px] font-mono overflow-x-auto max-h-80">
                {JSON.stringify(inspectedDoc, null, 2)}
              </pre>
            </div>
          )}

          {/* Create / Edit Document Form */}
          {docModalMode && (
            <form
              onSubmit={handleSaveDocumentModal}
              className="border border-blue-400 dark:border-blue-800 bg-white dark:bg-slate-950 p-4 space-y-3"
            >
              <div className="flex items-center justify-between font-mono text-[11px] font-bold">
                <span>
                  {docModalMode === 'create'
                    ? `Create Document in ${selectedCollection}`
                    : `Update Document '${docEditTargetId}' in ${selectedCollection}`}
                </span>
                <button
                  type="button"
                  onClick={() => setDocModalMode(null)}
                  className="text-[10px] underline cursor-pointer"
                >
                  Cancel
                </button>
              </div>
              <textarea
                rows={10}
                required
                value={docJsonInput}
                onChange={(e) => setDocJsonInput(e.target.value)}
                className="w-full p-2.5 font-mono text-[11px] border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
              />
              <input
                type="text"
                required
                minLength={5}
                value={docReason}
                onChange={(e) => setDocReason(e.target.value)}
                placeholder="Mandatory audit reason (min 5 characters) *"
                className="w-full px-3 py-2 font-mono text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
              <button
                type="submit"
                className="px-4 py-2 bg-blue-700 text-white font-semibold cursor-pointer"
              >
                {docModalMode === 'create' ? 'Validate & Insert Document' : 'Validate & Update Document'}
              </button>
            </form>
          )}

          {/* Delete Document Guard Modal */}
          {deleteTargetId && (
            <form
              onSubmit={handleConfirmDeleteDocument}
              className="border border-rose-400 dark:border-rose-800 bg-rose-50/40 dark:bg-rose-950/20 p-4 space-y-3"
            >
              <div className="font-mono text-[11px] font-bold text-rose-800 dark:text-rose-300">
                Confirm Audited Delete: {selectedCollection} / {deleteTargetId}
              </div>
              <p className="text-[11px] text-slate-600 dark:text-slate-400">
                Active occupancy protection &amp; last-owner safeguards remain enforced on the backend.
              </p>
              <input
                type="text"
                required
                minLength={5}
                value={deleteReason}
                onChange={(e) => setDeleteReason(e.target.value)}
                placeholder="Mandatory audit reason for deletion (min 5 chars) *"
                className="w-full px-3 py-2 font-mono text-xs border border-rose-300 dark:border-rose-700 bg-white dark:bg-slate-900"
              />
              <div className="flex gap-2">
                <button
                  type="submit"
                  className="px-4 py-2 bg-rose-700 text-white font-semibold cursor-pointer"
                >
                  Delete Document
                </button>
                <button
                  type="button"
                  onClick={() => setDeleteTargetId(null)}
                  className="px-4 py-2 border border-slate-300 dark:border-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* 3. SAFE QUERY & AGGREGATION WORKBENCH */}
      {subTab === 'query' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 text-xs">
          <form
            onSubmit={handleRunQuery}
            className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-3"
          >
            <div className="font-mono font-bold uppercase text-[11px] flex items-center gap-1.5">
              <FileSearch className="w-3.5 h-3.5 text-blue-700" />
              <span>Structured Safe Filter Query</span>
            </div>
            <div>
              <label className="block font-mono text-[10px] uppercase text-slate-500 mb-1">Collection</label>
              <select
                value={queryCollection}
                onChange={(e) => setQueryCollection(e.target.value)}
                className="w-full px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                {(overview?.collections || []).map((c: any) => (
                  <option key={c.collectionName} value={c.collectionName}>
                    {c.collectionName}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between font-mono text-[10px] uppercase text-slate-500">
                <span>Filter Conditions ($where/$function blocked)</span>
                <button
                  type="button"
                  onClick={() => setQueryConditions([...queryConditions, { field: '', operator: 'eq', value: '' }])}
                  className="text-blue-700 hover:underline cursor-pointer"
                >
                  + Add Condition
                </button>
              </div>
              {queryConditions.map((cond, idx) => (
                <div key={idx} className="grid grid-cols-12 gap-1.5">
                  <input
                    type="text"
                    value={cond.field}
                    onChange={(e) => {
                      const next = [...queryConditions];
                      next[idx].field = e.target.value;
                      setQueryConditions(next);
                    }}
                    placeholder="field (e.g. tenantId)"
                    className="col-span-5 px-2 py-1 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                  <select
                    value={cond.operator}
                    onChange={(e) => {
                      const next = [...queryConditions];
                      next[idx].operator = e.target.value;
                      setQueryConditions(next);
                    }}
                    className="col-span-3 px-2 py-1 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  >
                    <option value="eq">eq</option>
                    <option value="ne">ne</option>
                    <option value="contains">contains</option>
                    <option value="startsWith">startsWith</option>
                    <option value="in">in (csv)</option>
                    <option value="gte">gte</option>
                    <option value="lte">lte</option>
                  </select>
                  <input
                    type="text"
                    value={cond.value}
                    onChange={(e) => {
                      const next = [...queryConditions];
                      next[idx].value = e.target.value;
                      setQueryConditions(next);
                    }}
                    placeholder="value"
                    className="col-span-4 px-2 py-1 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                </div>
              ))}
            </div>
            <div className="grid grid-cols-3 gap-2">
              <input
                type="text"
                value={queryProjection}
                onChange={(e) => setQueryProjection(e.target.value)}
                placeholder="Projection fields (csv)"
                className="col-span-2 px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
              <input
                type="number"
                min={1}
                max={200}
                value={queryLimit}
                onChange={(e) => setQueryLimit(Number(e.target.value))}
                className="px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
            <button type="submit" className="w-full py-2 bg-slate-950 dark:bg-white text-white dark:text-slate-950 font-semibold cursor-pointer">
              Execute Safe Query
            </button>
            {queryResults && (
              <pre className="p-3 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-[10px] font-mono overflow-x-auto max-h-72">
                {JSON.stringify(queryResults, null, 2)}
              </pre>
            )}
          </form>

          <form
            onSubmit={handleRunAggregation}
            className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-3"
          >
            <div className="font-mono font-bold uppercase text-[11px] flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5">
                <Terminal className="w-3.5 h-3.5 text-blue-700" />
                <span>Read-Only Bounded Aggregation Workbench</span>
              </span>
              <span className="text-[10px] text-slate-500">Max 8 stages · Limit 200</span>
            </div>
            <p className="text-[11px] text-slate-500">
              Allowlisted stages: <code>$match</code>, <code>$project</code>, <code>$sort</code>, <code>$group</code>, <code>$count</code>, <code>$limit</code>. Mutating or arbitrary code stages (<code>$out</code>, <code>$merge</code>, <code>$where</code>, <code>$function</code>) are blocked.
            </p>
            <textarea
              rows={9}
              value={aggPipelineText}
              onChange={(e) => setAggPipelineText(e.target.value)}
              className="w-full p-2.5 font-mono text-[11px] border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
            />
            <button type="submit" className="w-full py-2 bg-blue-700 text-white font-semibold cursor-pointer">
              Run Read-Only Pipeline
            </button>
            {aggResults && (
              <pre className="p-3 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-[10px] font-mono overflow-x-auto max-h-72">
                {JSON.stringify(aggResults, null, 2)}
              </pre>
            )}
          </form>
        </div>
      )}

      {/* 4. INTEGRITY, INDEXES & MAINTENANCE */}
      {subTab === 'integrity' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 text-xs">
          <div className="lg:col-span-7 space-y-4">
            <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="font-mono font-bold uppercase text-[11px]">
                    Data Integrity &amp; Orphan Referential Scanner
                  </div>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Checks orphaned seats, broken occupancy edges, org unit hierarchies, unknown roles, and duplicate tenant registration numbers.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleRunIntegrityChecks()}
                  className="px-3 py-1.5 bg-slate-950 dark:bg-white text-white dark:text-slate-950 font-semibold cursor-pointer shrink-0"
                >
                  Run Integrity Scan
                </button>
              </div>
              {integrityReport && (
                <div className="border-t border-slate-200 dark:border-slate-800 pt-3 space-y-2">
                  <div className="flex items-center gap-2 font-mono font-bold">
                    {integrityReport.healthy ? (
                      <>
                        <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                        <span className="text-emerald-700 dark:text-emerald-400">
                          HEALTHY (0 findings at {new Date(integrityReport.checkedAt).toLocaleTimeString()})
                        </span>
                      </>
                    ) : (
                      <>
                        <AlertTriangle className="w-4 h-4 text-rose-700" />
                        <span className="text-rose-700">
                          {integrityReport.totalIssues} INTEGRITY ANOMALY(S) DETECTED
                        </span>
                      </>
                    )}
                  </div>
                  {(integrityReport.findings || []).map((f: any, i: number) => (
                    <div key={i} className="p-2.5 border border-rose-300 dark:border-rose-800 font-mono text-[10px]">
                      <strong>[{f.severity}] {f.code}</strong> · {f.collectionName}:{f.documentId} — {f.message}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-3">
              <div className="font-mono font-bold uppercase text-[11px]">Controlled Maintenance Operations</div>
              <input
                type="text"
                value={maintenanceReason}
                onChange={(e) => setMaintenanceReason(e.target.value)}
                placeholder="Maintenance audit reason"
                className="w-full px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void handleRunMaintenance('PRUNE_STALE_EDITORS')}
                  className="px-3 py-1.5 border border-slate-300 dark:border-slate-700 font-mono hover:bg-slate-50 dark:hover:bg-slate-900 cursor-pointer"
                >
                  Prune Stale Editor Locks (&gt;30m)
                </button>
                <button
                  type="button"
                  onClick={() => void handleRunMaintenance('RECONCILE_VALIDATORS')}
                  className="px-3 py-1.5 border border-slate-300 dark:border-slate-700 font-mono hover:bg-slate-50 dark:hover:bg-slate-900 cursor-pointer"
                >
                  Reconcile Atlas $jsonSchema Validators
                </button>
              </div>
            </div>
          </div>

          <form
            onSubmit={handleCreateIndex}
            className="lg:col-span-5 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-3 self-start"
          >
            <div className="font-mono font-bold uppercase text-[11px]">Create Safe Collection Index</div>
            <select
              value={indexCollection}
              onChange={(e) => setIndexCollection(e.target.value)}
              className="w-full px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            >
              {(overview?.collections || []).map((c: any) => (
                <option key={c.collectionName} value={c.collectionName}>
                  {c.collectionName} ({c.indexCount} idx)
                </option>
              ))}
            </select>
            <div className="grid grid-cols-3 gap-2">
              <input
                type="text"
                required
                value={indexField}
                onChange={(e) => setIndexField(e.target.value)}
                placeholder="Field path (e.g. email)"
                className="col-span-2 px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
              <select
                value={indexDirection}
                onChange={(e) => setIndexDirection(Number(e.target.value) === -1 ? -1 : 1)}
                className="px-2 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value={1}>ASC (1)</option>
                <option value={-1}>DESC (-1)</option>
              </select>
            </div>
            <label className="flex items-center gap-2 font-mono text-[11px] cursor-pointer">
              <input
                type="checkbox"
                checked={indexUnique}
                onChange={(e) => setIndexUnique(e.target.checked)}
              />
              <span>Enforce Unique Constraint</span>
            </label>
            <input
              type="text"
              required
              minLength={5}
              value={indexReason}
              onChange={(e) => setIndexReason(e.target.value)}
              placeholder="Audit reason (min 5 chars) *"
              className="w-full px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
            <button type="submit" className="w-full py-2 bg-blue-700 text-white font-semibold cursor-pointer">
              Create &amp; Audit Index
            </button>
          </form>
        </div>
      )}

      {/* 5. EXPORT & VALIDATED IMPORT */}
      {subTab === 'transfer' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 text-xs">
          <div className="lg:col-span-5 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-3 self-start">
            <div className="font-mono font-bold uppercase text-[11px] flex items-center gap-1.5">
              <Download className="w-3.5 h-3.5 text-blue-700" />
              <span>Export Redacted Collection Slice</span>
            </div>
            <select
              value={transferCollection}
              onChange={(e) => setTransferCollection(e.target.value)}
              className="w-full px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            >
              {(overview?.collections || []).map((c: any) => (
                <option key={c.collectionName} value={c.collectionName}>
                  {c.collectionName} ({c.documentCount})
                </option>
              ))}
            </select>
            <div className="grid grid-cols-2 gap-2">
              <select
                value={exportFormat}
                onChange={(e) => setExportFormat(e.target.value as 'json' | 'csv')}
                className="px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="json">JSON</option>
                <option value="csv">CSV (Formula-Safe)</option>
              </select>
              <select
                value={exportTenantId}
                onChange={(e) => setExportTenantId(e.target.value)}
                className="px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="">All Tenants</option>
                {institutions.map((i) => (
                  <option key={i.tenantId} value={i.tenantId}>
                    {i.slug}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              onClick={() => void handleExportSlice()}
              className="w-full py-2 bg-slate-950 dark:bg-white text-white dark:text-slate-950 font-semibold cursor-pointer"
            >
              Download Redacted {exportFormat.toUpperCase()} Slice
            </button>
          </div>

          <div className="lg:col-span-7 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-3">
            <div className="font-mono font-bold uppercase text-[11px] flex items-center gap-1.5">
              <Upload className="w-3.5 h-3.5 text-blue-700" />
              <span>Validated Collection Import (Preview → Execute)</span>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <select
                value={transferCollection}
                onChange={(e) => setTransferCollection(e.target.value)}
                className="px-2 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                {(overview?.collections || [])
                  .filter((c: any) => c.mutable)
                  .map((c: any) => (
                    <option key={c.collectionName} value={c.collectionName}>
                      {c.collectionName}
                    </option>
                  ))}
              </select>
              <select
                value={importFormat}
                onChange={(e) => setImportFormat(e.target.value as 'json' | 'csv')}
                className="px-2 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="json">JSON Array</option>
                <option value="csv">CSV</option>
              </select>
              <select
                value={importDupMode}
                onChange={(e) => setImportDupMode(e.target.value as 'SKIP' | 'UPSERT' | 'REJECT')}
                className="px-2 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="SKIP">Duplicates: SKIP</option>
                <option value="UPSERT">Duplicates: UPSERT</option>
                <option value="REJECT">Duplicates: REJECT</option>
              </select>
            </div>
            <textarea
              rows={7}
              value={importContent}
              onChange={(e) => setImportContent(e.target.value)}
              placeholder="Paste JSON array or RFC-4180 CSV content..."
              className="w-full p-2.5 font-mono text-[11px] border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
            />
            <input
              type="text"
              value={importReason}
              onChange={(e) => setImportReason(e.target.value)}
              placeholder="Import audit reason"
              className="w-full px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => void handlePreviewImport()}
                className="px-4 py-2 border border-slate-300 dark:border-slate-700 font-semibold cursor-pointer"
              >
                1. Dry-Run Preview
              </button>
              <button
                type="button"
                disabled={!importPreview || importPreview.invalidRows > 0}
                onClick={() => void handleExecuteImport()}
                className="px-4 py-2 bg-blue-700 text-white font-semibold disabled:opacity-40 cursor-pointer"
              >
                2. Execute Transactional Import
              </button>
            </div>
            {importPreview && (
              <div className="p-3 border border-slate-200 dark:border-slate-800 font-mono text-[11px] space-y-1">
                <div>
                  Total: {importPreview.totalRows} · Ready: {importPreview.validRows} · Duplicates:{' '}
                  {importPreview.duplicateRows} · Invalid: {importPreview.invalidRows}
                </div>
                {(importPreview.rows || []).slice(0, 10).map((r: any) => (
                  <div key={r.rowIndex} className={r.valid ? 'text-slate-600 dark:text-slate-400' : 'text-rose-700'}>
                    Row {r.rowIndex} [{r.action}] PK={r.primaryKeyValue} {r.errors?.join('; ')}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 6. VERIFIED SNAPSHOTS & SAFEGUARDED RESTORE */}
      {subTab === 'snapshots' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 text-xs">
          <div className="lg:col-span-7 space-y-4">
            <div className="border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 divide-y divide-slate-200 dark:divide-slate-800">
              <div className="px-4 py-3 bg-slate-50 dark:bg-slate-900 font-mono text-[10px] uppercase text-slate-500 flex items-center justify-between">
                <span>Verified SHA-256 Application Snapshots ({snapshots.length})</span>
                <ShieldCheck className="w-3.5 h-3.5 text-blue-700" />
              </div>
              {snapshots.length === 0 ? (
                <div className="p-5 text-slate-500">
                  No application snapshots captured yet. Create a checkpoint before major migrations or imports.
                </div>
              ) : (
                snapshots.map((snap) => (
                  <div key={snap.id} className="p-4 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-semibold text-slate-950 dark:text-white">{snap.label}</span>{' '}
                        <span className="font-mono text-[10px] text-blue-700 dark:text-blue-400">
                          {snap.scopeType}
                          {snap.targetTenantId ? ` · ${snap.targetTenantId}` : ''}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handlePreviewRestore(snap.id)}
                        className="px-2.5 py-1 border border-slate-300 dark:border-slate-700 font-mono text-[10px] hover:bg-slate-50 dark:hover:bg-slate-900 cursor-pointer inline-flex items-center gap-1"
                      >
                        <ArchiveRestore className="w-3 h-3" />
                        <span>Preview Restore</span>
                      </button>
                    </div>
                    <div className="font-mono text-[10px] text-slate-500">
                      ID: {snap.id} · {snap.totalDocuments} docs across {snap.includedCollections?.length ?? 0}{' '}
                      collections · Status: {snap.status}
                    </div>
                    <div className="font-mono text-[10px] text-slate-400 truncate">
                      SHA-256: {snap.checksumSha256}
                    </div>
                  </div>
                ))
              )}
            </div>

            {restorePreview && (
              <form
                onSubmit={handleExecuteRestore}
                className="border border-amber-400 dark:border-amber-800 bg-amber-50/40 dark:bg-amber-950/20 p-4 space-y-3"
              >
                <div className="font-mono font-bold uppercase text-[11px] text-amber-900 dark:text-amber-300">
                  Restore Preview: {restorePreview.label} ({restorePreview.snapshotId})
                </div>
                <div className="font-mono text-[11px]">
                  SHA-256 Integrity Check:{' '}
                  <strong className={restorePreview.checksumVerified ? 'text-emerald-700' : 'text-rose-700'}>
                    {restorePreview.checksumVerified ? 'VERIFIED' : 'MISMATCH'}
                  </strong>
                  . Executing restore automatically records a Pre-Restore Safeguard Checkpoint first.
                </div>
                <div className="max-h-36 overflow-y-auto border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-2 font-mono text-[10px] space-y-1">
                  {(restorePreview.collectionDeltas || []).map((d: any) => (
                    <div key={d.collectionName} className="flex justify-between">
                      <span>{d.collectionName}</span>
                      <span>
                        current {d.currentCount} → restore {d.snapshotCount} (delta {d.delta >= 0 ? `+${d.delta}` : d.delta})
                      </span>
                    </div>
                  ))}
                </div>
                <input
                  type="text"
                  required
                  value={confirmRestoreToken}
                  onChange={(e) => setConfirmRestoreToken(e.target.value)}
                  placeholder='Type CONFIRM_RESTORE to authorize *'
                  className="w-full px-2.5 py-1.5 font-mono border border-amber-400 dark:border-amber-700 bg-white dark:bg-slate-900"
                />
                <input
                  type="text"
                  required
                  minLength={5}
                  value={restoreReason}
                  onChange={(e) => setRestoreReason(e.target.value)}
                  placeholder="Mandatory audit reason for restore *"
                  className="w-full px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
                <div className="flex gap-2">
                  <button
                    type="submit"
                    disabled={confirmRestoreToken !== 'CONFIRM_RESTORE'}
                    className="px-4 py-2 bg-rose-700 text-white font-semibold disabled:opacity-40 cursor-pointer"
                  >
                    Execute Safeguarded Restore
                  </button>
                  <button
                    type="button"
                    onClick={() => setRestorePreview(null)}
                    className="px-4 py-2 border border-slate-300 dark:border-slate-700 cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}
          </div>

          <form
            onSubmit={handleCreateSnapshot}
            className="lg:col-span-5 border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 space-y-3 self-start"
          >
            <div className="font-mono font-bold uppercase text-[11px] flex items-center gap-1.5">
              <Plus className="w-3.5 h-3.5 text-blue-700" />
              <span>Create Verified Application Snapshot</span>
            </div>
            <input
              type="text"
              required
              minLength={2}
              value={snapLabel}
              onChange={(e) => setSnapLabel(e.target.value)}
              placeholder="Checkpoint label (e.g. Pre-Import Checkpoint) *"
              className="w-full px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
            <select
              value={snapScope}
              onChange={(e) =>
                setSnapScope(e.target.value as 'FULL_PLATFORM' | 'TENANT_SCOPED' | 'COLLECTIONS_SELECTED')
              }
              className="w-full px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            >
              <option value="FULL_PLATFORM">FULL_PLATFORM (All Mutable Collections)</option>
              <option value="TENANT_SCOPED">TENANT_SCOPED (Single Institution Slice)</option>
              <option value="COLLECTIONS_SELECTED">COLLECTIONS_SELECTED</option>
            </select>
            {snapScope === 'TENANT_SCOPED' && (
              <select
                value={snapTenantId}
                onChange={(e) => setSnapTenantId(e.target.value)}
                className="w-full px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                {institutions.map((i) => (
                  <option key={i.tenantId} value={i.tenantId}>
                    {i.institutionName} ({i.slug})
                  </option>
                ))}
              </select>
            )}
            {snapScope === 'COLLECTIONS_SELECTED' && (
              <div className="max-h-36 overflow-y-auto border border-slate-200 dark:border-slate-800 p-2 font-mono text-[10px] space-y-1">
                {(overview?.collections || [])
                  .filter((c: any) => c.mutable)
                  .map((c: any) => (
                    <label key={c.collectionName} className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={snapSelectedCols.includes(c.collectionName)}
                        onChange={() =>
                          setSnapSelectedCols(
                            snapSelectedCols.includes(c.collectionName)
                              ? snapSelectedCols.filter((x) => x !== c.collectionName)
                              : [...snapSelectedCols, c.collectionName]
                          )
                        }
                      />
                      <span>{c.collectionName}</span>
                    </label>
                  ))}
              </div>
            )}
            <input
              type="text"
              value={snapReason}
              onChange={(e) => setSnapReason(e.target.value)}
              placeholder="Checkpoint reason (audited)"
              className="w-full px-2.5 py-1.5 font-mono border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
            <button type="submit" className="w-full py-2 bg-blue-700 text-white font-semibold cursor-pointer">
              Capture SHA-256 Verified Snapshot
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
