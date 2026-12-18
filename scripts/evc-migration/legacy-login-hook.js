// Legacy EVC password verify-then-rehash hook for atlcs-app.
// NOT pushed anywhere yet — integrate deliberately (see README):
//
// 1. Copy lib/bcrypt.mjs into atlcs worker/ as worker/bcrypt.js
//    (it is dependency-free ESM; rename export if needed).
// 2. Add atlcs-legacy-credentials.sql as the next drizzle migration.
// 3. In worker/accounts.js sign-in branch, the current check is:
//      const hash = await passwordHash(password, existing?.salt ?? '...');
//      if (!existing || !same(existing.password_hash, hash)) throw 401;
//    Replace with:
//      const hash = await passwordHash(password, existing?.salt ?? '...');
//      if (!existing || (!same(existing.password_hash, hash) &&
//          !await verifyLegacyAndRehash(env.DB, existing, password, passwordHash, encode64))) throw 401;
//    then re-read `existing` (salt/password_hash changed) before the
//    session-minting batch, which guards on salt+password_hash.
//    MFA verification after this point is unchanged and still required.
// 4. Sunset: delete this file, worker/bcrypt.js and legacy_credentials
//    after the migration window; stragglers use email-code reset.
//
// CPU note: bcrypt cost 11-12 verify is ~250ms+ of pure JS. Check Workers
// CPU limits on the atlcs plan; auth rate limiting (authLimit) already runs
// before this in the sign-in flow and must stay before it.

import { bcryptVerify } from './bcrypt.js';

/**
 * If the account has a legacy EVC bcrypt credential and the password
 * matches, upgrade it to atlcs PBKDF2 and delete the legacy row.
 * Mutates `existing` to the new salt/password_hash. Returns true on success.
 */
export async function verifyLegacyAndRehash(db, existing, password, passwordHash, encode64) {
  if (!existing || typeof password !== 'string' || password.length > 128) return false;
  const legacy = await db.prepare(
    'SELECT bcrypt_hash FROM legacy_credentials WHERE user_id=?',
  ).bind(existing.user_id).first();
  if (!legacy) return false;
  if (!bcryptVerify(password, legacy.bcrypt_hash)) return false;

  const salt = encode64(crypto.getRandomValues(new Uint8Array(16)));
  const hashed = await passwordHash(password, salt);
  const [updated] = await db.batch([
    // Only upgrade the placeholder credential the importer created; if the
    // password was already changed/reset, do not clobber it.
    db.prepare(`UPDATE accounts SET salt=?,password_hash=? WHERE user_id=?
      AND password_hash='evc-legacy-pending'`).bind(salt, hashed, existing.user_id),
    db.prepare(`DELETE FROM legacy_credentials WHERE user_id=?
      AND EXISTS (SELECT 1 FROM accounts WHERE user_id=? AND salt=? AND password_hash=?)`)
      .bind(existing.user_id, existing.user_id, salt, hashed),
  ]);
  if (!updated.meta.changes) return false;
  existing.salt = salt;
  existing.password_hash = hashed;
  return true;
}
