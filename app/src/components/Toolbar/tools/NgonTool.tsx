import { useState } from 'react'
import { useSketchEditorStore, useSketchUiStore } from '@/stores/sketchEditorStore'
import { executeCommand } from '@/hooks/commandRegistry'
import { useSketchToolGate } from '@/hooks/useSketchToolGate'
import { toolButtonState } from '@/utils/toolGate'
import ToolbarButton from '@/components/Toolbar/ToolbarButton'
import { WheelNumberInput } from '@/components/editors/widgets/WheelNumberInput'
import toolbarNgonIcon from '@/assets/icons/toolbar-ngon.svg'

export default function NgonTool() {
  const activeTool = useSketchEditorStore(s => s.activeTool)
  const gate = useSketchToolGate()
  const ngonSides = useSketchUiStore(s => s.ngonSides)
  const setNgonSides = useSketchUiStore(s => s.setNgonSides)
  const isActive = activeTool === 'ngon'
  // Raw text while the field owns the cursor. Committing every keystroke
  // round-trips through the store clamp, so typing "12" collapses to 3 then
  // jumps to 32 and values like 10 are unreachable by keyboard. The draft is
  // display-only: the store (and with it the live preview) only ever sees
  // committed, clamped values.
  const [draft, setDraft] = useState<string | null>(null)
  const ngonButton = toolButtonState(`N-gon, ${ngonSides} sides (regular polygon)`, gate)

  function commit(text: string) {
    setNgonSides(parseInt(text, 10))
    setDraft(null)
  }

  return (
    <>
      <ToolbarButton
        title={ngonButton.title}
        icon={toolbarNgonIcon}
        onClick={() => executeCommand('set_tool_ngon')}
        active={isActive}
        disabled={ngonButton.disabled}
        handle="toolbar:set_tool_ngon"
      />
      {/* Side-count control: only while the n-gon tool is active. Changing it
          updates the live preview and the next polygon drawn. The store clamps
          to [3, 64]; the wheel refuses at those bounds via `accept` so stepping
          past one does not re-commit the (already clamped) value. */}
      {isActive && (
        <WheelNumberInput
          min={3}
          max={64}
          accept={(n) => n >= 3 && n <= 64}
          value={String(draft ?? ngonSides)}
          ariaLabel="Number of sides"
          title="Number of sides"
          quantity="count"
          // Sized by its own box, not the toolbar's spare width.
          grow={false}
          onChange={(raw) => setDraft(raw)}
          onStep={(n) => commit(String(n))}
          onBlur={(e) => commit((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => { if (e.key === 'Enter') commit(e.currentTarget.value) }}
          onPointerDown={(e) => e.stopPropagation()}
          className=""
          // Two digits plus the same unit slot the CSS uses for every number
          // box, so a wider label (a future fifth kind) cannot clip the word.
          // Border-box: `width` is the whole control, slot included. The
          // fallback keeps the width sane if the stylesheet is not loaded.
          style={{
            width: 'calc(36px + var(--field-unit-slot, 30px))', height: 24, marginLeft: 2, textAlign: 'center', boxSizing: 'border-box',
          }}
        />
      )}
    </>
  )
}
