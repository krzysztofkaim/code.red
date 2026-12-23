/**
 * WGSL analysis and source-level optimization that cannot change what a shader computes. It removes what no entry point
 * reaches and writes the rest shorter: names, types, number literals, redundant parentheses, blankspace. Numeric operations, precision, order
 * and entry points are left alone; the GPU's own compiler is better at those. The same algorithm as wgslim 0.2.0
 * (https://github.com/krzysztofkaim/wgslim), by the same author, kept here as code of code.red's own.
 */
import { dropParentheses, shortenComponents } from './wgsl/expressions.mjs';
import { needsSpace } from './wgsl/lexer.mjs';
import { isPredeclared, shortNames } from './wgsl/names.mjs';
import { resolve } from './wgsl/resolver.mjs';

const NONE = new Set();
const isFunction = item => item.declaration?.kind === 'function';
const nameOf = item => item.declaration.name;

/** What a module holds: its functions, its entry points and what none of them reaches. */
export function analyzeWGSL(source) {
  const module = resolve(source), { tokens, items, foreign } = module;
  const functions = items.filter(isFunction);
  if (functions.length && !functions.some(item => item.entryPoint)) throw Error('WGSL has no @vertex, @fragment or @compute entrypoint');
  if (foreign.size) throw Error(`WGSL uses names it does not declare: ${[...foreign].join(', ')}`);
  const live = new Set(reachable(items, NONE));
  let calls = 0;
  for (const { start, end } of functions) for (let i = start; i < end; i++) if (tokens[i].kind === 'word' && tokens[i + 1]?.text === '(') calls++;
  return { module, live, tokens: tokens.length, functions: functions.length,
    entrypoints: functions.filter(item => item.entryPoint).map(nameOf),
    unusedFunctions: functions.filter(item => !live.has(item)).map(nameOf),
    unusedDeclarations: items.filter(item => item.declaration && !isFunction(item) && !live.has(item)).map(nameOf),
    callsites: calls };
}

/**
 * Entry points, overrides and resource bindings keep their names: the page's JavaScript may use them. So do struct
 * members, unless `members` asks for short ones: only for shaders whose buffers are laid out by hand.
 * @param {{ deadCode?: boolean, minify?: boolean, members?: boolean, preserveNames?: string[] }} options `minify: false` leaves names and literals as written
 */
export function optimizeWGSL(source, { deadCode = true, minify = true, members = false, preserveNames = [] } = {}) {
  const before = analyzeWGSL(source), { items } = before.module;
  const kept = deadCode ? items.filter(item => before.live.has(item)) : items;
  const code = print(shorten(before.module, kept, { minify, members, preserved: new Set(preserveNames) }));
  const after = analyzeWGSL(code);
  if (after.entrypoints.join() !== before.entrypoints.join()) throw Error('WGSL optimizer changed entrypoints');
  return {
    code,
    metrics: { bytesBefore: Buffer.byteLength(source), bytesAfter: Buffer.byteLength(code),
      functionsBefore: before.functions, functionsAfter: after.functions,
      eliminatedFunctions: deadCode ? before.unusedFunctions : [], eliminatedDeclarations: deadCode ? before.unusedDeclarations : [],
      entrypoints: after.entrypoints, tokenCount: after.tokens, estimatedCallsites: after.callsites }
  };
}

/** The tokens of the kept items, written as short as they mean the same. */
function shorten({ tokens, items, free, members: memberTokens }, kept, { minify, members, preserved }) {
  const names = new Map(), renamed = new Map();
  if (minify) rename(kept, item => !item.root && !preserved.has(nameOf(item)), free, names);
  for (const [declaration, name] of names) for (const i of declaration.tokens) renamed.set(i, name);
  if (minify && members) renameMembers(tokens, memberTokens, preserved, renamed);
  const declared = declaredNames(items);
  const out = [];
  for (const { start, end } of kept) {
    for (let i = start; i < end; i++) {
      const token = tokens[i];
      const name = renamed.get(i);
      if (name) {
        out.push({ ...token, text: name });
        continue;
      }
      if (token.text === ',' && i + 1 < end && /^[)}]$/.test(tokens[i + 1]?.text ?? ''))
        continue;
      const alias = minify && shortType(tokens, i, declared);
      if (alias) {
        out.push({ ...token, text: alias });
        i += 2;
        // The list may close with the first half of `>>`; the other half closes the next one.
        const close = tokens[i + 1];
        if (close.text === '>>')
          out.push({ ...close, text: '>', start: close.start + 1 });
        i++;
        continue;
      }
      out.push(minify && token.kind === 'number' ? { ...token, text: shortNumber(token.text) } : token);
    }
  }
  if (!minify) return out;
  const short = dropParentheses(out);
  shortenComponents(short, declared);
  return short;
}
function print(tokens) {
  let code = '';
  let previous;
  for (const token of tokens) {
    if (previous && needsSpace(previous, token))
      code += ' ';
    code += token.text;
    previous = token;
  }
  return code;
}
function reachable(items, keep) {
  const owner = new Map(items.map((item) => [item.declaration, item]));
  const live = new Set();
  const queue = items.filter((item) => item.root || keep.has(item.declaration?.name ?? ''));
  for (let item = queue.pop(); item; item = queue.pop()) {
    if (live.has(item))
      continue;
    live.add(item);
    for (const used of item.uses)
      queue.push(owner.get(used));
  }
  return items.filter((item) => live.has(item));
}
/**
 * Chooses the new names. A local may be called like a global its function does not mention, but a name
 * is never reused where the old one was visible, and never equals a name that stays, whether the
 * module declares it or WGSL does, so nothing can be shadowed by accident.
 */
function rename(items, isRenamed, free, names) {
  const taken = new Set(free);
  /** Declarations that get one name (members), and the items in which that name is seen. */
  const globals = new Map();
  for (const item of items) {
    const { declaration } = item;
    if (!declaration) continue;
    if (!isRenamed(item)) taken.add(declaration.name);
    else globals.set(declaration, { uses: declaration.tokens.length, members: [declaration], items: new Set() });
  }
  // Locals get slots: a nested scope counts on from its parent, scopes side by side share.
  const slots = [];
  const assign = (item, scope, first) => {
    let next = first;
    for (const declaration of scope.declarations) {
      const slot = slots[next] ?? { uses: 0, members: [], items: new Set() };
      slots[next++] = slot;
      slot.uses += declaration.tokens.length;
      slot.members.push(declaration);
      slot.items.add(item);
    }
    for (const child of scope.children) assign(item, child, next);
  };
  for (const item of items) {
    if (item.scope) assign(item, item.scope, 0);
    for (const used of item.uses) globals.get(used)?.items.add(item);
  }
  const pool = shortNames();
  const seen = new Map(items.map((item) => [item, new Set()]));
  // Names drawn from the pool that no local, or no global, has been given yet.
  const unusedBy = { local: new Set(), global: new Set() };
  const choose = (unused, within) => {
    const fits = (name) => {
      for (const item of within) if (seen.get(item)?.has(name)) return false;
      return true;
    };
    for (const name of unused) if (fits(name)) return name;
    for (;;) {
      const name = pool.next().value;
      if (taken.has(name)) continue;
      unusedBy.local.add(name);
      unusedBy.global.add(name);
      if (fits(name)) return name;
    }
  };
  const groups = [
    ...slots.map((group) => ({ group, unused: unusedBy.local })),
    ...[...globals.values()].map((group) => ({ group, unused: unusedBy.global })),
  ].sort((a, b) => b.group.uses - a.group.uses);
  for (const { group, unused } of groups) {
    const name = choose(unused, group.items);
    unused.delete(name);
    for (const item of group.items) seen.get(item)?.add(name);
    for (const declaration of group.members) names.set(declaration, name);
  }
}
/** Swizzles, and the members of what `modf`, `frexp` and `atomicCompareExchangeWeak` return. */
const BUILTIN_MEMBER = /^(?:[xyzw]{1,4}|[rgba]{1,4}|fract|whole|exp|old_value|exchanged)$/;
/**
 * Gives members of one name one new name, whatever struct they are in: which struct an expression has
 * is then no question. A name that WGSL gives members of its own stays.
 */
function renameMembers(tokens, { declared, accessed }, keep, renamed) {
  const members = new Map(), taken = new Set();
  for (const i of declared) {
    const name = tokens[i].text;
    if (BUILTIN_MEMBER.test(name) || keep.has(name)) taken.add(name);
    else if (!members.get(name)?.push(i)) members.set(name, [i]);
  }
  for (const i of accessed) members.get(tokens[i].text)?.push(i);
  const pool = shortNames();
  for (const found of [...members.values()].sort((a, b) => b.length - a.length)) {
    let name = pool.next().value;
    while (taken.has(name)) name = pool.next().value;
    for (const i of found) renamed.set(i, name);
  }
}
const ELEMENT = { f32: 'f', f16: 'h', i32: 'i', u32: 'u' };
/** `vec3<f32>` is predeclared as `vec3f`: the same type, unless the module gave a name a new meaning. */
function shortType(tokens, i, declared) {
  const base = tokens[i]?.text ?? '';
  if (!/^(?:vec[234]|mat[234]x[234])$/.test(base) || tokens[i + 1]?.text !== '<')
    return null;
  const element = tokens[i + 2]?.text ?? '';
  const suffix = Object.hasOwn(ELEMENT, element) ? ELEMENT[element] : undefined;
  if (!suffix || !/^>>?$/.test(tokens[i + 3]?.text ?? ''))
    return null;
  const alias = base + suffix;
  if (!isPredeclared(alias))
    return null; // there is no mat2x2i
  return [base, element, alias].some((name) => declared.has(name)) ? null : alias;
}
/** Every name the module declares, at any depth. */
function declaredNames(items) {
  const names = new Set();
  const visit = (scope) => {
    for (const { name } of scope.declarations)
      names.add(name);
    scope.children.forEach(visit);
  };
  for (const { declaration, scope } of items) {
    if (declaration)
      names.add(declaration.name);
    if (scope)
      visit(scope);
  }
  return names;
}
/** A shorter spelling of the same decimal literal. Its value and its type do not change. */
function shortNumber(text) {
  const parts = /^(\d*)\.(\d*)([fh]?)$/.exec(text);
  if (!parts)
    return text;
  const [, whole = '', fraction = '', suffix = ''] = parts;
  const digits = whole.replace(/^0+/, '');
  const decimals = fraction.replace(/0+$/, '');
  if (decimals)
    return `${digits}.${decimals}${suffix}`;
  return `${digits || '0'}${suffix || '.'}`;
}
