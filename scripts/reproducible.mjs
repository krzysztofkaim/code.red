/**
 * Builds a project twice and compares every file of dist/ by SHA-256.
 *   bun scripts/reproducible.mjs <project>
 */
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { compileProject } from '../src/compiler.mjs';

const project = resolve(process.argv[2] ?? '.'), dist = join(project, 'dist');

async function build() {
  await compileProject(project);
  const digests = new Map();
  for (const entry of await readdir(dist, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    digests.set(relative(dist, path), createHash('sha256').update(await readFile(path)).digest('hex'));
  }
  return digests;
}

const first = await build(), second = await build();
const different = [...new Set([...first.keys(), ...second.keys()])].filter(name => first.get(name) !== second.get(name));
if (different.length) {
  console.error(`Not reproducible: ${different.join(', ')}`);
  process.exitCode = 1;
} else console.log(`Reproducible: ${second.size} files, the same SHA-256 in two builds`);
