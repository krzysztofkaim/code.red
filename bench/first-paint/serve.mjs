/**
 * When the first frame comes: a project built with its stylesheets linked and inlined, loaded in your own browser over
 * a modelled connection.
 *   bun bench/first-paint/serve.mjs [project]   then open http://localhost:4397
 *
 * The model is one HTTP/2 connection, already open: a request takes half a round trip to arrive, an answer half a round
 * trip to come back, and the server sends 10 segments of 1,460 bytes in the first round trip, twice as many in each
 * one after it (slow start, RFC 6928), never faster than the bandwidth. No packet is lost. "Early Hints" adds a 103 the
 * server sends at once, while the page itself takes THINK ms to be ready: the stylesheet is asked for from then on.
 * Scripts are delivered but not run (they are served under a type no browser executes): modules are deferred anyway, and
 * what a page does after it appears would disturb the next measurement.
 * Only the delivery is modelled. Parsing, style, layout and paint are the browser's own.
 */
import { cp, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { brotliCompressSync, constants } from 'node:zlib';
import { compileProject } from '../../src/compiler.mjs';

const SEGMENT = 1460, FIRST_WINDOW = 10, MEGABITS = 10, THINK = 20, PORT = 4397;
const project = resolve(process.argv[2] ?? join(import.meta.dirname, '../../examples/tide'));
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'application/octet-stream', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

async function build(inlineStyles) {
  const copy = await mkdtemp(join(tmpdir(), 'code-red-paint-'));
  for (const part of ['src', 'public']) await cp(join(project, part), join(copy, part), { recursive: true });
  for (const name of await readdir(join(copy, 'src/pages'), { recursive: true })) {
    if (!name.endsWith('.codered')) continue;
    const file = join(copy, 'src/pages', name), source = await readFile(file, 'utf8');
    await writeFile(file, source.replace(/<config>([^]*?)<\/config>/, (_, json) => `<config>${JSON.stringify({ ...JSON.parse(json), inlineStyles })}</config>`));
  }
  await compileProject(copy);
  return join(copy, 'dist');
}
const linked = await build(false), inlined = await build(true);
const variants = { linked: { dist: linked }, hinted: { dist: linked, hints: true }, inlined: { dist: inlined } };

/** One modelled connection: when each segment of an answer reaches the browser. */
class Connection {
  constructor(rtt, hints) { this.rtt = rtt; this.hints = hints; this.arrived = performance.now() + rtt / 2; this.start = this.arrived + THINK; this.round = 0; this.left = FIRST_WINDOW; this.free = 0; }
  schedule(count, ready) {
    const times = [];
    for (let i = 0; i < count; i++) {
      let at = Math.max(ready, this.free, this.start + this.round * this.rtt);
      while (at >= this.start + (this.round + 1) * this.rtt) { this.round++; this.left = FIRST_WINDOW * 2 ** this.round; }
      if (!this.left) { this.round++; this.left = FIRST_WINDOW * 2 ** this.round; at = Math.max(at, this.start + this.round * this.rtt); }
      this.left--;
      this.free = at + SEGMENT * 8 / (MEGABITS * 1000);
      times.push(at + this.rtt / 2);
    }
    return times;
  }
}

let state = { variant: variants.linked, connection: null, rtt: 100 };
const harness = `<!doctype html><meta charset="utf-8"><title>First paint</title>
<style>body{margin:0;font:14px system-ui}iframe{border:0;width:100vw;height:70vh;display:block}pre{padding:8px}</style>
<pre id="out">Measuring…</pre><script type="module">
const out = document.getElementById('out'), wait = ms => new Promise(done => setTimeout(done, ms));
const median = list => [...list].sort((a, b) => a - b)[list.length >> 1];
async function once(variant, rtt) {
  await fetch('/__set?variant=' + variant + '&rtt=' + rtt);
  const frame = document.createElement('iframe'); frame.src = '/?' + Math.random(); document.body.prepend(frame);
  // Until its stylesheets are there a page gets no frame, so the first animation frame is when painting can begin.
  const began = performance.now();
  while (performance.now() - began < 10000) {
    const page = frame.contentWindow;
    if (page.location.pathname === '/' && page.performance.getEntriesByType('navigation')[0]?.responseStart) {
      const time = await Promise.race([new Promise(done => page.requestAnimationFrame(() => done(page.performance.now()))), wait(10000)]);
      // Recorded by the browser itself, so a throttled tab cannot distort it: when the page and its styles were there.
      while (page.document.readyState === 'loading') await wait(5);
      const [navigation] = page.performance.getEntriesByType('navigation');
      const styles = page.performance.getEntriesByType('resource').filter(entry => new URL(entry.name).pathname.endsWith('.css'));
      const result = { frame: time - navigation.requestStart, delivered: Math.max(navigation.responseEnd, ...styles.map(entry => entry.responseEnd)) - navigation.requestStart };
      frame.remove(); await wait(250);
      if (time) return result;
      break;
    }
    await wait(2);
  }
  frame.remove(); throw Error('no frame: is the tab visible?');
}
const runs = +(new URL(location).searchParams.get('runs') ?? 9), results = [];
for (const rtt of [20, 50, 100, 200]) {
  const times = { linked: [], hinted: [], inlined: [] };
  for (let run = 0; run < runs; run++) for (const variant of Object.keys(times)) times[variant].push(await once(variant, rtt));
  const row = { rtt };
  for (const [name, list] of Object.entries(times)) for (const kind of ['delivered', 'frame']) {
    const values = list.map(result => Math.round(result[kind]));
    row[name + ' ' + kind] = median(values) + ' (' + Math.min(...values) + '-' + Math.max(...values) + ')';
  }
  results.push(row);
  out.textContent = results.map(r => JSON.stringify(r)).join('\\n');
}
document.title = 'Done';
</script>`;

createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  if (url.pathname === '/' && !url.search.match(/^\?0\./)) return response.writeHead(200, { 'content-type': types['.html'] }).end(harness);
  if (url.pathname === '/__set') { state = { variant: variants[url.searchParams.get('variant')], rtt: Number(url.searchParams.get('rtt')), connection: null }; return response.end(); }
  const { variant, rtt } = state, file = join(variant.dist, url.pathname === '/' ? 'index.html' : url.pathname);
  if (url.pathname === '/') state.connection = new Connection(rtt, variant.hints);
  const connection = state.connection, asked = performance.now() + rtt / 2;
  const source = file.startsWith(variant.dist + sep) ? await readFile(file).catch(() => null) : null;
  if (!source || !connection) return response.writeHead(404).end();
  const packed = extname(file) !== '.woff2', body = packed ? brotliCompressSync(source, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }) : source;
  // With a 103 the stylesheet was asked for one round trip after the page was, whatever the page's HTML says later.
  const ready = url.pathname === '/' ? connection.start : variant.hints && file.endsWith('.css') ? connection.arrived + rtt : asked;
  const times = connection.schedule(Math.ceil(body.length / SEGMENT), ready);
  response.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store', ...(packed ? { 'content-encoding': 'br' } : {}) });
  for (const [i, time] of times.entries()) {
    const delay = time - performance.now();
    if (delay > 1) await new Promise(done => setTimeout(done, delay));
    response.write(body.subarray(i * SEGMENT, (i + 1) * SEGMENT));
  }
  response.end();
}).listen(PORT, '127.0.0.1', () => console.log(`First paint of ${project}: http://localhost:${PORT}`));
