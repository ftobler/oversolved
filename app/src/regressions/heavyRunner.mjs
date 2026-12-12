/**
 * Forked-process runner for a heavy regression case (see heavyBuild.ts). Started
 * with --experimental-strip-types and --import of the `@/` alias hooks, the same
 * child shape kernel/solveTimeout.ts uses, so it can import the source tree
 * without vitest or a build step.
 *
 * It installs the node loaders the kernel needs (OCC, the Rust sketch solver and
 * its topology/profile-loop packages, the sheet packages) exactly like
 * solveTimeout.runner.mjs, builds one case through buildRegression, and sends
 * the RegressionBuild back over IPC.
 */

// The document package is a Rust load gate, not the OCC one: the headless
// entries install it through the same script the drive CLI and the regressions
// script import for its side effect.
import '../../scripts/installDocWasm.ts'
import { buildRegression } from '@/regressions/run'
import { setOccLoader } from '@/kernel/solveLocally'
import { loadOcc } from '@/kernel/occ/loadOcc'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { loadProfileLoops } from '@/wasm-kernel/loadProfileLoops'
import { loadSheetRecognize, loadSheetCodes, loadSheetFlatDxf } from '@/wasm-kernel/loadSheet'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import { setProfileLoopsBytes } from '@/wasm-kernel/profileLoops'
import { setSheetRecognizeBytes, setSheetCodesBytes, setSheetFlatDxfBytes } from '@/kernel/sheet/sheetCore'
import { extractErrorMessage } from '@/kernel/errors'

setOccLoader(loadOcc)
setSketchSolver(loadSolver())
setSketchTopology(loadTopology())
setProfileLoopsBytes(loadProfileLoops())
setSheetRecognizeBytes(loadSheetRecognize())
setSheetCodesBytes(loadSheetCodes())
setSheetFlatDxfBytes(loadSheetFlatDxf())

process.on('message', async ({ name, recipe, names }) => {
  try {
    process.send?.({ ok: true, build: await buildRegression(name, recipe, { names }) })
  } catch (e) {
    process.send?.({ ok: false, error: extractErrorMessage(e) })
  }
})
