/**
 * The WGSL optimizer beside dedicated minifiers, over a folder of .wgsl files:
 *   node bench/wgsl/measure.mjs <folder>   (after `npm ci` in bench/wgsl)
 * The published figures use the corpus of https://github.com/krzysztofkaim/wgslim (npm run corpus).
 */
import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { minify } from 'wgslim';
import { optimizeWGSL } from '../../src/wgsl-opt.mjs';

const folder = process.argv[2];
if (!folder) throw Error('Usage: node bench/wgsl/measure.mjs <folder of .wgsl files>');
const wgslender = createRequire(import.meta.url)('wgslender');
await wgslender.initialize();

const tools = {
  'code.red': source => optimizeWGSL(source).code,
  wgslim: source => minify(source),
  wgslender: source => {
    const { code, errors } = wgslender.minify(source);
    if (errors?.length) throw Error(errors[0].message);
    return code;
  }
};
const files = (await readdir(folder)).filter(name => name.endsWith('.wgsl')).sort();
const refused = Object.fromEntries(Object.keys(tools).map(name => [name, 0])), rows = [];
for (const file of files) {
  const source = await readFile(join(folder, file), 'utf8'), row = { original: source };
  for (const [name, run] of Object.entries(tools)) {
    try { row[name] = run(source); } catch { refused[name]++; row[name] = null; }
  }
  if (Object.values(row).every(code => code !== null)) rows.push(row);
}
const sum = (name, size) => rows.reduce((total, row) => total + size(row[name]), 0);
console.log(`${files.length} files, sizes over the ${rows.length} every tool accepts`);
console.table(Object.fromEntries(['original', ...Object.keys(tools)].map(name => [name, {
  bytes: sum(name, Buffer.byteLength),
  gzip: sum(name, code => gzipSync(code, { level: 9 }).length),
  brotli: sum(name, code => brotliCompressSync(code).length),
  refused: refused[name] ?? ''
}])));
process.exit(0);
