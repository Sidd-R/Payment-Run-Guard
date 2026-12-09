/** Create a run from uploaded files: validate, store files on disk, insert rows. */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { loadInputs } from '@prg/engine';
import type { Store } from '@prg/mcp';

/** Expand emails.zip into emails/<name>.txt entries (flattening folders, ignoring non-.txt). */
export function expandEmailsZip(zip: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [path, data] of Object.entries(unzipSync(zip))) {
    const name = path.split('/').pop() ?? '';
    if (name.endsWith('.txt') && !path.startsWith('__MACOSX')) out[`emails/${name}`] = strFromU8(data);
  }
  return out;
}

/** Throws ValidationError (row-specific) before anything is stored or any model is called. */
export function createRun(store: Store, dataDir: string, files: Record<string, string>, instruction: string, inputName: string, model: string): string {
  loadInputs(files);
  const id = randomUUID();
  store.createRun({ id, instruction, input_name: inputName, run_token: randomBytes(24).toString('hex'), model });
  for (const [name, content] of Object.entries(files)) {
    const path = join(dataDir, 'runs', id, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    const kind = name.startsWith('emails/') ? 'email' : name.replace(/\.(csv|json)$/, '');
    store.addFile(id, kind, name, createHash('sha256').update(content).digest('hex'), path);
  }
  return id;
}
