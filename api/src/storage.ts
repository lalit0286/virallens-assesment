import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';

const root = path.resolve(config.UPLOAD_DIR);

const safe = (rel: string) => {
  const full = path.resolve(root, rel);
  if (!full.startsWith(root + path.sep)) throw new Error('Invalid storage path');
  return full;
};

/** Files live at <UPLOAD_DIR>/<userId>/<versionId>. The name never comes from user input. */
export async function saveFile(userId: string, versionId: string, buf: Buffer): Promise<string> {
  const rel = path.join(userId, versionId);
  const full = safe(rel);
  await fs.mkdir(path.dirname(full), { recursive: true, mode: 0o700 });
  await fs.writeFile(full, buf, { mode: 0o600 });
  return rel;
}

export const readStored = (rel: string) => fs.readFile(safe(rel));
export const storedPath = (rel: string) => safe(rel);

export async function removeFiles(rels: Array<string | null | undefined>) {
  await Promise.all(
    rels.filter((r): r is string => !!r).map((r) => fs.rm(safe(r), { force: true }).catch(() => {})),
  );
}

export async function removeUserDir(userId: string) {
  await fs.rm(safe(userId), { recursive: true, force: true });
}
