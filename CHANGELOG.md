# Changelog

Before 1.0, a minor version may change the authoring format or the output; every such change is listed here.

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
