import { useEffect, useRef, useState } from 'react'
import { hasOpenModal } from '@/utils/core/modalEscape'
import { dropContents, type DropContents } from '@/workspace/dropImport'

// The document pages' one drop receiver. Registered on the window rather than a
// page element, so a drop over the header, the sidebar or the tile grid is the
// same gesture; and only a drag that carries Files is touched at all, which
// leaves the chip's `text/plain` reorder and internal tile drags completely
// alone.
//
// Every way a drop can stand down lives here, not in the pages: an import in
// flight (`enabled`), and an open shared-shell dialog or menu. The modal check
// reads the app's modal registry, so a dialog added later blocks drops without
// either page enumerating its dialogs.
export interface UseFileDropOptions {
  onDrop: (contents: DropContents) => void
  onBlocked?: (reason: 'modal') => void
  enabled?: boolean
}

export function useFileDrop(opts: UseFileDropOptions): { active: boolean } {
  const [active, setActive] = useState(false)
  // The listeners are registered once, so they read the newest options through
  // a ref: a drop that lands just after a render sees the current `enabled` and
  // the current callbacks, not the ones from mount.
  const latest = useRef(opts)
  useEffect(() => {
    latest.current = opts
  })

  useEffect(() => {
    // Enter and leave fire for every child the pointer crosses, so a boolean
    // would clear the overlay while the file is still over the page. The depth
    // counter is what tells "still over a child" from "left the window".
    let depth = 0
    const clear = () => {
      depth = 0
      setActive(false)
    }
    const isFileDrag = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files')

    const onDragEnter = (e: DragEvent) => {
      if (!isFileDrag(e)) return
      e.preventDefault()
      depth += 1
      setActive(true)
    }

    const onDragOver = (e: DragEvent) => {
      if (!isFileDrag(e)) return
      // The browser's own default is to navigate to the dropped file; a drop is
      // an import instead, every time.
      e.preventDefault()
      if (e.dataTransfer !== null) e.dataTransfer.dropEffect = 'copy'
    }

    const onDragLeave = (e: DragEvent) => {
      if (!isFileDrag(e)) return
      depth = Math.max(0, depth - 1)
      if (depth === 0) setActive(false)
    }

    const onDropEvent = (e: DragEvent) => {
      if (!isFileDrag(e)) return
      e.preventDefault()
      clear()
      const options = latest.current
      if (options.enabled === false) return
      if (hasOpenModal()) {
        options.onBlocked?.('modal')
        return
      }
      // Synchronous: the DataTransfer is cleared at the first await.
      options.onDrop(dropContents(e.dataTransfer))
    }

    window.addEventListener('dragenter', onDragEnter)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onDropEvent)
    // A drag that leaves the window can end without a dragleave (alt-tab, a drop
    // on another app), and the overlay must not survive that.
    window.addEventListener('blur', clear)
    return () => {
      window.removeEventListener('dragenter', onDragEnter)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onDropEvent)
      window.removeEventListener('blur', clear)
    }
  }, [])

  return { active }
}
