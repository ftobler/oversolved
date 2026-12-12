// The editor page's half of the view-options projection.
//
// The page owns the open document, so it publishes the document's `view` block
// into `viewOptionsStore` (what every viewport component reads) and registers
// the page's mutation dispatch (so a dropdown row reaches the document with an
// undo entry). One hook, called by the part and the assembly editor, keeps the
// two editors from growing different wiring.
//
// The projection runs in a layout effect: the viewport paints in the same
// commit, and a document opened with edges off must not flash them on first
// paint. The dispatch registration is an ordinary effect, separate from the
// projection, so an editor re-render that mints a fresh callback cannot replay
// the projection.

import { useEffect, useLayoutEffect } from 'react'
import {
  setViewOptionDispatcher,
  useViewOptionsStore,
  type ViewOptionDispatcher,
} from '@/stores/viewOptionsStore'
import type { ViewDocument } from '@/utils/viewOptions'

export function useViewOptionsDocument(doc: ViewDocument, dispatch: ViewOptionDispatcher | null): void {
  useLayoutEffect(() => {
    useViewOptionsStore.getState().applyView(doc)
  }, [doc])

  useEffect(() => {
    setViewOptionDispatcher(dispatch)
    return () => setViewOptionDispatcher(null)
  }, [dispatch])
}
