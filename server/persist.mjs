// Lightweight atomic JSON state persistence for restart recovery when STATE_FILE is set.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export async function loadStateFile(filePath, store) {
  if (!filePath) return false;
  try {
    const raw = await readFile(filePath, 'utf8');
    return store.importState(JSON.parse(raw));
  } catch (err) {
    if (err?.code !== 'ENOENT') console.warn('[persist] failed to load state:', err?.message || err);
    return false;
  }
}

export async function saveStateFile(filePath, store) {
  if (!filePath) return false;
  try {
    await mkdir(dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp`;
    await writeFile(tmp, JSON.stringify(store.exportState()), 'utf8');
    await rename(tmp, filePath);
    return true;
  } catch (err) {
    console.warn('[persist] failed to save state:', err?.message || err);
    return false;
  }
}
