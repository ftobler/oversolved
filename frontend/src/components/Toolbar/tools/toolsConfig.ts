import type { ActiveTool } from '@/types/cad'
import type { CommandName } from '@/utils/core/commandNames'

export interface ToolDef {
  id: string
  label: string
  icon: string
  command: CommandName
  // The sketch-editor tool this button arms. Typed as ActiveTool so a stale
  // literal (a dead ToolId, a renamed store tool) fails to compile.
  activeTool?: ActiveTool
  shortcutCommand?: CommandName
}

export const TOOL_DEFS: Record<string, ToolDef> = {
  dimension: { id: 'dimension', label: 'Dimension', icon: 'constraint-dimension', command: 'set_tool_dimension', activeTool: 'dimension', shortcutCommand: 'set_tool_dimension' },
  rectangle: { id: 'rectangle', label: 'Rectangle', icon: 'toolbar-rectangle', command: 'set_tool_rect', activeTool: 'rect' },
  centerRect: { id: 'centerRect', label: 'Center Rectangle', icon: 'toolbar-center-rectangle', command: 'set_tool_center_rect', activeTool: 'center_rect' },
  split: { id: 'split', label: 'Split', icon: 'toolbar-split', command: 'set_tool_split', activeTool: 'split', shortcutCommand: 'set_tool_split' },
  trim: { id: 'trim', label: 'Trim', icon: 'toolbar-trim', command: 'set_tool_trim', activeTool: 'trim', shortcutCommand: 'set_tool_trim' },
  extend: { id: 'extend', label: 'Extend', icon: 'toolbar-extend', command: 'set_tool_extend', activeTool: 'extend', shortcutCommand: 'set_tool_extend' },
  project: { id: 'project', label: 'Project', icon: 'toolbar-project', command: 'set_tool_project', activeTool: 'project' },
}
