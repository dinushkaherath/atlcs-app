// Shared export-bundle format between export_evc.rb and import_atlcs.mjs.
// Bundle = one JSON file:
// {
//   manifest: { format, version, exported_at, source, campus, parts,
//               counts: {users: n, ...}, checksums: {users: sha256hex, ...} },
//   data: { campuses: [...], users: [...], schedules: [...], portions: [...],
//           enrollments: [...], reading_logs: [...], avatars: [...],
//           groups: [...], group_memberships: [...], group_messages: [...],
//           leaderboard_exclusions: [...], raffle_rounds: [...],
//           raffle_results: [...] }
// }
// Checksums are SHA-256 over the canonical JSON of each data array
// (JSON.stringify with sorted object keys, arrays in exported order).
// The Ruby exporter implements the identical canonicalization.

import { createHash } from 'node:crypto';

export const BUNDLE_FORMAT = 'evc-export';
export const BUNDLE_VERSION = 1;

export const ALL_PARTS = [
  'users', 'plans', 'progress', 'avatars',
  'groups', 'messages', 'leaderboard', 'raffle',
];
// Parts the importer can actually apply to atlcs today. The rest are
// exported for archive/report only and are clearly marked at runtime.
export const IMPORTABLE_PARTS = ['users', 'plans', 'progress', 'avatars'];
export const DEFAULT_PARTS = ['users', 'plans', 'progress'];

// data key -> part that controls it
export const DATA_KEYS = {
  campuses: 'users',
  users: 'users',
  schedules: 'plans',
  portions: 'plans',
  enrollments: 'progress',
  reading_logs: 'progress',
  avatars: 'avatars',
  groups: 'groups',
  group_memberships: 'groups',
  group_messages: 'messages',
  leaderboard_exclusions: 'leaderboard',
  raffle_rounds: 'raffle',
  raffle_results: 'raffle',
};

export function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
}

export function checksum(rows) {
  return createHash('sha256').update(canonical(rows), 'utf8').digest('hex');
}

export function buildBundle({ campus, parts, data, exportedAt = new Date().toISOString(), source = 'every_verse_counts (Rails)' }) {
  const counts = {};
  const checksums = {};
  for (const [keyName, rows] of Object.entries(data)) {
    counts[keyName] = rows.length;
    checksums[keyName] = checksum(rows);
  }
  return {
    manifest: {
      format: BUNDLE_FORMAT, version: BUNDLE_VERSION, exported_at: exportedAt,
      source, campus, parts, counts, checksums,
    },
    data,
  };
}

/** Validate shape + checksums. Returns {errors, warnings}. */
export function validateBundle(bundle) {
  const errors = [];
  const warnings = [];
  if (!bundle || typeof bundle !== 'object') return { errors: ['bundle is not an object'], warnings };
  const { manifest, data } = bundle;
  if (!manifest || manifest.format !== BUNDLE_FORMAT) errors.push('manifest.format missing or not evc-export');
  if (manifest && manifest.version !== BUNDLE_VERSION) {
    errors.push(`unsupported bundle version ${manifest.version} (expected ${BUNDLE_VERSION})`);
  }
  if (!data || typeof data !== 'object') { errors.push('data missing'); return { errors, warnings }; }
  for (const [keyName, rows] of Object.entries(data)) {
    if (!(keyName in DATA_KEYS)) { warnings.push(`unknown data key "${keyName}" ignored`); continue; }
    if (!Array.isArray(rows)) { errors.push(`data.${keyName} is not an array`); continue; }
    if (manifest?.counts && manifest.counts[keyName] !== rows.length) {
      errors.push(`count mismatch for ${keyName}: manifest ${manifest.counts[keyName]} vs actual ${rows.length}`);
    }
    if (manifest?.checksums?.[keyName] && manifest.checksums[keyName] !== checksum(rows)) {
      errors.push(`checksum mismatch for ${keyName} — bundle corrupted or tampered`);
    }
  }
  // Never accept credential material beyond the bcrypt hash itself.
  const forbidden = ['reset_password_token', 'confirmation_token', 'unlock_token', 'tokens',
    'current_sign_in_ip', 'last_sign_in_ip'];
  for (const user of data.users ?? []) {
    for (const field of forbidden) {
      if (field in user) errors.push(`users row id=${user.id} contains forbidden field ${field}; re-export with the exporter allowlist`);
    }
  }
  return { errors, warnings };
}

export function parseParts(flagValue, fallback = DEFAULT_PARTS) {
  if (!flagValue) return [...fallback];
  if (flagValue === 'all') return [...ALL_PARTS];
  const parts = flagValue.split(',').map((s) => s.trim()).filter(Boolean);
  const unknown = parts.filter((p) => !ALL_PARTS.includes(p));
  if (unknown.length) throw new Error(`unknown part(s): ${unknown.join(', ')} (valid: ${ALL_PARTS.join(', ')}, all)`);
  return parts;
}
