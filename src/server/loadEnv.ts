/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Server-only environment loader.
 * - Skips local `.env` in automated test runners so isolated unit tests never
 *   inherit local developer credentials.
 * - In development, allows a local gitignored `.env` file to override ambient
 *   shell variables while preserving injected secrets not present in `.env`.
 * - In production, encrypted runtime environment secrets always take precedence.
 */

import dotenv from 'dotenv';

const nodeEnv = (process.env.NODE_ENV || '').trim().toLowerCase();
const isTestRuntime =
  nodeEnv === 'test' ||
  Boolean(process.env.NODE_TEST_CONTEXT) ||
  process.execArgv.includes('--test') ||
  process.argv.includes('--test') ||
  process.argv.some((arg) => /\.(test|spec|e2e)\.[cm]?[jt]sx?$/i.test(arg));

if (!isTestRuntime) {
  dotenv.config({ override: nodeEnv !== 'production' });
}
