import { readFile } from 'node:fs/promises';

// Public shell and static-copy file list parser derived from sw.js.
const EXTRA_PUBLIC_FILES = ['sw.js', 'robots.txt', '_headers', 'assets'];

export function parseShellPaths(workerSource) {
  const match = workerSource.match(/const SHELL = \[([\s\S]*?)\]\.map/);
  if (!match) throw new Error('Could not find SHELL list in sw.js');
  const body = match[1];
  if (!/^\s*'[^']+'(?:\s*,\s*'[^']+')*,?\s*$/.test(body)) {
    throw new Error('SHELL list in sw.js must contain only single-quoted string literals');
  }
  const paths = [...body.matchAll(/'([^']+)'/g)].map(entry => entry[1]);
  if (new Set(paths).size !== paths.length) throw new Error('Duplicate path in SHELL list in sw.js');
  return paths;
}

export async function readShellPaths(root) {
  const worker = await readFile(new URL('sw.js', root), 'utf8');
  return parseShellPaths(worker);
}

export async function readPublicFiles(root) {
  const shell = await readShellPaths(root);
  const files = new Set();
  for (const path of shell) {
    if (path === './') files.add('index.html');
    else if (!path.startsWith('assets/')) files.add(path);
  }
  for (const path of EXTRA_PUBLIC_FILES) files.add(path);
  return [...files];
}
