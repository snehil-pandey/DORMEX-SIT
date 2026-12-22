/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Reusable Allowlisted Advanced Filter, Query & Named Views Component.
 * Backed strictly by:
 *   GET  /api/v1/institutions/:id/query/schema
 *   POST /api/v1/institutions/:id/query (and ?format=csv for authorized export)
 *   GET/POST/PATCH/DELETE /api/v1/institutions/:id/views
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  CanonicalRoleKey,
  FilterCondition,
  FilterEntityType,
  FilterOperator,
  FilterQueryDefinition,
  SavedFilterView,
} from '../domain/types';
import {
  Download,
  Filter,
  Plus,
  RotateCcw,
  Save,
  Search,
  Trash2,
} from 'lucide-react';

interface FieldSpec {
  field: string;
  label: string;
  type: 'string' | 'number' | 'boolean' | 'date';
  sortable: boolean;
  groupable?: boolean;
}

interface QueryResult {
  entityType: FilterEntityType;
  items: Array<Record<string, unknown>>;
  totalAuthorizedMatches: number;
  page: number;
  pageSize: number;
  totalPages: number;
  groups: Array<{ key: string; count: number }>;
  columns: string[];
  availableFields: FieldSpec[];
}

interface ReusableFilterBarProps {
  tenantId: string;
  csrfToken?: string;
  actorRole: CanonicalRoleKey;
  initialEntityType?: FilterEntityType;
}

const ENTITY_OPTIONS: Array<{ value: FilterEntityType; label: string }> = [
  { value: 'BUILDINGS', label: 'Buildings' },
  { value: 'ROOMS', label: 'Rooms' },
  { value: 'STUDENTS', label: 'Students' },
  { value: 'USERS', label: 'Institutional Users' },
  { value: 'ASSIGNMENTS', label: 'Resource Assignments' },
  { value: 'AUDIT_EVENTS', label: 'Audit Trail' },
  { value: 'REQUESTS', label: 'Platform Requests' },
];

const OPERATOR_OPTIONS: Array<{ value: FilterOperator; label: string }> = [
  { value: 'eq', label: 'Equals' },
  { value: 'neq', label: 'Does not equal' },
  { value: 'contains', label: 'Contains' },
  { value: 'not_contains', label: 'Does not contain' },
  { value: 'gt', label: 'Greater than' },
  { value: 'gte', label: 'At least' },
  { value: 'lt', label: 'Less than' },
  { value: 'lte', label: 'At most' },
  { value: 'is_null', label: 'Is empty' },
  { value: 'is_not_null', label: 'Is present' },
];

export const ReusableFilterBar: React.FC<ReusableFilterBarProps> = ({
  tenantId,
  csrfToken,
  actorRole,
  initialEntityType = 'BUILDINGS',
}) => {
  const [entityType, setEntityType] = useState<FilterEntityType>(initialEntityType);
  const [schemaMap, setSchemaMap] = useState<Record<string, FieldSpec[]>>({});
  const [search, setSearch] = useState('');
  const [combinator, setCombinator] = useState<'AND' | 'OR'>('AND');
  const [conditions, setConditions] = useState<FilterCondition[]>([]);
  const [sortField, setSortField] = useState('');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [groupBy, setGroupBy] = useState('');
  const [page, setPage] = useState(1);
  const [showBuilder, setShowBuilder] = useState(false);

  const [savedViews, setSavedViews] = useState<SavedFilterView[]>([]);
  const [activeViewId, setActiveViewId] = useState<string | null>(null);
  const [newViewName, setNewViewName] = useState('');
  const [newViewScope, setNewViewScope] = useState<SavedFilterView['scope']>('PERSONAL');
  const [showSaveForm, setShowSaveForm] = useState(false);

  const [result, setResult] = useState<QueryResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const canShareViews = actorRole === 'CHIEF_WARDEN' || actorRole === 'HOSTEL_OFFICE';
  const fields: FieldSpec[] = schemaMap[entityType] || result?.availableFields || [];

  const authHeaders = useCallback(
    (includeJson = true): Record<string, string> => {
      const h: Record<string, string> = {};
      if (includeJson) h['Content-Type'] = 'application/json';
      if (csrfToken) h['X-CSRF-Token'] = csrfToken;
      return h;
    },
    [csrfToken]
  );

  const buildQuery = useCallback(
    (overridePage?: number): FilterQueryDefinition => ({
      entityType,
      search: search.trim(),
      rootGroup: {
        kind: 'group',
        combinator,
        conditions: conditions.filter((c) => Boolean(c.field)),
      },
      sort: sortField ? [{ field: sortField, direction: sortDir }] : [],
      groupBy: groupBy || null,
      page: overridePage ?? page,
      pageSize: 20,
    }),
    [entityType, search, combinator, conditions, sortField, sortDir, groupBy, page]
  );

  const loadSchemaAndViews = useCallback(async () => {
    try {
      const [schemaRes, viewsRes] = await Promise.all([
        fetch(`/api/v1/institutions/${encodeURIComponent(tenantId)}/query/schema`, {
          credentials: 'same-origin',
        }),
        fetch(
          `/api/v1/institutions/${encodeURIComponent(tenantId)}/views?entityType=${encodeURIComponent(entityType)}`,
          { credentials: 'same-origin' }
        ),
      ]);
      if (schemaRes.ok) {
        const sData = (await schemaRes.json()) as { entities?: Record<string, FieldSpec[]> };
        if (sData.entities) setSchemaMap(sData.entities);
      }
      if (viewsRes.ok) {
        const vData = (await viewsRes.json()) as { views?: SavedFilterView[] };
        setSavedViews(vData.views || []);
      }
    } catch {
      // Handled by main query run
    }
  }, [tenantId, entityType]);

  const runQuery = useCallback(
    async (customQuery?: FilterQueryDefinition) => {
      setLoading(true);
      setError(null);
      try {
        const payload = customQuery || buildQuery();
        const res = await fetch(`/api/v1/institutions/${encodeURIComponent(tenantId)}/query`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: authHeaders(true),
          body: JSON.stringify(payload),
        });
        const data = (await res.json()) as { ok?: boolean; result?: QueryResult; message?: string };
        if (!res.ok || !data.result) {
          setError(data.message || 'Unable to execute filter query.');
        } else {
          setResult(data.result);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Network error executing filter query.');
      } finally {
        setLoading(false);
      }
    },
    [tenantId, buildQuery, authHeaders]
  );

  useEffect(() => {
    void loadSchemaAndViews();
    void runQuery({
      entityType,
      search: '',
      rootGroup: { kind: 'group', combinator: 'AND', conditions: [] },
      page: 1,
      pageSize: 20,
    });
    setConditions([]);
    setSearch('');
    setSortField('');
    setGroupBy('');
    setActiveViewId(null);
    setPage(1);
  }, [entityType, tenantId]);

  const handleApplySavedView = (view: SavedFilterView) => {
    setActiveViewId(view.id);
    setSearch(view.query.search || '');
    setCombinator(view.query.rootGroup.combinator);
    const flatConds = view.query.rootGroup.conditions.filter(
      (c): c is FilterCondition => c.kind === 'condition'
    );
    setConditions(flatConds);
    setSortField(view.query.sort?.[0]?.field || '');
    setSortDir(view.query.sort?.[0]?.direction || 'asc');
    setGroupBy(view.query.groupBy || '');
    setPage(1);
    void runQuery({ ...view.query, page: 1 });
  };

  const handleSaveView = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newViewName.trim()) return;
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/v1/institutions/${encodeURIComponent(tenantId)}/views`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: authHeaders(true),
        body: JSON.stringify({
          name: newViewName.trim(),
          scope: newViewScope,
          targetRole: newViewScope === 'ROLE_DEFAULT' ? actorRole : null,
          query: buildQuery(1),
        }),
      });
      const data = (await res.json()) as { view?: SavedFilterView; message?: string };
      if (!res.ok || !data.view) {
        setError(data.message || 'Could not save named view.');
        return;
      }
      setNewViewName('');
      setShowSaveForm(false);
      setNotice(`Saved view "${data.view.name}" (${data.view.scope}).`);
      await loadSchemaAndViews();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save view.');
    }
  };

  const handleDeleteView = async (viewId: string) => {
    setError(null);
    try {
      const res = await fetch(
        `/api/v1/institutions/${encodeURIComponent(tenantId)}/views/${encodeURIComponent(viewId)}`,
        {
          method: 'DELETE',
          credentials: 'same-origin',
          headers: authHeaders(false),
        }
      );
      if (!res.ok) {
        const data = (await res.json()) as { message?: string };
        setError(data.message || 'Could not delete view.');
        return;
      }
      if (activeViewId === viewId) setActiveViewId(null);
      await loadSchemaAndViews();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete view.');
    }
  };

  const handleExportCsv = async () => {
    setError(null);
    try {
      const res = await fetch(
        `/api/v1/institutions/${encodeURIComponent(tenantId)}/query?format=csv`,
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: authHeaders(true),
          body: JSON.stringify(buildQuery(1)),
        }
      );
      if (!res.ok) {
        setError('Unable to export authorized CSV.');
        return;
      }
      const csvText = await res.text();
      const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `dormex-${entityType.toLowerCase()}.csv`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      setNotice(`Exported authorized ${entityType.toLowerCase()} records as CSV.`);
    } catch {
      setError('CSV export failed.');
    }
  };

  const handleReset = () => {
    setSearch('');
    setCombinator('AND');
    setConditions([]);
    setSortField('');
    setGroupBy('');
    setActiveViewId(null);
    setPage(1);
    void runQuery({
      entityType,
      search: '',
      rootGroup: { kind: 'group', combinator: 'AND', conditions: [] },
      page: 1,
      pageSize: 20,
    });
  };

  return (
    <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950">
      {/* Top Toolbar */}
      <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter resource type"
            value={entityType}
            onChange={(e) => setEntityType(e.target.value as FilterEntityType)}
            className="px-3 py-2 text-xs font-medium border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
          >
            {ENTITY_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  setPage(1);
                  void runQuery(buildQuery(1));
                }
              }}
              placeholder="Search authorized records..."
              className="pl-8 pr-3 py-2 text-xs border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 w-56 sm:w-64"
            />
          </div>

          <button
            type="button"
            onClick={() => setShowBuilder((v) => !v)}
            className={`px-3 py-2 text-xs font-medium border transition-colors inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
              showBuilder || conditions.length > 0
                ? 'border-blue-600 text-blue-700 dark:text-blue-400 bg-blue-50/50 dark:bg-blue-950/20'
                : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-900'
            }`}
          >
            <Filter className="w-3.5 h-3.5" />
            <span>Filters{conditions.length > 0 ? ` (${conditions.length})` : ''}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setPage(1);
              void runQuery(buildQuery(1));
            }}
            className="px-3.5 py-2 text-xs font-semibold bg-slate-900 hover:bg-slate-800 dark:bg-white dark:text-slate-950 text-white cursor-pointer whitespace-nowrap"
          >
            Apply Query
          </button>

          <button
            type="button"
            onClick={handleReset}
            className="px-2.5 py-2 text-xs text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset</span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowSaveForm((v) => !v)}
            className="px-3 py-2 text-xs font-medium border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-900 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Save className="w-3.5 h-3.5" />
            <span>Save View</span>
          </button>
          <button
            type="button"
            onClick={() => void handleExportCsv()}
            className="px-3 py-2 text-xs font-medium border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-900 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export CSV</span>
          </button>
        </div>
      </div>

      {/* Saved Views Strip */}
      {savedViews.length > 0 && (
        <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 flex flex-wrap items-center gap-2 text-xs">
          <span className="text-slate-500 font-medium">Saved views:</span>
          {savedViews.map((v) => (
            <div key={v.id} className="inline-flex items-center border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950">
              <button
                type="button"
                onClick={() => handleApplySavedView(v)}
                className={`px-2.5 py-1 text-xs cursor-pointer ${
                  activeViewId === v.id
                    ? 'font-semibold text-blue-700 dark:text-blue-400'
                    : 'text-slate-700 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white'
                }`}
              >
                {v.name} · {v.scope === 'PERSONAL' ? 'Personal' : v.scope === 'ROLE_DEFAULT' ? 'Role Default' : 'Shared'}
              </button>
              <button
                type="button"
                aria-label={`Delete view ${v.name}`}
                onClick={() => void handleDeleteView(v.id)}
                className="px-1.5 py-1 text-slate-400 hover:text-red-600 border-l border-slate-200 dark:border-slate-800 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Progressive Disclosure: Save View Form */}
      {showSaveForm && (
        <form
          onSubmit={handleSaveView}
          className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 flex flex-wrap items-center gap-2 text-xs"
        >
          <input
            type="text"
            required
            value={newViewName}
            onChange={(e) => setNewViewName(e.target.value)}
            placeholder="Named view title (e.g. Active Hostels with Vacancy)"
            className="px-3 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 w-64"
          />
          <select
            value={newViewScope}
            onChange={(e) => setNewViewScope(e.target.value as SavedFilterView['scope'])}
            className="px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
          >
            <option value="PERSONAL">Personal View</option>
            {canShareViews && <option value="INSTITUTION_SHARED">Institution Shared View</option>}
            {canShareViews && <option value="ROLE_DEFAULT">Role Default View</option>}
          </select>
          <button
            type="submit"
            className="px-3 py-1.5 bg-blue-700 hover:bg-blue-800 text-white font-semibold cursor-pointer"
          >
            Confirm Save
          </button>
        </form>
      )}

      {/* Progressive Disclosure: Advanced Condition Builder */}
      {showBuilder && (
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/30 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="text-slate-600 dark:text-slate-400">Match</span>
              <select
                value={combinator}
                onChange={(e) => setCombinator(e.target.value as 'AND' | 'OR')}
                className="px-2 py-1 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-medium"
              >
                <option value="AND">ALL conditions (AND)</option>
                <option value="OR">ANY condition (OR)</option>
              </select>
              <button
                type="button"
                onClick={() =>
                  setConditions((prev) => [
                    ...prev,
                    { kind: 'condition', field: fields[0]?.field || '', operator: 'eq', value: '' },
                  ])
                }
                className="px-2.5 py-1 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-900 inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3 h-3" />
                <span>Add Condition</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="text-slate-500">Sort:</label>
              <select
                value={sortField}
                onChange={(e) => setSortField(e.target.value)}
                className="px-2 py-1 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="">Default order</option>
                {fields
                  .filter((f) => f.sortable)
                  .map((f) => (
                    <option key={f.field} value={f.field}>
                      {f.label}
                    </option>
                  ))}
              </select>
              <select
                value={sortDir}
                onChange={(e) => setSortDir(e.target.value as 'asc' | 'desc')}
                className="px-2 py-1 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="asc">Ascending</option>
                <option value="desc">Descending</option>
              </select>
              <label className="text-slate-500 ml-2">Group by:</label>
              <select
                value={groupBy}
                onChange={(e) => setGroupBy(e.target.value)}
                className="px-2 py-1 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="">None</option>
                {fields
                  .filter((f) => f.groupable)
                  .map((f) => (
                    <option key={f.field} value={f.field}>
                      {f.label}
                    </option>
                  ))}
              </select>
            </div>
          </div>

          {conditions.map((cond, idx) => (
            <div key={idx} className="flex flex-wrap items-center gap-2">
              <select
                value={cond.field}
                onChange={(e) =>
                  setConditions((prev) =>
                    prev.map((c, i) => (i === idx ? { ...c, field: e.target.value } : c))
                  )
                }
                className="px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                {fields.map((f) => (
                  <option key={f.field} value={f.field}>
                    {f.label}
                  </option>
                ))}
              </select>
              <select
                value={cond.operator}
                onChange={(e) =>
                  setConditions((prev) =>
                    prev.map((c, i) =>
                      i === idx ? { ...c, operator: e.target.value as FilterOperator } : c
                    )
                  )
                }
                className="px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                {OPERATOR_OPTIONS.map((op) => (
                  <option key={op.value} value={op.value}>
                    {op.label}
                  </option>
                ))}
              </select>
              {cond.operator !== 'is_null' && cond.operator !== 'is_not_null' && (
                <input
                  type="text"
                  value={String(cond.value ?? '')}
                  onChange={(e) =>
                    setConditions((prev) =>
                      prev.map((c, i) => (i === idx ? { ...c, value: e.target.value } : c))
                    )
                  }
                  placeholder="Value"
                  className="px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 w-44"
                />
              )}
              <button
                type="button"
                onClick={() => setConditions((prev) => prev.filter((_, i) => i !== idx))}
                className="p-1.5 text-slate-400 hover:text-red-600 cursor-pointer"
                aria-label="Remove condition"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Feedback Banners */}
      {error && (
        <div className="px-4 py-2.5 text-xs text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/30 border-b border-red-200 dark:border-red-900">
          {error}
        </div>
      )}
      {notice && (
        <div className="px-4 py-2.5 text-xs text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/30 border-b border-emerald-200 dark:border-emerald-900">
          {notice}
        </div>
      )}

      {/* Authorized Group Aggregates */}
      {result && result.groups.length > 0 && (
        <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center gap-4 text-xs text-slate-600 dark:text-slate-300">
          <span className="font-medium text-slate-900 dark:text-white">Authorized group totals:</span>
          {result.groups.map((g) => (
            <span key={g.key} className="font-mono tabular-nums">
              {g.key}: <strong>{g.count}</strong>
            </span>
          ))}
        </div>
      )}

      {/* Results Table */}
      <div className="overflow-x-auto">
        {loading ? (
          <div className="p-8 text-center text-xs text-slate-500">Running authorized server query...</div>
        ) : !result || result.items.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No authorized {entityType.toLowerCase().replace('_', ' ')} match the active filter criteria.
          </div>
        ) : (
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 text-slate-600 dark:text-slate-400">
                {result.columns.map((col) => {
                  const spec = fields.find((f) => f.field === col);
                  return (
                    <th key={col} className="px-4 py-2.5 font-medium whitespace-nowrap">
                      {spec?.label || col}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {result.items.map((row) => (
                <tr key={String(row.id)} className="hover:bg-slate-50 dark:hover:bg-slate-900/40">
                  {result.columns.map((col) => (
                    <td key={col} className="px-4 py-2.5 text-slate-800 dark:text-slate-200 font-mono tabular-nums">
                      {typeof row[col] === 'boolean'
                        ? row[col]
                          ? 'Yes'
                          : 'No'
                        : row[col] === null || row[col] === undefined || row[col] === ''
                          ? '—'
                          : String(row[col])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Pagination & Authorized Total */}
      {result && (
        <div className="px-4 py-2.5 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500">
          <span className="font-mono tabular-nums">
            Showing {result.items.length} of {result.totalAuthorizedMatches} authorized records · Page {result.page} of {result.totalPages}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={result.page <= 1}
              onClick={() => {
                const nextP = Math.max(1, result.page - 1);
                setPage(nextP);
                void runQuery(buildQuery(nextP));
              }}
              className="px-2.5 py-1 border border-slate-300 dark:border-slate-700 disabled:opacity-40 cursor-pointer"
            >
              Previous
            </button>
            <button
              type="button"
              disabled={result.page >= result.totalPages}
              onClick={() => {
                const nextP = Math.min(result.totalPages, result.page + 1);
                setPage(nextP);
                void runQuery(buildQuery(nextP));
              }}
              className="px-2.5 py-1 border border-slate-300 dark:border-slate-700 disabled:opacity-40 cursor-pointer"
            >
              Next
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
