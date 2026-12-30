import React, { Component, ErrorInfo, ReactNode } from 'react';
import { forceReloadLatestVersion, isChunkLoadError } from '../lib/chunkRecovery';

interface ChunkErrorBoundaryProps {
  children: ReactNode;
  label?: string;
}

interface ChunkErrorBoundaryState {
  hasError: boolean;
  isChunkError: boolean;
  errorMessage: string;
  reloading: boolean;
}

export class ChunkErrorBoundary extends Component<
  ChunkErrorBoundaryProps,
  ChunkErrorBoundaryState
> {
  constructor(props: ChunkErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      isChunkError: false,
      errorMessage: '',
      reloading: false,
    };
  }

  static getDerivedStateFromError(error: Error): ChunkErrorBoundaryState {
    const chunkFailure = isChunkLoadError(error);
    return {
      hasError: true,
      isChunkError: chunkFailure,
      errorMessage: error?.message || 'Unexpected rendering error.',
      reloading: false,
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Keep genuine runtime diagnostics visible in browser console without hiding errors.
    console.error(
      `[ChunkErrorBoundary${this.props.label ? `:${this.props.label}` : ''}]`,
      error,
      info.componentStack
    );
  }

  private handleReloadLatest = async (): Promise<void> => {
    this.setState({ reloading: true });
    await forceReloadLatestVersion();
  };

  private handleResetBoundary = (): void => {
    this.setState({
      hasError: false,
      isChunkError: false,
      errorMessage: '',
      reloading: false,
    });
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const sectionLabel = this.props.label || 'this page';

    return (
      <div
        role="alert"
        className="min-h-[320px] w-full flex items-center justify-center p-6 bg-[#FBF9F5] dark:bg-[#0B1120] text-slate-900 dark:text-slate-100"
      >
        <div className="max-w-lg w-full border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 rounded-md p-6 shadow-sm space-y-4">
          <div className="space-y-1.5">
            <p className="text-xs font-mono uppercase tracking-wider text-amber-700 dark:text-amber-400">
              {this.state.isChunkError ? 'App Update Detected' : 'Unable to Render View'}
            </p>
            <h2 className="text-lg font-semibold tracking-tight">
              {this.state.isChunkError
                ? `A newer version of ${sectionLabel} is available`
                : `Something went wrong while loading ${sectionLabel}`}
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              {this.state.isChunkError
                ? 'Your browser tried to load a module or stylesheet from an older deployment that has since been replaced. Reload to clear stale cached files and load the latest deployed version.'
                : 'An unexpected error interrupted this screen. You can retry rendering or reload the latest version of the application.'}
            </p>
          </div>

          {this.state.errorMessage && (
            <pre className="text-[11px] font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded p-3 overflow-x-auto text-slate-600 dark:text-slate-400 whitespace-pre-wrap break-words">
              {this.state.errorMessage}
            </pre>
          )}

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="button"
              onClick={this.handleReloadLatest}
              disabled={this.state.reloading}
              className="px-4 py-2 text-sm font-medium rounded bg-slate-900 text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white disabled:opacity-60 cursor-pointer"
            >
              {this.state.reloading ? 'Reloading latest version...' : 'Reload Latest Version'}
            </button>
            {!this.state.isChunkError && (
              <button
                type="button"
                onClick={this.handleResetBoundary}
                className="px-4 py-2 text-sm font-medium rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                Try Again
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }
}
