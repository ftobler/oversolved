// The vitest fork pool's width, as one pure function so vitest.config.ts and its
// test agree, so the computation can be exercised without spawning a run, and so
// the per-run machine budget (OVERSOLVED_CPUS, see "Machine budget" in
// AGENTS.md) can lower it.
//
// Vitest sizes the pool by core count. The `*Real.test.ts` files each
// instantiate their own OCC WASM kernel, so peak memory tracks the fork count,
// not the test count: measured across the full suite, a fork costs ~0.5 GB
// fixed plus ~0.75 GB (1 fork 1.2 GB, 2 forks 2.0 GB, 3 forks 2.6 GB,
// 6 forks 5.0 GB). A core-count pool therefore reserves far more than a
// memory-tight runner has, and that runner swaps itself to a standstill: the run
// dies with an unattributable "Channel closed" (ERR_IPC_CHANNEL_CLOSED) rejection
// as a worker is OOM-killed rather than with a test failure. Raising timeouts
// does not fix that; it only lengthens the thrash.
//
// So the pool is bounded by CPU *and* by memory, whichever is lower. Neither
// alone is enough: a core-rich, memory-poor box would OOM, and a memory-rich,
// core-poor one would over-subscribe cores. The machine budget joins both.
//
// Neither of those two caps can see sibling runs on the same host: several of
// them each read the same totals and each claim the maximum. That is what the
// budget is for, and an explicit VITEST_MAX_FORKS still overrides it.

import fs from 'node:fs'
import path from 'node:path'

const GIB = 1024 ** 3

// The per-fork budget is deliberately above the measured figure, and a fork's
// worth is held back for the OS and the runner agent, because overshooting costs
// a swap death spiral while undershooting only costs wall-clock.
const FORK_BUDGET_GIB = 1.0
const RESERVE_GIB = 1.5

// The pool has never gone wider than this. Past it the forks spend their time
// contending and the wall-clock gain is gone.
const MAX_FORKS = 6

/** A positive integer from an environment value, or null when it is not one. */
function positiveInteger(raw) {
  if (typeof raw !== 'string') return null
  const value = Number(raw.trim())
  return Number.isInteger(value) && value > 0 ? value : null
}

/**
 * The fork count for one run: the lowest of the CPU cap, the memory cap and the
 * machine budget, never below one.
 *
 * `env` is the process environment, `dotenv` the parsed repo-root `.env`.
 * VITEST_MAX_FORKS wins outright from either, because the recipe that sets it
 * is already reasoning about its own child processes. `cpus` and `totalMem`
 * are passed in rather than read here so a test can state a machine exactly:
 * the caller reads them from os.availableParallelism(), which follows the CPU
 * affinity mask, so a cpuset-limited container is seen correctly (a CFS
 * bandwidth quota is invisible to it, so cap such a runner with a cpuset or
 * VITEST_MAX_FORKS), and from os.totalmem(), which reads the cgroup limit under
 * lxcfs so a memory-capped container sizes itself correctly.
 */
export function maxForks({ env = {}, cpus, totalMem, dotenv = {} }) {
  const explicit = positiveInteger(env.VITEST_MAX_FORKS ?? dotenv.VITEST_MAX_FORKS)
  if (explicit !== null) return explicit

  const memForks = Math.floor((totalMem / GIB - RESERVE_GIB) / FORK_BUDGET_GIB)
  const caps = [MAX_FORKS, cpus, memForks]

  // An absent or malformed budget is no budget at all: the caps above are
  // exactly what the run got before the file existed. A malformed one is worth
  // one line because a typo would otherwise silently leave the gate at full
  // width; `just` prints the same warning from machine-budget.sh.
  const rawBudget = env.OVERSOLVED_CPUS ?? dotenv.OVERSOLVED_CPUS
  const budget = positiveInteger(rawBudget)
  if (budget !== null) {
    caps.push(budget)
  } else if (rawBudget !== undefined) {
    warnInvalidBudget(rawBudget)
  }

  return Math.max(1, Math.min(...caps))
}

const warnedBudgets = new Set()

function warnInvalidBudget(raw) {
  if (warnedBudgets.has(raw)) return
  warnedBudgets.add(raw)
  console.warn(`warning: ignoring OVERSOLVED_CPUS=${raw}, it is not a positive integer`)
}

/**
 * KEY=VALUE lines to an object: comments and blank lines are skipped, spaces
 * around the `=` are trimmed, quotes are left alone (this is not a shell and
 * has no quoting rules), and the last assignment of a key wins.
 */
export function parseDotenv(text) {
  const values = {}
  for (const line of text.split(/\r?\n/)) {
    const entry = line.trim()
    if (entry === '' || entry.startsWith('#')) continue
    const split = entry.indexOf('=')
    if (split <= 0) continue
    const key = entry.slice(0, split).trim()
    if (key !== '') values[key] = entry.slice(split + 1).trim()
  }
  return values
}

/**
 * The `.env` a run should read: the nearest one at or above `startDir`, the same
 * lookup just does from the justfile. Walking up is what lets one file at the
 * repo root cover a worktree, whose root is several directories below it.
 */
export function findDotenv(startDir) {
  let dir = path.resolve(startDir)
  for (;;) {
    const candidate = path.join(dir, '.env')
    if (fs.existsSync(candidate)) return candidate
    const parent = path.dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

/** The nearest `.env` parsed, or nothing when there is none. */
export function loadDotenv(startDir) {
  const file = findDotenv(startDir)
  return file === null ? {} : parseDotenv(fs.readFileSync(file, 'utf8'))
}
