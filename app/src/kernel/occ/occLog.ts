/**
 * The sink for OCCT's own console output (`print` / `printErr` in the factory
 * config). The pinned build prints STEP writer reports and other diagnostics
 * straight to stdout/stderr through Emscripten's default printers, which
 * would otherwise reach `console.log`/`console.error` with no user action
 * (the Worker's idle warm-up writes a STEP file on start).
 *
 * Every line lands in a bounded ring for diagnostics, while the console stays
 * quiet unless the opt-in echo is on. The ring is per JS context: the Worker
 * keeps its own and does not relay it to the main thread. The echo is a plain
 * flag: Node reads `OVERSOLVED_OCC_LOG=1`, the browser store updates it through
 * [[setOccLogEcho]], and the Worker gets it from the client's init message. No
 * OCCT error handling changes here: exceptions still throw through the binding.
 */

/** How many trailing lines the ring keeps. */
export const OCC_LOG_LIMIT = 200

const ring: string[] = []
const echoListeners = new Set<(enabled: boolean) => void>()
let echoOverride: boolean | null = null

/** Set the explicit echo flag (browser store toggle, Worker init, tests). */
export function setOccLogEcho(enabled: boolean): void {
  echoOverride = enabled
  for (const listener of echoListeners) listener(enabled)
}

/** Subscribe to explicit echo changes, so the Worker client can relay them. */
export function subscribeOccLogEcho(listener: (enabled: boolean) => void): () => void {
  echoListeners.add(listener)
  return () => { echoListeners.delete(listener) }
}

/** Node's opt-in environment switch, read at print time so a test can stub it. */
function envEchoEnabled(): boolean {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
  return proc?.env?.OVERSOLVED_OCC_LOG === '1'
}

/** Whether a line would echo to the console right now. */
export function occLogEchoEnabled(): boolean {
  return echoOverride ?? envEchoEnabled()
}

function record(line: string): string {
  const text = String(line)
  ring.push(text)
  if (ring.length > OCC_LOG_LIMIT) ring.splice(0, ring.length - OCC_LOG_LIMIT)
  return text
}

/** Emscripten `Module.print`: keep the line in the ring, echo to debug when opted in. */
export function occPrint(line: string): void {
  const text = record(line)
  if (occLogEchoEnabled()) console.debug(text)
}

/** Emscripten `Module.printErr`: keep the line in the ring, echo to warn when opted in. */
export function occPrintErr(line: string): void {
  const text = record(line)
  if (occLogEchoEnabled()) console.warn(text)
}

/** The bounded ring of recent OCCT lines, oldest first. */
export function recentOccLog(): string[] {
  return [...ring]
}
