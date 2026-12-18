#!/usr/bin/env node
// One-time Every Verse Counts -> atlcs-app importer (D1/SQLite).
//
// Default is DRY-RUN: validates the bundle, writes import.sql + a JSON
// report, touches no database. Apply explicitly:
//   node import_atlcs.mjs --bundle evc-export.json --only users,plans,progress
//   node import_atlcs.mjs --bundle evc-export.json --apply --wrangler-db <DB> --remote
//   node import_atlcs.mjs --bundle evc-export.json --apply-sqlite rehearsal.db
//
// The generated SQL is idempotent: legacy_id_map keys every imported row,
// merge-by-email is resolved inside SQL, progress marks union via
// json_patch, and re-running the same bundle changes nothing.
// Parts groups/messages/leaderboard/raffle have no atlcs home in v1:
// they are reported as NOT IMPORTED, never silently dropped.

import { readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { validateBundle, parseParts, IMPORTABLE_PARTS } from './lib/bundle.mjs';
import { parseReading, expandReading } from './lib/books.mjs';

export const LEGACY_PLACEHOLDER = 'evc-legacy-pending';

const sqlStr = (v) => (v === null || v === undefined ? 'NULL' : `'${String(v).replaceAll("'", "''")}'`);
const sqlInt = (v) => (v === null || v === undefined ? 'NULL' : String(Math.trunc(Number(v))));
const epochMs = (iso) => (iso ? Date.parse(iso) : null);
const mutationFor = (s) => {
  const h = createHash('sha256').update(s).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

export function displayName(user) {
  const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const first = clean(user.first_name);
  const full = [first, clean(user.last_name)].filter(Boolean).join(' ') || null;
  const byPref = {
    first_name: first, full, full_name: full, username: clean(user.username),
  }[user.display_name_preference];
  return (byPref || full || clean(user.name) || clean(user.nickname) ||
    clean(user.username) || String(user.email || 'member').split('@')[0]).slice(0, 60);
}

export function planIdFor(scheduleId) {
  // atlcs account-content planPattern: get-rooted | preset:<1-80 chars> | custom:<uuid>
  return `preset:evc-${scheduleId}`;
}
export function readingPlanRowId(scheduleId) {
  return `evc-${scheduleId}`;
}

/**
 * Build import SQL + report from a validated bundle.
 * existing (optional snapshot): {accounts:[{user_id,email}],
 *   legacy_id_map:[{entity,legacy_id,new_id}]} — used only to estimate
 *   merges and reuse UUIDs in dry-run; SQL is correct without it.
 */
/** Defense-in-depth campus filter (exporter already scopes; this re-checks). */
export function filterToCampus(data, campusSlug) {
  if (!campusSlug || campusSlug === 'all') return data;
  const slug = campusSlug === 'georgia' ? 'atl' : campusSlug;
  const campus = (data.campuses ?? []).find((c) => c.slug === slug);
  if (!campus) throw new Error(`campus slug ${slug} not in bundle campuses; cannot filter`);
  const users = (data.users ?? []).filter((u) => u.campus_id === campus.id);
  const userIds = new Set(users.map((u) => u.id));
  const schedules = (data.schedules ?? []).filter((s) => s.campus_id === campus.id || s.campus_id == null);
  const scheduleIds = new Set(schedules.map((s) => s.id));
  const portions = (data.portions ?? []).filter((p) => scheduleIds.has(p.bible_schedule_id));
  const portionIds = new Set(portions.map((p) => p.id));
  const groups = (data.groups ?? []).filter((g) => g.campus_id === campus.id || g.campus_id == null);
  const groupIds = new Set(groups.map((g) => g.id));
  return {
    ...data,
    campuses: [campus], users, schedules, portions, groups,
    enrollments: (data.enrollments ?? []).filter((e) => userIds.has(e.user_id) && scheduleIds.has(e.bible_schedule_id)),
    reading_logs: (data.reading_logs ?? []).filter((l) => userIds.has(l.user_id) && portionIds.has(l.reading_portion_id)),
    avatars: (data.avatars ?? []).filter((a) => userIds.has(a.user_id)),
    group_memberships: (data.group_memberships ?? []).filter((m) => groupIds.has(m.group_id)),
    group_messages: (data.group_messages ?? []).filter((m) => groupIds.has(m.group_id)),
  };
}

export function buildImport(bundle, {
  parts = ['users', 'plans', 'progress'],
  existing = null,
  communityApprove = false,
  overwritePlans = false,
  dropUnparseableEntries = false,
  campus = null,
  now = Date.now(),
  uuid = randomUUID,
} = {}) {
  const data = filterToCampus(bundle.data, campus ?? bundle.manifest.campus);
  const report = {
    parts, notImported: [], users: {}, plans: {}, progress: {}, avatars: {},
    warnings: [], unparseableTitles: [], duplicateEmails: [],
  };
  const stmts = [];
  const push = (s) => stmts.push(s);

  push(`-- EVC -> atlcs import, generated ${new Date(now).toISOString()}, parts=${parts.join(',')}`);
  push('PRAGMA foreign_keys=ON;');
  push(`CREATE TABLE IF NOT EXISTS legacy_id_map (
  entity TEXT NOT NULL, legacy_id TEXT NOT NULL, new_id TEXT NOT NULL,
  created_at INTEGER NOT NULL, PRIMARY KEY(entity, legacy_id));`);
  push(`CREATE TABLE IF NOT EXISTS legacy_credentials (
  user_id TEXT PRIMARY KEY REFERENCES accounts(user_id) ON DELETE CASCADE,
  username TEXT, bcrypt_hash TEXT NOT NULL, created_at INTEGER NOT NULL);`);

  const existingByEmail = new Map((existing?.accounts ?? []).map((a) => [String(a.email).toLowerCase(), a.user_id]));
  const existingMap = new Map((existing?.legacy_id_map ?? []).map((m) => [`${m.entity}:${m.legacy_id}`, m.new_id]));

  // ---------- users ----------
  const userNewId = new Map(); // legacy id -> planned new id (estimate)
  if (parts.includes('users')) {
    const seenEmail = new Map();
    let created = 0, mergedEstimate = 0, skipped = 0, legacyHashes = 0, admins = [];
    for (const user of data.users ?? []) {
      const email = String(user.email || '').trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
        skipped++; report.warnings.push(`user ${user.id}: invalid email, skipped`); continue;
      }
      if (seenEmail.has(email)) {
        skipped++; report.duplicateEmails.push({ legacy_id: user.id, duplicates_legacy_id: seenEmail.get(email) });
        continue;
      }
      seenEmail.set(email, user.id);
      if (user.admin) admins.push(user.id);
      const plannedId = existingMap.get(`user:${user.id}`) || existingByEmail.get(email) || uuid();
      userNewId.set(user.id, plannedId);
      if (existingByEmail.has(email) && !existingMap.has(`user:${user.id}`)) mergedEstimate++; else created++;

      // 1) If email already in atlcs, map legacy user onto that account.
      push(`INSERT INTO legacy_id_map(entity,legacy_id,new_id,created_at)
  SELECT 'user',${sqlStr(user.id)},user_id,${now} FROM accounts WHERE email=${sqlStr(email)}
  ON CONFLICT(entity,legacy_id) DO NOTHING;`);
      // 2) Otherwise map to a fresh UUID.
      push(`INSERT INTO legacy_id_map(entity,legacy_id,new_id,created_at) VALUES('user',${sqlStr(user.id)},${sqlStr(plannedId)},${now})
  ON CONFLICT(entity,legacy_id) DO NOTHING;`);
      // 3) Create account only if email not present (placeholder password;
      //    real credential is the legacy bcrypt hash, see hook).
      push(`INSERT INTO accounts(user_id,email,salt,password_hash)
  SELECT new_id,${sqlStr(email)},${sqlStr(LEGACY_PLACEHOLDER)},${sqlStr(LEGACY_PLACEHOLDER)}
  FROM legacy_id_map WHERE entity='user' AND legacy_id=${sqlStr(user.id)}
    AND NOT EXISTS (SELECT 1 FROM accounts WHERE email=${sqlStr(email)});`);
      // 4) Profile / registration / verification (never overwrite existing).
      push(`INSERT OR IGNORE INTO profiles(user_id,name)
  SELECT new_id,${sqlStr(displayName(user))} FROM legacy_id_map WHERE entity='user' AND legacy_id=${sqlStr(user.id)};`);
      if (user.created_at) {
        push(`INSERT OR IGNORE INTO account_registration_dates(user_id,created_at)
  SELECT new_id,${sqlInt(epochMs(user.created_at))} FROM legacy_id_map WHERE entity='user' AND legacy_id=${sqlStr(user.id)};`);
      }
      if (user.confirmed_at) {
        push(`INSERT OR IGNORE INTO account_email_verification(user_id,verified_at)
  SELECT new_id,${sqlInt(epochMs(user.confirmed_at))} FROM legacy_id_map WHERE entity='user' AND legacy_id=${sqlStr(user.id)};`);
      }
      if (communityApprove) {
        push(`INSERT OR IGNORE INTO community_memberships(user_id,approved_at,approved_by)
  SELECT new_id,${now},NULL FROM legacy_id_map WHERE entity='user' AND legacy_id=${sqlStr(user.id)};`);
      }
      // 5) Legacy bcrypt credential, only for accounts we just created
      //    (placeholder password). Merged accounts keep atlcs password;
      //    after verify-then-rehash the row is deleted and re-runs of
      //    this import will not resurrect it (placeholder is gone).
      const hash = user.encrypted_password;
      if (typeof hash === 'string' && /^\$2[aby]\$\d{2}\$/.test(hash) && !user.password_change_required) {
        legacyHashes++;
        push(`INSERT INTO legacy_credentials(user_id,username,bcrypt_hash,created_at)
  SELECT m.new_id,${sqlStr(user.username ?? null)},${sqlStr(hash)},${now}
  FROM legacy_id_map m JOIN accounts a ON a.user_id=m.new_id
  WHERE m.entity='user' AND m.legacy_id=${sqlStr(user.id)} AND a.password_hash=${sqlStr(LEGACY_PLACEHOLDER)}
  ON CONFLICT(user_id) DO NOTHING;`);
      } else if (user.password_change_required) {
        report.warnings.push(`user ${user.id}: password_change_required, legacy hash not stored (forced reset)`);
      }
    }
    report.users = {
      inBundle: (data.users ?? []).length, plannedNew: created,
      mergedEstimate: existing ? mergedEstimate : 'unknown without --existing snapshot (SQL merges by email)',
      skipped, legacyHashesStored: legacyHashes,
      adminLegacyIds: admins,
      note: 'admin flag NOT imported as atlcs role; promote manually',
      communityApprove,
    };
  }

  // ---------- plans ----------
  const portionById = new Map();
  const scheduleEntries = new Map(); // schedule id -> Map date -> title
  if (parts.includes('plans')) {
    for (const portion of data.portions ?? []) {
      portionById.set(portion.id, portion);
      if (!portion.reading_date || !portion.title) continue;
      if (!scheduleEntries.has(portion.bible_schedule_id)) scheduleEntries.set(portion.bible_schedule_id, new Map());
      const byDate = scheduleEntries.get(portion.bible_schedule_id);
      const prev = byDate.get(portion.reading_date);
      byDate.set(portion.reading_date, prev ? `${prev}; ${portion.title}` : portion.title);
    }
    let planCount = 0, entryCount = 0, mergedSameDate = 0;
    for (const schedule of data.schedules ?? []) {
      const byDate = scheduleEntries.get(schedule.id) ?? new Map();
      const entries = [];
      for (const [date, title] of [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b))) {
        if (!parseReading(title).length) {
          report.unparseableTitles.push({ schedule_id: schedule.id, date, title });
          if (dropUnparseableEntries) continue;
        }
        if (title.includes(';')) mergedSameDate++;
        entries.push([date, title]);
      }
      entryCount += entries.length;
      planCount++;
      const name = (schedule.name || `EVC plan ${schedule.id}`).slice(0, 80);
      push(`INSERT INTO legacy_id_map(entity,legacy_id,new_id,created_at) VALUES('schedule',${sqlStr(schedule.id)},${sqlStr(planIdFor(schedule.id))},${now})
  ON CONFLICT(entity,legacy_id) DO NOTHING;`);
      push(overwritePlans
        ? `INSERT INTO reading_plans(id,name,entries) VALUES(${sqlStr(readingPlanRowId(schedule.id))},${sqlStr(name)},${sqlStr(JSON.stringify(entries))})
  ON CONFLICT(id) DO UPDATE SET name=excluded.name,entries=excluded.entries;`
        : `INSERT INTO reading_plans(id,name,entries) VALUES(${sqlStr(readingPlanRowId(schedule.id))},${sqlStr(name)},${sqlStr(JSON.stringify(entries))})
  ON CONFLICT(id) DO NOTHING;`);
    }
    report.plans = {
      schedules: planCount, entries: entryCount, mergedSameDateEntries: mergedSameDate,
      unparseableTitles: report.unparseableTitles.length,
      note: 'plan selection value is preset:evc-<scheduleId>; reading_plans.id is evc-<scheduleId> (verify against frontend preset handling)',
    };
  } else {
    for (const portion of data.portions ?? []) portionById.set(portion.id, portion);
  }

  // ---------- progress ----------
  if (parts.includes('progress')) {
    if (!parts.includes('users') || !parts.includes('plans')) {
      throw new Error('--only progress requires users and plans in the same import');
    }
    // Active selection: personal schedule, else first enrollment.
    const enrollmentsByUser = new Map();
    for (const e of data.enrollments ?? []) {
      if (!enrollmentsByUser.has(e.user_id)) enrollmentsByUser.set(e.user_id, []);
      enrollmentsByUser.get(e.user_id).push(e.bible_schedule_id);
    }
    let selections = 0;
    for (const user of data.users ?? []) {
      if (!userNewId.has(user.id)) continue;
      const scheduleId = user.personal_bible_schedule_id ?? enrollmentsByUser.get(user.id)?.[0];
      if (!scheduleId) continue;
      selections++;
      const value = JSON.stringify(planIdFor(scheduleId));
      push(`INSERT INTO account_content(user_id,kind,item,value,revision,mutation)
  SELECT new_id,'reading-selection','active',${sqlStr(value)},1,${sqlStr(mutationFor(`sel:${user.id}:${scheduleId}`))}
  FROM legacy_id_map WHERE entity='user' AND legacy_id=${sqlStr(user.id)}
  ON CONFLICT(user_id,kind,item) DO NOTHING;`);
    }

    // Completed logs -> chapter marks per (user, plan, date).
    const marksByKey = new Map(); // user|schedule|date -> {userId,scheduleId,date,marks:{}}
    let completedLogs = 0, skippedIncomplete = 0, unparseableLogs = 0, orphanLogs = 0;
    const dedupe = new Map(); // user|portion -> log (completed wins, latest updated)
    for (const log of data.reading_logs ?? []) {
      const k = `${log.user_id}|${log.reading_portion_id}`;
      const prev = dedupe.get(k);
      if (!prev || (log.completed && !prev.completed) ||
          (log.completed === prev.completed && String(log.updated_at) > String(prev.updated_at))) {
        dedupe.set(k, log);
      }
    }
    for (const log of dedupe.values()) {
      if (!log.completed) { skippedIncomplete++; continue; }
      const portion = portionById.get(log.reading_portion_id);
      if (!portion || !portion.reading_date || !userNewId.has(log.user_id)) { orphanLogs++; continue; }
      completedLogs++;
      const k = `${log.user_id}|${portion.bible_schedule_id}|${portion.reading_date}`;
      if (!marksByKey.has(k)) {
        marksByKey.set(k, { userId: log.user_id, scheduleId: portion.bible_schedule_id, date: portion.reading_date, marks: {} });
      }
      const entry = marksByKey.get(k);
      const marks = expandReading(portion.title || '');
      if (!marks.length) {
        unparseableLogs++;
        entry.marks.previous = log.updated_at || true; // breadcrumb; not completion
      } else {
        for (const mark of marks) entry.marks[mark] = log.updated_at || true;
      }
    }
    for (const { userId, scheduleId, date, marks } of marksByKey.values()) {
      const item = `${planIdFor(scheduleId)}|${date}`;
      const value = JSON.stringify(marks);
      push(`INSERT INTO account_content(user_id,kind,item,value,revision,mutation)
  SELECT new_id,'reading-progress',${sqlStr(item)},${sqlStr(value)},1,${sqlStr(mutationFor(`prog:${userId}:${item}:${value}`))}
  FROM legacy_id_map WHERE entity='user' AND legacy_id=${sqlStr(userId)}
  ON CONFLICT(user_id,kind,item) DO UPDATE SET
    value=json_patch(account_content.value, excluded.value),
    revision=account_content.revision+1, mutation=excluded.mutation
  WHERE account_content.value <> json_patch(account_content.value, excluded.value);`);
    }
    report.progress = {
      enrollments: (data.enrollments ?? []).length, selectionsPlanned: selections,
      completedLogs, skippedIncomplete, unparseableLogs, orphanLogs,
      progressRows: marksByKey.size,
      note: 'only active selection imports; other enrollments are history in the bundle',
    };
  }

  // ---------- avatars ----------
  if (parts.includes('avatars')) {
    let withPhoto = 0, metadataOnly = 0;
    for (const avatar of data.avatars ?? []) {
      if (avatar.photo_base64 && avatar.mime) {
        withPhoto++;
        push(`INSERT OR IGNORE INTO profile_avatars(user_id,emoji,photo,mime)
  SELECT new_id,'',${sqlStr(avatar.photo_base64)},${sqlStr(avatar.mime)}
  FROM legacy_id_map WHERE entity='user' AND legacy_id=${sqlStr(avatar.user_id)};`);
      } else metadataOnly++;
    }
    report.avatars = {
      inBundle: (data.avatars ?? []).length, imported: withPhoto, metadataOnly,
      note: metadataOnly ? 'metadata-only avatars need files moved from Active Storage, resized <=512KB, added as photo_base64+mime' : undefined,
    };
  }

  // ---------- not-yet-compatible parts: report only ----------
  const archiveCounts = {
    groups: ['groups', 'group_memberships'], messages: ['group_messages'],
    leaderboard: ['leaderboard_exclusions'], raffle: ['raffle_rounds', 'raffle_results'],
  };
  for (const part of parts) {
    if (IMPORTABLE_PARTS.includes(part)) continue;
    const counts = {};
    for (const keyName of archiveCounts[part] ?? []) counts[keyName] = (data[keyName] ?? []).length;
    report.notImported.push({ part, counts, reason: 'no atlcs home in v1; archive in bundle only' });
  }

  return { sql: stmts.join('\n') + '\n', report };
}

// ---------- CLI ----------
function parseArgs(argv) {
  const opts = { only: null, apply: false, wranglerDb: null, remote: false, local: false,
    applySqlite: null, sqlOut: 'import.sql', reportOut: 'import-report.json',
    existing: null, communityApprove: false, overwritePlans: false,
    dropUnparseableEntries: false, decryptEnv: null, campus: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => argv[++i] ?? (() => { throw new Error(`${arg} needs a value`); })();
    switch (arg) {
      case '--bundle': opts.bundle = next(); break;
      case '--only': opts.only = next(); break;
      case '--apply': opts.apply = true; break;
      case '--wrangler-db': opts.wranglerDb = next(); break;
      case '--remote': opts.remote = true; break;
      case '--local': opts.local = true; break;
      case '--apply-sqlite': opts.applySqlite = next(); break;
      case '--sql-out': opts.sqlOut = next(); break;
      case '--report-out': opts.reportOut = next(); break;
      case '--existing': opts.existing = next(); break;
      case '--community-approve': opts.communityApprove = true; break;
      case '--overwrite-plans': opts.overwritePlans = true; break;
      case '--drop-unparseable-entries': opts.dropUnparseableEntries = true; break;
      case '--decrypt-passphrase-env': opts.decryptEnv = next(); break;
      case '--campus': opts.campus = next(); break;
      case '-h': case '--help':
        console.log('See README.md. Default dry-run; --apply --wrangler-db NAME (--remote|--local) or --apply-sqlite PATH to apply.');
        process.exit(0);
        break;
      default: throw new Error(`unknown option ${arg}`);
    }
  }
  return opts;
}

function readBundle(opts) {
  if (!opts.bundle) throw new Error('--bundle PATH required');
  if (opts.decryptEnv) {
    const res = spawnSync('openssl',
      ['enc', '-d', '-aes-256-cbc', '-pbkdf2', '-pass', `env:${opts.decryptEnv}`, '-in', opts.bundle],
      { env: process.env, maxBuffer: 512 * 1024 * 1024 });
    if (res.status !== 0) throw new Error('openssl decryption failed (wrong passphrase?)');
    return JSON.parse(res.stdout.toString('utf8'));
  }
  return JSON.parse(readFileSync(opts.bundle, 'utf8'));
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const bundle = readBundle(opts);
  const { errors, warnings } = validateBundle(bundle);
  if (errors.length) { console.error('Bundle invalid:\n- ' + errors.join('\n- ')); process.exit(1); }
  warnings.forEach((w) => console.warn('warning:', w));

  const parts = parseParts(opts.only, bundle.manifest.parts?.filter((p) => IMPORTABLE_PARTS.includes(p)));
  const existing = opts.existing ? JSON.parse(readFileSync(opts.existing, 'utf8')) : null;
  const { sql, report } = buildImport(bundle, {
    parts, existing, communityApprove: opts.communityApprove,
    overwritePlans: opts.overwritePlans, dropUnparseableEntries: opts.dropUnparseableEntries, campus: opts.campus,
  });
  report.bundle = { campus: bundle.manifest.campus, exported_at: bundle.manifest.exported_at, counts: bundle.manifest.counts };

  writeFileSync(opts.sqlOut, sql, { mode: 0o600 });
  chmodSync(opts.sqlOut, 0o600); // contains bcrypt hashes
  writeFileSync(opts.reportOut, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  console.log(`SQL written to ${opts.sqlOut} (mode 0600, contains password hashes)`);

  if (opts.applySqlite) {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(opts.applySqlite);
    db.exec(sql);
    db.close();
    console.log(`Applied to sqlite ${opts.applySqlite}`);
  } else if (opts.apply) {
    if (!opts.wranglerDb || opts.remote === opts.local) {
      throw new Error('--apply requires --wrangler-db NAME and exactly one of --remote/--local');
    }
    const args = ['d1', 'execute', opts.wranglerDb, opts.remote ? '--remote' : '--local', '--file', opts.sqlOut, '-y'];
    console.log('Running: wrangler', args.join(' '));
    const res = spawnSync('wrangler', args, { stdio: 'inherit' });
    if (res.status !== 0) throw new Error(`wrangler exited ${res.status}; SQL file kept at ${opts.sqlOut}`);
    console.log('Applied via wrangler. Delete SQL + bundle after validation (see README).');
  } else {
    console.log('DRY-RUN: nothing applied. Re-run with --apply ... when ready.');
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
