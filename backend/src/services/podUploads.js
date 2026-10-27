import { randomBytes } from 'node:crypto';
import { check } from '../errors.js';
import { resolveLink } from './podLinks.js';
import { buildKey, putObject, removeObject } from './podStorage.js';

export const PHOTO_LIMIT_BYTES = 10 * 1024 * 1024;
export const VIDEO_LIMIT_BYTES = 50 * 1024 * 1024;
export const PHOTO_MAX_PER_SCHEDULE = 5;
export const VIDEO_MAX_PER_SCHEDULE = 2;

// Magic numbers. The client's Content-Type and filename are never trusted.
const starts = (bytes, pattern) => pattern.every((byte, i) => bytes[i] === byte);
const JPEG = [0xff, 0xd8, 0xff];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const isMp4Family = bytes => bytes.length > 12 && String.fromCharCode(...bytes.slice(4, 8)) === 'ftyp';

export function detectMedia(bytes) {
  if (starts(bytes, JPEG)) return {kind: 'PHOTO', mime: 'image/jpeg', extension: 'jpg'};
  if (starts(bytes, PNG)) return {kind: 'PHOTO', mime: 'image/png', extension: 'png'};
  if (isMp4Family(bytes)) return {kind: 'VIDEO', mime: 'video/mp4', extension: 'mp4'};
  return null;
}

// The schedule is already known here, so this is the shared worker for both entry points.
async function store(pool, scheduleId, bytes) {
  check(Buffer.isBuffer(bytes) && bytes.length > 0, 400, 'A file is required');

  const media = detectMedia(bytes);
  check(media, 415, 'Only JPEG, PNG or MP4 files are accepted');
  const limit = media.kind === 'PHOTO' ? PHOTO_LIMIT_BYTES : VIDEO_LIMIT_BYTES;
  check(bytes.length <= limit, 413, `File exceeds the ${Math.floor(limit / 1024 / 1024)} MB limit`);

  const maximum = media.kind === 'PHOTO' ? PHOTO_MAX_PER_SCHEDULE : VIDEO_MAX_PER_SCHEDULE;
  const {rows} = await pool.query('SELECT count(*)::int AS n FROM pod_photos WHERE schedule_id=$1 AND media_kind=$2', [scheduleId, media.kind]);
  check(rows[0].n < maximum, 409, `This delivery already has ${maximum} ${media.kind.toLowerCase()} file(s)`);

  const key = buildKey(scheduleId, randomBytes(16).toString('hex'), media.extension);
  const storageRef = await putObject(key, bytes);
  // A pending row has no submission yet; submission binds it later.
  return (await pool.query(`INSERT INTO pod_photos(schedule_id,media_kind,storage_ref,mime_type,byte_size)
    VALUES ($1,$2,$3,$4,$5) RETURNING id,media_kind,mime_type,byte_size`, [scheduleId, media.kind, storageRef, media.mime, bytes.length])).rows[0];
}

// Magic-link upload: the link is spent only on final submission, never on upload.
export async function saveUpload(pool, secret, bytes) {
  const link = await resolveLink(pool, secret);
  check(link, 404, 'Link is invalid, expired or already used');
  return store(pool, link.schedule_id, bytes);
}

// Logged-in upload: the schedule comes from the session, already checked to be the driver's.
export async function saveUploadForSchedule(pool, scheduleId, bytes) {
  return store(pool, scheduleId, bytes);
}

// Only a pending upload can be removed. Once bound to a submission, the
// record is audit evidence and must stay.
async function remove(pool, scheduleId, mediaId) {
  const row = (await pool.query(
    'SELECT id, storage_ref, pod_submission_id, schedule_id FROM pod_photos WHERE id=$1', [mediaId])).rows[0];
  check(row, 404, 'Upload not found');
  // A driver may only remove media from their own schedule.
  check(String(row.schedule_id) === String(scheduleId), 404, 'Upload not found');
  check(row.pod_submission_id === null, 409, 'This upload is already part of a submitted delivery');
  await pool.query('DELETE FROM pod_photos WHERE id=$1', [mediaId]);
  await removeObject(row.storage_ref).catch(() => {}); // file cleanup is best-effort
  return {deleted: true, id: Number(mediaId)};
}

export async function deleteUpload(pool, secret, mediaId) {
  const link = await resolveLink(pool, secret);
  check(link, 404, 'Link is invalid, expired or already used');
  return remove(pool, link.schedule_id, mediaId);
}

export async function deleteUploadForSchedule(pool, scheduleId, mediaId) {
  return remove(pool, scheduleId, mediaId);
}
