# Changelog

Before 1.0, a minor version may change the authoring format or the output; every such change is listed here.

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
