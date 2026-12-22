import fs from 'node:fs';
import path from 'node:path';
import { parse } from '@babel/parser';
import type { File, Node } from '@babel/types';

export const DEFAULT_EXCLUDE_DIRS = new Set([
  'node_modules',
  'dist',
  'dist-server',
  'dev-dist',
  '.data',
  '.git',
  'coverage',
  'test-results',
  'artifacts',
  '.aistudio',
]);

export function parseSourceAst(code: string, filePath: string): File | null {
  try {
    return parse(code, {
      sourceType: 'unambiguous',
      allowReturnOutsideFunction: true,
      errorRecovery: true,
      plugins: ['typescript', 'jsx', 'decorators-legacy'],
      sourceFilename: filePath,
    });
  } catch {
    return null;
  }
}

export function walkAst(
  node: unknown,
  visitor: (current: Node, parent: Node | null, key: string | null) => void,
  parent: Node | null = null,
  parentKey: string | null = null
): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) {
      walkAst(item, visitor, parent, parentKey);
    }
    return;
  }
  const typed = node as Node;
  if (typeof typed.type !== 'string') return;
  visitor(typed, parent, parentKey);

  for (const key of Object.keys(typed)) {
    if (
      key === 'loc' ||
      key === 'start' ||
      key === 'end' ||
      key === 'extra' ||
      key === 'comments'
    ) {
      continue;
    }
    const child = (typed as unknown as Record<string, unknown>)[key];
    if (child && typeof child === 'object') {
      walkAst(child, visitor, typed, key);
    }
  }
}

export function extractTemplateOrStringText(node: Node | null | undefined): {
  kind: 'string' | 'template' | 'none';
  staticText: string;
  hasExpressions: boolean;
} {
  if (!node) return { kind: 'none', staticText: '', hasExpressions: false };
  if (node.type === 'StringLiteral') {
    return { kind: 'string', staticText: node.value, hasExpressions: false };
  }
  if (node.type === 'TemplateLiteral') {
    const quasis = node.quasis.map((q) => q.value.cooked ?? q.value.raw ?? '');
    return {
      kind: 'template',
      staticText: quasis.join('${...}'),
      hasExpressions: node.expressions.length > 0,
    };
  }
  return { kind: 'none', staticText: '', hasExpressions: false };
}

export function collectProjectFiles(
  rootDir: string,
  options: {
    includeTests?: boolean;
    includeScripts?: boolean;
    extensions?: string[];
  } = {}
): string[] {
  const exts = new Set(options.extensions || ['.ts', '.tsx', '.js', '.jsx', '.mjs']);
  const results: string[] = [];

  function walk(dir: string) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (DEFAULT_EXCLUDE_DIRS.has(entry.name)) continue;
      const fullPath = path.join(dir, entry.name);
      const rel = path.relative(rootDir, fullPath).replaceAll('\\', '/');
      if (entry.isDirectory()) {
        if (!options.includeScripts && rel === 'scripts') continue;
        walk(fullPath);
        continue;
      }
      const ext = path.extname(entry.name).toLowerCase();
      if (!exts.has(ext)) continue;
      const isTest = /\.(test|spec|e2e)\.[cm]?[jt]sx?$/i.test(entry.name);
      if (!options.includeTests && isTest) continue;
      results.push(rel);
    }
  }

  walk(rootDir);
  return results.sort();
}

export function redactSensitiveValue(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length <= 8) return '[REDACTED]';
  if (/^mongodb(\+srv)?:\/\//i.test(trimmed)) {
    return trimmed.replace(/\/\/([^:@]+):([^@]+)@/, '//[REDACTED_USER]:[REDACTED_PASS]@');
  }
  return `${trimmed.slice(0, 4)}***[REDACTED]***${trimmed.slice(-2)}`;
}
