/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Standalone Background Worker Process for DORMEX.
 * Independently deployable on Render Background Workers, Railway Workers,
 * Fly.io worker process groups, or Docker containers.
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
  authService.attachMongoAdapter(repository.getMongoAdapter());
  await authService.syncFromSharedStore();

  const queue = new DistributedJobQueueService({
    mongoAdapter: repository.getMongoAdapter(),
  });

  let shuttingDown = false;
  const pollIntervalMs = 5000;
  let lastScheduleMinute = '';

  console.log(`[DORMEX Worker ${queue.getInstanceId()}] Started continuous background worker.`);

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[DORMEX Worker] Received ${signal}; draining current job and closing database pool...`);
    await repository.close();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  while (!shuttingDown) {
    try {
      const currentMinute = new Date().toISOString().slice(0, 16);
      if (currentMinute !== lastScheduleMinute) {
        lastScheduleMinute = currentMinute;
        await queue.runScheduledTick({ repository, authService });
      } else {
        await queue.processNextJob({ repository, authService });
      }
    } catch (err) {
      console.error(
        `[DORMEX Worker] Job poll error: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }
}

main().catch((err) => {
  console.error(`[DORMEX Worker] Fatal startup error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
