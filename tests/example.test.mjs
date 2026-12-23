/** The example, built for real: what the README promises about the output. */
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { compileProject } from '../src/compiler.mjs';

const example = new URL('../examples/tide/', import.meta.url);

async function withExample(run) {
  const folder = await mkdtemp(join(tmpdir(), 'code-red-example-'));
  try {
    for (const part of ['src', 'public']) await cp(new URL(part, example), join(folder, part), { recursive: true });
    await run(folder, await compileProject(folder));
  } finally { await rm(folder, { recursive: true, force: true }); }
}

test('a page is static HTML: no inline script, no directive left, nothing to hydrate', () => withExample(async folder => {
  for (const page of ['index.html', 'pl/index.html', '404.html']) {
    const html = await readFile(join(folder, 'dist', page), 'utf8');
    assert.doesNotMatch(html, /\sr:[a-z]+=|\{\{|\son[a-z]+=|\sstyle=/);
    for (const [tag] of html.matchAll(/<script\b[^>]*>/g)) assert.match(tag, /\ssrc="\/assets\//);
  }
}));

test('both languages are whole, and links stay inside their language', () => withExample(async (folder, report) => {
  assert.deepEqual(report.i18n, { languages: ['en', 'pl'], warnings: [], unused: {} });
  const html = await readFile(join(folder, 'dist/pl/index.html'), 'utf8');
  assert.match(html, /<html lang="pl">/);
  assert.match(html, /do 8 fal/);
  assert.doesNotMatch(html, />(?:Pause|About)<|Fewer/);
}));

test('each module is fetched when it is needed: at once, soon, or only when asked for', () => withExample(async (folder, report) => {
  const { preload } = report.routes.find(page => page.route === '/');
  const stems = names => names.map(name => name.split('.')[0]);
  assert.deepEqual(stems(preload.critical), ['i18n', 'tide']);
  assert.deepEqual(stems(preload.deferred), ['sea', 'shader-sea']);
  assert.doesNotMatch(await readFile(join(folder, 'dist/index.html'), 'utf8'), /about\.[0-9a-f]{12}\.js/);
  assert.ok((await readdir(join(folder, 'dist/assets'))).some(name => name.startsWith('about.')));
}));

test('a shader leaves out what no entry point reaches', () => withExample(async (_, report) => {
  const [shader] = report.optimization.shaderReports;
  assert.deepEqual(shader.eliminatedFunctions, ['hash', 'noise']);
  assert.deepEqual(shader.entrypoints, ['cover', 'sea']);
}));
