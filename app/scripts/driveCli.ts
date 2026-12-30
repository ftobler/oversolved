// The headless drive CLI: run scripts, list the command registry, measure and
// export documents, and replay repro journals through the real in-process
// kernel. Beside regenCorpus.ts and under the same --experimental-strip-types
// recipe (with driveCli.register.mjs, whose hooks add the import.meta.env shim
// the app sources need outside Vite). The operations themselves live in
// src/drive/headlessOps.ts, shared with the MCP server so the two surfaces
// cannot drift.
//
// One session per process is the v1 contract: solveLocally's cross-solve
// checkpoint cache is single-writer module state, so two sessions would
// interleave their caches. Split into two processes instead.
//
// Usage:
//   npm run drive -- run <script.json> [--doc <file>] [--out <doc.(yaml|json)>] [--repro <file>]
//                     [--file <id>=<path>] [--doc-id <id>] [--frames all]
//   npm run drive -- commands
//   npm run drive -- measure <doc.(yaml|json)> [--file <id>=<path>]
//   npm run drive -- compare <doc.(yaml|json)> <reference.json> [--file <id>=<path>] [--doc-id <id>]
//   npm run drive -- export <doc.(yaml|json)> --format step|stl [--out <file>] [--body <id>] [--file <id>=<path>]
//   npm run drive -- replay <repro.json>
//
// --file supplies the bytes for an import_step feature's file_id, or for an
// import_dxf step's file id (repeatable).
// --out for run chooses JSON by a .json extension and YAML otherwise; the path
// must resolve inside the project's tmp/ or bugreports/.
// Every command prints one JSON object on stdout; diagnostics go to stderr.

// Installs the Node document package; the load gate is Rust.
import './installDocWasm'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parse as parseYaml } from 'yaml'
import { setOccLoader } from '@/kernel/solveLocally'
import { loadOcc, resetOcc } from '@/kernel/occ/loadOcc'
import { loadSolverFresh } from '@/wasm-kernel/loadSolver'
import { setSketchSolverLoader } from '@/kernel/features/sketch'
import type { PartDoc } from '@/types/cad'
import type { DrawingDoc } from '@/types/generated/drawing'
import { docLoadErrorMessage, loadAssemblyDoc, loadPartDoc } from '@/persistence/docSchema'
import { createHeadlessPart } from '@/drive/headlessPart'
import { runHeadless, measureHeadless, compareHeadless, exportHeadless, seedBuiltins, emptyDriveDoc, runDrawing, measureDrawing, exportDrawing } from '@/drive/headlessOps'
import { drawingCommandCatalog, ensureNodeDrawingWasm } from '@/drive/headlessDrawing'
import { replyUnits, stampLoadedDoc } from '@/drive/mcpDocRef'
import { commandCatalog } from '@/drive/commandCatalog'
import { PART_COMMAND_SPECS } from '@/session/partCommandSpecs'
import { createDriveJournal, type AssemblyReproPayload, type DrawingReproPayload, type ReproPayload } from '@/drive/journal'
import { replayAssemblyJournal, replayDrawingJournal, replayJournal } from '@/drive/replay'
import { AssemblySession } from '@/session/assemblySession'
import { openDrawing } from '@/drawing/engine'
import { parseReference } from '@/translations/corpus'
import type { ScriptStep } from '@/drive/scriptRunner'
import { routeKernelStdoutToStderr } from './kernelStdout'
import { resolveProjectPath, writeDocFile } from './docPath'

// ─── kernel bootstrap ───

// The headless OCC loader and the nodejs solver builds; without them
// solveLocally returns null and every solve reports "unavailable". The sketch
// module is a loader, not bytes: a sketch trap has to be replaced by a fresh
// module, and only the loader can make one.
setOccLoader(loadOcc, resetOcc)
setSketchSolverLoader(loadSolverFresh)

// The kernel's own prints (the OCC STEP writer's transfer banner) must not
// land on stdout: printJson writes through the saved writer, and everything
// else is forwarded to stderr.
const writeStdout = routeKernelStdoutToStderr()

// ─── argument parsing ───

interface Args {
  command: string | undefined
  positional: string[]
  // Last value wins per flag, as before; `repeated` keeps every value so a
  // flag like --file can appear once per imported file.
  flags: Record<string, string>
  repeated: Record<string, string[]>
}

function parseArgs(argv: string[]): Args {
  const [command, ...rest] = argv
  const positional: string[] = []
  const flags: Record<string, string> = {}
  const repeated: Record<string, string[]> = {}
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]
    if (arg.startsWith('--')) {
      // The first '=' splits name from value, so a value may carry '=' (a
      // --file value is itself id=path).
      const eq = arg.indexOf('=')
      let name: string
      let value: string
      if (eq >= 2) {
        name = arg.slice(2, eq)
        value = arg.slice(eq + 1)
      } else {
        name = arg.slice(2)
        const next = rest[i + 1]
        if (next === undefined || next.startsWith('--')) value = 'true'
        else { value = next; i++ }
      }
      flags[name] = value
      ;(repeated[name] ??= []).push(value)
    } else {
      positional.push(arg)
    }
  }
  return { command, positional, flags, repeated }
}

const USAGE = `usage: drive <run|commands|measure|compare|export|replay> [args] [--flags]
  run <script.(json|yaml)> [--doc <file>] [--out <doc.(yaml|json)>] [--repro <file>] [--file <id>=<path>] [--source <doc_id>=<path>] [--doc-id <id>] [--frames all] [--kind part|drawing]
  commands [--kind part|drawing]
  measure <doc.(yaml|json)> [--file <id>=<path>] [--doc-id <id>] [--kind part|drawing] [--source <doc_id>=<path>]
  compare <doc.(yaml|json)> <reference.json> [--file <id>=<path>] [--source <doc_id>=<path>] [--doc-id <id>]
  export <doc.(yaml|json)> --format step|stl [--out <file>] [--body <id>] [--file <id>=<path>] [--source <doc_id>=<path>]
  export <drawing.yaml> --kind drawing [--format svg|pdf|dxf] [--out <file>] [--sheet <id>] [--layers VISIBLE,HIDDEN] [--source <doc_id>=<path>]
  replay <repro.json> [--source <doc_id>=<path>]
--out for run writes JSON for a .json path and YAML otherwise, inside tmp/ or bugreports/.
All --out and --repro paths must resolve inside tmp/ or bugreports/ and are
checked before the script runs; a missing parent is created.
--file and --source paths resolve against the repo root and must stay inside tmp/, bugreports/ or scratch/.
--source binds a drawing view's source.doc_id or a part derive's source doc_id to a part document file (repeatable).`

// ─── file helpers ───

function readYamlFile(file: string): unknown {
  return parseYaml(readFileSync(file, 'utf8'))
}

function readDoc(file: string): PartDoc {
  const parsed = readYamlFile(file)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${file}: expected a document object`)
  }
  // The same loader the app reads through: a legacy shape is healed and a
  // document the app would refuse fails here by field instead of reaching the
  // kernel half-parsed.
  const loaded = loadPartDoc(parsed, { name: file })
  if (!loaded.ok) throw new Error(docLoadErrorMessage(loaded.error))
  return seedBuiltins(stampLoadedDoc(loaded.doc))
}

function readDrawingDoc(file: string): DrawingDoc {
  const parsed = readYamlFile(file)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${file}: expected a drawing document object`)
  }
  if ((parsed as { kind?: unknown }).kind !== 'drawing') {
    throw new Error(`${file}: expected kind: drawing`)
  }
  return parsed as DrawingDoc
}

function readKind(args: Args): 'part' | 'assembly' | 'drawing' {
  const kind = args.flags.kind ?? 'part'
  if (kind !== 'part' && kind !== 'assembly' && kind !== 'drawing') {
    throw new UsageError('--kind accepts part, assembly or drawing')
  }
  return kind
}

// The drawing and derive source binding: repeated --source <doc_id>=<part doc file>.
function readSources(args: Args): ReadonlyMap<string, PartDoc> {
  const entries = args.repeated.source ?? []
  const sources = new Map<string, PartDoc>()
  for (const entry of entries) {
    const eq = entry.indexOf('=')
    if (eq <= 0 || eq === entry.length - 1) {
      throw new UsageError(`--source expects <doc_id>=<path>, got "${entry}"`)
    }
    sources.set(entry.slice(0, eq), readDoc(resolveProjectPath(entry.slice(eq + 1), 'input')))
  }
  return sources
}

// The DXF layer filter: --layers VISIBLE,HIDDEN, comma-separated or
// repeated, like --file and --source. Names are trimmed, and an empty
// name is a usage error rather than a silent no-op, matching the MCP
// export's layer validation.
function readLayers(args: Args): string[] | undefined {
  const entries = args.repeated.layers ?? []
  if (entries.length === 0) return undefined
  const layers: string[] = []
  for (const entry of entries) {
    for (const part of entry.split(',')) {
      const name = part.trim()
      if (name.length === 0) {
        throw new UsageError(`--layers expects a non-empty layer name, got "${entry}"`)
      }
      layers.push(name)
    }
  }
  return layers
}

function readSteps(file: string): ScriptStep[] {
  const parsed = readYamlFile(file)
  const steps = Array.isArray(parsed) ? parsed : (parsed as { steps?: unknown })?.steps
  if (!Array.isArray(steps)) throw new Error(`${file}: expected a steps array`)
  for (const [index, step] of steps.entries()) {
    if (typeof step !== 'object' || step === null) throw new Error(`${file}: step ${index} is not an object`)
    const record = step as Record<string, unknown>
    // typeof null is 'object', so the mutation arm needs the explicit check:
    // a null mutation must fail here with the step named, not as a TypeError
    // deep inside the runner (where the catch block reads mutation.type).
    if (typeof record.command !== 'string' && (typeof record.mutation !== 'object' || record.mutation === null)) {
      throw new Error(`${file}: step ${index} needs a command or a mutation`)
    }
  }
  return steps as ScriptStep[]
}

function printJson(value: unknown): void {
  writeStdout(JSON.stringify(value) + '\n')
}

// The solve file map from repeated `--file <id>=<path>` flags: the bytes for
// an import_step feature's file_id or an import_dxf step's file id, exactly
// what the browser's file registry hands the worker. The path follows the
// project read rule, the same one the MCP `files` map uses, so one spelling
// names one file on both surfaces.
function readFiles(args: Args): ReadonlyMap<string, Uint8Array> | undefined {
  const entries = args.repeated.file ?? []
  if (entries.length === 0) return undefined
  const files = new Map<string, Uint8Array>()
  for (const entry of entries) {
    const eq = entry.indexOf('=')
    if (eq <= 0 || eq === entry.length - 1) {
      throw new UsageError(`--file expects <id>=<path>, got "${entry}"`)
    }
    const file = resolveProjectPath(entry.slice(eq + 1), 'input')
    files.set(entry.slice(0, eq), new Uint8Array(readFileSync(file)))
  }
  return files
}

// ─── commands ───

async function runDrawingCommand(args: Args, scriptFile: string): Promise<number> {
  const out = args.flags.out === undefined ? null : resolveProjectPath(args.flags.out, 'doc')
  const reproOut = args.flags.repro === undefined ? null : resolveProjectPath(args.flags.repro, 'doc')
  const steps = readSteps(scriptFile) as unknown as Parameters<typeof runDrawing>[0]['steps']
  const doc = args.flags.doc ? readDrawingDoc(args.flags.doc) : null
  const result = await runDrawing({
    doc,
    steps,
    sources: readSources(args),
  })
  let saved: { file: string; format: string } | null = null
  if (out !== null) saved = writeDocFile(out, result.doc)
  if (reproOut !== null) {
    if (!result.repro) throw new Error('run recorded no drawing change; nothing to reproduce')
    mkdirSync(path.dirname(reproOut), { recursive: true })
    writeFileSync(reproOut, JSON.stringify(result.repro, null, 1) + '\n')
  }
  printJson({
    ok: result.ok,
    kind: 'drawing',
    steps: result.steps,
    docHash: result.docHash,
    features: result.features,
    views: result.views,
    summary: result.summary,
    length_unit: result.doc.length_unit ?? 'mm',
    ...(saved !== null && { file: saved.file, format: saved.format }),
  })
  return result.ok ? 0 : 1
}

async function runCommand(args: Args): Promise<number> {
  const scriptFile = args.positional[0]
  if (!scriptFile) throw new UsageError('run needs a script file')
  const kind = readKind(args)
  if (kind === 'drawing') return runDrawingCommand(args, scriptFile)
  if (kind === 'assembly') throw new UsageError('the CLI runs part scripts; use the MCP server for assemblies')
  // 'all' is the one value the filter option takes, mirroring the MCP argument.
  const frames = args.flags.frames
  if (frames !== undefined && frames !== 'all') throw new UsageError('--frames accepts only "all"')
  // Resolve both writes before the script runs: a path outside tmp/ or
  // bugreports/ must be refused without doing the work it would have saved.
  const out = args.flags.out === undefined ? null : resolveProjectPath(args.flags.out, 'doc')
  const reproOut = args.flags.repro === undefined ? null : resolveProjectPath(args.flags.repro, 'doc')
  const steps = readSteps(scriptFile)
  const doc = args.flags.doc
    ? readDoc(args.flags.doc)
    : emptyDriveDoc()
  const journal = createDriveJournal(doc)
  const result = await runHeadless({
    doc,
    steps,
    docId: args.flags['doc-id'] ?? 'cli',
    files: readFiles(args),
    sources: readSources(args),
    journal,
    ...(frames !== undefined && { frames }),
  })

  let saved: { file: string; format: string } | null = null
  if (out !== null) {
    if (!result.doc) throw new Error('run produced no document')
    saved = writeDocFile(out, result.doc)
  }
  if (reproOut !== null) {
    const repro = journal.repro()
    if (!repro) throw new Error('run recorded no doc-changing command; nothing to reproduce')
    // A fresh run directory may not exist yet, so make the parent at write time.
    mkdirSync(path.dirname(reproOut), { recursive: true })
    writeFileSync(reproOut, JSON.stringify(repro, null, 1) + '\n')
  }

  printJson({
    ok: result.ok,
    solved: result.solved,
    steps: result.outcome.steps,
    docHash: result.docHash,
    solve: result.solve,
    features: result.features,
    ...(result.notes.length > 0 && { notes: result.notes }),
    featureDeltas: result.featureDeltas,
    // The same rule the MCP run reply uses: an empty or absent map is omitted.
    ...(result.frames !== null && Object.keys(result.frames).length > 0 && { frames: result.frames }),
    ...(result.curves !== null && Object.keys(result.curves).length > 0 && { curves: result.curves }),
    ...replyUnits(result.doc),
    ...(saved !== null && { file: saved.file, format: saved.format }),
  })
  return result.ok ? 0 : 1
}

async function commandsCommand(args: Args): Promise<number> {
  const kind = readKind(args)
  if (kind === 'drawing') {
    if (!ensureNodeDrawingWasm()) {
      printJson({ ok: false, error: 'the drawing document package is not available in this build' })
      return 1
    }
    printJson({ ok: true, commands: drawingCommandCatalog() })
    return 0
  }
  if (kind === 'assembly') throw new UsageError('the CLI lists the part and drawing command tables; use the MCP server for assemblies')
  // A fresh seeded session supplies the live enabled verdicts; reading the
  // catalog runs no spec body and starts no solve.
  const part = createHeadlessPart({
    doc: emptyDriveDoc(),
    docId: 'cli-commands',
  })
  printJson({
    ok: true,
    commands: commandCatalog(PART_COMMAND_SPECS, id => part.registry.enabled(id)),
  })
  return 0
}

async function measureCommand(args: Args): Promise<number> {
  const file = args.positional[0]
  if (!file) throw new UsageError('measure needs a document file')
  const kind = readKind(args)
  if (kind === 'drawing') {
    const result = await measureDrawing(readDrawingDoc(file), { sources: readSources(args) })
    printJson({
      ok: result.ok,
      kind: 'drawing',
      docHash: result.docHash,
      features: result.features,
      views: result.views,
      length_unit: result.doc.length_unit ?? 'mm',
    })
    return result.ok ? 0 : 1
  }
  if (kind === 'assembly') throw new UsageError('the CLI measures part documents; use the MCP server for assemblies')
  const doc = readDoc(file)
  const measure = await measureHeadless(doc, {
    docId: args.flags['doc-id'] ?? 'cli',
    files: readFiles(args),
    sources: readSources(args),
  })
  if (!measure) {
    printJson({ ok: false, error: 'local solver unavailable (OCC.js or the Rust solver is not provisioned)' })
    return 1
  }
  printJson({
    ok: measure.ok,
    ...measure.measures,
    features: measure.features,
    ...(measure.notes.length > 0 && { notes: measure.notes }),
    frames: measure.frames,
    ...(Object.keys(measure.curves).length > 0 && { curves: measure.curves }),
    ...replyUnits(doc),
  })
  return measure.ok ? 0 : 1
}

async function compareCommand(args: Args): Promise<number> {
  const file = args.positional[0]
  const referenceFile = args.positional[1]
  if (!file) throw new UsageError('compare needs a document file')
  if (!referenceFile) throw new UsageError('compare needs a reference.json file')
  const doc = readDoc(file)
  // Name the parse errors by the case directory, as the corpus suite does.
  const referenceName = path.basename(path.dirname(path.resolve(referenceFile)))
  const reference = parseReference(referenceName, readFileSync(referenceFile, 'utf8'))
  const result = await compareHeadless(doc, reference, {
    docId: args.flags['doc-id'] ?? 'cli',
    files: readFiles(args),
    sources: readSources(args),
  })
  printJson({ ...result, ...replyUnits(doc) })
  if (!result.ok) return 1
  return result.pass ? 0 : 1
}

async function exportCommand(args: Args): Promise<number> {
  const file = args.positional[0]
  if (!file) throw new UsageError('export needs a document file')
  const kind = readKind(args)
  if (kind === 'drawing') {
    const format = args.flags.format ?? 'svg'
    if (format !== 'svg' && format !== 'pdf' && format !== 'dxf') {
      throw new UsageError('a drawing exports --format svg, pdf or dxf')
    }
    if (format === 'pdf' && args.flags.sheet !== undefined) {
      throw new UsageError('a PDF exports every sheet; --sheet applies to svg or dxf')
    }
    const layers = readLayers(args)
    if (layers !== undefined && format !== 'dxf') {
      throw new UsageError('--layers applies to --format dxf only')
    }
    const out = resolveProjectPath(args.flags.out ?? `tmp/out.${format}`, 'doc')
    const result = await exportDrawing(readDrawingDoc(file), {
      sources: readSources(args),
      format,
      ...(args.flags.sheet !== undefined && { sheet: args.flags.sheet }),
      ...(layers !== undefined && { layers }),
    })
    const base = {
      ok: result.ok,
      kind: 'drawing',
      docHash: result.docHash,
      format,
      ...(result.sheet !== '' && { sheet: result.sheet }),
      features: result.features,
      views: result.views,
      length_unit: result.doc.length_unit ?? 'mm',
      file_unit: format === 'pdf' ? 'pt' : 'mm',
      ...(result.notes !== undefined && result.notes.length > 0 && { notes: result.notes }),
      ...(result.error !== undefined && { error: result.error }),
    }
    const bytes = format === 'svg'
      ? Buffer.byteLength(result.svg, 'utf8')
      : result.bytes?.length ?? 0
    if (format === 'svg' ? result.svg === '' : bytes === 0) {
      printJson({ ...base, ok: false })
      return 1
    }
    mkdirSync(path.dirname(out), { recursive: true })
    if (format === 'svg') writeFileSync(out, result.svg, 'utf8')
    else writeFileSync(out, Buffer.from(result.bytes ?? new Uint8Array()))
    printJson({
      ...base,
      file: out,
      bytes,
    })
    return result.ok ? 0 : 1
  }
  if (kind === 'assembly') throw new UsageError('the CLI exports part documents; use the MCP server for assemblies')
  const format = args.flags.format
  if (format !== 'step' && format !== 'stl') throw new UsageError('export needs --format step|stl')
  // Resolve the output before the kernel export runs: a path outside tmp/ or
  // bugreports/ must be refused without doing the work it would have saved.
  const out = resolveProjectPath(args.flags.out ?? `tmp/out.${format}`, 'doc')
  const doc = readDoc(file)
  const exported = await exportHeadless(doc, {
    format,
    bodyId: args.flags.body ?? null,
    docId: args.flags['doc-id'] ?? 'cli',
    files: readFiles(args),
    sources: readSources(args),
  })
  if (!exported) {
    printJson({ ok: false, error: 'local solver unavailable (OCC.js or the Rust solver is not provisioned)' })
    return 1
  }
  if (!exported.bytes) {
    printJson({
      ok: false,
      features: exported.features,
      ...(exported.notes.length > 0 && { notes: exported.notes }),
      ...replyUnits(doc),
      file_unit: 'mm',
      error: 'export produced no solid',
    })
    return 1
  }
  // A fresh run directory may not exist yet, so make the parent at write time.
  mkdirSync(path.dirname(out), { recursive: true })
  writeFileSync(out, exported.bytes)
  printJson({
    ok: exported.ok,
    file: out,
    format,
    bytes: exported.bytes.byteLength,
    features: exported.features,
    ...(exported.notes.length > 0 && { notes: exported.notes }),
    ...replyUnits(doc),
    file_unit: 'mm',
  })
  return exported.ok ? 0 : 1
}

async function replayCommand(args: Args): Promise<number> {
  const file = args.positional[0]
  if (!file) throw new UsageError('replay needs a repro file')
  const raw = readYamlFile(file) as { kind?: unknown; journal?: unknown }
  if (raw?.kind === 'oversolved-assembly-repro') {
    const repro = raw as AssemblyReproPayload
    if (!Array.isArray(repro.journal)) throw new Error(`${file}: not an oversolved assembly repro payload`)
    const baseline = loadAssemblyDoc(repro.doc, { name: file })
    if (!baseline.ok) throw new Error(docLoadErrorMessage(baseline.error))
    const session = new AssemblySession()
    const opened = session.open(baseline.doc)
    if (!opened.ok) throw new Error(opened.message)
    try {
      const outcome = replayAssemblyJournal(repro, session)
      printJson(outcome)
      return outcome.ok ? 0 : 1
    } finally {
      session.close()
    }
  }
  if (raw?.kind === 'oversolved-drawing-repro') {
    const repro = raw as DrawingReproPayload
    if (!Array.isArray(repro.journal)) throw new Error(`${file}: not an oversolved drawing repro payload`)
    if (!ensureNodeDrawingWasm()) throw new Error('the drawing document package is not available in this build')
    const opened = openDrawing(JSON.stringify(repro.doc))
    if (!opened.ok) throw new Error(opened.message)
    try {
      const outcome = replayDrawingJournal(repro, opened.handle)
      printJson(outcome)
      return outcome.ok ? 0 : 1
    } finally {
      opened.handle.dispose()
    }
  }
  const repro = raw as ReproPayload
  if (repro?.kind !== 'oversolved-repro' || !Array.isArray(repro.journal)) {
    throw new Error(`${file}: not an oversolved repro payload`)
  }
  // The replay installs its own fresh seeded source and applies the recorded
  // mutations to a session, hashing synchronously around each apply. The
  // recorded baseline crosses the same loader as any stored document, so a
  // repro carrying a shape the app would refuse fails here by field.
  const baseline = loadPartDoc(repro.doc, { name: file })
  if (!baseline.ok) throw new Error(docLoadErrorMessage(baseline.error))
  const part = createHeadlessPart({ doc: baseline.doc, docId: 'replay', sources: readSources(args) })
  const outcome = await replayJournal(repro, part.session, () => part.idle())
  printJson(outcome)
  return outcome.ok ? 0 : 1
}

class UsageError extends Error {}

// ─── entry ───

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2))
  switch (args.command) {
    case 'run': return runCommand(args)
    case 'commands': return commandsCommand(args)
    case 'measure': return measureCommand(args)
    case 'compare': return compareCommand(args)
    case 'export': return exportCommand(args)
    case 'replay': return replayCommand(args)
    default:
      console.error(USAGE)
      return 2
  }
}

main()
  .then(code => { process.exitCode = code })
  .catch((e: unknown) => {
    if (e instanceof UsageError) {
      console.error(`drive: ${e.message}\n${USAGE}`)
      process.exitCode = 2
      return
    }
    printJson({ ok: false, error: e instanceof Error ? e.message : String(e) })
    process.exitCode = 1
  })
