/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Tamper-Evident Hash-Chained Audit Ledger & Sensitive Field Redaction Engine.
 * Each tenant maintains an application-enforced append-only monotonic sequence with SHA-256 hash
 * chaining (`prevEventHash -> eventHash`), providing cryptographic tamper evidence (not absolute
 * immutability against privileged DB root accounts) alongside automated sensitive-field redaction.
 */

import crypto from 'crypto';
import {
  ActingAuthorityType,
  AuditCategory,
  AuditEvent,
  PlatformStateSnapshot,
  PlatformUser,
} from './types';

export class DomainRuleError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 400) {
    super(message);
    this.name = 'DomainRuleError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function generateCorrelationId(): string {
  return `corr_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

const SENSITIVE_KEY_PARTS = [
  'password',
  'passphrase',
  'token',
  'secret',
  'apikey',
  'api_key',
  'credential',
  'authorization',
  'cookie',
  'sessionid',
  'session_id',
  'mongodb_uri',
  'mongodburi',
  'mongouri',
  'connectionstring',
  'connection_string',
  'connectionuri',
  'connection_uri',
  'privatekey',
  'private_key',
  'cardnumber',
];

export function redactSensitiveString(str: string): string {
  return str
    .replace(/mongodb(\+srv)?:\/\/\S+/gi, '[REDACTED_CONNECTION_URI]')
    .replace(/\b(?:Bearer\s+)+[A-Za-z0-9._~+/=-]{4,}/gi, 'Bearer [REDACTED]')
    .replace(/\bdormex_session=[^\s;,'"]+/gi, 'dormex_session=[REDACTED]')
    .replace(/\b(password|passphrase|secret|token|apikey|api_key|credential|authorization)\s*[=:]\s*[^\s,;'"`]+/gi, '$1=[REDACTED]');
}

export function redactSensitiveAuditValue(value: unknown): unknown {
  if (typeof value === 'string') {
    return redactSensitiveString(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveAuditValue(item));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const lower = k.toLowerCase();
      if (SENSITIVE_KEY_PARTS.some((s) => lower.includes(s))) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSensitiveAuditValue(v);
      }
    }
    return out;
  }
  return value;
}

export function redactAuditRecord(
  obj?: Record<string, unknown> | null
): Record<string, unknown> | null {
  if (!obj) return null;
  return redactSensitiveAuditValue(obj) as Record<string, unknown>;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(',')}]`;
  }
  const keys = Object.keys(value as Record<string, unknown>).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`)
    .join(',')}}`;
}

export function computeCanonicalAuditHash(event: {
  id: string;
  tenantId: string;
  sequence: number;
  prevEventHash: string;
  timestamp: string;
  category: string;
  actorUserId: string;
  actorName?: string;
  actorRole?: string;
  actingAuthority: string;
  action: string;
  targetResource: string;
  organizationalScope?: string;
  outcome: string;
  reason: string;
  correlationId?: string;
  beforeStateRedacted: Record<string, unknown> | null;
  afterStateRedacted: Record<string, unknown> | null;
}): string {
  const payload = stableStringify({
    id: event.id,
    tenantId: event.tenantId,
    sequence: event.sequence,
    prevEventHash: event.prevEventHash,
    timestamp: event.timestamp,
    category: event.category,
    actorUserId: event.actorUserId,
    actorName: event.actorName || 'System',
    actorRole: event.actorRole || 'SYSTEM',
    actingAuthority: event.actingAuthority,
    action: event.action,
    targetResource: event.targetResource,
    organizationalScope: event.organizationalScope || '',
    outcome: event.outcome,
    reason: event.reason,
    correlationId: event.correlationId || '',
    beforeStateRedacted: event.beforeStateRedacted ?? null,
    afterStateRedacted: event.afterStateRedacted ?? null,
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

export function appendAuditEvent(
  state: PlatformStateSnapshot,
  params: {
    tenantId: string;
    category: AuditCategory;
    actor?: PlatformUser;
    actorUserId?: string;
    actorName?: string;
    actorRole?: string;
    actingAuthority?: ActingAuthorityType;
    action: string;
    targetResource: string;
    organizationalScope: string;
    outcome: 'SUCCESS' | 'DENIED' | 'CONFLICT' | 'OVERRIDDEN';
    reason: string;
    correlationId?: string;
    beforeState?: Record<string, unknown> | null;
    afterState?: Record<string, unknown> | null;
    beforeStateRedacted?: Record<string, unknown> | null;
    afterStateRedacted?: Record<string, unknown> | null;
  }
): AuditEvent {
  const resolvedRole = params.actor?.canonicalRole || params.actorRole || 'SYSTEM';
  const resolvedAuthority: ActingAuthorityType =
    params.actingAuthority ||
    (resolvedRole === 'DEVELOPER_OBSERVER' || resolvedRole === 'PLATFORM_DEVELOPER'
      ? 'PLATFORM_DEVELOPER'
      : resolvedRole === 'SYSTEM'
        ? 'SYSTEM'
        : 'INSTITUTIONAL_STAFF');

  state.auditTrail = state.auditTrail || [];

  // Find the highest sequence event for this tenant (auditTrail is stored newest-first)
  let prevEvent: AuditEvent | undefined;
  let maxSeq = 0;
  for (const existing of state.auditTrail) {
    if (existing.tenantId === params.tenantId) {
      const seq = typeof existing.sequence === 'number' ? existing.sequence : 0;
      if (!prevEvent || seq > maxSeq) {
        maxSeq = seq;
        prevEvent = existing;
      }
    }
  }

  const sequence = maxSeq + 1;
  const prevEventHash = prevEvent?.eventHash || 'GENESIS';
  const beforeStateRedacted = redactAuditRecord(params.beforeState ?? params.beforeStateRedacted);
  const afterStateRedacted = redactAuditRecord(params.afterState ?? params.afterStateRedacted);
  const timestamp = new Date().toISOString();
  const id = `aud_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const actorUserId = params.actor?.id || params.actorUserId || 'system';
  const reason = typeof params.reason === 'string' ? redactSensitiveString(params.reason) : '';

  const actorName = params.actor?.name || params.actorName || 'System';
  const correlationId = params.correlationId || generateCorrelationId();

  const eventHash = computeCanonicalAuditHash({
    id,
    tenantId: params.tenantId,
    sequence,
    prevEventHash,
    timestamp,
    category: params.category,
    actorUserId,
    actorName,
    actorRole: resolvedRole,
    actingAuthority: resolvedAuthority,
    action: params.action,
    targetResource: params.targetResource,
    organizationalScope: params.organizationalScope,
    outcome: params.outcome,
    reason,
    correlationId,
    beforeStateRedacted,
    afterStateRedacted,
  });

  const event: AuditEvent = {
    id,
    tenantId: params.tenantId,
    sequence,
    prevEventHash,
    eventHash,
    category: params.category,
    actorUserId,
    actorName,
    actorRole: resolvedRole,
    actingAuthority: resolvedAuthority,
    action: params.action,
    targetResource: params.targetResource,
    organizationalScope: params.organizationalScope,
    outcome: params.outcome,
    reason,
    correlationId,
    beforeStateRedacted,
    afterStateRedacted,
    timestamp,
  };

  state.auditTrail = [event, ...state.auditTrail];
  return event;
}

export function verifyAuditChain(
  events: AuditEvent[],
  tenantId: string
): {
  valid: boolean;
  checkedCount: number;
  brokenAtSequence?: number;
  brokenEventId?: string;
  reason?: string;
} {
  const tenantEvents = events
    .filter((e) => e.tenantId === tenantId)
    .sort((a, b) => (a.sequence || 0) - (b.sequence || 0));

  if (tenantEvents.length === 0) {
    return { valid: true, checkedCount: 0 };
  }

  let expectedPrevHash = 'GENESIS';
  let expectedSeq = 1;

  for (const ev of tenantEvents) {
    if (ev.sequence !== expectedSeq) {
      return {
        valid: false,
        checkedCount: tenantEvents.length,
        brokenAtSequence: ev.sequence,
        brokenEventId: ev.id,
        reason: `Sequence gap or mismatch: expected ${expectedSeq}, found ${ev.sequence}.`,
      };
    }
    if (ev.prevEventHash !== expectedPrevHash) {
      return {
        valid: false,
        checkedCount: tenantEvents.length,
        brokenAtSequence: ev.sequence,
        brokenEventId: ev.id,
        reason: `Hash chain break at sequence ${ev.sequence}: prevEventHash does not match prior eventHash.`,
      };
    }
    const recomputed = computeCanonicalAuditHash({
      id: ev.id,
      tenantId: ev.tenantId,
      sequence: ev.sequence,
      prevEventHash: ev.prevEventHash,
      timestamp: ev.timestamp,
      category: ev.category,
      actorUserId: ev.actorUserId,
      actorName: ev.actorName,
      actorRole: ev.actorRole,
      actingAuthority: ev.actingAuthority || 'SYSTEM',
      action: ev.action,
      targetResource: ev.targetResource,
      organizationalScope: ev.organizationalScope,
      outcome: ev.outcome,
      reason: ev.reason,
      correlationId: ev.correlationId,
      beforeStateRedacted: ev.beforeStateRedacted ?? null,
      afterStateRedacted: ev.afterStateRedacted ?? null,
    });
    if (ev.eventHash !== recomputed) {
      return {
        valid: false,
        checkedCount: tenantEvents.length,
        brokenAtSequence: ev.sequence,
        brokenEventId: ev.id,
        reason: `Content hash mismatch at sequence ${ev.sequence}: event record appears modified.`,
      };
    }
    expectedPrevHash = ev.eventHash;
    expectedSeq += 1;
  }

  return { valid: true, checkedCount: tenantEvents.length };
}
