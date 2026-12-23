import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { watch, readFile } from 'node:fs';
import { stat as statAsync } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { extname, join, resolve, sep } from 'node:path';
import { compileProject } from './compiler.mjs';

const mime = {
  '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8',
  '.mjs':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8',
  '.wgsl':'text/plain; charset=utf-8', '.json':'application/json; charset=utf-8',
  '.webm':'audio/webm', '.m4a':'audio/mp4', '.mp3':'audio/mpeg', '.svg':'image/svg+xml', '.txt':'text/plain; charset=utf-8', '.png':'image/png',
  '.webp':'image/webp', '.ico':'image/x-icon', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.avif':'image/avif', '.gif':'image/gif', '.mp4':'video/mp4',
  '.woff2':'font/woff2', '.wasm':'application/wasm', '.pdf':'application/pdf', '.xml':'application/xml; charset=utf-8', '.webmanifest':'application/manifest+json; charset=utf-8'
};
const devScript = `<script type="module" src="/__code_red_dev.js"></script>`;

/** Parses a Cloudflare-style _headers file into [{ pattern, headers }] rules. */
export function parseHeadersFile(text) {
  const rules = [];
  let current = null;
  for (const raw of text.split('\n')) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    if (!/^\s/.test(raw)) { current = { pattern: raw.trim(), headers: [] }; rules.push(current); continue; }
    // `! Name` takes back a header an earlier rule set (as Cloudflare's _headers does).
    if (current && /^!\s*\S/.test(raw.trim())) { current.headers.push([raw.trim().slice(1).trim(), null]); continue; }
    const index = raw.indexOf(':');
    if (current && index > 0) current.headers.push([raw.slice(0, index).trim(), raw.slice(index + 1).trim()]);
  }
  return rules.map(rule => ({ ...rule, test: new RegExp('^' + rule.pattern.split('*').map(part =>
    part.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/:[A-Za-z]\w*/g, '[^/]+')).join('.*') + '$') }));
}
/** Applies every matching rule; repeated names (Link) accumulate, others are overwritten by later rules. */
export function headersFor(rules, pathname, { local = true } = {}) {
  const out = {};
  for (const rule of rules) {
    if (!rule.test.test(pathname)) continue;
    for (const [name, value] of rule.headers) {
      const key = name.toLowerCase();
      if (value === null) { delete out[key]; continue; }
      // Plain-http localhost cannot honour upgrade-insecure-requests; everything else is applied as deployed.
      const v = local && key === 'content-security-policy' ? value.replace(/;\s*upgrade-insecure-requests/, '') : value;
      out[key] = key === 'link' && out[key] ? [].concat(out[key], v) : v;
    }
  }
  return out;
}

/** The part of a file a player asks for ("bytes=0-1"): Safari plays no film from a server that cannot send one. */
export function rangeOf(header, size) {
  const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(header ?? '') ?? [];
  if (!from && !to) return null;
  const start = from ? +from : Math.max(0, size - to), end = from && to ? Math.min(+to, size - 1) : size - 1;
  return start <= end ? { from: start, to: end } : null;
}

/** The assets binding, locally: a built page by its path ("/cv/" is cv/index.html). */
async function builtPage(output, pathname) {
  const file = resolve(output, '.' + pathname, pathname.endsWith('/') ? 'index.html' : '');
  const data = file.startsWith(output + sep) ? await readFileAsync(file).catch(() => null) : null;
  if (data) return new Response(data, { headers: { 'Content-Type': mime[extname(file)] ?? 'application/octet-stream' } });
  const missing = await notFoundPage(output);
  return missing ? new Response(missing, { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8' } }) : new Response('Not found', { status: 404 });
}

/** The paths a project runs its Worker first for (wrangler.jsonc assets.run_worker_first). */
const workerFirst = directory => readFileAsync(join(directory, 'wrangler.jsonc')).then(String)
  .then(text => JSON.parse(text.replace(/\/\*[^]*?\*\//g, '').replace(/(^|[^:"])\/\/.*$/gm, '$1')).assets?.run_worker_first ?? [])
  .then(rules => (Array.isArray(rules) ? rules.filter(rule => rule !== '/') : []), () => []);

/** The site's own 404 page (a root 404.html), as the edge answers a miss with it ("not_found_handling": "404-page"). */
const notFoundPage = output => readFileAsync(join(output, '404.html')).catch(() => null);

/** What the Worker would be given at the edge, as far as a local run can: its .dev.vars, and its D1 (SQLite in .code-red, under Bun). */
async function localBindings(directory) {
  const env = {}, read = name => readFileAsync(join(directory, name)).then(String, () => '');
  for (const line of (await read('.dev.vars')).split('\n')) {
    const m = /^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, '$2');
  }
  const d1 = /"d1_databases"\s*:\s*\[\s*\{[^}]*"binding"\s*:\s*"(\w+)"/.exec(await read('wrangler.jsonc'))?.[1];
  if (d1 && process.versions.bun) {
    const [{ Database }, { mkdir }] = await Promise.all([import('bun:sqlite'), import('node:fs/promises')]);
    await mkdir(join(directory, '.code-red'), { recursive: true });
    const db = new Database(join(directory, '.code-red', 'd1.sqlite'));
    const statement = (sql, values = []) => ({ bind: (...v) => statement(sql, v),
      async run() { const r = db.query(sql).run(...values); return { success: true, meta: { changes: r.changes } }; },
      async first() { return db.query(sql).get(...values) ?? null; },
      async all() { return { success: true, results: db.query(sql).all(...values) }; } });
    env[d1] = { prepare: sql => statement(sql) };
  }
  return env;
}

export async function startServer({ root, port = 4322, dev = true, open = false }) {
  const directory = resolve(root);
  const output = join(directory, 'dist');
  let revision = 0, bindings = null;
  const firstRules = workerFirst(directory);
  let currentBuild = Promise.resolve();
  const subscriptions = new Set();
  const build = () => {
    currentBuild = currentBuild.catch(() => {}).then(async () => {
      const result = await compileProject(directory);
      revision++;
      for (const client of subscriptions) client.write(`data: ${revision}\n\n`);
      console.log(`[code.red] compiled ${result.routes.length} page(s), revision ${revision}`);
    }).catch(error => console.error('[code.red build]', error.message));
    return currentBuild;
  };
  if (dev) await build();
  else if (!(await statAsync(join(output, 'index.html')).catch(() => null))) {
    throw Error('Build output missing. Run code.red build first.');
  }
  // Read again whenever a build (this server's or another process's) has written them anew: the preload links name its files.
  let headerCache = { written: -1, rules: [] };
  const loadHeaderRules = async () => {
    const file = join(output, '_headers'), written = await statAsync(file).then(s => s.mtimeMs, () => 0);
    if (headerCache.written !== written) headerCache = { written, rules: parseHeadersFile(written ? String(await readFileAsync(file)) : '') };
    return headerCache.rules;
  };
  const http = createServer(async (req, res) => {
    const pathname = (() => { try { return decodeURIComponent(new URL(req.url, 'http://localhost').pathname); } catch { return ''; } })();
    if (dev && pathname === '/__code_red_events') {
      res.writeHead(200, {'Content-Type':'text/event-stream', 'Cache-Control':'no-store', Connection:'keep-alive'});
      subscriptions.add(res);
      res.write(`data: ${revision}\n\n`); // Initial revision establishes SSE baseline.
      req.on('close', () => subscriptions.delete(res));
      return;
    }
    if (dev && pathname === '/__code_red_dev.js') {
      res.writeHead(200, {'Content-Type':'text/javascript; charset=utf-8', 'Cache-Control':'no-store'});
      res.end(`const channel = new EventSource('/__code_red_events'); let first = true; channel.onmessage=()=>{if(first){first=false;return;}location.reload()};`);
      return;
    }
    // Edge routes: /api/* goes to the project's Worker (worker/index.js) exactly as at the edge, and so does any
    // other path the project runs its Worker first for (wrangler.jsonc run_worker_first) that has no built file.
    // request.cf is simulated only when CODE_RED_CF_LAT/LON are set.
    if (pathname.startsWith('/api/') || (await firstRules).some(rule => rule.endsWith('*') ? pathname.startsWith(rule.slice(0, -1)) : pathname === rule) && !(await statAsync(resolve(output, '.' + pathname)).catch(() => null))) {
      const workerFile = join(directory, 'worker', 'index.js');
      if (await statAsync(workerFile).catch(() => null)) {
        const { default: worker } = await import(workerFile);
        const request = new Request(new URL(req.url, `http://localhost:${port}`), { method: req.method, headers: new Headers(Object.entries(req.headers).flatMap(([k, v]) => [].concat(v).map(x => [k, x]))),
          ...(['GET', 'HEAD'].includes(req.method) ? {} : { body: Readable.toWeb(req), duplex: 'half' }) });
        if (process.env.CODE_RED_CF_LAT) Object.defineProperty(request, 'cf', { value: { latitude: process.env.CODE_RED_CF_LAT, longitude: process.env.CODE_RED_CF_LON } });
        const response = await worker.fetch(request, { ...await (bindings ??= localBindings(directory)), ASSETS: { fetch: asset => builtPage(output, new URL(asset.url).pathname) } });
        const cookies = response.headers.getSetCookie(); // (each its own header, not one joined by commas)
        res.writeHead(response.status, { ...Object.fromEntries(response.headers), ...(cookies.length ? { 'set-cookie': cookies } : {}) });
        res.end(Buffer.from(await response.arrayBuffer()));
        return;
      }
    }
    if (!pathname || pathname.includes('\0') || pathname.includes('\\')) {
      res.writeHead(400); res.end('Invalid path'); return;
    }
    const candidate = resolve(output, '.' + pathname);
    if (candidate !== output && !candidate.startsWith(output + sep)) {
      res.writeHead(403); res.end('Forbidden'); return;
    }
    try {
      let file = candidate;
      const metadata = await statAsync(file).catch(() => null);
      if (metadata?.isDirectory() || pathname.endsWith('/')) file = join(file, 'index.html');
      else if (!metadata && !extname(pathname)) file = join(file, 'index.html');
      let data = await readFileAsync(file);
      if (dev && extname(file) === '.html') data = Buffer.from(data.toString().replace('</body>', devScript + '</body>'));
      // Production _headers (CSP, COOP, cache policy, Link) apply locally too, so
      // preview matches the edge. Dev keeps no-store so rebuilt assets always reload.
      const rules = await loadHeaderRules();
      const headers = { 'Content-Type': mime[extname(file)] || 'application/octet-stream', ...headersFor(rules, pathname) };
      if (dev) headers['cache-control'] = 'no-store';
      headers['Accept-Ranges'] = 'bytes';
      const range = rangeOf(req.headers.range, data.length);
      if (range) { headers['Content-Range'] = `bytes ${range.from}-${range.to}/${data.length}`; data = data.subarray(range.from, range.to + 1); }
      headers['Content-Length'] = data.length;
      res.writeHead(range ? 206 : 200, headers);
      if (req.method === 'HEAD') res.end(); else res.end(data);
    } catch (error) {
      const missing = error.code === 'ENOENT' ? await notFoundPage(output) : null;
      if (missing) { res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8', ...headersFor(await loadHeaderRules(), '/404.html') }); res.end(missing); return; }
      res.writeHead(error.code === 'ENOENT' ? 404 : 500); res.end(error.code === 'ENOENT' ? 'Not found' : 'Server error');
    }
  });
  if (dev) {
    let debounce, builtFrom = Date.now();
    const rebuild = () => { builtFrom = Date.now(); return build(); };
    // Node 22+ supports recursive fs.watch on macOS and Linux.
    for (const directoryName of ['src', 'public']) {
      try {
        watch(join(directory, directoryName), { recursive:true }, async (_, name) => {
          // macOS reports a "change" on a file that is only copied (the build's own copy of public/ into dist),
          // which rebuilt forever; a file is changed only when it is gone or its ctime is newer than the last build.
          const changed = !name || await statAsync(join(directory, directoryName, String(name))).then(s => s.ctimeMs >= builtFrom - 1000, () => true);
          if (!changed) return;
          clearTimeout(debounce);
          debounce = setTimeout(rebuild, 90);
        });
      } catch (error) { console.warn('[code.red] File watching unavailable:', error.message); }
    }
  }
  await new Promise(resolveReady => http.listen(port, '127.0.0.1', resolveReady));
  console.log(`[code.red] ${dev ? 'development' : 'preview'}: http://localhost:${port}/`);
  if (open) {
    const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
    const arguments_ = process.platform === 'win32' ? ['/c','start',`http://localhost:${port}/`] : [`http://localhost:${port}/`];
    const child = spawn(command, arguments_, { stdio:'ignore', detached:true });
    child.on('error', () => {});
    child.unref();
  }
  return http;
}
function readFileAsync(path) { return new Promise((resolve, reject) => readFile(path, (err, data) => err ? reject(err) : resolve(data))); }
