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
  DrawingGrabPoint,
  DrawingGrabShapes,
  DrawingPickInfo,
  DrawingSnapOptions,
  DrawingSnapResult,
  DrawingSnapSegment,
} from '@/drawing/engine'
import { isAlignSnap } from '@/drawing/engine'
import type { DrawingSectionOverlay } from '@/drawing/sectionPlacement'
import type { DrawingSheetDrag } from '@/drawing/sheetDrag'
import type { ProjectionAngle } from '@/types/generated/drawing'
import { projectedPlacement } from '@/session/drawingCommandSpecs'
import { isLongPressPointer, useLongPress } from '@/hooks/useLongPress'
import { CLICK_THRESHOLD_PX } from '@/utils/pointerAbstraction'
import {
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
import { cssString, sheetBoundsOf, unionBounds, viewGroupBounds, type SheetBounds } from './sheetBounds'
import { nearestPick, type PickedLine } from './nearestLine'
import { RaisedCutEdges } from './RaisedCutEdges'
import { cutPointOf } from '@/drawing/dimensionPlacement'
import { detailGrabOf, type DetailGrab } from './detailGrab'
import { DetailCircleOverlay, DetailMiddles } from './DetailOverlay'
import { SectionOverlay } from './SectionOverlay'
import { grabAt, grabMarks, inOutline, shapesKeyOf, type Grab, type GrabKind } from './grab'
import { GrabOutline, type GrabShape } from './GrabOutline'
import { ViewOutlines } from './ViewOutlines'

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
  // Anchor-tool hover: the pick and its resolved anchor. It lights the element
  // like `hovered`, plus a dot for a point anchor. The page drops `hovered`
  // while set.
  anchorHover?: DrawingAnchorHover | null
  // The anchor picks of a dimension gesture (A, then B), held in the
  // selection hue until the dimension commits or is cancelled.
  armedPicks?: readonly string[]
  // A pick drawn under the cursor that clicks and hovers go through, such as
  // the hanging dimension preview.
  passThroughPicks?: readonly string[]
  selection: DrawingSelection
  // Views whose source the workspace lost, or whose cut line lost its target:
  // recolour their Rust geometry red rather than drawing a second shape.
  failedViews?: ReadonlySet<string>
  pickInfo: (pick: string) => DrawingPickInfo | null
  // The doc-derived placement fallback, so a drag still starts when a headless
  // DOM has no getBBox.
  viewAt: (viewId: string) => [number, number] | null
  // Anchor mode reports the pointer point and the snap options with the pick so
  // the armed tool can resolve it; outside anchor mode only the pick is reported.
  onHover: (pick: string | null, at?: [number, number], options?: DrawingSnapOptions) => void
  // The words and points of a feature on this sheet that a drag can take hold of.
  grabShapes?: (id: string) => DrawingGrabShapes | null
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
  // A drag of a base, section or detail view's title alone. The move reports
  // the sheet point the text is centred on.
  onViewLabelDragStart?: (viewId: string) => void
  onViewLabelDragMove?: (to: [number, number]) => void
  onViewLabelDragEnd?: (moved: boolean) => void
  // A drag of a section's cut line across its parent. The move reports the
  // pointer itself; the page moves only the overlay's line until the end.
  onSectionLineDragStart?: (sectionId: string, at: [number, number]) => void
  onSectionLineDragMove?: (at: [number, number], options: DrawingSnapOptions) => void
  onSectionLineDragEnd?: (moved: boolean) => void
  // A drag of one label at an end of that line, reported like a view's title.
  onSectionLabelDragStart?: (sectionId: string, end: 'start' | 'end') => void
  onSectionLabelDragMove?: (to: [number, number]) => void
  onSectionLabelDragEnd?: (moved: boolean) => void
  // A drag of the sheet itself, such as a local cut's border: it comes before
  // every pick and tool, and a press of it without travel is an ordinary click.
  sheetDrag?: DrawingSheetDrag | null
  // What a section being placed, a cut line being dragged or a border shows.
  sectionOverlay?: DrawingSectionOverlay | null
  // The hovered and untraced borders of the shown local cuts.
  cutBorderOverlays?: ReadonlyArray<{ id: string; overlay: DrawingSectionOverlay }>
  // A drag of a detail's circle on its parent, by its line or its middle. The
  // move reports the pointer itself.
  onDetailCircleDragStart?: (detailId: string, grab: DetailGrab, at: [number, number]) => void
  onDetailCircleDragMove?: (at: [number, number]) => void
  onDetailCircleDragEnd?: (moved: boolean) => void
  // A drag of the label beside that circle, reported like a view's title.
  onDetailLabelDragStart?: (detailId: string) => void
  onDetailLabelDragMove?: (to: [number, number]) => void
  onDetailLabelDragEnd?: (moved: boolean) => void
  // The circle of a detail that is still being drawn.
  detailOverlay?: { at: [number, number]; radius: number } | null
  // The selected details' circles, whose middle is a grab point.
  detailMiddles?: ReadonlyArray<{ id: string; at: [number, number]; radius: number }>
  // The views the running view drag moves; null while none runs.
  draggedViews?: readonly string[] | null
  // A placement gesture: the ghost follows the pointer and a click commits.
  ghost?: DrawingGhost | null
  onPlace?: (at: [number, number], options: DrawingSnapOptions) => void
  // Anchor collection for the dimension tool: a click reports the pick, its
  // sheet point and the snap options (an empty click may place hanging text)
  // instead of selecting or dragging.
  onAnchorPick?: (pick: string | null, at: [number, number], options: DrawingSnapOptions) => void
  // The armed pick takes whole views, so a view's title answers it too. Any
  // other pick means the element under the title.
  picksViews?: boolean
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
  // A drag of one side of a dimension to another element. The move reports the
  // pick under the pointer and the pointer itself.
  onDimensionEndDragStart?: (dimensionId: string, point: DrawingGrabPoint) => void
  onDimensionEndDragMove?: (pick: string | null, at: [number, number]) => void
  onDimensionEndDragEnd?: (moved: boolean) => void
  // A drag of a note's or text's words, or of a note's leader tip.
  onNoteDragStart?: (id: string, part: NoteDragPart) => void
  onNoteDragMove?: (move: NoteDragMove) => void
  onNoteDragEnd?: (moved: boolean) => void
  // Dimensions and centre marks drawn red (error) or grey (pending), keyed by id.
  dimensionMarks?: ReadonlyMap<string, 'error' | 'pending'>
  // The status sentence a broken dimension or centre mark carries as its hover
  // tip, keyed by feature id.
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
  // `sheet` is the page's own drag.
  kind: GrabKind | 'sheet'
  // The dragged feature's id: a view, a dimension, a note, a text, the section
  // or detail a mark belongs to or the pick a `sheet` drag began on, by kind.
  viewId: string
  startClient: [number, number]
  startSheet: [number, number]
  // The start centre of a dragged view or label.
  viewAt: [number, number]
  // What a press on a detail's circle took hold of.
  circle?: DetailGrab
  // What the press took hold of; null for a `sheet` drag.
  grab: Grab | null
  // The dragged side of a dimension.
  point?: DrawingGrabPoint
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

const PICK_SELECTOR = '[data-pick]'
/** The lines of a view: its edges, outlines, section cuts and threads. */
const VIEW_LINE_PICK = /^[eosh]:/
// The marks a view draws for its children, a section's cut line and its two
// labels, a detail's circle and the label beside that: each is one thing with
// its child in two places.
const CHILD_MARKS = ['cl', 'sl', 'dc', 'dl'] as const
// The picks left out of lasso boxes: marks and labels drawn on a parent, and
// a local cut border, which selects the cut itself rather than its view.
const NOT_IN_LASSO: ReadonlySet<string> = new Set([
  'view_label', 'section_line', 'section_label', 'detail_circle', 'detail_label', 'local_cut',
])
const NO_CHILD_MARK = CHILD_MARKS.map(kind => `:not([data-pick^="${kind}:"])`).join('')

/** Every pick a child view's marks can have on its parent. */
function childMarksOf(viewId: string): string[] {
  return CHILD_MARKS.flatMap(kind => kind === 'sl'
    ? [`sl:${viewId}:start`, `sl:${viewId}:end`]
    : [`${kind}:${viewId}`])
}

/** Where the free pointer rests: the pick under it and its point on the sheet,
 *  which a pan or a wheel zoom keeps under it. */
interface Pointed {
  pick: string | null
  at: [number, number]
}

/** What a drag holds. */
interface Held {
  grab: Grab
  // The pointer, which a dragged side follows.
  at?: [number, number]
}

/** The words or the point to outline. A view is measured from its drawing
 *  instead, and a cut line or a detail's circle has a look of its own. */
function shapeOf(grab: Grab, shapesOf: (id: string) => DrawingGrabShapes | null): GrabShape | null {
  if (grab.kind === 'view' || grab.kind === 'section_line' || grab.kind === 'detail_circle') return null
  const shapes = shapesOf(shapesKeyOf(grab))
  if (shapes === null) return null
  if (grab.point === undefined) return shapes.text
  const point = shapes.points[grab.point]
  return point === undefined ? null : { at: point.at }
}

// React rewrites dangerouslySetInnerHTML when the prop object is fresh, which
// drops the status titles DrawingCanvas stamps onto its nodes. A group's HTML
// object is kept by key and reused while its rev and markup are unchanged, so
// unrelated rerenders leave the group DOM alone and only changed groups are
// replaced. The cache belongs to one canvas instance, not the module, so
// closing a drawing releases its strings; it is pruned to the live groups, so
// its size is bounded by the groups on screen with no arbitrary cap that
// could evict a live group and lose its stamped titles.
export type GroupHtmlCache = Map<string, { rev: string; svg: string; html: { __html: string } }>

export function stableGroupHtml(cache: GroupHtmlCache, group: DrawingEngineGroup): { __html: string } {
  const cached = cache.get(group.key)
  if (cached !== undefined && cached.rev === group.rev && cached.svg === group.svg) return cached.html
  const html = { __html: group.svg }
  cache.set(group.key, { rev: group.rev, svg: group.svg, html })
  return html
}

export function pruneGroupHtmlCache(cache: GroupHtmlCache, groups: readonly DrawingEngineGroup[]): void {
  const live = new Set(groups.map(group => group.key))
  for (const key of [...cache.keys()]) {
    if (!live.has(key)) cache.delete(key)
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

/**
 * A view's own lines. Its hatching has no pick, because the reach of one would
 * take the clicks meant for the edges between, so it is found by its class.
 */
function viewInkSelectors(viewId: string): string[] {
  const group = `.drawing-visible [data-group="view:${cssString(viewId)}"]`
  return [`${group} [data-pick]`, `${group} .hatch`]
}

function visibleSelectors(featureId: string): string[] {
  const id = cssString(featureId)
  return [
    ...viewInkSelectors(featureId),
    // A cut line or a detail's circle is drawn in the parent but belongs to its
    // section or detail. The exception weighs nothing, so a later mark still
    // outranks this rule.
    `.drawing-visible [data-group="annotations:${id}"] [data-pick]:where(${NO_CHILD_MARK})`,
    ...childMarksOf(featureId).map(mark => `.drawing-visible [data-pick="${cssString(mark)}"]`),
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
 * The rules that recolour the ink of some elements and change nothing else.
 * Hover, selection and the marks all paint through here: stroke width, dash
 * pattern and text weight stay as the plain render writes them, and a stroke
 * is recoloured only where there is one, so text is never outlined.
 */
function inkRules(selectors: string[], colour: string): string[] {
  return [
    `${selectors.map(selector => `${selector}[stroke]:not([stroke="none"])`).join(',\n')} { stroke: ${colour} !important; }`,
    `${selectors.map(selector => `${selector}[fill="currentColor"]`).join(',\n')} { fill: ${colour} !important; }`,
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
    failedViews,
    pickInfo,
    viewAt,
    onHover,
    grabShapes,
    onPick,
    onEditPick,
    onContextPick,
    toolActive,
    onBackgroundPick,
    onLassoSelect,
    onViewDragStart,
    onViewDragMove,
    onViewDragEnd,
    onViewLabelDragStart,
    onViewLabelDragMove,
    onViewLabelDragEnd,
    onSectionLineDragStart,
    onSectionLineDragMove,
    onSectionLineDragEnd,
    onSectionLabelDragStart,
    onSectionLabelDragMove,
    onSectionLabelDragEnd,
    sheetDrag,
    sectionOverlay,
    cutBorderOverlays,
    onDetailCircleDragStart,
    onDetailCircleDragMove,
    onDetailCircleDragEnd,
    onDetailLabelDragStart,
    onDetailLabelDragMove,
    onDetailLabelDragEnd,
    detailOverlay,
    detailMiddles,
    draggedViews,
    ghost,
    onPlace,
    onAnchorPick,
    picksViews,
    placingText,
    onTextMove,
    snapGuide,
    onDimensionDragStart,
    onDimensionDragMove,
    onDimensionDragEnd,
    onDimensionEndDragStart,
    onDimensionEndDragMove,
    onDimensionEndDragEnd,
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
  const groupHtmlCache = useRef<GroupHtmlCache>(new Map())
  const groupHtml = useMemo(() => {
    pruneGroupHtmlCache(groupHtmlCache.current, groups)
    const live = new Map<string, { __html: string }>()
    for (const group of groups) live.set(group.key, stableGroupHtml(groupHtmlCache.current, group))
    return live
  }, [groups])
  // The sheet's own group is hit last: its notes and title cells would otherwise
  // lie under the wide hit strokes of any view they overlap.
  const hitGroups = useMemo(() => {
    const isSheet = (group: DrawingEngineGroup) => group.key.startsWith('sheet:')
    return [...groups.filter(group => !isSheet(group)), ...groups.filter(isSheet)]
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
  const [pointed, setPointed] = useState<Pointed | null>(null)
  // Set while a drag runs; the free pointer's answer is derived on render.
  const [held, setHeld] = useState<Held | null>(null)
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
    setHeld(null)
    if (drag.kind === 'dimension') onDimensionDragEnd?.(moved)
    else if (drag.kind === 'side') onDimensionEndDragEnd?.(moved)
    else if (drag.kind === 'note' || drag.kind === 'tip') onNoteDragEnd?.(moved)
    else if (drag.kind === 'label') onViewLabelDragEnd?.(moved)
    else if (drag.kind === 'section_line') onSectionLineDragEnd?.(moved)
    else if (drag.kind === 'section_label') onSectionLabelDragEnd?.(moved)
    else if (drag.kind === 'detail_circle') onDetailCircleDragEnd?.(moved)
    else if (drag.kind === 'detail_label') onDetailLabelDragEnd?.(moved)
    else if (drag.kind === 'sheet') sheetDrag?.onEnd(moved)
    else onViewDragEnd?.(moved)
  }, [onDimensionDragEnd, onDimensionEndDragEnd, onNoteDragEnd, onViewLabelDragEnd, onSectionLineDragEnd, onSectionLabelDragEnd, onDetailCircleDragEnd, onDetailLabelDragEnd, sheetDrag, onViewDragEnd])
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

  // The Rust group SVG carries no status text: stamp each broken dimension,
  // centre mark or lost-leader note with its status sentence so the hover tip
  // explains it. Runs when a group or a tip map changes: a changed group's
  // dangerouslySetInnerHTML replaces its DOM, and a changed tip map needs the
  // new sentence stamped onto the existing picks.
  useEffect(() => {
    const svg = svgRef.current
    if (!svg || groups.length === 0) return
    for (const node of svg.querySelectorAll<Element>('[data-pick^="d:"], [data-pick^="m:"], [data-pick^="n:"]')) {
      const pick = node.getAttribute('data-pick') ?? ''
      const id = pick.slice(2)
      const tip = pick.startsWith('n:') ? noteTips?.get(id) : dimensionTips?.get(id)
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
  // A fit or a resize moves the sheet under a resting pointer, so what it
  // pointed at is unknown until it moves again.
  const commitRefit = useCallback((next: ViewBox) => {
    commitViewBox(next)
    setPointed(null)
  }, [commitViewBox])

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
    if (previous) commitRefit(resizeViewBox(viewBoxRef.current, previous, next))
    else commitRefit(fitViewBox(paperRef.current, next, obstructionAtFit()))
  }, [commitRefit, obstructionAtFit])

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
    commitRefit(fitViewBox(paperRef.current, elementSize(), obstructionAtFit()))
  }, [commitRefit, elementSize, obstructionAtFit])

  useEffect(() => {
    commitRefit(fitViewBox(paper, sizeRef.current, obstructionAtFit()))
  }, [paper, commitRefit, obstructionAtFit])

  const viewCenterOf = useCallback((viewId: string): [number, number] | null => {
    const svg = svgRef.current
    const bounds = svg ? viewGroupBounds(svg, viewId, paperRef.current[1]) : null
    if (!bounds) return viewAt(viewId)
    return [(bounds.minX + bounds.maxX) / 2, (bounds.minY + bounds.maxY) / 2]
  }, [viewAt])

  useImperativeHandle(ref, () => ({
    fit,
    viewCenter(viewId: string): [number, number] | null {
      return viewCenterOf(viewId)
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
          if (!pick || pick.startsWith('t:')) continue
          const info = pickInfo(pick)
          // A title can be dragged anywhere; a view is where its picture is.
          // The marks of a section or a detail lie in the parent, not where
          // their view is.
          if (info !== null && NOT_IN_LASSO.has(info.kind)) continue
          const id = targetOfPick(info)
          if (id === null) continue
          const bounds = sheetBoundsOf(element, paperHeight, svg)
          if (bounds) add(id, bounds)
        }
      }
      return [...boxes].map(([id, bounds]) => ({ id, ...bounds }))
    },
  }), [fit, viewCenterOf, pickInfo, cancelGesture])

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

  const pointerPick = (
    event: { target: EventTarget | null; clientX: number; clientY: number },
  ): string | null => {
    const target = event.target
    if (!(target instanceof Element)) return null
    const pickOf = (element: Element) => element.closest(PICK_SELECTOR)?.getAttribute('data-pick') ?? null
    const top = pickOf(target)
    // The reach of a detail's middle is drawn over everything, also over a label
    // that was dropped there. The label takes the box its outline shows, so the
    // dot and the label can both be grabbed at every zoom.
    const middle = target.closest('.drawing-detail-middle')
    if (middle !== null && !target.classList.contains('drawing-detail-middle-dot')) {
      const label = `dl:${middle.getAttribute('data-pick')?.slice('dc:'.length)}`
      const words = shapesOf(label)?.text
      if (words !== undefined && inOutline(words, clientToSheet(event.clientX, event.clientY), mmPerPx)) return label
    }
    if (top === null || !VIEW_LINE_PICK.test(top)) return top
    if (typeof document.elementsFromPoint !== 'function') return top
    // The reach of a line covers its neighbours, a thread's major line the bore
    // line beside it. The nearest one is meant, not the one drawn last.
    const stack: PickedLine[] = []
    for (const element of document.elementsFromPoint(event.clientX, event.clientY)) {
      const pick = pickOf(element)
      if (pick === null || !VIEW_LINE_PICK.test(pick)) continue
      if (element.closest('.drawing-hit') === null || !svgRef.current?.contains(element)) continue
      stack.push({ pick, element })
    }
    return nearestPick(stack, clientToSheet(event.clientX, event.clientY)) ?? top
  }

  // The capture a drag takes retargets its moves to the svg, so the element
  // under the pointer comes from the hit test instead of the event.
  const pickUnder = (event: ReactPointerEvent<SVGSVGElement>): string | null => {
    if (typeof document.elementFromPoint !== 'function') return pointerPick(event)
    const target = document.elementFromPoint(event.clientX, event.clientY)
    if (target === null || !svgRef.current?.contains(target)) return null
    return pointerPick({ target, clientX: event.clientX, clientY: event.clientY })
  }

  const reportNoteMove = (drag: DragState, event: ReactPointerEvent<SVGSVGElement>) => {
    const at = clientToSheet(event.clientX, event.clientY)
    onNoteDragMove?.({
      delta: [at[0] - drag.startSheet[0], at[1] - drag.startSheet[1]],
      at,
      pick: drag.kind === 'tip' ? pickUnder(event) : null,
      alt: event.altKey === true,
    })
  }

  const reportSideMove = (drag: DragState, event: ReactPointerEvent<SVGSVGElement>) => {
    const at = clientToSheet(event.clientX, event.clientY)
    if (drag.grab !== null) setHeld({ grab: drag.grab, at })
    onDimensionEndDragMove?.(pickUnder(event), at)
  }

  // What the page can drag at all; a press on anything else only clicks.
  const draggable: Record<GrabKind, boolean> = {
    view: onViewDragStart !== undefined || onViewDragMove !== undefined,
    label: onViewLabelDragStart !== undefined,
    dimension: onDimensionDragStart !== undefined,
    side: onDimensionEndDragStart !== undefined,
    note: onNoteDragStart !== undefined,
    tip: onNoteDragStart !== undefined,
    section_line: onSectionLineDragStart !== undefined,
    section_label: onSectionLabelDragStart !== undefined,
    detail_circle: onDetailCircleDragStart !== undefined,
    detail_label: onDetailLabelDragStart !== undefined,
  }

  // The scale the overlay's screen-pixel sizes are drawn and grabbed at.
  const mmPerPx = size && size.width > 0 ? viewBox.w / size.width : 0.375

  const shapesOf = (id: string) => grabShapes?.(id) ?? null

  // What a press at a sheet point would drag. The marks and the press itself
  // both come from here.
  const grabUnder = (pick: string | null, at: [number, number]): Grab | null => {
    const grab = grabAt({
      at,
      mmPerPx,
      info: pick === null ? null : pickInfo(pick),
      selection,
      shapesOf,
    })
    return grab !== null && draggable[grab.kind] ? grab : null
  }
  // The same for the resting pointer, asked again on every render: a selection,
  // a tool or a zoom that changes under it changes the answer.
  const restingGrab = (): Grab | null => {
    if (pointed === null || sheetDrag?.takes(pointed.at, { alt: false, mmPerPx })) return null
    return grabUnder(pointed.pick, pointed.at)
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
      const pressedAt = clientToSheet(event.clientX, event.clientY)
      if (sheetDrag?.takes(pressedAt, snapOptions(event))) {
        dragRef.current = {
          kind: 'sheet',
          viewId: pointerPick(event) ?? '',
          startClient: [event.clientX, event.clientY],
          startSheet: pressedAt,
          viewAt: [0, 0],
          grab: null,
          active: false,
          pointerId: event.pointerId,
        }
        return
      }
      if (anchorPickRef.current) {
        anchorPickRef.current(pointerPick(event), pressedAt, snapOptions(event))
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
      const info = pick === null ? null : pickInfo(pick)
      const grab = grabUnder(pick, pressedAt)
      // Only a view, its title and a detail's label are dragged by their middle.
      const middle = grab?.kind === 'view'
        ? viewCenterOf(grab.id)
        : grab?.kind === 'label' || grab?.kind === 'detail_label' || grab?.kind === 'section_label'
          ? info?.at
          : [0, 0] as [number, number]
      if (grab !== null && middle) {
        dragRef.current = {
          kind: grab.kind,
          viewId: grab.id,
          startClient: [event.clientX, event.clientY],
          startSheet: pressedAt,
          viewAt: middle,
          grab,
          ...(grab.kind === 'detail_circle' && { circle: detailGrabOf(event.target) }),
          ...(grab.point !== undefined && { point: grabShapes?.(grab.id)?.points[grab.point] }),
          active: false,
          pointerId: event.pointerId,
        }
        return
      }
      if (pick !== null) {
        emitPick(pick, info, event)
        return
      }
      // A press on empty paper starts a window-select candidate; a release
      // without travel clears the selection instead.
      lassoRef.current = {
        pointerId: event.pointerId,
        startClient: [event.clientX, event.clientY],
        startSheet: pressedAt,
        active: false,
        additive: event.ctrlKey || event.metaKey,
      }
    } else if (pointers.current.size === 2) {
      // A second finger turns the gesture into a pinch; a view drag or lasso in
      // progress is abandoned, never committed.
      setPointed(null)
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
        setPointed(null)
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
        // A drag reports no hover: from here on the marks show what it holds.
        setPointed(null)
        setHeld(drag.grab === null ? null : { grab: drag.grab })
        if (drag.kind === 'dimension') onDimensionDragStart?.(drag.viewId, drag.startSheet)
        else if (drag.kind === 'side') {
          if (drag.point !== undefined) onDimensionEndDragStart?.(drag.viewId, drag.point)
        }
        else if (drag.kind === 'note' || drag.kind === 'tip') onNoteDragStart?.(drag.viewId, drag.kind === 'tip' ? 'tip' : 'text')
        else if (drag.kind === 'label') onViewLabelDragStart?.(drag.viewId)
        else if (drag.kind === 'section_line') onSectionLineDragStart?.(drag.viewId, drag.startSheet)
        else if (drag.kind === 'section_label') onSectionLabelDragStart?.(drag.viewId, drag.grab?.end ?? 'start')
        else if (drag.kind === 'detail_circle') onDetailCircleDragStart?.(drag.viewId, drag.circle ?? 'resize', drag.startSheet)
        else if (drag.kind === 'detail_label') onDetailLabelDragStart?.(drag.viewId)
        else if (drag.kind === 'sheet') sheetDrag?.onStart(drag.startSheet, drag.viewId || null, snapOptions(event))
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
      if (drag.kind === 'side') {
        reportSideMove(drag, event)
        return
      }
      if (drag.kind === 'section_line') {
        onSectionLineDragMove?.(sheet, snapOptions(event))
        return
      }
      if (drag.kind === 'detail_circle') {
        onDetailCircleDragMove?.(sheet)
        return
      }
      if (drag.kind === 'sheet') {
        sheetDrag?.onMove(sheet, snapOptions(event))
        return
      }
      if (drag.kind === 'note' || drag.kind === 'tip') {
        reportNoteMove(drag, event)
        return
      }
      const reportMove = drag.kind === 'label'
        ? onViewLabelDragMove
        : drag.kind === 'detail_label'
          ? onDetailLabelDragMove
          : drag.kind === 'section_label' ? onSectionLabelDragMove : onViewDragMove
      reportMove?.([
        drag.viewAt[0] + (sheet[0] - drag.startSheet[0]),
        drag.viewAt[1] + (sheet[1] - drag.startSheet[1]),
      ])
      return
    }
    const at = clientToSheet(event.clientX, event.clientY)
    const pick = pointerPick(event)
    setPointed({ pick, at })
    if (anchorPickRef.current) {
      onHover(pick, at, snapOptions(event))
      // A dimension can hang at the cursor while the tool still takes a
      // second pick: the move carries its text too.
      if (placingTextRef.current) {
        setCursor(at)
        textMoveRef.current?.(at, snapOptions(event))
      }
      return
    }
    if (placingTextRef.current) {
      setCursor(at)
      textMoveRef.current?.(at, snapOptions(event))
      return
    }
    if (ghostRef.current) {
      setCursor(at)
      return
    }
    onHover(pick)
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
        // Alt may have changed since the last move, and it decides the landing.
        if (drag.kind === 'tip') reportNoteMove(drag, event)
        else if (drag.kind === 'side') reportSideMove(drag, event)
        else if (drag.kind === 'section_line') {
          onSectionLineDragMove?.(clientToSheet(event.clientX, event.clientY), snapOptions(event))
        } else if (drag.kind === 'sheet') {
          sheetDrag?.onMove(clientToSheet(event.clientX, event.clientY), snapOptions(event))
        }
        endDrag(drag, true)
        return
      }
      // A registered touch hold is the right click, not a tap: its release
      // opens the menu (the hook's window listener runs after this one) and
      // must not also pick: that press belongs to the menu.
      if (longPress.isHolding()) return
      if (drag.kind === 'sheet' && anchorPickRef.current) {
        anchorPickRef.current(drag.viewId || null, drag.startSheet, snapOptions(event))
        return
      }
      const pick = pointerPick(event)
      if (pick) emitPick(pick, pickInfo(pick), event)
      // Those three can be pressed beside everything drawn.
      else if (drag.kind === 'sheet' || drag.kind === 'side' || drag.kind === 'tip') onBackgroundPick?.()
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

  // A dragged side or tip looks for an element to land on. Only that one lights,
  // not what lay under the press, which `hovered` still names.
  const landing = held?.grab.kind === 'side' || held?.grab.kind === 'tip'
  const lit = landing ? null : hovered
  // A child view and its marks on the parent are one thing in two places, so
  // hovering either lights both. The engine names the child for a pick on a
  // mark.
  const hoveredInfo = lit === null ? null : pickInfo(lit)
  const hoveredView = hoveredInfo?.view !== undefined && targetOfPick(hoveredInfo) === hoveredInfo.view
    ? hoveredInfo.view
    : null
  const hoveredChild = hoveredView !== null && childMarksOf(hoveredView).some(mark => pickInfo(mark) !== null)
    ? hoveredView
    : null
  // A tool or a drag that looks for an element means what lies under a cut line,
  // which is where a cut runs: through a centre. A detail's circle is as much in
  // the way of the part it frames.
  const marksStepAside = onAnchorPick !== undefined || landing
  // So is a view's title, which can be dragged onto a view.
  const titlesStepAside = marksStepAside && picksViews !== true
  const draggedLine = sectionOverlay?.replaces ?? null
  const style = useMemo(() => {
    const rules = [
      // Opacity hides the whole copy, what has no pick too, and still lets it
      // take the pointer.
      '.drawing-hit { opacity: 0; pointer-events: none; }',
      '.drawing-hit [data-pick] { stroke-width: 14px !important; vector-effect: non-scaling-stroke; pointer-events: stroke !important; }',
      // Title block cells tile the block, so the reach a thin line needs would
      // only put each field over its neighbours.
      '.drawing-hit [data-pick^="t:"] { stroke-width: 0 !important; }',
      // A cut line is grabbed anywhere along it, the gaps of its dashes too.
      '.drawing-hit [data-pick^="cl:"] { stroke-dasharray: none !important; }',
      // The title block's zero-width unfilled cells are invisible hit areas:
      // their own `pointer-events="all"` must survive the stroke-only rule.
      '.drawing-hit [data-pick][pointer-events="all"] { pointer-events: all !important; }',
    ]
    // Hover lights exactly the element under the pointer, whichever way it was
    // found; a click may still act on the whole view it belongs to, which the
    // view outline shows.
    // It comes first and no rule below is less specific, so a hovered element
    // keeps its selection or armed colour. The error and pending marks leave
    // out what is hovered or selected.
    const litPick = anchorHover?.pick ?? lit
    if (litPick !== null) {
      rules.push(...inkRules([`.drawing-visible [data-pick="${cssString(litPick)}"]`], 'var(--hover-ink)'))
    }
    const hoveredMarks = hoveredChild === null ? [] : childMarksOf(hoveredChild)
    if (hoveredChild !== null) {
      rules.push(...inkRules(
        lit !== null && hoveredMarks.includes(lit)
          ? visibleSelectors(hoveredChild)
          : hoveredMarks.map(mark => `.drawing-visible [data-pick="${cssString(mark)}"]`),
        'var(--hover-ink)',
      ))
    }
    // An open edit card has no colour of its own here: its feature is the
    // selection, and the card header and the tree row show the edit.
    for (const featureId of selection) {
      rules.push(...inkRules(visibleSelectors(featureId), 'var(--pick)'))
    }
    for (const armedPick of armedPicks ?? []) {
      rules.push(...inkRules([`.drawing-visible [data-pick="${cssString(armedPick)}"]`], 'var(--pick)'))
    }
    // A preview that follows the cursor sits under every click: the hit test
    // must see the geometry beneath it. The extra attribute keeps the rule above
    // the hit areas' own.
    const passThrough = (passThroughPicks ?? []).map(pick => `[data-pick="${cssString(pick)}"]`)
    if (marksStepAside) {
      passThrough.push(
        ...CHILD_MARKS.map(kind => `[data-pick^="${kind}:"]`),
        '[data-pick^="lc:"]',
      )
    }
    if (titlesStepAside) passThrough.push('[data-pick^="vl:"]')
    if (draggedLine !== null) {
      const id = cssString(draggedLine)
      rules.push(`.drawing-visible [data-pick="cl:${id}"], .drawing-visible [data-pick="sl:${id}:start"], .drawing-visible [data-pick="sl:${id}:end"] { visibility: hidden; }`)
    }
    for (const pick of passThrough) {
      rules.push(`.drawing-hit ${pick}[data-pick], .drawing-visible ${pick} { pointer-events: none !important; }`)
    }
    // The overlay colours read against the dark paper; the brighter error red
    // matches the status panel instead of the old dim red that lost contrast.
    // Selected wins over hovered, and hovered over red or grey, as in the 3D
    // view. The mark rules outrank both, so a feature that is itself selected or
    // hovered gets none.
    const isLit = (pick: string) => pick === litPick || hoveredMarks.includes(pick)
    for (const view of failedViews ?? []) {
      if (selection.includes(view)) continue
      // A hovered view stays red: its outline already shows the hover.
      rules.push(...inkRules(viewInkSelectors(view), '#ff6b61'))
      for (const mark of [`cl:${view}`, `sl:${view}:start`, `sl:${view}:end`]) {
        if (isLit(mark)) continue
        rules.push(...inkRules([`.drawing-visible [data-group] [data-pick="${cssString(mark)}"]`], '#ff6b61'))
      }
    }
    for (const [id, level] of dimensionMarks ?? []) {
      if (selection.includes(id) || isLit(`d:${id}`) || isLit(`m:${id}`)) continue
      const colour = level === 'error' ? '#ff6b61' : '#9aa0a6'
      const pick = cssString(id)
      // The group selector matches a selected view's dimensions-group rule in
      // specificity and comes later, so an error or pending dimension keeps
      // its colour while only its view is selected.
      const selectors = ['d', 'm'].flatMap(kind => [
        `.drawing-visible [data-pick="${kind}:${pick}"]`,
        `.drawing-visible [data-group] [data-pick="${kind}:${pick}"]`,
      ])
      rules.push(...inkRules(selectors, colour))
    }
    return rules.join('\n')
  }, [lit, hoveredChild, anchorHover, armedPicks, passThroughPicks, marksStepAside, titlesStepAside, draggedLine, selection, failedViews, dimensionMarks])

  // Nothing is marked while a tool owns the clicks.
  const marks = toolActive === true ? [] : grabMarks({
    held: held?.grab ?? null,
    under: restingGrab(),
    at: pointed?.at ?? null,
    mmPerPx,
    selection,
    infoOf: id => pickInfo(`d:${id}`) ?? pickInfo(`n:${id}`),
    shapesOf,
  }).filter(grab => draggable[grab.kind])
  const markedView = marks.find(grab => grab.kind === 'view')?.id ?? null

  const ghostBox = useMemo(() => {
    if (!ghost || cursor === null) return null
    const [w, h] = ghost.size
    const at = ghost.snap === undefined
      ? cursor
      : projectedPlacement(ghost.snap.parentAt, ghost.snap.angle, cursor).at
    return { x: at[0] - w / 2, y: at[1] - h / 2, w, h }
  }, [ghost, cursor])

  // A point anchor (start, end, mid or centre) shows a small screen-pixel dot
  // at its resolved sheet point so it reads apart from a whole-edge hover. A
  // leader shows it where the tip will land, whatever it lands on.
  const dotRadius = 4 * mmPerPx
  const anchorDot = useMemo(() => {
    const result = anchorHover?.result
    const role = result?.anchor.role
    // A thread's line and a cut edge are whole elements like an edge.
    const whole = role === 'whole' || (typeof role === 'object'
      && ('thread' in role || ('section_edge' in role && cutPointOf(role) === undefined)))
    const at = result?.tip ?? (whole ? undefined : result?.point)
    if (at === undefined) return null
    return { at, radius: dotRadius }
  }, [anchorHover, dotRadius])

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
      onPointerLeave={() => {
        // Even mid-press: a press that leaves before it travels is not captured,
        // so no later move would clear the marks.
        setPointed(null)
        if (dragRef.current || pinchRef.current) return
        onHover(null)
      }}
      onDoubleClick={event => {
        // Both clicks already ran as a pick (the first selected, a press with
        // no travel never commits a drag), so the double-click only opens the
        // card. A tool owns its clicks, and empty paper has nothing to open.
        if (toolActiveRef.current) return
        if (sheetDrag?.onDoubleClick?.(clientToSheet(event.clientX, event.clientY), snapOptions(event))) return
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
      <RaisedCutEdges picks={[anchorHover?.pick ?? lit, ...(armedPicks ?? [])]} groups={groups} paperHeight={paper[1]} />
      <g className="drawing-hit" aria-hidden="true">
        {hitGroups.map(group => (
          <g key={`hit:${group.key}:${group.rev}`} dangerouslySetInnerHTML={groupHtml.get(group.key)} />
        ))}
      </g>
      <ViewOutlines
        dragged={draggedViews ?? null}
        marked={markedView}
        groups={groups}
        paperHeight={paper[1]}
        mmPerPx={mmPerPx}
      />
      {marks.map(grab => {
        const shape = held?.at === undefined ? shapeOf(grab, shapesOf) : { at: held.at }
        const name = grab.point === undefined ? shapesKeyOf(grab) : `${grab.id}:${grab.point}`
        return shape !== null && (
          <GrabOutline
            key={name}
            of={shape}
            name={name}
            colour={grab.kind === 'label' || grab.kind === 'detail_label' || grab.kind === 'section_label' ? 'var(--hover-ink)' : 'var(--pick)'}
            paperHeight={paper[1]}
            mmPerPx={mmPerPx}
          />
        )
      })}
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
      {cutBorderOverlays?.map(({ id, overlay }) => (
        <SectionOverlay
          key={`cut-border:${id}`}
          overlay={overlay}
          paperHeight={paper[1]}
          markRadius={dotRadius}
          mmPerPx={mmPerPx}
        />
      ))}
      {sectionOverlay && (
        <SectionOverlay
          overlay={sectionOverlay}
          paperHeight={paper[1]}
          markRadius={dotRadius}
          mmPerPx={mmPerPx}
        />
      )}
      {detailOverlay && <DetailCircleOverlay circle={detailOverlay} paperHeight={paper[1]} />}
      {detailMiddles && toolActive !== true && (
        <DetailMiddles middles={detailMiddles} paperHeight={paper[1]} markRadius={dotRadius} />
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
