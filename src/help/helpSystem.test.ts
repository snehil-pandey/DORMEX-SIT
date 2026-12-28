/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Comprehensive Verification Suite for the In-App Help, Documentation,
 * Glossary, Safe API Response Parsing, Error Translation & Issue Redaction System.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { safeParseApiResponse, normalizeApiFailure } from '../lib/apiClient';
import { explainError, ERROR_CATALOG } from './errorCatalog';
import { GLOSSARY_TERMS, searchGlossary } from './glossary';
import {
  FAQ_ITEMS,
  HELP_ARTICLES,
  ROLE_WALKTHROUGHS,
  canRoleViewHelp,
  resolveHelpRole,
  searchHelpContent,
} from './helpDocs';
import { buildSafeIssueReport, formatIssueReportText, redactSensitiveText } from './issueReport';
import { matchRoute } from '../navigation/routeRegistry';

test('safeParseApiResponse handles valid JSON, plain-text 404, HTML fallback, malformed JSON, and empty bodies without throwing', async () => {
  // 1. Valid JSON 200
  const okRes = new Response(JSON.stringify({ ok: true, status: 'healthy' }), {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8', 'x-request-id': 'req_ok_1' },
  });
  const okParsed = await safeParseApiResponse<{ ok: boolean; status: string }>(okRes);
  assert.equal(okParsed.ok, true);
  assert.equal(okParsed.format, 'json');
  assert.equal(okParsed.data?.status, 'healthy');
  assert.equal(okParsed.correlationId, 'req_ok_1');

  // 2. Plain-text 404 ("The page could not be found") — never throws Unexpected token 'T'
  const text404 = new Response('The page could not be found', {
    status: 404,
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
  const textParsed = await safeParseApiResponse(text404);
  assert.equal(textParsed.ok, false);
  assert.equal(textParsed.format, 'text');
  assert.equal(textParsed.errorCode, 'ROUTE_NOT_FOUND_TEXT');
  assert.match(textParsed.errorMessage || '', /plain text/i);
  assert.ok(textParsed.localRefId);

  // 3. HTML SPA fallback served with 200
  const html200 = new Response('<!doctype html><html><body>SPA</body></html>', {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
  const htmlParsed = await safeParseApiResponse(html200);
  assert.equal(htmlParsed.ok, false);
  assert.equal(htmlParsed.isHtmlFallback, true);
  assert.equal(htmlParsed.errorCode, 'UNEXPECTED_HTML_RESPONSE');

  // 4. Malformed JSON with application/json header
  const badJson = new Response('{not-valid-json', {
    status: 500,
    headers: { 'content-type': 'application/json' },
  });
  const badParsed = await safeParseApiResponse(badJson);
  assert.equal(badParsed.ok, false);
  assert.equal(badParsed.format, 'invalid-json');
  assert.equal(badParsed.errorCode, 'INVALID_JSON_RESPONSE');

  // 5. Empty response body
  const empty502 = new Response('', { status: 502 });
  const emptyParsed = await safeParseApiResponse(empty502);
  assert.equal(emptyParsed.ok, false);
  assert.equal(emptyParsed.format, 'empty');
  assert.equal(emptyParsed.errorCode, 'HTTP_502');

  // 6. Redacts secrets inside snippet previews
  const leaky = new Response('Error password=supersecretvalue Bearer eyJhbGciOiJIUzI1NiJ9.abcdef123456.sig', {
    status: 500,
    headers: { 'content-type': 'text/plain' },
  });
  const leakyParsed = await safeParseApiResponse(leaky);
  assert.equal(leakyParsed.ok, false);
  assert.doesNotMatch(leakyParsed.safeSnippet || '', /supersecretvalue/);
  assert.doesNotMatch(leakyParsed.safeSnippet || '', /eyJhbGci/);
});

test('normalizeApiFailure detects JSON SyntaxError and timeout/network errors', () => {
  const jsonErr = normalizeApiFailure(
    new SyntaxError(`Unexpected token 'T', "The page c"... is not valid JSON`)
  );
  assert.equal(jsonErr.code, 'INVALID_JSON_RESPONSE');

  const netErr = normalizeApiFailure(new TypeError('Failed to fetch'));
  assert.equal(netErr.code, 'NETWORK_ERROR');
  assert.equal(netErr.isNetworkError, true);
});

test('explainError translates demo portal not found and Unexpected token JSON errors with all 8 fields', () => {
  const demo = explainError(
    { message: "No active institutional portal found for 'demo'.", httpStatus: 404 },
    'PUBLIC'
  );
  assert.equal(demo.matchedSpecifically, true);
  assert.equal(demo.entryId, 'portal-not-found');
  assert.match(demo.whatHappened, /demo/i);
  assert.match(demo.simpleMeaning, /slug/i);
  assert.ok(demo.possibleCauses.length > 0);
  assert.ok(demo.whoCanFix.length > 0);
  assert.ok(demo.nextSteps.length > 0);
  assert.ok(demo.whatToAvoid.length > 0);
  assert.ok(demo.howToVerify.length > 0);
  // Developer steps hidden from public role
  assert.equal(demo.developerSteps, undefined);

  // JSON parse error for developer vs student
  const jsonStudent = explainError(
    { message: `Unexpected token 'T', "The page c"... is not valid JSON` },
    'STUDENT'
  );
  const jsonDev = explainError(
    {
      message: `Unexpected token 'T', "The page c"... is not valid JSON`,
      contentType: 'text/plain',
      format: 'text',
      endpoint: '/api/v1/developer/control-plane/operations',
    },
    'PLATFORM_DEVELOPER'
  );
  assert.equal(jsonStudent.entryId, 'json-parse-html-fallback');
  assert.equal(jsonStudent.developerSteps, undefined);
  assert.equal(jsonStudent.technicalDetails?.endpoint, undefined);
  assert.ok(jsonDev.developerSteps && jsonDev.developerSteps.length >= 2);
  assert.equal(jsonDev.technicalDetails?.endpoint, '/api/v1/developer/control-plane/operations');
});

test('explainError covers HTTP 500, Firestore invalid path, CSS MIME error, occupancy conflict, and 20/15/5 rule', () => {
  assert.equal(
    explainError({ message: 'An unexpected server error occurred. Reference ID: req_abc.', httpStatus: 500 }, 'PLATFORM_OWNER').entryId,
    'http-500-server'
  );
  assert.equal(
    explainError({ message: 'Firestore rejected an invalid document path or field value.', httpStatus: 400 }, 'PLATFORM_DEVELOPER').entryId,
    'firestore-invalid-path-or-field'
  );
  assert.equal(
    explainError({ message: "Refused to apply style because its MIME type ('text/plain') is not a supported stylesheet MIME type." }, 'PLATFORM_DEVELOPER').entryId,
    'css-mime-type'
  );
  assert.equal(
    explainError({ code: 'ACTIVE_OCCUPANCY_CONFLICT', message: 'Cannot delete occupied room.' }, 'INSTITUTION_ADMIN').entryId,
    'active-occupancy-conflict'
  );
  assert.equal(
    explainError({ code: 'PRIORITY_WINDOW_PROTECTED', message: 'Standard pool full.' }, 'INSTITUTION_ADMIN').entryId,
    'allocation-priority-window'
  );
  assert.ok(ERROR_CATALOG.length >= 15);
});

test('glossary includes all 29 required concepts with full plain-language explanations', () => {
  const required = [
    'Institution',
    'Tenant',
    'Institution slug',
    'Tenant isolation',
    'Authentication',
    'Authorization',
    'Session',
    'ID token',
    'API',
    'Endpoint',
    'HTTP status',
    'JSON',
    'Content-Type',
    'Frontend',
    'Backend',
    'Serverless function',
    'Deployment',
    'Environment variable',
    'Firestore',
    'RTDB',
    'Real-time listener',
    'Firebase Admin SDK',
    'Firebase client SDK',
    'Security rules',
    'Database document',
    'Collection',
    'Audit log',
    'Correlation ID',
    'Rate limiting',
  ];
  assert.equal(GLOSSARY_TERMS.length, 29);
  for (const termName of required) {
    const found = GLOSSARY_TERMS.find((t) => t.term === termName);
    assert.ok(found, `Missing glossary term: ${termName}`);
    assert.ok(found.simpleDefinition.length > 20);
    assert.ok(found.whyItMattersInDormex.length > 20);
    assert.ok(found.example.length > 10);
  }
  assert.ok(searchGlossary('Firestore').length >= 1);
});

test('every documented routeLink across guides, FAQs, and walkthroughs resolves in routeRegistry', () => {
  const paths: string[] = [];
  for (const article of HELP_ARTICLES) {
    for (const link of article.routeLinks) paths.push(link.path);
  }
  for (const faq of FAQ_ITEMS) {
    if (faq.routeLink) paths.push(faq.routeLink.path);
  }
  for (const wt of Object.values(ROLE_WALKTHROUGHS)) {
    for (const step of wt.steps) {
      if (step.actionPath) paths.push(step.actionPath);
    }
  }
  assert.ok(paths.length >= 20);
  for (const p of paths) {
    const matched = matchRoute(p);
    assert.notEqual(matched.kind, 'NOT_FOUND', `Broken Help routeLink: ${p}`);
  }
  // Confirm /help itself routes cleanly to PUBLIC_PAGE
  const helpRoute = matchRoute('/help');
  assert.equal(helpRoute.kind, 'PUBLIC_PAGE');
  if (helpRoute.kind === 'PUBLIC_PAGE') {
    assert.equal(helpRoute.route, '/help');
  }
});

test('role-scoped help search and future custom role fallback respect permissions', () => {
  assert.equal(canRoleViewHelp('STUDENT', ['PLATFORM_OWNER']), false);
  assert.equal(canRoleViewHelp('PLATFORM_OWNER', ['STUDENT']), true);

  const studentResults = searchHelpContent('firebase admin', 'STUDENT');
  assert.equal(
    studentResults.articles.some((a) => a.category === 'DEVELOPER_AND_OPERATIONS'),
    false
  );

  const devResults = searchHelpContent('unexpected token', 'PLATFORM_DEVELOPER');
  assert.ok(devResults.faqs.length >= 1);

  const customOrdinary = resolveHelpRole({
    authenticated: true,
    user: {
      accountCategory: 'ORDINARY_USER',
      canonicalRole: 'CUSTOM_RESIDENT' as any,
    },
  } as any);
  assert.equal(customOrdinary, 'STUDENT');

  const customStaff = resolveHelpRole({
    authenticated: true,
    user: {
      accountCategory: 'OFFICE_PERSONNEL',
      canonicalRole: 'CUSTOM_MANAGER' as any,
    },
  } as any);
  assert.equal(customStaff, 'STAFF');
});

test('issue report builder redacts passwords, tokens, API keys, private keys, and query secrets', () => {
  const raw =
    'password=MySecretPass123 Bearer abc.def.ghi AIzaSyTestKey123456789012345 -----BEGIN PRIVATE KEY-----secret-----END PRIVATE KEY-----';
  const redacted = redactSensitiveText(raw);
  assert.equal(redacted.redacted, true);
  assert.doesNotMatch(redacted.text, /MySecretPass123/);
  assert.doesNotMatch(redacted.text, /AIzaSyTestKey/);
  assert.doesNotMatch(redacted.text, /BEGIN PRIVATE KEY/);

  const report = buildSafeIssueReport({
    title: 'Login error',
    userDescription: 'Tried with password=topsecret',
    routePath: '/login?token=abc&email=a@b.com',
    userRole: 'PUBLIC',
    endpoint: '/api/v1/auth/login?code=999',
  });
  assert.equal(report.redactionApplied, true);
  assert.doesNotMatch(report.description, /topsecret/);
  assert.equal(report.context.routePath, '/login?token=[REDACTED]&email=[REDACTED]');
  assert.equal(report.errorDetails.endpoint, '/api/v1/auth/login?code=[REDACTED]');
  const formatted = formatIssueReportText(report);
  assert.match(formatted, /Privacy Note:/);
});
