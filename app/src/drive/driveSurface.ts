// The drive surface: the JSON-safe object installed as `window.__oversolved`
// by the editor page when the build gate allows it. It is a thin facade over
// the command registry, the session and the scene probe, with every method
// returning plain JSON-shaped values and every failure returned as a Result,
// never thrown across the bridge. The page supplies the live getters, so this
// module imports no UI store and stays testable headlessly.

import type { Mutation, PartDoc } from '@/types/cad'
import type { CommandResult } from '@/utils/core/commandSpec'
import type { Result } from '@/session/result'
import { dxfImportReply, parseDxfProfile, type DxfImportReply } from '@/utils/dxfImport'
import { lengthUnitOf } from '@/utils/lengthUnit'
import {
  getLivePipeline, getSceneHandles, getSceneProbe, getSceneProbeRevision, probeHitTest,
  probePickAt, worldToScreen,
  type ProbeCamera, type ProbeHandle, type ProbeHit, type ProbePickHit,
} from '@/picking'
import { settleProbe, type ProbeSettleFacts } from './probeSettle'
import { runScript, scriptStepOutcome, type ScriptFailure, type ScriptRunOutcome, type ScriptStep, type ScriptStepOutcome } from './scriptRunner'
import { classifyLiveStep } from './liveSteps'
import { validateMutation } from './mutationCatalog'
import { instanceSketchAliasNote, patternAliasNote } from './patternAlias'
import { throughAllDistanceNote } from './throughAllNote'
import { expandTrimSugar, trimStepNote } from './trimSugar'
import { expandExtendSugar, extendStepNote } from './extendSugar'
import type { JournalEntry, ReproPayload } from './journal'
import type { SolveResultsByFeature } from '@/kernel/features/variable'

// The registry failures plus the bridge's own guard for an executor that
// throws: a bug in a command body must still come back as a Result.
export type DriveExecuteResult = CommandResult | ScriptFailure

// The registry view the bridge needs, with string ids: the command union is
// closed at the spec table, but the bridge is the external vocabulary, so an
// unknown id must reach the registry and come back as its unknown-command
// Result rather than be a type error at the call site. CommandRegistry
// satisfies this structurally (its methods are bivariant in their id).
export interface DriveCommandTable {
  enabled(id: string): true | string
  execute(id: string, params?: unknown): CommandResult
}

export interface DriveCommandInfo {
  id: string
  label: string
  shortcut?: string
  undoable?: boolean
  // true, or the reason the command is currently disabled.
  enabled: true | string
}

// The live editor-state subset the bridge reports. Structural, not the store's
// type, so the page passes whatever the store holds and the mapping stays pure.
export interface DriveEditorStateLike {
  normalSelection: ReadonlySet<string>
  hoveredSelectionId: string | null
  hoveredVertexId: string | null
  activeTool: string | null
  activeFeatureId: string | null
  editingFeatureId: string | null
  rollbackPosition: number | null
  drawPoints: readonly unknown[]
  dimensionPicks: readonly unknown[]
  activePickField: { featureId: string; field: string } | null
}

export interface DriveEditorFacts {
  normalSelection: string[]
  hoveredSelectionId: string | null
  hoveredVertexId: string | null
  activeTool: string | null
  activeFeatureId: string | null
  editingFeatureId: string | null
  rollbackPosition: number | null
  drawPointCount: number
  dimensionPickCount: number
  activePickField: { featureId: string; field: string } | null
}

export interface DriveSessionFacts {
  docId: string | null
  // Present when the host supplies the session's hashes; the live bridge
  // checks both around a guarded write.
  docHash?: string
  authoredHash?: string
  dirty: boolean
  featureCount: number
  rollback: number | null
  editingFeatureId: string | null
  history: { undo: string[]; redo: string[] }
  transactions: { id: string; kind: string }[]
  solve: { generation: number; pending: boolean; running: boolean; lastError: string | null }
  validation: { level: number; passed: boolean; fp_only?: boolean } | null
  bodies: { count: number; ids: string[] } | null
}

export interface DriveProbeFacts {
  revision: number
  // CSS pixels: the canvas size plus the client origin of its top-left corner.
  // Probe coordinates are canvas relative, so a page-space click adds x/y.
  canvas: { x: number; y: number; width: number; height: number }
  camera: ProbeCamera | null
  pickableCount: number
  // The full handle set: GL pickables plus DOM controls carrying
  // data-oversolved-handle. The handles themselves stay behind handles().
  handleCount: number
  // The last idle()'s settle wait, or null before the first one. This is what
  // says whether the solve's mesh reached the probe and whether the ID target
  // was redrawn, i.e. whether a pick right now can be trusted.
  settle: ProbeSettleFacts | null
}

export interface DriveInspection {
  session: DriveSessionFacts
  editor: DriveEditorFacts
  probe: DriveProbeFacts
}

export interface DriveHitOptions {
  windowSize?: number
  // Layer names to restrict to; converted to the probe's Set form here so the
  // bridge input stays JSON-shaped too.
  allowedLayers?: readonly string[]
}

// The session inspection the page hands in, shaped exactly like
// DocSession.inspect(). The bodies and validation slots may carry typed arrays
// (mesh data), so summarizeInspection reduces them to countable facts.
export interface DriveSessionInspectionLike {
  docId: string | null
  docHash?: string | null
  authoredHash?: string | null
  dirty: boolean
  featureCount: number
  rollback: number | null
  editingFeatureId: string | null
  history: { undo: string[]; redo: string[] }
  transactions: readonly { id: string; kind: string }[]
  solve: { generation: number; pending: boolean; running: boolean; lastError: string | null }
  validation?: unknown
  bodies?: unknown
}

// The journal side of the bridge: reading the ring and writing a repro file.
// Absent in a caller that only wants the command/probe surface.
export interface DriveJournalDeps {
  repro(): ReproPayload | null
  // Overridable so tests (and a future non-DOM host) can capture the text
  // instead of triggering a browser download.
  download?: (filename: string, text: string) => void
}

export interface DriveSurfaceDeps {
  registry: DriveCommandTable
  // The registered spec table; the registry itself cannot enumerate labels.
  specs: readonly { id: string; label: string; shortcut?: string; undoable?: boolean }[]
  inspectSession: () => DriveSessionInspectionLike
  editorState: () => DriveEditorStateLike
  idle: () => Promise<void>
  // One rendered frame, for the probe settle that follows a solve. The page
  // passes requestAnimationFrame; a test passes a resolved promise.
  nextFrame?: () => Promise<void>
  // The mutation path a script's mutation steps take. Absent means mutation
  // steps fail as bridge errors rather than throwing.
  executeMutation?: (mutation: Mutation) => Result | null
  // The live document, so the boundary's doc-aware value rules (a delete target
  // that names nothing, a duplicate entity id) can run in the browser too.
  doc?: () => PartDoc | null
  // The last solve's per-feature results, so a constraint expression can read
  // a driven named dimension from an earlier sketch.
  solveResults?: () => SolveResultsByFeature | undefined
  screenshot?: () => Promise<string | null>
  journal?: DriveJournalDeps
}

export type DriveDownloadResult =
  | { ok: true; filename: string; bytes: number }
  | ScriptFailure

export interface DriveSurface {
  commands(): DriveCommandInfo[]
  execute(id: string, params?: unknown): DriveExecuteResult
  script(steps: readonly ScriptStep[]): Promise<ScriptRunOutcome>
  // One guarded live step: checks the expected hashes and open-edit state and
  // applies the mutation through the same mutation path in one synchronous
  // call, closing the check-then-act window the server's inspect chain cannot.
  guardedStep(
    step: unknown,
    expectedDocHash?: string | null,
    expectedAuthoredHash?: string | null,
  ): ScriptStepOutcome
  inspect(): DriveInspection
  idle(): Promise<void>
  hitTest(x: number, y: number, opts?: DriveHitOptions): ProbeHit[]
  // The real resolver at a canvas-relative CSS point: every hit a click there
  // would resolve, in order. Null when no pick pipeline is live.
  pickAt(x: number, y: number): ProbePickHit[] | null
  handles(prefix?: string): ProbeHandle[]
  worldToScreen(points: ReadonlyArray<readonly [number, number, number]>): ([number, number] | null)[]
  screenshot(): Promise<string | null>
  journal(): JournalEntry[]
  repro(): ReproPayload | null
  downloadRepro(filename?: string): DriveDownloadResult
}

declare global {
  interface Window {
    __oversolved?: DriveSurface
  }
}

/** The live-state subset the bridge reports, extracted pure for tests. */
export function pickEditorFacts(state: DriveEditorStateLike): DriveEditorFacts {
  return {
    normalSelection: [...state.normalSelection],
    hoveredSelectionId: state.hoveredSelectionId,
    hoveredVertexId: state.hoveredVertexId,
    activeTool: state.activeTool,
    activeFeatureId: state.activeFeatureId,
    editingFeatureId: state.editingFeatureId,
    rollbackPosition: state.rollbackPosition,
    drawPointCount: state.drawPoints.length,
    dimensionPickCount: state.dimensionPicks.length,
    activePickField: state.activePickField
      ? { featureId: state.activePickField.featureId, field: state.activePickField.field }
      : null,
  }
}

/**
 * Reduce the session's inspection to JSON-safe, bounded facts. Parts and
 * validation are summarized rather than copied: a body's mesh holds typed
 * arrays, and the full geometry belongs to screenshot and the probe, not to a
 * state readout.
 */
export function summarizeInspection(inspection: DriveSessionInspectionLike): DriveSessionFacts {
  const validation = inspection.validation as { level?: unknown; passed?: unknown; fp_only?: unknown } | null | undefined
  const parts = inspection.bodies as Record<string, unknown> | null | undefined
  return {
    docId: inspection.docId,
    ...(typeof inspection.docHash === 'string' && { docHash: inspection.docHash }),
    ...(typeof inspection.authoredHash === 'string' && { authoredHash: inspection.authoredHash }),
    dirty: inspection.dirty,
    featureCount: inspection.featureCount,
    rollback: inspection.rollback,
    editingFeatureId: inspection.editingFeatureId,
    history: { undo: [...inspection.history.undo], redo: [...inspection.history.redo] },
    transactions: inspection.transactions.map(t => ({ id: t.id, kind: t.kind })),
    solve: {
      generation: inspection.solve.generation,
      pending: inspection.solve.pending,
      running: inspection.solve.running,
      lastError: inspection.solve.lastError,
    },
    validation: validation
      ? {
          level: typeof validation.level === 'number' ? validation.level : 0,
          passed: validation.passed === true,
          ...(validation.fp_only === true && { fp_only: true }),
        }
      : null,
    bodies: parts
      ? { count: Object.keys(parts).length, ids: Object.keys(parts).sort() }
      : null,
  }
}

/** The browser download the repro path defaults to. */
function defaultDownload(filename: string, text: string): void {
  if (typeof document === 'undefined') throw new Error('no document available for a download')
  const blob = new Blob([text], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}

/**
 * One rendered frame in the page, a macrotask in a host without
 * requestAnimationFrame (a test, or a worker). The settle wait needs a frame
 * rather than a microtask because the ID target is drawn in the frame loop.
 */
function defaultNextFrame(): Promise<void> {
  return new Promise<void>(resolve => {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve())
    else setTimeout(resolve, 0)
  })
}

/** The layer rows an inline import step replies with, computed from the same
 *  parse the boundary ran. The browser bridge reports them exactly as the
 *  headless runner does, so an import step's reply does not depend on which
 *  surface ran it. */
function importLayerReply(
  mutation: Mutation,
  doc: PartDoc | null,
): DxfImportReply | null {
  if (mutation.type !== 'import_dxf' || mutation.content === undefined) return null
  try {
    return dxfImportReply(parseDxfProfile(mutation.content, lengthUnitOf(doc?.length_unit), {
      layers: mutation.layers,
    }))
  } catch {
    // Validation already refused a file that cannot parse; a race here must
    // not turn a successful apply into a thrown bridge error.
    return null
  }
}

export function createDriveSurface(deps: DriveSurfaceDeps): DriveSurface {
  // The last idle()'s settle wait, reported through inspect().probe.settle so a
  // caller polling the bridge can see whether the pick data was current.
  let lastSettle: ProbeSettleFacts | null = null

  const nextFrame = deps.nextFrame ?? defaultNextFrame
  const settleAfterSolve = async (): Promise<void> => {
    // Read before awaiting the solve: a solve whose republish lands while idle()
    // is still pending must still count as "the probe moved".
    const from = getSceneProbeRevision()
    await deps.idle()
    lastSettle = await settleProbe({
      revision: getSceneProbeRevision,
      isPickBufferDirty: () => getLivePipeline()?.isDirty() ?? null,
      nextFrame,
    }, from)
  }

  const execute = (id: string, params?: unknown): DriveExecuteResult => {
    try {
      return deps.registry.execute(id, params)
    } catch (e) {
      return {
        ok: false,
        code: 'bridge-error',
        message: e instanceof Error ? e.message : String(e),
      }
    }
  }

  const executeMutation = (raw: unknown): DriveExecuteResult => {
    // Both external surfaces validate at the same boundary, so the bridge and
    // the headless runner refuse an untyped mutation identically.
    // The trim `at` and extend `end` sugars expand first, as on the headless
    // runner. The bridge has no solve reply to hand, so the queries read the
    // stored `initial` (the last solve's write-back).
    const before = deps.doc?.() ?? null
    const trimmed = expandTrimSugar(raw, before, () => null)
    if (!trimmed.ok) return { ok: false, code: trimmed.code, message: trimmed.message }
    const extended = expandExtendSugar(trimmed.mutation, before, () => null)
    if (!extended.ok) return { ok: false, code: extended.code, message: extended.message }
    const validated = validateMutation(extended.mutation, {
      doc: before,
      ...(deps.solveResults !== undefined && { solveResults: deps.solveResults() }),
    })
    if (!validated.ok) {
      return { ok: false, code: validated.error.code, message: validated.error.message }
    }
    if (!deps.executeMutation) {
      return { ok: false, code: 'bridge-error', message: 'mutation steps are not supported by this surface' }
    }
    try {
      const result = deps.executeMutation(validated.mutation)
      // The adapter's null means there was no document to apply the step to:
      // a script run before the editor mounted must not report every step ok.
      if (!result) return { ok: false, code: 'no-document', message: 'no document is open to apply the step to' }
      const doc = deps.doc?.() ?? null
      const alias = result.ok
        ? patternAliasNote(validated.mutation) ?? instanceSketchAliasNote(validated.mutation)
          ?? throughAllDistanceNote(validated.mutation, doc)
          ?? trimStepNote(validated.mutation, before, doc)
          ?? extendStepNote(validated.mutation, before, doc)
        : null
      const reply = result.ok && result.noOp !== true
        ? importLayerReply(validated.mutation, doc)
        : null
      // A step note names its feature so a script built on the browser bridge
      // sorts it into the reply's notes like a headless step does.
      const noted = alias === null ? result : {
        ...result,
        note: alias,
        ...('featureId' in validated.mutation ? { noteIds: [validated.mutation.featureId] } : {}),
      }
      return reply === null ? noted : { ...noted, ...reply }
    } catch (e) {
      return {
        ok: false,
        code: 'bridge-error',
        message: e instanceof Error ? e.message : String(e),
      }
    }
  }

  const guardedRefusal = (step: unknown, code: string, message: string): ScriptStepOutcome => {
    const mutation = typeof step === 'object' && step !== null && !Array.isArray(step)
      ? (step as { mutation?: unknown }).mutation
      : undefined
    const id = typeof mutation === 'object' && mutation !== null && typeof (mutation as { type?: unknown }).type === 'string'
      ? (mutation as { type: string }).type
      : 'invalid-step'
    return {
      index: 0,
      kind: 'mutation',
      id,
      ok: false,
      createdIds: [],
      error: { code, message },
    }
  }

  // The open-state rules the server checks before a run and the browser
  // re-checks here. Both sides name the same causes so a refusal reads the same
  // whichever side caught it.
  const openStateProblem = (): string | null => {
    const inspection = deps.inspectSession()
    const editor = deps.editorState()
    if (inspection.editingFeatureId !== null) {
      return `feature edit is open on "${inspection.editingFeatureId}"`
    }
    if (editor.editingFeatureId !== null) {
      return `feature edit is open on "${editor.editingFeatureId}"`
    }
    if (inspection.transactions.length > 0) {
      const transaction = inspection.transactions[0]
      return `transaction ${transaction.kind} "${transaction.id}" is open`
    }
    if (editor.activePickField !== null) {
      return `pick field "${editor.activePickField.field}" on "${editor.activePickField.featureId}" is active`
    }
    if (editor.drawPoints.length > 0) {
      return `sketch draw is in progress (${editor.drawPoints.length} point(s))`
    }
    if (editor.dimensionPicks.length > 0) {
      return `dimension pick is in progress (${editor.dimensionPicks.length} pick(s))`
    }
    return null
  }

  const guardedStep = (
    step: unknown,
    expectedDocHash?: string | null,
    expectedAuthoredHash?: string | null,
  ): ScriptStepOutcome => {
    const classified = classifyLiveStep(step, 0)
    if (!classified.ok) return guardedRefusal(step, classified.code, classified.message)
    const inspection = deps.inspectSession()
    const hasDocHash = typeof expectedDocHash === 'string' && expectedDocHash.length > 0
    const hasAuthoredHash = typeof expectedAuthoredHash === 'string' && expectedAuthoredHash.length > 0
    if (!hasDocHash && !hasAuthoredHash) {
      return guardedRefusal(step, 'guard', 'guardedStep requires expectedDocHash or expectedAuthoredHash')
    }
    if (hasDocHash && inspection.docHash !== expectedDocHash) {
      return guardedRefusal(
        step,
        'guard',
        `docHash mismatch: expected "${expectedDocHash}", live "${inspection.docHash ?? 'null'}"`,
      )
    }
    if (hasAuthoredHash && inspection.authoredHash !== expectedAuthoredHash) {
      return guardedRefusal(
        step,
        'guard',
        `authoredHash mismatch: expected "${expectedAuthoredHash}", live "${inspection.authoredHash ?? 'null'}"`,
      )
    }
    const open = openStateProblem()
    if (open !== null) return guardedRefusal(step, 'guard', `open state refused the step: ${open}`)
    // Same synchronous task as the checks above: the mutation path applies
    // before this function returns, so a human edit cannot slip between the
    // guard and the apply.
    const result = executeMutation(classified.mutation)
    return scriptStepOutcome(0, step, result)
  }

  return {
    commands: () => deps.specs.map(spec => ({
      id: spec.id,
      label: spec.label,
      ...(spec.shortcut !== undefined && { shortcut: spec.shortcut }),
      ...(typeof spec.undoable === 'boolean' && { undoable: spec.undoable }),
      enabled: deps.registry.enabled(spec.id),
    })),
    execute,
    guardedStep,
    script: (steps) => runScript(
      steps,
      step => {
        if ('edit' in step) {
          return {
            ok: false,
            code: 'unsupported',
            message: 'edit steps run only in the headless drive; open edits through the editor UI',
          }
        }
        return 'command' in step ? execute(step.command, step.params) : executeMutation(step.mutation)
      },
      () => settleAfterSolve(),
    ),
    inspect: () => {
      const probe = getSceneProbe()
      return {
        session: summarizeInspection(deps.inspectSession()),
        editor: pickEditorFacts(deps.editorState()),
        probe: {
          revision: probe.revision,
          canvas: {
            x: probe.canvas.x,
            y: probe.canvas.y,
            width: probe.canvas.width,
            height: probe.canvas.height,
          },
          camera: probe.camera,
          pickableCount: probe.pickables.length,
          handleCount: getSceneHandles().length,
          settle: lastSettle,
        },
      }
    },
    idle: () => settleAfterSolve(),
    hitTest: (x, y, opts) => probeHitTest(x, y, opts
      ? {
          ...(opts.windowSize !== undefined && { windowSize: opts.windowSize }),
          ...(opts.allowedLayers !== undefined && { allowedLayers: new Set(opts.allowedLayers) }),
        }
      : undefined),
    pickAt: (x, y) => probePickAt(x, y),
    handles: prefix => getSceneHandles(prefix),
    worldToScreen: points => worldToScreen(getSceneProbe(), points),
    screenshot: () => deps.screenshot?.() ?? Promise.resolve(null),
    journal: () => deps.journal?.repro()?.journal ?? [],
    repro: () => deps.journal?.repro() ?? null,
    downloadRepro: (filename = 'oversolved-repro.json') => {
      const repro = deps.journal?.repro() ?? null
      if (!repro) return { ok: false, code: 'bridge-error', message: 'the journal is empty; nothing to reproduce' }
      const text = JSON.stringify(repro, null, 1) + '\n'
      const download = deps.journal?.download ?? defaultDownload
      try {
        download(filename, text)
      } catch (e) {
        return { ok: false, code: 'bridge-error', message: e instanceof Error ? e.message : String(e) }
      }
      // UTF-8 byte length, not code units: a repro carries user labels, so the
      // count must match the bytes actually written.
      return { ok: true, filename, bytes: new TextEncoder().encode(text).byteLength }
    },
  }
}

export interface DriveTarget {
  __oversolved?: DriveSurface
}

/**
 * Install the surface on `target` (the page passes window; tests pass a plain
 * object). Returns an uninstall that only clears the slot while it still holds
 * this install, so a stale unmount cannot delete its successor's surface.
 */
export function installDriveSurface(
  deps: DriveSurfaceDeps,
  target: DriveTarget = globalThis as unknown as DriveTarget,
): () => void {
  const surface = createDriveSurface(deps)
  target.__oversolved = surface
  return () => {
    if (target.__oversolved === surface) delete target.__oversolved
  }
}
