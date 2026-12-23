/**
 * The JavaScript tokens a module graph and a translation need, and the imports found in them. Not a parser: it knows
 * strings, templates (and the code inside their ${…}), comments, numbers, names and regular expressions, which is what
 * it takes never to mistake text for code. Imports come with the exact range of their specifier, to be rewritten in
 * place; a dynamic import whose target is not a plain string is refused.
 */
const BLANK = /(?:\s|\/\/[^\n\r\u2028\u2029]*|\/\*[^]*?\*\/)+/y;
const WORD = /#?(?:[\w$\u0080-\uffff]|\\u(?:[\da-fA-F]{4}|\{[\da-fA-F]+\}))+/y;
const NUMBER = /\.?\d[\w.]*/y;
const STRING = { '"': /"[^"\\\n\r]*(?:\\(?:\r\n|[^])[^"\\\n\r]*)*"/y, "'": /'[^'\\\n\r]*(?:\\(?:\r\n|[^])[^'\\\n\r]*)*'/y };
const REGEXP = /\/(?:[^\\/[\n\r]|\\.|\[(?:[^\]\\\n\r]|\\.)*\])+\/\w*/y;
/** A stretch of a template: up to its closing backquote or the next ${. */
const TEMPLATE = /[^`\\$]*(?:(?:\\[^]|\$(?!\{))[^`\\$]*)*(`|\$\{)/y;
const PUNCTUATION = /\.\.\.|\+\+|--|=>|[^]/y;
/** After these words an expression begins, so a slash opens a regular expression; after any other it divides. */
const BEFORE_EXPRESSION = new Set('return typeof instanceof in of new delete void throw case do else yield await default extends'.split(' '));

/**
 * Tokens: { kind, value, start, end }, kind one of word, string, template, number, regexp, punct. A string's range and
 * value are what is between its quotes, as written; so are a template's when it has no ${…} (`whole`), and otherwise
 * each of its stretches is a token of its own, with the tokens of the code between them.
 */
export function tokenizeModule(source) {
  const tokens = [];
  /** What each open bracket is: '(' after if/while/for/with (`head`), '{' of a block or of an object, '${'. */
  const open = [];
  let i = source.startsWith('#!') ? source.search(/\n|$/) : 0;
  let value = false; // whether what came before ends a value: then a slash divides
  const take = pattern => { pattern.lastIndex = i; return pattern.exec(source); };
  const push = (kind, start, end, extra) => { tokens.push({ kind, value: source.slice(start, end), start, end, ...extra }); };
  const template = (from, first) => {
    i = from;
    const found = take(TEMPLATE);
    if (!found) throw SyntaxError('Unterminated template literal');
    i += found[0].length;
    const closes = found[1] === '`';
    push('template', from, i - found[1].length, { whole: first && closes });
    if (!closes) open.push('${');
    value = closes;
  };
  for (;;) {
    const blank = take(BLANK);
    if (blank) i += blank[0].length;
    if (i >= source.length) break;
    const ch = source[i], start = i;
    if (ch === '"' || ch === "'") {
      const found = take(STRING[ch]);
      if (!found) throw SyntaxError('Unterminated JavaScript string');
      i += found[0].length;
      push('string', start + 1, i - 1); value = true; continue;
    }
    if (ch === '`') { template(i + 1, true); continue; }
    const number = take(NUMBER);
    if (number) { i += number[0].length; push('number', start, i); value = true; continue; }
    const word = take(WORD);
    if (word) {
      const member = tokens.at(-1)?.value === '.' && tokens.at(-1).kind === 'punct';
      i += word[0].length; push('word', start, i);
      value = member || !BEFORE_EXPRESSION.has(word[0]); continue;
    }
    if (ch === '/') {
      if (source[i + 1] === '*') throw SyntaxError('Unterminated JavaScript comment');
      const found = value ? null : take(REGEXP);
      if (found) { i += found[0].length; push('regexp', start, i); value = true; continue; }
    }
    const mark = take(PUNCTUATION)[0], before = tokens.at(-1);
    i += mark.length;
    if (mark === '(') open.push(before?.kind === 'word' && /^(?:if|while|for|with)$/.test(before.value) && tokens.at(-2)?.value !== '.' ? 'head' : '(');
    else if (mark === '{') open.push(!before || (before.kind === 'punct' ? /^(?:[){};]|=>)$/.test(before.value) : !/^(?:return|typeof|in|of|new|void|throw|case|yield|await|default)$/.test(before.value)) ? 'block' : '{');
    else if (mark === ')' || mark === '}') {
      const closed = open.pop();
      if (closed === '${' && mark === '}') { template(i, false); continue; }
      push('punct', start, i); value = closed !== 'head' && closed !== 'block'; continue;
    }
    push('punct', start, i);
    // `i++ / 2`: after ++ and -- a slash divides, as nobody increments a regular expression.
    value = mark === ']' || mark === '++' || mark === '--';
  }
  if (open.includes('${')) throw SyntaxError('Unterminated template interpolation');
  return tokens;
}

/** The imports of a module, in order: [{ type: static | dynamic | url, value, start, end }]. */
export function scanModuleImports(source) {
  const tokens = tokenizeModule(source), result = [];
  const is = (j, text) => tokens[j]?.value === text && (tokens[j].kind === 'punct' || tokens[j].kind === 'word');
  const add = (j, type) => { const { value, start, end } = tokens[j]; result.push({ type, value, start, end }); };
  for (let j = 0; j < tokens.length; j++) {
    const token = tokens[j];
    if (token.kind !== 'word' || is(j - 1, '.')) continue;
    if (token.value === 'import') {
      if (is(j + 1, '(')) {
        if (tokens[j + 2]?.kind !== 'string' || !is(j + 3, ')')) throw Error('code.red requires static-string dynamic import()');
        add(j + 2, 'dynamic');
      } else if (tokens[j + 1]?.kind === 'string') add(j + 1, 'static');
    } else if (token.value === 'new') {
      // new URL('./worker.js', import.meta.url): module URLs for Workers and assets.
      if (tokens[j + 3]?.kind === 'string' && ['URL', '('].every((t, k) => is(j + 1 + k, t))
        && [',', 'import', '.', 'meta', '.', 'url', ')'].every((t, k) => is(j + 4 + k, t))) add(j + 3, 'url');
    } else if (token.value === 'from' && tokens[j + 1]?.kind === 'string') {
      // Back over what is imported ({ a, b as c, … }, * as x, a default name) to the keyword that must be there.
      let k = j - 1;
      if (is(k, '}')) { while (k >= 0 && !is(k, '{')) k--; k--; }
      while (k >= 0 && !is(k, 'import') && !is(k, 'export') && (is(k, ',') || is(k, '*') || tokens[k].kind === 'word')) k--;
      if (is(k, 'import') || is(k, 'export')) add(j + 1, 'static');
    }
  }
  return result;
}
