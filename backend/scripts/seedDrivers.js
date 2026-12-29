import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import pool from '../src/config/db.js';
import { check } from '../src/errors.js';
import { bodyObject, driverPhone, text } from '../src/validation.js';
import { CONFIG_LOCK, transaction } from '../src/services/deliveries.js';
import { SCHEDULING_LOCK } from '../src/services/trips.js';
import { audit } from '../src/services/configuration.js';
import { readDriverPhone, saveDriverPhone } from '../src/services/driverContacts.js';
import { revokeDriverAccess } from '../src/services/driverLogin.js';

// Never bundle real employee PII in tracked source files.
// Supply a git-ignored private JSON file (e.g. ../database/private-imports/uat-drivers.json)
// or pass --synthetic for local UAT fixtures.
const SYNTHETIC_DRIVERS = [
  { full_name: 'Synthetic UAT Driver 1', preferred_name: 'Driver 1', email: 'driver1@uat.deliverflow.invalid', phone_number: '+60100000001' },
  { full_name: 'Synthetic UAT Driver 2', preferred_name: 'Driver 2', email: 'driver2@uat.deliverflow.invalid', phone_number: '+60100000002' },
  { full_name: 'Synthetic UAT Driver 3', preferred_name: 'Driver 3', email: 'driver3@uat.deliverflow.invalid', phone_number: '+60100000003' },
];

function parseDrivers(raw) {
  check(Array.isArray(raw) && raw.length > 0 && raw.length <= 100, 400, 'Provide 1-100 driver records');
  return raw.map(entry => {
    bodyObject(entry, ['full_name', 'preferred_name', 'email', 'phone_number', 'country', 'number']);
    const email = text(entry.email, 'email', 255).toLowerCase();
    check(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email), 400, `Invalid driver email: ${email}`);
    const rawPhone = entry.phone_number ?? `${entry.country ?? ''}${entry.number ?? ''}`;
    return {
      full_name: text(entry.full_name, 'full_name', 150),
      preferred_name: text(entry.preferred_name, 'preferred_name', 100),
      email,
      phone_number: driverPhone(rawPhone),
    };
  });
}

try {
  assert.ok(process.argv.includes('--confirm-local-uat'), 'Explicit --confirm-local-uat flag required');
  assert.notEqual(process.env.NODE_ENV, 'production', 'Refusing to seed UAT drivers in production');
  assert.ok(['127.0.0.1', 'localhost', '::1'].includes(process.env.DB_HOST), 'Database host must be local');

  const synthetic = process.argv.includes('--synthetic');
  const fileArg = process.argv.find(arg => arg.startsWith('--file='))?.slice('--file='.length);
  const actorEmail = process.argv.find(arg => arg.startsWith('--actor='))?.slice('--actor='.length);
  assert.ok(synthetic || fileArg, 'Pass --synthetic or --file=<private-json-path> (never store real contacts in Git)');

  const source = synthetic
    ? SYNTHETIC_DRIVERS
    : JSON.parse(await readFile(resolve(fileArg), 'utf8'));
  const drivers = parseDrivers(source);

  await transaction(pool, async db => {
    await db.query('SELECT pg_advisory_xact_lock($1)', [CONFIG_LOCK]);
    await db.query('SELECT pg_advisory_xact_lock($1)', [SCHEDULING_LOCK]);

    let actor = null;
    if (actorEmail) {
      actor = (await db.query(
        "SELECT id, role FROM app_users WHERE lower(email)=lower($1) AND is_active=TRUE AND role IN ('MANAGEMENT','ADMIN') FOR SHARE",
        [actorEmail]
      )).rows[0];
      check(actor, 403, 'Active Management or Admin actor required when --actor is specified');
    }

    for (const d of drivers) {
      const existing = (await db.query('SELECT * FROM app_users WHERE lower(email)=$1 FOR UPDATE', [d.email])).rows[0];
      if (existing) {
        check(existing.role === 'DRIVER', 409, `Refusing to overwrite non-DRIVER account (${d.email})`);
        check(existing.is_active, 409, `Refusing to silently reactivate disabled driver (${d.email}); use Admin/Resources UI`);
      }
      const previousPhone = existing ? await readDriverPhone(db, existing.id) : null;
      const saved = existing
        ? (await db.query(
            'UPDATE app_users SET full_name=$2, preferred_name=$3 WHERE id=$1 RETURNING id, full_name, preferred_name, email, role, is_active',
            [existing.id, d.full_name, d.preferred_name]
          )).rows[0]
        : (await db.query(
            "INSERT INTO app_users(full_name, email, role, preferred_name, is_active) VALUES ($1,$2,'DRIVER',$3,TRUE) RETURNING id, full_name, preferred_name, email, role, is_active",
            [d.full_name, d.email, d.preferred_name]
          )).rows[0];

      const auditActor = actor ?? { id: saved.id };
      await saveDriverPhone(db, saved.id, d.phone_number, auditActor.id);
      if (existing && previousPhone && previousPhone !== d.phone_number) {
        await revokeDriverAccess(db, saved.id, auditActor.id);
      }
      await audit(db, auditActor, 'driver', saved.id, existing ? { ...existing, phone_number: previousPhone } : null, {
        ...saved,
        phone_number: d.phone_number,
        source: synthetic ? 'synthetic-uat-seed' : 'private-local-seed',
      });
      console.log(`${d.preferred_name}  id=${saved.id}  seeded`);
    }
  });
} catch (error) {
  console.error('Seed drivers failed:', error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
