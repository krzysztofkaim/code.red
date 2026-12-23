/**
 * code.red languages, at build time only: one template, a page per language, and not a byte of i18n runtime.
 *
 * A page that names its languages ("langs": ["en", "pl"], the first is the template's own) is compiled once for each.
 * What is translated is found by the parser, not marked by hand: every element with words of its own (text directly
 * inside it) is one unit, its inner HTML as written is the key (whitespace collapsed, as gettext keys a msgid), and the
 * dictionary src/i18n/<lang>.json gives that inner HTML in the other language, markup and all, so a sentence may put its
 * link or its bound value where its own grammar wants it. Words in attributes people read (aria-label, title, alt,
 * placeholder, data-hint) are units too; so are the page's title, description and the text values of its state.
 * <code>, <kbd>, <svg> and anything marked translate="no" are left as they are.
 *
 * Checks, all at build: a unit with no translation stops the build (and the missing ones are written out to translate);
 * a translation must keep its unit's bindings and ids (r:*, id) exactly; one that outgrows the room its slot has
 * (src/i18n/slots.json: a length per simple selector, or per key) stops it too; one much longer than its original in a
 * short label is a warning. Facts ({{name}} in templates and translations alike) come from src/facts.json, one file
 * for every language, so a number cannot say one thing in English and another in Polish.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseHtmlAst, replaceRanges } from './html-ast.mjs';
import { tokenizeModule } from './js-graph.mjs';

const SKIP = new Set(['script', 'style', 'svg', 'code', 'kbd', 'pre', 'template']);
const READ = ['aria-label', 'title', 'alt', 'placeholder', 'data-hint', 'aria-description', 'data-layers'];
export const normalize = text => text.replace(/\s+/g, ' ').trim();
export const hasWords = text => /\p{L}{2,}/u.test(text.replace(/<[^>]*>/g, ' ').replace(/\{\{[\w.]+\}\}/g, ' '));
const visible = html => normalize(html.replace(/<[^>]*>/g, '').replace(/&[a-z#0-9]+;/gi, 'x'));
const bindings = html => [...html.matchAll(/\s(r:[\w-]+|id)="([^"]*)"/g)].map(m => `${m[1]}=${m[2]}`).sort().join(' ');

/** The dictionaries, the facts and the slots of a project (any may be absent). */
export async function loadLanguages(sourceRoot) {
  const json = async (file, fallback) => { try { return JSON.parse(await readFile(join(sourceRoot, file), 'utf8')); } catch (error) { if (error.code === 'ENOENT') return fallback; throw Error(`${file}: ${error.message}`); } };
  const facts = await json('facts.json', {}), slots = await json('i18n/slots.json', {});
  const dictionaries = new Map();
  return { facts, slots, dictionary: async lang => { if (!dictionaries.has(lang)) dictionaries.set(lang, await json(`i18n/${lang}.json`, {})); return dictionaries.get(lang); } };
}

/** Which entries of a dictionary were asked for: what is left over translates nothing any more. */
const asked = new WeakMap();
/** A dictionary's entry, or undefined (a text may well be "constructor"). */
function entry(dictionary, key) {
  if (!Object.hasOwn(dictionary, key)) return undefined;
  if (!asked.has(dictionary)) asked.set(dictionary, new Set());
  asked.get(dictionary).add(key);
  return dictionary[key];
}
export const unusedEntries = dictionary => Object.keys(dictionary).filter(key => !asked.get(dictionary)?.has(key));

const formats = new Map();
/** 4,000 · 4000; 18.5 · 18,5 (a formatter is slow to make, and every text asks for one) */
const numberFormat = lang => formats.get(lang) ?? formats.set(lang, new Intl.NumberFormat(lang === 'en' ? 'en-GB' : lang, { maximumFractionDigits: 2 })).get(lang);

/** {{name}} (or {{a.b}}) from the facts; an unknown name stops the build. */
export function withFacts(text, facts, where = '', lang = 'en') {
  return text.replace(/\{\{([\w.]+)\}\}/g, (_, path) => {
    const value = path.split('.').reduce((v, k) => v?.[k], facts);
    if (value === undefined || typeof value === 'object') throw Error(`Unknown fact {{${path}}}${where ? ` in ${where}` : ''}`);
    return typeof value === 'number' ? numberFormat(lang).format(value) : String(value);
  });
}

/** Does a simple compound selector (tag, .class, #id, [attr] or [attr=value], combined) match this element? */
function matches(node, selector) {
  const attrs = Object.fromEntries(node.attributes.map(a => [a.name, a.value ?? '']));
  const classes = (attrs.class ?? '').split(/\s+/);
  for (const m of selector.matchAll(/\[([\w:-]+)(?:=["']?([^\]"']*)["']?)?\]|([.#]?)([\w-]+)/g)) {
    if (m[1]) { if (!(m[1] in attrs) || (m[2] !== undefined && attrs[m[1]] !== m[2])) return false; continue; }
    const [kind, name] = [m[3], m[4]];
    if (kind === '' && node.name !== name) return false;
    if (kind === '.' && !classes.includes(name)) return false;
    if (kind === '#' && attrs.id !== name) return false;
  }
  return true;
}

/** Every unit of a template: [{ key, start, end, node, attr? }], outermost first, none inside another. */
export function unitsOf(template) {
  const { root } = parseHtmlAst(template), out = [];
  const walk = node => {
    for (const child of node.children) {
      const attrs = Object.fromEntries(child.attributes.map(a => [a.name, a.value]));
      if (SKIP.has(child.name) || attrs.translate === 'no') continue;
      for (const a of child.attributes) {
        if (!READ.includes(a.name) || a.value == null || !hasWords(a.value)) continue;
        const end = a.end - 1, start = end - a.value.length; // (the value, inside its quotes)
        out.push({ key: normalize(a.value), start, end, node: child, attr: a.name });
      }
      if (child.selfClosing) continue;
      let own = '', at = child.openEnd; // (its own text: what is between its children)
      for (const inner of child.children) { own += template.slice(at, inner.start) + ' '; at = inner.end; }
      own += template.slice(at, child.closeStart);
      if (hasWords(own)) out.push({ key: normalize(template.slice(child.openEnd, child.closeStart)), start: child.openEnd, end: child.closeStart, node: child });
      else walk(child);
    }
  };
  walk(root);
  return out;
}

/**
 * A template in another language: { template, missing, warnings, errors }. With `lang` the template's own, only the
 * facts are filled in (the units are still checked against the slots).
 */
export function localize(template, { lang, base, dictionary = {}, facts = {}, slots = {}, where = '' }) {
  const missing = [], warnings = [], errors = [], edits = [];
  for (const unit of unitsOf(template)) {
    const own = lang === base;
    const said = own ? unit.key : entry(dictionary, unit.key);
    if (said === undefined) { missing.push(unit.key); continue; }
    if (!own && !unit.attr && bindings(unit.key) !== bindings(said)) errors.push(`${where}: "${unit.key.slice(0, 60)}…" loses or changes its bindings in ${lang}`);
    const text = visible(withFacts(said, facts, where, lang)), was = visible(withFacts(unit.key, facts, where, base));
    const room = Object.entries(slots.selectors ?? {}).filter(([selector]) => !unit.attr && matches(unit.node, selector)).map(([, max]) => max).concat(slots.keys?.[unit.key] ?? []);
    if (room.length && text.length > Math.min(...room)) errors.push(`${where}: "${text}" (${lang}) is ${text.length} characters; its slot holds ${Math.min(...room)}`);
    else if (!own && was.length <= (slots.short ?? 32) && text.length > Math.ceil(was.length * (slots.ratio ?? 1.45)) + 2) warnings.push(`${where}: "${text}" (${lang}) is ${text.length} characters for "${was}" (${was.length}): check it fits`);
    const quote = unit.attr ? template[unit.start - 1] : null; // (an attribute keeps its own quotes: data-layers='["…"]')
    if (!own) edits.push({ start: unit.start, end: unit.end, text: unit.attr ? said.replaceAll(quote, quote === '"' ? '&quot;' : '&#39;') : said });
  }
  return { template: withFacts(replaceRanges(template, edits), facts, where, lang), missing, warnings, errors };
}

/** A string (a title, a state value) in another language, or undefined when the dictionary has none. */
export function phrase(text, { lang, base, dictionary = {}, facts = {}, where = '' }) {
  if (typeof text !== 'string' || !hasWords(text)) return text;
  const said = lang === base ? text : entry(dictionary, normalize(text));
  return said === undefined ? undefined : withFacts(said, facts, where, lang);
}

/** Internal links into another language's tree: href="/work/x/#y" → href="/pl/work/x/#y" for the routes there are. */
export function localizeLinks(html, prefix, routes) {
  if (!prefix) return html;
  // (A link that names its language, hreflang, leads to that language on purpose: the switch between them.)
  return html.replace(/<a\b[^>]*>/g, tag => /\shreflang=/.test(tag) ? tag : tag.replace(/(\shref=")(\/[^"]*)"/, (all, lead, href) => {
    const path = href.replace(/[?#].*$/, '') || '/';
    return routes.has(path) ? `${lead}${prefix}${href}"` : all;
  }));
}

/** The language a module is for, by its file name (chatter-pl.js is Polish); none for a module shared by all. */
export const languageOf = (name, langs) => langs.find(lang => name.split('.')[0].endsWith(`-${lang}`)) ?? null;

const ESCAPES = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0' };
/** A JavaScript string literal's text, decoded by hand (no evaluation): its escapes, and a backslash before a line break as nothing. */
export const unquote = literal => literal.slice(1, -1).replace(/\\(u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|\r\n|[\s\S])/g, (_, all, cp, u, x) =>
  cp ? String.fromCodePoint(parseInt(cp, 16)) : u || x ? String.fromCharCode(parseInt(u || x, 16)) : /^[\r\n\u2028\u2029]/.test(all) ? '' : ESCAPES[all] ?? all);

/**
 * A module in another language: the text of every t(…) call (or of the name t is imported under) put in its
 * translation, quoted afresh. Only literal text is translated (single, double or back quotes without ${…}); the
 * missing ones are returned, as for the pages.
 */
export function translateCalls(code, dictionary) {
  const names = new Set(['t']);
  for (const m of code.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"][^'"]*i18n\.js['"]/g)) for (const part of m[1].split(',')) { const alias = /\bt\s+as\s+(\w+)/.exec(part); if (alias) names.add(alias[1]); }
  const missing = [], tokens = tokenizeModule(code), edits = [];
  tokens.forEach((token, i) => {
    const before = tokens[i - 1], text = tokens[i + 2];
    if (token.kind !== 'word' || !names.has(token.value) || (before?.kind === 'punct' && before.value === '.')) return;
    if (tokens[i + 1]?.kind !== 'punct' || tokens[i + 1].value !== '(' || !(text?.kind === 'string' || text?.whole)) return;
    const literal = code.slice(text.start - 1, text.end + 1), key = unquote(literal), said = entry(dictionary, key);
    if (said === undefined) missing.push(key);
    else edits.push({ start: text.start - 1, end: text.end + 1, text: JSON.stringify(said) });
  });
  return { code: replaceRanges(code, edits), missing };
}
