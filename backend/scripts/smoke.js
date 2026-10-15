import { readFile, readdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import pool from '../src/config/db.js';
import { createApp } from '../server.js';

let server;
try {
  server = createApp().listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const root = `http://127.0.0.1:${server.address().port}`;
  for (const path of ['/api/health', '/api/db-health']) {
    const response = await fetch(root + path);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).status, 'ok');
    console.log(`PASS ${path}`);
  }
  assert.equal((await fetch(root + '/api/requests')).status, 401);
  console.log('PASS unauthenticated requests are blocked');
        // Compare the applied ledger against the migration files on disk, so adding
      // a migration does not require editing this count again.
      const applied = (await pool.query("SELECT filename FROM schema_migrations ORDER BY filename")).rows.map(r => r.filename);
      const expected = (await readdir(new URL('../../database/migrations/', import.meta.url))).filter(f => f.endsWith('.sql')).sort();
      assert.deepEqual(applied, expected, `applied migrations differ from files on disk`);
      console.log(`PASS local schema migration ledger matches ${expected.length} migration files`);

} catch (error) { console.error(error.message); process.exitCode = 1; }
finally {
  if (server) await new Promise(resolve => server.close(resolve));
  await pool.end();
}
