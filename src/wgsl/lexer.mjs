/**
 * WGSL tokens. The same algorithm as wgslim (https://github.com/krzysztofkaim/wgslim), by the same
 * author, kept here as code of code.red's own: the compiler has no dependencies.
 */
/** Thrown when the input is not something code.red can read as WGSL. Nothing is ever guessed. */
export class WgslSyntaxError extends SyntaxError {
  name = 'WgslSyntaxError';
  /** 1-based line of the offending character. */
  line;
  /** 1-based column of the offending character, in UTF-16 code units. */
  column;
  constructor(message, source, offset) {
    const before = source.slice(0, offset).split(LINE_BREAK);
    const line = before.length;
    const column = (before.at(-1)?.length ?? 0) + 1;
    super(`${line}:${column}: ${message}`);
    this.line = line;
    this.column = column;
  }
}
const LINE_BREAK = /\r\n|[\n\v\f\r\u0085\u2028\u2029]/;
const BLANKSPACE = /[\t\n\v\f\r \u0085\u200e\u200f\u2028\u2029]+/y;
const LINE_COMMENT = /\/\/[^\n\v\f\r\u0085\u2028\u2029]*/y;
const COMMENT_EDGE = /\/\*|\*\//g;
const WORD = /[_\p{XID_Start}]\p{XID_Continue}*/uy;
const NUMBER = /0[xX](?:[\da-fA-F]+(?:\.[\da-fA-F]*)?|\.[\da-fA-F]+)(?:[pP][+-]?\d+[fh]?|[iu])?|(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?[iufh]?/y;
const PUNCTUATION = /<<=|>>=|->|\+\+|--|&&|\|\||==|!=|<=|>=|<<|>>|[-+*/%&|^]=|[-+*/%&|^~!=<>()[\]{}.,:;@]/y;
/** Splits WGSL into tokens, following sections 3.2 to 3.7 of the specification. */
export function tokenize(source) {
  const tokens = [];
  let at = 0;
  const take = (pattern) => {
    pattern.lastIndex = at;
    return pattern.exec(source)?.[0];
  };
  while (at < source.length) {
    const skipped = take(BLANKSPACE) ?? take(LINE_COMMENT);
    if (skipped) {
      at += skipped.length;
      continue;
    }
    if (source.startsWith('/*', at)) {
      at = endOfBlockComment(source, at);
      continue;
    }
    let kind = 'word';
    let text = take(WORD);
    if (!text) {
      kind = 'number';
      text = take(NUMBER);
    }
    if (!text) {
      kind = 'punctuation';
      text = take(PUNCTUATION);
    }
    if (!text) {
      const found = String.fromCodePoint(source.codePointAt(at) ?? 0);
      const hint = '#$`"\''.includes(found) ? ' (run preprocessors and templates first)' : '';
      throw new WgslSyntaxError(`unexpected character ${JSON.stringify(found)}${hint}`, source, at);
    }
    tokens.push({ kind, text, start: at });
    at += text.length;
  }
  return tokens;
}
/** Block comments nest in WGSL. */
function endOfBlockComment(source, start) {
  let depth = 0;
  COMMENT_EDGE.lastIndex = start;
  for (let edge = COMMENT_EDGE.exec(source); edge; edge = COMMENT_EDGE.exec(source)) {
    depth += edge[0] === '/*' ? 1 : -1;
    if (depth === 0)
      return COMMENT_EDGE.lastIndex;
  }
  throw new WgslSyntaxError('unterminated block comment', source, start);
}
/** Whether two neighbouring tokens would read differently with nothing between them. */
export function needsSpace(left, right) {
  if (left.kind !== 'punctuation') {
    if (right.kind === 'punctuation')
      return false;
    return left.kind === 'number' || !right.text.startsWith('.');
  }
  if (right.kind === 'number')
    return left.text === '.';
  if (right.kind === 'word')
    return false;
  if (left.start + left.text.length === right.start)
    return false; // as it was written
  const joined = left.text + right.text;
  if (joined.startsWith('//') || joined.startsWith('/*'))
    return true;
  PUNCTUATION.lastIndex = 0;
  return PUNCTUATION.exec(joined)?.[0] !== left.text;
}
