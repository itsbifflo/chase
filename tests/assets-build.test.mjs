import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { parseShellPaths, readPublicFiles, readShellPaths } from '../scripts/shell-manifest.mjs';

const project = new URL('../', import.meta.url);
const publicFiles = await readPublicFiles(project);

test('every application module is copied, watched, preloaded, and included in the offline release', async () => {
  const shell = new Set(await readShellPaths(project));
  const config = JSON.parse(await readFile(new URL('wrangler.jsonc', project), 'utf8'));
  const html = await readFile(new URL('index.html', project), 'utf8');
  const preloads = new Set([...html.matchAll(/<link\s+rel="modulepreload"\s+href="\.\/([^"]+)"/g)].map(match => match[1]));
  const classicScripts = new Set(['js/startup.js', 'js/version.js']);
  const modules = new Set(['js/app.js', ...classicScripts]);
  const isWatched = file => config.build.watch_dir.some(entry => entry === file || file.startsWith(`${entry}/`));
  for (const file of modules) {
    const source = await readFile(new URL(file, project), 'utf8');
    const dir = file.includes('/') ? file.slice(0, file.lastIndexOf('/') + 1) : '';
    for (const match of source.matchAll(/import\s+(?:[^'";]*?from\s+)?['"]\.\/([^'"]+)['"]/g)) modules.add(`${dir}${match[1]}`);
    assert.ok(publicFiles.includes(file), `Copy ${file}`);
    assert.ok(isWatched(file), `Watch ${file}`);
    assert.ok(shell.has(file), `Precache ${file}`);
    if (!classicScripts.has(file)) assert.ok(preloads.has(file), `Modulepreload ${file}`);
  }
  assert.ok(isWatched('scripts/shell-manifest.mjs'), 'Watch scripts/shell-manifest.mjs');
});

test('CSS canvas, HTML theme metadata, and PWA manifest colors stay synchronized', async () => {
  const css = await readFile(new URL('style.css', project), 'utf8');
  const html = await readFile(new URL('index.html', project), 'utf8');
  const manifest = JSON.parse(await readFile(new URL('manifest.json', project), 'utf8'));
  const canvas = css.match(/--color-canvas:\s*(#[0-9a-f]{6});/i)?.[1]?.toLowerCase();
  const htmlTheme = html.match(/<meta\s+name="theme-color"\s+content="([^"]+)"/i)?.[1]?.toLowerCase();
  const cssColorScheme = css.match(/:root\s*\{[^}]*color-scheme:\s*([^;]+);/s)?.[1]?.trim();
  const htmlColorScheme = html.match(/<meta\s+name="color-scheme"\s+content="([^"]+)"/i)?.[1]?.trim();
  assert.ok(canvas, 'CSS defines --color-canvas');
  assert.equal(htmlTheme, canvas, 'HTML theme-color matches --color-canvas');
  assert.equal(manifest.theme_color?.toLowerCase(), canvas, 'Manifest theme_color matches --color-canvas');
  assert.equal(manifest.background_color?.toLowerCase(), canvas, 'Manifest background_color matches --color-canvas');
  assert.equal(cssColorScheme, 'dark', 'CSS declares dark color-scheme');
  assert.equal(htmlColorScheme, 'dark', 'HTML declares dark color-scheme');
});

test('deployment copies the complete public shell without rewriting source or publishing private files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'chase-assets-'));
  try {
    for (const path of ['scripts', ...publicFiles]) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await cp(new URL(path, project), join(root, path), { recursive: true });
    }
    await writeFile(join(root, '.env'), 'fixture-only');
    await writeFile(join(root, 'README.md'), 'fixture-only');
    await writeFile(join(root, 'js/private.js'), 'fixture-only');
    await writeFile(join(root, 'assets/.DS_Store'), 'finder-metadata');
    const expectedTopLevel = [...new Set(publicFiles.map(path => path.split('/')[0])), 'shell-hashes.js'].sort();
    const expectedJs = publicFiles.filter(path => path.startsWith('js/')).map(path => path.slice(3)).sort();
    const build = () => execFileSync(process.execPath, ['scripts/prepare-assets.mjs'], { cwd: root });
    build();
    assert.deepEqual((await readdir(join(root, '.static'))).sort(), expectedTopLevel);
    assert.deepEqual((await readdir(join(root, '.static/js'))).sort(), expectedJs);
    assert.ok(!(await readdir(join(root, '.static/assets'))).includes('.DS_Store'), 'Skip macOS metadata');
    for (const path of publicFiles.filter(path => path !== 'assets')) {
      assert.deepEqual(await readFile(join(root, '.static', path)), await readFile(join(root, path)), path);
    }
    assert.deepEqual(await readFile(join(root, '.static/assets/icon-192.png')), await readFile(join(root, 'assets/icon-192.png')));
    assert.deepEqual(await readFile(join(root, '.static/assets/preview.png')), await readFile(join(root, 'assets/preview.png')));
    const firstHashes = {};
    runInNewContext(await readFile(join(root, '.static/shell-hashes.js'), 'utf8'), firstHashes);
    assert.equal(firstHashes.CHASE_SHELL_HASHES['js/app.js'], createHash('sha256').update(await readFile(join(root, 'js/app.js'))).digest('hex'));
    assert.equal(firstHashes.CHASE_SHELL_HASHES['./'], undefined);
    assert.equal(firstHashes.CHASE_SHELL_HASHES['assets/icon-192.png'], undefined);
    await writeFile(join(root, '.static/stale.txt'), 'stale output');
    await writeFile(join(root, '.static/js/stale.js'), 'stale js');
    await writeFile(join(root, 'js/version.js'), "globalThis.CHASE_VERSION = '0.0.2';\n");
    build();
    assert.deepEqual((await readdir(join(root, '.static'))).sort(), expectedTopLevel, 'Rebuilds remove stale output');
    assert.deepEqual((await readdir(join(root, '.static/js'))).sort(), expectedJs, 'Rebuilds remove stale JS output');
    assert.equal(await readFile(join(root, '.static/js/version.js'), 'utf8'), "globalThis.CHASE_VERSION = '0.0.2';\n");
    const updatedHashes = {};
    runInNewContext(await readFile(join(root, '.static/shell-hashes.js'), 'utf8'), updatedHashes);
    assert.equal(updatedHashes.CHASE_SHELL_HASHES['js/version.js'], createHash('sha256').update("globalThis.CHASE_VERSION = '0.0.2';\n").digest('hex'));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('parseShellPaths rejects double quotes, comments, and duplicate paths in sw.js', () => {
  assert.deepEqual(parseShellPaths("const SHELL = ['./', 'js/app.js',].map(p => p);"), ['./', 'js/app.js']);
  for (const broken of [
    'const SHELL = ["./", "js/app.js"].map(p => p);',
    "const SHELL = ['./', // don't\n'js/app.js'].map(p => p);",
    "const SHELL = ['./', './'].map(p => p);",
    'const SHELL = [].map(p => p);'
  ]) {
    assert.throws(() => parseShellPaths(broken));
  }
});
