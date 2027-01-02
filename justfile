# justfile
#
# `just` command runner. Targets can be run with `just <target>`.
#
#   everyday   dev, mcpbridge, build, serve
#   gates      check (rust + app), python (mypy, ruff, lint-py, pytest),
#              app (icons-check, python, app-lint, typecheck, vitest,
#              licenses, build, dist-scan), rust-test, rust-lint, rust-fmt
#   fuzz       fuzz (the full main-gate suite), fuzz-session, action-matrix,
#              fuzz-geometry, fuzz-sketch
#   assets     wasm, wasm-release, doc-types, icons, desktop
#   setup      install (install-npm, install-wasm-pack, install-occ), worktree, mcp-config
#   occt       occt-repo, occt (build repo recipes), occt-diff
#   cleanup    clean, deepclean
#
# `just fuzz` is the one command for the full main-gate suite locally; the
# fuzz section below says what it runs and how fuzz and ratchet differ.
#
# Start here: `just install` once, then `just dev` to run the app. The everyday
# gate is `just check` (Python + Rust + app).
#
# A bare `just` lists the recipes.

# pipefail keeps a recipe's own exit code when it pipes into `tee`, which every
# gate below does; without it the gate would report tee's success instead.
set shell := ["bash", "-cuo", "pipefail"]

# The one optional, gitignored .env at the repo root sets how many cores one
# gate run may use here. just loads it itself (a worktree finds the main tree's
# file by walking up) and an OVERSOLVED_CPUS already in the environment wins
# over it. Contract: "Machine budget" in AGENTS.md.
set dotenv-load

# wasm-pack is installed project-local by `install-wasm-pack`, never into
# ~/.cargo/bin, so the asset recipes must invoke it by absolute path to match.
wasm_pack := justfile_directory() / "tmp" / "tools" / "bin" / "wasm-pack"

# The parsing and clamping of the budget lives in one sourced script; a recipe
# that sizes a tool splices it in and names the limits it wants. vitest.config.ts
# reads the same .env for a direct `npx vitest` that skips just.
machine_budget := justfile_directory() / "machine-budget.sh"

# The load average gate check lives in its own script for separation of concerns.
load_gate := justfile_directory() / "load-gate.sh"


# List the recipes (what a bare `just` runs).
help:
    @just --list


# ─── everyday ───

# The app is browser-only, so the Vite dev server IS the whole running app:
# storage is IndexedDB, compute is WASM, nothing else needs to be running.

# Run the app (Vite dev server, HMR).
[working-directory: "app"]
dev:
    npm run dev

# Run the live MCP bridge and print its browser connection string.
[working-directory: "app"]
mcpbridge:
    node --experimental-strip-types --import=./scripts/driveCli.register.mjs scripts/mcpBridge.ts

# Build the deployable app into app/dist. One build, one artifact: the app
# is static files, so any file server can host it and there is nothing to
# configure per deployment. Assumes public/occ + public/wasm are already
# provisioned by `just install` (occ:provision needs the downloaded OCCT
# release, so it belongs to install, not to every build). Install leaves the
# WASM without wasm-opt: run `just wasm-release` first for a build to deploy.

# Build the deployable static app into app/dist.
[working-directory: "app"]
build:
    mkdir -p ../tmp
    npm run build 2>&1 | tee ../tmp/npm_build.log

# Scan the production build for the dev-only drive bridge.
[working-directory: "app"]
dist-scan:
    mkdir -p ../tmp
    node scripts/distScan.mjs 2>&1 | tee ../tmp/dist_scan.log

# Run `just build` first; this serves the artifact, it does not create it.

# Serve app/dist on a plain static server (npx serve, SPA fallback).
serve:
    npx --yes serve -s app/dist


# ─── gates ───

# Run every gate (Python + Rust + app); respects OVERSOLVED_MAX_LOAD.
check:
    mkdir -p tmp
    . {{load_gate}} && load_check || exit 1
    { just rust && just app; } 2>&1 | tee tmp/just_check.log

# Every Python gate. No Python runs at app runtime any more, so this covers only
# the repo's own tooling: the icon generator under oversolved/ and the tests
# that pin lint.py's behaviour and the docs/config invariants.

# Every Python gate (mypy + ruff + comment lint + pytest).
python:
    mkdir -p tmp
    . {{load_gate}} && load_check || exit 1
    { just mypy && just ruff && just lint-py && just pytest; } 2>&1 | tee tmp/just_python.log

# Each gate tees its full output to tmp/<gate>.log as well as stdout. One run is
# slow, so the log lets you re-grep the result afterwards without re-running it.
# Aggregate and asset recipes tee their whole run to tmp/just_<recipe>.log on
# top of that, so `just app` needs no hand-written `| tee` to be re-grepped.

# app/scripts/ holds two Python files outside the package
# (mergeCorpus.py and cadqueryReference.py), and lint.py is the repo linter, so
# all three are checked alongside the package. CadQuery is imported lazily by
# the reference runner, so mypy sees it without requiring the optional extra.

# Type-check the surviving Python tooling.
mypy:
    mkdir -p tmp
    .venv/bin/python -m mypy tests/ oversolved/ lint.py app/scripts/mergeCorpus.py app/scripts/cadqueryReference.py 2>&1 | tee tmp/mypy.log

# CI still runs flake8 (same E/F/W rule set) as the safety net.

# Lint the Python tooling with ruff.
ruff:
    mkdir -p tmp
    .venv/bin/python -m ruff check tests/ oversolved/ lint.py app/scripts/mergeCorpus.py app/scripts/cadqueryReference.py 2>&1 | tee tmp/ruff.log

# lint.py itself is not listed: it holds the rule fixtures and is not a folder.

# Comment-style lint over the repo's Python (dashes, banners).
lint-py:
    mkdir -p tmp
    .venv/bin/python lint.py oversolved tests app/scripts --language python 2>&1 | tee tmp/lint_python.log

# Run the Python test suite.
pytest:
    mkdir -p tmp
    .venv/bin/python -m pytest tests/ 2>&1 | tee tmp/pytest.log

# The Python gate rides along: its tests pin docs/config invariants that an app
# change can break without touching a .py file, and run alone it was skipped
# until CI caught it.

# Every app gate (icons check + python + lint + typecheck + tests + licenses + build + dist scan).
app:
    mkdir -p tmp
    . {{load_gate}} && load_check || exit 1
    { just icons-check && just python && just app-lint && just typecheck && just vitest && just licenses && just build && just dist-scan; } 2>&1 | tee tmp/just_app.log

# Regenerating the notices is a separate, deliberate act
# (npm run licenses:generate).

# Verify the checked-in third-party notice bundles are current.
[working-directory: "app"]
licenses:
    mkdir -p ../tmp
    npm run licenses:check 2>&1 | tee ../tmp/licenses_check.log

# ESLint plus the comment-style lint over the app TypeScript.
[working-directory: "app"]
app-lint:
    mkdir -p ../tmp
    npm run lint 2>&1 | tee ../tmp/npm_lint.log
    ../.venv/bin/python ../lint.py src scripts electron eslint.config.js resolve-alias.loader.mjs vite.config.ts vitest.config.ts 2>&1 | tee ../tmp/lint_ts.log

# `tsc --noEmit` from app/ checks nothing: the root tsconfig.json has
# `"files": []` and only `references`, so only `tsc -b` reaches the sources.
# This is the cheap failure, so it runs before vitest, which strips types.

# Type-check every referenced tsconfig (tsc -b, never --noEmit).
[working-directory: "app"]
typecheck:
    mkdir -p ../tmp
    npx tsc -b 2>&1 | tee ../tmp/tsc.log

# The gate runs the whole suite at the full fork budget, where a heavy
# real-kernel test can outlast vitest's local default timeout and fail a
# correct run. So the gate passes generous timeouts of its own: a hang still
# fails, load alone does not. A direct `npx vitest` keeps the snappy defaults,
# and CI sets its own in vitest.config.ts.

# Run the app unit tests (vitest, real kernel where provisioned).
[working-directory: "app"]
vitest:
    mkdir -p ../tmp
    npx vitest run --testTimeout=60000 --hookTimeout=120000 2>&1 | tee ../tmp/vitest.log

# ─── fuzz ───

# Fuzz vs ratchet:
#
# A fuzz is a seeded generator plus invariant checks. Four live here: the
# session mutations (`fuzz-session`), the feature chains (`fuzz-geometry`), the
# sketch area builder (`fuzz-sketch`) and the document loader (inside
# `vitest`). A ratchet is a committed baseline that fails when it moves:
# the action matrix, the volume oracle, and the pinned seeds of every fuzz.
# These are not two suites: every fuzz is a ratchet, and the matrix and oracle
# are ratchets without a generator.
#
# `just fuzz` is the local entry point for the main-gate suite: the session
# fuzz, the action matrix and the geometry fuzz at the sizes main runs, in that
# order. The loader fuzz and the volume oracle run in `just vitest`; the
# sketch fuzz's PR range runs in `just rust-test` and `fuzz-sketch` harvests
# wider ranges. A bigger sweep is a sub-recipe call, e.g.
# `just fuzz-session 500 60` or `just fuzz-geometry 5000 4`.
# Durations and CI wiring: AGENTS.md, Fuzz Suite.

# The full main-gate fuzz suite: session fuzz, action matrix, geometry fuzz.
fuzz:
    mkdir -p tmp
    . {{load_gate}} && load_check || exit 1
    { just fuzz-session 200 40 && just action-matrix && just fuzz-geometry 1500 4; } 2>&1 | tee tmp/just_fuzz.log

# Seeded mutation and undo/redo fuzz over the mutation registry, driven
# headlessly through DocSession with the real kernel. The PR gate skips the real
# side where it is not provisioned; this recipe sets FUZZ_REQUIRE_REAL so a
# missing build fails instead of passing on the fake side alone. The
# PR gate runs a bounded 4 seeds x 6 steps; this recipe widens both sides (fake
# and real) and settles every step before asserting its document, idle and
# history-cap invariants. A failing seed is printed by number and can be
# replayed alone. The real seeds split round robin over `shards` test files
# (FUZZ_SHARDS, up to the 18 shard files: fuzzReal.test.ts and
# fuzzShard<N>Real.test.ts), so vitest replays them in parallel forks, each with
# its own ~0.75 GB kernel; the fork pool in vitest.config.ts uses the machine
# budget, or half the host's CPUs when none is set. `shards` defaults to half
# the host's CPUs, or OVERSOLVED_CPUS when it is set, capped at the shard files;
# `shards=1` replays every seed in one fork, as the PR gate does. The drawing
# mutation fuzz runs in the same invocation, widened by DRAWING_FUZZ_SEEDS and
# DRAWING_FUZZ_STEPS from the same seeds and steps; it needs only doc-wasm and
# stays separate from the geometry fuzz's kernel budget.

# Seeded mutation and undo/redo fuzz (real kernel required).
[working-directory: "app"]
fuzz-session seeds="200" steps="40" shards="":
    mkdir -p ../tmp
    . {{machine_budget}} && FUZZ_SHARDS=$(shard_count "${FUZZ_SHARDS:-{{shards}}}" 18) FUZZ_REQUIRE_REAL=1 FUZZ_SEEDS={{seeds}} FUZZ_STEPS={{steps}} FUZZ_FAKE_SEEDS={{seeds}} FUZZ_FAKE_STEPS={{steps}} DRAWING_FUZZ_SEEDS={{seeds}} DRAWING_FUZZ_STEPS={{steps}} npx vitest run src/hooks/__tests__/fuzz.test.ts src/hooks/__tests__/fuzzReal.test.ts src/hooks/__tests__/fuzzShard1Real.test.ts src/hooks/__tests__/fuzzShard2Real.test.ts src/hooks/__tests__/fuzzShard3Real.test.ts src/hooks/__tests__/fuzzShard4Real.test.ts src/hooks/__tests__/fuzzShard5Real.test.ts src/hooks/__tests__/fuzzShard6Real.test.ts src/hooks/__tests__/fuzzShard7Real.test.ts src/hooks/__tests__/fuzzShard8Real.test.ts src/hooks/__tests__/fuzzShard9Real.test.ts src/hooks/__tests__/fuzzShard10Real.test.ts src/hooks/__tests__/fuzzShard11Real.test.ts src/hooks/__tests__/fuzzShard12Real.test.ts src/hooks/__tests__/fuzzShard13Real.test.ts src/hooks/__tests__/fuzzShard14Real.test.ts src/hooks/__tests__/fuzzShard15Real.test.ts src/hooks/__tests__/fuzzShard16Real.test.ts src/hooks/__tests__/fuzzShard17Real.test.ts src/drawing/__tests__/drawingMutationFuzz.test.ts 2>&1 | tee ../tmp/fuzz_session.log

# The full action-matrix sweep: every part command on every target of every
# corpus document (the regression baseline plus the doc-shaped fixtures),
# compared exactly against the committed baseline. The real kernel runs where
# provisioned (the fake scheduler otherwise; a command's status cannot depend on
# the scheduler), so it is a main-gate, not a PR-gate, cost. The PR gate keeps
# the bounded smoke slices. The corpus splits round robin over the shard files;
# the count defaults to half the host's CPUs, or OVERSOLVED_CPUS when it is set,
# capped at the 18 files. Regenerate the baseline with
# `npm run regen:action-matrix` from app/.

# Full action-matrix sweep against the committed baseline.
[working-directory: "app"]
action-matrix:
    mkdir -p ../tmp
    . {{machine_budget}} && ACTION_MATRIX_FULL=1 ACTION_MATRIX_SHARDS=$(shard_count "${ACTION_MATRIX_SHARDS:-}" 18) npx vitest run src/testing/actionMatrix/actionMatrixReal.test.ts src/testing/actionMatrix/actionMatrixShard1Real.test.ts src/testing/actionMatrix/actionMatrixShard2Real.test.ts src/testing/actionMatrix/actionMatrixShard3Real.test.ts src/testing/actionMatrix/actionMatrixShard4Real.test.ts src/testing/actionMatrix/actionMatrixShard5Real.test.ts src/testing/actionMatrix/actionMatrixShard6Real.test.ts src/testing/actionMatrix/actionMatrixShard7Real.test.ts src/testing/actionMatrix/actionMatrixShard8Real.test.ts src/testing/actionMatrix/actionMatrixShard9Real.test.ts src/testing/actionMatrix/actionMatrixShard10Real.test.ts src/testing/actionMatrix/actionMatrixShard11Real.test.ts src/testing/actionMatrix/actionMatrixShard12Real.test.ts src/testing/actionMatrix/actionMatrixShard13Real.test.ts src/testing/actionMatrix/actionMatrixShard14Real.test.ts src/testing/actionMatrix/actionMatrixShard15Real.test.ts src/testing/actionMatrix/actionMatrixShard16Real.test.ts src/testing/actionMatrix/actionMatrixShard17Real.test.ts 2>&1 | tee ../tmp/action_matrix.log

# The geometry fuzz: random realistic feature chains and primitive boolean
# pairs against the real kernel, checked after every step (validity, volume,
# cut/join monotonicity), plus pick persistence under a small upstream dimension
# change. Every replay runs in a forked child under a SIGKILL watchdog,
# scheduled through a bounded pool (ROBUSTNESS_FUZZ_WORKERS), so a hung OCC
# clean is reported with its seed and step instead of wedging the run (the
# browser worker keeps the same 30 s kill for the same reason: see
# app/src/testing/robustnessFuzz/chainTimeout.ts). Each chain child holds
# its own ~0.75 GB OCC kernel, so the pool defaults to 2 and the vitest forks
# are pinned to 1: the two suites run in sequence instead of two extra kernels
# deep. The main gate asks for 4 chain workers; the machine budget lowers that
# (one core left for the vitest fork) and a wide, memory-rich box can raise it
# with `just fuzz-geometry <seeds> <workers>`. The PR suite runs a bounded
# 24-chain-seed range and its identity sweep derives a quarter of this one. The
# default 200 is the plan's acceptance range; the main gate runs 1500; 5000 is
# the plan's dedicated full scale. KERNEL_PROVISIONED and FUZZ_REQUIRE_REAL are
# set here so a missing OCC.js or WASM build fails the sweep instead of skipping
# it and reporting green.

# Seeded feature chains and primitive boolean pairs against the real kernel.
[working-directory: "app"]
fuzz-geometry seeds="200" workers="2":
    mkdir -p ../tmp
    . {{machine_budget}} && KERNEL_PROVISIONED=1 FUZZ_REQUIRE_REAL=1 VITEST_MAX_FORKS=1 ROBUSTNESS_FUZZ_WORKERS=${ROBUSTNESS_FUZZ_WORKERS:-$(budget_width "{{workers}}" 2 1)} ROBUSTNESS_FUZZ_SEEDS={{seeds}} npx vitest run src/testing/robustnessFuzz 2>&1 | tee ../tmp/fuzz_geometry.log

# The long area-builder fuzz: seeds <from>..<to> through the motif generator and
# the invariant oracle, judged against the per-seed catalogue in fuzz/tests.rs.
# Every new coverage/structure/euler failure is minimised into
# sketch-solver/src/topology/dcel/tests/fuzz_cases/ and every new failure's
# catalogue entry is printed for review; stability and order are
# catalogue-only. The PR gate already runs seeds 0..300 inside `just rust-test`;
# this is the harvesting sweep, so review what it writes before committing.

# Harvesting area-builder fuzz over seeds <from>..<to> (writes fuzz_cases/).
fuzz-sketch from to:
    mkdir -p tmp
    . {{machine_budget}} CARGO_BUILD_JOBS RUST_TEST_THREADS && SKETCH_FUZZ_FROM={{from}} SKETCH_FUZZ_TO={{to}} SKETCH_FUZZ_WRITE=1 cargo test -p sketch-solver --lib topology::fuzz::tests::fuzz_range_from_env -- --ignored --nocapture 2>&1 | tee tmp/fuzz_sketch.log

# ─── retired names ───

# Hidden aliases for names that predate the current recipe names; each goes
# once no doc, test, CI file or plan under feature/ names it.

# Deprecated alias for `check`.
[private]
alias default := check

# Deprecated alias for `vitest`.
[private]
alias app-test := vitest

# Deprecated alias for `serve`.
[private]
alias static := serve

# Deprecated alias for `install-wasm-pack`.
[private]
alias install-wasm := install-wasm-pack


# ─── rust ───

# The format check runs first: it is the cheapest and the one CI failed on when
# agents ran only rust-test and rust-lint.

# Every Rust gate (fmt check + clippy and comment lint + tests).
rust:
    mkdir -p tmp
    . {{load_gate}} && load_check || exit 1
    { just rust-fmt && just rust-lint && just rust-test; } 2>&1 | tee tmp/just_rust.log

# Test the Rust workspace (the solvers, the document engine and its wasm package).
rust-test:
    mkdir -p tmp
    . {{machine_budget}} CARGO_BUILD_JOBS RUST_TEST_THREADS && cargo test --workspace 2>&1 | tee tmp/cargo_test.log

# Lint the Rust workspace (clippy incl. tests, deny warnings, comment lint).
rust-lint:
    mkdir -p tmp
    . {{machine_budget}} CARGO_BUILD_JOBS && cargo clippy --workspace --tests -- -D warnings 2>&1 | tee tmp/cargo_clippy.log
    .venv/bin/python lint.py solver-core geom-core sheet-core export-2d sketch-solver mate-solver doc-core drawing-core doc-wasm --language rust 2>&1 | tee tmp/lint_rust.log

# Check Rust formatting without rewriting files; CI runs the same command.
rust-fmt:
    mkdir -p tmp
    cargo fmt --all --check 2>&1 | tee tmp/cargo_fmt.log


# ─── assets ───

# Build the Rust packages to WASM (web target for app + nodejs target for
# tests). Three crates, three binaries: the sketch/OCC worker and the anchor
# solver worker each load only their own, and the document package is loaded on
# the main thread by the drawing editor. `geom-core` and `sheet-core` have no
# package of their own: they are rlibs compiled into the sketch binary (the only
# Worker that needs that code), so the anchor solver never pays for them and no
# extra download is added.

# The sketch-solver nodejs target carries `--features fuzz`: sketchReprosReal.test.ts
# drives the fuzz-gated oracle export and must not skip in a provisioned tree.
# The web target and the other five builds stay feature-free (the production
# WASM binary never pays for the oracle).

# wasm-opt is most of the build time and Cargo's own opt-level and LTO already
# carry the solver speed, so the everyday `wasm` skips it. CI and a local
# `wasm-release` run it. Both write the same directories, so a local production
# build ships whichever ran last. wasm-opt ignores Cargo's job limit, hence its
# own BINARYEN_CORES in the budget.

# Build every Rust package to WASM without wasm-opt and copy them into the app.
wasm:
    @just wasm-build --no-opt

# Build every Rust package to WASM fully optimized, as CI does.
wasm-release:
    @just wasm-build

# Run the six package builds with extra wasm-pack flags.
[private]
wasm-build *flags:
    mkdir -p tmp
    . {{machine_budget}} CARGO_BUILD_JOBS BINARYEN_CORES && { \
        (cd sketch-solver && {{wasm_pack}} build --target web --out-dir pkg --release {{flags}}) && \
        (cd sketch-solver && {{wasm_pack}} build --target nodejs --out-dir pkg-node --release {{flags}} -- --features fuzz) && \
        (cd mate-solver && {{wasm_pack}} build --target web --out-dir pkg --release {{flags}}) && \
        (cd mate-solver && {{wasm_pack}} build --target nodejs --out-dir pkg-node --release {{flags}}) && \
        (cd doc-wasm && {{wasm_pack}} build --target web --out-dir pkg --release {{flags}}) && \
        (cd doc-wasm && {{wasm_pack}} build --target nodejs --out-dir pkg-node --release {{flags}}) && \
        (cd app && node scripts/copyWasm.mjs); \
    } 2>&1 | tee tmp/wasm.log

# Every document kind regenerates here: the test kind keeps its fixtures current,
# and the drawing and part kinds write the TypeScript view and the document JSON
# Schema (plus the drawing mutation catalog) under app/src/. Their drift
# tests run in cargo test.

# Regenerate the generated document types and JSON Schema.
doc-types:
    mkdir -p tmp
    . {{machine_budget}} CARGO_BUILD_JOBS && UPDATE_GENERATED=1 cargo test -p doc-core -p drawing-core -p part-core --lib generated_types_are_current -- --nocapture 2>&1 | tee tmp/doc_types.log

# Each fixture is a part in four named views, written as a .dvp buffer and a
# .json twin; the checked-in pair is what drawing-core's decoder tests read.

# Regenerate the DVP1 projection fixtures from real OCC.
[working-directory: "app"]
drawing-fixtures:
    mkdir -p ../tmp
    DVP_UPDATE=1 npx vitest run src/kernel/drawing/__tests__/dvpFixturesReal.test.ts src/kernel/drawing/__tests__/sectionViewReal.test.ts 2>&1 | tee ../tmp/drawing_fixtures.log

# Regenerate the icon set from oversolved/icons.py.
icons:
    mkdir -p tmp
    .venv/bin/python oversolved/icons.py 2>&1 | tee tmp/icons.log

# Fail if a committed icon SVG differs from its generator (writes nothing).
icons-check:
    mkdir -p tmp
    .venv/bin/python oversolved/icons.py --check 2>&1 | tee tmp/icons_check.log

# This uses the web WASM targets only, then packages, checks and hashes the
# installers. The OpenCascade corresponding source is fetched beside the binary
# before packaging, exactly as the workflow does.

# Build the desktop installers for the host platform, mirroring the desktop workflow.
desktop:
    mkdir -p tmp
    . {{machine_budget}} CARGO_BUILD_JOBS BINARYEN_CORES && { \
        (cd sketch-solver && {{wasm_pack}} build --target web --out-dir pkg --release) && \
        (cd mate-solver && {{wasm_pack}} build --target web --out-dir pkg --release) && \
        (cd doc-wasm && {{wasm_pack}} build --target web --out-dir pkg --release) && \
        (cd app && node scripts/copyWasm.mjs) && \
        (cd app && npm ci) && \
        (cd app && npm run licenses:check) && \
        (cd app && npm run occ:install) && \
        (cd app && npm run occ:provision) && \
        (cd app && npm run build) && \
        (cd app && npm run dist-scan) && \
        node app/scripts/fetchOccSource.mjs app/dist/third_party/opencascade/source && \
        (cd app && npm run desktop:build) && \
        (cd app && npm run desktop:verify) && \
        (cd app && npm run desktop:package) && \
        (cd app && npm run desktop:unpack-check) && \
        (if [ "$(uname -s)" = Linux ]; then (cd app && xvfb-run -a npm run desktop:smoke); fi) && \
        (cd app/release && shopt -s nullglob && set -- *.AppImage *.deb *.exe && \
            if [ "$#" -gt 0 ]; then sha256sum -- "$@" > SHA256SUMS; fi); \
    } 2>&1 | tee tmp/just_desktop.log


# ─── setup ───

# The solver build is not optional for the gates: without pkg-node every
# real-kernel suite skips silently.

# Install all dependencies (Python + app + wasm tools + solver build + OCCT release).
install:
    mkdir -p tmp
    # note cairo needs apt libcairo2-dev
    { \
        (test -d .venv || python3 -m venv .venv) && \
        .venv/bin/pip install -e ".[dev,cadquery]" && \
        just install-npm && \
        just install-wasm-pack && \
        just wasm && \
        just install-occ; \
    } 2>&1 | tee tmp/just_install.log

# Install the app npm dependencies.
[working-directory: "app"]
install-npm:
    mkdir -p ../tmp
    npm install 2>&1 | tee ../tmp/npm_install.log

# wasm-pack is installed project-local so nothing leaks into ~/.cargo/bin.
# --locked builds from wasm-pack's own Cargo.lock: a fresh resolve fails since
# every zip 2.x (pulled in by binary-install) was yanked, a lockfile still may pin one.

# Install the wasm build tool into tmp/tools.
install-wasm-pack:
    mkdir -p tmp
    . {{machine_budget}} CARGO_BUILD_JOBS && cargo install wasm-pack --version 0.15.0 --locked --root tmp/tools 2>&1 | tee tmp/cargo_install_wasm_pack.log

# Download, verify and provision the pinned OCCT release into public/occ.
[working-directory: "app"]
install-occ:
    mkdir -p ../tmp
    { npm run occ:install && npm run occ:provision; } 2>&1 | tee ../tmp/occ_install.log

# A worktree shares what no branch writes and copies what a branch builds. The
# dependencies are symlinked to the main tree: .venv, node_modules, the
# wasm-pack tool under tmp/tools and the vendored OCC build. The Rust WASM
# (every wasm crate's pkg and pkg-node, plus app/public/wasm) is copied
# instead, because it is the output of the branch's own Rust: while it was a
# shared symlink, one worktree's `just wasm` swapped the solver under every
# other tree's gates. The copy is the main tree's last build, a seed that lets
# the gates run at once; a branch that changes Rust rebuilds its own copy with
# `just wasm`.
# Cargo's target/ is not seeded, so each worktree compiles in isolation. A
# re-run never replaces an output already present, link or copy, so it cannot
# clobber a branch's own build. The vendored OCC build is shared by link, which
# is a convenience only while the branch keeps the same occ.pin.json: a branch
# that repins must replace that link with a directory and run `just install-occ`
# (provision refuses to write through a shared link that holds another build).

# Create .worktrees/<topic> on feature/<topic> from dev, deps linked, WASM copied.
worktree topic:
    #!/usr/bin/env bash
    set -euo pipefail
    # The main tree, also when this runs from inside another worktree.
    root="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"
    wt="$root/.worktrees/{{topic}}"
    if [ ! -d "$wt" ]; then
        git -C "$root" worktree add -b "feature/{{topic}}" "$wt" dev
    fi
    mkdir -p "$wt/tmp"
    for dep in .venv app/node_modules app/public/occ tmp/tools; do
        if [ ! -e "$root/$dep" ]; then
            echo "missing $root/$dep: run \`just install\` in the main tree first" >&2
            exit 1
        fi
        ln -sfn "$root/$dep" "$wt/$dep"
    done
    for out in sketch-solver/pkg sketch-solver/pkg-node mate-solver/pkg mate-solver/pkg-node doc-wasm/pkg doc-wasm/pkg-node app/public/wasm; do
        if [ ! -d "$root/$out" ]; then
            echo "missing $root/$out: run \`just wasm\` in the main tree first" >&2
            exit 1
        fi
        if [ ! -e "$wt/$out" ] && [ ! -L "$wt/$out" ]; then
            cp -a "$root/$out" "$wt/$out"
        fi
    done
    echo "$wt"

# Provision the OpenCode MCP config from .mcp.json; the two harnesses share one definition.
mcp-config:
    mkdir -p tmp
    .venv/bin/python oversolved/mcp_config.py --write 2>&1 | tee tmp/mcp_config.log


# ─── occt build repo ───

# The OCCT kernel is built in its own repo, ftobler/oversolved-occt, and this
# one consumes only its pinned release (app/occ.pin.json). A capability
# bump (a class the kernel needs that the release does not bind) is worked in
# one checkout at external/oversolved-occt, gitignored, in the main tree: a
# worktree uses the same checkout, branched there per bump. These recipes are
# the rule-compliant way to drive it from any tree's root, since the agent shell
# rules forbid `cd` chains and `just -f`/`-d`.

occt_repo_url := "https://github.com/ftobler/oversolved-occt.git"

# Clone the OCCT build repo into external/oversolved-occt, or fetch its tags.
occt-repo:
    #!/usr/bin/env bash
    set -euo pipefail
    root="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"
    dir="$root/external/oversolved-occt"
    # Fetch, never pull: a feature branch or a dirty tree there is a bump in flight.
    if [ -d "$dir/.git" ]; then
        git -C "$dir" fetch --tags
    else
        git clone {{occt_repo_url}} "$dir"
    fi
    echo "$dir"

# Run OCCT build repo recipes from its root, e.g. `just occt bindings link smoke`.
occt +args:
    #!/usr/bin/env bash
    set -euo pipefail
    root="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"
    dir="$root/external/oversolved-occt"
    if [ ! -f "$dir/justfile" ]; then
        echo "missing $dir: run \`just occt-repo\` first" >&2
        exit 1
    fi
    mkdir -p "{{justfile_directory()}}/tmp"
    cd "$dir"
    # A path argument (`smoke tmp/dist`) must not become a directory in the log name.
    just {{args}} 2>&1 | tee "{{justfile_directory()}}/tmp/occt_{{replace(replace(args, ' ', '_'), '/', '_')}}.log"

# What a capability bump still lacks: classes the kernel uses that the pinned
# release does not bind, and classes listed in the build repo's classes.txt that
# no pinned release carries yet. A read-only report.

# Diff the kernel's OCCT usage against the pinned release and the build repo.
[working-directory: "app"]
occt-diff:
    #!/usr/bin/env bash
    set -euo pipefail
    root="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"
    node scripts/occUsage.mjs diff --classes "$root/external/oversolved-occt/bindings/classes.txt"


# ─── cleanup ───

# `clean` stays inside this tree: .worktrees/* are other live trees with their
# own build state, external/ is a separate repo, and .venv, node_modules and
# tmp/tools are downloads that only `deepclean` removes.

# Remove this tree's build outputs (keeps dependencies and the OCCT release).
clean:
    find . \( -path ./.worktrees -o -path ./external -o -path ./feature -o -path ./.venv -o -path ./app/node_modules -o -path ./target -o -path ./.git \) -prune -o \( -type d \( -name __pycache__ -o -name .pytest_cache -o -name .mypy_cache -o -name .ruff_cache \) -o -name '*.pyc' \) -exec rm -rf {} +
    rm -rf *.egg-info dist build
    rm -rf sketch-solver/pkg sketch-solver/pkg-node
    rm -rf mate-solver/pkg mate-solver/pkg-node
    rm -rf doc-wasm/pkg doc-wasm/pkg-node
    rm -rf app/dist app/public/wasm

# deepclean also removes the downloaded and shared inputs. Deleting the main
# tree's .venv, node_modules or OCCT release breaks every worktree that links
# them, so it refuses unless FORCE=1 is set.

# Remove build outputs, dependencies and downloads (refuses while worktrees exist).
deepclean:
    #!/usr/bin/env bash
    set -euo pipefail
    if [ -d .worktrees ] && [ -n "$(ls -A .worktrees)" ] && [ "${FORCE:-0}" != "1" ]; then
        echo "refusing: .worktrees/ holds live worktrees that share this tree's .venv, node_modules and OCCT release" >&2
        ls -1 .worktrees >&2
        echo "set FORCE=1 to remove the shared dependencies anyway" >&2
        exit 1
    fi
    just clean
    rm -rf .venv
    rm -rf app/node_modules
    # The downloaded OCCT release (restored by `just install-occ`); worktrees
    # link to this directory.
    rm -rf app/public/occ
    # wasm-pack, installed by `just install-wasm-pack`.
    rm -rf tmp/tools
