import { realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'path'
import { pathToFileURL } from 'node:url'
import { searchForWorkspaceRoot } from 'vite'
import { defineConfig, type ViteUserConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { loadDotenv, maxForks } from './scripts/forkBudget.mjs'

// CI runners can run into problems (slow tests, heavy load), so tests are far
// slower than wall-clock under load. A self-hosted arm64 runner is the worst
// case: a single OCC solve there costs several times what it does on a hosted
// x86 runner, and every fork competes for the same few cores, so an individual
// test has to be allowed minutes rather than seconds. CI bumps them here; a
// direct local run keeps the snappy vitest defaults for fast feedback, except
// the full `just vitest` gate, whose recipe passes its own timeouts.
const ci = !!process.env.CI

// The fork pool uses the machine budget when set, else half the host's CPUs,
// and scripts/forkBudget.mjs holds that computation and the .env lookup so a
// test can state a machine exactly. The geometry robustness fuzz
// (testing/robustnessFuzz) forks its own watchdog children on top of the pool:
// each child loads its own OCC kernel, so the `just fuzz-geometry` recipe pins
// VITEST_MAX_FORKS=1 and sizes the child pool instead, letting the two suites
// run in sequence rather than two extra kernels deep.
const forks = maxForks({
  env: process.env,
  cpus: os.availableParallelism(),
  dotenv: loadDotenv(__dirname),
})

// Node 25 turned Web Storage on by default. Without --localstorage-file its
// global `localStorage` is undefined, and that own global shadows the one the
// jsdom environment would install, so every `localStorage.clear()` throws.
// Switching Node's off in the forks hands the global back to jsdom. Older
// majors have it off already (and 22 before 22.4 rejects the flag).
const nodeMajor = Number(process.versions.node.split('.')[0])
const storageArgv = nodeMajor >= 25 ? ['--no-experimental-webstorage'] : []

// Vitest 3 hard-codes the worker RPC timeout at 60 s in its bundled birpc, and
// a loaded host can answer an `onTaskUpdate` after it, failing a green run. The
// preload doubles the constant in the worker process (the side that owns that
// timeout); see scripts/vitestRpcTimeout.loader.mjs. It rides the forks pool's
// execArgv, the only pool this config uses.
const rpcTimeoutPreload = pathToFileURL(path.resolve(__dirname, 'scripts/vitestRpcTimeout.register.mjs')).href
const execArgv = [...storageArgv, '--import', rpcTimeoutPreload]

// @vitejs/plugin-react is typed against the app's own vite install while
// vitest/config resolves a nested one, so the identical plugin object fails
// structural assignability across the two installs. Every test run exercises
// it, so the cast only reconciles the two type views.
const reactPlugin = react() as unknown as NonNullable<ViteUserConfig['plugins']>

export default defineConfig({
  plugins: [reactPlugin],
  // `node_modules` is symlinked into every worktree, so the default dep cache
  // (`node_modules/.vite`) is shared by all of them: a sibling worktree's
  // concurrent run rewrites `deps_ssr/*.js` under this one and an import fails
  // mid-run, which costs a whole suite rerun. Each tree keeps its own cache
  // under its gitignored tmp/ instead. This is Vite's option, not vitest's.
  cacheDir: path.resolve(__dirname, '../tmp/vite-cache'),
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  // The jsdom project loads modules behind the dev server's file fence, so the
  // gallery page tests need design/ opened as vite.config.ts does. A worktree's
  // `node_modules` is a symlink, so its real path is opened too.
  server: {
    fs: {
      allow: [
        searchForWorkspaceRoot(process.cwd()),
        path.resolve(__dirname, '..', 'design'),
        realpathSync(path.resolve(__dirname, 'node_modules')),
      ],
    },
  },
  test: {
    globals: true,
    setupFiles: ['src/test-setup.ts'],
    testTimeout: ci ? 180000 : undefined,
    hookTimeout: ci ? 300000 : undefined,
    // Isolation is what keeps each fork's memory bounded: it tears each file's
    // OCC kernel down with its module registry. Running with `isolate: false` lets
    // those heaps accumulate per worker without limit until the host OOMs, so
    // the flag is not an option here however tempting the saved WASM compiles.
    poolOptions: { forks: { maxForks: forks, execArgv } },
    // Isolation also means every file re-imports its whole graph in a fresh
    // process. mathjs is ~1,260 ESM modules that evalExpr (and through it
    // docSchema, so nearly every file) loads at module scope: ~0.7 s per file
    // as loose modules, about a third of that pre-bundled into one. Both
    // transform modes, since the jsdom project runs in `web` mode.
    deps: {
      optimizer: {
        ssr: { enabled: true, include: ['mathjs'] },
        web: { enabled: true, include: ['mathjs'] },
      },
    },
    // A jsdom environment costs ~0.4 s per file, and most logic tests never
    // touch the DOM (the frontend goal: delete the Viewport and the logic
    // still passes). So .ts files run in node and .tsx files in jsdom; a .ts
    // file that needs the DOM opts in with `// @vitest-environment jsdom`.
    projects: [
      { extends: true, test: { name: 'node', environment: 'node', include: ['src/**/*.test.ts'] } },
      { extends: true, test: { name: 'jsdom', environment: 'jsdom', include: ['src/**/*.test.tsx'] } },
      // Main-process tests are plain Node tests: they must not inherit the
      // app setup file, which loads WASM builds and jsdom test helpers.
      {
        test: {
          name: 'electron',
          environment: 'node',
          setupFiles: [],
          include: ['electron/**/*.test.ts'],
        },
      },
    ],
  },
})
