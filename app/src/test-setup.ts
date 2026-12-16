import '@testing-library/jest-dom'
import { afterEach, beforeEach, expect } from 'vitest'

// Drive the whole node suite through the Rust/WASM area builder (the same path
// the browser runs), not the TS fallback. Resolves null on a fresh checkout
// (no `just wasm`), in which case solveSketch falls back to TS detectTopology.
//
// The profile-loop facade is installed here, at setup-file evaluation, because
// some suites sample a loop BEFORE the first per-test hook: `postRegister`'s
// fixture sweep runs at describe collection, and `measureReal` solves in
// `beforeAll`. A beforeEach-only install left both on the throwing facade.
const [{ setProfileLoopsBytes }, { loadProfileLoops }, { setSheetRecognizeBytes, setSheetCodesBytes, setSheetFlatDxfBytes }, { loadSheetRecognize, loadSheetCodes, loadSheetFlatDxf }] = await Promise.all([
  import('./wasm-kernel/profileLoops'),
  import('./wasm-kernel/loadProfileLoops'),
  import('./kernel/sheet/sheetCore'),
  import('./wasm-kernel/loadSheet'),
])
setProfileLoopsBytes(loadProfileLoops())
setSheetRecognizeBytes(loadSheetRecognize())
setSheetCodesBytes(loadSheetCodes())
setSheetFlatDxfBytes(loadSheetFlatDxf())

// Topology is wired in a beforeEach via DYNAMIC import (not a static top-level
// import) so `sketch.ts`/`solverWasm` are evaluated inside each test's mocked
// module context -- a static import here would pre-evaluate them before a test's
// `vi.mock('@/wasm-kernel/solverWasm', ...)` could intercept. It runs after the
// test's own resetSketchSolver (which preserves the topology loader), so the
// Rust path stays wired for the solve.
const { installPartLoadWasm } = await import('./persistence/partLoad')
const { installAssemblyWasm } = await import('./session/assemblyEngine')
const { loadDocWasmNode } = await import('./wasm-kernel/loadDocWasmNode')
// The document load gate and the assembly session are Rust now, so every suite
// that opens either needs the Node build. A fresh checkout without `just wasm`
// leaves the parts uninstalled and the caller reports its own named refusal
// rather than silently using a TS twin.
const docWasmNode = loadDocWasmNode()
installPartLoadWasm(docWasmNode)
installAssemblyWasm(docWasmNode)
beforeEach(async () => {
  const [{ setSketchTopology }, { loadTopology }] = await Promise.all([
    import('./kernel/features/sketch'),
    import('./wasm-kernel/loadTopology'),
  ])
  setSketchTopology(loadTopology())
  // Re-install after a test's own reset/trap-recovery hook may have cleared it.
  setProfileLoopsBytes(loadProfileLoops())
  setSheetRecognizeBytes(loadSheetRecognize())
  setSheetCodesBytes(loadSheetCodes())
  setSheetFlatDxfBytes(loadSheetFlatDxf())
})

// Event-loop starvation watchdog. A test that awaits only settled promises
// (the real kernel is synchronous WASM behind async signatures) never lets the
// fork read its RPC replies, and past the worker RPC timeout the run dies with
// an unattributed `Timeout calling "onTaskUpdate"` although every test passed.
// A ticking interval measures the longest gap per test. Locally a gap past 30 s
// fails the test by name, so starvation is caught on a fast box long before the
// runner's 120 s budget (scripts/vitestRpcTimeout.loader.mjs doubles vitest 3's
// 60 s); under CI, where load stretches every gap, it only warns, naming the
// test the timeout came from.
// The clock and the interval are captured before any test can fake them.
const STALL_LIMIT_MS = 30_000
// Opt-in name-and-gap report for every test past this threshold, so the next
// one can be found before it hits the 30 s limit under load:
// STALL_REPORT_MS=10000 npx vitest run. Unset (or malformed) disables it.
function stallReportThreshold(): number | null {
  const raw = import.meta.env.STALL_REPORT_MS as string | undefined
  if (raw === undefined || raw.trim() === '') return null
  const ms = Number(raw)
  return Number.isFinite(ms) && ms > 0 ? ms : null
}
const STALL_REPORT_MS = stallReportThreshold()
const realNow = performance.now.bind(performance)
let lastTick = realNow()
let worstGap = 0
setInterval(() => {
  const now = realNow()
  worstGap = Math.max(worstGap, now - lastTick)
  lastTick = now
}, 100).unref()
beforeEach(() => {
  lastTick = realNow()
  worstGap = 0
})
afterEach(() => {
  const gap = Math.round(Math.max(worstGap, realNow() - lastTick))
  const name = expect.getState().currentTestName
  if (STALL_REPORT_MS !== null && gap > STALL_REPORT_MS) {
    console.log(`[stall-report] ${name}: held the event loop for ${gap} ms without a macrotask (report threshold ${STALL_REPORT_MS} ms)`)
  }
  if (gap <= STALL_LIMIT_MS) return
  const message = `held the event loop for ${gap} ms without a macrotask (limit ${STALL_LIMIT_MS} ms); `
    + 'await yieldToEventLoop() (src/testing/yieldToEventLoop.ts) between builds'
  if (import.meta.env.CI) console.warn(`[stall] ${name}: ${message}`)
  else throw new Error(message)
})

if (typeof ResizeObserver === 'undefined') {
  class ResizeObserverMock {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.ResizeObserver = ResizeObserverMock as unknown as typeof ResizeObserver
}
