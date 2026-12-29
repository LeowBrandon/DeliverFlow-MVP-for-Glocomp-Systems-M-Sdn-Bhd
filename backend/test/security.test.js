import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { scalarId, scheduleInput } from '../src/validation.js';
import { authorizeActor } from '../src/auth.js';
import { detectMedia } from '../src/services/podUploads.js';
import { buildKey, getObject, putObject, removeObject } from '../src/services/podStorage.js';
import { readImportFile } from '../src/services/requestImportFile.js';
import { createAuthFailureLimiter } from '../src/middleware/rateLimit.js';
import { aiConfig } from '../src/services/managementInsights.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

function buildStoredZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const bodyBuf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(bodyBuf.length, 18);
    local.writeUInt32LE(bodyBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(bodyBuf.length, 20);
    central.writeUInt32LE(bodyBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);

    localParts.push(local, nameBuf, bodyBuf);
    centralParts.push(central, nameBuf);
    offset += local.length + nameBuf.length + bodyBuf.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

test('scalarId and scheduleInput reject array/object type coercion while accepting valid scalar IDs', () => {
  assert.equal(scalarId('15'), '15');
  assert.equal(scalarId(15), '15');

  const invalidIds = [['1'], [1], { toString: null }, {}, null, undefined, true, 0, -3, 1.5, '0', '01', '1e2', Number.MAX_SAFE_INTEGER + 1];
  for (const bad of invalidIds) {
    assert.throws(() => scalarId(bad), err => err.status === 400 && err.message === 'Invalid ID');
  }

  const reqRow = { requested_date: '2026-11-01', delivery_type: 'NORMAL', preferred_run: 'MORNING' };
  const validSchedule = {
    vehicle_id: 7,
    driver_id: '9',
    scheduled_start: '2026-11-01T10:00:00+08:00',
    scheduled_end: '2026-11-01T12:00:00+08:00',
  };
  assert.equal(scheduleInput(validSchedule, reqRow).vehicle, '7');
  assert.throws(
    () => scheduleInput({ ...validSchedule, vehicle_id: ['7'] }, reqRow),
    err => err.status === 400 && err.message === 'Invalid ID'
  );
  assert.throws(
    () => scheduleInput({ ...validSchedule, driver_id: { toString: null } }, reqRow),
    err => err.status === 400 && err.message === 'Invalid ID'
  );
});

test('authorizeActor re-verifies active user status and permitted role inside transactions', async () => {
  const activeDb = {
    async query(sql, params) {
      assert.match(sql, /FOR SHARE/);
      assert.deepEqual(params, [12]);
      return { rows: [{ id: 12, full_name: 'Logistics User', email: 'log@example.invalid', role: 'LOGISTICS', is_active: true }] };
    },
  };
  const verified = await authorizeActor(activeDb, { id: 12, role: 'LOGISTICS' }, ['LOGISTICS']);
  assert.equal(verified.role, 'LOGISTICS');

  const deactivatedDb = {
    async query() {
      return { rows: [{ id: 12, full_name: 'Former User', email: 'log@example.invalid', role: 'LOGISTICS', is_active: false }] };
    },
  };
  await assert.rejects(
    () => authorizeActor(deactivatedDb, { id: 12, role: 'LOGISTICS' }, ['LOGISTICS'], 'Only Logistics may change delivery schedules'),
    err => err.status === 403 && /Only Logistics/.test(err.message)
  );

  const demotedDb = {
    async query() {
      return { rows: [{ id: 12, full_name: 'Reassigned User', email: 'log@example.invalid', role: 'SALES', is_active: true }] };
    },
  };
  await assert.rejects(
    () => authorizeActor(demotedDb, { id: 12, role: 'MANAGEMENT' }, ['MANAGEMENT'], 'Only Management can review priority flags'),
    err => err.status === 403 && /Only Management/.test(err.message)
  );
});

test('detectMedia accepts valid JPEG, PNG, and ISO-BMFF MP4 headers and rejects polyglot prefixes', () => {
  assert.equal(detectMedia(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]))?.mime, 'image/jpeg');
  assert.equal(detectMedia(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]))?.mime, 'image/png');

  const validMp4 = Buffer.alloc(24);
  validMp4.writeUInt32BE(24, 0);
  validMp4.write('ftypisom', 4, 'ascii');
  assert.equal(detectMedia(validMp4)?.mime, 'video/mp4');

  const markupPrefix = Buffer.from('<svgftypisom000000000000', 'ascii');
  assert.equal(detectMedia(markupPrefix), null);

  const commentPrefix = Buffer.from('<!--ftypisom000000000000', 'ascii');
  assert.equal(detectMedia(commentPrefix), null);

  const badBrand = Buffer.from(validMp4);
  badBrand[8] = 0x00;
  assert.equal(detectMedia(badBrand), null);

  assert.equal(detectMedia(validMp4.subarray(0, 12)), null);
});

test('podStorage rejects path traversal, absolute paths, and control characters', async () => {
  assert.equal(buildKey(42, 'abc123def456', 'jpg'), 'schedule-42/abc123def456.jpg');
  for (const badKey of ['../outside.jpg', 'schedule-1/../../outside.jpg', '/etc/hostname', 'schedule-1\\item.jpg', 'schedule-1/item.jpg\x00.png', '']) {
    await assert.rejects(() => getObject(badKey), /Invalid storage key/);
    await assert.rejects(() => putObject(badKey, Buffer.from('x')), /Invalid storage key/);
    await assert.rejects(() => removeObject(badKey), /Invalid storage key/);
  }
});

test('readImportFile pre-validates XLSX archive entries, encodings, external relationships, and sparse cell rows', async () => {
  const leadingSlash = buildStoredZip([{ name: '/xl/workbook.xml', data: '<workbook/>' }]);
  await assert.rejects(() => readImportFile(leadingSlash, 'requests.xlsx'), err => err.status === 422 && /Unsupported XLSX entry/.test(err.message));

  const utf16Xml = buildStoredZip([{ name: 'xl/workbook.xml', data: Buffer.from([0xff, 0xfe, 0x3c, 0x00]) }]);
  await assert.rejects(() => readImportFile(utf16Xml, 'requests.xlsx'), err => err.status === 422 && /Unsupported XML encoding/.test(err.message));

  const doctypeRels = buildStoredZip([
    { name: 'xl/workbook.xml', data: '<workbook/>' },
    { name: 'xl/_rels/workbook.xml.rels', data: '<!DOCTYPE Relationships><Relationships/>' },
  ]);
  await assert.rejects(() => readImportFile(doctypeRels, 'requests.xlsx'), err => err.status === 422 && /Unsupported XML declarations/.test(err.message));

  const externalRels = buildStoredZip([
    { name: 'xl/workbook.xml', data: '<workbook/>' },
    { name: 'xl/_rels/workbook.xml.rels', data: '<Relationships><Relationship Id="rId1" Target="https://example.invalid/template" TargetMode="External"/></Relationships>' },
  ]);
  await assert.rejects(() => readImportFile(externalRels, 'requests.xlsx'), err => err.status === 422 && /external XLSX relationship/.test(err.message));

  const sparseHighRow = buildStoredZip([
    { name: 'xl/workbook.xml', data: '<workbook/>' },
    { name: 'xl/worksheets/sheet1.xml', data: '<worksheet><sheetData><row><c r="A500000"><v>1</v></c></row></sheetData></worksheet>' },
  ]);
  await assert.rejects(() => readImportFile(sparseHighRow, 'requests.xlsx'), err => err.status === 422 && /200 data rows/.test(err.message));

  const unnumberedRowFlood = buildStoredZip([
    { name: 'xl/workbook.xml', data: '<workbook/>' },
    { name: 'xl/worksheets/sheet1.xml', data: `<worksheet><sheetData>${'<row><c r="A1"><v>1</v></c></row>'.repeat(202)}</sheetData></worksheet>` },
  ]);
  await assert.rejects(() => readImportFile(unnumberedRowFlood, 'requests.xlsx'), err => err.status === 422 && /200 data rows/.test(err.message));
});

test('createAuthFailureLimiter throttles repeated failed auth probes per IP and resets after window expiry', () => {
  let clock = 1_000_000;
  const limiter = createAuthFailureLimiter({ windowMs: 60_000, maxFailures: 3, now: () => clock });

  function simulateRequest(ip, url, statusCode) {
    const req = { socket: { remoteAddress: ip }, originalUrl: url, url };
    const headers = {};
    const emitter = new EventEmitter();
    let blockedStatus = null;
    let blockedBody = null;
    const res = {
      statusCode,
      on: emitter.on.bind(emitter),
      set(name, value) { headers[name] = value; },
      status(code) { blockedStatus = code; return this; },
      json(payload) { blockedBody = payload; return this; },
    };
    let nextCalled = false;
    limiter(req, res, () => { nextCalled = true; });
    if (nextCalled) emitter.emit('finish');
    return { nextCalled, blockedStatus, blockedBody, headers };
  }

  assert.equal(simulateRequest('10.0.0.1', '/api/requests', 200).nextCalled, true);
  assert.equal(simulateRequest('10.0.0.1', '/api/requests', 401).nextCalled, true);
  assert.equal(simulateRequest('10.0.0.1', '/pod/invalid-link', 410).nextCalled, true);
  assert.equal(simulateRequest('10.0.0.1', '/api/driver-login/unknown', 404).nextCalled, true);

  const throttled = simulateRequest('10.0.0.1', '/api/requests', 401);
  assert.equal(throttled.nextCalled, false);
  assert.equal(throttled.blockedStatus, 429);
  assert.equal(throttled.headers['Retry-After'], '60');

  assert.equal(simulateRequest('10.0.0.2', '/api/requests', 200).nextCalled, true);

  clock += 60_001;
  assert.equal(simulateRequest('10.0.0.1', '/api/requests', 200).nextCalled, true);
});

test('aiConfig rejects header control characters and path traversal while normalizing allowed hosts', () => {
  const valid = aiConfig({
    AI_ENABLED: 'true',
    AI_BASE_URL: 'https://AI.EXAMPLE.COM/v1',
    AI_ALLOWED_HOSTS: 'ai.example.com',
    AI_MODEL: 'gpt-4o-mini',
    AI_API_KEY: 'sk-test-token',
  });
  assert.equal(valid.enabled, true);
  assert.equal(valid.invalid, undefined);
  assert.equal(valid.endpoint, 'https://ai.example.com/v1/chat/completions');

  assert.equal(aiConfig({
    AI_ENABLED: 'true',
    AI_BASE_URL: 'https://ai.example.com/v1/../internal',
    AI_ALLOWED_HOSTS: 'ai.example.com',
    AI_MODEL: 'gpt-4o-mini',
  }).invalid, true);

  assert.equal(aiConfig({
    AI_ENABLED: 'true',
    AI_BASE_URL: 'https://ai.example.com/v1',
    AI_ALLOWED_HOSTS: 'ai.example.com',
    AI_MODEL: 'gpt-4o-mini',
    AI_API_KEY: 'bad\r\nX-Injected: 1',
  }).invalid, true);

  assert.equal(aiConfig({
    AI_ENABLED: 'true',
    AI_BASE_URL: 'https://ai.example.com/v1',
    AI_ALLOWED_HOSTS: 'ai.example.com',
    AI_MODEL: 'bad\nmodel',
  }).invalid, true);
});

test('seedDrivers.js contains no hardcoded company employee emails or personal phone numbers', async () => {
  const source = await readFile(resolve(__dirname, '../scripts/seedDrivers.js'), 'utf8');
  assert.doesNotMatch(source, /@glocomp\.net/i);
  const emails = source.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) ?? [];
  assert.ok(emails.length > 0 && emails.every(email => email.endsWith('.invalid')));
});
