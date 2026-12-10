/**
 * What a browser downloads to make the same page work: the HTML and every script it runs, each
 * response compressed on its own. Stylesheets are left out: no version has one.
 *   bun bench/page/measure.mjs   (after `npm ci` in bench/page/astro)
 */
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { brotliCompressSync, gzipSync } from 'node:zlib';

const here = import.meta.dirname, astro = join(here, 'astro'), own = join(here, 'code-red');
execFileSync('bun', [join(here, '../../bin/code-red.mjs'), 'build', '--project', own]);
execFileSync(join(astro, 'node_modules/.bin/astro'), ['build'], { cwd: astro, env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1' }, stdio: ['ignore', 'ignore', 'inherit'] });

async function weigh(dist, page) {
  const html = await readFile(join(dist, page), 'utf8'), scripts = new Map();
  const visit = async path => {
    const file = join(dist, path);
    if (scripts.has(file)) return;
    const code = await readFile(file, 'utf8');
    scripts.set(file, code);
    // Static imports only: what a dynamic import() would bring is not needed to run this page.
    for (const [, next] of code.matchAll(/(?:\bfrom|\bimport)\s*["'](\.[^"']+)["']/g)) await visit(join(dirname(path), next));
  };
  for (const [, path] of html.matchAll(/(?:<script[^>]*\ssrc|component-url|renderer-url|before-hydration-url)="([^"]+)"/g)) await visit(path);
  const inline = [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([^]*?)<\/script>/g)].map(m => m[1]);
  const parts = [html, ...scripts.values()], sum = size => parts.reduce((total, part) => total + size(part), 0);
  return {
    'JavaScript (raw)': [...scripts.values(), ...inline].reduce((total, code) => total + Buffer.byteLength(code), 0),
    'HTML + JS (raw)': sum(Buffer.byteLength),
    'HTML + JS (gzip)': sum(part => gzipSync(part, { level: 9 }).length),
    'HTML + JS (brotli)': sum(part => brotliCompressSync(part).length),
    requests: parts.length,
    'inline scripts': inline.length
  };
}

const version = async name => JSON.parse(await readFile(join(astro, 'node_modules', name, 'package.json'), 'utf8')).version;
const dist = join(astro, 'dist');
console.log(`Astro ${await version('astro')}`);
console.table({
  'code.red': await weigh(join(own, 'dist'), 'index.html'),
  'Astro, hand-written script': await weigh(dist, 'index.html'),
  ...Object.fromEntries(await Promise.all(['preact', 'svelte', 'solid', 'react'].map(async name =>
    [`Astro + ${name} ${await version(name === 'solid' ? 'solid-js' : name)}`, await weigh(dist, `${name}/index.html`)])))
});
