/**
 * What every name of a WGSL module refers to. From wgslim 0.2.0 (https://github.com/krzysztofkaim/wgslim), by the same author,
 * kept here as code of code.red's own: the compiler has no dependencies.
 */
import { tokenize, WgslSyntaxError } from './lexer.mjs';
import { ENUMERANTS, isPredeclared, KEYWORDS } from './names.mjs';

/** Attributes whose arguments are names of their own, never references to declarations. */
const CONTEXTUAL_ATTRIBUTES = new Set(['builtin', 'diagnostic', 'interpolate']);
const DIRECTIVES = new Set(['enable', 'requires', 'diagnostic']);
const STAGES = new Set(['vertex', 'fragment', 'compute']);
const OPENING = new Map([
  ['(', ')'],
  ['[', ']'],
  ['{', '}'],
]);
const CLOSING = new Set(OPENING.values());

/** Finds what every name in a module refers to, by the specification's scoping rules. */
export function resolve(source) {
  const tokens = tokenize(source);
  const text = (i) => tokens[i]?.text ?? '';
  const fail = (message, i) => {
    throw new WgslSyntaxError(message, source, tokens[i]?.start ?? source.length);
  };
  const closers = matchBrackets(tokens, fail);
  const closerOf = (i) => closers.get(i) ?? fail(`expected a bracket`, i);

  const items = [];
  const globals = new Map();
  const foreign = new Set();
  const free = new Set();
  const members = { declared: [], accessed: [] };

  const nameAt = (i) => {
    if (tokens[i]?.kind !== 'word' || KEYWORDS.has(text(i)) || text(i) === '_') {
      fail(`expected a name${found(text(i))}`, i);
    }
    return text(i);
  };
  const semicolonAfter = (i) => {
    for (let at = i; at < tokens.length; at++) {
      if (text(at) === ';') return at;
      at = closers.get(at) ?? at;
    }
    return fail('expected ";"', tokens.length);
  };
  /** The token after `var<…>`, given the token after `var`. */
  const afterTemplate = (i) => {
    if (text(i) !== '<') return i;
    let at = i + 1;
    while (at < tokens.length && text(at) !== '>') at++;
    return at + 1;
  };

  // First the outline: module-scope names are visible everywhere, whatever the order.
  const outlines = [];
  for (let i = 0; i < tokens.length;) {
    if (text(i) === ';') {
      i++;
      continue;
    }
    const start = i;
    const attributes = new Set();
    while (text(i) === '@') {
      attributes.add(text(i + 1));
      i = text(i + 2) === '(' ? closerOf(i + 2) + 1 : i + 2;
    }
    const keyword = text(i);
    let kind = null;
    let name = -1;
    let end ;
    if (keyword === 'fn') {
      kind = 'function';
      name = i + 1;
      if (text(i + 2) !== '(') fail('expected "("', i + 2);
      let body = closerOf(i + 2) + 1;
      while (body < tokens.length && text(body) !== '{') body = (closers.get(body) ?? body) + 1;
      end = closerOf(body) + 1;
    } else if (keyword === 'struct') {
      kind = 'struct';
      name = i + 1;
      if (text(i + 2) !== '{') fail('expected "{"', i + 2);
      end = closerOf(i + 2) + 1;
    } else if (keyword === 'var') {
      kind = attributes.has('group') || attributes.has('binding') ? 'resource' : 'variable';
      // `var<immediate>` is filled in from outside, as a binding is.
      if (text(i + 1) === '<' && /^(?:immediate|push_constant)$/.test(text(i + 2)))
        kind = 'resource';
      name = afterTemplate(i + 1);
      end = semicolonAfter(i) + 1;
    } else if (keyword === 'const' || keyword === 'override' || keyword === 'alias') {
      kind = keyword;
      name = i + 1;
      end = semicolonAfter(i) + 1;
    } else if (keyword === 'const_assert' || DIRECTIVES.has(keyword)) {
      end = semicolonAfter(i) + 1;
    } else {
      return fail(`expected a declaration${found(keyword)}`, i);
    }
    let declaration = null;
    if (kind) {
      declaration = { name: nameAt(name), kind, tokens: [name] };
      if (globals.has(declaration.name)) fail(`"${declaration.name}" is declared twice`, name);
      globals.set(declaration.name, declaration);
    }
    const entryPoint = kind === 'function' && [...attributes].some((a) => STAGES.has(a));
    const scope =
      kind === 'function' ? { parent: null, children: [], declarations: [] } : null;
    const root = !kind || entryPoint || kind === 'override' || kind === 'resource';
    const item = { start, end, declaration, root, entryPoint, scope, uses: new Set() };
    items.push(item);
    const names = new Set([name]);
    if (kind === 'struct') {
      for (let at = name + 2; at < end - 1; at++) {
        if (text(at) === '@') at = text(at + 2) === '(' ? closerOf(at + 2) : at + 1;
        else if (text(at + 1) === ':') {
          names.add(at);
          members.declared.push(at);
        }
      }
    }
    outlines.push({ item, names });
    i = end;
  }

  const locals = new Map();
  const lookup = (name, from) => {
    for (let scope = from; scope; scope = scope.parent) {
      const found = locals.get(scope)?.get(name);
      if (found) return found;
    }
    return globals.get(name);
  };
  const refer = (i, item, scope) => {
    const name = text(i);
    if (tokens[i]?.kind !== 'word' || KEYWORDS.has(name) || name === '_') return;
    if (text(i - 1) === '.') {
      members.accessed.push(i); // or a swizzle
      return;
    }
    const declaration = lookup(name, scope);
    if (!declaration) {
      free.add(name);
      const enumerant =
        ENUMERANTS.has(name) && /^[<,]$/.test(text(i - 1)) && /^[>,]/.test(text(i + 1));
      if (!enumerant && !isPredeclared(name)) foreign.add(name);
      return;
    }
    declaration.tokens.push(i);
    if (declaration.kind !== 'local') item.uses.add(declaration);
  };
  /** Handles the attribute at `i`; returns the index of its last token. */
  const attribute = (i, item, scope) => {
    if (text(i + 2) !== '(') return i + 1;
    const end = closerOf(i + 2);
    if (!CONTEXTUAL_ATTRIBUTES.has(text(i + 1))) {
      for (let at = i + 3; at < end; at++) refer(at, item, scope);
    }
    return end;
  };
  const declareLocal = (i, scope) => {
    const name = nameAt(i);
    let names = locals.get(scope);
    if (!names) {
      names = new Map();
      locals.set(scope, names);
    }
    if (names.has(name)) fail(`"${name}" is declared twice`, i);
    const declaration = { name, kind: 'local', tokens: [i] };
    names.set(name, declaration);
    scope.declarations.push(declaration);
  };

  const resolveFunction = (item, root, nameIndex) => {
    const parameters = nameIndex + 1;
    const afterParameters = closerOf(parameters);
    const pending = [];
    for (let i = item.start; i < nameIndex; i++) if (text(i) === '@') i = attribute(i, item, null);
    for (let i = parameters + 1; i < afterParameters; i++) {
      if (text(i) === '@') i = attribute(i, item, null);
      else if (text(i + 1) === ':') pending.push(i);
      else refer(i, item, null);
    }
    let body = afterParameters + 1;
    for (; text(body) !== '{'; body++) {
      if (text(body) === '@') body = attribute(body, item, null);
      else refer(body, item, null);
    }
    for (const i of pending) declareLocal(i, root); // parameters and the body share one scope

    let scope = root;
    const enter = () => {
      const inner = { parent: scope, children: [], declarations: [] };
      scope.children.push(inner);
      scope = inner;
    };
    const leave = () => {
      scope = scope.parent ?? scope;
    };
    const loops = new Set();
    let declared = -1;
    for (let i = body + 1; i < item.end - 1; i++) {
      const word = text(i);
      if (word === '@') i = attribute(i, item, scope);
      else if (word === '{') enter();
      else if (word === '}') {
        leave();
        if (loops.has(scope)) leave();
      } else if (word === 'for') {
        enter(); // what the header declares is visible in the header and the body
        loops.add(scope);
      } else if (word === 'let' || word === 'const' || word === 'var') {
        const name = word === 'var' ? afterTemplate(i + 1) : i + 1;
        for (let at = i + 2; at < name - 1; at++) refer(at, item, scope);
        nameAt(name);
        declared = name;
        i = name;
      } else if (word === ';' && declared >= 0) {
        declareLocal(declared, scope); // visible from the next statement on
        declared = -1;
      } else refer(i, item, scope);
    }
  };

  for (const { item, names } of outlines) {
    if (item.scope && item.declaration) {
      resolveFunction(item, item.scope, item.declaration.tokens[0]);
      continue;
    }
    if (!item.declaration && DIRECTIVES.has(text(item.start))) continue;
    for (let i = item.start; i < item.end; i++) {
      if (text(i) === '@') i = attribute(i, item, null);
      else if (!names.has(i)) refer(i, item, null);
    }
  }
  return { tokens, items, foreign, free, members };
}

/** What stands where something else should: nothing to quote at the end of the source. */
const found = (text) => text && `, found ${JSON.stringify(text)}`;

function matchBrackets(
  tokens,
  fail,
) {
  const closers = new Map();
  const open = [];
  tokens.forEach(({ text }, i) => {
    if (OPENING.has(text)) open.push(i);
    else if (CLOSING.has(text)) {
      const start = open.pop();
      if (start === undefined || OPENING.get(tokens[start]?.text ?? '') !== text) {
        fail(`unexpected ${JSON.stringify(text)}`, i);
      } else closers.set(start, i);
    }
  });
  const unclosed = open.pop();
  if (unclosed !== undefined) fail(`unclosed ${JSON.stringify(tokens[unclosed]?.text)}`, unclosed);
  return closers;
}
