import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, normalize } from 'node:path';

// Swap POD_STORAGE to move to the approved private store later. Only this
// module changes; the upload service, routes and schema stay the same.
const MODE = process.env.POD_STORAGE ?? 'local';
const ROOT = process.env.POD_STORAGE_ROOT ?? 'uploads/pod';

// Keys are generated server-side, so a client can never choose a path.
export function buildKey(scheduleId, mediaId, extension) {
  return `schedule-${scheduleId}/${mediaId}.${extension}`;
}

export async function putObject(key, bytes) {
  // Reject any key that tries to escape the storage root.
  const target = normalize(join(ROOT, key));
  if (!target.startsWith(normalize(ROOT))) throw new Error('Invalid storage key');
  if (MODE !== 'local') throw new Error(`POD_STORAGE '${MODE}' is not configured yet`);
  await mkdir(dirname(target), {recursive: true});
  await writeFile(target, bytes);
  return key; // stored in pod_photos.storage_ref
}

export const storageMode = () => MODE;
