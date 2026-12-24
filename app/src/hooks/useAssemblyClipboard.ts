// Ctrl+C / Ctrl+V of part instances in the assembly editor, on the browser's
// native copy and paste events like the sketch clipboard (useSketchClipboard):
// the events carry the text synchronously, need no permission prompt and work
// on a plain-http dev server. A focused input keeps the browser's own text
// handling.
//
// Copy writes an `assembly-parts` clip of the selected rows (or the selected
// part) and the mates between them. Paste plans new instances of the same
// documents, under the cursor when it is over the 3D view and at the copied
// poses otherwise, and lands them, with the carried mates, as one `paste_parts`
// undo step, then selects the pasted rows. A paste whose text is not an
// Oversolved clip at all is left to the browser; a clip of another kind says
// what it holds.

import { useEffect, useRef } from 'react'
import type { AssemblyDoc } from '@/types/cad'
import { isEditableTarget } from '@/hooks/commandRegistry'
import { modalOwnsEscape } from '@/utils/core/modalEscape'
import { useAssemblyStore } from '@/stores/assemblyStore'
import type { AssemblyOperationInputs } from '@/utils/assemblyOperations'
import {
  LEAF_NOT_COPYABLE, NOT_OURS, assemblyClipCentre, assemblyCopyMessage, buildAssemblyClip, parseAssemblyClip,
  planAssemblyPaste, serializeAssemblyClip, type AssemblyPasteContext,
} from '@/utils/clipboard/assemblyClipboard'
import type { Vec3 } from '@/utils/transform3d'

export interface AssemblyClipboardOptions {
  // The engine's live document: the paste plans against it, not a React
  // mirror an effect has not published yet.
  liveDoc: () => AssemblyDoc | null
  workspace: string
  knownPartIds: () => ReadonlySet<string> | null
  knownAssemblyIds: () => ReadonlySet<string> | null
  nameOf: (docId: string) => string | undefined
  cycleReasonFor: (docId: string) => string | undefined
  // The viewport's two answers, null while it is not mounted: the middle of the
  // named parts as drawn, and the shift from that point to the cursor (null
  // unless the cursor is over the 3D view).
  partsCentre: (handles: readonly string[]) => Vec3 | null
  shiftToCursor: (centre: Vec3) => Vec3 | null
  // The page's paste: close any open editor, then run the operation. It throws
  // on a refusal (the preflight or the engine), which this hook reports.
  paste: (input: AssemblyOperationInputs['paste_parts']) => void
  reject: (message: string) => void
  info: (message: string) => void
}

/** The part handles a copy takes: the tree's part rows, else the selected part.
 *  A leaf picked inside a sub-assembly is a refusal, not an empty copy. */
export function assemblyCopyHandles(): string[] | { reason: string } {
  const { rowSelection, subject } = useAssemblyStore.getState()
  if (subject?.kind === 'part' && subject.leafPath !== undefined) return { reason: LEAF_NOT_COPYABLE }
  if (rowSelection?.kind === 'part' && rowSelection.ids.size > 0) return [...rowSelection.ids]
  return subject?.kind === 'part' ? [subject.handle] : []
}

/** True when the event is not the assembly's to take: a focused input, an open
 *  dialog (whose buttons hold focus, the keyboard registry's own stand-down), or
 *  page text the user selected to copy. */
function notMine(event: Event): boolean {
  if (isEditableTarget(event) || modalOwnsEscape()) return true
  const selection = typeof window === 'undefined' ? null : window.getSelection()
  return event.type === 'copy' && selection !== null && !selection.isCollapsed
}

/** Mount the native copy and paste handlers for the assembly clipboard. */
export function useAssemblyClipboard(options: AssemblyClipboardOptions): void {
  const live = useRef(options)

  useEffect(() => {
    live.current = options
  })

  useEffect(() => {
    const onCopy = (event: Event): void => {
      if (notMine(event)) return
      const { liveDoc, workspace, partsCentre, reject, info } = live.current
      const doc = liveDoc()
      if (doc === null) return
      const handles = assemblyCopyHandles()
      if (!Array.isArray(handles)) {
        event.preventDefault()
        reject(handles.reason)
        return
      }
      // Nothing of the assembly is selected: the browser's own copy runs.
      const poses = useAssemblyStore.getState().settledPoses()
      const built = buildAssemblyClip(doc, handles, poses, workspace, partsCentre(handles))
      if (built === null) return
      const data = (event as ClipboardEvent).clipboardData
      if (data === null || data === undefined) {
        reject('Cannot copy: this browser did not provide a clipboard.')
        return
      }
      data.setData('text/plain', serializeAssemblyClip(built.clip))
      event.preventDefault()
      info(assemblyCopyMessage(built.clip.parts.length, built.clip.mates.length, built.droppedMates))
    }

    const onPaste = (event: Event): void => {
      if (notMine(event)) return
      const text = (event as ClipboardEvent).clipboardData?.getData('text/plain') ?? ''
      if (text.trim().length === 0) return
      const parsed = parseAssemblyClip(text)
      // Text that is not our clip at all is the browser's business; a clip of
      // ours that this editor cannot take is reported.
      if ('reason' in parsed && parsed.reason === NOT_OURS) return
      event.preventDefault()
      const { reject } = live.current
      if ('reason' in parsed) {
        reject(parsed.reason)
        return
      }
      const opts = live.current
      const doc = opts.liveDoc()
      if (doc === null) {
        reject('Cannot paste: the assembly is not open.')
        return
      }
      const context: AssemblyPasteContext = {
        doc,
        workspace: opts.workspace,
        knownPartIds: opts.knownPartIds(),
        knownAssemblyIds: opts.knownAssemblyIds(),
        nameOf: opts.nameOf,
        cycleReasonFor: opts.cycleReasonFor,
      }
      const plan = planAssemblyPaste(parsed, context, opts.shiftToCursor(assemblyClipCentre(parsed)))
      if ('reason' in plan) {
        reject(plan.reason)
        return
      }
      try {
        opts.paste({ parts: plan.parts, mates: plan.mates })
      } catch {
        // The plan checked the same guards a moment ago, so this is a race
        // (the workspace changed in another tab) or an engine refusal; both
        // messages name raw ids, which UI text never shows.
        reject('Cannot paste: the assembly refused the parts. Copy them again and retry.')
        return
      }
      const after = opts.liveDoc()
      const landed = (after?.features ?? []).some(f => f.instance?.handle === plan.handles[0])
      if (!landed) {
        reject('Cannot paste: the assembly did not take the parts.')
        return
      }
      useAssemblyStore.getState().selectPartRows(plan.handles)
    }

    document.addEventListener('copy', onCopy)
    document.addEventListener('paste', onPaste)
    return () => {
      document.removeEventListener('copy', onCopy)
      document.removeEventListener('paste', onPaste)
    }
  }, [])
}
