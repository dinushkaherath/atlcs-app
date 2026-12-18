#!/usr/bin/env node
// Synthetic-fixture tests. No real data, no repo code.
//   node tests/run_tests.mjs
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { buildBundle, validateBundle, checksum } from '../lib/bundle.mjs';
import { buildImport, filterToCampus, LEGACY_PLACEHOLDER } from '../import_atlcs.mjs';
import { bcryptVerify } from '../lib/bcrypt.mjs';
import { expandReading, parseReading } from '../lib/books.mjs';

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('ok -', name); };

// Synthetic bcrypt hash of "correct horse battery staple" (cost 4, test only).
const TEST_HASH = '$2b$04$abcdefghijklmnopqrstuu7EJV7kdjBBQxyb0HjTh9KS7.Lah/6CG';

function fixtureData() {
  return {
    campuses: [
      { id: 1, name: 'Atlanta', slug: 'atl', active_bible_schedule_id: 10 },
      { id: 2, name: 'Knoxville', slug: 'utk', active_bible_schedule_id: 20 },
    ],
    users: [
      { id: 101, email: 'Ada@Example.com', username: 'ada', encrypted_password: TEST_HASH,
        first_name: 'Ada', last_name: 'Lovelace', name: null, nickname: null,
        display_name_preference: 'first_name', admin: false, campus_id: 1,
        personal_bible_schedule_id: 10, confirmed_at: '2025-01-02T00:00:00Z',
        password_change_required: false, created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z' },
      { id: 102, email: 'merged@example.com', username: 'mergeduser', encrypted_password: TEST_HASH,
        first_name: 'Merged', last_name: 'User', name: null, nickname: null,
        display_name_preference: 'full', admin: true, campus_id: 1,
        personal_bible_schedule_id: null, confirmed_at: null,
        password_change_required: false, created_at: '2025-02-01T00:00:00Z', updated_at: '2025-02-01T00:00:00Z' },
      { id: 103, email: 'utk@example.com', username: 'utkuser', encrypted_password: TEST_HASH,
        first_name: 'Utk', last_name: 'User', name: null, nickname: null,
        display_name_preference: 'username', admin: false, campus_id: 2,
        personal_bible_schedule_id: 20, confirmed_at: null,
        password_change_required: false, created_at: '2025-03-01T00:00:00Z', updated_at: '2025-03-01T00:00:00Z' },
    ],
    schedules: [
      { id: 10, name: 'Get Rooted ATL', description: null, campus_id: 1, bible_version: 'rcv',
        created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z' },
      { id: 20, name: 'UTK Plan', description: null, campus_id: 2, bible_version: 'nasb1995',
        created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z' },
    ],
    portions: [
      { id: 1001, bible_schedule_id: 10, title: 'John 3', reading_date: '2026-01-05', plan_name: null,
        created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z' },
      { id: 1002, bible_schedule_id: 10, title: 'John 4-5', reading_date: '2026-01-06', plan_name: null,
        created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z' },
      { id: 1003, bible_schedule_id: 10, title: 'Week 3 review', reading_date: '2026-01-07', plan_name: null,
        created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z' },
      { id: 2001, bible_schedule_id: 20, title: 'Genesis 1', reading_date: '2026-01-05', plan_name: null,
        created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z' },
    ],
    enrollments: [
      { id: 1, user_id: 101, bible_schedule_id: 10, created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z' },
      { id: 2, user_id: 103, bible_schedule_id: 20, created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z' },
    ],
    reading_logs: [
      { id: 1, user_id: 101, reading_portion_id: 1001, completed: true,
        created_at: '2026-01-05T12:00:00Z', updated_at: '2026-01-05T12:00:00Z' },
      { id: 2, user_id: 101, reading_portion_id: 1002, completed: false,
        created_at: '2026-01-06T12:00:00Z', updated_at: '2026-01-06T12:00:00Z' },
      { id: 3, user_id: 101, reading_portion_id: 1003, completed: true,
        created_at: '2026-01-07T12:00:00Z', updated_at: '2026-01-07T12:00:00Z' },
      { id: 4, user_id: 103, reading_portion_id: 2001, completed: true,
        created_at: '2026-01-05T12:00:00Z', updated_at: '2026-01-05T12:00:00Z' },
    ],
    groups: [{ id: 50, name: 'ATL Group', description: null, owner_id: 101, campus_id: 1,
      bible_schedule_id: 10, visibility: 'open', created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z' }],
    group_memberships: [{ id: 1, group_id: 50, user_id: 101, created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z' }],
    group_messages: [{ id: 1, group_id: 50, user_id: 101, content: 'hi', channel: 'general',
      created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z' }],
  };
}

const atlcsSchema = `
CREATE TABLE accounts (user_id TEXT PRIMARY KEY, email TEXT NOT NULL COLLATE NOCASE UNIQUE, salt TEXT NOT NULL, password_hash TEXT NOT NULL);
CREATE TABLE profiles (user_id TEXT PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE profile_avatars (user_id TEXT PRIMARY KEY REFERENCES profiles(user_id) ON DELETE CASCADE, emoji TEXT NOT NULL DEFAULT '', photo TEXT NOT NULL DEFAULT '', mime TEXT NOT NULL DEFAULT '');
CREATE TABLE account_registration_dates (user_id TEXT PRIMARY KEY REFERENCES accounts(user_id) ON DELETE CASCADE, created_at INTEGER NOT NULL);
CREATE TABLE account_email_verification (user_id TEXT PRIMARY KEY REFERENCES accounts(user_id) ON DELETE CASCADE, verified_at INTEGER, token_hash TEXT UNIQUE, expires INTEGER, last_attempt INTEGER NOT NULL DEFAULT 0);
CREATE TABLE community_memberships (user_id TEXT PRIMARY KEY NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE, approved_at INTEGER NOT NULL, approved_by TEXT REFERENCES accounts(user_id) ON DELETE SET NULL);
CREATE TABLE reading_plans (id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, entries TEXT NOT NULL);
CREATE TABLE account_content (user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE, kind TEXT NOT NULL, item TEXT NOT NULL, value TEXT, revision INTEGER NOT NULL, mutation TEXT NOT NULL, PRIMARY KEY(user_id,kind,item));
`;

test('bcrypt verify round-trip (good/bad/utf8/malformed)', () => {
  assert.equal(bcryptVerify('correct horse battery staple', TEST_HASH), true);
  assert.equal(bcryptVerify('wrong password', TEST_HASH), false);
  assert.equal(bcryptVerify('pässwörd', '$2b$04$abcdefghijklmnopqrstuuyx2n0Zzopyr9QuYTMCfOJJOj526QVoC'), true);
  assert.equal(bcryptVerify('x', 'not-a-hash'), false);
  assert.equal(bcryptVerify('x', '$2b$99$abcdefghijklmnopqrstuu7EJV7kdjBBQxyb0HjTh9KS7.Lah/6CG'), false);
});

test('reading label parse/expand matches atlcs semantics', () => {
  assert.deepEqual(expandReading('John 3'), ['42:3']);
  assert.deepEqual(expandReading('John 4-5'), ['42:4', '42:5']);
  assert.deepEqual(expandReading('Gen 1; John 3'), ['0:1', '42:3']);
  assert.deepEqual(expandReading('Jude'), ['64:1']);
  assert.deepEqual(parseReading('John 3:16'), []); // verse-level: reported, not guessed
  assert.deepEqual(parseReading('Week 3 review'), []);
  assert.deepEqual(parseReading('John 99'), []);
});

test('export shape validation + checksum tamper detection', () => {
  const bundle = buildBundle({ campus: 'atl', parts: ['users', 'plans', 'progress'], data: fixtureData() });
  assert.deepEqual(validateBundle(bundle).errors, []);
  assert.equal(bundle.manifest.counts.users, 3);
  assert.equal(bundle.manifest.checksums.users, checksum(bundle.data.users));
  const tampered = structuredClone(bundle);
  tampered.data.users[0].email = 'evil@example.com';
  assert.ok(validateBundle(tampered).errors.some((e) => e.includes('checksum')));
  const leaky = structuredClone(bundle);
  leaky.data.users[0].reset_password_token = 'secret';
  leaky.manifest.checksums.users = checksum(leaky.data.users);
  assert.ok(validateBundle(leaky).errors.some((e) => e.includes('forbidden field')));
});

test('Georgia filter excludes UTK user/schedule/logs', () => {
  const filtered = filterToCampus(fixtureData(), 'georgia');
  assert.deepEqual(filtered.users.map((u) => u.id), [101, 102]);
  assert.deepEqual(filtered.schedules.map((s) => s.id), [10]);
  assert.deepEqual(filtered.reading_logs.map((l) => l.id), [1, 2, 3]);
  assert.equal(filterToCampus(fixtureData(), 'all').users.length, 3);
});

test('dry-run SQL generation + report (no DB touched)', () => {
  const bundle = buildBundle({ campus: 'all', parts: ['users', 'plans', 'progress', 'groups'], data: fixtureData() });
  const { sql, report } = buildImport(bundle, {
    parts: ['users', 'plans', 'progress', 'groups'], campus: 'georgia', now: 1767225600000,
  });
  assert.match(sql, /INSERT INTO accounts/);
  assert.match(sql, /legacy_credentials/);
  assert.match(sql, /preset:evc-10\|2026-01-05/);
  assert.equal(report.users.inBundle, 2);
  assert.equal(report.progress.completedLogs, 2);
  assert.equal(report.progress.skippedIncomplete, 1);
  assert.equal(report.progress.unparseableLogs, 1);
  assert.equal(report.unparseableTitles.length, 1);
  assert.deepEqual(report.notImported.map((n) => n.part), ['groups']);
  assert.ok(!sql.includes('utk@example.com'));
});

test('apply to sqlite: merge-by-email, progress marks, idempotent re-run', () => {
  const bundle = buildBundle({ campus: 'all', parts: ['users', 'plans', 'progress'], data: fixtureData() });
  const db = new DatabaseSync(':memory:');
  db.exec(atlcsSchema);
  // Pre-existing atlcs account for merged@example.com with its own password.
  db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run('existing-uuid', 'merged@example.com', 'saltX', 'hashX');
  db.prepare('INSERT INTO profiles VALUES (?,?)').run('existing-uuid', 'Existing Name');
  // Existing progress that must union, not be overwritten.
  db.prepare('INSERT INTO account_content VALUES (?,?,?,?,?,?)')
    .run('existing-uuid', 'reading-progress', 'preset:evc-10|2026-01-05', '{"0:1":true}', 3, 'mut-existing');

  const { sql } = buildImport(bundle, { parts: ['users', 'plans', 'progress'], campus: 'georgia', now: 1767225600000 });
  db.exec(sql);

  const accounts = db.prepare('SELECT email,password_hash FROM accounts ORDER BY email').all();
  assert.deepEqual(accounts.map((a) => a.email), ['ada@example.com', 'merged@example.com']);
  assert.equal(accounts.find((a) => a.email === 'merged@example.com').password_hash, 'hashX'); // atlcs password kept
  assert.equal(accounts.find((a) => a.email === 'ada@example.com').password_hash, LEGACY_PLACEHOLDER);

  const legacy = db.prepare('SELECT username,bcrypt_hash FROM legacy_credentials').all();
  assert.equal(legacy.length, 1); // only newly created Ada, not merged account
  assert.equal(legacy[0].username, 'ada');
  assert.equal(bcryptVerify('correct horse battery staple', legacy[0].bcrypt_hash), true);

  const ada = db.prepare("SELECT user_id FROM accounts WHERE email='ada@example.com'").get();
  const progress = db.prepare(
    "SELECT item,value FROM account_content WHERE user_id=? AND kind='reading-progress' ORDER BY item").all(ada.user_id);
  assert.deepEqual(progress.map((p) => p.item), ['preset:evc-10|2026-01-05', 'preset:evc-10|2026-01-07']);
  assert.deepEqual(JSON.parse(progress[0].value), { '42:3': '2026-01-05T12:00:00Z' });
  assert.ok('previous' in JSON.parse(progress[1].value)); // unparseable breadcrumb

  const selection = db.prepare(
    "SELECT value FROM account_content WHERE user_id=? AND kind='reading-selection'").get(ada.user_id);
  assert.equal(JSON.parse(selection.value), 'preset:evc-10');
  const plan = db.prepare("SELECT name,entries FROM reading_plans WHERE id='evc-10'").get();
  assert.equal(JSON.parse(plan.entries).length, 3);
  assert.equal(db.prepare("SELECT name FROM profiles WHERE user_id='existing-uuid'").get().name, 'Existing Name');

  // Idempotent re-run: same SQL again changes no counts or values.
  const snapshot = () => JSON.stringify({
    accounts: db.prepare('SELECT * FROM accounts ORDER BY email').all(),
    content: db.prepare('SELECT user_id,kind,item,value,revision FROM account_content ORDER BY user_id,kind,item').all(),
    legacy: db.prepare('SELECT user_id,username FROM legacy_credentials').all(),
    map: db.prepare('SELECT entity,legacy_id,new_id FROM legacy_id_map ORDER BY entity,legacy_id').all(),
    plans: db.prepare('SELECT * FROM reading_plans ORDER BY id').all(),
  });
  const before = snapshot();
  db.exec(sql);
  assert.equal(snapshot(), before);
  db.close();
});

test('progress without users/plans is rejected', () => {
  const bundle = buildBundle({ campus: 'atl', parts: ['progress'], data: fixtureData() });
  assert.throws(() => buildImport(bundle, { parts: ['progress'] }), /requires users and plans/);
});

console.log(`\n${passed} tests passed`);
