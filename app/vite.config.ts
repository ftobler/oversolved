import path from 'path'
import { defineConfig, searchForWorkspaceRoot } from 'vite'
import react from '@vitejs/plugin-react'
import { loadDotenv } from './scripts/forkBudget.mjs'
import { devServerHmr } from './scripts/devHmr.mjs'

// https://vite.dev/config/
//
// No dev-server proxy: the app talks to nothing but the browser it runs in
// (IndexedDB for storage, WASM workers for compute), so `vite dev` serves the
// whole application and there is no second process to forward to.
export default defineConfig({
  plugins: [react()],

  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },

  // The dev-only design gallery (/brand) reads its study straight from design/,
  // outside this root. Only that folder is opened, never the repo root: a wider
  // allow would also serve .env and the worktrees.
  //
  // `OVERSOLVED_DEV_HMR=0` in the environment or the gitignored .env turns hot
  // updates off, so a code change waits for a deliberate reload instead of
  // swapping code under an open editor.
  server: {
    // The live MCP bridge pins the dev origin (5173) in its Origin allowlist,
    // so Vite must not silently move to the next free port.
    port: 5173,
    strictPort: true,
    ...devServerHmr({ env: process.env, dotenv: loadDotenv(__dirname) }),
    fs: {
      allow: [
        searchForWorkspaceRoot(process.cwd()),
        path.resolve(__dirname, '..', 'design'),
      ],
    },
  },

  build: {
    chunkSizeWarningLimit: 2000,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/three') || id.includes('node_modules/@react-three')) return 'three'
          if (id.includes('node_modules/react') || id.includes('node_modules/zustand')) return 'vendor'
        },
      },
    },
  },
})
