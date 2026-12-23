#!/usr/bin/env node
import { compileProject, VERSION } from '../src/compiler.mjs';
import { startServer } from '../src/server.mjs';
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { validatePerformanceReport } from '../src/performance.mjs';

const [command = 'help', ...args] = process.argv.slice(2);
const parameter = (flag, fallback) => {
  const index = args.indexOf(flag);
  if (index < 0) return fallback;
  const value = args[index + 1];
  if (value === undefined || value.startsWith('--')) { console.error(`[code.red] ${flag} needs a value`); process.exit(2); }
  return value;
};
const project = resolve(parameter('--project', process.cwd()));
const port = Number(parameter('--port', '4322'));
if (!Number.isInteger(port) || port < 0 || port > 65535) { console.error('[code.red] --port needs a number from 0 to 65535'); process.exit(2); }
try {
  if (command === 'build') {
    const result = await compileProject(project, { minify: args.includes('--no-minify') ? false : undefined });
    const stale = Object.entries(result.i18n.unused).map(([lang, keys]) => `${keys.length} unused ${lang}`).join(', ');
    console.log(`code.red v${result.version} | ${result.optimization.minified ? 'minified' : 'unminified (Bun runtime required for minification)'} | ${result.routes.length} route(s) | ${result.assets.length} assets${stale ? ` | translations: ${stale} (i18n.unused in .code-red/build-report.json)` : ''}`);
    for (const page of result.routes) console.log(`  ${page.route}: ${page.bindings} bindings, ${page.actions} actions, ${page.shaders.length} shaders, first paint ${page.firstPaint.html + page.firstPaint.css} B in ${page.firstPaint.requests} request${page.firstPaint.requests > 1 ? 's' : ''}${page.firstPaint.fits ? '' : ` (more than the ${page.firstPaint.limit} B of a first round trip)`}`);
  } else if (command === 'analyze') {
    const result = await compileProject(project);
    console.log(JSON.stringify(result.optimization,null,2));
    console.log(`[code.red] complete analysis: ${project}/.code-red/build-report.json`);
  } else if (command === 'perf-check') {
    const file = parameter('--report',null);
    if (!file) throw Error('perf-check requires --report <browser-benchmark.json>');
    const budgetFile = parameter('--budget',null);
    const measured = JSON.parse(await readFile(resolve(file),'utf8'));
    const budgets = budgetFile ? JSON.parse(await readFile(resolve(budgetFile),'utf8')) : undefined;
    const report = validatePerformanceReport(measured,budgets);
    console.log(JSON.stringify(report,null,2));
    if (report.status !== 'pass') process.exitCode=1;
  } else if (command === 'dev' || command === 'preview') {
    await startServer({ root: project, port, dev: command === 'dev', open: args.includes('--open') });
  } else {
    console.log(`code.red v${VERSION}\nUsage: code-red build|dev|preview|analyze --project <folder> [--no-minify] [--port 4322] [--open]\n       code-red perf-check --report measurements.json [--budget performance.budget.json]`);
    if (command !== 'help' && command !== '--help') process.exitCode = 2;
  }
} catch (error) { console.error('[code.red]', error.stack || error.message); process.exitCode = 1; }
