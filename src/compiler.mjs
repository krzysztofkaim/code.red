/**
 * code.red — a static-first, directive-compiled web meta-framework.
 * Deliberate scope: HTML authoring + compile-time includes, named DOM bindings,
 * delegated actions, fingerprinted ESM module graph, embedded WGSL resources.
 * No browser framework runtime, virtual DOM, eval, or runtime HTML templating.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { cp, mkdir, readdir, readFile, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, join, relative, resolve, sep, basename } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, brotliCompressSync, constants as zlibConstants, gzip } from 'node:zlib';
import { parseHtmlAst, elementAttributes, replaceRanges } from './html-ast.mjs';
import { optimizeWGSL } from './wgsl-opt.mjs';
import { loadLanguages, localize, phrase, localizeLinks, languageOf, translateCalls, unusedEntries } from './i18n.mjs';
import { scanModuleImports } from './js-graph.mjs';
import { describeExecutionPlan } from './execution-planner.mjs';
import { finalizeModule, finalizeCss, minifierAvailable } from './minify.mjs';

/** The one place the version is written is package.json. */
export const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const gzipped = promisify(gzip), brotlied = promisify(brotliCompress);
const hash = (value) => createHash('sha256').update(value).digest('hex').slice(0, 12);
const quote = (value) => JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const escapeHtml = (value) => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
/** What a server may send before it hears back from the browser: 10 segments of 1,460 bytes (RFC 6928). */
export const FIRST_ROUND_TRIP = 14600;
/** Close to what a CDN compressing on the fly sends, rather than the best Brotli can do. */
const onTheWire = text => brotliCompressSync(text, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } }).length;
const identifier = /^[a-zA-Z_$][\w$]*$/;
const attrsPattern = /([\w:-]+)\s*=\s*(["'])(.*?)\2/g;
const directives = new Set(['r:text', 'r:show', 'r:pressed', 'r:expanded', 'r:click', 'r:ref', 'r:gpu']);

export function parseAttrs(source) {
  const result = Object.create(null);
  for (const [, name, , value] of source.matchAll(attrsPattern)) {
    if (Object.hasOwn(result, name)) throw Error(`Duplicate attribute: ${name}`);
    result[name] = value;
  }
  return result;
}

function block(source, name, required = false) {
  const matches = [...source.matchAll(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, 'g'))];
  if (matches.length > 1) throw Error(`Only one <${name}> block allowed`);
  if (required && matches.length === 0) throw Error(`Missing <${name}> block`);
  return matches[0]?.[1] ?? null;
}
/** A build error placed where it was written: file:line:column of `needle` in the page (else the file alone). */
function at(error, page, source, needle) {
  const index = needle ? source.indexOf(needle) : -1, before = source.slice(0, Math.max(0, index)).split('\n');
  const place = index < 0 ? page : `${page}:${before.length}:${before.at(-1).length + 1}`;
  return Object.assign(Error(`${place}: ${error.message}`, { cause: error }), { directive: error.directive });
}
function selfClosing(source, tag) {
  return [...source.matchAll(new RegExp(`<${tag}\\s+([^>]*?)\\s*\\/>`, 'g'))].map(m => parseAttrs(m[1]));
}
function localFile(currentFile, target, sourceRoot) {
  if (typeof target !== 'string' || !/^\.\.?\//.test(target)) {
    throw Error(`Only relative, local resources are allowed: ${target}`);
  }
  const dest = resolve(dirname(currentFile), target);
  if (dest !== sourceRoot && !dest.startsWith(sourceRoot + sep)) {
    throw Error(`Source import escaped project src directory: ${target}`);
  }
  return dest;
}

async function expandIncludes(template, currentFile, sourceRoot, stack = []) {
  const { elements } = parseHtmlAst(template);
  const includes = elements.filter(node => node.name === 'red-include');
  const edits = [];
  for (const node of includes) {
    if (!node.selfClosing) throw SyntaxError('red-include must be self-closing');
    const props = elementAttributes(node);
    if (Object.keys(props).join() !== 'src') throw Error('red-include accepts only src');
    const file = localFile(currentFile, props.src, sourceRoot);
    if (stack.includes(file) || currentFile === file) throw Error(`Circular component include: ${[...stack, currentFile, file].map(path => basename(path)).join(' → ')}`);
    const nested = await readFile(file, 'utf8');
    const inner = block(nested, 'template', true);
    edits.push({ start: node.start, end:node.end, text:await expandIncludes(inner, file, sourceRoot, [...stack, currentFile]) });
  }
  return replaceRanges(template, edits);
}

/** Compile AST-owned directives into named operations, not a runtime diff. */
export function compileTemplate(template, initialState = {}, shaderNames = []) {
  const bindings = [];
  const actions = [];
  const refs = Object.create(null);
  const shaders = Object.create(null);
  let nodeCount = 0;
  const edits = [];
  const ids = new Set();
  const { elements } = parseHtmlAst(template);
  for (const node of elements) {
    if (node.name === 'red-include') throw Error('Unexpanded component');
    const props = elementAttributes(node);
    if (props.id !== undefined) {
      if (!props.id) throw Error('Empty HTML id');
      if (ids.has(props.id)) throw Error(`Duplicate HTML id: ${props.id}`);
      ids.add(props.id);
    }
    const directiveAttrs = node.attributes.filter(attr => attr.name.startsWith('r:'));
    if (!directiveAttrs.length) continue;
    // Nodes are numbered in document order, which is how the bootstrap finds them again.
    const nodeId = directiveAttrs.some(attr => attr.name !== 'r:click') ? nodeCount++ : -1;
    const insert = nodeId < 0 ? [] : [' data-cr'];
    /** Writes an attribute's initial value: in place of the authored one, or as a new one. */
    const initial = (name, value) => {
      const authored = node.attributes.find(attr => attr.name === name);
      if (authored) edits.push({ start: authored.start, end: authored.end, text: ` ${name}="${value}"` });
      else insert.push(` ${name}="${value}"`);
    };
    for (const attr of directiveAttrs) {
      const { name:key, value } = attr;
      try {
      if (!directives.has(key)) throw Error(`Unsupported directive ${key} on <${node.name}>`);
      if (!identifier.test(value || '')) throw Error(`Invalid directive target: ${value}`);
      edits.push({ start:attr.start, end:attr.end, text:'' });
      if (['r:text', 'r:show', 'r:pressed', 'r:expanded'].includes(key)) {
        if (!Object.hasOwn(initialState, value)) throw Error(`Missing initial state: ${value}`);
        bindings.push({ nodeId, key:value, kind:key.slice(2) });
        const now = initialState[value];
        if (key === 'r:text') {
          if (node.selfClosing) throw Error(`r:text needs an element with room for text, not <${node.name}>`);
          if (node.children.length) throw Error(`r:text replaces everything inside <${node.name}>: leave only text there`);
          edits.push({ start:node.openEnd, end:node.closeStart, text:escapeHtml(now ?? '') });
        } else if (key === 'r:show') {
          const hidden = node.attributes.find(a=>a.name === 'hidden');
          if (now && hidden) edits.push({start:hidden.start,end:hidden.end,text:''});
          else if (!now && !hidden) insert.push(' hidden');
        } else initial(`aria-${key.slice(2)}`, Boolean(now));
      } else if (key === 'r:click') {
        actions.push({ nodeId, action:value });
        insert.push(` data-cr-action="${value}"`);
      } else if (key === 'r:ref') {
        if (Object.hasOwn(refs,value)) throw Error(`Duplicate ref: ${value}`);
        refs[value] = nodeId;
      } else if (key === 'r:gpu') {
        if (!shaderNames.includes(value)) throw Error(`Undeclared shader: ${value}`);
        if (node.name !== 'canvas') throw Error('r:gpu may only be applied to <canvas>');
        shaders[value] = nodeId;
      }
      } catch (error) { error.directive = `${key}="${value ?? ''}"`; throw error; }
    }
    const offset = node.openEnd - (template.slice(node.start,node.openEnd).match(/\/\s*>$/) ? 2 : 1);
    if (insert.length) edits.push({start:offset,end:offset,text:insert.join('')});
  }
  const html = replaceRanges(template, edits);
  const consumers = Object.fromEntries(Object.keys(initialState).map(name => [name,bindings.filter(x=>x.key===name).map(x=>x.nodeId)]));
  return { html, bindings, actions, refs, shaders, nodeCount,
    analysis:{totalElements:elements.length,
      staticElements:elements.length-nodeCount, dynamicElements:nodeCount,
      stateConsumers:consumers, delegatedActions:actions.length} };
}

/**
 * The page's own script: only what its directives ask for. The HTML already shows the initial state, so nothing is
 * written to the DOM until the state changes.
 * shaderModules: name → module specifier; shaders are then lazy loaders `() => Promise<string>`.
 */
export function generateBootstrap({ compiled, state, shaders = {}, shaderModules = null, importSpecifier }) {
  const object = entries => `{${entries.join(', ')}}`;
  const nodesOf = named => object(Object.entries(named).map(([name, id]) => `${quote(name)}: nodes[${id}]`));
  const write = {
    text: node => `${node}.textContent = value;`,
    show: node => `${node}.hidden = !value;`,
    pressed: node => `${node}.setAttribute('aria-pressed', !!value);`,
    expanded: node => `${node}.setAttribute('aria-expanded', !!value);`
  };
  const cases = Object.keys(state).map(key => [key, compiled.bindings.filter(b => b.key === key)]).filter(([, items]) => items.length)
    .map(([key, items]) => `    case ${quote(key)}: ${items.map(b => write[b.kind](`nodes[${b.nodeId}]`)).join(' ')} break;`);
  const loaders = shaderModules
    ? object(Object.entries(shaderModules).map(([name, spec]) => `${quote(name)}: () => import(${quote(spec)}).then(m => m.default)`))
    : quote(shaders);
  return [
    '// Generated by code.red. Do not edit: change the .codered page instead.',
    `import { setup } from ${quote(importSpecifier)};`,
    ...(compiled.nodeCount ? [`const nodes = document.querySelectorAll('[data-cr]');`] : []),
    `const state = ${quote(state)};`,
    'const set = (key, value) => {',
    '  if (!Object.hasOwn(state, key)) throw Error(`Unknown code.red state: ${key}`);',
    '  if (Object.is(state[key], value)) return;',
    '  state[key] = value;',
    ...(cases.length ? ['  switch (key) {', ...cases, '  }'] : []),
    '};',
    `const controller = setup({ get: key => state[key], set, refs: ${nodesOf(compiled.refs)}, gpuNodes: ${nodesOf(compiled.shaders)}, shaders: ${loaders} });`,
    ...(compiled.actions.length ? [
      'const actions = controller?.actions ?? controller;',
      `document.addEventListener('click', event => {`,
      `  const node = event.target.closest?.('[data-cr-action]');`,
      '  if (node) actions[node.dataset.crAction](event, node);',
      '});'] : [])
  ].join('\n') + '\n';
}

function htmlDocument({ config, body, cssName, inlineCss, jsName, preload = { critical: [], deferred: [], prefetch: [] } }) {
  const links = [
    ...[jsName, ...preload.critical].map(name => `<link rel="modulepreload" href="/assets/${name}">`),
    ...preload.deferred.map(name => `<link rel="modulepreload" href="/assets/${name}" fetchpriority="low">`),
    ...preload.prefetch.map(name => `<link rel="prefetch" href="/assets/${name}">`)
  ].join('\n');
  const title = escapeHtml(config.title);
  const description = escapeHtml(config.description || 'code.red application');
  const lang = escapeHtml(config.lang || 'en');
  const theme = escapeHtml(config.themeColor || '#050406');
  const scheme = escapeHtml(config.colorScheme || 'dark');
  return `<!doctype html>\n<html lang="${lang}">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n<meta name="theme-color" content="${theme}">\n<meta name="description" content="${description}">\n<meta name="color-scheme" content="${scheme}">\n<link rel="icon" href="/favicon.svg" type="image/svg+xml">\n${inlineCss ? `<style>${inlineCss}</style>` : cssName ? `<link rel="stylesheet" href="/assets/${cssName}">` : ''}\n${links}\n<title>${title}</title>\n</head>\n<body>\n${body}\n<script type="module" src="/assets/${jsName}"></script>\n</body>\n</html>\n`;
}

/** Inserts generated Link headers into the matching path block of a Cloudflare-style _headers file. */
export async function mergeEarlyHints(file, hints) {
  if (!hints.size) return;
  const text = await readFile(file, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
  const lines = text.replace(/\n+$/, '').split('\n');
  for (const [route, links] of hints) {
    if (!links.length) continue;
    const add = links.map(value => `  Link: ${value}`);
    const index = lines.findIndex(line => line.trim() === route && !/^\s/.test(line));
    if (index < 0) { lines.push('', route, ...add); continue; }
    let end = index + 1;
    while (end < lines.length && /^\s+\S/.test(lines[end])) end++;
    lines.splice(end, 0, ...add);
  }
  await writeFile(file, lines.join('\n') + '\n');
}

/**
 * Allows the inlined stylesheets in the site's own policy: the hash of each joins style-src wherever _headers sets a
 * Content-Security-Policy. (A second policy beside it would not do: a browser applies both.)
 */
export function allowInlineStyles(headers, styles) {
  const hashes = styles.map(css => `'sha256-${createHash('sha256').update(css).digest('base64')}'`).sort().join(' ');
  return headers.replace(/^(\s+Content-Security-Policy:)(.*)$/gim, (line, name, policy) => {
    const own = /(^|;)(\s*style-src\s)([^;]*)/i.exec(policy);
    if (!own) throw Error('inlineStyles needs a style-src in the Content-Security-Policy of public/_headers');
    if (own[3].includes("'unsafe-inline'")) return line; // a hash would switch it off
    return name + policy.replace(own[0], `${own[1]}${own[2]}${own[3].trim() === "'none'" ? '' : `${own[3].trim()} `}${hashes}`);
  });
}

async function filesRecursive(folder) {
  const entries = await readdir(folder, { withFileTypes: true });
  const files = [];
  for (const item of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(folder, item.name);
    if (item.isDirectory()) files.push(...await filesRecursive(full));
    else if (item.isFile()) files.push(full);
  }
  return files;
}

/**
 * A folder of this build's own beside dist: two builds at once do not write into each other, and one that fails leaves
 * nothing. (What a killed build left behind goes with the next one.)
 */
async function stagingFor(outDir) {
  const parent = outDir + '.code-red-temp', alive = pid => { try { return process.kill(pid, 0); } catch (error) { return error.code === 'EPERM'; } };
  for (const name of await readdir(parent).catch(() => [])) if (!/^\d+-\d+$/.test(name) || !alive(parseInt(name))) await rm(join(parent, name), { recursive: true, force: true });
  return { staging: join(parent, `${process.pid}-${builds++}`), parent };
}
let builds = 0;

/** Builds a project's src and public into dist; resolves to what build-report.json says. */
export async function compileProject(projectRoot, options = {}) {
  const root = resolve(projectRoot), outDir = resolve(options.outDir || join(root, 'dist'));
  if (outDir === root || outDir === resolve(root, 'src') || outDir === '/') throw Error('Unsafe output directory');
  const { staging, parent } = await stagingFor(outDir);
  try { return await compileInto(staging, outDir, projectRoot, options); }
  finally { await rm(staging, { recursive: true, force: true }); await rmdir(parent).catch(() => {}); }
}

async function compileInto(staging, outDir, projectRoot, options) {
  const root = resolve(projectRoot);
  const sourceRoot = resolve(root, 'src');
  const pagesRoot = join(sourceRoot, 'pages');
  await mkdir(join(staging, 'assets'), { recursive: true });
  const sourceFiles = await filesRecursive(pagesRoot);
  const pages = sourceFiles.filter(file => file.endsWith('.codered'));
  if (!pages.length) throw Error('No src/pages/*.codered pages found');
  const emittedAssets = new Map();
  const inflight = new Set();
  const graph = new Map(); // asset → { static, dynamic, url } asset names
  const minify = options.minify ?? minifierAvailable();
  const finalize = { minify, tempDir: join(staging, '.minify') };

  /** Rewrites local specifiers to fingerprinted assets, minifies, records graph edges. */
  async function link(contents, resolveTarget, members = new Map()) {
    const refs = [];
    const deps = { static: [], dynamic: [], url: [] };
    async function rewrite(text) {
      for (const match of scanModuleImports(text).reverse()) {
        if (match.type === 'static' && members.has(match.value)) continue;
        const target = await resolveTarget(match.value);
        deps[match.type].push(target);
        if (match.type === 'static') text = text.slice(0, match.start) + './' + target + text.slice(match.end);
        else { text = text.slice(0, match.start - 1) + `__crRef${refs.length}` + text.slice(match.end + 1); refs.push('./' + target); }
      }
      return text;
    }
    contents = await rewrite(contents);
    for (const [name, text] of members) members.set(name, await rewrite(text));
    for (const list of Object.values(deps)) list.reverse();
    const code = await finalizeModule(contents, refs, finalize, members);
    if (members.size) {
      // Tree shaking can remove edges. Record only imports present in the merged output.
      for (const kind of Object.keys(deps)) deps[kind] = [];
      for (const { type, value } of scanModuleImports(code)) deps[type].push(value.slice(2));
    }
    return { code, deps };
  }
  async function writeAsset(stem, extension, code, deps = { static: [], dynamic: [], url: [] }) {
    const dest = `${stem}.${hash(code)}${extension}`;
    await writeFile(join(staging, 'assets', dest), code);
    graph.set(dest, deps);
    return dest;
  }

  /**
   * A module as one language's build has it (i18n.mjs): in a language that is not the template's own, a sibling made
   * for it (chatter-pl.js beside chatter.js) stands in, and the text of its t(…) calls is the translation. Modules
   * that come out the same in every language are one asset (same content, same name).
   */
  async function emitModule(file, lang = null, base = lang, from = null) {
    if (privateFiles.has(file)) throw Error(`Private bundle member imported outside its group: ${file}`);
    if (lang && lang !== base && !basename(file, extname(file)).endsWith(`-${lang}`)) {
      const sibling = join(dirname(file), `${basename(file, extname(file))}-${lang}${extname(file)}`);
      // (The sibling itself may import its original, for what the languages share: that import is left as it is.)
      if (sibling !== from && await stat(sibling).then(() => true, () => false)) file = sibling;
    }
    const key = `${lang ?? ''}|${file}`;
    if (emittedAssets.has(key)) return emittedAssets.get(key);
    if (inflight.has(key)) throw Error(`Circular ESM import: ${file}`);
    inflight.add(key);
    try {
      async function localized(path) {
        const source = await readFile(path, 'utf8');
        if (!lang || lang === base) return source;
        const translated = translateCalls(source, await languages.dictionary(lang));
        for (const text of translated.missing) { if (!missing.has(lang)) missing.set(lang, new Set()); missing.get(lang).add(text); }
        return translated.code;
      }
      const source = await localized(file), members = new Map();
      for (const name of groups.get(file) ?? []) {
        if (!/^\.\/[\w-]+\.js$/.test(name) || !scanModuleImports(source).some(m => m.type === 'static' && m.value === name))
          throw Error(`Bundle member must be a directly imported sibling: ${name} in ${file}`);
        const member = localFile(file, name, sourceRoot);
        if (lang !== base && await stat(member.slice(0, -3) + '-' + lang + '.js').catch(() => null))
          throw Error(`Localized sibling cannot be a private bundle member: ${name}`);
        members.set(name, await localized(member));
      }
      // Resolve static, dynamic and new URL(…, import.meta.url) relative modules;
      // nonlocal imports are forbidden to keep the zero-dependency, offline-first contract.
      const { code, deps } = await link(source, async specifier => {
        if (!specifier.startsWith('./') && !specifier.startsWith('../')) throw Error(`Bare/remote import not allowed: ${specifier}`);
        const dependency = localFile(file, specifier, sourceRoot);
        if (!/\.(m?js)$/.test(dependency)) throw Error(`Only JS modules supported: ${specifier}`);
        return emitModule(dependency, lang, base, file);
      }, members);
      const dest = await writeAsset(basename(file, extname(file)), extname(file), code, deps);
      emittedAssets.set(key, dest);
      return dest;
    } finally { inflight.delete(key); }
  }
  /** Transitive closure over the given edge kinds. */
  function closure(roots, kinds) {
    const seen = new Set();
    const visit = name => {
      if (seen.has(name)) return;
      seen.add(name);
      for (const kind of kinds) for (const next of graph.get(name)?.[kind] ?? []) visit(next);
    };
    roots.forEach(visit);
    return seen;
  }
  const earlyHints = new Map();

  const manifest = { framework: 'code.red', version: VERSION, routes: [], assets: [], quality: 'native DPR / no frame cap', optimization: { mode:'semantics-preserving', shaderReports:[], staticElements:0, dynamicElements:0 } };
  // Languages (i18n.mjs): a page naming several ("langs") is built once for each, the first at its own routes, every
  // other under /<lang>/; internal links follow the language they are in. Read every config first, to know the routes.
  const languages = await loadLanguages(sourceRoot);
  const sources = await Promise.all(pages.map(async page => { const source = await readFile(page, 'utf8'); return { page, source, authored: JSON.parse(block(source, 'config', true)) }; }));
  const langsOf = config => config.langs ?? [config.lang ?? 'en'];
  const allLangs = [...new Set(sources.flatMap(s => langsOf(s.authored)))];
  const groups = new Map(), privateFiles = new Set();
  if (minify && minifierAvailable()) for (const { page, authored } of sources) {
    for (const [entry, members] of Object.entries(authored.bundles ?? {})) {
      const file = localFile(page, entry, sourceRoot);
      if (groups.has(file) || !Array.isArray(members)) throw Error(`Invalid or duplicate bundle: ${entry}`);
      groups.set(file, members);
      for (const name of members) {
        const member = localFile(file, name, sourceRoot);
        if (privateFiles.has(member)) throw Error(`Duplicate private bundle member: ${name}`);
        privateFiles.add(member);
      }
    }
  }
  const routeOf = (page, config) => { const sub = relative(pagesRoot, page).replace(/\.codered$/, ''); return config.output ? `/${config.output}` : sub === 'index' ? '/' : '/' + sub.replace(/(?:\/index)?$/, '') + '/'; };
  const routesIn = lang => new Set(sources.filter(s => langsOf(s.authored).includes(lang) && !s.authored.output).map(s => routeOf(s.page, s.authored)));
  const missing = new Map(), problems = [], wgslCache = new Map(), cssCache = new Map(), inlined = new Set();
  manifest.i18n = { languages: allLangs, warnings: [] };
  for (const { page, source, authored } of sources) for (const lang of langsOf(authored)) {
    const base = langsOf(authored)[0], prefix = lang === base ? '' : `/${lang}`, dictionary = await languages.dictionary(lang);
    const where = `${relative(pagesRoot, page)} (${lang})`, say = { lang, base, dictionary, facts: languages.facts, where };
    const tell = (text, key) => { const said = phrase(text, say); if (said === undefined) { if (!missing.has(lang)) missing.set(lang, new Set()); missing.get(lang).add(key ?? text.replace(/\s+/g, ' ').trim()); } return said ?? text; };
    const config = { ...authored, lang, title: tell(authored.title), description: authored.description && tell(authored.description),
      state: Object.fromEntries(Object.entries(authored.state ?? {}).map(([k, v]) => [k, tell(v)])) };
    if (!config.title || typeof config.title !== 'string') throw Error(`Missing page title in ${page}`);
    const state = config.state || {};
    if (!state || typeof state !== 'object' || Array.isArray(state)) throw Error('config.state must be an object');
    const local = localize(await expandIncludes(block(source, 'template', true), page, sourceRoot), { ...say, slots: languages.slots });
    for (const key of local.missing) { if (!missing.has(lang)) missing.set(lang, new Set()); missing.get(lang).add(key); }
    problems.push(...local.errors); manifest.i18n.warnings.push(...local.warnings);
    const template = localizeLinks(local.template, prefix, routesIn(lang));
    const styleRefs = selfClosing(source, 'style');
    const clientRefs = selfClosing(source, 'client');
    const shaderRefs = selfClosing(source, 'shader');
    if (clientRefs.length !== 1 || !clientRefs[0].src) throw Error('Exactly one <client src="..." /> required');
    const shaderSources = Object.create(null), wgslPublic = [];
    for (const ref of shaderRefs) {
      if (!identifier.test(ref.name || '') || !ref.src) throw Error('Shader needs a valid name and src');
      if (ref.name in shaderSources) throw Error(`Duplicate shader: ${ref.name}`);
      // A shader may be made of several files, joined in the order given (shared WGSL first): src="a.wgsl b.wgsl".
      const files = await Promise.all(ref.src.trim().split(/\s+/).map(async src => ({ path: src.replace(/^(\.\.\/)+/, ''), source: await readFile(localFile(page, src, sourceRoot), 'utf8') })));
      const wgsl = files.map(f => f.source).join('\n');
      // A shader editor can expose a few named constants in the compiled module.
      const preserveNames = config.wgslPreserve?.[ref.name] ?? [];
      // Buffers laid out by hand never read a member's name: such a page may have them short too ("wgslMembers": "short").
      const members = config.wgslMembers === 'short';
      const cacheKey = JSON.stringify([preserveNames, members]) + '\0' + wgsl;
      let optimized = wgslCache.get(cacheKey);
      if (!optimized) {
        try { optimized = optimizeWGSL(wgsl, { preserveNames, members }); } catch (error) { throw Error(`shader ${ref.name} (${files.map(f => f.path).join(' + ')}): ${error.message}`, { cause: error }); }
        wgslCache.set(cacheKey, optimized);
      }
      if (!optimized.metrics.entrypoints.length) throw Error(`Missing WGSL entrypoint: ${ref.src}`);
      shaderSources[ref.name] = optimized.code;
      if (lang === base) manifest.optimization.shaderReports.push({ route: relative(pagesRoot,page), shader:ref.name, ...optimized.metrics });
      // A page may publish its shaders as written ("wgslSource": true in its config): the files with their comments and
      // what the optimizer did to them, as /wgsl.json, fetched only by whoever asks to read them (not a page asset).
      if (config.wgslSource && lang === base) wgslPublic.push({ shader: ref.name, files, metrics: optimized.metrics });
    }
    if (wgslPublic.length) await writeFile(join(staging, 'wgsl.json'), JSON.stringify({ framework: 'code.red', optimizer: 'wgsl-opt (unreachable declarations removed; whitespace, names, predeclared type aliases, number literals and redundant parentheses written short; numerics, entrypoints and bindings untouched; struct members ' + (config.wgslMembers === 'short' ? 'short too' : 'untouched') + ')', shaders: wgslPublic }));
    let compiled;
    try { compiled = compileTemplate(template, state, Object.keys(shaderSources)); }
    catch (error) { throw at(error, relative(projectRoot, page), source, error.directive); }
    // Every r:click names a function of the page's controller: one the <client> never mentions cannot be there.
    if (compiled.actions.length) {
      const controller = await readFile(localFile(page, clientRefs[0].src, sourceRoot), 'utf8');
      for (const { action } of compiled.actions) if (!new RegExp(`(?<![\\w$])${action.replace(/\$/g, '\\$&')}(?![\\w$])`).test(controller)) throw at(Error(`Missing action: ${action} is not defined in ${clientRefs[0].src}`), relative(projectRoot, page), source, `r:click="${action}"`);
    }
    manifest.optimization.staticElements += compiled.analysis.staticElements;
    manifest.optimization.dynamicElements += compiled.analysis.dynamicElements;
    const rawCss = (await Promise.all(styleRefs.map(async ref => readFile(localFile(page, ref.src, sourceRoot), 'utf8')))).join('\n');
    let cssName = cssCache.get(rawCss);
    if (cssName === undefined) {
      const css = await finalizeCss(rawCss, finalize);
      cssName = css ? `page.${hash(css)}.css` : null;
      if (cssName) await writeFile(join(staging, 'assets', cssName), css);
      cssCache.set(rawCss, cssName);
    }
    // "inlineStyles": the stylesheet travels inside the HTML, so the first round trip can hold all the first paint needs.
    const inlineCss = config.inlineStyles && cssName ? await readFile(join(staging, 'assets', cssName), 'utf8') : null;
    if (inlineCss) {
      if (/<\/style/i.test(inlineCss)) throw Error(`A stylesheet with "</style" cannot be inlined: ${page}`);
      const relativeUrl = /url\(\s*["']?(?!["']?(?:\/|#|data:))([^)"']+)/i.exec(inlineCss);
      if (relativeUrl) throw Error(`inlineStyles needs URLs that start at the root, not ${relativeUrl[1]} (${relative(projectRoot, page)})`);
      inlined.add(inlineCss);
    }
    const client = await emitModule(localFile(page, clientRefs[0].src, sourceRoot), lang, base);
    // Shaders are lazy modules: WGSL is not on the critical path before the GPU boots.
    const shaderModules = Object.create(null);
    for (const [name, code] of Object.entries(shaderSources)) {
      shaderModules[name] = './' + await writeAsset(`shader-${name}`, '.js', `export default ${JSON.stringify(code)};\n`);
    }
    const bootstrapSource = generateBootstrap({ compiled, state, shaderModules, importSpecifier: `./${client}` });
    const linked = await link(bootstrapSource, async specifier => specifier.replace(/^\.\//, ''));
    const jsName = await writeAsset('page', '.js', linked.code, linked.deps);
    const critical = closure([jsName], ['static']);
    // Deferred = what the critical graph imports lazily, plus its static imports. Lazy imports
    // made from deferred code (fallbacks) and Worker graphs are only prefetched into the HTTP cache.
    const lazyRoots = [...critical].flatMap(name => graph.get(name)?.dynamic ?? []);
    const deferred = new Set([...closure(lazyRoots, ['static'])].filter(name => !critical.has(name)));
    // A page may name modules that are wanted too rarely to be fetched ahead at all ("late" in its config).
    const late = new Set(config.late ?? []);
    const prefetch = [...closure([...critical, ...deferred], ['static', 'dynamic', 'url'])].filter(name => !critical.has(name) && !deferred.has(name) && !late.has(name.split('.')[0]));
    critical.delete(jsName);
    // Modules of another language (stem ending -<lang>: chatter-pl.js) are never fetched ahead here; this language's own,
    // asked for by the critical path (its dictionary), are preloaded with it.
    const foreign = name => { const of = languageOf(name, allLangs); return of !== null && of !== lang; };
    const own = [...closure(lazyRoots.filter(name => languageOf(name, allLangs) === lang), ['static'])].filter(name => !critical.has(name));
    const preload = { critical: [...critical, ...own].sort(), deferred: [...deferred].filter(name => !late.has(name.split('.')[0]) && !foreign(name) && !own.includes(name)).sort(), prefetch: prefetch.filter(name => !foreign(name) && !own.includes(name)).sort() };
    // A page may name its own file ("output": "404.html"): served where the host looks for it, not as a route of its own.
    if (config.output !== undefined && !/^[\w-]+\.html$/.test(config.output)) throw Error(`config.output must be a plain file name (name.html) in ${page}`);
    const route = config.output ? `${prefix}/${config.output}` : prefix + routeOf(page, config);
    const output = config.output ? join(prefix.slice(1), config.output) : route === '/' ? 'index.html' : join(route.slice(1), 'index.html');
    await mkdir(dirname(join(staging, output)), { recursive: true });
    const html = htmlDocument({ config, body: compiled.html, cssName, inlineCss, jsName, preload });
    await writeFile(join(staging, output), html);
    // All a first paint waits for: the page and its stylesheet, not the scripts, which are deferred modules.
    const linkedCss = cssName && !inlineCss ? onTheWire(await readFile(join(staging, 'assets', cssName))) : 0;
    const firstPaint = { html: onTheWire(html), css: linkedCss, requests: linkedCss ? 2 : 1, limit: FIRST_ROUND_TRIP };
    firstPaint.fits = firstPaint.html + firstPaint.css <= firstPaint.limit;
    // Link headers let the edge send 103 Early Hints before the HTML is ready.
    earlyHints.set(route, [
      ...(cssName && !inlineCss ? [`</assets/${cssName}>; rel=preload; as=style`] : []),
      ...[jsName, ...preload.critical].map(name => `</assets/${name}>; rel=modulepreload`)
    ]);
    manifest.routes.push({ route, output, lang, alternates: config.output ? undefined : Object.fromEntries(langsOf(authored).map(l => [l, (l === base ? '' : `/${l}`) + routeOf(page, authored)])), components: compiled.nodeCount, bindings: compiled.bindings.length, actions: compiled.actions.length, shaders: Object.keys(shaderSources), executionPlan: describeExecutionPlan(compiled), analysis:compiled.analysis, preload, firstPaint });
  }
  // Every language whole, or no build: what is missing is written out (key → "") to be translated, and named here.
  if (missing.size || problems.length) {
    const reportDir = resolve(options.reportDir || join(root, '.code-red'));
    await mkdir(reportDir, { recursive: true });
    for (const [lang, keys] of missing) await writeFile(join(reportDir, `i18n-missing-${lang}.json`), JSON.stringify(Object.fromEntries([...keys].map(k => [k, ''])), null, 2) + '\n');
    throw Error([...[...missing].map(([lang, keys]) => `${keys.size} untranslated text${keys.size === 1 ? '' : 's'} for ${lang}: see .code-red/i18n-missing-${lang}.json`), ...problems].join('\n'));
  }
  // Entries nothing asks for any more: harmless, and worth clearing now and then.
  manifest.i18n.unused = {};
  for (const lang of allLangs) { const unused = unusedEntries(await languages.dictionary(lang)); if (unused.length) manifest.i18n.unused[lang] = unused; }
  for (const warning of manifest.i18n.warnings) console.warn(`code.red i18n: ${warning}`);
  const staticDir = join(root, 'public');
  try { if ((await stat(staticDir)).isDirectory()) await cp(staticDir, staging, { recursive: true, force: true }); }
  catch (err) { if (err.code !== 'ENOENT') throw err; }
  const headersFile = join(staging, '_headers');
  if (inlined.size) {
    const headers = await readFile(headersFile, 'utf8').catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (headers !== null) await writeFile(headersFile, allowInlineStyles(headers, [...inlined]));
  }
  await mergeEarlyHints(headersFile, earlyHints);
  await rm(finalize.tempDir, { recursive: true, force: true });
  manifest.assets = (await readdir(join(staging, 'assets'))).sort();
  // Bytes per asset (raw, gzip -9, brotli q11) beside the module graph below: enough to draw the bundle as a treemap.
  manifest.sizes = Object.fromEntries(await Promise.all(manifest.assets.map(async name => {
    const bytes = await readFile(join(staging, 'assets', name)); // (compressed off this thread, several at a time)
    const [small, smallest] = await Promise.all([gzipped(bytes, { level: 9 }), brotlied(bytes, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 } })]);
    return [name, { raw: bytes.length, gzip: small.length, brotli: smallest.length }];
  })));
  manifest.optimization.minified = minify;
  manifest.modules = Object.fromEntries([...graph].sort(([a], [b]) => a.localeCompare(b)));
  // Atomic-ish swap: compilation failures do not destroy the previous dist.
  const old = outDir + '.code-red-previous';
  await rm(old, { recursive: true, force: true });
  let hadOld = false;
  try { await rename(outDir, old); hadOld = true; } catch (err) { if (err.code !== 'ENOENT') throw err; }
  try { await rename(staging, outDir); }
  catch (err) { if (hadOld) await rename(old, outDir); throw err; }
  await rm(old, { recursive: true, force: true });
  // Save reproducible compiler analysis outside public assets. Never conflate
  // these static metrics with device GPU benchmarks.
  const reportDir = resolve(options.reportDir || join(root, '.code-red'));
  await mkdir(reportDir, {recursive:true});
  await writeFile(join(reportDir, 'build-report.json'), JSON.stringify(manifest,null,2)+'\n');
  return manifest;
}
