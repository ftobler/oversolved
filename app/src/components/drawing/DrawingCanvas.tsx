import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import type {
  DrawingAnchorHover,
  DrawingEngineGroup,
  DrawingPickInfo,
  DrawingSnapOptions,
  DrawingSnapResult,
  DrawingSnapSegment,
} from '@/drawing/engine'
import { isAlignSnap } from '@/drawing/engine'
import type { ProjectionAngle } from '@/types/generated/drawing'
import { projectedPlacement } from '@/session/drawingCommandSpecs'
import { isLongPressPointer, useLongPress } from '@/hooks/useLongPress'
import { CLICK_THRESHOLD_PX } from '@/utils/pointerAbstraction'
import {
  isTextPick,
  targetOfPick,
  type DrawingSelection,
  type SelectBox,
  type SelectRegion,
} from '@/drawing/selection'
import {
  fitViewBox,
  panViewBox,
  pinchViewBox,
  resizeViewBox,
  wheelViewBox,
  type FitObstruction,
  type ViewBox,
  type ViewSize,
} from './viewBox'

export interface DrawingCanvasHandle {
  fit(): void
  viewCenter(viewId: string): [number, number] | null
  // The rendered features' whole sheet-space boxes for the inclusive lasso.
  selectionBoxes(): SelectBox[]
  // Drop an in-progress lasso or drag without banking it; true when one was
  // active. The page's one Escape and history-reset path calls this.
  cancelGesture(): boolean
}

export interface DrawingGhost {
  kind: 'base' | 'projected'
  // The paper footprint the ghost paints while the pointer moves.
  size: [number, number]
  // A projected placement draws the ghost where the click would commit: snapped
  // onto an axis line from the parent view's sheet centre, or under the pointer
  // in a diagonal sector.
  snap?: {
    parentAt: [number, number]
    angle: ProjectionAngle
  }
}

/** The part of a note a press took hold of. */
export type NoteDragPart = 'text' | 'tip'

/** One pointer move of a note drag, in sheet millimetres. */
export interface NoteDragMove {
  // The travel since the press.
  delta: [number, number]
  // The pointer itself.
  at: [number, number]
  // The element under the pointer, for a tip to land on.
  pick: string | null
  // Alt held: the tip stays free over an element.
  alt: boolean
}

export interface DrawingCanvasProps {
  groups: readonly DrawingEngineGroup[]
  paper: [number, number]
  hovered: string | null
  // Anchor-tool hover: the pick and its resolved anchor, lit on that single
  // element instead of the whole view. The page drops `hovered` while set.
  anchorHover?: DrawingAnchorHover | null
  // The anchor picks of a dimension gesture (A, then B), held in the
  // selection hue until the dimension commits or is cancelled.
  armedPicks?: readonly string[]
  // A pick drawn under the cursor that clicks and hovers go through, such as
  // the hanging dimension preview.
  passThroughPicks?: readonly string[]
  selection: DrawingSelection
  // Views whose source the workspace lost: recolour their Rust geometry red
  // rather than drawing a second shape.
  missingViews?: ReadonlySet<string>
  pickInfo: (pick: string) => DrawingPickInfo | null
  // The doc-derived placement fallback, so a drag still starts when a headless
  // DOM has no getBBox.
  viewAt: (viewId: string) => [number, number] | null
  // Anchor mode reports the pointer point with the pick so the page can resolve
  // through anchorAt; outside anchor mode only the pick is reported.
  onHover: (pick: string | null, at?: [number, number]) => void
  onPick: (pick: string, info: DrawingPickInfo | null, additive?: boolean) => void
  // A double-click on a sheet element: the page opens the picked feature's
  // card. Empty paper reports nothing.
  onEditPick?: (pick: string, info: DrawingPickInfo | null) => void
  // A stationary right release, or a touch or pen hold, on a sheet element:
  // the page opens that feature's menu at the client point.
  onContextPick?: (pick: string, info: DrawingPickInfo | null, client: [number, number]) => void
  // The page's one answer to "does a tool own the sheet's clicks" (an anchor
  // tool, text placement or a placement ghost). While true a double-click or a
  // stationary right release is tool territory and opens nothing.
  toolActive?: boolean
  onBackgroundPick?: () => void
  // A rectangle drag on empty paper: the region in sheet millimetres and
  // whether Ctrl/Cmd adds it to the current selection.
  onLassoSelect?: (region: SelectRegion, additive: boolean) => void
  // A view drag: the page begins its preview transaction on start and commits
  // it on end. The canvas only measures the pointer and the moved centre.
  onViewDragStart?: (viewId: string) => void
  onViewDragMove?: (to: [number, number]) => void
  onViewDragEnd?: (moved: boolean) => void
  // A placement gesture: the ghost follows the pointer and a click commits.
  ghost?: DrawingGhost | null
  onPlace?: (at: [number, number], options: DrawingSnapOptions) => void
  // Anchor collection for the dimension tool: a click reports the pick, its
  // sheet point and the snap options (an empty click may place hanging text)
  // instead of selecting or dragging.
  onAnchorPick?: (pick: string | null, at: [number, number], options: DrawingSnapOptions) => void
  // Text placement: a click reports its point, and a move reports the cursor so
  // the dimension follows it. With `onAnchorPick` also set, clicks keep
  // collecting anchors and only moves carry the text.
  placingText?: boolean
  onTextMove?: (at: [number, number], options: DrawingSnapOptions) => void
  // The active dimension snap guide, drawn in the overlay while a snap holds.
  snapGuide?: DrawingSnapResult | null
  // A dimension text drag, the mirror of the view drag. The move reports the
  // absolute pointer position in sheet millimetres; the page keeps the grab
  // offset against the text's own start point.
  onDimensionDragStart?: (dimensionId: string, at: [number, number]) => void
  onDimensionDragMove?: (at: [number, number], options: DrawingSnapOptions) => void
  onDimensionDragEnd?: (moved: boolean) => void
  // A drag of a note's or text's words, or of a note's leader tip.
  onNoteDragStart?: (id: string, part: NoteDragPart) => void
  onNoteDragMove?: (move: NoteDragMove) => void
  onNoteDragEnd?: (moved: boolean) => void
  // Dimensions whose value is red (error) or grey (pending), keyed by id.
  dimensionMarks?: ReadonlyMap<string, 'error' | 'pending'>
  // The status sentence a broken dimension's placeholder carries as its hover
  // tip, keyed by dimension id.
  dimensionTips?: ReadonlyMap<string, string>
  // The status sentence a note with a lost leader target carries as its hover
  // tip, keyed by note id.
  noteTips?: ReadonlyMap<string, string>
  // Client-pixel insets the floating cards cover at fit time, measured fresh
  // against the stage element so the paper centres in the free strip without
  // resizing the stage.
  fitInsets?: (stage: HTMLElement) => FitObstruction | null | undefined
}

interface DragState {
  // `note` is a note's or text's words, `tip` a note's leader tip.
  kind: 'view' | 'dimension' | 'note' | 'tip'
  // The dragged feature's id: a view, a dimension, a note or a text by kind.
  viewId: string
  startClient: [number, number]
  startSheet: [number, number]
  viewAt: [number, number]
  active: boolean
  pointerId: number
}

interface LassoState {
  pointerId: number
  startClient: [number, number]
  startSheet: [number, number]
  active: boolean
  additive: boolean
}

interface SheetBounds {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

interface PanState {
  pointerId: number
  // The right button's pan doubles as the menu click: a release that never
  // travelled past the click slop opens the menu instead of having panned.
  // The middle button has no menu, so it pans from the first pixel.
  button: number
  moved: boolean
  startClient: [number, number]
  startViewBox: ViewBox
  mmPerPx: number
}

interface PinchState {
  ids: [number, number]
  startDistance: number
  startMid: [number, number]
  origin: [number, number]
  size: ViewSize
  startViewBox: ViewBox
}

function cssString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

const PICK_SELECTOR = '[data-pick]'
// The end of a note's leader-tip pick, `n:<note>:tip`.
const TIP_SUFFIX = /:tip$/

// React rewrites dangerouslySetInnerHTML when the prop object is fresh, which
// drops the status titles DrawingCanvas stamps onto its nodes. A group's HTML
// object is kept by key and reused while its rev and markup are unchanged, so
// unrelated rerenders leave the group DOM alone and only changed groups are
// replaced.
const GROUP_HTML_CACHE = new Map<string, { rev: string; svg: string; html: { __html: string } }>()

function stableGroupHtml(group: DrawingEngineGroup): { __html: string } {
  const cached = GROUP_HTML_CACHE.get(group.key)
  if (cached !== undefined && cached.rev === group.rev && cached.svg === group.svg) return cached.html
  const html = { __html: group.svg }
  GROUP_HTML_CACHE.set(group.key, { rev: group.rev, svg: group.svg, html })
  return html
}

// The one DOM-to-sheet box adapter: the svg root is y-down while the sheet is
// y-up millimetres. A headless DOM throws or has no getBBox, which reads as no
// box rather than a fake one.
function sheetBoundsOf(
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

function unionBounds(first: SheetBounds | undefined, next: SheetBounds): SheetBounds {
  if (!first) return next
  return {
    minX: Math.min(first.minX, next.minX),
    minY: Math.min(first.minY, next.minY),
    maxX: Math.max(first.maxX, next.maxX),
    maxY: Math.max(first.maxY, next.maxY),
  }
}

/** One snap guide segment in sheet millimetres; an alignment guide is
 *  dashed, a grid or centre tick solid. */
function SnapGuideLine({ className, segment, dashed }: {
  className: string
  segment: DrawingSnapSegment
  dashed: boolean
}) {
  return (
    <line
      className={className}
      x1={segment[0][0]}
      y1={segment[0][1]}
      x2={segment[1][0]}
      y2={segment[1][1]}
      fill="none"
      strokeWidth="0.35"
      strokeDasharray={dashed ? '4 3' : undefined}
      vectorEffect="non-scaling-stroke"
      pointerEvents="none"
    />
  )
}

function regionBetween(a: [number, number], b: [number, number]): SelectRegion {
  return {
    minX: Math.min(a[0], b[0]),
    minY: Math.min(a[1], b[1]),
    maxX: Math.max(a[0], b[0]),
    maxY: Math.max(a[1], b[1]),
  }
}

function visibleSelectors(featureId: string): string[] {
  const id = cssString(featureId)
  return [
    `.drawing-visible [data-group="view:${id}"] [data-pick]`,
    `.drawing-visible [data-group="annotations:${id}"] [data-pick]`,
    `.drawing-visible [data-group="dimensions:${id}"] [data-pick]`,
    `.drawing-visible [data-group="sheet:${id}"] [data-pick]`,
    `.drawing-visible [data-pick="v:${id}"]`,
    `.drawing-visible [data-pick="n:${id}"]`,
    `.drawing-visible [data-pick="d:${id}"]`,
    `.drawing-visible [data-pick="m:${id}"]`,
    `.drawing-visible [data-pick^="t:${id}:"]`,
  ]
}

/**
 * The drawing's one `<svg>`: a sheet viewBox that pans and zooms, the Rust
 * render groups inserted by key, and one pick path. Every visible group is
 * followed by an invisible hit copy whose strokes are non-scaling screen
 * pixels, so a 0.25 mm hairline is still clickable at any zoom. Hover and
 * selection are one injected `<style>` keyed on `data-pick`; geometry is never
 * re-rendered for either.
 */
export const DrawingCanvas = forwardRef<DrawingCanvasHandle, DrawingCanvasProps>(function DrawingCanvas(
  {
    groups,
    paper,
    hovered,
    anchorHover,
    armedPicks,
    passThroughPicks,
    selection,
    missingViews,
    pickInfo,
    viewAt,
    onHover,
    onPick,
    onEditPick,
    onContextPick,
    toolActive,
    onBackgroundPick,
    onLassoSelect,
    onViewDragStart,
    onViewDragMove,
    onViewDragEnd,
    ghost,
    onPlace,
    onAnchorPick,
    placingText,
    onTextMove,
    snapGuide,
    onDimensionDragStart,
    onDimensionDragMove,
    onDimensionDragEnd,
    onNoteDragStart,
    onNoteDragMove,
    onNoteDragEnd,
    dimensionMarks,
    dimensionTips,
    noteTips,
    fitInsets,
  },
  ref,
) {
  const svgRef = useRef<SVGSVGElement>(null)
  const groupHtml = useMemo(() => {
    const live = new Map<string, { __html: string }>()
    for (const group of groups) live.set(group.key, stableGroupHtml(group))
    return live
  }, [groups])
  const [viewBox, setViewBox] = useState<ViewBox>(() => fitViewBox(paper))
  const [size, setSize] = useState<ViewSize | null>(null)
  const [cursor, setCursor] = useState<[number, number] | null>(null)
  const [hadGhost, setHadGhost] = useState(ghost !== null)
  const viewBoxRef = useRef(viewBox)
  const sizeRef = useRef<ViewSize | null>(null)
  const paperRef = useRef(paper)
  const dragRef = useRef<DragState | null>(null)
  const lassoRef = useRef<LassoState | null>(null)
  const [lassoRegion, setLassoRegion] = useState<SelectRegion | null>(null)
  const panRef = useRef<PanState | null>(null)
  const pointers = useRef(new Map<number, [number, number]>())
  const pinchRef = useRef<PinchState | null>(null)
  const ghostRef = useRef(ghost)
  const anchorPickRef = useRef(onAnchorPick)
  const placingTextRef = useRef(placingText)
  const textMoveRef = useRef(onTextMove)
  const fitInsetsRef = useRef(fitInsets)
  const toolActiveRef = useRef(toolActive === true)
  const contextPickRef = useRef(onContextPick)

  const snapOptions = useCallback((event: { altKey?: boolean }): DrawingSnapOptions => {
    const size = sizeRef.current
    return {
      alt: event.altKey === true,
      mmPerPx: size && size.width > 0 ? viewBoxRef.current.w / size.width : 0,
    }
  }, [])

  // Ends the gesture in progress without banking it, by the kind it started as.
  const endDrag = useCallback((drag: DragState, moved: boolean) => {
    if (drag.kind === 'dimension') onDimensionDragEnd?.(moved)
    else if (drag.kind === 'note' || drag.kind === 'tip') onNoteDragEnd?.(moved)
    else onViewDragEnd?.(moved)
  }, [onDimensionDragEnd, onNoteDragEnd, onViewDragEnd])
  const abandonDrag = useCallback(() => {
    const drag = dragRef.current
    if (drag?.active) endDrag(drag, false)
  }, [endDrag])
  const cancelGesture = useCallback((): boolean => {
    const hadLasso = lassoRef.current !== null
    if (hadLasso) {
      lassoRef.current = null
      setLassoRegion(null)
    }
    const drag = dragRef.current
    const hadDrag = drag !== null && drag.active
    dragRef.current = null
    if (hadDrag) endDrag(drag, false)
    return hadLasso || hadDrag
  }, [endDrag])

  useEffect(() => { paperRef.current = paper }, [paper])
  useEffect(() => { fitInsetsRef.current = fitInsets }, [fitInsets])
  useEffect(() => { ghostRef.current = ghost }, [ghost])
  useEffect(() => { anchorPickRef.current = onAnchorPick }, [onAnchorPick])
  useEffect(() => { placingTextRef.current = placingText }, [placingText])
  useEffect(() => { textMoveRef.current = onTextMove }, [onTextMove])
  useEffect(() => { toolActiveRef.current = toolActive === true }, [toolActive])
  useEffect(() => { contextPickRef.current = onContextPick }, [onContextPick])

  // The sheet's one menu entry, shared by the stationary right release and the
  // touch or pen hold. Empty paper opens nothing, and while a tool owns the
  // clicks the release is left to the tool (Escape stays its cancel).
  const openContextAt = useCallback((pick: string | null, client: [number, number]) => {
    if (pick === null || toolActiveRef.current) return
    contextPickRef.current?.(pick, pickInfo(pick), client)
  }, [pickInfo])
  // A finger or pen has no right button: holding still on an element is the
  // right click. The pick is read at the press, since a hold that travels is
  // cancelled and so still rests on that element at its release.
  const longPress = useLongPress()

  // The Rust group SVG carries no status text: stamp each broken dimension's
  // placeholder or lost-leader note with its status sentence so the hover tip
  // explains it. Runs when a group or a tip map changes: a changed group's
  // dangerouslySetInnerHTML replaces its DOM, and a changed tip map needs the
  // new sentence stamped onto the existing picks.
  useEffect(() => {
    const svg = svgRef.current
    if (!svg || groups.length === 0) return
    for (const node of svg.querySelectorAll<Element>('[data-pick^="d:"], [data-pick^="n:"]')) {
      const pick = node.getAttribute('data-pick') ?? ''
      const id = pick.slice(2).replace(TIP_SUFFIX, '')
      const tip = pick.startsWith('d:') ? dimensionTips?.get(id) : noteTips?.get(id)
      if (tip !== undefined) node.setAttribute('title', tip)
      else node.removeAttribute('title')
    }
  }, [groups, dimensionTips, noteTips])

  // The ref follows every write immediately, so pointer maths never sees the
  // previous frame's viewBox.
  const commitViewBox = useCallback((next: ViewBox) => {
    viewBoxRef.current = next
    setViewBox(next)
  }, [])

  const obstructionAtFit = useCallback((): FitObstruction | null | undefined => {
    const stage = svgRef.current?.parentElement
    if (!stage || !fitInsetsRef.current) return undefined
    return fitInsetsRef.current(stage)
  }, [])

  const elementSize = useCallback((): ViewSize | null => {
    if (sizeRef.current) return sizeRef.current
    const rect = svgRef.current?.getBoundingClientRect()
    if (!rect || !(rect.width > 0) || !(rect.height > 0)) return null
    const measured = { width: rect.width, height: rect.height }
    sizeRef.current = measured
    return measured
  }, [])

  const applySize = useCallback((width: number, height: number) => {
    if (!Number.isFinite(width) || !Number.isFinite(height) || !(width > 0) || !(height > 0)) return
    const previous = sizeRef.current
    if (previous && previous.width === width && previous.height === height) return
    const next = { width, height }
    sizeRef.current = next
    setSize(next)
    if (previous) commitViewBox(resizeViewBox(viewBoxRef.current, previous, next))
    else commitViewBox(fitViewBox(paperRef.current, next, obstructionAtFit()))
  }, [commitViewBox, obstructionAtFit])

  useLayoutEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    const rect = svg.getBoundingClientRect()
    applySize(rect.width, rect.height)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(entries => {
      const entry = entries[entries.length - 1]
      if (!entry) return
      const box = entry.contentRect
      if (box.width > 0 && box.height > 0) {
        applySize(box.width, box.height)
        return
      }
      const fallback = svg.getBoundingClientRect()
      applySize(fallback.width, fallback.height)
    })
    observer.observe(svg)
    return () => observer.disconnect()
  }, [applySize])

  const fit = useCallback(() => {
    commitViewBox(fitViewBox(paperRef.current, elementSize(), obstructionAtFit()))
  }, [commitViewBox, elementSize, obstructionAtFit])

  useEffect(() => {
    commitViewBox(fitViewBox(paper, sizeRef.current, obstructionAtFit()))
  }, [paper, commitViewBox, obstructionAtFit])

  useImperativeHandle(ref, () => ({
    fit,
    viewCenter(viewId: string): [number, number] | null {
      const svg = svgRef.current
      if (svg) {
        const group = svg.querySelector<SVGGraphicsElement>(`[data-group="view:${cssString(viewId)}"]`)
        if (group) {
          const bounds = sheetBoundsOf(group, paperRef.current[1], svg)
          if (bounds) {
            return [(bounds.minX + bounds.maxX) / 2, (bounds.minY + bounds.maxY) / 2]
          }
        }
      }
      return viewAt(viewId)
    },
    cancelGesture,
    selectionBoxes(): SelectBox[] {
      const svg = svgRef.current
      if (!svg) return []
      const paperHeight = paperRef.current[1]
      const boxes = new Map<string, SheetBounds>()
      const add = (id: string, bounds: SheetBounds) => {
        boxes.set(id, unionBounds(boxes.get(id), bounds))
      }
      for (const group of svg.querySelectorAll<SVGGraphicsElement>('.drawing-visible [data-group]')) {
        const key = group.getAttribute('data-group') ?? ''
        if (key.startsWith('view:')) {
          const bounds = sheetBoundsOf(group, paperHeight, svg)
          if (bounds) add(key.slice('view:'.length), bounds)
          continue
        }
        if (!key.startsWith('annotations:') && !key.startsWith('dimensions:') && !key.startsWith('sheet:')) continue
        for (const element of group.querySelectorAll<SVGGraphicsElement>('[data-pick]')) {
          const pick = element.getAttribute('data-pick')
          // A tip is an unpainted handle, not part of what the note draws.
          if (!pick || pick.startsWith('t:') || TIP_SUFFIX.test(pick)) continue
          const id = targetOfPick(pickInfo(pick))
          if (id === null) continue
          const bounds = sheetBoundsOf(element, paperHeight, svg)
          if (bounds) add(id, bounds)
        }
      }
      return [...boxes].map(([id, bounds]) => ({ id, ...bounds }))
    },
  }), [fit, viewAt, pickInfo, cancelGesture])

  const clientToRoot = useCallback((clientX: number, clientY: number): [number, number] => {
    const svg = svgRef.current
    const vb = viewBoxRef.current
    if (svg && typeof svg.createSVGPoint === 'function' && svg.getScreenCTM) {
      const matrix = svg.getScreenCTM()
      if (matrix) {
        const point = svg.createSVGPoint()
        point.x = clientX
        point.y = clientY
        const root = point.matrixTransform(matrix.inverse())
        // A headless DOM can hand back a zero matrix; a non-finite mapping is
        // never a real pointer position, so fall through to the rect maths.
        if (Number.isFinite(root.x) && Number.isFinite(root.y)) return [root.x, root.y]
      }
    }
    const rect = svg?.getBoundingClientRect()
    const size = elementSize()
    if (!rect || !size) return [vb.x, vb.y]
    return [
      vb.x + ((clientX - rect.left) / size.width) * vb.w,
      vb.y + ((clientY - rect.top) / size.height) * vb.h,
    ]
  }, [elementSize])

  const clientToSheet = useCallback((clientX: number, clientY: number): [number, number] => {
    const [x, y] = clientToRoot(clientX, clientY)
    return [x, paperRef.current[1] - y]
  }, [clientToRoot])

  // Wheel zoom about the pointer. A native non-passive listener: React's
  // synthetic wheel handler cannot preventDefault on a passive root listener.
  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const [rootX, rootY] = clientToRoot(event.clientX, event.clientY)
      commitViewBox(wheelViewBox(viewBoxRef.current, [rootX, rootY], event.deltaY, paperRef.current))
    }
    svg.addEventListener('wheel', onWheel, { passive: false })
    return () => svg.removeEventListener('wheel', onWheel)
  }, [clientToRoot, commitViewBox])

  // Clear the placement cursor when the ghost goes away without an effect
  // setState round trip.
  if ((ghost !== null) !== hadGhost) {
    setHadGhost(ghost !== null)
    if (!ghost && cursor !== null) setCursor(null)
  }

  const pointerPick = (event: { target: EventTarget | null }): string | null => {
    const target = event.target
    if (!(target instanceof Element)) return null
    return target.closest(PICK_SELECTOR)?.getAttribute('data-pick') ?? null
  }

  // The capture a drag takes retargets its moves to the svg, so the element
  // under the pointer comes from the hit test instead of the event.
  const pickUnder = (event: ReactPointerEvent<SVGSVGElement>): string | null => {
    if (typeof document.elementFromPoint !== 'function') return pointerPick(event)
    const target = document.elementFromPoint(event.clientX, event.clientY)
    return target !== null && svgRef.current?.contains(target) ? pointerPick({ target }) : null
  }

  const emitPick = (
    pick: string,
    info: DrawingPickInfo | null,
    event: { ctrlKey?: boolean; metaKey?: boolean },
  ) => {
    if (event.ctrlKey || event.metaKey) onPick(pick, info, true)
    else onPick(pick, info)
  }

  const handlePointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    pointers.current.set(event.pointerId, [event.clientX, event.clientY])
    if (pointers.current.size === 1) {
      if (event.button === 1 || event.button === 2) {
        // Middle and right drags both pan in pixels from the start frame. A
        // right press that never moves stays an inert right click.
        event.preventDefault()
        const startViewBox = viewBoxRef.current
        const size = elementSize()
        panRef.current = {
          pointerId: event.pointerId,
          button: event.button,
          moved: false,
          startClient: [event.clientX, event.clientY],
          startViewBox,
          mmPerPx: size ? startViewBox.w / size.width : 0,
        }
        return
      }
      // A headless pointer event may omit `button`; treat that as the primary
      // button, which is what a plain click is.
      if (event.button !== undefined && event.button !== 0) return
      // A touch or pen press also arms the menu hold; the press still selects,
      // drags or lassoes as usual, and the hook cancels the hold on travel.
      if (!toolActiveRef.current && isLongPressPointer(event.pointerType)) {
        const pressed = pointerPick(event)
        longPress.onPointerDown(event, position => openContextAt(pressed, position))
      }
      if (anchorPickRef.current) {
        anchorPickRef.current(pointerPick(event), clientToSheet(event.clientX, event.clientY), snapOptions(event))
        return
      }
      if (placingTextRef.current) {
        onPlace?.(clientToSheet(event.clientX, event.clientY), snapOptions(event))
        return
      }
      if (ghostRef.current) {
        onPlace?.(clientToSheet(event.clientX, event.clientY), snapOptions(event))
        return
      }
      const pick = pointerPick(event)
      if (!pick) {
        // A press on empty paper starts a window-select candidate; a release
        // without travel clears the selection instead.
        lassoRef.current = {
          pointerId: event.pointerId,
          startClient: [event.clientX, event.clientY],
          startSheet: clientToSheet(event.clientX, event.clientY),
          active: false,
          additive: event.ctrlKey || event.metaKey,
        }
        return
      }
      const info = pickInfo(pick)
      if (info?.kind === 'dimension') {
        // A dimension text is never a view drag, even when no drag handler is
        // wired: it selects its own feature instead.
        if (info.feature && onDimensionDragStart) {
          dragRef.current = {
            kind: 'dimension',
            viewId: info.feature,
            startClient: [event.clientX, event.clientY],
            startSheet: clientToSheet(event.clientX, event.clientY),
            viewAt: [0, 0],
            active: false,
            pointerId: event.pointerId,
          }
        } else {
          emitPick(pick, info, event)
        }
        return
      }
      if (info !== null && isTextPick(info)) {
        // A note or text press never becomes a view drag: it drags the words or
        // the tip, or selects.
        if (info.feature && onNoteDragStart) {
          dragRef.current = {
            kind: info.kind === 'note_tip' ? 'tip' : 'note',
            viewId: info.feature,
            startClient: [event.clientX, event.clientY],
            startSheet: clientToSheet(event.clientX, event.clientY),
            viewAt: [0, 0],
            active: false,
            pointerId: event.pointerId,
          }
        } else {
          emitPick(pick, info, event)
        }
        return
      }
      if (info?.kind === 'centre_mark') {
        emitPick(pick, info, event)
        return
      }
      const view = info?.view
      if (!view || (!onViewDragStart && !onViewDragMove)) {
        emitPick(pick, info, event)
        return
      }
      const at = viewCenterOf(view)
      if (!at) {
        emitPick(pick, info, event)
        return
      }
      dragRef.current = {
        kind: 'view',
        viewId: view,
        startClient: [event.clientX, event.clientY],
        startSheet: clientToSheet(event.clientX, event.clientY),
        viewAt: at,
        active: false,
        pointerId: event.pointerId,
      }
    } else if (pointers.current.size === 2) {
      // A second finger turns the gesture into a pinch; a view drag or lasso in
      // progress is abandoned, never committed.
      abandonDrag()
      dragRef.current = null
      if (lassoRef.current) {
        lassoRef.current = null
        setLassoRegion(null)
      }
      const [a, b] = [...pointers.current.values()]
      const mid: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
      const rect = svgRef.current?.getBoundingClientRect()
      const size = elementSize()
      if (rect && size) {
        pinchRef.current = {
          ids: [...pointers.current.keys()] as [number, number],
          startDistance: Math.max(1, Math.hypot(a[0] - b[0], a[1] - b[1])),
          startMid: mid,
          origin: [rect.left, rect.top],
          size,
          startViewBox: viewBoxRef.current,
        }
      }
    }
  }

  const viewCenterOf = (viewId: string): [number, number] | null => {
    const svg = svgRef.current
    if (svg) {
      const group = svg.querySelector<SVGGraphicsElement>(`[data-group="view:${cssString(viewId)}"]`)
      if (group) {
        const bounds = sheetBoundsOf(group, paperRef.current[1], svg)
        if (bounds) {
          return [(bounds.minX + bounds.maxX) / 2, (bounds.minY + bounds.maxY) / 2]
        }
      }
    }
    return viewAt(viewId)
  }

  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (pointers.current.has(event.pointerId)) {
      pointers.current.set(event.pointerId, [event.clientX, event.clientY])
    }
    const pinch = pinchRef.current
    if (pinch && pointers.current.size >= 2) {
      const a = pointers.current.get(pinch.ids[0])
      const b = pointers.current.get(pinch.ids[1])
      if (a && b) {
        const mid: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
        const distance = Math.max(1, Math.hypot(a[0] - b[0], a[1] - b[1]))
        commitViewBox(pinchViewBox({
          startViewBox: pinch.startViewBox,
          paper: paperRef.current,
          size: pinch.size,
          origin: pinch.origin,
          startMid: pinch.startMid,
          mid,
          startDistance: pinch.startDistance,
          distance,
        }))
      }
      return
    }
    const pan = panRef.current
    if (pan && pan.pointerId === event.pointerId) {
      if (pan.button === 2 && !pan.moved) {
        const travel = Math.hypot(event.clientX - pan.startClient[0], event.clientY - pan.startClient[1])
        if (travel < CLICK_THRESHOLD_PX) return
        pan.moved = true
      }
      commitViewBox(panViewBox(
        pan.startViewBox,
        pan.mmPerPx,
        pan.startClient,
        [event.clientX, event.clientY],
      ))
      return
    }
    const lasso = lassoRef.current
    if (lasso && lasso.pointerId === event.pointerId) {
      const dx = event.clientX - lasso.startClient[0]
      const dy = event.clientY - lasso.startClient[1]
      if (!lasso.active) {
        if (Math.hypot(dx, dy) < 4) return
        lasso.active = true
        if (svgRef.current && typeof svgRef.current.setPointerCapture === 'function') {
          svgRef.current.setPointerCapture(event.pointerId)
        }
      }
      setLassoRegion(regionBetween(lasso.startSheet, clientToSheet(event.clientX, event.clientY)))
      return
    }
    const drag = dragRef.current
    if (drag && drag.pointerId === event.pointerId) {
      const dx = event.clientX - drag.startClient[0]
      const dy = event.clientY - drag.startClient[1]
      if (!drag.active) {
        if (Math.hypot(dx, dy) < 4) return
        drag.active = true
        if (drag.kind === 'dimension') onDimensionDragStart?.(drag.viewId, drag.startSheet)
        else if (drag.kind === 'note' || drag.kind === 'tip') onNoteDragStart?.(drag.viewId, drag.kind === 'tip' ? 'tip' : 'text')
        else onViewDragStart?.(drag.viewId)
        if (svgRef.current && typeof svgRef.current.setPointerCapture === 'function') {
          svgRef.current.setPointerCapture(event.pointerId)
        }
      }
      const sheet = clientToSheet(event.clientX, event.clientY)
      if (drag.kind === 'dimension') {
        onDimensionDragMove?.(sheet, snapOptions(event))
        return
      }
      if (drag.kind === 'note' || drag.kind === 'tip') {
        onNoteDragMove?.({
          delta: [sheet[0] - drag.startSheet[0], sheet[1] - drag.startSheet[1]],
          at: sheet,
          pick: drag.kind === 'tip' ? pickUnder(event) : null,
          alt: event.altKey === true,
        })
        return
      }
      onViewDragMove?.([
        drag.viewAt[0] + (sheet[0] - drag.startSheet[0]),
        drag.viewAt[1] + (sheet[1] - drag.startSheet[1]),
      ])
      return
    }
    if (anchorPickRef.current) {
      const at = clientToSheet(event.clientX, event.clientY)
      onHover(pointerPick(event), at)
      // A dimension can hang at the cursor while the tool still takes a
      // second pick: the move carries its text too.
      if (placingTextRef.current) {
        setCursor(at)
        textMoveRef.current?.(at, snapOptions(event))
      }
      return
    }
    if (placingTextRef.current) {
      const at = clientToSheet(event.clientX, event.clientY)
      setCursor(at)
      textMoveRef.current?.(at, snapOptions(event))
      return
    }
    if (ghostRef.current) {
      setCursor(clientToSheet(event.clientX, event.clientY))
      return
    }
    onHover(pointerPick(event))
  }

  const finishPointer = (event: ReactPointerEvent<SVGSVGElement>) => {
    pointers.current.delete(event.pointerId)
    if (pinchRef.current && pointers.current.size < 2) pinchRef.current = null
    const pan = panRef.current?.pointerId === event.pointerId ? panRef.current : null
    if (pan) {
      panRef.current = null
      // The viewport's rule: the menu opens on a right release whose pan never
      // passed the slop, not on `contextmenu`, which fires at the press on
      // Linux and macOS before a click could be told from a drag.
      if (pan.button === 2 && !pan.moved) openContextAt(pointerPick(event), [event.clientX, event.clientY])
      return
    }
    const lasso = lassoRef.current?.pointerId === event.pointerId ? lassoRef.current : null
    if (lasso) {
      lassoRef.current = null
      setLassoRegion(null)
      if (lasso.active) {
        const end = clientToSheet(event.clientX, event.clientY)
        onLassoSelect?.(regionBetween(lasso.startSheet, end), lasso.additive)
      } else {
        onBackgroundPick?.()
      }
      return
    }
    const drag = dragRef.current
    if (drag && drag.pointerId === event.pointerId) {
      dragRef.current = null
      if (drag.active) {
        endDrag(drag, true)
        return
      }
      // A registered touch hold is the right click, not a tap: its release
      // opens the menu (the hook's window listener runs after this one) and
      // must not also pick: that press belongs to the menu.
      if (longPress.isHolding()) return
      const pick = pointerPick(event)
      if (pick) emitPick(pick, pickInfo(pick), event)
    }
  }

  // A cancelled pointer is not a release: abandoning a drag must not bank a
  // history entry, and it must never turn into a pick.
  const cancelPointer = (event: ReactPointerEvent<SVGSVGElement>) => {
    pointers.current.delete(event.pointerId)
    if (pinchRef.current && pointers.current.size < 2) pinchRef.current = null
    if (panRef.current?.pointerId === event.pointerId) panRef.current = null
    if (lassoRef.current?.pointerId === event.pointerId) {
      lassoRef.current = null
      setLassoRegion(null)
    }
    const drag = dragRef.current
    if (drag && drag.pointerId === event.pointerId) {
      dragRef.current = null
      if (drag.active) endDrag(drag, false)
    }
  }

  const collectingPicks = onAnchorPick !== undefined
  const style = useMemo(() => {
    const rules = [
      '.drawing-hit { pointer-events: none; }',
      '.drawing-hit [data-pick] { fill: transparent !important; stroke: transparent !important; stroke-width: 14px !important; vector-effect: non-scaling-stroke; pointer-events: stroke !important; }',
      // The title block's zero-width unfilled cells are invisible hit areas:
      // their own `pointer-events="all"` must survive the stroke-only rule.
      '.drawing-hit [data-pick][pointer-events="all"] { pointer-events: all !important; }',
    ]
    const hoverTarget = anchorHover == null && hovered !== null
      ? targetOfPick(pickInfo(hovered))
      : null
    // Anchor hover lights exactly the picked element; the plain hover keeps the
    // whole-feature target set so a hovered view is the same group a click
    // selects. Both use the same brightness step, colour only.
    if (anchorHover != null) {
      rules.push(`.drawing-visible [data-pick="${cssString(anchorHover.pick)}"] { filter: brightness(1.5) !important; }`)
    } else if (hoverTarget !== null) {
      rules.push(`${visibleSelectors(hoverTarget).join(',\n')} { filter: brightness(1.5) !important; }`)
    }
    for (const featureId of selection) {
      const selectors = visibleSelectors(featureId)
      // Selection changes hue only: stroke width, dash pattern and text weight
      // stay as the plain render writes them. Strokes are recoloured only on
      // elements that have one, so text without a stroke is never outlined.
      // An open edit card has no colour of its own here: its feature is the
      // selection, and the card header and the tree row show the edit.
      rules.push(`${selectors.map(selector => `${selector}[stroke]:not([stroke="none"])`).join(',\n')} { stroke: var(--pick) !important; }`)
      rules.push(`${selectors.map(selector => `${selector}[fill="currentColor"]`).join(',\n')} { fill: var(--pick) !important; }`)
    }
    for (const armedPick of armedPicks ?? []) {
      const selector = `.drawing-visible [data-pick="${cssString(armedPick)}"]`
      rules.push(`${selector}[stroke]:not([stroke="none"]) { stroke: var(--pick) !important; }`)
      rules.push(`${selector}[fill="currentColor"] { fill: var(--pick) !important; }`)
    }
    // A preview that follows the cursor sits under every click: the hit test
    // must see the geometry beneath it. While a tool collects clicks the note
    // tips step aside too, since each lies right on an element to be picked.
    // The extra attribute keeps the rule above the hit areas' own.
    const passThrough = (passThroughPicks ?? []).map(pick => `[data-pick="${cssString(pick)}"]`)
    if (collectingPicks) passThrough.push('[data-pick^="n:"][data-pick$=":tip"]')
    for (const pick of passThrough) {
      rules.push(`.drawing-hit ${pick}[data-pick], .drawing-visible ${pick} { pointer-events: none !important; }`)
    }
    // The overlay colours read against the dark paper; the brighter error red
    // matches the status panel instead of the old dim red that lost contrast.
    // It comes after selection so an error wins over the highlight. Like
    // selection, the overlays recolour existing strokes and ink fills only.
    for (const view of missingViews ?? []) {
      const base = `.drawing-visible [data-group="view:${cssString(view)}"] [data-pick]`
      rules.push(`${base}[stroke]:not([stroke="none"]) { stroke: #ff6b61 !important; }`)
      rules.push(`${base}[fill="currentColor"] { fill: #ff6b61 !important; }`)
      rules.push(`${base} { filter: none !important; }`)
    }
    for (const [id, level] of dimensionMarks ?? []) {
      const colour = level === 'error' ? '#ff6b61' : '#9aa0a6'
      const pick = cssString(id)
      // The group selector matches a selected view's dimensions-group rule in
      // specificity and comes later, so an error or pending dimension keeps
      // its colour while its view is selected.
      const selectors = [
        `.drawing-visible [data-pick="d:${pick}"]`,
        `.drawing-visible [data-group] [data-pick="d:${pick}"]`,
      ]
      rules.push(`${selectors.map(selector => `${selector}[stroke]:not([stroke="none"])`).join(',\n')} { stroke: ${colour} !important; }`)
      rules.push(`${selectors.map(selector => `${selector}[fill="currentColor"]`).join(',\n')} { fill: ${colour} !important; }`)
    }
    return rules.join('\n')
  }, [hovered, anchorHover, armedPicks, passThroughPicks, collectingPicks, selection, missingViews, dimensionMarks, pickInfo])

  const ghostBox = useMemo(() => {
    if (!ghost || cursor === null) return null
    const [w, h] = ghost.size
    const at = ghost.snap === undefined
      ? cursor
      : projectedPlacement(ghost.snap.parentAt, ghost.snap.angle, cursor).at
    return { x: at[0] - w / 2, y: at[1] - h / 2, w, h }
  }, [ghost, cursor])

  // A point anchor (start, end, mid or centre) shows a small screen-pixel dot
  // at its resolved sheet point so it reads apart from a whole-edge hover.
  const anchorDot = useMemo(() => {
    const result = anchorHover?.result
    if (!result || result.point === undefined || result.anchor.role === 'whole') return null
    const radius = size && size.width > 0 ? (4 * viewBox.w) / size.width : 1.5
    return { at: result.point, radius }
  }, [anchorHover, viewBox, size])

  return (
    <svg
      ref={svgRef}
      className={`drawing-canvas${ghost ? ' placing' : ''}`}
      viewBox={`${viewBox.x} ${viewBox.y} ${viewBox.w} ${viewBox.h}`}
      role="application"
      aria-label="Drawing sheet"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishPointer}
      onPointerCancel={cancelPointer}
      onPointerLeave={() => { if (!dragRef.current && !pinchRef.current) onHover(null) }}
      onDoubleClick={event => {
        // Both clicks already ran as a pick (the first selected, a press with
        // no travel never commits a drag), so the double-click only opens the
        // card. A tool owns its clicks, and empty paper has nothing to open.
        if (toolActiveRef.current) return
        const pick = pointerPick(event)
        if (pick !== null) onEditPick?.(pick, pickInfo(pick))
      }}
      onContextMenu={event => event.preventDefault()}
    >
      <style>{style}</style>
      {/* The paper fill and ink colour come from Drawing.css so the sheet
          follows the app theme; the SVG writer's ink is `currentColor` here. */}
      <rect className="drawing-paper" x={0} y={0} width={paper[0]} height={paper[1]} />
      <g className="drawing-visible">
        {groups.map(group => (
          <g
            key={`${group.key}:${group.rev}`}
            data-group-id={group.key}
            data-group-rev={group.rev}
            dangerouslySetInnerHTML={groupHtml.get(group.key)}
          />
        ))}
      </g>
      <g className="drawing-hit" aria-hidden="true">
        {groups.map(group => (
          <g key={`hit:${group.key}:${group.rev}`} dangerouslySetInnerHTML={groupHtml.get(group.key)} />
        ))}
      </g>
      {lassoRegion && (
        <rect
          className="drawing-lasso"
          x={lassoRegion.minX}
          y={paper[1] - lassoRegion.maxY}
          width={lassoRegion.maxX - lassoRegion.minX}
          height={lassoRegion.maxY - lassoRegion.minY}
          fill="var(--accent)"
          fillOpacity={0.1}
          stroke="var(--accent)"
          strokeWidth={1.5}
          strokeDasharray="4 3"
          vectorEffect="non-scaling-stroke"
          pointerEvents="none"
        />
      )}
      {anchorDot && (
        <g className="drawing-anchor-layer" transform={`translate(0 ${paper[1]}) scale(1 -1)`}>
          <circle
            className="drawing-anchor-dot"
            cx={anchorDot.at[0]}
            cy={anchorDot.at[1]}
            r={anchorDot.radius}
            pointerEvents="none"
          />
        </g>
      )}
      {ghostBox && (
        <g className="drawing-ghost" transform={`translate(0 ${paper[1]}) scale(1 -1)`}>
          <rect
            x={ghostBox.x}
            y={ghostBox.y}
            width={ghostBox.w}
            height={ghostBox.h}
            fill="none"
            stroke="#4ea1ff"
            strokeWidth="0.35"
            strokeDasharray="2 1.5"
            vectorEffect="non-scaling-stroke"
          />
        </g>
      )}
      {snapGuide !== null && snapGuide !== undefined
        && (snapGuide.guide !== null || snapGuide.centre_guide !== null) && (
        <g className="drawing-snap-guide" transform={`translate(0 ${paper[1]}) scale(1 -1)`}>
          {snapGuide.guide !== null && (
            <SnapGuideLine
              className="drawing-snap-guide-line"
              segment={snapGuide.guide}
              dashed={isAlignSnap(snapGuide.kind)}
            />
          )}
          {snapGuide.centre_guide !== null && (
            <SnapGuideLine
              className="drawing-snap-guide-line drawing-snap-guide-centre"
              segment={snapGuide.centre_guide}
              dashed={false}
            />
          )}
        </g>
      )}
    </svg>
  )
})
