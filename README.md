<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="design/brand/os-logo-white.svg" />
    <img alt="Oversolved" src="design/brand/os-logo-black.svg" width="220" />
  </picture>
</p>

# Oversolved

A mechanical CAD system running entirely in the browser. React frontend,
OpenCascade + the Rust solvers compiled to WASM in Web Workers, documents
persisted to IndexedDB. There is no server and no database process. A folder
of files or a zip is an import source and an export target, never a home; the
folder picker is Chromium-only.

A build produces static files that any static host can serve.

## Stack

- React + TypeScript frontend (`app/`), built with Vite
- OpenCascade (OCCT 8.0.1, built to WASM by
  [oversolved-occt](https://github.com/ftobler/oversolved-occt)) as the geometry
  kernel, in a Web Worker. It uses WebAssembly exception handling, so the app
  needs Chrome 95+, Firefox 100+ or Safari 15.2+
- Rust solvers and document engine, WASM: `sketch-solver` (2D sketch
  constraints), `mate-solver` (assembly mates) and `doc-wasm` (the main-thread
  document package), on the shared `solver-core`; `geom-core` carries the pure
  2D geometry both the solver and the TypeScript kernel use; `doc-core` is the
  generic document engine behind `doc-wasm`, and `drawing-core` is the drawing
  document kind built on it
- Python (`oversolved/`) for build-time icon generation only, never deployed

## Quick start

```bash
just install    # .venv, npm install, wasm-pack, solver wasm build, the OCCT release
just dev        # Vite dev server: this is the whole running app
just build      # static app into app/dist
```

Prerequisites and the full setup are in `docs/setup.md`.

## Gates

```bash
just            # list the recipes
just check      # every gate (python + rust + app)
just python     # mypy, ruff, lint.py, pytest over the repo tooling
just app   # icons check, lint, typecheck, vitest, licenses, build
just typecheck  # tsc -b over every referenced tsconfig
just rust-test  # cargo test over the solver workspace
just rust-lint  # cargo clippy over the solver workspace
just rust-fmt   # cargo fmt --check over the solver workspace
just licenses   # verify the third-party notice bundles
```

Gates tee their output to a log under `tmp/` so a slow run can be re-read
without re-running it.

## Desktop builds

The desktop installers wrap the same static `app/dist` build in an Electron
shell that serves it over `app://oversolved/`; nothing is ported to native
code and the web build is unchanged. A GitHub-only workflow
(`.github/workflows/desktop-github.yaml`) builds Windows x64 and Linux x64
installers on every push to `main` and uploads them as workflow artifacts. It
does not create releases, publish packages, or ship an auto-updater. `just
desktop` runs the same chain locally.

The installers are unsigned: Windows shows a SmartScreen warning and Linux
packages are unsigned. Artifacts expire after 90 days, so download from a fresh
`main` run and verify `SHA256SUMS` before installing.

An artifact proves that the source at its `github.sha` was built by a
GitHub-hosted runner, that the OCCT artifact digests hash to
`app/occ.pin.json` (the manifest itself is version cross-checked, not hashed),
that the npm tree matches `package-lock.json`, and that
`desktop:verify-electron` checked a separate copy of the Electron release zip
against the release's `SHASUMS256.txt` before `npm ci`. `npm ci`'s own Electron
postinstall then downloads its own copy from the same pinned release URL, and
that copy is not compared to the checked one. The artifact does not prove that
electron-builder's NSIS/AppImage tool downloads were untampered, that any
action was not retagged (actions are pinned by SHA), that the installer was not
altered beyond TLS, or that a rebuild reproduces the same bytes. The checksum
detects truncation only: it is generated on the same runner and uploaded in the
same artifact.

The portable Windows executable is not LGPL-verified; the NSIS installer, deb
and AppImage carry the OCCT license files and corresponding source. Desktop
storage is IndexedDB in Electron's own user data directory, separate from the
web app; move documents with folder/zip import and export.

## Layout

- `app/` - the React app, which is the whole product
- `sketch-solver/`, `geom-core/`, `mate-solver/`, `solver-core/`, `doc-core/`, `drawing-core/`, `doc-wasm/` - the Rust workspace
- `oversolved/` - icon generation
- `tests/` - pytest suite for the Python tooling and the docs invariants
- `docs/` - architecture and setup notes

`code_guideline.md` is the map for navigating the codebase;
`AGENTS.md` holds the working conventions.

## License

Not open source. Copyright (c) 2026 Florin Tobler, all rights reserved. See
`LICENSE.md`; third-party components keep their own licenses, listed at
`/docs/licenses` in the running app.
