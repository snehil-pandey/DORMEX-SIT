/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Strict Input Sanitizer & NoSQL Injection Prevention Middleware.
 * Rejects any payload, query string, or route param containing:
 * - MongoDB operator keys starting with '$' (e.g. $ne, $gt, $where, $regex, $expr)
 * - Dotted keys containing '.' (nested path tampering)
 * - Prototype pollution keys (__proto__, constructor, prototype)
 */

import { NextFunction, Request, Response } from 'express';

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function findUnsafePayloadPath(
  value: unknown,
  pathPrefix = 'root',
  depth = 0,
  allowDollarKeys = false
): string | null {
  if (depth > 25) {
    return `${pathPrefix}:max_depth_exceeded`;
  }
  if (value === null || value === undefined || typeof value !== 'object') {
    return null;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const hit = findUnsafePayloadPath(value[i], `${pathPrefix}[${i}]`, depth + 1, allowDollarKeys);
      if (hit) return hit;
    }
    return null;
  }

  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (FORBIDDEN_PROTO_KEYS.has(key) || key.includes('.') || (!allowDollarKeys && key.startsWith('$'))) {
      return `${pathPrefix}.${key}`;
    }
    const child = (value as Record<string, unknown>)[key];
    const hit = findUnsafePayloadPath(child, `${pathPrefix}.${key}`, depth + 1, allowDollarKeys);
    if (hit) return hit;
  }
  return null;
}

export function rejectNoSqlInjectionMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const isDbAggregateEndpoint =
    req.method === 'POST' && req.path === '/v1/developer/control-plane/database/aggregate';

  const bodyData =
    isDbAggregateEndpoint && req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? (() => {
          const { pipeline: _pipeline, ...rest } = req.body as Record<string, unknown>;
          return rest;
        })()
      : req.body;

  const checks: Array<{ source: string; data: unknown; allowDollarKeys?: boolean }> = [
    { source: 'body', data: bodyData },
    { source: 'query', data: req.query },
    { source: 'params', data: req.params },
  ];

  if (isDbAggregateEndpoint && req.body && typeof req.body === 'object' && 'pipeline' in req.body) {
    checks.push({
      source: 'body.pipeline',
      data: (req.body as Record<string, unknown>).pipeline,
      allowDollarKeys: true,
    });
  }

  for (const check of checks) {
    const unsafePath = findUnsafePayloadPath(check.data, check.source, 0, Boolean(check.allowDollarKeys));
    if (unsafePath) {
      res.status(400).json({
        error: 'NOSQL_INJECTION_REJECTED',
        message: 'Request contains disallowed operator or nested key syntax.',
      });
      return;
    }
  }

  next();
}
