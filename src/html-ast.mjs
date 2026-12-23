/**
 * code.red HTML-like source AST. No regular-expression tag rewriting: all
 * mutations use parser-owned byte ranges. Preserves source trivia and the
 * browser's native HTML output, avoiding a shipped template runtime.
 *
 * This is deliberately a strict authoring grammar (not an HTML5 error-recovery
 * parser): malformed nesting fails the build instead of being "fixed" at runtime.
 */
const VOID = new Set(['area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr']);
/** Elements whose content is text, whatever it looks like. */
const RAW = new Set(['script', 'style', 'textarea', 'title']);
const space = c => c === ' ' || c === '\n' || c === '\t' || c === '\r' || c === '\f';
const nameChar = c => c !== undefined && /[\w:.-]/.test(c);

function attributes(source, cursor, end) {
  const result = [];
  const seen = new Set();
  while (cursor < end) {
    const before = cursor;
    while (cursor < end && space(source[cursor])) cursor++;
    if (cursor >= end) break;
    if (source[cursor] === '/') { cursor++; continue; }
    const start = cursor;
    while (cursor < end && !space(source[cursor]) && source[cursor] !== '=' && source[cursor] !== '/' && source[cursor] !== '>') cursor++;
    if (cursor === start) throw SyntaxError(`Invalid attribute at offset ${cursor}`);
    const name = source.slice(start, cursor);
    if (seen.has(name)) throw SyntaxError(`Duplicate attribute ${name}`);
    seen.add(name);
    while (cursor < end && space(source[cursor])) cursor++;
    let value = null;
    if (source[cursor] === '=') {
      cursor++;
      while (cursor < end && space(source[cursor])) cursor++;
      const quote = source[cursor];
      if (quote !== '"' && quote !== "'") throw SyntaxError(`Attribute ${name} must have quoted value`);
      cursor++;
      const valueStart = cursor;
      while (cursor < end && source[cursor] !== quote) cursor++;
      if (cursor === end) throw SyntaxError(`Unterminated value for ${name}`);
      value = source.slice(valueStart, cursor++);
    }
    result.push({ name, value, start: before, end: cursor });
  }
  return result;
}

function tagEnd(source, at) {
  let quote = '';
  for (let i = at; i < source.length; i++) {
    if (quote) { if (source[i] === quote) quote = ''; }
    else if (source[i] === '"' || source[i] === "'") quote = source[i];
    else if (source[i] === '>') return i + 1;
  }
  throw SyntaxError(`Unterminated tag at offset ${at}`);
}

export function parseHtmlAst(source) {
  const root = { type:'root', children:[], start:0, end:source.length };
  const stack = [root];
  const elements = [];
  let i = 0;
  while (i < source.length) {
    const at = source.indexOf('<', i);
    if (at < 0) break;
    if (source.startsWith('<!--', at)) {
      const close = source.indexOf('-->', at + 4);
      if (close < 0) throw SyntaxError('Unterminated HTML comment');
      i = close + 3; continue;
    }
    if (source.startsWith('<!', at) || source.startsWith('<?', at)) {
      i = tagEnd(source, at + 2); continue;
    }
    const close = source[at + 1] === '/';
    const nameAt = at + (close ? 2 : 1);
    let afterName = nameAt;
    if (!/[A-Za-z]/.test(source[afterName] || '')) { i = at + 1; continue; }
    while (nameChar(source[afterName])) afterName++;
    const name = source.slice(nameAt, afterName).toLowerCase();
    const openEnd = tagEnd(source, afterName);
    if (close) {
      if (source.slice(afterName, openEnd - 1).trim()) throw SyntaxError(`Invalid closing tag </${name}>`);
      const current = stack.pop();
      if (!current || current.type !== 'element' || current.name !== name) {
        throw SyntaxError(`Mismatched closing tag </${name}> at offset ${at}`);
      }
      current.closeStart = at;
      current.end = openEnd;
    } else {
      const selfClosing = /\/\s*>$/.test(source.slice(at, openEnd));
      const attrEnd = selfClosing ? source.lastIndexOf('/', openEnd - 2) : openEnd - 1;
      const node = {
        type:'element', name, start:at, openEnd, end:openEnd,
        closeStart:null, selfClosing:selfClosing || VOID.has(name),
        attributes: attributes(source, afterName, attrEnd), children:[]
      };
      stack.at(-1).children.push(node);
      elements.push(node);
      if (!node.selfClosing) stack.push(node);
      if (!node.selfClosing && RAW.has(name) && !stack.some(n => n.name === 'svg')) {
        const end = new RegExp(`</${name}(?=[\\s/>])`, 'gi');
        end.lastIndex = openEnd;
        i = end.exec(source)?.index ?? source.length;
        continue;
      }
    }
    i = openEnd;
  }
  if (stack.length > 1) throw SyntaxError(`Unclosed <${stack.at(-1).name}>`);
  return { root, elements };
}

/** Stable replacements applied backwards; each replacement is [start,end,text]. */
export function replaceRanges(source, edits) {
  const ordered = edits.toSorted((a, b) => b.start - a.start || b.end - a.end);
  const pieces = [];
  let last = source.length;
  for (const edit of ordered) {
    if (edit.start < 0 || edit.end > last) throw Error('Overlapping AST edits');
    pieces.push(source.slice(edit.end, last), edit.text);
    last = edit.start;
  }
  pieces.push(source.slice(0, last));
  return pieces.reverse().join('');
}

export function elementAttributes(node) {
  return Object.fromEntries(node.attributes.map(a => [a.name, a.value]));
}
