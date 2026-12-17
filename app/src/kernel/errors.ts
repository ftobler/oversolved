// Normalize an unknown thrown value into a human-readable message. Errors keep
// their message; anything else is stringified.
//
// The "anything else" case is not hypothetical here: a C++ throw crossing out of
// the OCC wasm module arrives as a `WebAssembly.Exception` (the build uses wasm
// exception handling), which stringifies to nothing useful, and a kernel refusal
// once reached the user as a red feature reading a bare number.
// `extractOccErrorMessage` recovers the C++ type and message from it; plain
// `extractErrorMessage` at least says what it is. A bare number is still
// described, for a module built with emscripten's JS exception emulation.
export function extractErrorMessage(e: unknown): string {
  if (e instanceof Error) return e.message
  if (isWasmException(e)) return describeWasmException()
  if (typeof e === 'number') return describeThrownPointer(e)
  return String(e)
}

/** The message every recovered kernel fault carries, so a caller can tell a
 *  trap that was retried from a document that simply failed to build. */
export const KERNEL_FAULT_PREFIX = 'kernel fault'

/**
 * A required pick the author has not made yet. The leaf throws this instead of
 * a plain solve error so the builder can record the incomplete `needs_pick`
 * status: the message stays the kernel's own words for the tree hover, the
 * drive problem row and tests, while the feature is incomplete rather than
 * failed.
 */
export class NeedsPickError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'NeedsPickError'
  }
}

/**
 * A fuse or cut whose result the kernel cannot vouch for, named by the body it
 * would have changed. `detail` is the measured reason (BooleanSoundnessError's
 * detail) for the kernel log and the tests; the message is the sentence a
 * person reads. The builder prefixes the feature kind and the body's display
 * name, so the body id never reaches the user.
 */
export class UnsoundResultRefusal extends Error {
  readonly partId: string
  readonly detail: string

  constructor(partId: string, detail: string) {
    super('the result is not a valid solid; the build was refused')
    this.name = 'UnsoundResultRefusal'
    this.partId = partId
    this.detail = detail
  }
}

/**
 * Selector-ready elements a feature refusal can name. The kernel's own refusal
 * carries canonical element indices, so the throwing leaf maps them to the
 * construction UUID query strings a caller can paste into a later feature. The
 * channel is structural (`Error.hint`) so a leaf can attach it without the
 * builder importing that leaf's module.
 */
export interface RefusalHint {
  // The refusal's code, when the throwing leaf knows it; a consumer that offers
  // a fix (the Convert form's rip chips) reads it to show only its own refusal.
  code?: string
  // Every named element, faces then edges, as selector-ready query strings.
  queries: string[]
  faces: string[]
  edges: string[]
}

function stringList(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
    ? value as string[]
    : null
}

/** Read a structural refusal hint off an unknown value, or undefined when it
 *  is absent or malformed. */
export function refusalHintOf(value: unknown): RefusalHint | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const record = value as { code?: unknown; queries?: unknown; faces?: unknown; edges?: unknown }
  const queries = stringList(record.queries)
  const faces = stringList(record.faces)
  const edges = stringList(record.edges)
  if (queries === null || faces === null || edges === null) return undefined
  return {
    ...(typeof record.code === 'string' && { code: record.code }),
    queries, faces, edges,
  }
}

/**
 * A solve that stopped between two features because a newer solve made it
 * stale (`solveLocally`'s `shouldAbort`). The engine kept the checkpoints it
 * finished as the next solve's prevState; the Worker answers the request with
 * `SUPERSEDED_ERROR`, the same benign reply a dropped queued solve gets.
 */
export class SolveSuperseded extends Error {
  constructor() {
    super('solve superseded: stopped at a feature boundary for a newer solve')
    this.name = 'SolveSuperseded'
  }
}

/**
 * A WASM trap that escaped the kernel. The heap is undefined after one of
 * these: C++ stack unwinding did not run, so the module has been discarded and
 * the next call loads a fresh one. This is not a document failure; a retry may
 * still succeed, which is why `solveLocally` tries once before letting it out.
 */
export class KernelFault extends Error {
  readonly detail: string
  /** Whether the trap's modules were replaced before this fault was raised.
   *  False means the next call can still find the dead instance; the MCP host
   *  carries this across the thread and answers it by dropping the worker
   *  (`drive/kernelHost.ts`), so recovery never depends on matching the
   *  message. */
  readonly reloaded: boolean

  constructor(detail: string, reloaded = true) {
    super(reloaded
      ? `${KERNEL_FAULT_PREFIX}: ${detail}; the kernel was reloaded`
      : `${KERNEL_FAULT_PREFIX}: ${detail}`)
    this.name = 'KernelFault'
    this.detail = detail
    this.reloaded = reloaded
  }
}

/**
 * An export asked for a body id the build does not have. The id came from the
 * request, not from the document, so the MCP host answers it as a tool failure
 * naming the live bodies rather than as an internal error.
 */
export class ExportSelectionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ExportSelectionError'
  }
}

/**
 * Whether a throw is a WASM trap rather than a document/build error.
 *
 * `WebAssembly.RuntimeError` is the out-of-bounds/unreachable case this fix was
 * written for. Emscripten's `abort()` either throws the same RuntimeError or an
 * `ExitStatus`, depending on the build and abort flags, and a build without
 * exception catching can surface it as a plain Error whose message names the
 * abort; all of those mean the module cannot be trusted. A C++ exception
 * crossing out of OCC arrives as a `WebAssembly.Exception` (see
 * `extractErrorMessage`) and is deliberately NOT a trap: C++ unwinding ran, so
 * the module is still usable.
 */
export function isKernelTrap(e: unknown): boolean {
  if (e instanceof WebAssembly.RuntimeError) return true
  if (!(e instanceof Error)) return false
  if (e.name === 'ExitStatus') return true
  return /^abort\(/.test(e.message) || e.message.includes('Aborted(')
}

/**
 * The subset of traps that proves linear memory is unusable. Disposal calls
 * (`delete()` on an embind proxy) can also throw a RuntimeError for registry
 * bookkeeping (`table index is out of bounds`) on an object whose module is
 * already torn down; those are deliberately swallowed by the best-effort
 * cleanup helpers, while an out-of-bounds access or `unreachable` must not be.
 */
export function isHeapCorruptionTrap(e: unknown): boolean {
  if (e instanceof WebAssembly.RuntimeError) {
    // "table index is out of bounds" and "null function or function signature
    // mismatch" are embind's class-registry teardown errors, not linear memory;
    // only the memory-access wording and `unreachable` count here.
    return /memory access out of bounds|unreachable/i.test(e.message)
  }
  if (!(e instanceof Error)) return false
  if (e.name === 'ExitStatus') return true
  return /^abort\(/.test(e.message) || e.message.includes('Aborted(')
}

/**
 * Let a heap-corruption trap escape a best-effort catch that would otherwise
 * swallow it.
 *
 * A builder that treats every throw as "that step did not work" can carry on
 * after a trap, but the linear memory is already undefined: the next OCC call
 * faults again far from the site that broke, and `solveLocally` never gets to
 * reload the module. A catch that degrades the FEATURE (a missing name, a
 * fallback shape) is not allowed to degrade the HEAP, so it calls this first.
 *
 * The narrower `isHeapCorruptionTrap` (not `isKernelTrap`) is deliberate: an
 * embind class-registry RuntimeError ("table index is out of bounds", "null
 * function or function signature mismatch") is how a builder call reports a
 * refused edge set, and edgeModifier's bisection recovers from exactly that by
 * rebuilding the admissible subset. Those calls do not leave linear memory
 * undefined, while an out-of-bounds access, `unreachable`, `abort()` or an
 * ExitStatus do and must reach the module reloader.
 */
export function swallowUnlessTrap(e: unknown): void {
  if (isHeapCorruptionTrap(e)) throw e
}

function describeThrownPointer(e: number): string {
  return `wasm exception pointer ${e} (a C++ throw with no JS message)`
}

/** A `WebAssembly.Exception`, which this TypeScript lib does not declare yet.
 *  Opaque here: only the module's own glue can read it. */
export interface WasmException {
  readonly __wasmException: unique symbol
}

const WasmExceptionCtor = (WebAssembly as unknown as { Exception?: abstract new (...args: never[]) => object })
  .Exception

/** A C++ throw crossing out of a `-fwasm-exceptions` module: a
 *  `WebAssembly.Exception`. Guarded because a runtime without wasm exception
 *  handling has no such constructor. */
export function isWasmException(e: unknown): e is WasmException {
  return typeof WasmExceptionCtor === 'function' && e instanceof WasmExceptionCtor
}

function describeWasmException(): string {
  return 'a C++ exception from the OCC module (no message without the module)'
}

/**
 * The emscripten glue the exception decode needs, as a structural type so this
 * module stays free of any OCC import. The OCCT 8 build (oversolved-occt) is
 * linked with `-fwasm-exceptions` and exports exactly these two helpers.
 */
interface EmscriptenExceptionGlue {
  /** `[type, what()]` of the thrown C++ object; `what` is undefined when the
   *  type is not a std::exception (Standard_Failure is one). */
  getExceptionMessage(e: WasmException): [string, string | undefined]
  /** Release the JS side's reference: until this runs the C++ exception
   *  object stays allocated in the wasm heap. */
  decrementExceptionRefcount(e: WasmException): void
}

// A C++ class name is short. Anything longer is not a name this decode trusts
// enough to splice into a message shown to the user.
const MAX_TYPE_NAME_LENGTH = 128

function isExceptionGlue(oc: unknown): oc is EmscriptenExceptionGlue {
  if (typeof oc !== 'object' || oc === null) return false
  const m = oc as Record<string, unknown>
  return typeof m.getExceptionMessage === 'function' && typeof m.decrementExceptionRefcount === 'function'
}

/**
 * The C++ class and message of a thrown wasm exception (e.g.
 * `StdFail_NotDone`), or null when `e` is not one or the module does not expose
 * the glue. Never throws: a diagnostic must not become the failure.
 */
function occThrowDetail(oc: unknown, e: unknown): { type: string; what?: string } | null {
  if (!isWasmException(e) || !isExceptionGlue(oc)) return null
  try {
    const [type, what] = oc.getExceptionMessage(e)
    if (!type || type.length > MAX_TYPE_NAME_LENGTH) return null
    return what ? { type, what } : { type }
  } catch {
    return null
  }
}

/** The C++ class of a thrown wasm exception, or null (see [[occThrowDetail]]). */
export function occThrowTypeName(oc: unknown, e: unknown): string | null {
  return occThrowDetail(oc, e)?.type ?? null
}

/**
 * Drop the JS reference to a caught C++ exception so its object is freed. Call
 * it once, after the exception has been read; a second call would free it
 * twice. A no-op for anything that is not a wasm exception.
 */
export function releaseOccException(oc: unknown, e: unknown): void {
  if (!isWasmException(e) || !isExceptionGlue(oc)) return
  try {
    oc.decrementExceptionRefcount(e)
  } catch {
    // Releasing is housekeeping; a failure here must not replace the error.
  }
}

/**
 * `extractErrorMessage` for a throw that came out of the OCC layer, where the
 * module is in hand and the C++ type and message can be recovered. Naming the
 * exception consumes it: its C++ object is released here, so call this once
 * per caught exception.
 */
export function extractOccErrorMessage(oc: unknown, e: unknown): string {
  const detail = occThrowDetail(oc, e)
  if (detail === null) return extractErrorMessage(e)
  releaseOccException(oc, e)
  // OCCT's what() is often empty or just repeats the type; say it only when it adds.
  const what = detail.what && detail.what !== detail.type ? `: ${detail.what}` : ''
  return `OCC threw ${detail.type}${what}`
}
