import { useEffect, useRef, useState } from 'react'
import { useSketchEditorStore, useSketchUiStore } from '@/stores/sketchEditorStore'
import { executeCommand } from '@/hooks/commandRegistry'
import { useSketchToolGate } from '@/hooks/useSketchToolGate'
import { toolButtonState } from '@/utils/toolGate'
import ToolbarButton from '@/components/Toolbar/ToolbarButton'
import NgonSidesPopover from '@/components/Toolbar/tools/NgonSidesPopover'
import toolbarNgonIcon from '@/assets/icons/toolbar-ngon.svg'

export default function NgonTool() {
  const activeTool = useSketchEditorStore(s => s.activeTool)
  const gate = useSketchToolGate()
  const ngonSides = useSketchUiStore(s => s.ngonSides)
  const setNgonSides = useSketchUiStore(s => s.setNgonSides)
  const isActive = activeTool === 'ngon'
  const buttonRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  // Raw text while the field owns the cursor. Committing every keystroke
  // round-trips through the store clamp, so typing "12" collapses to 3 then
  // jumps to 32 and values like 10 are unreachable by keyboard. The draft is
  // display-only: the store (and with it the live preview) only ever sees
  // committed, clamped values.
  const [draft, setDraft] = useState<string | null>(null)
  const draftRef = useRef<string | null>(null)
  const prevToolRef = useRef(activeTool)
  const ngonButton = toolButtonState(`N-gon, ${ngonSides} sides (regular polygon)`, gate)
  const showPopover = isActive && open

  function commit(text: string) {
    setNgonSides(parseInt(text, 10))
    draftRef.current = null
    setDraft(null)
  }

  function changeDraft(raw: string) {
    draftRef.current = raw
    setDraft(raw)
  }

  // Switching to another tool or leaving the sketch closes the popover and
  // commits a typed draft. The previous-tool guard keeps a mount while another
  // tool is already active from writing the store on its own.
  useEffect(() => {
    const prev = prevToolRef.current
    prevToolRef.current = activeTool
    if (prev !== 'ngon' || activeTool === 'ngon') return
    if (open && draftRef.current !== null) {
      setNgonSides(parseInt(draftRef.current, 10))
      draftRef.current = null
      // eslint-disable-next-line react-hooks/set-state-in-effect -- the external active-tool transition commits and closes the popover
      setDraft(null)
    }
    setOpen(false)
  }, [activeTool, open, setNgonSides])

  function handleClick() {
    if (!isActive) {
      executeCommand('set_tool_ngon')
      setOpen(true)
      return
    }
    if (open) {
      // A browser blur would commit the field before this click; a programmatic
      // click does not blur, so close through the same commit path.
      if (draftRef.current !== null) commit(draftRef.current)
      setOpen(false)
    } else {
      setOpen(true)
    }
  }

  function discard() {
    draftRef.current = null
    setDraft(null)
    setOpen(false)
  }

  return (
    <>
      <ToolbarButton
        ref={buttonRef}
        title={ngonButton.title}
        icon={toolbarNgonIcon}
        onClick={handleClick}
        active={isActive}
        disabled={ngonButton.disabled}
        handle="toolbar:set_tool_ngon"
        suppressTip={showPopover}
        aria-haspopup="dialog"
        aria-expanded={showPopover}
      />
      {showPopover && (
        <NgonSidesPopover
          anchorRef={buttonRef}
          value={String(draft ?? ngonSides)}
          onChange={changeDraft}
          onRawInput={(raw) => { draftRef.current = raw }}
          onCommit={commit}
          onClose={() => setOpen(false)}
          onDiscard={discard}
        />
      )}
    </>
  )
}
