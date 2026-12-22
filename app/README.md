# Oversolved app

The React app is the whole product. It runs the CAD kernel (OpenCascade) and
both Rust solvers as WASM in Web Workers, and persists documents to IndexedDB.
There is no server. The repo `README.md` and `docs/setup.md` cover the full
project.

## Develop

```bash
just install    # .venv, npm install, wasm-pack, the OCCT release
just dev        # Vite dev server on :5173, this is the whole app
```

## Gates

```bash
just app   # icons check + lint + typecheck + vitest + licenses + build
```

## Rebuilding the WASM kernels

```bash
just wasm               # every wasm crate, web + nodejs targets, without wasm-opt
just wasm-release       # the same, fully optimized as CI builds it
npm run regen:corpus    # regenerate the full-doc regression baseline
```

The npm scripts expect this directory as their working directory; the just
recipes set it themselves. `regen:corpus` re-solves all 55 specs in
`regression-baseline.json` through the live kernel (the projection and array
cases are rebuilt from their picked queries as well); run it after a kernel
change and review the golden diff.

## Dependency pinning

Most dependencies use caret ranges. Three are pinned exactly (`suspend-react`,
`three-stdlib`, `troika-three-text`) because they sit on the `@react-three`
seam: our code imports them directly while `@react-three/drei` depends on all
three (`@react-three/fiber` depends only on `suspend-react`), and around that
seam they are not interchangeable versions.

- `suspend-react` and `troika-three-text`: `src/components/Viewport/labelFont.ts`
  writes process-global state in each -- `configureTextBuilder({ defaultFontURL })`
  at module scope, and `preload` into suspend-react's cache from
  `preloadViewportLabelFont()` -- that drei's `<Text>` reads back by module
  identity. The self-hosted font (no CDN fetch behind our CSP) and the label
  pre-warm only hold if our import and drei's import resolve to the same module
  instance and the same version those APIs were written against. A floating
  range would let an unreviewed patch change the default the guard depends on.
- `three-stdlib`: imported type-only for `Line2`
  (`Geometry3D/dimensions/primitives.tsx`, the ref drei's `<Line>` draws with).
  The viewport's own turntable controller replaced drei's `OrbitControls`, so
  that type no longer appears. It is pinned to the version drei resolves so the
  imported type matches the object drei actually instantiates at runtime.

Bumping any of the three is therefore deliberate: change the pin, run
`npm run licenses:generate`, and re-run the viewport guards
(`src/components/Viewport/__tests__/planeLabelFont.test.tsx`,
`src/components/Viewport/__tests__/noCdnAssets.test.ts`).
