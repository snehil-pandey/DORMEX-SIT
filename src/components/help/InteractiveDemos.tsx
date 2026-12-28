/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Interactive Simulated Demos (Synthetic Data Only · Zero DB Writes).
 *
 * Strict Safety Invariant:
 * - Never writes to Firestore, RTDB, or backend APIs.
 * - Never creates Firebase Auth users or touches real institutional records.
 * - Always displays a clear "SIMULATION — Synthetic Data Only" banner.
 */

import React, { useMemo, useState } from 'react';
import { Building2, CheckCircle2, Code2, GraduationCap, Play, RotateCcw, Shield, Users } from 'lucide-react';
import { explainError } from '../../help/errorCatalog';
import { ErrorExplanationCard } from './ErrorExplanationCard';

type DemoTab = 'owner' | 'admin' | 'student' | 'developer';

const SimulationBanner: React.FC = () => (
  <div className="border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 px-4 py-2.5 text-xs text-amber-950 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2">
    <span className="font-mono uppercase tracking-wider font-semibold">
      SIMULATION · Synthetic Data Only · Zero Writes to Live Databases
    </span>
    <span>Changes stay strictly in this browser tab and reset on refresh.</span>
  </div>
);

interface SimInstitution {
  name: string;
  slug: string;
  status: 'DRAFT' | 'PENDING_REVIEW' | 'ACTIVE';
  adminEmail: string;
}

const PlatformOwnerDemo: React.FC = () => {
  const [name, setName] = useState('Example Engineering College');
  const [slug, setSlug] = useState('example-eng');
  const [adminEmail, setAdminEmail] = useState('warden@example-eng.edu');
  const [institutions, setInstitutions] = useState<SimInstitution[]>([
    {
      name: 'Synthetic Campus North',
      slug: 'campus-north',
      status: 'ACTIVE',
      adminEmail: 'chief@campus-north.example',
    },
  ]);
  const [feedback, setFeedback] = useState<string | null>(null);

  const normalizedSlug = slug.trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
  const slugTaken = institutions.some((i) => i.slug === normalizedSlug);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !normalizedSlug || !adminEmail.trim()) {
      setFeedback('Fill in campus name, lowercase slug, and admin email.');
      return;
    }
    if (slugTaken) {
      setFeedback(`Slug "${normalizedSlug}" is already in use in this simulation. Choose a unique slug.`);
      return;
    }
    setInstitutions((prev) => [
      { name: name.trim(), slug: normalizedSlug, status: 'PENDING_REVIEW', adminEmail: adminEmail.trim() },
      ...prev,
    ]);
    setFeedback(`Simulated onboarding request created for /i/${normalizedSlug} (no real institution was written).`);
    setName('');
    setSlug('');
  };

  const activate = (targetSlug: string) => {
    setInstitutions((prev) =>
      prev.map((item) => (item.slug === targetSlug ? { ...item, status: 'ACTIVE' } : item))
    );
    setFeedback(`Simulated approval completed: /i/${targetSlug} is now ACTIVE in this local sandbox.`);
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <form onSubmit={handleSubmit} className="border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
          <p className="font-serif text-lg text-stone-950 dark:text-white">
            1. Propose an institution onboarding request
          </p>
          <label className="block space-y-1 text-xs">
            <span className="font-mono uppercase tracking-wider text-stone-500">Institution Name</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-3 py-2 border border-stone-300 dark:border-slate-700 bg-transparent text-stone-900 dark:text-white"
              placeholder="e.g. Example Engineering College"
            />
          </label>
          <label className="block space-y-1 text-xs">
            <span className="font-mono uppercase tracking-wider text-stone-500">
              URL Slug (becomes /i/{normalizedSlug || 'slug'})
            </span>
            <input
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              className="w-full px-3 py-2 border border-stone-300 dark:border-slate-700 bg-transparent font-mono text-stone-900 dark:text-white"
              placeholder="lowercase-with-hyphens"
            />
          </label>
          <label className="block space-y-1 text-xs">
            <span className="font-mono uppercase tracking-wider text-stone-500">First Admin Email (synthetic)</span>
            <input
              value={adminEmail}
              onChange={(e) => setAdminEmail(e.target.value)}
              className="w-full px-3 py-2 border border-stone-300 dark:border-slate-700 bg-transparent text-stone-900 dark:text-white"
            />
          </label>
          <button
            type="submit"
            className="px-4 py-2 bg-[#1E3A8A] hover:bg-[#172D6B] text-white text-xs font-medium cursor-pointer"
          >
            Simulate Request Submission
          </button>
          {feedback && (
            <p className="text-xs text-stone-700 dark:text-stone-300 bg-stone-50 dark:bg-slate-950 border border-stone-200 dark:border-slate-800 p-2.5">
              {feedback}
            </p>
          )}
        </form>

        <div className="border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
          <p className="font-serif text-lg text-stone-950 dark:text-white">
            2. Review & activate queue
          </p>
          <div className="divide-y divide-stone-200 dark:divide-slate-800">
            {institutions.map((item) => (
              <div key={item.slug} className="py-3 flex items-center justify-between gap-3 text-xs">
                <div>
                  <p className="font-semibold text-stone-900 dark:text-white">{item.name}</p>
                  <p className="font-mono text-stone-500">/i/{item.slug} · {item.adminEmail}</p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span
                    className={`px-2 py-0.5 font-mono text-[10px] uppercase border ${
                      item.status === 'ACTIVE'
                        ? 'border-emerald-300 text-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 dark:text-emerald-300'
                        : 'border-amber-300 text-amber-800 bg-amber-50 dark:bg-amber-950/30 dark:text-amber-300'
                    }`}
                  >
                    {item.status}
                  </span>
                  {item.status !== 'ACTIVE' && (
                    <button
                      type="button"
                      onClick={() => activate(item.slug)}
                      className="px-2.5 py-1 bg-stone-900 dark:bg-white text-white dark:text-stone-900 text-[11px] font-medium cursor-pointer"
                    >
                      Approve
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
          <p className="text-[11px] text-stone-500">
            In production, this happens in /dev/requests and /dev/institutions with a mandatory audit reason.
          </p>
        </div>
      </div>
    </div>
  );
};

const InstitutionAdminDemo: React.FC = () => {
  const [standardCount, setStandardCount] = useState(14);
  const [priorityCount, setPriorityCount] = useState(2);
  const [priorityWindowOpen, setPriorityWindowOpen] = useState(true);
  const [csvText, setCsvText] = useState(
    'name,email,regNo\nAarav Example,aarav@campus.example,SYN001\nDiya Example,diya@campus.example,SYN002\nDuplicate Row,aarav@campus.example,SYN001'
  );
  const [simMessage, setSimMessage] = useState<string | null>(null);

  const totalAdmitted = standardCount + priorityCount;
  const maxTotal = 20;
  const maxStandard = 15;
  const maxPriority = 5;

  const admitStandard = () => {
    if (totalAdmitted >= maxTotal) {
      setSimMessage('Blocked: Total cycle limit (20) reached.');
      return;
    }
    if (priorityWindowOpen && standardCount >= maxStandard) {
      setSimMessage(
        'Blocked by 20/15/5 Rule: Standard pool (15) is full while Priority Window is OPEN. The remaining priority slots stay protected.'
      );
      return;
    }
    setStandardCount((c) => c + 1);
    setSimMessage('Admitted 1 Standard student in this simulation.');
  };

  const admitPriority = () => {
    if (totalAdmitted >= maxTotal) {
      setSimMessage('Blocked: Total cycle limit (20) reached.');
      return;
    }
    if (priorityCount >= maxPriority && priorityWindowOpen) {
      setSimMessage('Blocked: Priority pool (5) is already full.');
      return;
    }
    setPriorityCount((c) => c + 1);
    setSimMessage('Admitted 1 Priority student in this simulation.');
  };

  const csvAnalysis = useMemo(() => {
    const lines = csvText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return { valid: 0, errors: ['CSV is empty.'] };
    const header = lines[0].toLowerCase().split(',').map((h) => h.trim());
    const required = ['name', 'email', 'regno'];
    const missing = required.filter((r) => !header.includes(r));
    if (missing.length > 0) {
      return { valid: 0, errors: [`Missing required columns: ${missing.join(', ')}`] };
    }
    const emailIdx = header.indexOf('email');
    const regIdx = header.indexOf('regno');
    const seenEmails = new Set<string>();
    const seenRegs = new Set<string>();
    const errors: string[] = [];
    let valid = 0;

    for (let i = 1; i < lines.length; i += 1) {
      const cols = lines[i].split(',').map((c) => c.trim());
      const email = (cols[emailIdx] || '').toLowerCase();
      const reg = (cols[regIdx] || '').toUpperCase();
      if (!email.includes('@')) {
        errors.push(`Row ${i + 1}: invalid email "${email || '(blank)'}"`);
        continue;
      }
      if (!reg) {
        errors.push(`Row ${i + 1}: missing registration number`);
        continue;
      }
      if (seenEmails.has(email) || seenRegs.has(reg)) {
        errors.push(`Row ${i + 1}: duplicate email or registration number (${email} / ${reg})`);
        continue;
      }
      seenEmails.add(email);
      seenRegs.add(reg);
      valid += 1;
    }
    return { valid, errors };
  }, [csvText]);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
      {/* 20 / 15 / 5 Allocation Cycle Simulator */}
      <div className="border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4">
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="font-serif text-lg text-stone-950 dark:text-white">
              20 / 15 / 5 Allocation Cycle Rule
            </p>
            <p className="text-xs text-stone-500">
              Try admitting a Standard student past 15 while the Priority Window is open.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setStandardCount(14);
              setPriorityCount(2);
              setPriorityWindowOpen(true);
              setSimMessage(null);
            }}
            className="text-xs text-stone-500 hover:text-stone-900 dark:hover:text-white inline-flex items-center gap-1 cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" /> Reset
          </button>
        </div>

        <div className="grid grid-cols-3 gap-2.5 text-center font-mono">
          <div className="border border-stone-200 dark:border-slate-800 p-3">
            <p className="text-xl font-semibold text-stone-950 dark:text-white">{standardCount}/{maxStandard}</p>
            <p className="text-[10px] uppercase text-stone-500 mt-1">Standard (75%)</p>
          </div>
          <div className="border border-stone-200 dark:border-slate-800 p-3">
            <p className="text-xl font-semibold text-[#1E3A8A] dark:text-blue-400">{priorityCount}/{maxPriority}</p>
            <p className="text-[10px] uppercase text-stone-500 mt-1">Priority (25%)</p>
          </div>
          <div className="border border-stone-200 dark:border-slate-800 p-3">
            <p className="text-xl font-semibold text-stone-950 dark:text-white">{totalAdmitted}/{maxTotal}</p>
            <p className="text-[10px] uppercase text-stone-500 mt-1">Total Cap</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={admitStandard}
            className="px-3 py-1.5 bg-[#1E3A8A] hover:bg-[#172D6B] text-white text-xs font-medium cursor-pointer"
          >
            Admit Standard (+1)
          </button>
          <button
            type="button"
            onClick={admitPriority}
            className="px-3 py-1.5 border border-[#1E3A8A] text-[#1E3A8A] dark:text-blue-400 dark:border-blue-500 text-xs font-medium cursor-pointer"
          >
            Admit Priority (+1)
          </button>
          <button
            type="button"
            onClick={() => {
              setPriorityWindowOpen((open) => !open);
              setSimMessage(
                priorityWindowOpen
                  ? 'Priority Window CLOSED: unused priority slots are now released to the general pool (max still 20).'
                  : 'Priority Window RE-OPENED: remaining priority places are protected again.'
              );
            }}
            className="px-3 py-1.5 border border-stone-300 dark:border-slate-700 text-xs font-medium text-stone-800 dark:text-stone-200 cursor-pointer"
          >
            {priorityWindowOpen ? 'Close Priority Window' : 'Open Priority Window'}
          </button>
        </div>

        {simMessage && (
          <p className="text-xs border border-stone-200 dark:border-slate-800 bg-[#FBF9F5] dark:bg-slate-950 p-3 text-stone-800 dark:text-stone-200">
            {simMessage}
          </p>
        )}
      </div>

      {/* CSV Dry-Run Validator */}
      <div className="border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
        <p className="font-serif text-lg text-stone-950 dark:text-white">
          Student CSV Dry-Run Checker
        </p>
        <p className="text-xs text-stone-500">
          Edit rows below to see how missing columns, bad emails, and duplicates are caught before importing.
        </p>
        <textarea
          value={csvText}
          onChange={(e) => setCsvText(e.target.value)}
          rows={5}
          className="w-full p-2.5 font-mono text-xs border border-stone-300 dark:border-slate-700 bg-stone-50 dark:bg-slate-950 text-stone-900 dark:text-stone-100"
        />
        <div className="text-xs space-y-1.5">
          <p className="font-medium text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>{csvAnalysis.valid} valid synthetic row(s) ready</span>
          </p>
          {csvAnalysis.errors.map((err, i) => (
            <p key={i} className="text-amber-800 dark:text-amber-300 font-mono text-[11px]">
              · {err}
            </p>
          ))}
        </div>
      </div>
    </div>
  );
};

interface SimComplaint {
  id: string;
  category: string;
  summary: string;
  status: 'SUBMITTED' | 'IN_PROGRESS' | 'RESOLVED';
}

const StudentDemo: React.FC = () => {
  const [category, setCategory] = useState('Electrical');
  const [summary, setSummary] = useState('Desk lamp socket loose in Room B-204');
  const [complaints, setComplaints] = useState<SimComplaint[]>([
    {
      id: 'SIM-REQ-101',
      category: 'Plumbing',
      summary: 'Washbasin tap dripping gently',
      status: 'IN_PROGRESS',
    },
  ]);

  const submitComplaint = (e: React.FormEvent) => {
    e.preventDefault();
    if (!summary.trim()) return;
    setComplaints((prev) => [
      {
        id: `SIM-REQ-${101 + prev.length + 1}`,
        category,
        summary: summary.trim(),
        status: 'SUBMITTED',
      },
      ...prev,
    ]);
    setSummary('');
  };

  const advanceStatus = (id: string) => {
    setComplaints((prev) =>
      prev.map((c) =>
        c.id !== id
          ? c
          : {
              ...c,
              status:
                c.status === 'SUBMITTED'
                  ? 'IN_PROGRESS'
                  : c.status === 'IN_PROGRESS'
                    ? 'RESOLVED'
                    : 'RESOLVED',
            }
      )
    );
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
      <div className="border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4">
        <p className="font-serif text-lg text-stone-950 dark:text-white">
          Sample Student Accommodation Card
        </p>
        <div className="border border-stone-200 dark:border-slate-800 bg-[#FBF9F5] dark:bg-slate-950 p-4 grid grid-cols-2 gap-3 text-xs">
          <div>
            <p className="font-mono text-[10px] uppercase text-stone-500">Resident (Synthetic)</p>
            <p className="font-semibold text-stone-900 dark:text-white mt-0.5">Sample Resident</p>
          </div>
          <div>
            <p className="font-mono text-[10px] uppercase text-stone-500">Allotment Status</p>
            <p className="font-semibold text-emerald-800 dark:text-emerald-300 mt-0.5">CONFIRMED</p>
          </div>
          <div>
            <p className="font-mono text-[10px] uppercase text-stone-500">Residence</p>
            <p className="text-stone-800 dark:text-stone-200 mt-0.5">Sample Block B</p>
          </div>
          <div>
            <p className="font-mono text-[10px] uppercase text-stone-500">Room / Bed</p>
            <p className="text-stone-800 dark:text-stone-200 mt-0.5">Room 204 · Cot 2</p>
          </div>
        </div>
        <form onSubmit={submitComplaint} className="space-y-3 pt-1">
          <p className="text-xs font-semibold text-stone-900 dark:text-white">
            Simulate submitting a request / complaint
          </p>
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="w-full px-3 py-2 text-xs border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-stone-900 dark:text-white"
          >
            <option value="Electrical">Electrical</option>
            <option value="Plumbing">Plumbing</option>
            <option value="Furniture">Furniture</option>
            <option value="Room Change Query">Room Change Query</option>
          </select>
          <input
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder="Describe the issue clearly..."
            className="w-full px-3 py-2 text-xs border border-stone-300 dark:border-slate-700 bg-transparent text-stone-900 dark:text-white"
          />
          <button
            type="submit"
            className="px-4 py-2 bg-[#1E3A8A] hover:bg-[#172D6B] text-white text-xs font-medium cursor-pointer"
          >
            Submit Simulated Request
          </button>
        </form>
      </div>

      <div className="border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
        <p className="font-serif text-lg text-stone-950 dark:text-white">
          Simulated Request Tracking
        </p>
        <div className="divide-y divide-stone-200 dark:divide-slate-800">
          {complaints.map((c) => (
            <div key={c.id} className="py-3 flex items-start justify-between gap-3 text-xs">
              <div className="space-y-0.5">
                <p className="font-mono text-[10px] text-stone-500">
                  {c.id} · {c.category}
                </p>
                <p className="text-stone-900 dark:text-white font-medium">{c.summary}</p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className="px-2 py-0.5 border border-stone-300 dark:border-slate-700 font-mono text-[10px] uppercase">
                  {c.status.replace('_', ' ')}
                </span>
                {c.status !== 'RESOLVED' && (
                  <button
                    type="button"
                    onClick={() => advanceStatus(c.id)}
                    className="text-[11px] text-[#1E3A8A] dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    Next stage
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

type SimulatedScenarioKey = 'demo-slug' | 'text-404' | 'html-fallback' | 'http-500' | 'css-mime';

const DEV_SCENARIOS: Record<
  SimulatedScenarioKey,
  {
    label: string;
    httpStatus: number;
    contentType: string;
    format: string;
    endpoint: string;
    message: string;
    code: string;
    safeSnippet: string;
    correlationId?: string;
    institutionSlug?: string;
  }
> = {
  'demo-slug': {
    label: 'Portal Not Found ("demo")',
    httpStatus: 404,
    contentType: 'application/json',
    format: 'json',
    endpoint: '/api/v1/public/institutions/demo',
    message: "No active institutional portal found for 'demo'.",
    code: 'INSTITUTION_NOT_FOUND',
    safeSnippet: '{"ok":false,"error":{"code":"INSTITUTION_NOT_FOUND"}}',
    institutionSlug: 'demo',
  },
  'text-404': {
    label: 'Plain Text 404 ("The page c...")',
    httpStatus: 404,
    contentType: 'text/plain; charset=utf-8',
    format: 'text',
    endpoint: '/api/v1/developer/control-plane/operations',
    message: 'Unexpected token \'T\', "The page c"... is not valid JSON',
    code: 'ROUTE_NOT_FOUND_TEXT',
    safeSnippet: 'The page could not be found',
  },
  'html-fallback': {
    label: 'HTML SPA Fallback for API',
    httpStatus: 200,
    contentType: 'text/html; charset=utf-8',
    format: 'html',
    endpoint: '/api/v1/missing-endpoint',
    message: 'The server returned an HTML page instead of structured JSON data.',
    code: 'UNEXPECTED_HTML_RESPONSE',
    safeSnippet: '<!doctype html><html lang="en">...',
  },
  'http-500': {
    label: 'HTTP 500 with Correlation ID',
    httpStatus: 500,
    contentType: 'application/json',
    format: 'json',
    endpoint: '/api/v1/developer/control-plane/overview',
    message: 'An unexpected server error occurred. Reference ID: req_sim_9a82f1.',
    code: 'INTERNAL_SERVER_ERROR',
    correlationId: 'req_sim_9a82f1',
    safeSnippet: '{"ok":false,"correlationId":"req_sim_9a82f1"}',
  },
  'css-mime': {
    label: 'CSS Blocked (text/plain MIME)',
    httpStatus: 404,
    contentType: 'text/plain',
    format: 'text',
    endpoint: '/assets/index-oldhash.css',
    message:
      "Refused to apply style from '/assets/index-oldhash.css' because its MIME type ('text/plain') is not a supported stylesheet MIME type.",
    code: 'UNEXPECTED_TEXT_RESPONSE',
    safeSnippet: 'The page could not be found',
  },
};

const DeveloperDemo: React.FC = () => {
  const [scenarioKey, setScenarioKey] = useState<SimulatedScenarioKey>('text-404');
  const scenario = DEV_SCENARIOS[scenarioKey];
  // Sanity-check explanation generation uses developer audience
  const previewTitle = explainError(scenario, 'PLATFORM_DEVELOPER').title;

  return (
    <div className="space-y-4">
      <div className="border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
        <p className="font-serif text-lg text-stone-950 dark:text-white">
          API Response & Error Translation Simulator
        </p>
        <p className="text-xs text-stone-600 dark:text-stone-400">
          Pick a realistic failure scenario to see how our safe parser and 8-question error translator explain it to developers—without triggering real errors.
        </p>
        <div className="flex flex-wrap gap-2">
          {(Object.keys(DEV_SCENARIOS) as SimulatedScenarioKey[]).map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => setScenarioKey(key)}
              className={`px-3 py-1.5 text-xs border cursor-pointer ${
                scenarioKey === key
                  ? 'border-[#1E3A8A] bg-[#1E3A8A] text-white'
                  : 'border-stone-300 dark:border-slate-700 text-stone-800 dark:text-stone-200 hover:border-stone-900'
              }`}
            >
              {DEV_SCENARIOS[key].label}
            </button>
          ))}
        </div>
        <div className="text-[11px] font-mono text-stone-500 flex flex-wrap gap-4 pt-1">
          <span>Simulated Endpoint: {scenario.endpoint}</span>
          <span>Status: {scenario.httpStatus}</span>
          <span>Content-Type: {scenario.contentType}</span>
          <span>Translated: {previewTitle}</span>
        </div>
      </div>

      <ErrorExplanationCard
        error={scenario}
        role="PLATFORM_DEVELOPER"
        routePath="/help"
        compact
      />
    </div>
  );
};

export const InteractiveDemos: React.FC<{
  initialDemo?: DemoTab;
}> = ({ initialDemo = 'owner' }) => {
  const [active, setActive] = useState<DemoTab>(initialDemo);

  const tabs: Array<{ id: DemoTab; label: string; Icon: React.FC<{ className?: string }> }> = [
    { id: 'owner', label: 'Platform Owner', Icon: Shield },
    { id: 'admin', label: 'Institution Admin', Icon: Building2 },
    { id: 'student', label: 'Student Portal', Icon: GraduationCap },
    { id: 'developer', label: 'Developer Diagnostics', Icon: Code2 },
  ];

  return (
    <div className="space-y-4">
      <SimulationBanner />

      <div className="flex flex-wrap gap-2 border-b border-stone-200 dark:border-slate-800 pb-3">
        {tabs.map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setActive(id)}
            className={`px-3.5 py-2 text-xs font-medium inline-flex items-center gap-1.5 border cursor-pointer ${
              active === id
                ? 'border-[#1E3A8A] bg-[#1E3A8A] text-white'
                : 'border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-stone-800 dark:text-stone-200 hover:border-stone-900'
            }`}
          >
            <Icon className="w-3.5 h-3.5" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      <div className="pt-1">
        {active === 'owner' && <PlatformOwnerDemo />}
        {active === 'admin' && <InstitutionAdminDemo />}
        {active === 'student' && <StudentDemo />}
        {active === 'developer' && <DeveloperDemo />}
      </div>

      <p className="text-[11px] text-stone-500 flex items-center gap-1.5 pt-2">
        <Play className="w-3 h-3" />
        <span>
          All four simulations execute purely in local React state. They never modify real institutions, students, Firebase Auth users, Firestore, or RTDB.
        </span>
      </p>
      <p className="text-[11px] text-stone-500 flex items-center gap-1.5">
        <Users className="w-3 h-3" />
        <span>
          Tip: Need to test a real onboarding flow? Authorized admins should use the actual workspace routes listed in Guides &amp; FAQ.
        </span>
      </p>
    </div>
  );
};
