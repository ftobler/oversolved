// The vitest fork pool's width, as one pure function so vitest.config.ts and its
// test agree, so the computation can be exercised without spawning a run, and so
// the per-run machine budget (OVERSOLVED_CPUS, see "Machine budget" in
// AGENTS.md) can lower it.
//
// Without a budget the pool is half the host's CPUs. A full-width pool on a
// wide box only makes the forks contend for the same cores, so half is the
// default on every host and there is no further cap on it. The budget is what a
// run uses when several of them share a host: this function cannot see siblings,
// so each run is told how much of the machine it may claim. An explicit
// VITEST_MAX_FORKS still overrides both, because the recipe that sets it is
// already reasoning about its own child processes.

import fs from 'node:fs'
import path from 'node:path'

/** A positive integer from an environment value, or null when it is not one. */
function positiveInteger(raw) {
  if (typeof raw !== 'string') return null
  const value = Number(raw.trim())
  return Number.isInteger(value) && value > 0 ? value : null
}

/**
 * The fork count for one run: half the host's CPUs, lowered by the machine
 * budget when one is set, never below one.
 *
 * `env` is the process environment, `dotenv` the parsed repo-root `.env`.
 * VITEST_MAX_FORKS wins outright from either. `cpus` is passed in rather than
 * read here so a test can state a machine exactly: the caller reads it from
 * os.availableParallelism(), which follows the CPU affinity mask, so a
 * cpuset-limited container is seen correctly (a CFS bandwidth quota is
 * invisible to it, so cap such a runner with a cpuset or VITEST_MAX_FORKS).
 */
export function maxForks({ env = {}, cpus, dotenv = {} }) {
  const explicit = positiveInteger(env.VITEST_MAX_FORKS ?? dotenv.VITEST_MAX_FORKS)
  if (explicit !== null) return explicit

  const caps = [Number.isFinite(cpus) ? Math.floor(cpus / 2) : 1]

  // An absent or malformed budget is no budget at all: the default above stands.
  // A malformed one is worth one line because a typo would otherwise silently
  // leave the gate at full width; `just` prints the same warning from
  // machine-budget.sh.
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
