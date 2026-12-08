import { readdir, readFile } from 'node:fs/promises';
import pool from '../src/config/db.js';
import { migrationChecksums } from '../src/services/migrationChecksum.js';

const directory = new URL('../../database/migrations/', import.meta.url);
const files = (await readdir(directory)).filter(f => /^\d{3}_.+\.sql$/.test(f)).sort();
const baseline = process.argv.includes('--baseline-existing');
const db = await pool.connect();
try {
  await db.query('BEGIN');
  await db.query('SELECT pg_advisory_xact_lock(7512402)');
  const exists = (await db.query("SELECT to_regclass('schema_migrations') AS name")).rows[0].name;
  const existingCore = (await db.query("SELECT to_regclass('delivery_requests') AS name")).rows[0].name;
  if (!exists && existingCore && !baseline) throw new Error('Existing schema has no ledger. Verify migrations 001-004, then run npm.cmd run migrate -- --baseline-existing');
  if (baseline) {
    if (exists) throw new Error('Ledger already exists; use migrate without --baseline-existing');
    for (const table of ['app_users','vehicles','delivery_requests','delivery_schedules','approval_workflows','approval_workflow_steps','business_policy_rules','delivery_approval_records','delivery_approval_instances','delivery_approval_instance_steps']) {
      if (!(await db.query('SELECT to_regclass($1) AS name', [table])).rows[0].name) throw new Error(`Cannot baseline: missing ${table}`);
    }
    // These probes verify the fields introduced by 003 and 004. The operator must
    // still confirm that the existing schema matches the original migration files.
    await db.query('SELECT estimated_cost_rm,shipment_weight_kg,customer_contact_phone FROM delivery_requests LIMIT 0');
    await db.query('SELECT approval_instance_step_id FROM delivery_approval_records LIMIT 0');
    await db.query('SELECT conditions_snapshot FROM delivery_approval_instances LIMIT 0');
  }
  await db.query(`CREATE TABLE IF NOT EXISTS schema_migrations(filename TEXT PRIMARY KEY,checksum CHAR(64) NOT NULL,applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  for (const filename of files) {
    const sql = await readFile(new URL(filename, directory), 'utf8');
    const {canonical: checksum, compatible} = migrationChecksums(sql);
    const previous = (await db.query('SELECT checksum FROM schema_migrations WHERE filename=$1', [filename])).rows[0];
    if (previous) {
      if (!compatible.has(previous.checksum)) throw new Error(`Applied migration changed: ${filename}`);
      if (previous.checksum !== checksum) await db.query('UPDATE schema_migrations SET checksum=$2 WHERE filename=$1', [filename, checksum]);
      continue;
    }
    const recordOnly = baseline && Number(filename.slice(0, 3)) <= 4;
    if (!recordOnly) await db.query(sql);
    await db.query('INSERT INTO schema_migrations(filename,checksum) VALUES ($1,$2)', [filename, checksum]);
    console.log(`${recordOnly ? 'Baselined' : 'Applied'} ${filename}`);
  }
  await db.query('COMMIT');
} catch (error) {
  await db.query('ROLLBACK');
  console.error('Migration failed:', error.message);
  process.exitCode = 1;
} finally { db.release(); await pool.end(); }
