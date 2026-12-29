import { chmod, mkdir, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import pool from '../src/config/db.js';

// Backup only public business schema, excluding isolated test namespaces.
const directory = new URL('../../database/backups/', import.meta.url);
await mkdir(directory, {recursive: true, mode: 0o700});
const path = fileURLToPath(new URL(`before-005-${new Date().toISOString().replace(/[:.]/g, '-')}.dump`, directory));
const executable = process.env.PG_DUMP_PATH ?? 'C:\\Program Files\\PostgreSQL\\18\\bin\\pg_dump.exe';
try {
  const options = pool.options;
  const result = spawnSync(executable, ['--format=custom', '--schema=public', '--no-password', '--file', path], {
    env: {...process.env, PGHOST: options.host, PGPORT: String(options.port), PGDATABASE: options.database, PGUSER: options.user, PGPASSWORD: options.password},
    encoding: 'utf8', windowsHide: true, timeout: 60000
  });
  if (result.error || result.status !== 0) throw new Error(result.error?.message ?? result.stderr);
  await chmod(path, 0o600);
  console.log(`Backup saved: ${path}\nBytes: ${(await stat(path)).size}`);
  console.log('Restore has not been tested. Keep the backup private; it is ignored by Git.');
} catch (error) { console.error('Backup failed:', error.message); process.exitCode = 1; }
finally { await pool.end(); }
