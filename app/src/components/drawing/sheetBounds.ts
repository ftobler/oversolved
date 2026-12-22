// Measuring rendered sheet geometry: the drawing canvas's one DOM-to-sheet box
// adapter, shared by the lasso, the view drag and the view outlines.

export interface SheetBounds {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

export function cssString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

// The svg root is y-down while the sheet is y-up millimetres. A headless DOM
// throws or has no getBBox, which reads as no box rather than a fake one.
export function sheetBoundsOf(
  element: SVGGraphicsElement,
  paperHeight: number,
  svg?: SVGSVGElement | null,
): SheetBounds | null {
  // A rendered primitive's own transform is not part of its local getBBox
  // (a note's unflip-translate is one), so an element inside a group measures
  // through the screen rect and the svg's inverse CTM when the browser has
  // them. Groups and headless DOMs keep the group getBBox path.
  if (svg && !element.hasAttribute('data-group')
    && typeof svg.getScreenCTM === 'function'
    && typeof element.getBoundingClientRect === 'function') {
    try {
      const rect = element.getBoundingClientRect()
      const matrix = svg.getScreenCTM()
      // A horizontal or vertical line has one zero screen dimension; the
      // collapsed rect still carries its other extent and position.
      if ((rect.width > 0 || rect.height > 0) && matrix) {
        const inverse = matrix.inverse()
        let minX = Infinity
        let maxX = -Infinity
        let minY = Infinity
        let maxY = -Infinity
        for (const [sx, sy] of [
          [rect.left, rect.top],
          [rect.right, rect.top],
          [rect.left, rect.bottom],
          [rect.right, rect.bottom],
        ] as const) {
          const x = inverse.a * sx + inverse.c * sy + inverse.e
          const y = paperHeight - (inverse.b * sx + inverse.d * sy + inverse.f)
          minX = Math.min(minX, x)
          maxX = Math.max(maxX, x)
          minY = Math.min(minY, y)
          maxY = Math.max(maxY, y)
        }
        return { minX, minY, maxX, maxY }
      }
    } catch {
      // Fall through to the headless getBBox path.
    }
  }
  if (typeof element.getBBox !== 'function') return null
  try {
    const box = element.getBBox()
    if (!(box.width > 0 || box.height > 0)) return null
    // A group bbox already carries the child flip into the svg root's y-down
    // space; a primitive bbox stays in its sheet-local y-up space.
    if (element.hasAttribute('data-group')) {
      return {
        minX: box.x,
        minY: paperHeight - (box.y + box.height),
        maxX: box.x + box.width,
        maxY: paperHeight - box.y,
      }
    }
    return {
      minX: box.x,
      minY: box.y,
      maxX: box.x + box.width,
      maxY: box.y + box.height,
    }
  } catch {
    return null
  }
}

/** One view's rendered geometry in sheet millimetres, its dimensions and notes
 *  excluded; null when the view is not drawn on this sheet. */
export function viewGroupBounds(
  svg: SVGSVGElement,
  viewId: string,
  paperHeight: number,
): SheetBounds | null {
  const group = svg.querySelector<SVGGraphicsElement>(`[data-group="view:${cssString(viewId)}"]`)
  return group ? sheetBoundsOf(group, paperHeight, svg) : null
}

export function unionBounds(first: SheetBounds | undefined, next: SheetBounds): SheetBounds {
  if (!first) return next
  return {
    minX: Math.min(first.minX, next.minX),
    minY: Math.min(first.minY, next.minY),
    maxX: Math.max(first.maxX, next.maxX),
    maxY: Math.max(first.maxY, next.maxY),
  }
}
