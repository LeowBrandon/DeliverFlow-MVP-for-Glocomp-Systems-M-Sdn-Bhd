import { check } from '../errors.js';
import { getObject } from './podStorage.js';

// Metadata only. storage_ref is an internal key and is never returned.
export async function listMedia(pool, scheduleId) {
  const schedule = (await pool.query('SELECT id FROM delivery_schedules WHERE id=$1', [scheduleId])).rows[0];
  check(schedule, 404, 'Schedule not found');
  return (await pool.query(`SELECT p.id, p.media_kind, p.mime_type, p.byte_size, p.pod_submission_id, p.created_at,p.uploaded_by,u.full_name AS uploader_name
    FROM pod_photos p LEFT JOIN app_users u ON u.id=p.uploaded_by WHERE p.schedule_id=$1 ORDER BY p.id`, [scheduleId])).rows;
}

export async function readMedia(pool, mediaId) {
  const row = (await pool.query('SELECT storage_ref, mime_type FROM pod_photos WHERE id=$1', [mediaId])).rows[0];
  check(row, 404, 'Media not found');
  let bytes;
  try { bytes = await getObject(row.storage_ref); }
  catch { check(false, 404, 'Media file is not available'); }
  return {bytes, mime: row.mime_type};
}
