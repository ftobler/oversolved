// The dev server's hot-update switch, as one pure function so vite.config.ts
// and its test agree. OVERSOLVED_DEV_HMR=0 turns HMR off, which is what a long
// agent run wants: code then changes only on a deliberate reload, never under an
// open editor.
//
// The value comes from the environment first, then from the gitignored
// repo-root .env the machine budget already reads (OVERSOLVED_CPUS, see
// "Machine budget" in AGENTS.md), so one file covers both settings.

const OFF = new Set(['0', 'false', 'off'])

/**
 * The `hmr` field of the dev server's options: `{ hmr: false }` when
 * OVERSOLVED_DEV_HMR asks for it, `{ hmr: true }` (Vite's own default)
 * otherwise. `env` is the process environment, `dotenv` the parsed .env.
 */
export function devServerHmr({ env = {}, dotenv = {} } = {}) {
  const raw = env.OVERSOLVED_DEV_HMR ?? dotenv.OVERSOLVED_DEV_HMR
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  return { hmr: !OFF.has(value) }
}
