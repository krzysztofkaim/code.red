/**
 * Parentheses and number spellings an expression can do without. From wgslim 0.2.0 (https://github.com/krzysztofkaim/wgslim), by the same author,
 * kept here as code of code.red's own: the compiler has no dependencies.
 */
import { KEYWORDS } from './names.mjs';

/** How tightly operators bind, section 8.19 of the specification. */
const UNARY = 8;
const PRIMARY = 9;
const BINARY = new Map([
  ...['*', '/', '%'].map((op) => [op, 6]),
  ...['+', '-'].map((op) => [op, 5]),
  ...['<<', '>>'].map((op) => [op, 4]),
  ...['<', '>', '<=', '>=', '==', '!='].map((op) => [op, 3]),
  ['&&', 2],
  ['||', 1],
  ...['&', '|', '^'].map((op) => [op, 0]),
]);
/**
 * How tightly an operand has to bind to stand next to an operator without parentheses. WGSL wants them
 * around operands of shifts and bitwise operators, and where `&&` meets `||`.
 */
const RIGHT_OPERAND = [UNARY, 3, 3, 4, UNARY, 6, UNARY];
const LEFT_OPERAND = [UNARY, 3, 2, 4, UNARY, 5, 6];

const BEFORE_EXPRESSION = /^(?:[([,]|=|[-+*/%&|^]=|<<=|>>=|return|if|while|switch|const_assert)$/;
const AFTER_EXPRESSION = /^[)\],;{]$/;
const ANGLE = /^(?:<<?|>>?|<=|>=)$/;

const endsOperand = (token) =>
  token !== undefined &&
  (token.kind === 'punctuation'
    ? /^[)\]]$/.test(token.text)
    : !KEYWORDS.has(token.text) || /^(?:true|false)$/.test(token.text));

/**
 * Leaves out parentheses that change nothing: the expression is read as the same tree without them.
 * Works from the inside out, so what is inside a pair is already as short as it gets.
 */
export function dropParentheses(tokens) {
  const out = [];
  const open = [];
  tokens.forEach((token, i) => {
    if (token.text === '(') open.push(out.length);
    else if (token.text === ')') {
      const start = open.pop() ;
      if (isRedundant(out, start, tokens[i + 1])) {
        out.splice(start, 1);
        return;
      }
    }
    out.push(token);
  });
  return out;
}

/** Whether the pair that opens at `start`, and closes after the last token of `out`, can go. */
function isRedundant(out, start, next) {
  const before = out[start - 1];
  const last = out.at(-1);
  if (!before || !next || !last || start === out.length - 1) return false;

  let binding = PRIMARY;
  let angles = false;
  for (let i = start + 1, depth = 0; i < out.length; i++) {
    const { text } = out[i] ;
    if (/^[)\]]$/.test(text)) depth--;
    else if (depth === 0) {
      if (ANGLE.test(text)) angles = true;
      const infix = i > start + 1 && endsOperand(out[i - 1]);
      if (infix) binding = Math.min(binding, BINARY.get(text) ?? PRIMARY);
      else if (/^[-!~*&]$/.test(text)) binding = Math.min(binding, UNARY);
    }
    if (/^[([]$/.test(text)) depth++;
  }

  // `f((a < b), (c > d))` without the parentheses would name a template: `a<b, c>`. A bracket, `&&`,
  // `||`, `=` and `;` all end the search for one, a comma does not.
  if (angles) {
    const clear =
      /^(?:[([=]|&&|\|\||return|if|while|switch|const_assert)$/.test(before.text) &&
      /^(?:[)\];{]|&&|\|\|)$/.test(next.text);
    if (!clear) return false;
  }
  if (next.text === '<' && last.kind === 'word') return false;

  if (!BEFORE_EXPRESSION.test(before.text)) {
    const level = BINARY.get(before.text);
    if (endsOperand(out[start - 2]) && level !== undefined) {
      // After `>` it may as well be the arguments of `array<f32, 2>(…)`.
      if (before.text === '>' || before.text === '>>') return false;
      if (binding < (RIGHT_OPERAND[level])) return false;
    } else if (!/^[-!~*&]$/.test(before.text) || binding < UNARY) return false;
  }
  if (AFTER_EXPRESSION.test(next.text)) return true;
  if (next.text === '.' || next.text === '[') return binding === PRIMARY && last.kind !== 'number';
  const level = BINARY.get(next.text);
  if (level === undefined) return false;
  if (level === 1 && binding === 1) return true;
  return binding >= (LEFT_OPERAND[level]);
}

/**
 * Writes `vec3f(1., 0., 0.)` as `vec3f(1, 0, 0)`: the constructor says what the numbers become. Only
 * whole numbers every float type holds exactly, and not `-0.`, whose sign an integer does not have.
 */
export function shortenComponents(tokens, declared) {
  /** For every open bracket, whether it holds the components of a float vector or matrix. */
  const open = [];
  tokens.forEach((token, i) => {
    const { text } = token;
    if (/^[([{]$/.test(text)) {
      const type = tokens[i - 1]?.text ?? '';
      open.push(
        text === '(' && /^(?:vec[234]|mat[234]x[234])[fh]$/.test(type) && !declared.has(type),
      );
    } else if (/^[)\]}]$/.test(text)) open.pop();
    else if (token.kind === 'number' && open.at(-1) && /^\d{1,3}[.fh]$/.test(text)) {
      const negative = tokens[i - 1]?.text === '-';
      const alone =
        /^[(,]$/.test(tokens[negative ? i - 2 : i - 1]?.text ?? '') &&
        /^[),]$/.test(tokens[i + 1]?.text ?? '');
      if (alone && !(negative && /^0/.test(text)))
        tokens[i] = { ...token, text: text.slice(0, -1) };
    }
  });
}
