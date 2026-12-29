import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';

// Swap POD_STORAGE to move to the approved private store later. Only this
// module changes; the upload service, routes and schema stay the same.
const MODE = process.env.POD_STORAGE ?? 'local';
const ROOT = resolve(process.env.POD_STORAGE_ROOT ?? 'uploads/pod');

// Keys are generated server-side, so a client can never choose a path.
export function buildKey(scheduleId, mediaId, extension) {
  return `schedule-${scheduleId}/${mediaId}.${extension}`;
}

// A stored key must stay inside the storage root.
function pathFor(key) {
  if (typeof key !== 'string' || !/^[a-z0-9/_-]+(?:\.[a-z0-9]+)?$/i.test(key) || key.startsWith('/') || key.includes('..')) {
    throw new Error('Invalid storage key');
  }
  const target = resolve(ROOT, key);
  if (!target.startsWith(ROOT + sep)) throw new Error('Invalid storage key');
  if (MODE !== 'local') throw new Error(`POD_STORAGE '${MODE}' is not configured yet`);
  return target;
}

export async function putObject(key, bytes) {
  const target = pathFor(key);
  await mkdir(dirname(target), {recursive: true});
  await writeFile(target, bytes);
  return key; // stored in pod_photos.storage_ref
}

export async function getObject(key) {
  return readFile(pathFor(key));
}

export async function removeObject(key) {
  await rm(pathFor(key), {force:true});
}

export const storageMode = () => MODE;
