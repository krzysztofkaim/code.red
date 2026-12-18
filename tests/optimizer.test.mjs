import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseHtmlAst } from '../src/html-ast.mjs';
import { optimizeWGSL, analyzeWGSL } from '../src/wgsl-opt.mjs';
import { resolve } from '../src/wgsl/resolver.mjs';
import { scanModuleImports } from '../src/js-graph.mjs';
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
 * builtin and operator as written, types and literals in one spelling.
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
  assert.deepEqual(meaning(optimized.code),meaning(source));
  assert.equal(analyzeWGSL(optimized.code).functions,7);
  const nested=optimizeWGSL('/* outer /* inner fn fake() {} */ */ @compute @workgroup_size(1) fn main(){}');
  assert.deepEqual(nested.metrics.entrypoints,['main']);
  assert.doesNotMatch(nested.code,/fake/);
});

test('WGSL minification keeps what only looks like a comment, a local or a name', () => {
  const body=code=>optimizeWGSL(`@compute @workgroup_size(1) fn main() { ${code} }`).code.slice('@compute@workgroup_size(1)fn main(){'.length,-1);
  // dividing by what a pointer points at must not open a comment
  assert.equal(body('var value = 2.0; let pointer = &value; let half = 1.0 / *pointer;'),'var a=2.;let b=&a;let c=1./ *b;');
  // every argument of an attribute is a word of the language, not the parameter of the same name
  assert.match(optimizeWGSL('@fragment fn main(@location(0) @interpolate(perspective, sample) sample: f32, @builtin(position) position: vec4f) { _ = sample * position.x; }').code,
    /@interpolate\(perspective,sample\)a:f32,@builtin\(position\)b:vec4f\)\{_=a\*b\.x;\}/);
  // a local called like a type or an address space leaves the others what they mean
  assert.equal(body('{ let f32 = 1; _ = f32; } var value: f32 = 2.0; _ = value;'),'{let b=1;_=b;}var a:f32=2.;_=a;');
  assert.equal(body('var value = 1; { let function = 2; _ = function; } let pointer: ptr<function, i32> = &value; _ = *pointer;'),
    'var a=1;{let c=2;_=c;}let b:ptr<function,i32> =&a;_=*b;');
  // what a name refers to follows WGSL's scopes: the initializer still sees the outer one
  assert.equal(body('let x = 1; { let x = x + 1; _ = x; } _ = x;'),'let a=1;{let b=a+1;_=b;}_=a;');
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
