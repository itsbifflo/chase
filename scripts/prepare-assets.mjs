import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { readPublicFiles, readShellPaths } from './shell-manifest.mjs';

// Public static asset copy and SHA-256 shell integrity manifest generator.
const root = new URL('../', import.meta.url);
const output = new URL('.static/', root);
const files = await readPublicFiles(root);
// Rebuild from scratch so removed public files are not deployed again.
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
for (const file of files) {
  const destination = new URL(file, output);
  await mkdir(new URL('./', destination), { recursive: true });
  await cp(new URL(file, root), destination, { recursive: true, filter: path => basename(path) !== '.DS_Store' });
}
const shell = await readShellPaths(output);
const hashes = {};
for (const path of shell) {
  // Keep this exclusion list aligned with HASHED_SHELL in sw.js: exclude HTML (edge analytics) and PNGs (edge optimization).
  if (path === './' || path.endsWith('.png')) continue;
  hashes[path] = createHash('sha256').update(await readFile(new URL(path, output))).digest('hex');
}
await writeFile(new URL('shell-hashes.js', output), `globalThis.CHASE_SHELL_HASHES = ${JSON.stringify(hashes)};\n`);
