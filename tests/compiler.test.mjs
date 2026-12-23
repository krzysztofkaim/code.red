import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { compileProject, compileTemplate, generateBootstrap, parseAttrs, VERSION } from '../src/compiler.mjs';
import { rangeOf } from '../src/server.mjs';

const example = '<button r:click="increase" r:pressed="paused" r:text="label">fallback</button><aside r:show="visible" hidden>HI</aside>';

test('named state directives compile to selectors, not hydration', () => {
  const result = compileTemplate(example, { paused: false, label: 'GO', visible: false });
  assert.equal(result.nodeCount, 2);
  assert.equal(result.bindings.length, 3);
  assert.deepEqual(result.actions.map(x => x.action), ['increase']);
  assert.equal(result.html, '<button data-cr data-cr-action="increase" aria-pressed="false">GO</button><aside hidden data-cr>HI</aside>');
  const state = { paused: false, label: 'GO', visible: false };
  const js = generateBootstrap({ compiled: result, state, shaders: {}, importSpecifier: './controller.js' });
  assert.match(js, /case "label": nodes\[0\]\.textContent = value; break;/);
  assert.match(js, /aria-pressed/);
  assert.match(js, /nodes\[1\]\.hidden = !value/);
  assert.doesNotMatch(js, /innerHTML|eval\(/);
});

test('the HTML already shows the initial state, and r:text owns all of its element', () => {
  const html = (template, state) => compileTemplate(template, state).html;
  assert.equal(html('<i r:show="on" hidden>x</i><b r:expanded="on" aria-expanded="false">y</b>', { on: true }), '<i data-cr>x</i><b aria-expanded="true" data-cr>y</b>');
  assert.equal(html('<output r:text="count"></output><p r:text="none">old</p>', { count: 4, none: null }), '<output data-cr>4</output><p data-cr></p>');
  assert.equal(html('<p r:text="note">old</p>', { note: 'a < b & "c"' }), '<p data-cr>a &lt; b &amp; &quot;c&quot;</p>');
  assert.throws(() => html('<p r:text="note">old <b>bold</b></p>', { note: '' }), /leave only text/);
  assert.throws(() => html('<input r:text="note">', { note: '' }), /room for text/);
});

test('the page script holds only what the page asks for', () => {
  const bootstrap = (template, state = {}) => generateBootstrap({ compiled: compileTemplate(template, state), state, importSpecifier: './x.js' });
  assert.doesNotMatch(bootstrap('<p>static</p>'), /querySelectorAll|addEventListener|switch/);
  assert.doesNotMatch(bootstrap('<p r:text="a">x</p>', { a: 'x', unused: 1 }), /addEventListener|"unused":.*break|hidden|aria-/);
  assert.match(bootstrap('<button r:click="go">x</button>'), /addEventListener\('click'/);
});

/** Just enough of a page to run a generated script against. */
test('the generated script runs: state writes to its nodes, a click reaches its action', () => {
  const state = { paused: false, label: 'GO', visible: false }, compiled = compileTemplate(example, state);
  const node = () => ({ attributes: {}, setAttribute(name, value) { this.attributes[name] = String(value); } });
  const nodes = [node(), node()], listeners = {};
  const document = { querySelectorAll: selector => selector === '[data-cr]' ? nodes : [], addEventListener: (type, listener) => { listeners[type] = listener; } };
  let context, clicked = 0;
  const setup = given => { context = given; return { increase: () => clicked++ }; };
  const code = generateBootstrap({ compiled, state, importSpecifier: './x.js' }).replace(/^import .*$/m, '');
  Function('document', 'setup', code)(document, setup);
  context.set('label', 'STOP'); context.set('paused', true); context.set('visible', true);
  assert.equal(nodes[0].textContent, 'STOP');
  assert.equal(nodes[0].attributes['aria-pressed'], 'true');
  assert.equal(nodes[1].hidden, false);
  assert.equal(context.get('label'), 'STOP');
  assert.throws(() => context.set('nope', 1), /Unknown code\.red state: nope/);
  listeners.click({ target: { closest: () => ({ dataset: { crAction: 'increase' } }) } });
  listeners.click({ target: { closest: () => null } });
  listeners.click({ target: {} });
  assert.equal(clicked, 1);
});

test('compiler rejects unsupported state, unknown shader, malformed directives', () => {
  assert.throws(() => compileTemplate('<p r:text="missing"></p>', {}), /Missing initial state/);
  assert.throws(() => compileTemplate('<canvas r:gpu="unknown"></canvas>', {}, []), /Undeclared shader/);
  assert.throws(() => compileTemplate('<div r:unknown="foo"></div>'), /Unsupported directive/);
  assert.throws(() => compileTemplate('<div r:ref="x"></div><div r:ref="x"></div>'), /Duplicate ref/);
  assert.throws(() => compileTemplate('<div r:text="doSomething()"></div>', {}), /Invalid directive target/);
});

test('HTML escaping, code injection prevention, and JSON-encoded strings', () => {
  const result = compileTemplate('<p r:text="headline">fallback</p>', { headline: '</script><img onerror="x">' });
  const js = generateBootstrap({ compiled: result, state: { headline: '</script><img onerror="x">' }, shaders: {}, importSpecifier: './safe.js' });
  assert.ok(js.includes('\\u003c/script>'));
  assert.ok(result.html.includes('&lt;/script&gt;'));
  assert.ok(js.includes('.textContent ='));
  assert.ok(!js.includes('innerHTML'));
  assert.deepEqual({ ...parseAttrs('data-foo="bar" r:text="name"') }, { 'data-foo':'bar', 'r:text':'name' });
});

test('actual .codered build expands components, fingerprints imports and shader, and is deterministic', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'code-red-test-'));
  const root = join(temporary, 'project');
  try {
    for (const path of ['src/pages', 'src/components', 'src/client', 'src/shaders', 'public']) await mkdir(join(root, path), {recursive:true});
    await writeFile(join(root, 'src/components/symbol.codered'), '<template><em>Included at build</em></template>');
    await writeFile(join(root, 'src/shaders/gradient.wgsl'), '@vertex fn vertexMain() {}\n@fragment fn fragmentMain() {}');
    await writeFile(join(root, 'src/client/dep.js'), 'export const value = 42;\n');
    await writeFile(join(root, 'src/client/app.js'), 'import { value } from "./dep.js"; export function setup({set}) {set("label", String(value));return { go(){} };}\n');
    await writeFile(join(root, 'src/pages/index.codered'), `<config>{"title":"Test","state":{"label":"Hi"}}</config>
<client src="../client/app.js" />
<shader name="gradient" src="../shaders/gradient.wgsl" />
<template><red-include src="../components/symbol.codered" /><canvas r:gpu="gradient"></canvas><button r:text="label" r:click="go">Hi</button></template>`);
    const a = await compileProject(root);
    const files = await readdir(join(root, 'dist/assets'));
    const html = await readFile(join(root, 'dist/index.html'), 'utf8');
    assert.equal(a.routes.length, 1);
    assert.match(html, /Included at build/);
    assert.match(html, /data-cr-action/);
    assert.ok(files.length >= 4);
    const js = await readFile(join(root,'dist/assets',files.find(f => f.startsWith('page.') && f.endsWith('.js'))),'utf8');
    const shader = await readFile(join(root,'dist/assets',files.find(f => f.startsWith('shader-gradient.'))),'utf8');
    assert.match(shader, /@fragment/); // WGSL lives in a lazily imported module
    assert.doesNotMatch(js, /@fragment/);
    assert.match(js, /import\{setup as \w+\}from"\.\/app\.[a-f0-9]{12}\.js"|import \{ setup \} from "\.\/app\./); // bootstrap imports fingerprinted controller
    assert.match(js, /"?gradient"?: ?\(\) ?=> ?import\("\.\/shader-gradient\.[a-f0-9]{12}\.js"\)/);
    assert.match(await readFile(join(root, 'dist/index.html'), 'utf8'), /<link rel="modulepreload" href="\/assets\/dep\.[a-f0-9]{12}\.js">/);
    const b = await compileProject(root);
    assert.deepEqual(a, b);
    assert.deepEqual(files.sort(), (await readdir(join(root,'dist/assets'))).sort());
  } finally { await rm(temporary, { recursive:true, force:true }); }
});

test('a page can name its own output file (an error page at the root)', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'code-red-test-'));
  const root = join(temporary, 'project');
  try {
    for (const path of ['src/pages/errors', 'src/client']) await mkdir(join(root, path), {recursive:true});
    await writeFile(join(root, 'src/client/app.js'), 'export function setup() { return {}; }\n');
    await writeFile(join(root, 'src/pages/index.codered'), '<config>{"title":"Home"}</config><client src="../client/app.js" /><template><p>Home</p></template>');
    await writeFile(join(root, 'src/pages/errors/404.codered'), '<config>{"title":"Lost","output":"404.html"}</config><client src="../../client/app.js" /><template><p>Not here</p></template>');
    const report = await compileProject(root);
    assert.match(await readFile(join(root, 'dist/404.html'), 'utf8'), /Not here/);
    assert.ok(report.routes.some(r => r.route === '/404.html' && r.output === '404.html'));
    await writeFile(join(root, 'src/pages/errors/404.codered'), '<config>{"title":"Lost","output":"../escape.html"}</config><client src="../../client/app.js" /><template><p>x</p></template>');
    await assert.rejects(() => compileProject(root), /config.output/);
  } finally { await rm(temporary, { recursive:true, force:true }); }
});

test('a shader can be made of several files, joined in order', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'code-red-test-'));
  const root = join(temporary, 'project');
  try {
    for (const path of ['src/pages', 'src/client', 'src/shaders']) await mkdir(join(root, path), {recursive:true});
    await writeFile(join(root, 'src/client/app.js'), 'export function setup() { return {}; }\n');
    await writeFile(join(root, 'src/shaders/shared.wgsl'), 'fn shared(x: f32) -> f32 { return x * 2.0; }\n');
    await writeFile(join(root, 'src/shaders/own.wgsl'), '@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(shared(0.5)); }\n');
    await writeFile(join(root, 'src/pages/index.codered'), '<config>{"title":"T"}</config><client src="../client/app.js" /><shader name="both" src="../shaders/shared.wgsl ../shaders/own.wgsl" /><template><p>x</p></template>');
    await compileProject(root);
    const files = await readdir(join(root, 'dist/assets'));
    const shader = await readFile(join(root, 'dist/assets', files.find(f => f.startsWith('shader-both.'))), 'utf8');
    assert.match(shader, /fn (\w)\(\w:f32\)->f32\{[^]*@fragment fn main\(\)[^]*\1\(\.5\)/);
    assert.match(shader, /@fragment/);
  } finally { await rm(temporary, { recursive:true, force:true }); }
});

test('missing references, component cycles and path traversal are rejected', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'code-red-cycle-'));
  const root = join(tmp, 'project');
  try {
    await mkdir(join(root, 'src/pages'), {recursive:true});
    await mkdir(join(root, 'src/components'), {recursive:true});
    await writeFile(join(root, 'src/components/recursive.codered'), '<template><red-include src="./recursive.codered" /></template>');
    await writeFile(join(root, 'src/pages/index.codered'), '<config>{"title":"Test"}</config><client src="../x.js" /><template><red-include src="../components/recursive.codered" /></template>');
    await assert.rejects(compileProject(root), /Circular component include/);
    await writeFile(join(root, 'src/pages/index.codered'), '<config>{"title":"Test"}</config><client src="../../../evil.js" /><template>Hi</template>');
    await assert.rejects(compileProject(root), /escaped project src directory/);
  } finally { await rm(tmp, { recursive:true, force:true }); }
});

test('worker URLs are fingerprinted and _headers rules apply like the edge', async () => {
  const { scanModuleImports } = await import('../src/js-graph.mjs');
  const found = scanModuleImports("const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }); import('./lazy.js');");
  assert.deepEqual(found.map(x => [x.value, x.type]), [['./worker.js', 'url'], ['./lazy.js', 'dynamic']]);
  const { parseHeadersFile, headersFor } = await import('../src/server.mjs');
  const rules = parseHeadersFile("/*\n  Content-Security-Policy: default-src 'self'; upgrade-insecure-requests\n/assets/*\n  Cache-Control: immutable\n/\n  Link: </a.js>; rel=modulepreload\n  Link: </b.css>; rel=preload; as=style\n");
  assert.equal(headersFor(rules, '/assets/x.js')['cache-control'], 'immutable');
  assert.equal(headersFor(rules, '/')['content-security-policy'], "default-src 'self'");
  assert.equal(headersFor(rules, '/', { local: false })['content-security-policy'], "default-src 'self'; upgrade-insecure-requests");
  assert.deepEqual(headersFor(rules, '/').link, ['</a.js>; rel=modulepreload', '</b.css>; rel=preload; as=style']);
  assert.equal(headersFor(rules, '/other').link, undefined);
});

test('directive errors name the file, line and column; an r:click the controller never mentions fails the build', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'code-red-test-'));
  const root = join(temporary, 'project');
  try {
    for (const path of ['src/pages', 'src/client']) await mkdir(join(root, path), {recursive:true});
    await writeFile(join(root, 'src/client/app.js'), 'export function setup() { return { go() {} }; }\n');
    const page = body => writeFile(join(root, 'src/pages/index.codered'), `<config>{"title":"T","state":{"label":"Hi"}}</config>\n<client src="../client/app.js" />\n<template>\n  <p>x</p>\n  ${body}\n</template>`);
    await page('<button r:text="label" r:click="go">Go</button>');
    await compileProject(root);
    await page('<button r:text="nope">Go</button>');
    await assert.rejects(() => compileProject(root), /src\/pages\/index\.codered:5:11: Missing initial state: nope/);
    await page('<button r:click="gone">Go</button>');
    await assert.rejects(() => compileProject(root), /src\/pages\/index\.codered:5:11: Missing action: gone is not defined in \.\.\/client\/app\.js/);
    await page('<div r:gpu="none"></div>');
    await assert.rejects(() => compileProject(root), /index\.codered:5:8: Undeclared shader: none/);
  } finally { await rm(temporary, { recursive:true, force:true }); }
});

test('inlineStyles puts the stylesheet in the HTML and its hash, not an exception, in the policy', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codered-'));
  try {
    for (const folder of ['src/pages', 'src/client', 'src/styles', 'public']) await mkdir(join(root, folder), { recursive: true });
    await writeFile(join(root, 'src/client/app.js'), 'export function setup() {}\n');
    await writeFile(join(root, 'src/styles/a.css'), 'p { color: red; background: url(/a.svg) }\n');
    const page = config => writeFile(join(root, 'src/pages/index.codered'), `<config>${JSON.stringify({ title: 'T', ...config })}</config><style src="../styles/a.css" /><client src="../client/app.js" /><template><p>x</p></template>`);
    const policy = value => writeFile(join(root, 'public/_headers'), `/*\n  Content-Security-Policy: default-src 'none'; ${value}; script-src 'self'\n`);
    const built = async name => readFile(join(root, 'dist', name), 'utf8');

    await page({}); await policy("style-src 'self'");
    const apart = (await compileProject(root)).routes[0].firstPaint;
    assert.equal(apart.requests, 2); assert.ok(apart.css > 0 && apart.html > 0);
    assert.match(await built('index.html'), /<link rel="stylesheet"/);
    assert.doesNotMatch(await built('_headers'), /sha256/);

    await page({ inlineStyles: true });
    const { firstPaint } = (await compileProject(root)).routes[0];
    assert.equal(firstPaint.requests, 1); assert.equal(firstPaint.css, 0); assert.equal(firstPaint.fits, true);
    const html = await built('index.html'), css = /<style>([^]*?)<\/style>/.exec(html)[1];
    const expected = createHash('sha256').update(css).digest('base64');
    assert.doesNotMatch(html, /rel="stylesheet"/);
    assert.ok((await built('_headers')).includes(`style-src 'self' 'sha256-${expected}'; script-src 'self'`));
    assert.doesNotMatch(await built('_headers'), /as=style/);

    await policy("style-src 'none'"); await compileProject(root);
    assert.ok((await built('_headers')).includes(`style-src 'sha256-${expected}';`));
    await policy("img-src 'self'");
    await assert.rejects(compileProject(root), /needs a style-src/);
    await policy("style-src 'self'"); await writeFile(join(root, 'src/styles/a.css'), 'p { background: url(a.svg) }\n');
    await assert.rejects(compileProject(root), /start at the root, not a\.svg/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('private modules merge only in production and cannot be shared outside a bundle', { skip: !globalThis.Bun?.build }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'code-red-group-'));
  try {
    const pages = join(root, 'src/pages'), client = join(root, 'src/client');
    await mkdir(pages, { recursive: true });
    await mkdir(client);
    await writeFile(join(pages, 'index.codered'), '<config>{"title":"Home","bundles":{"../client/app.js":["./private.js"]}}</config><client src="../client/app.js" /><template><p>Home</p></template>');
    await writeFile(join(client, 'app.js'), "import { go } from './private.js'; export function setup(){ return go() }");
    await writeFile(join(client, 'private.js'), "export const go = () => import('./late.js');");
    await writeFile(join(client, 'late.js'), 'export const value = 42;');
    const debug = await compileProject(root, { minify: false });
    assert.ok(debug.assets.some(n => n.startsWith('private.')));
    const prod = await compileProject(root);
    assert.ok(!prod.assets.some(n => n.startsWith('private.')));
    assert.deepEqual(prod.modules[prod.assets.find(n => n.startsWith('app.'))].dynamic,
      [prod.assets.find(n => n.startsWith('late.'))]);
    await writeFile(join(client, 'late.js'), "export { go } from './private.js';");
    await assert.rejects(compileProject(root), /Private bundle member imported outside/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('builds side by side keep apart, and a failed one leaves nothing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'code-red-'));
  try {
    await mkdir(join(root, 'src/pages'), { recursive: true });
    const page = template => writeFile(join(root, 'src/pages/index.codered'), `<config>{"title":"T","state":{}}</config>\n<client src="../a.js" />\n<template>${template}</template>`);
    await writeFile(join(root, 'src/a.js'), 'export const setup = () => ({ $go() {} });');
    await page('<button r:click="$go">x</button>');
    const [one] = await Promise.all([compileProject(root), compileProject(root, { outDir: join(root, 'other'), reportDir: join(root, 'other-report') }), compileProject(root, { outDir: join(root, 'other2'), reportDir: join(root, 'other-report2') })]);
    assert.equal(one.version, VERSION);
    assert.deepEqual(await readdir(join(root, 'dist/assets')), await readdir(join(root, 'other/assets')));
    await page('<button r:click="$gone">x</button>');
    await assert.rejects(compileProject(root), /Missing action: \$gone/);
    assert.deepEqual((await readdir(root)).filter(name => name.includes('temp')), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('the preview sends the part of a file a player asks for', () => {
  assert.deepEqual(rangeOf('bytes=0-1', 10), { from: 0, to: 1 });
  assert.deepEqual(rangeOf('bytes=4-', 10), { from: 4, to: 9 });
  assert.deepEqual(rangeOf('bytes=-3', 10), { from: 7, to: 9 });
  assert.deepEqual(rangeOf('bytes=5-99', 10), { from: 5, to: 9 });
  for (const none of [undefined, 'bytes=-', 'bytes=12-', 'items=0-1']) assert.equal(rangeOf(none, 10), null);
});
