import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseHtmlAst } from '../src/html-ast.mjs';
import { optimizeWGSL, analyzeWGSL } from '../src/wgsl-opt.mjs';
import { resolve } from '../src/wgsl/resolver.mjs';
import { dropParentheses, shortenComponents } from '../src/wgsl/expressions.mjs';
import { scanModuleImports } from '../src/js-graph.mjs';
import { translateCalls, unusedEntries } from '../src/i18n.mjs';
import { validatePerformanceReport } from '../src/performance.mjs';
import { compileTemplate } from '../src/compiler.mjs';

test('HTML source AST handles quoted >, SVG nesting, comments and exact directive edits', () => {
  const html='<section title="a > b"><!-- <not-a-node> --><svg><path d="M10 20"/></svg><button r:text="label" r:click="go">fallback</button></section>';
  const ast=parseHtmlAst(html);
  assert.deepEqual(ast.elements.map(n=>n.name),['section','svg','path','button']);
  const compiled=compileTemplate(html,{label:'hello'});
  assert.match(compiled.html,/title="a > b"/);
  assert.match(compiled.html,/<!-- <not-a-node> -->/);
  assert.doesNotMatch(compiled.html,/r:click|r:text/);
  assert.equal(compiled.analysis.totalElements,4);
  assert.equal(compiled.analysis.staticElements,3);
  assert.deepEqual(compiled.analysis.stateConsumers.label,[0]);
});

test('AST rejects invalid HTML and ambiguous references instead of silently guessing', () => {
  assert.throws(()=>parseHtmlAst('<main><span></main>'),/Mismatched/);
  assert.throws(()=>parseHtmlAst('<main><span>'),/Unclosed/);
  assert.throws(()=>parseHtmlAst('<main title="oops>'),/Unterminated/);
  assert.throws(()=>compileTemplate('<div id="a"></div><p id="a"></p>'),/Duplicate HTML id/);
});

test('WGSL optimizer removes what no entry point reaches and keeps what JavaScript can see', () => {
  const source=`struct Data { time:f32, }; struct Unused { x:f32, }; const deadConst = 1.0;
    @group(0) @binding(0) var<uniform> data: Data; @group(0) @binding(1) var<uniform> unbound: Data;
    override quality: f32 = 1.0;
    fn deadHelper()->f32 { return deadConst; }
    fn alive()->f32 { return data.time; }
    @vertex fn vert(@builtin(vertex_index) idx:u32)->@builtin(position) vec4<f32> {return vec4<f32>(alive());}
    @fragment fn frag()->@location(0) vec4<f32> {return vec4<f32>(alive());}`;
  const result=optimizeWGSL(source);
  assert.deepEqual(result.metrics.eliminatedFunctions,['deadHelper']);
  assert.deepEqual(result.metrics.eliminatedDeclarations,['Unused','deadConst']);
  assert.doesNotMatch(result.code,/deadHelper|deadConst|Unused|alive|Data/);
  // a binding or an override stays even where no entry point uses it: a pipeline layout may name it
  assert.match(result.code,/@group\(0\)@binding\(0\)var<uniform>data:\w;@group\(0\)@binding\(1\)var<uniform>unbound:\w;override quality:f32=1\.;/);
  assert.match(result.code,/\{time:f32\}/);
  assert.deepEqual(result.metrics.entrypoints,['vert','frag']);
});

/**
 * What a module says, whatever its names: every reference as the number of the declaration it reaches, every member,
 * builtin and operator as written, types and literals in one spelling. (Which parentheses may go has its own tests.)
 */
function meaning(source) {
  const { tokens, items } = resolve(source), ids = new Map(), out = [];
  const declare = declaration => { const id = `#${ids.size}`; ids.set(declaration, id); for (const i of declaration.tokens) ids.set(i, id); };
  const walk = scope => { scope.declarations.forEach(declare); scope.children.forEach(walk); };
  for (const { declaration, scope } of items) { if (declaration) declare(declaration); if (scope) walk(scope); }
  const long = { f: 'f32', h: 'f16', i: 'i32', u: 'u32' };
  for (const { start, end } of items) for (let i = start; i < end; i++) {
    const { text, kind } = tokens[i], alias = /^(vec[234]|mat[234]x[234])([fhiu])$/.exec(text);
    if (ids.has(i)) out.push(ids.get(i));
    else if (alias) out.push(alias[1], '<', long[alias[2]], '>');
    else if (kind === 'number') out.push(`${parseFloat(text)}${/^0x/i.test(text) ? text : ''}${/[.e]/i.test(text) ? '.' : ''}${/[iufh]$/.exec(text) ?? ''}`);
    else if (text === '>>' && out.lastIndexOf('<') > out.lastIndexOf(';')) out.push('>', '>');
    else if (!(text === ',' && /^[)}]$/.test(tokens[i + 1]?.text ?? ''))) out.push(text);
  }
  return out;
}

test('WGSL minification changes how a real shader is spelt and nothing it says; comments cannot masquerade as functions', async () => {
  const source=await readFile(new URL('fixtures/nebula.wgsl',import.meta.url),'utf8');
  const optimized=optimizeWGSL(source,{deadCode:false});
  assert.ok(optimized.metrics.bytesAfter<optimized.metrics.bytesBefore);
  // parentheses that change nothing and the points of whole components, left out of the original too, are all that differs
  const plain=source.replace(/vec([234])<f32>/g,'vec$1f'), short=dropParentheses(resolve(plain).tokens);
  shortenComponents(short,new Set());
  const spelt=short.map(t=>t.kind==='number'&&/^\d+\.0$/.test(t.text)?{...t,text:t.text.slice(0,-1)}:t);
  shortenComponents(spelt,new Set());
  assert.deepEqual(meaning(optimized.code),meaning(spelt.map(t=>t.text).join(' ')));
  assert.equal(analyzeWGSL(optimized.code).functions,7);
  const nested=optimizeWGSL('/* outer /* inner fn fake() {} */ */ @compute @workgroup_size(1) fn main(){}');
  assert.deepEqual(nested.metrics.entrypoints,['main']);
  assert.doesNotMatch(nested.code,/fake/);
});

test('WGSL minification keeps what only looks like a comment, a local or a name', () => {
  const body=code=>optimizeWGSL(`@compute @workgroup_size(1) fn main() { ${code} }`).code.slice('@compute@workgroup_size(1)fn main(){'.length,-1);
  // dividing by what a pointer points at must not open a comment
  assert.equal(body('var value = 2.0; let pointer = &value; let half = 1.0 / *pointer;'),'var e=2.;let r=&e;let t=1./ *r;');
  // every argument of an attribute is a word of the language, not the parameter of the same name
  assert.match(optimizeWGSL('@fragment fn main(@location(0) @interpolate(perspective, sample) sample: f32, @builtin(position) position: vec4f) { _ = sample * position.x; }').code,
    /@interpolate\(perspective,sample\)e:f32,@builtin\(position\)r:vec4f\)\{_=e\*r\.x;\}/);
  // a local called like a type or an address space leaves the others what they mean
  assert.equal(body('{ let f32 = 1; _ = f32; } var value: f32 = 2.0; _ = value;'),'{let r=1;_=r;}var e:f32=2.;_=e;');
  assert.equal(body('var value = 1; { let function = 2; _ = function; } let pointer: ptr<function, i32> = &value; _ = *pointer;'),
    'var e=1;{let t=2;_=t;}let r:ptr<function,i32> =&e;_=*r;');
  // what a name refers to follows WGSL's scopes: the initializer still sees the outer one
  assert.equal(body('let x = 1; { let x = x + 1; _ = x; } _ = x;'),'let e=1;{let r=e+1;_=r;}_=e;');
});

test('a shader the optimizer cannot read in full stops the build instead of being guessed at', () => {
  assert.throws(()=>optimizeWGSL('fn helper() {}'),/no @vertex, @fragment or @compute/);
  assert.throws(()=>optimizeWGSL('@compute @workgroup_size(1) fn main() { _ = missing; }'),/does not declare: missing/);
  assert.throws(()=>optimizeWGSL('@compute @workgroup_size(1) fn main() {\n  #ifdef X\n}'),/2:3: unexpected character "#"/);
});

test('module graph scanner does not rewrite strings, comments or template literal content', () => {
  const source=`// import './fake.js'\nconst s = "import './also-fake.js'";\nconst t = \`foo \${2+3}\`;\nimport {x} from './dependency.js';\nconst v = import('./dynamic.js');\nexport {x} from './exported.js';`;
  assert.deepEqual(scanModuleImports(source).map(x=>x.value),['./dependency.js','./dynamic.js','./exported.js']);
  assert.throws(()=>scanModuleImports("const dep = import(variable);"),/static-string/);
});

test('performance contracts fail on bad measurements and remain unverified without GPU timings', () => {
  const report={durationMs:5010,submittedFPS:120.2,frameP95Ms:8.7,gpuPassMs:2.4,nativeDPR:true};
  assert.equal(validatePerformanceReport(report).status,'pass');
  assert.equal(validatePerformanceReport({...report,submittedFPS:60}).status,'fail');
  assert.equal(validatePerformanceReport({...report,gpuPassMs:null}).status,'unverified');
  assert.equal(validatePerformanceReport({...report,nativeDPR:false}).status,'fail');
});

test('WGSL minifier writes the predeclared type aliases, never shadowed ones, and keeps nested generics closed', () => {
  const out = optimizeWGSL('@fragment fn f(@location(0) a: vec3<f32>) -> @location(0) vec4<f32> { var m: mat4x4<f32>; var q: array<vec4<u32>, 2>; let k = vec2<i32>(1, 2); return vec4<f32>(a, f32(k.x)); }').code;
  assert.match(out, /:vec3f\)->@location\(0\)vec4f\{var \w:mat4x4f;var \w:array<vec4u,2>;let (\w)=vec2i\(1,2\);return vec4f\(\w,f32\(\1\.x\)\);\}/);
  assert.match(optimizeWGSL('@compute @workgroup_size(1) fn f() { let q = array<vec4<u32>>(vec4<u32>()); _ = q; }').code, /array<vec4u>\(vec4u\(\)\)/);
  const own = optimizeWGSL('struct vec3f { x: f32 }\n@fragment fn f() -> @location(0) vec4<f32> { let a: vec3<f32> = vec3<f32>(0.0); let b = vec3f(1.0); return vec4<f32>(a, b.x); }').code;
  assert.match(own, /vec3<f32>/);
  assert.match(own, /vec4f/);
});

test('WGSL minifier shortens names inside the module: never members, attributes, entry points or bindings', () => {
  const src = 'struct V { @builtin(position) clip: vec4<f32>, @location(0) color: vec3<f32> };\nconst scale = 2.0;\n@group(0) @binding(0) var<uniform> gain: f32;\nfn helper(value: f32) -> f32 { let doubled = value * scale * gain; return doubled; }\n@fragment fn main(input: V, @builtin(sample_index) index: u32) -> @location(0) vec4<f32> { let color = input.color * helper(input.clip.x); let length = 0.50; return vec4<f32>(color, length); }';
  const out = optimizeWGSL(src).code;
  assert.match(out, /struct \w\{@builtin\(position\)clip:vec4f,@location\(0\)color:vec3f\}/);
  assert.match(out, /@fragment fn main\(\w:\w,@builtin\(sample_index\)\w:u32\)->@location\(0\)vec4f/);
  assert.match(out, /var<uniform>gain:f32/);
  assert.doesNotMatch(out, /helper|scale|doubled|value|input|length/);
});

test('preserveNames keeps the chosen constants readable and shortens the rest', () => {
  const source = 'const WAVES = 4; const FOAM = 2; @fragment fn fs() -> @location(0) vec4f { return vec4f(f32(WAVES * WAVES * FOAM * FOAM)); }';
  const plain = optimizeWGSL(source).code, kept = optimizeWGSL(source, { preserveNames: ['WAVES'] }).code;
  assert.doesNotMatch(plain, /WAVES|FOAM/);
  assert.match(kept, /const WAVES=4/);
  assert.doesNotMatch(kept, /FOAM/);
});

test('a trailing escaped slash in a regexp does not hide the rest of a minified bundle', () => {
  const code = String.raw`const webkit=!/Chrome\/|OPR\//.test(ua);import("./gpu.js"); // import("./ignored.js")`;
  assert.deepEqual(scanModuleImports(code).map(x => x.value), ['./gpu.js']);
});

/** The body of a function as the optimizer spells it, with one-letter names of its own (WGSL need not know them). */
const spelt = code => {
  const names = [...new Set(code.match(/(?<![\w.])[a-h](?![\w(])/g))], own = `fn f(x:i32)->i32{return x;}fn g(x:bool,y:bool){}`;
  const out = optimizeWGSL(`${own}@group(0)@binding(0)var<private>v:array<i32,4>;${names.map(n => `@group(0)@binding(1)var<private>${n}:i32;`).join('')}@group(0)@binding(2)var<private>x:i32;@fragment fn main(){${code}}`, { preserveNames: ['f', 'g'] }).code;
  return out.slice(out.indexOf('fn main(){') + 10, -1);
};

test('parentheses go where the expression stays the same tree, and stay where it would not or where WGSL asks for them', () => {
  for (const [from, to] of Object.entries({
    'if (a < b) { x = (a); }': 'if a<b{x=a;}', 'x = ((a * b)) + (c / d);': 'x=a*b+c/d;', 'x = (a + b) - c;': 'x=a+b-c;',
    'x = (a < b) && (c > d);': 'x=a<b&&c>d;', 'x = f((a)) + v[(a + 1)];': 'x=f(a)+v[a+1];', 'x = (f(a)).y;': 'x=f(a).y;', 'x = a - (-b);': 'x=a- -b;' })) assert.equal(spelt(from), to);
  for (const code of ['x=(a+b)*c;', 'x=a-(b-c);', 'x=a/(b*c);', 'x=-(a*b);', 'x=(a&&b)||c;', 'x=(a&b)==c;', 'x=a<<(b+c);', 'x=(a==b)==c;', 'x=(-a).x;', 'x=(a*b)[0];', '(*a).x=1;', 'g((a<b),(c>(d)));']) assert.equal(spelt(code), code);
});

test('whole components of float vectors need no point; -0. and numbers on their own keep it', () => {
  for (const [from, to] of Object.entries({
    'x = vec4<f32>(1.0, -2.0, 0.5, 3f);': 'x=vec4f(1,-2,.5,3);', 'x = vec2f(-0.0, 0.0);': 'x=vec2f(-0.,0);', 'x = vec2f(1.0 / 2.0, f(1.0));': 'x=vec2f(1./2.,f(1.));',
    'x = vec2(1.0, 2.0);': 'x=vec2(1.,2.);', 'x = vec2f(16777217.0);': 'x=vec2f(16777217.);' })) assert.equal(spelt(from), to);
});

test('a local may be called like a global its function does not mention, never like one it does', () => {
  const out = optimizeWGSL('const K = 2; fn twice(x: i32) -> i32 { return x * K; } fn same(x: i32) -> i32 { return x; } @fragment fn main() { let y = K + K + K; _ = twice(y) + same(y); }').code;
  assert.equal(out, 'const r=2;fn t(e:i32)->i32{return e*r;}fn a(e:i32)->i32{return e;}@fragment fn main(){let e=r+r+r;_=t(e)+a(e);}');
});

test('names that only look like WGSL\'s own are noticed as missing', () => {
  for (const use of ['r2', 'rg8', 'textureNoise(1)', 'atomicThing()', 'read(1)']) assert.throws(() => optimizeWGSL(`@fragment fn main() { _ = ${use}; }`), /does not declare/);
});

test('struct members are shortened only when asked, never a swizzle or a member of a builtin result', () => {
  const source = `struct Frame { time: f32, x: f32, exp: f32, size: vec2f }
    @group(0) @binding(0) var<uniform> frame: Frame;
    @fragment fn main() { _ = frame.time + frame.x + frexp(frame.exp).fract + frame.size.x; }`;
  assert.match(optimizeWGSL(source).code, /time:f32.*size:vec2f.*frame\.time/);
  assert.match(optimizeWGSL(source, { members: true }).code, /\{e:f32,x:f32,exp:f32,r:vec2f\}.*_=frame\.e\+frame\.x\+frexp\(frame\.exp\)\.fract\+frame\.r\.x;/);
});

test('module scanner tells regular expressions, divisions and nested templates apart', () => {
  const found = code => scanModuleImports(code).map(x => `${x.type} ${x.value}`);
  for (const before of [`const a = /['"]/;`, `s.replace(/'/g, '');`, 'const a = /`/g;', 'if (a) /"/.test(b);', 'const a = (b) / 2, q = "/";', 'i++ / 2; const q = "/";', 'const a = {} / 1, q = "/";',
    'const a = `${b ? `<i>${c}\'</i>` : ""}`;', "const a = `${s.replace(/}/g, '')}`;", 'class A { #import() {} }', "const a = { from: './no.js' }; x.import('./no.js');", '/* import("./no.js") */ // import("./no.js")\n'])
    assert.deepEqual(found(`${before} import('./x.js')`), ['dynamic ./x.js'], before);
  assert.deepEqual(found("const a = `${await import('./y.js')}`; import './x.js'"), ['dynamic ./y.js', 'static ./x.js']);
  assert.deepEqual(found("import a, { b } from './x.js'; export * as z from './z.js'; new Worker(new URL('./w.js', import.meta.url))"), ['static ./x.js', 'static ./z.js', 'url ./w.js']);
  for (const broken of ['const a = "b', 'const a = `b', 'const a = `${b', '/* a']) assert.throws(() => scanModuleImports(broken), /Unterminated/);
});

test('only calls of t are translated, and what a dictionary no longer needs is known', () => {
  const dictionary = { Yes: 'Tak', No: 'Nie', Old: 'Stare' };
  const { code, missing } = translateCalls("// t('comment')\nconst a = \"t('string')\", b = t('Yes'), c = `<b>${t(\"No\")}</b>`, d = x.t('Yes'), e = t('constructor');", dictionary);
  assert.equal(code, "// t('comment')\nconst a = \"t('string')\", b = t(\"Tak\"), c = `<b>${t(\"Nie\")}</b>`, d = x.t('Yes'), e = t('constructor');");
  assert.deepEqual(missing, ['constructor']);
  assert.deepEqual(unusedEntries(dictionary), ['Old']);
});

test('the content of script, style and textarea is text', () => {
  const { elements } = parseHtmlAst('<div><script>if (a < b) "</p>"</script><style>a>b{content:"<b>"}</style><textarea><i></textarea><b></b></div>');
  assert.deepEqual(elements.map(n => n.name), ['div', 'script', 'style', 'textarea', 'b']);
});
