import fs from 'node:fs';
import path from 'node:path';
import { MONGO_MIGRATIONS, MONGO_COLLECTIONS } from '../../src/domain/mongoAdapter';
import { validateStartupConfiguration } from '../../src/domain/envConfig';

const errors: string[] = [];

function fail(msg: string) {
  errors.push(msg);
}

// 1. Validate migration registry count, naming, ordering, uniqueness, handlers
if (!Array.isArray(MONGO_MIGRATIONS) || MONGO_MIGRATIONS.length < 8) {
  fail(`Expected at least 8 registered Mongo migrations, found ${MONGO_MIGRATIONS?.length ?? 0}`);
}

const seenVersions = new Set<string>();
let prevPrefix = '';

for (let i = 0; i < MONGO_MIGRATIONS.length; i += 1) {
  const m = MONGO_MIGRATIONS[i];
  if (!m.version || !/^\d{8}_\d{3}_[a-z0-9_]+$/.test(m.version)) {
    fail(`Migration[${i}] version "${m.version}" violates YYYYMMDD_NNN_slug naming convention`);
    continue;
  }
  if (seenVersions.has(m.version)) {
    fail(`Duplicate migration version detected: ${m.version}`);
  }
  seenVersions.add(m.version);

  const prefix = m.version.slice(0, 12); // YYYYMMDD_NNN
  if (prevPrefix && prefix <= prevPrefix) {
    fail(`Migration[${i}] "${m.version}" is out of monotonic order after prefix "${prevPrefix}"`);
  }
  prevPrefix = prefix;

  if (!m.description || m.description.trim().length < 10) {
    fail(`Migration "${m.version}" must include a meaningful description`);
  }
  if (typeof m.up !== 'function') {
    fail(`Migration "${m.version}" is missing executable up() handler`);
  }
  if (typeof m.down !== 'function') {
    fail(`Migration "${m.version}" is missing executable down() handler`);
  }
  if (typeof m.destructiveDown !== 'boolean') {
    fail(`Migration "${m.version}" must explicitly declare boolean destructiveDown`);
  }
}

// 2. Verify cataloged collections exist and migrate CLI protects destructive rollbacks
const collectionNames = Object.values(MONGO_COLLECTIONS);
if (collectionNames.length < 30) {
  fail(`Expected cataloged collections >= 30, found ${collectionNames.length}`);
}

const migrateCliSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'migrate.ts'), 'utf8');
if (!migrateCliSrc.includes('--confirm-destructive-rollback')) {
  fail('src/migrate.ts must enforce --confirm-destructive-rollback guard');
}

// 3. Verify startup fail-fast production rules without connecting to external DB
const missingProd = validateStartupConfiguration({ NODE_ENV: 'production' });
if (missingProd.valid) {
  fail(
    'validateStartupConfiguration accepted empty NODE_ENV=production config instead of failing fast'
  );
}
for (const requiredVar of ['MONGODB_URI', 'SESSION_SECRET', 'APP_URL']) {
  if (!missingProd.errors.some((e) => e.variable === requiredVar)) {
    fail(`NODE_ENV=production validation did not emit error for missing ${requiredVar}`);
  }
}

const retiredVarCheck = validateStartupConfiguration({
  NODE_ENV: 'production',
  MONGODB_URI: 'mongodb+srv://user:strongpass@cluster.example.net/dormex',
  SESSION_SECRET: 'a_very_strong_random_session_secret_value_64_chars_long_123456',
  APP_URL: 'https://dormex.example.edu',
  DATABASE_URL: 'postgresql://legacy:invalid@localhost/dormex',
});
if (
  !retiredVarCheck.warnings.some(
    (w) => w.variable === 'DATABASE_URL' && w.code === 'OBSOLETE_OR_UNIMPLEMENTED_VAR'
  )
) {
  fail('validateStartupConfiguration must warn on retired DATABASE_URL usage');
}

const validProd = validateStartupConfiguration({
  NODE_ENV: 'production',
  MONGODB_URI: 'mongodb+srv://user:strongpass@cluster.example.net/dormex',
  SESSION_SECRET: 'a_very_strong_random_session_secret_value_64_chars_long_123456',
  APP_URL: 'https://dormex.example.edu',
});
if (!validProd.valid || validProd.errors.length > 0) {
  fail(`Valid production config failed startup validation: ${JSON.stringify(validProd.errors)}`);
}

const report = {
  ok: errors.length === 0,
  migrationCount: MONGO_MIGRATIONS.length,
  latestVersion: MONGO_MIGRATIONS[MONGO_MIGRATIONS.length - 1]?.version || null,
  catalogedCollectionCount: collectionNames.length,
  errors,
};

console.log(JSON.stringify(report, null, 2));
if (errors.length > 0) {
  process.exit(1);
}
