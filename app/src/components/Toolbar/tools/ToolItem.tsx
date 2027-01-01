import type { ReactNode } from 'react'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { executeCommand } from '@/hooks/commandRegistry'
import { shortcutFor } from '@/utils/core/keybindings'
import { useSketchToolGate } from '@/hooks/useSketchToolGate'
import { toolButtonState } from '@/utils/toolGate'
import ToolbarButton from '@/components/Toolbar/ToolbarButton'
import { iconUrl } from './toolUtils'
import type { ToolDef } from './toolsConfig'

function useActiveTool() {
  return useSketchEditorStore(s => s.activeTool)
}

export function ToolItem({ def, isActive, isDisabled, children }: {
  def: ToolDef
  isActive?: boolean
  isDisabled?: boolean
  children?: ReactNode
}) {
  const activeTool = useActiveTool()
  const gate = useSketchToolGate()

  const shortcutKey = def.shortcutCommand
    ? shortcutFor('part', def.shortcutCommand)?.toUpperCase()
    : undefined
  const title = shortcutKey ? `${def.label} (${shortcutKey})` : def.label
  const state = toolButtonState(title, gate)

  return (
    <>
      <ToolbarButton
        title={state.title}
        icon={iconUrl(def.icon)}
        onClick={() => executeCommand(def.command)}
        active={isActive ?? (def.activeTool !== undefined && activeTool === def.activeTool)}
        disabled={isDisabled ?? state.disabled}
        handle={`toolbar:${def.command}`}
      />
      {children}
    </>
  )
}
