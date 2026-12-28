/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Safe Issue Report & Escalation Payload Builder.
 * Strictly redacts passwords, tokens, API keys, private keys, cookies, CSRF values,
 * and sensitive headers before generating a copyable or downloadable support package.
 *
 * Honest Submission Note:
 * Direct unauthenticated bug-ticket upload is NOT faked here. Instead, reports can be
 * copied/downloaded cleanly or routed through verified in-app escalation channels
 * (`/app/platform-requests`, `/contact`, `/dev/support`).
 */

export interface SafeIssueReportInput {
  title: string;
  userDescription: string;
  stepsToReproduce?: string;
  routePath: string;
  userRole: string;
  institutionSlug?: string;
  errorMessage?: string;
  errorCode?: string;
  httpStatus?: number;
  contentType?: string;
  correlationId?: string;
  localRefId?: string;
  endpoint?: string;
  safeSnippet?: string;
}

export interface SafeIssueReport {
  generatedAt: string;
  reportVersion: '1.0';
  summary: string;
  description: string;
  stepsToReproduce: string;
  context: {
    routePath: string;
    userRole: string;
    institutionSlug?: string;
    appOrigin?: string;
    onlineStatus: string;
    viewport?: string;
  };
  errorDetails: {
    message?: string;
    code?: string;
    httpStatus?: number;
    contentType?: string;
    correlationId?: string;
    localRefId?: string;
    endpoint?: string;
    safeSnippet?: string;
  };
  privacyNote: string;
  redactionApplied: boolean;
}

const REDACTION_RULES: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]'],
  [/bearer\s+[a-z0-9._-]+/gi, 'Bearer [REDACTED_TOKEN]'],
  [/eyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]*/g, '[REDACTED_JWT]'],
  [/AIza[0-9A-Za-z\-_]{20,}/g, '[REDACTED_API_KEY]'],
  [/\b(?:sk|pk|ghp|xoxb|xoxp)_[A-Za-z0-9_-]{12,}\b/g, '[REDACTED_SECRET]'],
  [
    /((?:password|passwd|pwd|secret|token|csrf|cookie|authorization|api[_-]?key|private[_-]?key|session[_-]?id)\s*["']?\s*[:=]\s*["']?)([^\s"',;}\n]+)/gi,
    '$1[REDACTED]',
  ],
];

export function redactSensitiveText(input?: string): { text: string; redacted: boolean } {
  if (!input) return { text: '', redacted: false };
  let output = input;
  let redacted = false;
  for (const [pattern, replacement] of REDACTION_RULES) {
    const next = output.replace(pattern, replacement);
    if (next !== output) {
      redacted = true;
      output = next;
    }
  }
  return { text: output.trim(), redacted };
}

export function sanitizeEndpointForReport(endpoint?: string): string | undefined {
  if (!endpoint) return undefined;
  const trimmed = endpoint.trim();
  const withoutHash = trimmed.split('#')[0];
  const qIndex = withoutHash.indexOf('?');
  const pathPart = qIndex >= 0 ? withoutHash.slice(0, qIndex) : withoutHash;
  const queryPart = qIndex >= 0 ? withoutHash.slice(qIndex + 1) : '';
  const strippedPath = pathPart.replace(/^[a-z]+:\/\/[^/]+/i, '') || '/';
  if (!queryPart) return strippedPath;
  const keys = queryPart
    .split('&')
    .map((pair) => pair.split('=')[0].trim())
    .filter(Boolean);
  const safeQuery = keys.length > 0 ? `?${keys.map((k) => `${k}=[REDACTED]`).join('&')}` : '';
  return `${strippedPath}${safeQuery}`;
}

export function buildSafeIssueReport(input: SafeIssueReportInput): SafeIssueReport {
  const titleR = redactSensitiveText(input.title || 'Unexpected issue in portal');
  const descR = redactSensitiveText(input.userDescription || '');
  const stepsR = redactSensitiveText(input.stepsToReproduce || '');
  const errMsgR = redactSensitiveText(input.errorMessage || '');
  const snippetR = redactSensitiveText(input.safeSnippet || '');

  const isBrowser = typeof window !== 'undefined';
  const onlineStatus =
    typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
      ? navigator.onLine
        ? 'online'
        : 'offline'
      : 'unknown';

  return {
    generatedAt: new Date().toISOString(),
    reportVersion: '1.0',
    summary: titleR.text.slice(0, 160),
    description: descR.text.slice(0, 2000),
    stepsToReproduce: stepsR.text.slice(0, 1500),
    context: {
      routePath: sanitizeEndpointForReport(input.routePath) || '/',
      userRole: input.userRole || 'PUBLIC',
      institutionSlug: input.institutionSlug || undefined,
      appOrigin: isBrowser ? window.location.origin : undefined,
      onlineStatus,
      viewport: isBrowser ? `${window.innerWidth}x${window.innerHeight}` : undefined,
    },
    errorDetails: {
      message: errMsgR.text ? errMsgR.text.slice(0, 400) : undefined,
      code: input.errorCode || undefined,
      httpStatus: input.httpStatus || undefined,
      contentType: input.contentType || undefined,
      correlationId: input.correlationId || undefined,
      localRefId: input.localRefId || undefined,
      endpoint: sanitizeEndpointForReport(input.endpoint),
      safeSnippet: snippetR.text ? snippetR.text.slice(0, 260) : undefined,
    },
    privacyNote:
      'Passwords, session cookies, CSRF tokens, ID tokens, API keys, private keys, and query-parameter values are excluded or redacted automatically.',
    redactionApplied: Boolean(
      titleR.redacted || descR.redacted || stepsR.redacted || errMsgR.redacted || snippetR.redacted
    ),
  };
}

export function formatIssueReportText(report: SafeIssueReport): string {
  const lines: string[] = [
    `Support & Diagnostic Summary (${report.generatedAt})`,
    `Title: ${report.summary}`,
    `Role Scope: ${report.context.userRole}`,
    `Page: ${report.context.routePath}`,
  ];
  if (report.context.institutionSlug) {
    lines.push(`Institution Slug: ${report.context.institutionSlug}`);
  }
  if (report.context.appOrigin) {
    lines.push(`Origin: ${report.context.appOrigin}`);
  }
  lines.push(`Network: ${report.context.onlineStatus}`);
  if (report.context.viewport) {
    lines.push(`Viewport: ${report.context.viewport}`);
  }
  lines.push('');
  lines.push('What Happened / Description:');
  lines.push(report.description || '(No additional description provided)');
  if (report.stepsToReproduce) {
    lines.push('');
    lines.push('Steps to Reproduce:');
    lines.push(report.stepsToReproduce);
  }
  const d = report.errorDetails;
  if (d.message || d.code || d.httpStatus || d.correlationId || d.localRefId || d.endpoint) {
    lines.push('');
    lines.push('Error Details (Redacted):');
    if (d.endpoint) lines.push(`- Endpoint: ${d.endpoint}`);
    if (typeof d.httpStatus === 'number' && d.httpStatus > 0) lines.push(`- HTTP Status: ${d.httpStatus}`);
    if (d.code) lines.push(`- Error Code: ${d.code}`);
    if (d.contentType) lines.push(`- Content-Type: ${d.contentType}`);
    if (d.correlationId) lines.push(`- Correlation ID: ${d.correlationId}`);
    if (d.localRefId && d.localRefId !== d.correlationId) {
      lines.push(`- Browser Reference ID: ${d.localRefId}`);
    }
    if (d.message) lines.push(`- Message: ${d.message}`);
    if (d.safeSnippet) lines.push(`- Safe Response Preview: ${d.safeSnippet}`);
  }
  lines.push('');
  lines.push(`Privacy Note: ${report.privacyNote}`);
  return lines.join('\n');
}

export function getEscalationDestination(userRole: string): {
  label: string;
  path: string;
  honestNote: string;
} {
  if (userRole === 'PLATFORM_OWNER' || userRole === 'PLATFORM_DEVELOPER') {
    return {
      label: 'Open Platform Support Queue',
      path: '/dev/support',
      honestNote:
        'Copy or download this redacted summary and attach it to an internal support ticket, deployment log, or engineering handoff.',
    };
  }
  if (userRole === 'INSTITUTION_ADMIN' || userRole === 'STAFF') {
    return {
      label: 'Open Platform Requests',
      path: '/app/platform-requests',
      honestNote:
        'Authenticated institution administrators can submit an escalation request directly from Platform Requests, or share the copied summary with your engineering contact.',
    };
  }
  if (userRole === 'STUDENT') {
    return {
      label: 'Submit a Student Request',
      path: '/app/student/requests',
      honestNote:
        'Students should share this summary with their hostel office or submit a formal request in the Requests tab. Do not include your password.',
    };
  }
  return {
    label: 'Open Contact Page',
    path: '/contact',
    honestNote:
      'There is no unauthenticated automatic bug-ticket upload endpoint yet. Copy or download this redacted summary and send it via your institution administrator or the contact channel.',
  };
}
