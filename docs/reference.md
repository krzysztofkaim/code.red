# Reference

How a project is laid out, what a page may contain and what the command line does.
[examples/tide](../examples/tide) uses nearly all of it.

## Project

```text
src/pages/          one .codered file per page; index.codered is /, work/index.codered is /work/
src/i18n/<lang>.json    translations
src/i18n/slots.json     room for text, by selector
src/facts.json      values for {{name}}
public/             copied as it is: _headers, favicon.svg, robots.txt
dist/               the site (generated)
.code-red/          reports (generated)
```

Other folders under `src` are named as you like. Files are referred to by relative paths and have to be inside
`src`. Every page links `/favicon.svg`, so put one in `public`.

## A page

```html
<config>
{
  "title": "Tide",
  "description": "A small sea drawn by WebGPU.",
  "state": { "paused": false, "pauseLabel": "Pause" }
}
</config>

<style src="../styles/tide.css" />
<client src="../client/tide.js" />
<shader name="sea" src="../shaders/shared.wgsl ../shaders/sea.wgsl" />

<template>
  <red-include src="../components/header.codered" />
  <canvas r:gpu="sea"></canvas>
  <button type="button" r:click="togglePause" r:pressed="paused" r:text="pauseLabel">Pause</button>
</template>
```

| Block | |
| --- | --- |
| `<config>` | JSON, required |
| `<style src />` | Any number; joined and minified into one stylesheet |
| `<client src />` | Exactly one: the page's module |
| `<shader name src />` | Any number; several files in `src` are joined in order |
| `<template>` | The content of `<body>`, required |
| `<red-include src />` | Inside a template: replaced by the `<template>` of another file |

### Configuration

| Key | |
| --- | --- |
| `title` | Required |
| `description`, `themeColor`, `colorScheme` | Their `<meta>` tags; `colorScheme` is `dark` unless set |
| `state` | Initial values by name |
| `lang` | Language of the page, `en` unless set |
| `langs` | Languages to build, for example `["en", "pl"]`; the first is the original, others go under `/pl/` |
| `inlineStyles` | `true` puts the stylesheet inside the HTML and its hash into the policy of `_headers`. URLs in it must start with `/` |
| `late` | Modules never fetched ahead, by file name without extension |
| `output` | A file name such as `404.html`, in place of a route |
| `bundles` | Modules merged into the one that imports them, [see below](#merged-modules) |
| `wgslPreserve` | Shader constants that keep their names, by shader: `{ "sea": ["WAVES"] }` |
| `wgslMembers` | `"short"` shortens the names of struct members too. Only for shaders whose buffers are laid out by hand: nothing can look a member up by name afterwards |
| `wgslSource` | `true` also writes the shaders as authored to `/wgsl.json` |

### Directives

| | |
| --- | --- |
| `r:text="name"` | The element's text. It may contain nothing but text |
| `r:show="name"` | Sets `hidden` when the value is false |
| `r:pressed="name"` | `aria-pressed` |
| `r:expanded="name"` | `aria-expanded` |
| `r:click="action"` | Calls the action with the event and the element |
| `r:ref="name"` | Hands the element to the page's module |
| `r:gpu="shader"` | The same for a `<canvas>`, under the shader's name |

A directive names a value; it is not an expression.

## The page's module

It exports `setup` and returns the actions:

```js
export function setup({ get, set, refs, gpuNodes, shaders }) {
  return {
    togglePause() {
      set('paused', !get('paused'));
      set('pauseLabel', get('paused') ? 'Play' : 'Pause');
    }
  };
}
```

| | |
| --- | --- |
| `get(name)`, `set(name, value)` | The page's state. Setting a name that is not in it throws |
| `refs` | Elements with `r:ref` |
| `gpuNodes` | Canvases with `r:gpu` |
| `shaders` | By name, a function returning a promise of the WGSL |

Modules may use static imports, `import('./x.js')` and `new URL('./x.js', import.meta.url)`, always with a
literal relative path.

### Merged modules

A module split into several files for the reader's sake can still travel as one:

```json
"bundles": { "../client/sea.js": ["./waves.js", "./foam.js"] }
```

- The module is named relative to the page, its parts relative to the module.
- Each part is a file beside the module, which imports it statically. Nothing else may import it; the build stops
  if something does.
- A part cannot have a version of its own for another language, such as `waves-pl.js`.
- Dynamic imports and worker URLs inside the parts still lead to files of their own.
- Only minified builds merge. With `--no-minify`, or under Node, the files stay apart.

## Languages

`src/i18n/pl.json` maps the inner HTML of an element, as written, to its translation:

```json
{
  "Pause": "Pauza",
  "Read the <a href=\"/spec/\">specification</a>.": "Przeczytaj <a href=\"/spec/\">specyfikację</a>."
}
```

- `aria-label`, `title`, `alt`, `placeholder` and `data-hint` are translated too, as are the page's title,
  description and text in its state.
- `translate="no"` leaves an element alone; so do `<code>`, `<kbd>` and `<svg>`.
- In modules, `t('Play')` is replaced while building. `t('Open|menu')` tells two equal words apart.
- `chatter-pl.js` beside `chatter.js` takes its place in the Polish build.
- Links between pages are pointed at the same language.
- Missing texts are written to `.code-red/i18n-missing-pl.json`.
- Translations nothing asks for any more are counted after the build and listed in its report (`i18n.unused`).

`t('…')` is found by its spelling, in code only: not in comments, strings or as a method (`x.t('…')`).

## Command line

```sh
bun bin/code-red.mjs build --project examples/tide
```

| | |
| --- | --- |
| `build` | Writes `dist` and `.code-red/build-report.json` |
| `dev` | Builds, serves and rebuilds on change |
| `preview` | Serves the last build as production would, with `_headers` applied and range requests answered |
| `analyze` | Builds and prints what the compiler did |
| `perf-check --report file.json` | Compares a measured report with a budget (`--budget file.json`) |

| Option | |
| --- | --- |
| `--project` | Folder of the project; the current one unless given |
| `--port` | 4322 unless given |
| `--open` | Opens the browser |
| `--no-minify` | Leaves JavaScript and CSS readable |

`dev` and `preview` also run a Cloudflare Worker described by the project's `wrangler.jsonc`, if there is one.

`build` prints, for each page, the bytes its first paint waits for (HTML and stylesheet, Brotli) and in how many
requests, and says so when they are more than the 14,600 of a first round trip.

The build report holds the module graph, what each shader lost, and the size of every asset: raw, gzip and
Brotli.

## From code

```js
import { compileProject } from './src/compiler.mjs';

const report = await compileProject('examples/tide');
```
