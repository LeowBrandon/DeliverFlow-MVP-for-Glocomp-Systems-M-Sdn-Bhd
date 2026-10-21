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
  const result = await pool.query("SELECT filename FROM schema_migrations ORDER BY filename");
  const expected = (await readdir(new URL('../../database/migrations/', import.meta.url))).filter(name => /^\d{3}_.+\.sql$/.test(name)).sort();
  for (const filename of expected) assert.ok(result.rows.some(row => row.filename === filename), `Missing migration: ${filename}`);
  console.log(`PASS local schema ledger contains all ${expected.length} repository migrations`);
} catch (error) { console.error(error.message); process.exitCode = 1; }
finally {
  if (server) await new Promise(resolve => server.close(resolve));
  await pool.end();
}
