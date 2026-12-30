import fs from 'node:fs';
import path from 'node:path';

interface ManifestEntry {
  file: string;
  src?: string;
  isEntry?: boolean;
  isDynamicEntry?: boolean;
  css?: string[];
  assets?: string[];
  imports?: string[];
  dynamicImports?: string[];
}

interface VercelHeaderRule {
  source: string;
  headers: Array<{ key: string; value: string }>;
}

interface VercelRewriteRule {
  source: string;
  destination: string;
}

interface VercelConfig {
  outputDirectory?: string;
  headers?: VercelHeaderRule[];
  rewrites?: VercelRewriteRule[];
}

interface Issue {
  level: 'ERROR' | 'WARN';
  check: string;
  message: string;
}

const repoRoot = process.cwd();
const distDir = path.join(repoRoot, 'dist');
const args = process.argv.slice(2);
const urlArg = args.find((arg) => arg.startsWith('--url='));
const liveUrl = urlArg ? urlArg.slice('--url='.length).replace(/\/+$/, '') : null;
const strictHeaders = args.includes('--strict-headers');

function extractLocalHtmlRefs(html: string): string[] {
  const refs = new Set<string>();
  const attrPattern = /\b(?:src|href)\s*=\s*["']([^"']+)["']/gi;
  for (const match of html.matchAll(attrPattern)) {
    const raw = match[1].trim();
    if (
      !raw ||
      raw.startsWith('http://') ||
      raw.startsWith('https://') ||
      raw.startsWith('//') ||
      raw.startsWith('data:') ||
      raw.startsWith('#') ||
      raw.startsWith('mailto:')
    ) {
      continue;
    }
    const clean = raw.split('?')[0].split('#')[0];
    if (clean.startsWith('/')) {
      refs.add(clean);
    }
  }
  return Array.from(refs);
}

function assertNonEmptyFile(relPath: string, issues: Issue[], check: string): boolean {
  const normalized = relPath.replace(/^\/+/, '');
  const fullPath = path.join(distDir, normalized);
  if (!fs.existsSync(fullPath)) {
    issues.push({
      level: 'ERROR',
      check,
      message: `Missing file in dist/: ${normalized}`,
    });
    return false;
  }
  const stat = fs.statSync(fullPath);
  if (!stat.isFile() || stat.size === 0) {
    issues.push({
      level: 'ERROR',
      check,
      message: `Empty or non-file artifact in dist/: ${normalized}`,
    });
    return false;
  }
  return true;
}

function runLocalChecks(): number {
  const issues: Issue[] = [];
  console.log('[check:assets] Running local dist/ and vercel.json integrity verification...');

  // 1. Validate vercel.json outputDirectory, headers, and SPA rewrite rules
  const vercelPath = path.join(repoRoot, 'vercel.json');
  if (!fs.existsSync(vercelPath)) {
    issues.push({ level: 'ERROR', check: 'vercel.json', message: 'vercel.json not found.' });
  } else {
    const vercelCfg = JSON.parse(fs.readFileSync(vercelPath, 'utf8')) as VercelConfig;
    if (vercelCfg.outputDirectory !== 'dist') {
      issues.push({
        level: 'ERROR',
        check: 'vercel.outputDirectory',
        message: `Expected outputDirectory="dist", got "${vercelCfg.outputDirectory ?? ''}".`,
      });
    }

    const headerRules = vercelCfg.headers ?? [];
    for (const rule of headerRules) {
      const hasGlobalContentType =
        (rule.source === '/(.*)' || rule.source === '/*') &&
        rule.headers.some((h) => h.key.toLowerCase() === 'content-type');
      if (hasGlobalContentType) {
        issues.push({
          level: 'ERROR',
          check: 'vercel.headers',
          message: `Disallowed global Content-Type header found on "${rule.source}".`,
        });
      }
    }

    const assetHeader = headerRules.find((r) => r.source === '/assets/(.*)');
    const assetCacheControl = assetHeader?.headers.find(
      (h) => h.key.toLowerCase() === 'cache-control'
    )?.value;
    if (!assetCacheControl || !assetCacheControl.includes('immutable')) {
      issues.push({
        level: 'ERROR',
        check: 'vercel.headers',
        message: 'Missing immutable Cache-Control header rule for /assets/(.*).',
      });
    }

    for (const noCachePath of [
      '/',
      '/index.html',
      '/sw.js',
      '/registerSW.js',
      '/manifest.webmanifest',
    ]) {
      const rule = headerRules.find((r) => r.source === noCachePath);
      const cc = rule?.headers.find((h) => h.key.toLowerCase() === 'cache-control')?.value;
      if (!cc || !cc.includes('no-store')) {
        issues.push({
          level: 'ERROR',
          check: 'vercel.headers',
          message: `Missing no-store Cache-Control header rule for ${noCachePath}.`,
        });
      }
    }

    const spaRewrite = (vercelCfg.rewrites ?? []).find((r) => r.destination === '/index.html');
    if (!spaRewrite) {
      issues.push({
        level: 'ERROR',
        check: 'vercel.rewrites',
        message: 'Missing SPA fallback rewrite to /index.html.',
      });
    } else {
      for (const requiredToken of [
        'api/',
        'assets/',
        'sw\\.js',
        'registerSW\\.js',
        'workbox-',
        'manifest\\.webmanifest',
      ]) {
        if (!spaRewrite.source.includes(requiredToken)) {
          issues.push({
            level: 'ERROR',
            check: 'vercel.rewrites',
            message: `SPA fallback rewrite must exclude "${requiredToken}" (source: ${spaRewrite.source}).`,
          });
        }
      }
    }
  }

  // 2. Validate dist/index.html references
  const indexPath = path.join(distDir, 'index.html');
  if (!fs.existsSync(indexPath)) {
    issues.push({
      level: 'ERROR',
      check: 'dist/index.html',
      message: 'dist/index.html not found.',
    });
  } else {
    const html = fs.readFileSync(indexPath, 'utf8');
    if (/["']\/src\//.test(html)) {
      issues.push({
        level: 'ERROR',
        check: 'dist/index.html',
        message: 'dist/index.html still references an unbundled /src/ path.',
      });
    }
    const refs = extractLocalHtmlRefs(html);
    if (refs.length === 0) {
      issues.push({
        level: 'ERROR',
        check: 'dist/index.html',
        message: 'No local asset references found in dist/index.html.',
      });
    }
    for (const ref of refs) {
      assertNonEmptyFile(ref, issues, 'dist/index.html');
    }
    console.log(`[check:assets] Verified ${refs.length} asset reference(s) from dist/index.html.`);
  }

  // 3. Validate dist/.vite/manifest.json asset graph
  const manifestPath = path.join(distDir, '.vite', 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    issues.push({
      level: 'ERROR',
      check: 'vite.manifest',
      message:
        'dist/.vite/manifest.json not found. Ensure build.manifest = true in vite.config.ts.',
    });
  } else {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Record<
      string,
      ManifestEntry
    >;
    let checkedFiles = 0;
    for (const [key, entry] of Object.entries(manifest)) {
      if (assertNonEmptyFile(entry.file, issues, `manifest:${key}`)) {
        checkedFiles += 1;
      }
      for (const cssFile of entry.css ?? []) {
        if (assertNonEmptyFile(cssFile, issues, `manifest:${key}:css`)) {
          checkedFiles += 1;
        }
      }
      for (const assetFile of entry.assets ?? []) {
        if (assertNonEmptyFile(assetFile, issues, `manifest:${key}:asset`)) {
          checkedFiles += 1;
        }
      }
      for (const imp of entry.imports ?? []) {
        if (!manifest[imp]) {
          issues.push({
            level: 'ERROR',
            check: `manifest:${key}`,
            message: `Static import "${imp}" missing from manifest.`,
          });
        }
      }
      for (const dyn of entry.dynamicImports ?? []) {
        if (!manifest[dyn]) {
          issues.push({
            level: 'ERROR',
            check: `manifest:${key}`,
            message: `Dynamic import "${dyn}" missing from manifest.`,
          });
        }
      }
    }
    console.log(
      `[check:assets] Verified ${Object.keys(manifest).length} manifest chunk(s) (${checkedFiles} emitted file reference(s)).`
    );
  }

  // 4. Validate CSS url(/assets/...) references inside emitted stylesheets
  const assetsDir = path.join(distDir, 'assets');
  if (fs.existsSync(assetsDir)) {
    const cssFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith('.css'));
    for (const cssFile of cssFiles) {
      const css = fs.readFileSync(path.join(assetsDir, cssFile), 'utf8');
      const urlMatches = css.matchAll(/url\(\s*["']?(\/assets\/[^"')?#]+)["']?\s*\)/gi);
      for (const match of urlMatches) {
        assertNonEmptyFile(match[1], issues, `css:${cssFile}`);
      }
    }
  }

  // 5. Validate web app manifest icons
  const webManifestPath = path.join(distDir, 'manifest.webmanifest');
  if (assertNonEmptyFile('manifest.webmanifest', issues, 'web-manifest')) {
    const webManifest = JSON.parse(fs.readFileSync(webManifestPath, 'utf8')) as {
      icons?: Array<{ src?: string }>;
    };
    for (const icon of webManifest.icons ?? []) {
      if (icon.src && icon.src.startsWith('/')) {
        assertNonEmptyFile(icon.src, issues, 'web-manifest:icon');
      }
    }
  }

  // 6. Validate Service Worker does not precache index.html or register stale navigation fallback
  const swPath = path.join(distDir, 'sw.js');
  if (assertNonEmptyFile('sw.js', issues, 'sw.js')) {
    const swContent = fs.readFileSync(swPath, 'utf8');
    if (/createHandlerBoundToURL\(\s*["']index\.html["']\s*\)/.test(swContent)) {
      issues.push({
        level: 'ERROR',
        check: 'sw.js',
        message:
          'dist/sw.js registers createHandlerBoundToURL("index.html"), which serves stale HTML after deployments.',
      });
    }
    if (/url:\s*["']index\.html["']/.test(swContent)) {
      issues.push({
        level: 'ERROR',
        check: 'sw.js',
        message: 'dist/sw.js precaches index.html; remove HTML from precache globPatterns.',
      });
    }
    console.log(
      '[check:assets] Verified dist/sw.js does not precache index.html or use static navigation fallback.'
    );
  }

  // 7. Ensure workspace prompt attachments are never shipped publicly in dist/assets/aistudio
  const distAiStudioDir = path.join(distDir, 'assets', 'aistudio');
  if (fs.existsSync(distAiStudioDir)) {
    issues.push({
      level: 'ERROR',
      check: 'dist/assets/aistudio',
      message:
        'dist/assets/aistudio exists in the production build output; workspace prompt attachments must not be deployed publicly.',
    });
  } else {
    console.log('[check:assets] Verified dist/assets/aistudio is excluded from production output.');
  }

  for (const issue of issues) {
    console.error(`[check:assets][${issue.level}][${issue.check}] ${issue.message}`);
  }
  const errorCount = issues.filter((i) => i.level === 'ERROR').length;
  const warnCount = issues.filter((i) => i.level === 'WARN').length;
  if (errorCount > 0) {
    console.error(`[check:assets] FAILED with ${errorCount} error(s) and ${warnCount} warning(s).`);
    return 1;
  }
  console.log(`[check:assets] PASSED local asset integrity check (${warnCount} warning(s)).`);
  return 0;
}

function expectedMimeMatches(urlPath: string, contentType: string): boolean {
  const ct = contentType.toLowerCase();
  if (urlPath.endsWith('.js') || urlPath.endsWith('.mjs')) {
    return ct.includes('javascript') || ct.includes('ecmascript');
  }
  if (urlPath.endsWith('.css')) {
    return ct.includes('text/css');
  }
  if (urlPath.endsWith('.webmanifest')) {
    return ct.includes('manifest+json') || ct.includes('application/json');
  }
  if (urlPath.endsWith('.svg')) {
    return ct.includes('image/svg+xml');
  }
  if (urlPath.endsWith('.png')) {
    return ct.includes('image/png');
  }
  if (urlPath.endsWith('.ico')) {
    return ct.includes('icon') || ct.includes('image/');
  }
  if (urlPath.endsWith('.woff2')) {
    return ct.includes('font/woff2') || ct.includes('application/font-woff2');
  }
  return true;
}

async function runLiveChecks(baseUrl: string): Promise<number> {
  const issues: Issue[] = [];
  console.log(`[check:assets:live] Probing ${baseUrl} ...`);

  const routes = ['/', '/configuration', '/dev/configuration', '/dev/diagnostics', '/help'];
  const routeAssetSets = new Map<string, string>();
  const discoveredAssets = new Set<string>(['/registerSW.js', '/sw.js', '/manifest.webmanifest']);

  for (const route of routes) {
    const res = await fetch(`${baseUrl}${route}`, {
      headers: { 'Cache-Control': 'no-cache' },
      redirect: 'follow',
    });
    const ct = res.headers.get('content-type') || '';
    const cc = res.headers.get('cache-control') || '';
    console.log(`  ROUTE ${route} -> ${res.status} | content-type=${ct} | cache-control=${cc}`);
    if (res.status !== 200) {
      issues.push({
        level: 'ERROR',
        check: `route:${route}`,
        message: `Expected HTTP 200, received ${res.status}.`,
      });
      continue;
    }
    if (!ct.toLowerCase().includes('text/html')) {
      issues.push({
        level: 'ERROR',
        check: `route:${route}`,
        message: `Expected text/html, received "${ct}".`,
      });
      continue;
    }
    if (!cc.includes('no-store')) {
      issues.push({
        level: strictHeaders ? 'ERROR' : 'WARN',
        check: `route:${route}:cache`,
        message: `HTML Cache-Control is "${cc}" (expected no-store after redeploying updated vercel.json).`,
      });
    }
    const html = await res.text();
    const refs = extractLocalHtmlRefs(html);
    const hashedRefs = refs.filter((r) => r.startsWith('/assets/')).sort();
    routeAssetSets.set(route, hashedRefs.join(','));
    for (const ref of refs) {
      discoveredAssets.add(ref);
    }
  }

  const uniqueAssetSets = new Set(routeAssetSets.values());
  if (uniqueAssetSets.size > 1) {
    issues.push({
      level: 'ERROR',
      check: 'html-consistency',
      message: `Different routes reference different /assets/* hashes: ${JSON.stringify(Object.fromEntries(routeAssetSets))}`,
    });
  }

  for (const assetPath of Array.from(discoveredAssets).sort()) {
    const res = await fetch(`${baseUrl}${assetPath}`, { redirect: 'follow' });
    const ct = res.headers.get('content-type') || '';
    const cc = res.headers.get('cache-control') || '';
    const body = await res.text();
    console.log(
      `  ASSET ${assetPath} -> ${res.status} | content-type=${ct} | cache-control=${cc} | bytes=${body.length}`
    );

    if (res.status !== 200) {
      issues.push({
        level: 'ERROR',
        check: `asset:${assetPath}`,
        message: `Expected HTTP 200, received ${res.status}.`,
      });
      continue;
    }
    if (!expectedMimeMatches(assetPath, ct)) {
      issues.push({
        level: 'ERROR',
        check: `asset:${assetPath}:mime`,
        message: `Unexpected Content-Type "${ct}" for ${assetPath}.`,
      });
    }
    if (
      (assetPath.endsWith('.js') || assetPath.endsWith('.css')) &&
      /^\s*<!doctype html/i.test(body)
    ) {
      issues.push({
        level: 'ERROR',
        check: `asset:${assetPath}:body`,
        message: `HTML document returned for static asset ${assetPath} (SPA fallback interception).`,
      });
    }
    if (assetPath.startsWith('/assets/') && !cc.includes('immutable')) {
      issues.push({
        level: strictHeaders ? 'ERROR' : 'WARN',
        check: `asset:${assetPath}:cache`,
        message: `Asset Cache-Control is "${cc}" (expected immutable after redeploying updated vercel.json).`,
      });
    }
  }

  // Probe missing asset paths to ensure genuine 404 (not SPA HTML fallback)
  for (const missingPath of [
    '/assets/does-not-exist-check.css',
    '/assets/does-not-exist-check.js',
  ]) {
    const res = await fetch(`${baseUrl}${missingPath}`, { redirect: 'manual' });
    const ct = res.headers.get('content-type') || '';
    console.log(`  PROBE ${missingPath} -> ${res.status} | content-type=${ct}`);
    if (res.status !== 404) {
      issues.push({
        level: 'ERROR',
        check: `probe:${missingPath}`,
        message: `Expected genuine HTTP 404 for missing asset, received ${res.status} (content-type=${ct}).`,
      });
    }
  }

  for (const issue of issues) {
    console.error(`[check:assets:live][${issue.level}][${issue.check}] ${issue.message}`);
  }
  const errorCount = issues.filter((i) => i.level === 'ERROR').length;
  const warnCount = issues.filter((i) => i.level === 'WARN').length;
  if (errorCount > 0) {
    console.error(
      `[check:assets:live] FAILED with ${errorCount} error(s) and ${warnCount} warning(s).`
    );
    return 1;
  }
  console.log(`[check:assets:live] PASSED live asset integrity check (${warnCount} warning(s)).`);
  return 0;
}

const main = async () => {
  const exitCode = liveUrl ? await runLiveChecks(liveUrl) : runLocalChecks();
  process.exit(exitCode);
};

void main();
