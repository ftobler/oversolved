import { TOOLBAR_CONSTRAINTS } from '@/registry'
import type { ConstraintDef } from '@/registry'
import { executeCommand } from '@/hooks/commandRegistry'
import { useSketchToolGate } from '@/hooks/useSketchToolGate'
import { narrowCommandName } from '@/utils/core/commandNames'
import { toolButtonState } from '@/utils/toolGate'
import ToolbarButton from '@/components/Toolbar/ToolbarButton'
import { iconUrl, shortcutHint } from '@/components/Toolbar/tools/toolUtils'

// Renders constraint tools from the constraint registry
export default function ConstraintTools() {
  const gate = useSketchToolGate()

  return (
    <>
      {TOOLBAR_CONSTRAINTS.map((def: ConstraintDef) => {
        const state = toolButtonState(`${def.label}${shortcutHint(def)}`, gate)
        return (
          <ToolbarButton
            key={def.kind}
            title={state.title}
            icon={iconUrl(def.toolbarIcon!)}
            onClick={() => executeCommand(narrowCommandName('apply_' + def.kind))}
            disabled={state.disabled}
            handle={`toolbar:apply_${def.kind}`}
          />
        )
      })}
    </>
  )
}
