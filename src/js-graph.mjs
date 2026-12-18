/**
 * Conservative ECMAScript import scanner for the zero-dependency ESM subset.
 * Walks lexical tokens (not regex over source), ignores comments/string bodies,
 * and records exact string-literal ranges for safe fingerprinted rewrites.
 * Unsupported non-literal dynamic imports are rejected explicitly.
 */
export function scanModuleImports(source) {
  const tokens = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (/\s/.test(ch)) { i++; continue; }
    // Outside strings, templates and comments an escaped slash belongs to a regexp.
    // In /OPR\// the escaped slash and the closing delimiter must not start a line comment.
    if (ch === '\\' && source[i + 1] === '/') { i += 2; continue; }
    if (source.startsWith('//', i)) { i=source.indexOf('\n',i+2); if(i<0)i=source.length;continue; }
    if (source.startsWith('/*',i)) {
      const end=source.indexOf('*/',i+2);
      if(end<0)throw SyntaxError('Unterminated JavaScript comment');
      i=end+2;continue;
    }
    if (ch==='"'||ch==="'") {
      const begin=i, quote=ch;
      i++;
      let value='';
      while (i<source.length && source[i]!==quote) {
        if(source[i]==='\\') {
          // Literal resource specifiers with escapes are deliberately unsupported.
          value+='\\'+(source[i+1]||'');i+=2;
        }else value+=source[i++];
      }
      if(i>=source.length)throw SyntaxError('Unterminated JavaScript string');
      i++;
      tokens.push({kind:'string',value,start:begin+1,end:i-1});continue;
    }
    if(ch==='`') {
      // Template literals are not legal module specifiers in this subset;
      // for correctness fail rather than mis-scan imports inside expressions.
      i++;
      while (i<source.length) {
        if(source[i]==='\\'){i+=2;continue;}
        if(source[i]==='`'){i++;break;}
        if(source.startsWith('${',i)) {
          const start=i+2;
          i=start;let depth=1;
          let quote='';
          while(i<source.length&&depth>0) {
            const c=source[i];
            if(quote){if(c==='\\'){i+=2;continue;}if(c===quote)quote='';i++;continue;}
            if(c==='\"'||c==="'"||c==='`'){quote=c;i++;continue;}
            if(source.startsWith('//',i)){i=source.indexOf('\n',i+2);if(i<0)i=source.length;continue;}
            if(source.startsWith('/*',i)){let end=source.indexOf('*/',i+2);if(end<0)throw SyntaxError('Unterminated comment');i=end+2;continue;}
            if(c==='{')depth++;
            else if(c==='}')depth--;
            i++;
          }
          if(depth)throw SyntaxError('Unterminated template interpolation');
          if(/\bimport\s*\(/.test(source.slice(start,i-1)))throw SyntaxError('Dynamic imports inside template interpolations are unsupported');
          continue;
        }
        i++;
      }
      if(source[i-1]!=='`')throw SyntaxError('Unterminated template literal');
      continue;
    }
    if(/[A-Za-z_$]/.test(ch)) {
      const begin=i++;
      while(i<source.length && /[\w$]/.test(source[i]))i++;
      tokens.push({kind:'id',value:source.slice(begin,i),start:begin,end:i});continue;
    }
    tokens.push({kind:'punct',value:ch,start:i,end:++i});
  }
  const result=[];
  for(let j=0;j<tokens.length;j++) {
    const token=tokens[j];
    if(token.kind!=='id')continue;
    if(token.value==='import') {
      if(tokens[j-1]?.value==='.')continue;
      const next=tokens[j+1];
      if(next?.value==='.')continue; // import.meta
      if(next?.value==='(') {
        if(tokens[j+2]?.kind!=='string'||tokens[j+3]?.value!==')')throw Error('code.red requires static-string dynamic import()');
        result.push({...tokens[j+2],type:'dynamic'});continue;
      }
      if(next?.kind==='string'){result.push({...next,type:'static'});continue;}
    }
    // new URL('./worker.js', import.meta.url): module URLs for Workers and assets.
    if(token.value==='new'&&tokens[j+1]?.value==='URL'&&tokens[j+2]?.value==='('&&tokens[j+3]?.kind==='string'
      &&tokens[j+4]?.value===','&&tokens[j+5]?.value==='import'&&tokens[j+6]?.value==='.'&&tokens[j+7]?.value==='meta'
      &&tokens[j+8]?.value==='.'&&tokens[j+9]?.value==='url'&&tokens[j+10]?.value===')') {
      result.push({...tokens[j+3],type:'url'});continue;
    }
    if(token.value==='from'&&tokens[j+1]?.kind==='string'){
      // A proper static import/export must have a preceding import/export;
      // 'from' in ordinary prose strings was already skipped by the lexer.
      // Walk back over the names list ({ a, b as c, … } or * as x) to the keyword, however long the list is.
      let k=j-1;
      if(tokens[k]?.value==='}'){while(k>=0&&tokens[k].value!=='{')k--;k--;}
      else{while(k>=0&&tokens[k].value!==';'&&tokens[k].value!=='import'&&tokens[k].value!=='export'&&j-k<8)k--;}
      while(k>=0&&tokens[k].value!=='import'&&tokens[k].value!=='export'&&tokens[k].value!==';'&&tokens[k].value!=='}'&&j-k<64)k--;
      const left=tokens[k]?.value==='import'||tokens[k]?.value==='export';
      if(left)result.push({...tokens[j+1],type:'static'});
    }
  }
  return [...new Map(result.map(t=>[t.start,t])).values()].sort((a,b)=>a.start-b.start);
}
