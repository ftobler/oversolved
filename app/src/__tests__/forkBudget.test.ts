// @vitest-environment node
// The fork pool's width is the one number that decides how much of a host a run
// claims, and it used to be computed inline in vitest.config.ts where no test
// could reach it. These cases pin the default (half the host's CPUs), a set
// budget as the width itself, and the .env lookup the config shares with just.
import { describe, it, expect, afterAll, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { findDotenv, loadDotenv, maxForks, parseDotenv } from '../../scripts/forkBudget.mjs'

const FRONTEND = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const TEMP_ROOTS: string[] = []

// Temp dirs live under the project's own tmp/ (gitignored), never system /tmp.
function tempRoot(): string {
  mkdirSync(join(FRONTEND, '..', 'tmp'), { recursive: true })
  const root = mkdtempSync(join(FRONTEND, '..', 'tmp', 'fork-budget-'))
  TEMP_ROOTS.push(root)
  return root
}

afterAll(() => {
  for (const root of TEMP_ROOTS) rmSync(root, { recursive: true, force: true })
})

const machine = (cpus: number) => ({ cpus })

describe('maxForks without a budget', () => {
  it('uses half the host CPUs, never more', () => {
    const cases: Array<[number, number]> = [
      // CPUs, expected forks: floor(cpus / 2), with one fork as the floor.
      [36, 18],
      [12, 6],
      [8, 4],
      [4, 2],
      [2, 1],
      [1, 1],
    ]
    for (const [cpus, expected] of cases) {
      expect(maxForks(machine(cpus)), `${cpus} CPUs`).toBe(expected)
    }
  })

  it('has no width cap beyond the CPU count', () => {
    // A wide box keeps its half-width; nothing pins it to a small constant.
    expect(maxForks(machine(64))).toBe(32)
  })

  it('falls back to one fork when the CPU count is not usable', () => {
    expect(maxForks(machine(Number.NaN))).toBe(1)
    expect(maxForks(machine(Number.POSITIVE_INFINITY))).toBe(1)
  })
})

describe('maxForks with a machine budget', () => {
  it('uses the budget as the pool width', () => {
    expect(maxForks({ ...machine(36), env: { OVERSOLVED_CPUS: '36' } })).toBe(36)
    expect(maxForks({ ...machine(36), dotenv: { OVERSOLVED_CPUS: '36' } })).toBe(36)
  })

  it('does not clamp the budget to half the CPUs', () => {
    expect(maxForks({ ...machine(4), env: { OVERSOLVED_CPUS: '32' } })).toBe(32)
  })

  it('lowers the pool when the budget is below the default', () => {
    expect(maxForks({ ...machine(12), env: { OVERSOLVED_CPUS: '2' } })).toBe(2)
  })

  it('ignores a budget that is not a positive integer, with one warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      for (const value of ['0', '-1', 'abc', '', '2.5', '  ']) {
        expect(maxForks({ ...machine(4), env: { OVERSOLVED_CPUS: value } }), value).toBe(2)
      }
      expect(warn).toHaveBeenCalledTimes(6)
      expect(String(warn.mock.calls[0][0])).toContain('OVERSOLVED_CPUS=0')
    } finally {
      warn.mockRestore()
    }
  })

  it('never returns less than one fork', () => {
    expect(maxForks({ ...machine(1), env: { OVERSOLVED_CPUS: '1' } })).toBe(1)
  })
})

describe('maxForks precedence', () => {
  it('lets VITEST_MAX_FORKS widen past the CPU-derived default', () => {
    expect(maxForks({ ...machine(4), env: { VITEST_MAX_FORKS: '12' } })).toBe(12)
  })

  it('lets VITEST_MAX_FORKS beat a budget from the environment', () => {
    const env = { VITEST_MAX_FORKS: '3', OVERSOLVED_CPUS: '2' }
    expect(maxForks({ ...machine(12), env })).toBe(3)
  })

  it('lets VITEST_MAX_FORKS beat a wide budget', () => {
    const env = { VITEST_MAX_FORKS: '8', OVERSOLVED_CPUS: '36' }
    expect(maxForks({ ...machine(36), env })).toBe(8)
  })

  it('lets VITEST_MAX_FORKS beat a budget from the .env', () => {
    const env = { VITEST_MAX_FORKS: '3' }
    const dotenv = { OVERSOLVED_CPUS: '2' }
    expect(maxForks({ ...machine(12), env, dotenv })).toBe(3)
  })

  it('prefers the environment budget over the .env one', () => {
    const env = { OVERSOLVED_CPUS: '2' }
    const dotenv = { OVERSOLVED_CPUS: '4' }
    expect(maxForks({ ...machine(12), env, dotenv })).toBe(2)
  })

  it('uses the .env budget when the environment has none', () => {
    expect(maxForks({ ...machine(12), dotenv: { OVERSOLVED_CPUS: '3' } })).toBe(3)
  })
})

describe('parseDotenv', () => {
  it('reads assignments, skipping comments and blank lines', () => {
    const text = ['# a comment', '', 'OVERSOLVED_CPUS=4', '  # indented comment', 'OTHER=x'].join('\n')
    expect(parseDotenv(text)).toEqual({ OVERSOLVED_CPUS: '4', OTHER: 'x' })
  })

  it('trims spaces around the key and the value', () => {
    expect(parseDotenv('OVERSOLVED_CPUS =  4  \n')).toEqual({ OVERSOLVED_CPUS: '4' })
  })

  it('leaves quotes alone rather than inventing shell rules', () => {
    expect(parseDotenv('OVERSOLVED_CPUS="4"\n')).toEqual({ OVERSOLVED_CPUS: '"4"' })
  })

  it('keeps the last assignment of a repeated key', () => {
    expect(parseDotenv('OVERSOLVED_CPUS=2\nOVERSOLVED_CPUS=4\n')).toEqual({ OVERSOLVED_CPUS: '4' })
  })

  it('ignores lines that are not assignments', () => {
    expect(parseDotenv('not an assignment\n=4\nOVERSOLVED_CPUS=4')).toEqual({ OVERSOLVED_CPUS: '4' })
  })
})

describe('findDotenv and loadDotenv', () => {
  it('finds a .env two directories up and lets a nearer one win', () => {
    const root = tempRoot()
    const deep = join(root, 'a', 'b')
    mkdirSync(deep, { recursive: true })
    writeFileSync(join(root, '.env'), 'OVERSOLVED_CPUS=6\n')

    expect(findDotenv(deep)).toBe(join(root, '.env'))
    expect(loadDotenv(deep)).toEqual({ OVERSOLVED_CPUS: '6' })

    writeFileSync(join(root, 'a', '.env'), 'OVERSOLVED_CPUS=2\n')
    expect(findDotenv(deep)).toBe(join(root, 'a', '.env'))
    expect(loadDotenv(deep)).toEqual({ OVERSOLVED_CPUS: '2' })
  })

  it('reads the .env the config walks up to', () => {
    // The loaded file is what the config feeds maxForks, so the pair is what a
    // direct `npx vitest` sees without going through just.
    const root = tempRoot()
    writeFileSync(join(root, '.env'), '# machine budget\nOVERSOLVED_CPUS=2\n')
    const env = {}
    expect(maxForks({ ...machine(12), env, dotenv: loadDotenv(root) })).toBe(2)
  })
})
