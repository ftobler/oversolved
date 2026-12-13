import '@/components/shared/DropOverlay.css'

// The cue for a file drag, while one is over a document page. Purely visual: no
// state and no effects, because the gesture itself lives in useFileDrop. It is
// `aria-hidden` and takes no pointer events, so neither the drag listeners nor
// a screen reader treat the overlay as something to interact with; the result is
// announced by the toast or the copy dialog.
export default function DropOverlay({ visible, label }: { visible: boolean; label: string }) {
  if (!visible) return null
  return (
    <div className="drop-overlay" aria-hidden="true">
      <div className="drop-overlay-frame">
        <span className="material-icons drop-overlay-glyph">file_download</span>
        <span className="drop-overlay-label">{label}</span>
        <span className="drop-overlay-detail">Files are copied; the originals are left alone.</span>
      </div>
    </div>
  )
}
