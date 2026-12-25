import type { DrawingSnapOptions } from './engine'

/**
 * A drag that holds no drawn element but the sheet itself, or something only
 * the page knows of. It is asked before every other press; a press it takes
 * that never travels is still the click it would have been. All points are in
 * sheet millimetres.
 */
export interface DrawingSheetDrag {
  takes(at: [number, number], options: DrawingSnapOptions): boolean
  // The press point, and the pick that lay under it.
  onStart(at: [number, number], pick: string | null, options: DrawingSnapOptions): void
  onMove(at: [number, number], options: DrawingSnapOptions): void
  // `moved` is false for a drag that was abandoned.
  onEnd(moved: boolean): void
  // A double click, asked before the pick under it opens its card. False leaves
  // it to that.
  onDoubleClick?(at: [number, number], options: DrawingSnapOptions): boolean
}
