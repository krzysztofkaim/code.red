# code.red

A static-first web compiler with one goal: everything the first paint needs arrives in the first round trip. A page
is written as HTML with named bindings; what ships is finished HTML, one small module that writes straight to
the DOM, and nothing to hydrate.

[![CI](https://img.shields.io/github/actions/workflow/status/krzysztofkaim/code.red/ci.yml?branch=main&logo=github&label=CI)](https://github.com/krzysztofkaim/code.red/actions/workflows/ci.yml)
[![No dependencies](https://img.shields.io/badge/dependencies-0-2ea44f)](package.json)
[![MIT license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[![Bun ≥ 1.3](https://img.shields.io/badge/Bun_%E2%89%A5_1.3-24292f?logo=bun&logoColor=fbf0df)](https://bun.sh)
[![Node.js ≥ 22](https://img.shields.io/badge/Node.js_%E2%89%A5_22-24292f?logo=nodedotjs&logoColor=5fa04e)](https://nodejs.org)
[![JavaScript modules](https://img.shields.io/badge/ES_modules-24292f?logo=javascript&logoColor=f7df1e)](docs/techniques.md#3-modules-stay-modules-and-load-in-tiers)
[![WebGPU](https://img.shields.io/badge/WebGPU-24292f?logo=webgpu&logoColor=4c9be8)](docs/techniques.md#5-shaders-are-code-so-they-are-compiled-too)

code.red is the compiler behind [kaim.dev](https://kaim.dev), a bilingual site around a WebGPU world. It is
published to be read: about 2,200 lines, each technique small enough to follow from source to output. It is
not on npm and is not offered as a framework to build your product on; [Astro](https://astro.build) is the
better choice for that. [Why it exists](#why-it-exists) says what it does differently.

![The example: a sea drawn by WebGPU, with buttons to pause it and to change the number of waves](docs/tide.jpg)

## What it does

You write this:

```html
<button type="button" r:click="togglePause" r:pressed="paused" r:text="pauseLabel">Pause</button>
<output r:text="waves">4</output>
```

The page contains this, already in its initial state:

```html
<button type="button" data-cr data-cr-action="togglePause" aria-pressed="false">Pause</button>
<output data-cr>4</output>
```

And the generated module updates it like this:

```js
switch (key) {
  case "paused": nodes[0].setAttribute('aria-pressed', !!value); break;
  case "pauseLabel": nodes[0].textContent = value; break;
  case "waves": nodes[1].textContent = value; break;
}
```

No virtual DOM compares anything and no signal graph runs: which node a value reaches is known when the page
is built.

## Try it

Needs [Bun](https://bun.sh) 1.3 or newer. There is nothing to install.

```sh
git clone https://github.com/krzysztofkaim/code.red.git
cd code.red
bun run dev
```

Then open <http://localhost:4322>. The page is [examples/tide](examples/tide): two languages, a shader made of
two files, a module fetched only when asked for, styles inside the HTML, and a Content Security Policy without
`'unsafe-inline'`.

## The goal

A server sends about 14,600 bytes, then waits for the browser's answer before it sends more. What fits in that
first portion arrives in one round trip; what does not costs another. So the HTML and its stylesheet together
should fit, and every build says whether they do:

```text
/: 6 bindings, 4 actions, 1 shaders, first paint 1249 B in 1 request
```

The stylesheet can travel inside the HTML or as a file of its own. For the 10 KB home page of kaim.dev, the first
frame could be drawn after:

| Round trip | Linked | Linked, with Early Hints | Inlined |
| ---: | ---: | ---: | ---: |
| 20 ms | 78 ms | 54 ms | 52 ms |
| 100 ms | 237 ms | 206 ms | 131 ms |

Inlining is faster on a slow connection, and it has two costs: the styles are sent again with every page of a
visit, and the security policy has to carry their hash. kaim.dev links its stylesheet, because Cloudflare
announces it before the page is ready and that leaves 2 ms to gain for a visitor near one of its data centres.
[The whole reasoning](docs/techniques.md#the-goal-a-first-paint-in-one-round-trip) has the measurements, the method
and the case for the other choice.

## What it costs the visitor

The same page of controls, built six ways: HTML plus all the JavaScript it needs to work, each response
compressed on its own.

| | JavaScript | HTML + JS, gzip | HTML + JS, Brotli | Requests | Inline scripts |
| --- | ---: | ---: | ---: | ---: | ---: |
| Astro 7.5.0, script written by hand | 470 B | 606 B | 426 B | 1 | 1 |
| **code.red** | **955 B** | **1,187 B** | **925 B** | **3** | **0** |
| Astro + Preact 11.3.0 | 22,521 B | 10,382 B | 9,248 B | 5 | 2 |
| Astro + Svelte 5.60.2 | 40,415 B | 16,810 B | 15,010 B | 4 | 2 |
| Astro + Solid 2.0.5 | 78,565 B | 30,623 B | 27,658 B | 4 | 3 |
| Astro + React 19.3.1 | 226,527 B | 71,955 B | 62,049 B | 4 | 2 |

Read it fairly:

- **Writing the script by hand is still smaller.** The difference is the price of named state, checked when the
  page is built.
- **A framework's runtime is paid once.** It matters on a page of five controls and fades in a large
  application, which code.red cannot build at all.
- This table is transfer size, not speed.

Run it yourself: [bench/page](bench/page/measure.mjs).

## The techniques

Each is compared with what the usual tools do, with the reason for it and its cost, in
[docs/techniques.md](docs/techniques.md).

| Technique | Usual approach | What code.red does | What it costs |
| --- | --- | --- | --- |
| [Bindings](docs/techniques.md#1-bindings-become-direct-dom-writes) | Virtual DOM or signals at run time | A `switch` of direct DOM writes | No lists, no conditional markup beyond `hidden` |
| [Initial state](docs/techniques.md#2-the-html-is-the-first-render) | Rendered, then hydrated | Written into the HTML; nothing runs over it again | The state has to be known at build |
| [Modules](docs/techniques.md#3-modules-stay-modules-and-load-in-tiers) | Bundled into chunks | Kept apart unless told to merge, fetched at once, soon, or on request | More requests, and small files compress worse |
| [Early Hints](docs/techniques.md#4-early-hints-come-from-the-module-graph) | Written by hand | `Link` headers generated from the module graph | Only useful on a host that reads `_headers` |
| [Shaders](docs/techniques.md#5-shaders-are-code-so-they-are-compiled-too) | Shipped as text | Dead code removed, the rest written short, loaded lazily | Complete WGSL only, no preprocessor |
| [Translations](docs/techniques.md#6-translations-are-checked-and-leave-no-runtime) | A runtime and message keys | One page per language; a missing text stops the build | Changed text needs a new translation |
| [Facts](docs/techniques.md#7-a-number-is-written-once) | Repeated in every text | `{{name}}` from one file, formatted per language | None worth naming |
| [Builds](docs/techniques.md#8-the-same-source-gives-the-same-bytes) | Usually reproducible | Two builds compared by SHA-256 in CI | Minified output depends on the version of Bun |
| [Security](docs/techniques.md#9-a-security-policy-without-exceptions) | CSP with hashes or nonces | `script-src 'self'` and nothing else; a hash only for inlined styles | The page's script is a request of its own |

## Why it exists

kaim.dev needed three things at once: a first paint within the first round trip, some 440 KB of later code that
must not delay it, and two languages that cannot drift apart. Each is possible with existing tools. Together they meant
working around a framework's runtime, its bundler and its translation library, so the parts that mattered were
written directly.

Built with this version, what its first paint waits for is 10.0 KB in English and 10.3 KB in Polish (Brotli), of
the 14.6 KB that fit. With the scripts that make it respond, the first screen is 18.8 and 19.2 KB (gzip), without
fonts and images. A release stops at 19.3 KB. That limit is a ratchet, not a law of the network;
[where it comes from](docs/techniques.md#where-193-kb-comes-from) is explained too.

## Limits

- State is a flat set of named values. There are no loops, no components with state and no client-side router.
- Every page has exactly one `<client>` module. There is no TypeScript and no import from npm.
- HTML is parsed strictly: attribute values are quoted and every element is closed.
- Asset paths start at `/assets/`, so a site lives at the root of its domain.
- Under Node everything works except JavaScript and CSS minification, which uses Bun.

The whole authoring format is in [docs/reference.md](docs/reference.md).

## Repository

| | |
| --- | --- |
| [src](src) | The compiler: start with [compiler.mjs](src/compiler.mjs) |
| [examples/tide](examples/tide) | A complete small site |
| [docs/techniques.md](docs/techniques.md) | Each technique, compared and justified |
| [docs/reference.md](docs/reference.md) | Directives, configuration, command line |
| [bench](bench) | The three benchmarks, to be run again |

The WGSL optimizer is also a package of its own, with tests against real GPU compilers:
[wgslim](https://github.com/krzysztofkaim/wgslim).

## License

[MIT](LICENSE)
