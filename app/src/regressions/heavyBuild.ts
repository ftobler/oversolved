/**
 * Build a heavy regression case in a forked node process.
 *
 * The corpus suite builds a case in its own fork, and `test-setup.ts` fails a
 * test that holds the event loop past 30 s without a macrotask. A document whose
 * ONE synchronous kernel call is longer than that cannot be split: OCCT's call
 * is not interruptible. The delete_face after a chamfer on `kiste.yaml` was 16 s
 * idle and over 30 s on a contended box at upstream's extension length; delete
 * face's scale ladder makes it 0.6 s, and the case keeps the flag so a ladder
 * that falls back to upstream's length fails by its measures, not by starving
 * the in-process suite's guard. So the build runs in a child
 * started the same way `kernel/solveTimeout.ts` starts its solve child
 * (`--experimental-strip-types` plus the `@/` alias hooks); the parent awaits
 * IPC, and the child's `RegressionBuild` crosses back as plain data for
 * `compareRegressionBuild`.
 *
 * Node-only, imported by the corpus meta suite and the corpus test, never by the
 * app.
 */

import { fork, type ChildProcess } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'
import { partSpecFromText } from '@/utils/partExport'
import {
  assertCaseFeatureIds, compareRegressionBuild, recipeFeatureIds,
  type RegressionBuild, type RegressionRun,
} from './run'
import type { RegressionCase } from './corpus'

/**
 * The child's Node flags. Not `childExecArgv()` from kernel/solveTimeout: the
 * corpus build imports the part loader through `utils/partExport`, which reaches
 * `recovery/version`'s `import.meta.env`, so the child needs the drive surface's
 * env shim as well as the `@/` alias. `scripts/driveCli.register.mjs` is exactly
 * that pair (the regressions script itself starts with it).
 */
function heavyChildExecArgv(): string[] {
  return [
    '--experimental-strip-types',
    '--import',
    pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../scripts/driveCli.register.mjs')).href,
  ]
}

// The headroom a contended box needs for the long call plus OCC's cold start in
// the child; a hang in the kernel still ends the test instead of wedging it.
const HEAVY_TIMEOUT_MS = 300_000

function runnerPath(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'heavyRunner.mjs')
}

/**
 * Build one case in a forked child and resolve its `RegressionBuild`. Rejects
 * with the child's message on a build error, on a timeout, or when the child
 * dies without answering.
 */
export function buildRegressionInChild(
  name: string,
  recipe: string,
  options: { names?: boolean } = {},
): Promise<RegressionBuild> {
  return new Promise<RegressionBuild>((resolve, reject) => {
    let settled = false
    const child: ChildProcess = fork(runnerPath(), [], {
      execArgv: heavyChildExecArgv(),
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    })
    const finish = (err: Error | null, build?: RegressionBuild): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.kill('SIGKILL')
      if (err !== null) reject(err)
      else resolve(build as RegressionBuild)
    }
    const timer = setTimeout(
      () => finish(new Error(`heavy regression ${name} timed out after ${HEAVY_TIMEOUT_MS} ms`)),
      HEAVY_TIMEOUT_MS,
    )
    child.on('message', (msg: unknown) => {
      const reply = msg as { ok?: boolean; build?: RegressionBuild; error?: string }
      if (reply.ok === true) finish(null, reply.build)
      else finish(new Error(`heavy regression ${name}: ${reply.error ?? 'the child returned no build'}`))
    })
    child.on('error', (e: Error) => finish(new Error(`heavy regression ${name}: child error: ${e.message}`)))
    child.on('exit', (code: number | null) => {
      finish(new Error(`heavy regression ${name}: child exited with code ${code ?? 'unknown'}`))
    })
    child.send({ name, recipe, names: options.names === true })
  })
}

/**
 * Build and compare a heavy case in the child, with the same rows an in-process
 * run reports. The feature-id cross-check runs here, before the child is spent.
 */
export async function runRegressionCaseInChild(regressionCase: RegressionCase): Promise<RegressionRun> {
  const featureIds = recipeFeatureIds(partSpecFromText(regressionCase.recipe))
  assertCaseFeatureIds(regressionCase, featureIds)
  const build = await buildRegressionInChild(regressionCase.name, regressionCase.recipe, {
    names: regressionCase.checks.names === true,
  })
  return compareRegressionBuild(regressionCase, featureIds, build)
}
