import { execFile, spawn } from 'node:child_process';
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { promisify } from 'node:util';
import imageWorker from '../worker.mjs';

// Dependency-free unit and browser test runner against the built app.
const root = new URL('../', import.meta.url);
const exec = promisify(execFile);

// Suite selection

const files = await readdir(new URL('tests/', root));
const available = files.filter(file => file.endsWith('.browser.mjs')).map(file => file.replace('.browser.mjs', '')).sort();
const requested = process.argv.slice(2);
if (requested.includes('--list')) { console.log(available.join('\n')); process.exit(0); }
const suites = requested.length ? requested : available;
for (const suite of suites) if (!available.includes(suite)) throw new Error(`Unknown browser suite: ${suite}. Use --list.`);

// Test runner and disposable browser session

const logs = await mkdtemp(join(tmpdir(), 'chase-check-'));
const session = `chase-check-${process.pid}`;
const browser = (...args) => exec('agent-browser', ['--session', session, '--profile', join(logs, 'browser'), ...args], { timeout: 30000 });
let launched = false;
let failed = 0;

async function run(name, args) {
  const output = [];
  const status = await new Promise(resolve => {
    const child = spawn(process.execPath, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', data => output.push(data));
    child.stderr.on('data', data => output.push(data));
    const timer = setTimeout(() => child.kill('SIGTERM'), 180000);
    child.once('error', error => output.push(Buffer.from(error.message)));
    child.once('close', code => { clearTimeout(timer); resolve(code); });
  });
  const text = Buffer.concat(output).toString();
  await writeFile(join(logs, `${name}.log`), text);
  console.log(`${status === 0 ? 'PASS' : 'FAIL'} ${name}`);
  if (status !== 0) { failed++; console.error(text.slice(-5000)); }
}

// Local static and worker server

const CONTENT_TYPES = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain'
};

const server = createServer(async (incoming, outgoing) => {
  try {
    const url = new URL(incoming.url, `http://${incoming.headers.host}`);
    if (url.pathname.startsWith('/card-image/')) {
      const response = await imageWorker.fetch(new Request(url, { method: incoming.method }));
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
      return;
    }
    if (url.pathname === '/index.html') { outgoing.writeHead(307, { Location: '/' }); outgoing.end(); return; }
    const path = decodeURIComponent(url.pathname).slice(1) || 'index.html';
    if (path.split('/').some(part => part === '..' || part.startsWith('.'))) throw new Error('Invalid path');
    const bytes = await readFile(new URL(`.static/${path}`, root));
    outgoing.writeHead(200, { 'Content-Type': CONTENT_TYPES[extname(path)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    outgoing.end(incoming.method === 'HEAD' ? undefined : bytes);
  } catch { outgoing.writeHead(404); outgoing.end('Not found'); }
});

// Execution

try {
  await run('unit', ['--test', ...files.filter(file => file.endsWith('.test.mjs')).map(file => `tests/${file}`)]);
  await exec(process.execPath, ['scripts/prepare-assets.mjs'], { cwd: root });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const appURL = `http://127.0.0.1:${server.address().port}/`;
  launched = true;
  await browser('open', 'about:blank');
  const { stdout } = await browser('get', 'cdp-url');
  const cdp = stdout.trim();
  for (const suite of suites) {
    await run(suite, [`tests/${suite}.browser.mjs`, ...(suite === 'pwa-updates' ? [cdp] : [appURL, cdp])]);
  }
} finally {
  if (launched) await browser('close').catch(() => {});
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  console.log(`Logs: ${logs}`);
}
process.exitCode = failed ? 1 : 0;
