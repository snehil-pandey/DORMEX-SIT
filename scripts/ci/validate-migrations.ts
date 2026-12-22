import fs from 'node:fs';
import path from 'node:path';
import {
  FIREBASE_FIRESTORE_COLLECTIONS,
  FIREBASE_SCHEMA_MIGRATIONS,
} from '../../src/domain/firebaseStorageAdapter';
import { validateStartupConfiguration } from '../../src/domain/envConfig';

const errors: string[] = [];

function fail(msg: string) {
  errors.push(msg);
}

// 1. Validate Firebase schema migration registry count, naming, ordering, uniqueness
if (!Array.isArray(FIREBASE_SCHEMA_MIGRATIONS) || FIREBASE_SCHEMA_MIGRATIONS.length < 4) {
  fail(
    `Expected at least 4 registered Firebase schema migrations, found ${FIREBASE_SCHEMA_MIGRATIONS?.length ?? 0}`
  );
}

const seenVersions = new Set<string>();
let prevPrefix = '';

for (let i = 0; i < FIREBASE_SCHEMA_MIGRATIONS.length; i += 1) {
  const m = FIREBASE_SCHEMA_MIGRATIONS[i];
  if (!m.version || !/^\d{8}_\d{3}_[a-z0-9_]+$/.test(m.version)) {
    fail(`Migration[${i}] version "${m.version}" violates YYYYMMDD_NNN_slug naming convention`);
    continue;
  }
  if (seenVersions.has(m.version)) {
    fail(`Duplicate migration version detected: ${m.version}`);
  }
  seenVersions.add(m.version);

  const prefix = m.version.slice(0, 12);
  if (prevPrefix && prefix <= prevPrefix) {
    fail(`Migration[${i}] "${m.version}" is out of monotonic order after prefix "${prevPrefix}"`);
  }
  prevPrefix = prefix;

  if (!m.description || m.description.trim().length < 10) {
    fail(`Migration "${m.version}" must include a meaningful description`);
  }
}

// 2. Verify cataloged Firestore collections & security rules files exist
const collectionNames = Object.values(FIREBASE_FIRESTORE_COLLECTIONS);
if (collectionNames.length < 30) {
  fail(`Expected cataloged Firestore collections >= 30, found ${collectionNames.length}`);
}

for (const rulesFile of [
  'firebase.json',
  'firestore.rules',
  'firestore.indexes.json',
  'database.rules.json',
  'firebase-blueprint.json',
]) {
  if (!fs.existsSync(path.join(process.cwd(), rulesFile))) {
    fail(`Missing required Firebase schema/rules file: ${rulesFile}`);
  }
}

// 3. Verify startup fail-fast production rules without connecting to external services
const missingProd = validateStartupConfiguration({ NODE_ENV: 'production' });
if (missingProd.valid) {
  fail(
    'validateStartupConfiguration accepted empty NODE_ENV=production config instead of failing fast'
  );
}
for (const requiredVar of ['VITE_FIREBASE_API_KEY', 'SESSION_SECRET', 'APP_URL']) {
  if (!missingProd.errors.some((e) => e.variable === requiredVar)) {
    fail(`NODE_ENV=production validation did not emit error for missing ${requiredVar}`);
  }
}

const retiredVarCheck = validateStartupConfiguration({
  NODE_ENV: 'production',
  VITE_FIREBASE_API_KEY: 'AIzaSyFakeClientKeyForValidation123456',
  VITE_FIREBASE_AUTH_DOMAIN: 'dormex-ci.firebaseapp.com',
  VITE_FIREBASE_PROJECT_ID: 'dormex-ci',
  VITE_FIREBASE_APP_ID: '1:1234567890:web:abcdef123456',
  SESSION_SECRET: 'a_very_strong_random_session_secret_value_64_chars_long_123456',
  APP_URL: 'https://dormex.example.edu',
  DATABASE_URL: 'postgresql://legacy:invalid@localhost/dormex',
  MONGODB_URI: 'mongodb+srv://legacy:invalid@cluster.example.net/dormex',
});
for (const retired of ['DATABASE_URL', 'MONGODB_URI']) {
  if (
    !retiredVarCheck.warnings.some(
      (w) => w.variable === retired && w.code === 'OBSOLETE_OR_UNIMPLEMENTED_VAR'
    )
  ) {
    fail(`validateStartupConfiguration must warn on retired ${retired} usage`);
  }
}

const validProd = validateStartupConfiguration({
  NODE_ENV: 'production',
  VITE_FIREBASE_API_KEY: 'AIzaSyFakeClientKeyForValidation123456',
  VITE_FIREBASE_AUTH_DOMAIN: 'dormex-ci.firebaseapp.com',
  VITE_FIREBASE_PROJECT_ID: 'dormex-ci',
  VITE_FIREBASE_APP_ID: '1:1234567890:web:abcdef123456',
  SESSION_SECRET: 'a_very_strong_random_session_secret_value_64_chars_long_123456',
  APP_URL: 'https://dormex.example.edu',
});
if (!validProd.valid || validProd.errors.length > 0) {
  fail(`Valid production config failed startup validation: ${JSON.stringify(validProd.errors)}`);
}

const report = {
  ok: errors.length === 0,
  provider: 'firebase',
  migrationCount: FIREBASE_SCHEMA_MIGRATIONS.length,
  latestVersion: FIREBASE_SCHEMA_MIGRATIONS[FIREBASE_SCHEMA_MIGRATIONS.length - 1]?.version || null,
  catalogedCollectionCount: collectionNames.length,
  errors,
};

console.log(JSON.stringify(report, null, 2));
if (errors.length > 0) {
  process.exit(1);
}
