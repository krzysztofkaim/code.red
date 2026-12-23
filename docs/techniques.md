# Techniques

What code.red does to make a page small and quick to start, how widely used tools solve the same problem, and
why this one does it its own way. Every section ends with the cost, because each choice has one.

Figures come from the benchmarks in [bench](../bench) or from builds of [kaim.dev](https://kaim.dev), the
site code.red was written for. Versions are those of December 2026.

[The goal: a first paint in one round trip](#the-goal-a-first-paint-in-one-round-trip) comes first, since most of what
follows serves it.

1. [Bindings become direct DOM writes](#1-bindings-become-direct-dom-writes)
2. [The HTML is the first render](#2-the-html-is-the-first-render)
3. [Modules stay modules, and load in tiers](#3-modules-stay-modules-and-load-in-tiers)
4. [Early Hints come from the module graph](#4-early-hints-come-from-the-module-graph)
5. [Shaders are code, so they are compiled too](#5-shaders-are-code-so-they-are-compiled-too)
6. [Translations are checked, and leave no runtime](#6-translations-are-checked-and-leave-no-runtime)
7. [A number is written once](#7-a-number-is-written-once)
8. [The same source gives the same bytes](#8-the-same-source-gives-the-same-bytes)
9. [A security policy without exceptions](#9-a-security-policy-without-exceptions)
10. [What was not measured is not a pass](#10-what-was-not-measured-is-not-a-pass)

## The goal: a first paint in one round trip

A server does not send a page all at once. It sends a first portion, waits for the browser to confirm it, then
sends twice as much, and so on ([slow start](https://www.rfc-editor.org/rfc/rfc6928)). The usual first portion is
10 segments of 1,460 bytes: **14,600 bytes**, response headers included. Whatever fits in it arrives one
round trip after it was asked for. The next byte costs another round trip, and so does every file the browser
only learns about from the first.

So code.red aims at one thing: **all that the first paint waits for fits in the first portion.** That is the HTML
and its stylesheet. Scripts are modules, which never hold up a paint, and fonts replace the fallback when they
arrive. Every build prints where each page stands, in Brotli at the level a CDN would use on the fly:

```text
/: 6 bindings, 4 actions, 1 shaders, first paint 1249 B in 1 request
```

A page over the limit is named, with the limit beside it. The TLS record, at most 16 KB, is sometimes quoted as
the size to aim for. It is not used here: the server decides how to cut records, and HTTP/3 has none.

### Two ways to deliver the stylesheet

`"inlineStyles": true` puts it inside the HTML. Otherwise it is a file of its own, announced in a `Link` header. For
the home page of kaim.dev, 10.0 KB either way, this is when the first frame could be drawn, in milliseconds after
the request:

| Round trip | Linked | Linked, with Early Hints | Inlined |
| ---: | ---: | ---: | ---: |
| 20 ms | 78 | 54 | 52 |
| 50 ms | 137 | 107 | 85 |
| 100 ms | 237 | 206 | 131 |
| 200 ms | 436 | 407 | 236 |

Medians of 9 loads in a Chromium browser on an M4 Pro, over a modelled connection: 10 Mbit/s, no loss, a server
that needs 20 ms for the page. The delivery is simulated, the browser is real, and the time to open the
connection, equal for all three, is left out. Run it with [bench/first-paint](../bench/first-paint/serve.mjs).

Inlining saves the round trip in which the browser asks for the stylesheet. With Early Hints the browser asks
while the server is still preparing the page, so the preparation time comes off that saving. Once the round trip
is as short as the preparation, nothing is left to save: 54 against 52 ms.

### What inlining costs

**The stylesheet is sent again with every page.** Linked, it is fetched once and then read from the browser's
cache. On kaim.dev the home page has 6.0 KB of styles and the other pages share 4.2 KB:

| A visit | Linked | Inlined |
| --- | ---: | ---: |
| Home page | 6.0 KB | 6.0 KB |
| Home page and two more | 10.2 KB | 14.3 KB |
| Home page and five more | 10.2 KB | 26.8 KB |
| Home page again, next week | 0 | 6.0 KB |

**The security policy has to name it.** An inline `<style>` is blocked by `style-src 'self'`. The compiler adds
the SHA-256 of each inlined stylesheet to the policy in `_headers`, never `'unsafe-inline'`, so a style someone
manages to inject stays blocked. But the policy now changes with every change of a style, and wherever else it is
written it has to change in the same release.

### Why kaim.dev links its stylesheet

It is the exception, and the reason is its host. Cloudflare keeps the `Link` headers of a page and sends them
ahead as a `103`. In twelve requests on 10 December 2026, made from Poland, the `103` came a median 20 ms before
the page, and the connection took a median 20 ms to open, which is about one round trip. That is the first row
of the table: inlining would save about 2 ms there. In exchange, every further page would carry its styles again,
and the policy, which on that site is written in two places (the static files and the Worker's answers), would
need the hashes in both.

A visitor far from any edge is in one of the lower rows and does wait longer, and Cloudflare does not promise a
`103` for every request. For a site whose visitors mostly arrive over slow connections and read one page, or whose
host sends no Early Hints, inlining is the right choice. The example in this repository does it.

### Where 19.3 KB comes from

kaim.dev also holds its first screen, scripts included, to 19.3 KB of gzip. That number is not a property of the
network, and it was not calculated. It is a ratchet: the first limit was 24 KB, it was tightened once the
site had become smaller, and since then it has been raised in small steps, each a decision written into that
site's changelog (17.5, 18.5, 19, 19.1, 19.2, 19.3). Its use is that the first
screen cannot grow unnoticed.

What can be calculated is whether the number is harmless:

| | Bytes sent by then | What has to be there |
| --- | ---: | --- |
| After 1 round trip | 14,600 | HTML and styles: 10.0 KB in English, 10.3 KB in Polish |
| After 2 round trips | 43,800 | The scripts of the first screen as well: 19.3 KB at most |

The live site adds about 0.5 KB of metadata and up to 1.7 KB of response headers to the first row, and still fits.

The part that is seen fits in the first portion, and the part that makes it respond fits in the second with room
to spare. The limit could be 43 KB by this reasoning. It is kept at less than half, because a limit nobody feels
does not hold anything back.

## 1. Bindings become direct DOM writes

**Here.** `r:text="waves"` names a value of the page's state. The compiler knows every element that shows it,
so setting it is one case of a `switch`:

```js
case "aboutOpen": nodes[2].setAttribute('aria-expanded', !!value); nodes[3].hidden = !value; break;
```

The generated module holds only what the page uses: without bindings there is no `switch`, without actions no
event listener. Clicks go through one listener on `document`. An `r:click` whose action the page's module never
mentions stops the build.

**Elsewhere.**

| | How a change reaches the DOM |
| --- | --- |
| React, Preact | Components run again and a virtual DOM is compared |
| Solid, Svelte 5 | Signals track at run time which effects depend on a value |
| Qwik | Listeners are serialized into the HTML and their code is fetched on first use ([resumability](https://qwik.dev/docs/concepts/resumable/)) |
| code.red | The dependency is resolved when the page is built |

Delegating events is not new: React has attached its listeners to the [root container](https://legacy.reactjs.org/blog/2020/08/10/react-v17-rc.html#changes-to-event-delegation)
since version 17, and Svelte 5 [delegates](https://svelte.dev/docs/svelte/basic-markup#Events-Event-delegation)
a list of common events. The difference is only that there is no runtime around it.

**Why.** With a fixed set of elements, tracking dependencies at run time computes an answer the compiler already
had. On the [benchmark page](../README.md#what-it-costs-the-visitor) that is 955 bytes of JavaScript against
22,521 for the smallest framework measured.

**Cost.** This works because so little is allowed: named, flat values and elements that always exist. A list
whose length changes is the job of the page's own code, or of a framework. And 470 bytes written by hand for the
same page remain the smaller answer.

## 2. The HTML is the first render

**Here.** The initial state is written into the HTML by the compiler: text, `hidden`, `aria-pressed` and
`aria-expanded`. The script starts by looking its elements up once, then writes nothing until something changes.

**Elsewhere.** Frameworks that render on the server usually hydrate: the component runs again in the browser to
attach itself to markup that is already there. [Astro islands](https://docs.astro.build/en/concepts/islands/)
limit that to the components that need it, and Qwik avoids it by serializing the state.

**Why.** There is no moment at which the script and the HTML can disagree, because the same value produced both.
The page also reads correctly before its script arrives, or without it.

**Cost.** State that depends on the visitor (a saved setting, the size of the window) is set by the page's own
module once it runs, as everywhere else.

## 3. Modules stay modules, and load in tiers

**Here.** Every source module becomes one file named after its content, unless the page's configuration merges it
into the only module that imports it ([`bundles`](reference.md#merged-modules)). The compiler walks the import graph from
the page and sorts it:

| Tier | Which modules | How they are fetched |
| --- | --- | --- |
| Critical | Static imports of the page | `<link rel="modulepreload">` |
| Soon | Imported lazily by the critical ones | `modulepreload` with `fetchpriority="low"` |
| Later | Everything else that can be reached, workers included | `<link rel="prefetch">` |
| On request | Listed under `"late"` in the page's configuration | Not before it is imported |

Modules made for another language are never fetched ahead.

**Elsewhere.** [Vite](https://vite.dev/guide/features.html#build-optimizations) bundles modules into chunks and
generates `modulepreload` for entry chunks and their direct imports. Astro [prefetches](https://docs.astro.build/en/guides/prefetch/)
whole pages, on hover by default. Neither sorts what a page loads *later* by itself; that is left to the author.

**Why.** On kaim.dev the first screen is 19 KB and what follows is over twenty times that. A renderer fetched in the
wrong tier either delays the text or appears late. The import statements already say which is which.

**Cost.** Two, both real:

- **More requests, and small files compress worse** than one bundle. For a page of ordinary size, a bundle is
  the better choice. `bundles` gives some of that back where several files are always fetched together.
- **A change travels upwards.** A file's name contains its hash and its importers contain that name, so they
  change with it. Between five consecutive releases of kaim.dev, 5% to 19% of all bytes were fetched again for
  this reason alone.

Vite can avoid the second with an [import map](https://vite.dev/guide/features.html#chunk-import-map-optimization),
an option that is off by default. It was measured here and left out: browsers accept import maps only inline, which
costs the [script policy without exceptions](#9-a-security-policy-without-exceptions), and for that site's
119 modules the map adds 1.5 KB of gzip to every page. A returning visitor would gain, every first visit would
pay. On a site read mostly by returning visitors, the decision should go the other way.

## 4. Early Hints come from the module graph

**Here.** The critical tier is also written as `Link` headers into the `_headers` file that Cloudflare and
Netlify read, beside whatever the author put there. An edge that supports [Early Hints](https://developers.cloudflare.com/cache/advanced-configuration/early-hints/)
can then send them as a `103` response before the page itself.

**Elsewhere.** The header is usually written by hand or by a plugin of the host. Hashed names make the manual
version go stale with every release.

**Why.** The list is the same one the page's `modulepreload` links come from. Deriving both from the graph means
they cannot differ. How much time this saves is measured [above](#two-ways-to-deliver-the-stylesheet).

**Cost.** The host decides what it does with it. In requests to kaim.dev on 10 December 2026, Cloudflare's `103`
carried the stylesheet (`rel=preload`) and left out the modules (`rel=modulepreload`), which arrived only as
headers of the final response.

## 5. Shaders are code, so they are compiled too

**Here.** WGSL goes through a lexer and a resolver that follows the specification's scoping rules. Declarations no
entry point reaches are removed; names, types and number literals are written in their shortest form, and
parentheses that change nothing are left out. Entry points, bindings and overrides keep their names, since
JavaScript refers to them. So do struct members, unless the page says its buffers are laid out by hand
([`wgslMembers`](reference.md#configuration)). Numbers, precision and the order of operations are never touched. The result is a module imported lazily, so no shader
is on the critical path. A shader that cannot be read in full stops the build.

**Elsewhere.** Bundlers import `.wgsl` files as strings. Minifying them takes a separate tool.

Over 191 shaders from public projects that every tool accepts:

| | Bytes | gzip | Brotli |
| --- | ---: | ---: | ---: |
| As written | 491,366 | 170,025 | 150,818 |
| wgslender 1.6.0 | 234,429 | 107,655 | 94,811 |
| **code.red** | **229,167** | **101,198** | **90,119** |
| wgslim 0.2.0 | 229,167 | 101,198 | 90,119 |

The last two are equal because they are the same algorithm by the same author. [wgslim](https://github.com/krzysztofkaim/wgslim)
is the package, tested against real GPU compilers; code.red keeps its own copy because it has no dependencies.

**Why.** Text that only a compiler reads does not need its comments. Optimizing further, for example by folding
arithmetic, is left out on purpose: the browser's own compiler does it better, and it could change a result.

**Cost.** Only complete shaders in plain WGSL. Of the 196 in the corpus, code.red refuses 4: three have no entry
point, one uses builtins newer than its list. Preprocessors and templates have to run first.

Run it yourself: [bench/wgsl](../bench/wgsl/measure.mjs).

## 6. Translations are checked, and leave no runtime

**Here.** A page that names its languages is built once for each. The text itself is the key, markup included, so
a translation can put a link where its own grammar wants it. `t('…')` in a module is replaced by the translation
while building. The browser receives one language and no library.

These stop the build:

- a text without a translation, with a file of the missing ones written out to fill in;
- a translation that lost a binding or an `id` of the original;
- a translation longer than the room its place in the design has, where that is stated.

**Elsewhere.**

| | Where the text is | What happens to a missing translation |
| --- | --- | --- |
| [Lingui](https://lingui.dev/ref/cli) | Compiled catalogs, small runtime | Fails with `compile --strict` |
| [Paraglide](https://inlang.com/m/gerre34r/library-inlang-paraglideJs) | Compiled message functions | Falls back to the base language; a linter reports it |
| code.red | In the HTML of each language | Always stops the build |

**Why.** A fallback turns a mistake into a page half in another language, which nobody notices until a reader
does. Checking lengths catches the other common defect: a translated button that no longer fits.

**Cost.** Changing a comma in the original asks for its translation again. Plural forms and messages put together
in the browser are the page's own responsibility; an application full of them should use one of the libraries
above.

## 7. A number is written once

**Here.** `{{sea.maxWaves}}` in a page or a translation is filled from `src/facts.json` and formatted with `Intl`
for the language of the page. A name that is not in the file stops the build.

**Elsewhere.** Any template language can do this. What is added here is the check, and the format of each language.

**Why.** A site's claims are data. Kept in one file, they can also be read by a test: kaim.dev's size limits are
checked against the very numbers the site states.

**Cost.** None worth naming.

## 8. The same source gives the same bytes

**Here.** Files are read in a fixed order and nothing depends on the time or the machine's paths. CI builds the
example twice and compares every file by SHA-256. A build is written beside the old one and takes its place only
when it is complete, so a failed build leaves the last good one alone. Two builds at once do not meet: each has a
folder of its own until then.

**Elsewhere.** Good bundlers are deterministic too: the Astro project in [bench/page](../bench/page) also came out
identical twice. The difference is that here it is a test, not an assumption.

**Why.** A file whose name is its hash is fetched again when it changes for no reason. And a build anyone can
repeat is a build anyone can check.

**Cost.** The minified bytes depend on the version of Bun, so CI pins it.

## 9. A security policy without exceptions

A Content Security Policy is the list of what a page may load and run. Its worth is in what it leaves out:
`'unsafe-inline'` in `script-src` would let an injected `<script>` run, which is what the policy is there to stop.

**Here.** The compiler writes no inline script, no event attribute and no `style` attribute. This policy works as it
is, for every page, and never changes:

```text
Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; …
```

With `"inlineStyles"` there is exactly one kind of addition: `style-src 'self' 'sha256-…'`, one hash for each
different stylesheet, written by the compiler. Scripts are never inlined, so `script-src 'self'` holds either way. If
the policy has no `style-src` to add to, the build stops rather than publish a page without its styles.

Imports are confined as well: a page can include only files under its own `src`, and a package name or a URL in an
`import` is an error.

**Elsewhere.** Astro inlines small scripts and the code that starts its islands, and can list their hashes through
[`security.csp`](https://docs.astro.build/en/reference/configuration-reference/#securitycsp). That is sound, with
one more thing to keep in step.

**Why.** A policy without exceptions has nothing to maintain and nothing to get wrong. A hash is as strict, but it
is valid for one exact text: a proxy that rewrites the page, or a header deployed without its HTML, leaves the page
unstyled.

**Cost.** The page's script is a request of its own. It does not delay the first paint, only the moment the page
responds.

## 10. What was not measured is not a pass

**Here.** `code-red perf-check` compares a report measured in a browser with a budget and answers `pass`, `fail`
or `unverified`. A GPU time that could not be read gives `unverified`, and only `pass` exits with zero.

In the same spirit, `selectExecutor` chooses between implementations the author supplies (JavaScript,
WebAssembly, WebGPU) by timing them on real input, after checking each one's result against a reference. One that
is wrong is never chosen, however fast.

**Elsewhere.** Size limits are well served by tools such as [size-limit](https://github.com/ai/size-limit), and
page loading by [Lighthouse](https://github.com/GoogleChrome/lighthouse). Neither reads the time a GPU pass takes.

**Why.** Timer queries are an optional feature of WebGPU. A check that treats a missing number as zero passes exactly
where nothing was tested.

**Cost.** Someone has to take the measurement on a real device. The tool does not estimate one.
