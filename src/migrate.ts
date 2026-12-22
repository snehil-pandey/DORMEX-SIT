/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Controlled, Versioned MongoDB Atlas Migration CLI for DORMEX.
 *
 * Usage:
 *   npm run migrate                 -> Applies all pending safe UP migrations.
 *   npm run migrate:status          -> Displays applied & pending migration versions.
 *   npm run migrate:rollback -- --confirm-destructive-rollback
 *                                   -> Rolls back last migration (destructive guard enforced).
 */

import 'dotenv/config';
import { MONGO_MIGRATIONS, MongoStorageAdapter } from './domain/mongoAdapter';

async function main() {
  const args = process.argv.slice(2);
  const command = (args[0] || 'up').toLowerCase();
  const confirmDestructive = args.includes('--confirm-destructive-rollback');

  const mongoUri = (process.env.MONGODB_URI || '').trim();
  if (!mongoUri) {
    console.error(
      '[DORMEX Migrate] MONGODB_URI is not configured. Set MONGODB_URI to run MongoDB Atlas migrations.'
    );
    process.exit(1);
  }

  const adapter = new MongoStorageAdapter({ connectionUri: mongoUri });
  try {
    if (command === 'status') {
      const diag = await adapter.connectAndMigrate();
      if (!diag.connected) {
        console.error(`[DORMEX Migrate] Connection failed: ${diag.lastError}`);
        process.exit(1);
      }
      const applied = new Set(diag.appliedMigrations.map((m) => m.version));
      console.log(
        JSON.stringify(
          {
            ok: true,
            database: diag.databaseNameRedacted,
            migrations: MONGO_MIGRATIONS.map((m) => ({
              version: m.version,
              description: m.description,
              applied: applied.has(m.version),
              destructiveDown: m.destructiveDown,
            })),
          },
          null,
          2
        )
      );
      return;
    }

    if (command === 'up') {
      const diag = await adapter.connectAndMigrate();
      if (!diag.connected) {
        console.error(`[DORMEX Migrate] Migration failed: ${diag.lastError}`);
        process.exit(1);
      }
      console.log(
        JSON.stringify(
          {
            ok: true,
            action: 'migrate_up',
            database: diag.databaseNameRedacted,
            appliedCount: diag.appliedMigrations.length,
            latestVersion: diag.appliedMigrations[diag.appliedMigrations.length - 1]?.version || null,
          },
          null,
          2
        )
      );
      return;
    }

    if (command === 'rollback') {
      const diag = await adapter.connectAndMigrate();
      if (!diag.connected) {
        console.error(`[DORMEX Migrate] Connection failed: ${diag.lastError}`);
        process.exit(1);
      }
      const result = await adapter.rollbackLastMigration({ confirmDestructive });
      console.log(JSON.stringify({ ok: true, action: 'rollback', ...result }, null, 2));
      return;
    }

    console.error(`[DORMEX Migrate] Unknown command '${command}'. Use: up | status | rollback`);
    process.exit(1);
  } finally {
    await adapter.close();
  }
}

main().catch((err) => {
  console.error(`[DORMEX Migrate] Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
