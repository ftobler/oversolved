// The MCP server entry: boots the headless kernel, wires the tool ops over the
// shared headless operations (the same ones the drive CLI uses) and runs the
// JSON-RPC stdio loop. Launch:
//
//   cd app && npm run mcp
//
// stdout carries protocol messages only; diagnostics go to stderr. Tool calls
// are processed one at a time by the readline loop. Every kernel call runs in
// the kernel worker thread (scripts/mcpKernelWorker.ts) behind
// src/drive/kernelHost.ts: a solve that stops announcing features for
// SOLVE_STALL_BUDGET_MS is killed and answered with a tool error naming the
// feature, and the next call gets a fresh worker (bug-fuse-hang). The worker
// keeps the kernel single-writer; documents and their docHash handles stay
// here, so a killed worker loses only its checkpoint cache.
//
// OVERSOLVED_MCP_SOLVE_BUDGET_MS overrides the stall budget (the stall test
// lowers it).

// Installs the Node document package; the load gate is Rust.
import './installDocWasm'
import { writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { Worker } from 'node:worker_threads'
import type { PartDoc } from '@/types/cad'
import type { DrawingDoc } from '@/types/generated/drawing'
import type { DrawingSourceDoc } from '@/drive/headlessDrawing'
import { createHeadlessPart } from '@/drive/headlessPart'
import { emptyDriveDoc, type HeadlessDrawingSelectResult, type HeadlessMeasure, type HeadlessCompareResult, type HeadlessAssemblyMeasure, type HeadlessAssemblyCompare, type HeadlessAssemblyRunResult, type HeadlessExport, type HeadlessAssemblyExport } from '@/drive/headlessOps'
import type { DrawingRunResult, DrawingMeasureResult, DrawingExportResult, DrawingScriptStep } from '@/drive/headlessDrawing'
import type { LocalPickMeasure } from '@/kernel/solveLocally'
import { MISSING_VERDICT_MESSAGE, MISSING_VERDICT_STATUS } from '@/drive/featureOutcome'
import { solveFailed } from '@/drive/assemblyOutcome'
import type { HeadlessAssemblyRender, HeadlessRender } from '@/drive/renderOps'
import { commandCatalog } from '@/drive/commandCatalog'
import { PART_COMMAND_SPECS } from '@/session/partCommandSpecs'
import { ASSEMBLY_COMMAND_SPECS } from '@/session/assemblyCommandSpecs'
import { createMcpServer, type McpCadOps, type McpExportRequest, type McpRunRequest, type McpToolPayload, type McpToolResult } from '@/drive/mcpServer'
import { DocHandleStore, assemblyHandleOf } from '@/drive/docHandleStore'
import { shapeAssemblyState, shapeAssemblyExport, shapeAssemblyMeasures, DEFAULT_ASSEMBLY_DETAIL } from '@/drive/assemblyDetail'
import { drawingRunReply, drawingMeasureReply, drawingExportReply, DEFAULT_DRAWING_DETAIL } from '@/drive/drawingDetail'
import { assemblyRunReply, FINAL_SOLVE_STEP_ID, replyUnits, requirePartDoc, resolveAssemblyDoc, resolveDoc, resolvePartSources, resolveSources, runReply, selectReply, type ResolvedDoc, type RunReplySource } from '@/drive/mcpDocRef'
import { PART_DOC_SCHEMA_JSON } from '@/persistence/partDocSchema'
import { ASSEMBLY_DOC_SCHEMA_JSON } from '@/persistence/assemblyDocSchema'
import { createHeadlessAssembly, emptyDriveAssemblyDoc, type AssemblyScriptStep } from '@/drive/headlessAssembly'
import { buildAssemblyWorkspaceZip } from '@/drive/assemblyWorkspaceZip'
import { drawingCommandCatalog } from '@/drive/headlessDrawing'
import { assemblyBareOutNote, assemblyOutIsZip, assemblyOutPath } from '@/drive/assemblyOut'
import { docHashOf } from '@/drive/docHash'
import { isAssemblyDoc } from '@/drive/boundDoc'
import type { ScriptStep, ScriptStepOutcome } from '@/drive/scriptRunner'
import type { SelectResult } from '@/kernel/select'
import { parseReference } from '@/translations/corpus'
import { createKernelHost, isKernelCallFailure, kernelToolErrorMessage, KernelTimeout, type KernelOp, type KernelWorkerLike } from '@/drive/kernelHost'
import { routeKernelStdoutToStderr } from './kernelStdout'
import { readProjectFiles, readProjectReference, resolveProjectPath, writeDocFile } from './docPath'

function budgetFromEnv(): number | undefined {
  const raw = process.env.OVERSOLVED_MCP_SOLVE_BUDGET_MS
  if (raw === undefined) return undefined
  const ms = Number(raw)
  if (!Number.isFinite(ms) || ms <= 0) throw new Error(`OVERSOLVED_MCP_SOLVE_BUDGET_MS must be a positive number, got "${raw}"`)
  return ms
}

// The worker inherits this process's execArgv (the strip-types flag and the
// `--import` register entry). The entry re-runs in the worker thread, which
// matters because `registerHooks` hooks only the thread that registers them.
// Its stdout is piped to our stderr: the kernel prints (the OCC
// STEP writer's banner) must never reach the protocol channel.
const kernel = createKernelHost({
  budgetMs: budgetFromEnv(),
  factory: () => {
    const worker = new Worker(new URL('./mcpKernelWorker.ts', import.meta.url), { stdout: true })
    worker.stdout.pipe(process.stderr)
    return worker as unknown as KernelWorkerLike
  },
})

type KernelAnswer<T> = { ok: true; value: T } | { ok: false; error: string }

// The kernel's assembly run reply, minus the live session it cannot clone.
type AssemblyKernelResult = Omit<HeadlessAssemblyRunResult, 'session'>

// A timeout, a lost worker or a kernel fault is a failed tool call with a
// readable reason; anything else is a bug the server reports as internal. A
// fault's text also names what the next call gets, because the host has already
// replaced the kernel (kernelToolErrorMessage).
async function callKernel<T>(op: KernelOp, args: unknown): Promise<KernelAnswer<T>> {
  try {
    return { ok: true, value: await kernel.call(op, args) as T }
  } catch (e) {
    if (isKernelCallFailure(e)) return { ok: false, error: kernelToolErrorMessage(e) }
    throw e
  }
}

// stdout is the protocol channel, so stray prints must not land there (the
// kernel runs in the worker, whose stdout is piped to stderr above; this guards
// this thread): the OCC STEP writer prints a transfer banner on stdout (Module.print
// goes to console.log), which would corrupt the stream. Responses go through
// the saved writer; every other stdout write is forwarded to stderr.
const writeProtocol = routeKernelStdoutToStderr()

function emptyPartDoc(): PartDoc {
  return emptyDriveDoc()
}

// The docHash chain: in-process, content-addressed and bounded, so a session
// of calls never re-sends the whole document. The protocol module parses the
// argument shape; the store lives here with the real ops.
const documents = new DocHandleStore()

// The step that was in flight when the worker was killed: the one right after
// the checkpoint's settled outcomes. No outcome exists for it, so its name is
// read from the script and its failure is the timeout itself, which the
// summary words as timed out rather than refused.
function timeoutStepOutcome(
  steps: readonly ScriptStep[],
  settled: readonly ScriptStepOutcome[],
  message: string,
): ScriptStepOutcome {
  const index = settled.length
  const step = steps[index]
  let kind: 'command' | 'mutation' | 'edit' = 'mutation'
  let id = 'invalid-step'
  if (step !== undefined) {
    if ('edit' in step) {
      kind = 'edit'
      id = step.edit === 'open' ? 'open_edit' : 'close_edit'
    } else if ('command' in step) {
      kind = 'command'
      if (typeof step.command === 'string') id = step.command
    } else {
      const mutation = step.mutation as { type?: unknown } | null
      if (typeof mutation?.type === 'string') id = mutation.type
    }
  }
  return { index, kind, id, ok: false, createdIds: [], error: { code: 'solve-timeout', message } }
}

// A part run's kernel failure. A stall that carries a checkpoint answers with
// the state the accepted prefix holds: its document, its settled steps, and the
// timed-out tail. Without a checkpoint the bare error stays, except that an
// empty script's input document is also its final document and is still saved
// (3D). A script with steps may have applied one before it hung, so its input
// document is never written over `out`.
function partRunFailure(
  e: unknown,
  parts: { doc: PartDoc; docHash: string },
  steps: readonly ScriptStep[],
  out: string | undefined,
  returnDoc: boolean,
): McpToolPayload | null {
  if (!isKernelCallFailure(e)) return null
  if (e instanceof KernelTimeout && e.checkpoint !== null) {
    const checkpoint = e.checkpoint
    const settled = checkpoint.steps
    // The run defers its solves, so a stall normally lands in the final flush
    // after every step applied. There is no step to blame then: name the final
    // solve rather than inventing a fourth step.
    const timedOut: ScriptStepOutcome = settled.length >= steps.length
      ? {
          index: settled.length,
          kind: 'mutation',
          id: FINAL_SOLVE_STEP_ID,
          ok: false,
          createdIds: [],
          error: { code: 'solve-timeout', message: e.message },
        }
      : timeoutStepOutcome(steps, settled, e.message)
    const reply = runReply({
      ok: false,
      solved: true,
      outcome: { steps: [...settled, timedOut] },
      doc: checkpoint.doc,
      docHash: docHashOf(checkpoint.doc),
      solve: { ...checkpoint.solve, lastError: e.message },
      bodies: checkpoint.bodies,
      features: [],
      featureDeltas: null,
      frames: null,
    }, returnDoc, documents)
    // The prefix has no checkpoint measurements or frames: both would need a
    // settle of the final state, which is the one that stalled.
    const partial = { ...reply, frames: null }
    if (out === undefined) return partial
    try {
      const written = writeDocFile(out, checkpoint.doc)
      return { ...partial, file: written.file, format: written.format }
    } catch (writeError) {
      return { ...partial, ok: false, error: writeError instanceof Error ? writeError.message : String(writeError) }
    }
  }
  if (out !== undefined && steps.length === 0) {
    try {
      const written = writeDocFile(out, parts.doc)
      return {
        ok: false,
        solved: false,
        docHash: parts.docHash,
        error: kernelToolErrorMessage(e),
        file: written.file,
        format: written.format,
      }
    } catch (writeError) {
      return { ok: false, error: writeError instanceof Error ? writeError.message : String(writeError) }
    }
  }
  return { ok: false, error: kernelToolErrorMessage(e) }
}

type DrawingInput = Extract<ResolvedDoc, { kind: 'drawing' }>

function drawingFilesMessage(): string {
  return 'field "files" is not used by a drawing; bind each view source as a part document with sources'
}

async function drawingRun(
  req: McpRunRequest,
  input: { doc: DrawingDoc | null; sources: Record<string, DrawingSourceDoc>; inputDoc: DrawingDoc | null },
  out: string | undefined,
): Promise<McpToolPayload> {
  const answer = await callKernel<DrawingRunResult>('drawingRun', {
    doc: input.doc,
    steps: req.steps as DrawingScriptStep[],
    sources: input.sources,
  })
  if (!answer.ok) return answer
  const result = answer.value
  const reply = drawingRunReply(
    result,
    req.detail ?? DEFAULT_DRAWING_DETAIL,
    req.returnDoc === true,
    documents,
    input.inputDoc,
  )
  if (out === undefined) return reply
  try {
    const written = writeDocFile(out, result.doc)
    return { ...reply, file: written.file, format: written.format }
  } catch (e) {
    return { ...reply, ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

async function drawingMeasure(input: DrawingInput): Promise<McpToolPayload> {
  const answer = await callKernel<DrawingMeasureResult>('drawingMeasure', {
    doc: input.doc,
    sources: input.sources,
  })
  if (!answer.ok) return answer
  return drawingMeasureReply(answer.value, documents)
}

async function drawingExport(
  req: McpExportRequest,
  input: DrawingInput,
  out: string,
): Promise<McpToolPayload> {
  if (req.format !== 'svg' && req.format !== 'pdf' && req.format !== 'dxf') {
    return { ok: false, error: 'a drawing exports format "svg", "pdf" or "dxf"; STEP, STL and a flat DXF are part or assembly formats' }
  }
  const answer = await callKernel<DrawingExportResult>('drawingExport', {
    doc: input.doc,
    sources: input.sources,
    format: req.format,
    ...(req.sheet !== undefined && { sheet: req.sheet }),
    ...(req.layers !== undefined && { layers: req.layers }),
  })
  if (!answer.ok) return answer
  const result = answer.value
  const reply = drawingExportReply(result, documents)
  if (result.format === 'svg') {
    if (!result.ok && result.svg === '') return reply
    try {
      mkdirSync(path.dirname(out), { recursive: true })
      writeFileSync(out, result.svg, 'utf8')
    } catch (e) {
      return { ...reply, ok: false, error: e instanceof Error ? e.message : String(e) }
    }
    return {
      ...reply,
      file: out,
      format: 'svg',
      bytes: Buffer.byteLength(result.svg, 'utf8'),
    }
  }
  const bytes = result.bytes ?? new Uint8Array()
  if (!result.ok && bytes.length === 0) return reply
  try {
    mkdirSync(path.dirname(out), { recursive: true })
    writeFileSync(out, Buffer.from(bytes))
  } catch (e) {
    return { ...reply, ok: false, error: e instanceof Error ? e.message : String(e) }
  }
  return {
    ...reply,
    file: out,
    format: result.format,
    bytes: bytes.length,
  }
}

const ops: McpCadOps = {
  partDocSchema: () => PART_DOC_SCHEMA_JSON,
  assemblyDocSchema: () => ASSEMBLY_DOC_SCHEMA_JSON,

  documentText: (docHash) => {
    const entry = documents.getEntry(docHash)
    if (entry === undefined) return null
    if (entry.kind === 'part' || entry.kind === 'drawing') return JSON.stringify(entry.doc)
    const parts: Record<string, string> = {}
    for (const [docId, boundDoc] of Object.entries(entry.parts)) {
      parts[docId] = isAssemblyDoc(boundDoc)
        ? assemblyHandleOf(boundDoc, entry.parts)
        : docHashOf(boundDoc)
    }
    return JSON.stringify({ kind: 'assembly', assembly: entry.doc, parts })
  },

  async commands(kind) {
    if (kind === 'drawing') {
      return { ok: true, commands: drawingCommandCatalog() }
    }
    if (kind === 'assembly') {
      // A fresh session supplies the live enabled verdicts; the UI-only
      // commands report their refusal as the verdict string.
      const session = createHeadlessAssembly({ doc: emptyDriveAssemblyDoc(), parts: new Map() })
      return { ok: true, commands: commandCatalog(ASSEMBLY_COMMAND_SPECS, id => session.registry.enabled(id)) }
    }
    const part = createHeadlessPart({ doc: emptyPartDoc(), docId: 'mcp-commands' })
    return { ok: true, commands: commandCatalog(PART_COMMAND_SPECS, id => part.registry.enabled(id)) }
  },

  async run(req) {
    // A fresh drawing starts from Rust's new_default; it has no document to
    // resolve, but its sources binding is still resolved here.
    if (req.doc === undefined && req.docHash === undefined && req.kind === 'drawing') {
      if (req.parts !== undefined) return { ok: false, error: 'field "parts" applies only to an assembly document' }
      if (req.files.length > 0) return { ok: false, error: drawingFilesMessage() }
      if (req.featureDeltas !== undefined) return { ok: false, error: 'featureDeltas applies only to part documents' }
      if (req.frames !== undefined) return { ok: false, error: 'frames applies only to part documents' }
      const binding = resolveSources(req.sources, documents)
      if (!binding.ok) return { ok: false, error: binding.error }
      let out: string | undefined
      if (req.out !== undefined) {
        try {
          out = resolveProjectPath(req.out, 'doc')
        } catch (e) {
          return { ok: false, error: e instanceof Error ? e.message : String(e) }
        }
        if (assemblyOutIsZip(out)) {
          return { ok: false, error: 'a workspace zip needs an assembly document; run the assembly instead' }
        }
      }
      return drawingRun(req, { doc: null, sources: binding.sources, inputDoc: null }, out)
    }
    // A fresh document is the one case resolveDoc does not take: `run` may
    // start from nothing, and the kind chooses which seeded document.
    let resolved: ResolvedDoc
    if (req.doc === undefined && req.docHash === undefined) {
      // A fresh part run still validates its derive source binding, because a
      // first script may add a derive that names one of the bound documents.
      if (req.kind !== 'assembly' && req.parts !== undefined) {
        return { ok: false, error: 'field "parts" applies only to an assembly document' }
      }
      if (req.kind === 'assembly') {
        resolved = resolveAssemblyDoc(emptyDriveAssemblyDoc(), req.parts, documents)
      } else {
        const binding = resolvePartSources(req.sources, documents)
        if (!binding.ok) return { ok: false, error: binding.error }
        resolved = {
          ok: true,
          kind: 'part',
          doc: emptyPartDoc(),
          sources: binding.sources,
          docHash: docHashOf(emptyPartDoc()),
        }
      }
    } else {
      resolved = resolveDoc(req, documents)
    }
    if (!resolved.ok) return { ok: false, error: resolved.error }
    // Resolve the write path before the script runs: an unsafe path must be
    // refused without doing the work the caller expected to save. An assembly
    // path with no extension means the workspace zip, and the rule reads the
    // caller's spelling because resolution drops a directory's trailing slash.
    let out: string | undefined
    if (req.out !== undefined) {
      try {
        out = resolveProjectPath(resolved.kind === 'assembly' ? assemblyOutPath(req.out) : req.out, 'doc')
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) }
      }
    }
    const files = readProjectFiles(req.files)

    if (resolved.kind === 'drawing') {
      if (req.parts !== undefined) return { ok: false, error: 'field "parts" applies only to an assembly document' }
      if (req.files.length > 0) return { ok: false, error: drawingFilesMessage() }
      if (req.featureDeltas !== undefined) return { ok: false, error: 'featureDeltas applies only to part documents' }
      if (req.frames !== undefined) return { ok: false, error: 'frames applies only to part documents' }
      if (out !== undefined && assemblyOutIsZip(out)) {
        return { ok: false, error: 'a workspace zip needs an assembly document; run the assembly instead' }
      }
      return drawingRun(req, { doc: resolved.doc, sources: resolved.sources, inputDoc: resolved.doc }, out)
    }

    if (resolved.kind === 'part') {
      if (out !== undefined && assemblyOutIsZip(out)) {
        return { ok: false, error: 'a workspace zip needs an assembly document; run the assembly instead' }
      }
      if (req.detail !== undefined) {
        return { ok: false, error: 'detail applies only to assembly documents' }
      }
      // The worker builds the drive journal from the starting document (its id
      // seed), as the in-process run did.
      const runArgs = {
        doc: resolved.doc,
        steps: req.steps as ScriptStep[],
        docId: req.docId ?? 'mcp',
        files,
        sources: resolved.sources,
        ...(req.featureDeltas !== undefined && { featureDeltas: req.featureDeltas }),
        ...(req.frames !== undefined && { frames: req.frames }),
      }
      let result: RunReplySource
      try {
        result = await kernel.call('run', runArgs) as RunReplySource
      } catch (e) {
        // A part run answers a stall with the state it holds; the other ops keep
        // the plain tool-error shape they always had.
        const failure = partRunFailure(e, resolved, req.steps as ScriptStep[], out, req.returnDoc === true)
        if (failure !== null) return failure
        throw e
      }
      const reply = runReply(result, req.returnDoc === true, documents)
      if (out === undefined || result.doc === null) return reply
      try {
        const written = writeDocFile(out, result.doc)
        return { ...reply, file: written.file, format: written.format }
      } catch (e) {
        return { ...reply, ok: false, error: e instanceof Error ? e.message : String(e) }
      }
    }

    if (req.sources !== undefined) {
      return { ok: false, error: 'field "sources" applies only to a part or drawing document' }
    }
    if (req.featureDeltas !== undefined) {
      return { ok: false, error: 'featureDeltas applies only to part documents' }
    }
    if (req.frames !== undefined) {
      return { ok: false, error: 'frames applies only to part documents' }
    }
    const detail = req.detail ?? DEFAULT_ASSEMBLY_DETAIL
    const answer = await callKernel<AssemblyKernelResult>('assemblyRun', {
      doc: resolved.doc,
      parts: resolved.parts,
      steps: req.steps as AssemblyScriptStep[],
      files,
      // Only `changed` compares poses, so only it pays for the extra solve.
      ...(detail === 'changed' && { baseline: true }),
    })
    if (!answer.ok) return answer
    const result = answer.value
    const reply = assemblyRunReply({
      ok: result.ok,
      outcome: result.outcome,
      doc: result.doc,
      // The session may have grown the binding (add_step_part), so the
      // composite handle names every part the run actually used.
      binding: result.binding,
      solve: result.solve,
      mates: result.mates,
      partProblems: result.parts,
      instances: result.instances,
      mateFrames: result.mateFrames,
      summary: result.summary,
    }, req.returnDoc === true, documents, {
      detail,
      context: { inputDoc: resolved.doc, baseline: result.baselineInstances },
    })
    if (out === undefined) return reply
    try {
      if (assemblyOutIsZip(out)) {
        const bytes = await buildAssemblyWorkspaceZip({
          doc: result.doc,
          // The run may have imported a STEP, so the archive must carry the
          // binding it ended with, not the one the call started from.
          parts: result.binding,
          ...(files !== undefined && { files }),
        })
        mkdirSync(path.dirname(out), { recursive: true })
        writeFileSync(out, bytes)
        return { ...reply, file: out, format: 'zip', bytes: bytes.byteLength }
      }
      const written = writeDocFile(out, result.doc)
      // A bare assembly file is legitimate (inspection, a replay), but its
      // part_instance ids name documents it does not carry: say so instead of
      // letting the file fail to open with no warning.
      const note = assemblyBareOutNote(result.doc)
      return { ...reply, file: written.file, format: written.format, ...(note !== null && { notes: [note] }) }
    } catch (e) {
      return { ...reply, ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  },

  async render(req) {
    // Resolve the write path first, like export: an unsafe path is refused
    // before any solve or raster work runs. The image still returns inline;
    // `out` only persists a copy.
    let out: string | undefined
    if (req.out !== undefined) {
      try {
        out = resolveProjectPath(req.out, 'doc')
      } catch (e) {
        return { payload: { ok: false, error: e instanceof Error ? e.message : String(e) } }
      }
    }
    const resolved = resolveDoc(req, documents)
    if (!resolved.ok) return { payload: { ok: false, error: resolved.error } }
    if (resolved.kind === 'drawing') {
      return {
        payload: {
          ok: false,
          error: 'a drawing has no 3D solid to render; export format "svg", "pdf" or "dxf" instead',
        },
      }
    }
    if (resolved.kind === 'assembly' && req.sources !== undefined) {
      return { payload: { ok: false, error: 'field "sources" applies only to a part or drawing document' } }
    }
    const files = readProjectFiles(req.files ?? [])

    const finish = (base: McpToolPayload, png: Uint8Array): McpToolResult => {
      const payload: McpToolPayload = { ...base, ok: true, bytes: png.byteLength }
      if (out !== undefined) {
        try {
          mkdirSync(path.dirname(out), { recursive: true })
          writeFileSync(out, png)
        } catch (e) {
          return { payload: { ...payload, ok: false, error: e instanceof Error ? e.message : String(e) } }
        }
        payload.file = out
      }
      return {
        payload,
        image: { data: Buffer.from(png).toString('base64'), mimeType: 'image/png' },
      }
    }

    if (resolved.kind === 'part') {
      const answer = await callKernel<HeadlessRender | null>('render', {
        doc: resolved.doc,
        docId: req.docId ?? 'mcp',
        files,
        sources: resolved.sources,
        view: req.view,
        width: req.width,
        height: req.height,
      })
      if (!answer.ok) return { payload: answer }
      const result = answer.value
      if (result === null) {
        return { payload: { ok: false, error: 'local solver unavailable (OCC.js or the Rust solver is not provisioned)' } }
      }
      const base: McpToolPayload = {
        ok: result.ok,
        docHash: resolved.docHash,
        kind: 'part',
        view: req.view,
        width: req.width,
        height: req.height,
        bodies: result.bodies,
        features: result.features,
      }
      if (!result.ok || result.png === null) {
        const missing = result.features.some(problem => problem.status === MISSING_VERDICT_STATUS)
        return {
          payload: {
            ...base,
            ok: false,
            error: missing ? MISSING_VERDICT_MESSAGE : 'no solid to render',
          },
        }
      }
      return finish(base, result.png)
    }

    const answer = await callKernel<HeadlessAssemblyRender | null>('assemblyRender', {
      doc: resolved.doc,
      parts: resolved.parts,
      files,
      view: req.view,
      width: req.width,
      height: req.height,
    })
    if (!answer.ok) return { payload: answer }
    const result = answer.value
    if (result === null) {
      return { payload: { ok: false, error: 'local solver unavailable (OCC.js or the Rust solver is not provisioned)' } }
    }
    const state = shapeAssemblyState(result.state, 'summary', resolved.doc, {
      inputDoc: resolved.doc,
      baseline: null,
    })
    const base: McpToolPayload = {
      ok: result.ok,
      kind: 'assembly',
      docHash: resolved.docHash,
      view: req.view,
      width: req.width,
      height: req.height,
      bodies: result.bodies,
      solve: state.solve,
      mates: state.mates,
      parts: state.parts,
      summary: state.summary,
    }
    if (!result.ok || result.png === null) {
      const cause = solveFailed(result.state.solve)
        ? (result.state.solve.error ?? 'the assembly solve did not run')
        : 'no solid to render'
      return { payload: { ...base, ok: false, error: cause } }
    }
    return finish(base, result.png)
  },

  async measure(req) {
    const resolved = resolveDoc(req, documents)
    if (!resolved.ok) return { ok: false, error: resolved.error }
    const files = readProjectFiles(req.files)
    if (resolved.kind === 'drawing') {
      if (req.files.length > 0) return { ok: false, error: drawingFilesMessage() }
      if (req.detail !== undefined) {
        return { ok: false, error: 'detail applies to part and assembly measures; a drawing measure always returns its view rows' }
      }
      if (req.between !== undefined) return { ok: false, error: 'a drawing has no topology picks; between is part and assembly only' }
      if (req.flat !== undefined) return { ok: false, error: 'flat applies to part and assembly bodies only' }
      return drawingMeasure(resolved)
    }
    if (resolved.kind === 'assembly' && req.sources !== undefined) {
      return { ok: false, error: 'field "sources" applies only to a part or drawing document' }
    }
    if (req.between !== undefined) {
      if (req.detail !== undefined) {
        return { ok: false, error: 'detail applies only to an assembly measure without between' }
      }
      if (resolved.kind === 'assembly') {
        const answer = await (async (): Promise<KernelAnswer<LocalPickMeasure | null>> => {
          try {
            return await callKernel<LocalPickMeasure | null>('assemblyMeasureBetween', {
              doc: resolved.doc,
              parts: resolved.parts,
              files,
              between: req.between,
            })
          } catch (e) {
            if (isKernelCallFailure(e)) throw e
            return { ok: false, error: e instanceof Error ? e.message : String(e) }
          }
        })()
        if (!answer.ok) return answer
        if (!answer.value) {
          return { ok: false, error: 'local solver unavailable (OCC.js or the Rust solver is not provisioned)' }
        }
        // The assembly frame is millimetres; the one-row reply mirrors a part's.
        return {
          ok: true,
          kind: 'assembly',
          docHash: resolved.docHash,
          between: answer.value,
          length_unit: 'mm',
        }
      }
      const answer = await (async (): Promise<KernelAnswer<LocalPickMeasure | null>> => {
        try {
          return await callKernel<LocalPickMeasure | null>('measureBetween', {
            doc: resolved.doc,
            docId: req.docId ?? 'mcp',
            files,
            ...(resolved.kind === 'part' && { sources: resolved.sources }),
            between: req.between,
          })
        } catch (e) {
          // A stall, a fault or a lost worker is the server's to report; a pick
          // the document cannot resolve is the caller's, and reads as a failed
          // tool call naming it.
          if (isKernelCallFailure(e)) throw e
          return { ok: false, error: e instanceof Error ? e.message : String(e) }
        }
      })()
      if (!answer.ok) return answer
      if (!answer.value) {
        return { ok: false, error: 'local solver unavailable (OCC.js or the Rust solver is not provisioned)' }
      }
      // One row per call, in the document's own unit: the same numbers a
      // viewport pick reads.
      return {
        ok: true,
        docHash: resolved.docHash,
        between: answer.value,
        ...replyUnits(resolved.doc),
      }
    }
    if (resolved.kind === 'part') {
      if (req.detail !== undefined) {
        return { ok: false, error: 'detail applies only to assembly documents' }
      }
      const answer = await callKernel<HeadlessMeasure | null>('measure', {
        doc: resolved.doc,
        docId: req.docId ?? 'mcp',
        files,
        sources: resolved.sources,
        ...(req.flat !== undefined && { flat: req.flat }),
      })
      if (!answer.ok) return answer
      const measure = answer.value
      if (!measure) {
        return { ok: false, error: 'local solver unavailable (OCC.js or the Rust solver is not provisioned)' }
      }
      const curves = measure.curves
      return {
        ok: measure.ok,
        docHash: resolved.docHash,
        ...measure.measures,
        features: measure.features,
        ...(measure.notes.length > 0 && { notes: measure.notes }),
        frames: measure.frames,
        ...(Object.keys(curves).length > 0 && { curves }),
        ...(measure.flat !== undefined && { flat: measure.flat }),
        ...(measure.sheets !== undefined && { sheets: measure.sheets }),
        ...replyUnits(resolved.doc),
      }
    }
    if (req.flat !== undefined) {
      if (req.flat.instance === undefined) {
        return { ok: false, error: 'field "flat.instance" is required for an assembly' }
      }
      const flatAnswer = await callKernel<{
        ok: boolean
        instance: string
        part: string
        flat: unknown
      } | null>('assemblyMeasureFlat', {
        doc: resolved.doc,
        parts: resolved.parts,
        flat: req.flat,
        files,
      })
      if (!flatAnswer.ok) return flatAnswer
      const flatMeasure = flatAnswer.value
      if (!flatMeasure) {
        return { ok: false, error: 'local solver unavailable (OCC.js or the Rust solver is not provisioned)' }
      }
      const partDoc = resolved.parts[flatMeasure.part]
      return {
        ok: flatMeasure.ok,
        kind: 'assembly',
        docHash: resolved.docHash,
        instance: flatMeasure.instance,
        part: flatMeasure.part,
        flat: flatMeasure.flat,
        ...(partDoc !== undefined && !isAssemblyDoc(partDoc) && replyUnits(partDoc)),
      }
    }
    const answer = await callKernel<HeadlessAssemblyMeasure | null>('assemblyMeasure', {
      doc: resolved.doc,
      parts: resolved.parts,
      files,
    })
    if (!answer.ok) return answer
    const measured = answer.value
    if (!measured) {
      return { ok: false, error: 'local solver unavailable (OCC.js or the Rust solver is not provisioned)' }
    }
    // A measure has no starting document to diff against, so `changed` lists
    // no instances and no clean mate frames; only the problems and the numbers.
    const detail = req.detail ?? DEFAULT_ASSEMBLY_DETAIL
    const state = shapeAssemblyState(measured.state, detail, resolved.doc, { inputDoc: resolved.doc, baseline: null })
    // perBody is the table detail exists to trim; the aggregate record still
    // answers the size questions under summary and changed.
    return {
      ok: measured.ok,
      kind: 'assembly',
      docHash: resolved.docHash,
      ...shapeAssemblyMeasures(measured.measures, detail),
      ...(detail === 'full' && { instances: measured.state.instances }),
      solve: state.solve,
      mates: state.mates,
      parts: state.parts,
      ...(measured.state.sheets !== undefined && { sheets: measured.state.sheets }),
    }
  },

  async compare(req) {
    const resolved = resolveDoc(req, documents)
    if (!resolved.ok) return { ok: false, error: resolved.error }
    if (resolved.kind === 'drawing') {
      return { ok: false, error: 'compare runs on part and assembly documents; a drawing has no solid to compare' }
    }
    let reference = req.reference
    if (reference === undefined) {
      if (req.referencePath === undefined) {
        return { ok: false, error: 'pass exactly one of "reference" or "referencePath"' }
      }
      try {
        const { file, text } = readProjectReference(req.referencePath)
        // The corpus parser, named by the reference's directory as the corpus
        // suite does, so a file-based reference is held to the same contract.
        reference = parseReference(path.basename(path.dirname(file)), text)
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) }
      }
    }
    if (resolved.kind === 'assembly' && req.sources !== undefined) {
      return { ok: false, error: 'field "sources" applies only to a part or drawing document' }
    }
    const files = readProjectFiles(req.files)
    if (resolved.kind === 'part') {
      const answer = await callKernel<HeadlessCompareResult>('compare', {
        doc: resolved.doc,
        reference,
        docId: req.docId ?? 'mcp',
        files,
        sources: resolved.sources,
      })
      if (!answer.ok) return answer
      const result = answer.value
      return {
        ok: result.ok,
        docHash: resolved.docHash,
        pass: result.pass,
        rows: result.rows,
        measures: result.measures,
        ...replyUnits(resolved.doc),
        compared_in: result.compared_in,
        ...(result.error !== undefined && { error: result.error }),
      }
    }
    const answer = await callKernel<HeadlessAssemblyCompare>('assemblyCompare', {
      doc: resolved.doc,
      parts: resolved.parts,
      reference,
      files,
    })
    if (!answer.ok) return answer
    const result = answer.value
    return {
      ok: result.ok,
      kind: 'assembly',
      docHash: resolved.docHash,
      pass: result.pass,
      rows: result.rows,
      measures: result.measures,
      ...(result.state !== null && {
        instances: result.state.instances,
        solve: result.state.solve,
        mates: result.state.mates,
        parts: result.state.parts,
      }),
      ...(result.error !== undefined && { error: result.error }),
    }
  },

  async export(req) {
    // The same resolver and roots as run's `out`, checked before the export
    // runs: a relative path used to land under app/ and an unwritable one
    // surfaced as a raw JSON-RPC internal error (MCAD stepper F2).
    let out: string
    try {
      out = resolveProjectPath(req.out, 'doc')
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
    const resolved = resolveDoc(req, documents)
    if (!resolved.ok) return { ok: false, error: resolved.error }
    const files = readProjectFiles(req.files)
    if (resolved.kind === 'drawing') {
      if (req.files.length > 0) return { ok: false, error: drawingFilesMessage() }
      if (req.body !== undefined) return { ok: false, error: 'a drawing export takes no body; pass sheet for the sheet id' }
      if (req.face !== undefined) return { ok: false, error: 'a drawing export has no fixed face; face is a flat DXF part argument' }
      if (req.flat !== undefined) return { ok: false, error: 'a drawing export takes no flat option; format "dxf" is already the drawing output' }
      if (req.detail !== undefined) return { ok: false, error: 'detail applies only to assembly exports' }
      return drawingExport(req, resolved, out)
    }
    if (resolved.kind === 'assembly' && req.sources !== undefined) {
      return { ok: false, error: 'field "sources" applies only to a part or drawing document' }
    }
    if (req.format === 'svg' || req.format === 'pdf' || req.format === 'dxf') {
      return { ok: false, error: 'formats "svg", "pdf" and "dxf" are drawing formats; export a drawing document' }
    }
    // The reply carries the build verdict beside the file: export used to be
    // the one tool with no problem channel, so a part with a failed feature or
    // an assembly with a failed solve exported as a clean `ok: true` (E-2).
    let exported: HeadlessExport | HeadlessAssemblyExport | null
    let verdict: Record<string, unknown>
    if (resolved.kind === 'part') {
      if (req.detail !== undefined) {
        return { ok: false, error: 'detail applies only to assembly documents' }
      }
      if (req.format === 'dxf_flat') {
        const answer = await callKernel<HeadlessExport | null>('exportFlatDxf', {
          doc: resolved.doc,
          bodyId: req.body ?? null,
          ...(req.face !== undefined && { face: req.face }),
          partName: req.body ?? 'part',
          includeBendTable: true,
          docId: req.docId ?? 'mcp',
          files,
          sources: resolved.sources,
        })
        if (!answer.ok) return answer
        exported = answer.value
        verdict = {
          ...replyUnits(resolved.doc),
          // A DXF is written in the document's own unit, unlike STEP/STL.
          file_unit: replyUnits(resolved.doc).length_unit,
          ...(exported === null ? {} : {
            features: exported.features,
            ...(exported.notes.length > 0 && { notes: exported.notes }),
          }),
        }
      } else if (req.format === 'step' && req.flat === true) {
        const answer = await callKernel<HeadlessExport | null>('exportFlatStep', {
          doc: resolved.doc,
          bodyId: req.body ?? null,
          ...(req.face !== undefined && { face: req.face }),
          partName: req.body ?? 'part',
          docId: req.docId ?? 'mcp',
          files,
          sources: resolved.sources,
        })
        if (!answer.ok) return answer
        exported = answer.value
        verdict = {
          ...replyUnits(resolved.doc),
          file_unit: 'mm',
          ...(exported === null ? {} : {
            features: exported.features,
            ...(exported.notes.length > 0 && { notes: exported.notes }),
          }),
        }
      } else {
        const answer = await callKernel<HeadlessExport | null>('export', {
          doc: resolved.doc,
          format: req.format,
          bodyId: req.body ?? null,
          docId: req.docId ?? 'mcp',
          files,
          sources: resolved.sources,
        })
        if (!answer.ok) return answer
        exported = answer.value
        // The document's numbers keep their unit; the bytes are millimetres.
        verdict = {
          ...replyUnits(resolved.doc),
          file_unit: 'mm',
          ...(exported === null ? {} : {
            features: exported.features,
            ...(exported.notes.length > 0 && { notes: exported.notes }),
          }),
        }
      }
    } else {
      if (req.format === 'dxf_flat') {
        return { ok: false, error: 'a flat DXF is one part body; export it from the part document' }
      }
      if (req.body !== undefined) {
        return { ok: false, error: 'per-instance export is not supported for an assembly; omit body' }
      }
      const answer = await callKernel<HeadlessAssemblyExport | null>('assemblyExport', {
        doc: resolved.doc,
        parts: resolved.parts,
        format: req.format,
        bodyId: null,
        files,
      })
      if (!answer.ok) return answer
      exported = answer.value
      const detail = req.detail ?? DEFAULT_ASSEMBLY_DETAIL
      verdict = exported === null ? {} : {
        kind: 'assembly',
        // `ok` below still comes from exported.ok, computed from the full state
        // before this trim, so a mate or part problem is not lost with the poses.
        ...shapeAssemblyExport({
          solve: exported.solve,
          mates: exported.mates,
          parts: exported.parts,
          instances: exported.instances,
          summary: exported.summary,
        }, detail),
      }
    }
    if (exported === null) {
      return { ok: false, error: 'local solver unavailable (OCC.js or the Rust solver is not provisioned)' }
    }
    if (exported.bytes === null) {
      return { ...verdict, ok: false, error: 'export produced no solid' }
    }
    try {
      // A fresh run directory may not exist yet, so make the parent at write time.
      mkdirSync(path.dirname(out), { recursive: true })
      writeFileSync(out, exported.bytes)
    } catch (e) {
      return { ...verdict, ok: false, error: e instanceof Error ? e.message : String(e) }
    }
    return {
      ...verdict,
      ok: exported.ok,
      docHash: resolved.docHash,
      file: out,
      format: req.format,
      bytes: exported.bytes.byteLength,
    }
  },

  async select(req) {
    const resolved = resolveDoc(req, documents)
    if (!resolved.ok) return { ok: false, error: resolved.error }
    if (resolved.kind === 'drawing') {
      if (req.drawing === undefined) {
        return { ok: false, error: 'a drawing select takes kind "drawing" and a selector naming a view' }
      }
      if (req.files.length > 0) return { ok: false, error: drawingFilesMessage() }
      const answer = await callKernel<HeadlessDrawingSelectResult>('drawingSelect', {
        doc: resolved.doc,
        sources: resolved.sources,
        view: req.drawing.view,
        predicate: {
          ...(req.drawing.source !== undefined && { source: req.drawing.source }),
          ...(req.drawing.visible !== undefined && { visible: req.drawing.visible }),
          ...(req.drawing.orientation !== undefined && { orientation: req.drawing.orientation }),
          ...(req.drawing.extreme !== undefined && { extreme: req.drawing.extreme }),
          ...(req.drawing.longest !== undefined && { longest: req.drawing.longest }),
          ...(req.drawing.radius !== undefined && { radius: req.drawing.radius }),
          ...(req.drawing.instance !== undefined && { instance: req.drawing.instance }),
        },
      })
      if (!answer.ok) return answer
      return {
        ok: answer.value.ok,
        kind: 'drawing',
        docHash: answer.value.docHash,
        view: answer.value.view,
        count: answer.value.anchors.length,
        anchors: answer.value.anchors,
        ...(answer.value.error !== undefined && { error: answer.value.error }),
      }
    }
    if (resolved.kind === 'assembly' && req.sources !== undefined) {
      return { ok: false, error: 'field "sources" applies only to a part or drawing document' }
    }
    const part = requirePartDoc(resolved, 'select')
    if (!part.ok) return { ok: false, error: part.error }
    const partSources = resolved.kind === 'part' ? resolved.sources : {}
    try {
      const result = await kernel.call('select', {
        doc: part.doc,
        selector: req.selector,
        docId: req.docId ?? 'mcp',
        files: readProjectFiles(req.files),
        sources: partSources,
      }) as SelectResult | null
      if (!result) {
        return { ok: false, error: 'local solver unavailable (OCC.js or the Rust solver is not provisioned)' }
      }
      return selectReply(part.docHash, result, req.detail)
    } catch (e) {
      // An empty match or a bad predicate expression is a tool failure, not a
      // protocol error: the message names the offending clause. A timeout, a
      // lost worker or a fault lands here too, with its own message.
      return { ok: false, error: e instanceof Error ? kernelToolErrorMessage(e) : String(e) }
    }
  },
}

async function main(): Promise<void> {
  const server = createMcpServer(ops)
  const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  for await (const line of lines) {
    // Awaiting here is the serialization the kernel contract needs: the next
    // line is not read until the current tool call has finished.
    const response = await server.handleLine(line)
    if (response !== null) writeProtocol(response + '\n')
  }
  // stdin closed: the worker thread would keep the process alive otherwise.
  await kernel.dispose()
}

main().catch((e: unknown) => {
  console.error(`oversolved-mcp: ${e instanceof Error ? e.message : String(e)}`)
  process.exitCode = 1
})
