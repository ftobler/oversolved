import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { TOOLBAR_ENTITIES } from '@/registry'
import type { EntityDef } from '@/registry'
import { executeCommand } from '@/hooks/commandRegistry'
import { useSketchToolGate } from '@/hooks/useSketchToolGate'
import { narrowCommandName } from '@/utils/core/commandNames'
import { toolButtonState } from '@/utils/toolGate'
import ToolbarButton from '@/components/Toolbar/ToolbarButton'
import { iconUrl, shortcutHint } from '@/components/Toolbar/tools/toolUtils'

// Renders entity drawing tools from the entity registry (point, line, circle, arc)
export default function EntityTools() {
  const activeTool = useSketchEditorStore(s => s.activeTool)
  const gate = useSketchToolGate()

  return (
    <>
      {TOOLBAR_ENTITIES.map((def: EntityDef) => {
        const state = toolButtonState(`${def.label}${shortcutHint(def)}`, gate)
        return (
          <ToolbarButton
            key={def.kind}
            title={state.title}
            icon={iconUrl(def.toolbarIcon!)}
            onClick={() => executeCommand(narrowCommandName('set_tool_' + def.activeTool))}
            active={activeTool === def.activeTool}
            disabled={state.disabled}
            handle={`toolbar:set_tool_${def.activeTool}`}
          />
        )
      })}
    </>
  )
}
