# Contributing

code.red serves one site first, so what it does is decided by what that site needs. Reports of wrong output are
always welcome. Please open an issue before writing a new feature; most belong in a framework, not here.

## Setup

You need [Bun](https://bun.sh) 1.3 or newer. There is nothing to install.

```sh
bun run dev      # the example, rebuilt on change
bun run verify   # tests, the example's build, reproducibility
```

The tests run under Node as well: `node --test "tests/*.test.mjs"`.

## Rules

- **No dependencies**, at run time or at build time. The projects in `bench` have their own.
- **A fix comes with a test** that fails without it, as small as it can be.
- **The optimizer never changes a result.** Smaller output is no reason for a different number.
- **Figures are measured.** A change to a number in the documentation comes with the run that produced it.

## Benchmarks

```sh
cd bench/page/astro && npm ci && cd ../../..
bun bench/page/measure.mjs

cd bench/wgsl && npm ci && cd ../..
node bench/wgsl/measure.mjs <folder of .wgsl files>

bun bench/first-paint/serve.mjs
```

The last one serves <http://localhost:4397>; keep that tab in view while it measures.

The published shader figures use the corpus of [wgslim](https://github.com/krzysztofkaim/wgslim), downloaded by
its `npm run corpus`.
