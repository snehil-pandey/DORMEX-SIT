/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * One-Shot Scheduled Task Runner CLI (`npm run cron:tick`).
 * Uses distributed lease locks to prevent duplicate execution across overlapping triggers.
 * Note: Under Firebase Spark (no Cloud Functions / Cloud Scheduler), scheduled execution
 * requires an external trusted runner or GitHub Actions schedule; this CLI runs locally
 * against the repository snapshot for verification and development.
 */

import 'dotenv/config';
import { assertValidStartupConfiguration } from './domain/envConfig';
import { DurableTransactionalRepository } from './domain/repository';
import { InstitutionalAuthService } from './domain/sessionAuth';
import { DistributedJobQueueService } from './domain/jobQueue';

async function main() {
  assertValidStartupConfiguration();
  const repository = new DurableTransactionalRepository();
  await repository.initializePersistence();

  const authService = new InstitutionalAuthService();
  await authService.syncFromSharedStore();

  const queue = new DistributedJobQueueService();

  try {
    const summary = await queue.runScheduledTick({ repository, authService });
    console.log(
      JSON.stringify({
        ok: true,
        acquiredLock: summary.acquiredLock,
        instanceId: summary.instanceId,
        enqueuedCount: summary.enqueuedJobs.length,
        processedCount: summary.processedJobs.length,
      })
    );
  } finally {
    await repository.close();
  }
}

main().catch((err) => {
  console.error(`[DORMEX Cron] Execution failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
