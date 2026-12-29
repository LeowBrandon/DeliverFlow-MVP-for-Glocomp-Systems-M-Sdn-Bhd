import { randomBytes } from 'node:crypto';
import { check } from '../errors.js';
import {podAccess} from './podAccess.js';
import { buildKey, putObject, removeObject } from './podStorage.js';
import {transaction} from './deliveries.js';
import {SCHEDULING_LOCK} from './trips.js';
import {audit} from './configuration.js';

export const PHOTO_LIMIT_BYTES = 10 * 1024 * 1024;
export const VIDEO_LIMIT_BYTES = 50 * 1024 * 1024;
export const PHOTO_MAX_PER_SCHEDULE = 5;
export const VIDEO_MAX_PER_SCHEDULE = 2;

// Magic numbers. The client's Content-Type and filename are never trusted.
const starts = (bytes, pattern) => pattern.every((byte, i) => bytes[i] === byte);
const JPEG = [0xff, 0xd8, 0xff];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const isMp4Family = bytes => {
  if (bytes.length < 16 || String.fromCharCode(...bytes.slice(4, 8)) !== 'ftyp') return false;
  const boxSize = bytes.readUInt32BE(0);
  if (!(boxSize === 1 || (boxSize >= 12 && boxSize <= 4096))) return false;
  for (let i = 8; i < 12; i++) if (bytes[i] < 0x20 || bytes[i] > 0x7e) return false;
  return true;
};

export function detectMedia(bytes) {
  if (starts(bytes, JPEG)) return {kind: 'PHOTO', mime: 'image/jpeg', extension: 'jpg'};
  if (starts(bytes, PNG)) return {kind: 'PHOTO', mime: 'image/png', extension: 'png'};
  if (isMp4Family(bytes)) return {kind: 'VIDEO', mime: 'video/mp4', extension: 'mp4'};
  return null;
}

// Serialize removal with uploads and final submission so closed POD evidence
// cannot be deleted after an earlier check observed a pending upload.
export const deleteUpload=(pool,secret,mediaId)=>deleteWithin(pool,{secret},mediaId);
export const deleteUploadForSchedule=(pool,scheduleId,session,mediaId)=>deleteWithin(pool,{scheduleId,session},mediaId);
export const deleteUploadForStaff=(pool,scheduleId,staff,mediaId)=>deleteWithin(pool,{scheduleId,staff},mediaId);
async function deleteWithin(pool,access,mediaId) {
  const removed=await transaction(pool,async db=>{
    await db.query('SELECT pg_advisory_xact_lock($1)',[SCHEDULING_LOCK]);
    const {schedule}=await podAccess(db,access,{lock:true});
    check(['PLANNED','IN_PROGRESS'].includes(schedule.status),409,'This attempt is already closed');
    const row=(await db.query('SELECT * FROM pod_photos WHERE id=$1 AND schedule_id=$2 FOR UPDATE',[mediaId,schedule.id])).rows[0];
    check(row,404,'Upload not found');
    check(row.pod_submission_id===null,409,'Submitted delivery evidence cannot be removed');
    await db.query('DELETE FROM pod_photos WHERE id=$1 AND pod_submission_id IS NULL',[row.id]);
    if(access.staff)await audit(db,access.staff,'logistics_pod_media_remove',String(row.id),{schedule_id:schedule.id,media_kind:row.media_kind,byte_size:row.byte_size,uploaded_by:row.uploaded_by},null);
    return row;
  });
  // Delete bytes only after the database commit. A cleanup failure leaves an
  // inaccessible orphan, never a committed evidence row pointing at missing bytes.
  await removeObject(removed.storage_ref).catch(()=>console.warn('POD pending file cleanup failed'));
  return {deleted:true,id:Number(removed.id)};
}

export const saveUpload=(pool,secret,bytes,expectedKind)=>saveWithin(pool,{secret},bytes,expectedKind);
export const saveUploadForSchedule=(pool,scheduleId,session,bytes)=>saveWithin(pool,{scheduleId,session},bytes);
export const saveUploadForStaff=(pool,scheduleId,staff,bytes)=>saveWithin(pool,{scheduleId,staff},bytes);
async function saveWithin(pool,access,bytes,expectedKind) {
  check(Buffer.isBuffer(bytes) && bytes.length > 0, 400, 'A file is required');

  const media = detectMedia(bytes);
  check(media, 415, 'Only JPEG, PNG or MP4 files are accepted');
  check(!expectedKind || media.kind===expectedKind,415,'Media does not match this upload endpoint');
  const limit = media.kind === 'PHOTO' ? PHOTO_LIMIT_BYTES : VIDEO_LIMIT_BYTES;
  check(bytes.length <= limit, 413, `File exceeds the ${Math.floor(limit / 1024 / 1024)} MB limit`);

  return transaction(pool,async db=>{
  await db.query('SELECT pg_advisory_xact_lock($1)',[SCHEDULING_LOCK]);
  const {schedule}=await podAccess(db,access,{lock:true});
  check(['PLANNED','IN_PROGRESS'].includes(schedule.status),409,'This attempt is already closed');
  const maximum = media.kind === 'PHOTO' ? PHOTO_MAX_PER_SCHEDULE : VIDEO_MAX_PER_SCHEDULE;
  const {rows} = await db.query('SELECT count(*)::int AS n FROM pod_photos WHERE schedule_id=$1 AND media_kind=$2', [schedule.id, media.kind]);
  check(rows[0].n < maximum, 409, `This delivery already has ${maximum} ${media.kind.toLowerCase()} file(s)`);

  const key = buildKey(schedule.id, randomBytes(16).toString('hex'), media.extension);
  const storageRef = await putObject(key, bytes);
  // used_at is deliberately untouched: the link is spent only on final submission.
  const file=(await db.query(`INSERT INTO pod_photos(schedule_id,media_kind,storage_ref,mime_type,byte_size,uploaded_by)
    VALUES ($1,$2,$3,$4,$5,$6) RETURNING id,media_kind,mime_type,byte_size,uploaded_by`, [schedule.id, media.kind, storageRef, media.mime, bytes.length,access.staff?.id??null])).rows[0];
  if(access.staff)await audit(db,access.staff,'logistics_pod_media_upload',String(file.id),null,{...file,schedule_id:schedule.id});
  return file;
  });
}
