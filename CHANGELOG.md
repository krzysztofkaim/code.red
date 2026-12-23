# Changelog

Before 1.0, a minor version may change the authoring format or the output; every such change is listed here.

## 0.6.2 (2026-12-23)

- The WGSL optimizer is that of wgslim 0.2.0: names use the letters WGSL uses most, a local may be called like a
  global its function does not mention, redundant parentheses go, and `vec2f(1., 0.)` becomes `vec2f(1, 0)`. The
  benchmark's 191 shaders come to 101,198 bytes of gzip instead of 102,282. Names that only look like WGSL's own (`r2`,
  `textureNoise`) are noticed as missing.
- `wgslMembers: "short"` shortens struct members too, for shaders whose buffers are laid out by hand.
  `optimizeWGSL` takes it as `members`.
- Fixed: a quote or a backquote in a regular expression (`/['"]/`) stopped the build, an import inside `${…}` was
  refused, and a private method `#import()` was taken for an import. Modules are now read by a tokenizer.
- Fixed: `t('…')` in a comment or a string asked for a translation, and a text such as `constructor` was taken as
  translated.
- Fixed: `<script>`, `<style>`, `<textarea>` and `<title>` in a template were read as markup, and an action whose
  name holds `$` was reported missing.
- Fixed: two builds of one project at once wrote into the same folder; a failed one left its folder behind.
- `preview` answers range requests, which Safari needs to play a film, knows more file types, passes on every
  `Set-Cookie`, and reads `_headers` again after another process has built.
- Translations no page uses any more are counted. String literals are decoded without evaluating them.
- Asset sizes are compressed several at a time, off the main thread: kaim.dev builds in 1.0 to 1.9 s instead of 2.3.
- A flag without its value, or a port that is not one, is an error.
- A page without shaders comes out as before: the benchmark page is identical, byte for byte, to what 0.6.1 builds.

## 0.6.1 (2026-12-18)

- The module scanner no longer loses the rest of a minified line after a regular expression that ends in an escaped
  slash (as in `/OPR\//`): imports after it on the same line are found again. Output is otherwise unchanged: the
  example and the benchmark page are identical, byte for byte, to what 0.6.0 builds.

## 0.6.0 (2026-12-16)

- `bundles` in a page's configuration merges modules that only one module imports into that module's file. Dynamic
  imports and worker URLs inside them keep files of their own, and importing a merged module from anywhere else
  stops the build. It applies to minified builds under Bun; otherwise every module stays a file.
- `wgslPreserve` keeps the names of chosen shader constants, for a page that edits its compiled shader.
  `optimizeWGSL` takes the same list as `preserveNames`.
- A page that uses neither comes out as before: the example and the benchmark page are identical, byte for byte,
  to what 0.5.0 made of them.

## 0.5.0 (2026-12-10)

First public version.

- The initial state is written into the HTML, and the generated module holds only what its page uses. On the
  benchmark page that is 955 bytes of JavaScript instead of 1,553.
- `r:text` refuses an element that contains other elements, whose content it would have replaced.
- The WGSL optimizer follows the language's scoping rules, shortens module-level names and removes unreachable
  structs, constants and variables as well as functions: 230,490 bytes on the benchmark's 191 shaders, 11% less
  than before. A shader it cannot read in full stops the build.
- `inlineStyles` puts a page's stylesheet inside its HTML and the stylesheet's hash into the policy of `_headers`.
- Every build reports what each page's first paint waits for, against the 14,600 bytes of a first round trip.
- `colorScheme` in a page's configuration.
