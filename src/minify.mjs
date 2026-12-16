/**
 * Production minification through Bun's native bundler/minifier (no registry
 * dependency). Each module or explicit group keeps its other imports external,
 * so code.red keeps ownership of the module graph and content hashes.
 *
 * Dynamic import() and new URL(..., import.meta.url) specifiers are passed in as
 * placeholder identifiers (`__crRefN`) and restored afterwards: Bun otherwise
 * injects an unused CommonJS `require` shim for external dynamic imports.
 * Under Node (no Bun runtime) sources are emitted unminified and reported so.
 */
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const minifierAvailable = () => typeof globalThis.Bun?.build === 'function';
let counter = 0;

async function bunMinify(source, extension, tempDir, members) {
  await mkdir(tempDir, { recursive: true });
  const file = join(tempDir, `input-${process.pid}-${counter++}.${extension}`);
  await writeFile(file, source);
  try {
    const imports = members?.size ? { plugins: [{
      name: 'code.red-private-modules',
      setup(build) {
        build.onResolve({ filter: /^\.\// }, ({ path }) => members.has(path)
          ? { path, namespace: 'private' } : { path, external: true });
        build.onLoad({ filter: /.*/, namespace: 'private' }, ({ path }) => ({ contents: members.get(path), loader: 'js' }));
        build.onResolve({ filter: /.*/, namespace: 'private' }, ({ path }) => members.has(path)
          ? { path, namespace: 'private' } : { path, external: true });
      }
    }] } : { external: ['*'] };
    const result = await Bun.build({ entrypoints: [file], minify: true, ...imports, format: 'esm', target: 'browser', throw: false });
    if (!result.success) throw Error(`Minification failed: ${result.logs.map(String).join('\n')}`);
    return await result.outputs[0].text();
  } finally {
    await rm(file, { force: true });
  }
}

/** @param {string} code module source with `__crRefN` placeholders; @param {string[]} refs specifiers by N */
export async function finalizeModule(code, refs, { minify, tempDir }, members) {
  let output = minify && minifierAvailable() ? await bunMinify(code, 'js', tempDir, members) : code;
  output = output.replace(/\b__crRef(\d+)\b/g, (_, index) => {
    const ref = refs[Number(index)];
    if (ref === undefined) throw Error(`Unknown module placeholder __crRef${index}`);
    return JSON.stringify(ref);
  });
  if (/\b__crRef\d+\b/.test(output)) throw Error('Unresolved module placeholder');
  return output.endsWith('\n') ? output : output + '\n';
}

export async function finalizeCss(css, { minify, tempDir }) {
  if (!css || !minify || !minifierAvailable()) return css;
  return bunMinify(css, 'css', tempDir);
}
