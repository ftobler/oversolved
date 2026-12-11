import type { HistoryEntry } from '@/session/History'
import { AssemblySession } from '@/session/assemblySession'
import { MAX_UNDO_DEPTH } from '@/config/undoConfig'
import type { AssemblyDoc } from '@/types/cad'

// The assembly editor's ONE undo/redo session. Module-level on purpose: the page
// can remount while a drag's pointer-up commit is still in flight (the store's
// endPartManipulation runs after the gesture's async solve), and that commit has
// to land in the same history the drag's pre-doc entry lives in. Component
// state would be torn down with the mount; only module or page-session lifetime
// survives it. The stacks and the document live in the Rust engine now; the
// module keeps the handle.
//
// `assemblyStore.undoStack`/`redoStack` are the read mirror the toolbar and the
// tree tooltips subscribe to. `publish` below is their only production writer,
// and the session's `onChange` runs after every entry point, so the mirror
// cannot drift from the engine.

type MirrorWriter = (undo: HistoryEntry<AssemblyDoc>[], redo: HistoryEntry<AssemblyDoc>[]) => void

let writeMirror: MirrorWriter | null = null

// Injected by assemblyStore right after its create(): a store import here would
// close a module cycle (assemblyStore already needs this module's singleton).
export function setAssemblyHistoryMirror(writer: MirrorWriter | null): void {
  writeMirror = writer
}

function publish(): void {
  // Copies of the lists, not the session's arrays: the mirror is for reading,
  // and the session stays their only owner. The entry objects are parsed
  // snapshots that nothing mutates.
  writeMirror?.([...assemblyHistory.undoEntries()], [...assemblyHistory.redoEntries()])
}

/** The editor's module-lifetime assembly session, seeded with the production
 *  undo cap and republishing the store mirror on every entry point. */
export const assemblyHistory = new AssemblySession(publish)

/** The history depth the editor runs under, exported so a caller opening a
 *  replacement session names the same stack size. */
export const ASSEMBLY_HISTORY_CAP = MAX_UNDO_DEPTH
