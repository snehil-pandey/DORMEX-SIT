/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Contextual Help Primitives & Role-Specific Guided Walkthroughs.
 * Walkthrough progress is stored strictly in `localStorage` (zero DB writes),
 * never blocks core usage, and is skippable, resumable, and restartable.
 */

import React, { useEffect, useState } from 'react';
import { ArrowRight, BookOpen, CheckCircle2, Compass, HelpCircle, RotateCcw, X } from 'lucide-react';
import { HelpAudienceRole, ROLE_WALKTHROUGHS } from '../../help/helpDocs';

export const ContextualHelpTip: React.FC<{
  label: string;
  explanation: string;
  onLearnMore?: () => void;
}> = ({ label, explanation, onLearnMore }) => {
  const [open, setOpen] = useState(false);

  return (
    <span className="inline-flex items-center gap-1 align-middle relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={`Help: ${label}`}
        aria-expanded={open}
        className="text-stone-400 hover:text-[#1E3A8A] dark:hover:text-blue-400 cursor-pointer"
      >
        <HelpCircle className="w-3.5 h-3.5" />
      </button>
      {open && (
        <span className="absolute z-30 left-0 top-6 w-64 sm:w-72 border border-stone-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-3 shadow-lg text-left text-xs text-stone-700 dark:text-stone-300 space-y-1.5">
          <span className="flex items-start justify-between gap-2">
            <span className="font-semibold text-stone-900 dark:text-white">{label}</span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="text-stone-400 hover:text-stone-900 dark:hover:text-white cursor-pointer"
              aria-label="Close help tip"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </span>
          <span className="block leading-relaxed">{explanation}</span>
          {onLearnMore && (
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onLearnMore();
              }}
              className="text-[#1E3A8A] dark:text-blue-400 hover:underline font-medium cursor-pointer"
            >
              Open full guide
            </button>
          )}
        </span>
      )}
    </span>
  );
};

export const ContextualHelpBanner: React.FC<{
  title: string;
  description: string;
  tips?: string[];
  actionLabel?: string;
  onAction?: () => void;
}> = ({ title, description, tips, actionLabel, onAction }) => (
  <div className="border border-stone-200 dark:border-slate-800 bg-[#FBF9F5] dark:bg-slate-900/60 px-4 py-3.5 text-xs space-y-2">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex items-start gap-2.5">
        <BookOpen className="w-4 h-4 text-[#1E3A8A] dark:text-blue-400 shrink-0 mt-0.5" />
        <div className="space-y-1">
          <p className="font-semibold text-stone-900 dark:text-white">{title}</p>
          <p className="text-stone-600 dark:text-stone-300 leading-relaxed">{description}</p>
        </div>
      </div>
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          className="text-[#1E3A8A] dark:text-blue-400 hover:underline font-medium whitespace-nowrap cursor-pointer"
        >
          {actionLabel}
        </button>
      )}
    </div>
    {tips && tips.length > 0 && (
      <ul className="pl-6 list-disc space-y-1 text-stone-600 dark:text-stone-400">
        {tips.map((t, i) => (
          <li key={i}>{t}</li>
        ))}
      </ul>
    )}
  </div>
);

interface StoredWalkthroughProgress {
  dismissed: boolean;
  completedStepIds: string[];
  currentStepIndex: number;
}

const STORAGE_PREFIX = 'dormex_help_walkthrough_v1:';

function readProgress(role: HelpAudienceRole): StoredWalkthroughProgress {
  if (typeof window === 'undefined') {
    return { dismissed: false, completedStepIds: [], currentStepIndex: 0 };
  }
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${role}`);
    if (!raw) return { dismissed: false, completedStepIds: [], currentStepIndex: 0 };
    const parsed = JSON.parse(raw) as Partial<StoredWalkthroughProgress>;
    return {
      dismissed: Boolean(parsed.dismissed),
      completedStepIds: Array.isArray(parsed.completedStepIds) ? parsed.completedStepIds : [],
      currentStepIndex: typeof parsed.currentStepIndex === 'number' ? parsed.currentStepIndex : 0,
    };
  } catch {
    return { dismissed: false, completedStepIds: [], currentStepIndex: 0 };
  }
}

function writeProgress(role: HelpAudienceRole, progress: StoredWalkthroughProgress): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(`${STORAGE_PREFIX}${role}`, JSON.stringify(progress));
  } catch {
    // Ignore storage quota errors safely
  }
}

export const RoleWalkthroughCard: React.FC<{
  role: HelpAudienceRole;
  onNavigate?: (path: string) => void;
  forceExpanded?: boolean;
}> = ({ role, onNavigate, forceExpanded = false }) => {
  const walkthrough = ROLE_WALKTHROUGHS[role];
  const [progress, setProgress] = useState<StoredWalkthroughProgress>(() => readProgress(role));

  useEffect(() => {
    setProgress(readProgress(role));
  }, [role]);

  const update = (next: StoredWalkthroughProgress) => {
    setProgress(next);
    writeProgress(role, next);
  };

  if (progress.dismissed && !forceExpanded) {
    return (
      <div className="flex items-center justify-between gap-3 border border-dashed border-stone-300 dark:border-slate-700 px-3.5 py-2 text-xs text-stone-600 dark:text-stone-400">
        <span>Quick walkthrough hidden for {walkthrough.title}.</span>
        <button
          type="button"
          onClick={() => update({ dismissed: false, completedStepIds: [], currentStepIndex: 0 })}
          className="inline-flex items-center gap-1 text-[#1E3A8A] dark:text-blue-400 hover:underline font-medium cursor-pointer"
        >
          <RotateCcw className="w-3 h-3" />
          <span>Restart guide</span>
        </button>
      </div>
    );
  }

  const allDone = walkthrough.steps.every((s) => progress.completedStepIds.includes(s.id));
  const clampedIdx = Math.min(Math.max(progress.currentStepIndex, 0), walkthrough.steps.length - 1);
  const activeStep = walkthrough.steps[clampedIdx];

  const markStepDone = (stepId: string) => {
    const completed = Array.from(new Set([...progress.completedStepIds, stepId]));
    const nextIdx = Math.min(clampedIdx + 1, walkthrough.steps.length - 1);
    update({ dismissed: false, completedStepIds: completed, currentStepIndex: nextIdx });
  };

  return (
    <div className="border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-0.5">
          <p className="text-[11px] font-mono uppercase tracking-wider text-[#1E3A8A] dark:text-blue-400 flex items-center gap-1.5">
            <Compass className="w-3.5 h-3.5" />
            <span>
              Guided Walkthrough · {progress.completedStepIds.length}/{walkthrough.steps.length} done
            </span>
          </p>
          <h4 className="font-serif text-lg text-stone-950 dark:text-white">{walkthrough.title}</h4>
          <p className="text-xs text-stone-600 dark:text-stone-400">{walkthrough.subtitle}</p>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          {progress.completedStepIds.length > 0 && (
            <button
              type="button"
              onClick={() => update({ dismissed: false, completedStepIds: [], currentStepIndex: 0 })}
              className="text-xs text-stone-500 hover:text-stone-900 dark:hover:text-white inline-flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Restart</span>
            </button>
          )}
          {!forceExpanded && (
            <button
              type="button"
              onClick={() => update({ ...progress, dismissed: true })}
              className="text-xs text-stone-500 hover:text-stone-900 dark:hover:text-white underline cursor-pointer"
            >
              Skip
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
        {walkthrough.steps.map((step, index) => {
          const done = progress.completedStepIds.includes(step.id);
          const isCurrent = index === clampedIdx;
          return (
            <button
              key={step.id}
              type="button"
              onClick={() => update({ ...progress, currentStepIndex: index })}
              className={`text-left border p-3 transition-colors cursor-pointer ${
                isCurrent
                  ? 'border-[#1E3A8A] bg-[#EEF2FA]/50 dark:border-blue-500 dark:bg-blue-950/25'
                  : 'border-stone-200 dark:border-slate-800 hover:border-stone-400 dark:hover:border-slate-600'
              }`}
            >
              <div className="flex items-center justify-between gap-2 text-[11px] font-mono uppercase tracking-wider text-stone-500 dark:text-slate-400">
                <span>Step {index + 1}</span>
                {done && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />}
              </div>
              <p className="mt-1 text-xs font-semibold text-stone-900 dark:text-white">{step.title}</p>
            </button>
          );
        })}
      </div>

      <div className="border-t border-stone-200 dark:border-slate-800 pt-3 flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-stone-700 dark:text-stone-300 leading-relaxed max-w-2xl">
          {allDone
            ? 'All walkthrough steps completed. You can restart anytime from the Help Center.'
            : activeStep.description}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {!allDone && activeStep.actionPath && onNavigate && (
            <button
              type="button"
              onClick={() => onNavigate(activeStep.actionPath!)}
              className="px-3 py-1.5 border border-stone-300 dark:border-slate-700 text-xs font-medium text-stone-800 dark:text-stone-200 hover:border-stone-900 cursor-pointer inline-flex items-center gap-1"
            >
              <span>{activeStep.actionLabel || 'Open page'}</span>
              <ArrowRight className="w-3 h-3" />
            </button>
          )}
          {!allDone && (
            <button
              type="button"
              onClick={() => markStepDone(activeStep.id)}
              className="px-3 py-1.5 bg-[#1E3A8A] hover:bg-[#172D6B] text-white text-xs font-medium cursor-pointer"
            >
              {progress.completedStepIds.includes(activeStep.id) ? 'Next step' : 'Mark step done'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
