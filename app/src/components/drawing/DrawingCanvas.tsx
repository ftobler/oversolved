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
import type { DrawingEngineGroup, DrawingPickInfo } from '@/drawing/engine'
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
}

export interface DrawingGhost {
  kind: 'base' | 'projected'
  // The paper footprint the ghost paints while the pointer moves.
  size: [number, number]
}

export interface DrawingCanvasProps {
  groups: readonly DrawingEngineGroup[]
  paper: [number, number]
  hovered: string | null
  selected: string | null
  // Views whose source the workspace lost: recolour their Rust geometry red
  // rather than drawing a second shape.
  missingViews?: ReadonlySet<string>
  pickInfo: (pick: string) => DrawingPickInfo | null
  // The doc-derived placement fallback, so a drag still starts when a headless
  // DOM has no getBBox.
  viewAt: (viewId: string) => [number, number] | null
  onHover: (pick: string | null) => void
  onPick: (pick: string, info: DrawingPickInfo | null) => void
  onBackgroundPick?: () => void
  // A view drag: the page begins its preview transaction on start and commits
  // it on end. The canvas only measures the pointer and the moved centre.
  onViewDragStart?: (viewId: string) => void
  onViewDragMove?: (to: [number, number]) => void
  onViewDragEnd?: (moved: boolean) => void
  // A placement gesture: the ghost follows the pointer and a click commits.
  ghost?: DrawingGhost | null
  onPlace?: (at: [number, number]) => void
  onEscape?: () => void
  // Anchor collection for the dimension tool: a click reports the pick and its
  // sheet point instead of selecting or dragging.
  onAnchorPick?: (pick: string | null, at: [number, number]) => void
  // Text placement: a click reports its point, and a move reports the cursor so
  // the dimension follows it.
  placingText?: boolean
  onTextMove?: (at: [number, number]) => void
  // A dimension text drag, the mirror of the view drag. The move reports the
  // absolute pointer position in sheet millimetres; the page keeps the grab
  // offset against the text's own start point.
  onDimensionDragStart?: (dimensionId: string, at: [number, number]) => void
  onDimensionDragMove?: (at: [number, number]) => void
  onDimensionDragEnd?: (moved: boolean) => void
  // Dimensions whose value is red (error) or grey (pending), keyed by id.
  dimensionMarks?: ReadonlyMap<string, 'error' | 'pending'>
  // The status sentence a broken dimension's placeholder carries as its hover
  // tip, keyed by dimension id.
  dimensionTips?: ReadonlyMap<string, string>
  // Client-pixel insets the floating cards cover at fit time, measured fresh
  // against the stage element so the paper centres in the free strip without
  // resizing the stage.
  fitInsets?: (stage: HTMLElement) => FitObstruction | null | undefined
}

interface DragState {
  kind: 'view' | 'dimension'
  viewId: string
  startClient: [number, number]
  startSheet: [number, number]
  viewAt: [number, number]
  active: boolean
  pointerId: number
}

interface PanState {
  pointerId: number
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

function groupSvg(group: DrawingEngineGroup): { __html: string } {
  return { __html: group.svg }
}

const PICK_SELECTOR = '[data-pick]'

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
    selected,
    missingViews,
    pickInfo,
    viewAt,
    onHover,
    onPick,
    onBackgroundPick,
    onViewDragStart,
    onViewDragMove,
    onViewDragEnd,
    ghost,
    onPlace,
    onEscape,
    onAnchorPick,
    placingText,
    onTextMove,
    onDimensionDragStart,
    onDimensionDragMove,
    onDimensionDragEnd,
    dimensionMarks,
    dimensionTips,
    fitInsets,
  },
  ref,
) {
  const svgRef = useRef<SVGSVGElement>(null)
  const [viewBox, setViewBox] = useState<ViewBox>(() => fitViewBox(paper))
  const [cursor, setCursor] = useState<[number, number] | null>(null)
  const [hadGhost, setHadGhost] = useState(ghost !== null)
  const viewBoxRef = useRef(viewBox)
  const sizeRef = useRef<ViewSize | null>(null)
  const paperRef = useRef(paper)
  const dragRef = useRef<DragState | null>(null)
  const panRef = useRef<PanState | null>(null)
  const pointers = useRef(new Map<number, [number, number]>())
  const pinchRef = useRef<PinchState | null>(null)
  const ghostRef = useRef(ghost)
  const anchorPickRef = useRef(onAnchorPick)
  const placingTextRef = useRef(placingText)
  const textMoveRef = useRef(onTextMove)
  const fitInsetsRef = useRef(fitInsets)

  useEffect(() => { paperRef.current = paper }, [paper])
  useEffect(() => { fitInsetsRef.current = fitInsets }, [fitInsets])
  useEffect(() => { ghostRef.current = ghost }, [ghost])
  useEffect(() => { anchorPickRef.current = onAnchorPick }, [onAnchorPick])
  useEffect(() => { placingTextRef.current = placingText }, [placingText])
  useEffect(() => { textMoveRef.current = onTextMove }, [onTextMove])

  // The Rust group SVG carries no status text: stamp each broken dimension's
  // placeholder with its status sentence so the hover tip explains the "?".
  // Runs after every commit because React rewrites dangerouslySetInnerHTML
  // (its object is fresh each render), which drops attributes stamped before.
  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    for (const node of svg.querySelectorAll<Element>('[data-pick^="d:"]')) {
      const id = node.getAttribute('data-pick')?.slice(2) ?? ''
      const tip = dimensionTips?.get(id)
      if (tip !== undefined) node.setAttribute('title', tip)
      else node.removeAttribute('title')
    }
  })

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
        if (group && typeof group.getBBox === 'function') {
          try {
            const box = group.getBBox()
            if (box.width > 0 || box.height > 0) {
              return [box.x + box.width / 2, paperRef.current[1] - (box.y + box.height / 2)]
            }
          } catch {
            // A headless DOM can throw; fall through to the doc placement.
          }
        }
      }
      return viewAt(viewId)
    },
  }), [fit, viewAt])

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

  const pointerPick = (event: ReactPointerEvent): string | null => {
    const target = event.target
    if (!(target instanceof Element)) return null
    return target.closest(PICK_SELECTOR)?.getAttribute('data-pick') ?? null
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
          startClient: [event.clientX, event.clientY],
          startViewBox,
          mmPerPx: size ? startViewBox.w / size.width : 0,
        }
        return
      }
      // A headless pointer event may omit `button`; treat that as the primary
      // button, which is what a plain click is.
      if (event.button !== undefined && event.button !== 0) return
      if (anchorPickRef.current) {
        anchorPickRef.current(pointerPick(event), clientToSheet(event.clientX, event.clientY))
        return
      }
      if (placingTextRef.current) {
        onPlace?.(clientToSheet(event.clientX, event.clientY))
        return
      }
      if (ghostRef.current) {
        onPlace?.(clientToSheet(event.clientX, event.clientY))
        return
      }
      const pick = pointerPick(event)
      if (!pick) {
        onBackgroundPick?.()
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
          onPick(pick, info)
        }
        return
      }
      const view = info?.view
      if (!view || (!onViewDragStart && !onViewDragMove)) {
        onPick(pick, info)
        return
      }
      const at = viewCenterOf(view)
      if (!at) {
        onPick(pick, info)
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
      // A second finger turns the gesture into a pinch; a view drag in progress
      // is abandoned, never committed.
      if (dragRef.current?.active) onViewDragEnd?.(false)
      dragRef.current = null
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
      if (group && typeof group.getBBox === 'function') {
        try {
          const box = group.getBBox()
          if (box.width > 0 || box.height > 0) {
            return [box.x + box.width / 2, paperRef.current[1] - (box.y + box.height / 2)]
          }
        } catch {
          // Fall through.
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
      commitViewBox(panViewBox(
        pan.startViewBox,
        pan.mmPerPx,
        pan.startClient,
        [event.clientX, event.clientY],
      ))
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
        else onViewDragStart?.(drag.viewId)
        if (svgRef.current && typeof svgRef.current.setPointerCapture === 'function') {
          svgRef.current.setPointerCapture(event.pointerId)
        }
      }
      const sheet = clientToSheet(event.clientX, event.clientY)
      if (drag.kind === 'dimension') {
        onDimensionDragMove?.(sheet)
        return
      }
      onViewDragMove?.([
        drag.viewAt[0] + (sheet[0] - drag.startSheet[0]),
        drag.viewAt[1] + (sheet[1] - drag.startSheet[1]),
      ])
      return
    }
    if (placingTextRef.current) {
      const at = clientToSheet(event.clientX, event.clientY)
      setCursor(at)
      textMoveRef.current?.(at)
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
    if (panRef.current?.pointerId === event.pointerId) panRef.current = null
    const drag = dragRef.current
    if (drag && drag.pointerId === event.pointerId) {
      dragRef.current = null
      if (drag.active) {
        if (drag.kind === 'dimension') onDimensionDragEnd?.(true)
        else onViewDragEnd?.(true)
        return
      }
      const pick = pointerPick(event)
      if (pick) onPick(pick, pickInfo(pick))
    }
  }

  // A cancelled pointer is not a release: abandoning a drag must not bank a
  // history entry, and it must never turn into a pick.
  const cancelPointer = (event: ReactPointerEvent<SVGSVGElement>) => {
    pointers.current.delete(event.pointerId)
    if (pinchRef.current && pointers.current.size < 2) pinchRef.current = null
    if (panRef.current?.pointerId === event.pointerId) panRef.current = null
    const drag = dragRef.current
    if (drag && drag.pointerId === event.pointerId) {
      dragRef.current = null
      if (drag.active) {
        if (drag.kind === 'dimension') onDimensionDragEnd?.(false)
        else onViewDragEnd?.(false)
      }
    }
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (!ghostRef.current) return
      event.preventDefault()
      onEscape?.()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onEscape])

  const style = useMemo(() => {
    const rules = [
      '.drawing-hit { pointer-events: none; }',
      '.drawing-hit [data-pick] { fill: transparent !important; stroke: transparent !important; stroke-width: 14px !important; vector-effect: non-scaling-stroke; pointer-events: stroke !important; }',
      // The title block's zero-width unfilled cells are invisible hit areas:
      // their own `pointer-events="all"` must survive the stroke-only rule.
      '.drawing-hit [data-pick][pointer-events="all"] { pointer-events: all !important; }',
    ]
    if (hovered !== null) {
      rules.push(`.drawing-visible [data-pick="${cssString(hovered)}"] { stroke: #4ea1ff !important; }`)
    }
    if (selected !== null) {
      rules.push(`.drawing-visible [data-pick="${cssString(selected)}"] { stroke: #ff8c1a !important; }`)
    }
    // The overlay colours read against the dark paper; the brighter error red
    // matches the status panel instead of the old dim red that lost contrast.
    for (const view of missingViews ?? []) {
      rules.push(`.drawing-visible [data-group="view:${cssString(view)}"] [data-pick] { stroke: #ff6b61 !important; }`)
    }
    for (const [id, level] of dimensionMarks ?? []) {
      const colour = level === 'error' ? '#ff6b61' : '#9aa0a6'
      rules.push(`.drawing-visible [data-pick="d:${cssString(id)}"] { stroke: ${colour} !important; fill: ${colour} !important; }`)
    }
    return rules.join('\n')
  }, [hovered, selected, missingViews, dimensionMarks])

  const ghostBox = useMemo(() => {
    if (!ghost || cursor === null) return null
    const [w, h] = ghost.size
    if (ghost.kind === 'base') {
      return { x: cursor[0] - w / 2, y: cursor[1] - h / 2, w, h }
    }
    return { x: cursor[0] - w / 2, y: cursor[1] - h / 2, w, h }
  }, [ghost, cursor])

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
            dangerouslySetInnerHTML={groupSvg(group)}
          />
        ))}
      </g>
      <g className="drawing-hit" aria-hidden="true">
        {groups.map(group => (
          <g key={`hit:${group.key}:${group.rev}`} dangerouslySetInnerHTML={groupSvg(group)} />
        ))}
      </g>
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
    </svg>
  )
})
