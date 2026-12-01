import { open, readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

async function fsyncDir(dir) {
  try {
    const dirHandle = await open(dir, 'r');
    try { await dirHandle.sync(); } finally { await dirHandle.close(); }
  } catch { /* best effort on Windows */ }
}

async function withFileLockRetry(operation) {
  for (let attempt = 0; ; attempt++) {
    try { return await operation(); }
    catch (error) {
      // Windows readers/indexers can temporarily deny replacement of an open
      // history file. Preserve the previous manifest and retry only lock errors.
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 7) throw error;
      await sleep(10 * 2 ** attempt);
    }
  }
}

export async function writeHistory(root, snapshot, name = 'downloads.json') {
  const target = join(root, name);
  const temporary = target + '.tmp';
  await withFileLockRetry(async () => {
    const file = await open(temporary, 'w');
    try { await file.writeFile(snapshot); await file.sync(); }
    finally { await file.close(); }
  });
  await withFileLockRetry(() => rename(temporary, target));
  await fsyncDir(root);
}

export async function readHistory(root, name, fallback, validate = value => true) {
  const target = join(root, name);
  let text;
  try {
    text = await readFile(target, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { value: fallback, recovered: false };
    throw error;
  }
  let value;
  try { value = JSON.parse(text); } catch { value = undefined; }
  if (value !== undefined && validate(value)) return { value, recovered: false };
  // Interrupted or corrupted write: quarantine the file instead of destroying
  // it, so no data is silently lost and the app can start with a clean state.
  try { await rename(target, `${target}.corrupt-${Date.now()}`); } catch { /* locked file: leave it untouched */ }
  return { value: fallback, recovered: true };
}
