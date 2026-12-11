import { useCommandRegistration } from '@/pages/hooks/useCommandRegistration'
import type { CommandRegistry } from '@/utils/core/commandSpec'
import { DRAWING_COMMAND_SPECS, type DrawingCommandContext } from '@/session/drawingCommandSpecs'

/** Install the drawing table into its own registry, so its `p`/`n`/`f` keys
 *  only answer while the drawing editor is the active mode. */
export function useDrawingCommands(registry: CommandRegistry<DrawingCommandContext>): void {
  useCommandRegistration('drawing', registry, DRAWING_COMMAND_SPECS)
}
