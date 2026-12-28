import { useState, useEffect, useRef, useMemo } from 'react'
import { OverlayHtml } from '@/components/Geometry3D/OverlayHtml'
import { Icon } from '@/components/shared/Icon'
import type { Sketch, Constraints, Entity, PlaneTransform, PartConstraint, DroppedSketchConstraint } from '@/types/cad'
import { getEntityKind } from '@/types/cad'
import { useSketchEditorStore, useSketchUiStore } from '@/stores/sketchEditorStore'
import { useViewOptionsStore } from '@/stores/viewOptionsStore'
import { CONSTRAINT_TILE_ATTRIBUTE, createTilePointRoute } from '@/components/Viewport/idDispatch/tilePointRoute'
import { getEntityBounds, ICON_SIZE, ICON_COLS, getIconUrl } from '@/utils/geometry/sketchHelpers'
import { renderDimension } from '@/components/Geometry3D/dimensions/renderDimension'
import { COLOR_ERROR_DEEP, COLOR_CONSTRAINT_AT_EXTREME, LABEL_Z_OFFSET, highlightState } from '@/components/Geometry3D/constants'
import { usePartSelectionColor } from '@/components/Geometry3D/partSelectionColor'
import { findEntitiesAtPoint } from '@/utils/geometry/drawGeometry'
import { constraintTileLabel, CONSTRAINT_BY_KIND } from '@/registry/constraintRegistry'
import { computeConstraintRender } from '@/utils/geometry/geometryMapping'
import { constraintHighlightIds } from '@/utils/geometry/constraintHighlightIds'
import { extremeDimensionArcName, extremeDimensionNoun, extremeDimensionWarning, ignoredConstraintWarning } from '@/utils/constraintProblems'
import type { BrokenProjection } from '@/utils/core/brokenProjections'
import { projectionTargetRef } from '@/utils/yamlMutations/freezeProjection'
import { useLongPress } from '@/hooks/useLongPress'
import { domHandleProps } from '@/picking'
import { useTileReveal } from '@/components/Geometry3D/useTileReveal'
import { jointHasSource, jointSourceIds, selectedConstraintKeys, selectionSources, type TileRevealJoint } from '@/components/Geometry3D/tileReveal'

function ConstraintTile({ url, title, id, featureId, highlightIds, superfluous, culprit, atExtreme, onContextMenu, onTileEnter, onTileLeave }: { url: string; title: string; id: string; featureId: string; highlightIds: string[]; superfluous?: boolean; culprit?: boolean; atExtreme?: boolean; onContextMenu?: (pos: [number, number]) => void; onTileEnter?: () => void; onTileLeave?: () => void }) {
  // `hovered` is the tile's own highlight. The pointer can be over the tile
  // without it: a sketch point under the tile takes the pointer first.
  const [hovered, setHovered] = useState(false)
  const litRef = useRef(false)
  const pointerOverRef = useRef(false)
  const [route] = useState(createTilePointRoute)
  const collisionDebug = useViewOptionsStore(s => s.collisionDebug)
  const cId = `constraint:${featureId}:${id}`
  const selected = useSketchEditorStore(s => s.normalSelection.has(cId))
  const setHoveredConstraintEntities = useSketchEditorStore(s => s.setHoveredConstraintEntities)
  const selectedColor = usePartSelectionColor()

  const selectSelf = () => {
    const s = useSketchEditorStore.getState()
    s.clearNormalSelection()
    s.addToNormalSelection(cId)
  }
  const light = (on: boolean) => {
    if (litRef.current === on) return
    litRef.current = on
    setHovered(on)
    setHoveredConstraintEntities(new Set(on ? highlightIds : []))
  }
  // True when a sketch point under the tile took the event.
  const pointTook = (e: React.MouseEvent) => {
    if (route.route(e.nativeEvent, e.currentTarget) === 'tile') return false
    e.stopPropagation()
    return true
  }
  // A touch or pen hold on the tile is its right-click: the tile is a DOM
  // overlay, so the pane's hold never sees this press.
  const tileHold = useLongPress()

  // Clear hover state on unmount so deleting a hovered constraint tile does not
  // leave the geometry stuck in the constraint-highlight color, and tell the
  // reveal clock the tile is gone (a joint that unmounts under the pointer must
  // not stay tile-held). The callback rides a ref: it is inline in the parent,
  // so depending on it would run this cleanup on every render.
  const onTileLeaveRef = useRef(onTileLeave)
  useEffect(() => { onTileLeaveRef.current = onTileLeave })
  useEffect(() => {
    return () => {
      if (litRef.current) setHoveredConstraintEntities(new Set())
      if (pointerOverRef.current) onTileLeaveRef.current?.()
    }
  }, [setHoveredConstraintEntities])

  // Idle tiles are see-through so the geometry under them stays visible and
  // pickable by eye; only the transient hover / selected states get a fill. The
  // hover fill IS the mutation token, the same pink the hovered constraint
  // paints its geometry, so the tile and the line it points at read as one.
  const state = highlightState(selected, hovered)
  const bgColor = state === 'selected' ? selectedColor
    : state === 'hovered' ? 'var(--mutation)'
    : 'transparent'
  // A culprit tile is drawn in the deeper error red: the whole sketch already
  // paints red on an unsatisfied solve, and the blamed constraints must stand
  // out inside it. A redundant tile keeps the existing non-driver treatment
  // (dimmed, amber outline), which is also the "measurement, not a driver"
  // reading the user asked for. An at-extreme tile takes the cool blue in
  // preference to the redundant look: the row is satisfied and still the reason
  // the sketch can turn, which the user must be able to pick out.
  // The glyph is an <Icon> mask, so each state is a plain colour: the error
  // red, the at-extreme blue its outline wears, the warning amber.
  const fgColor = (hovered || selected) ? 'var(--on-mutation)'
    : culprit ? 'var(--error)'
    : atExtreme ? COLOR_CONSTRAINT_AT_EXTREME
    : superfluous ? 'var(--warn)'
    : 'var(--text-2)'
  const outline = culprit ? COLOR_ERROR_DEEP
    : atExtreme ? COLOR_CONSTRAINT_AT_EXTREME
    : superfluous ? '#b37400'
    : undefined
  return (
    <div
      key={id}
      // An agent finds a revealed tile the way it finds a toolbar button: by
      // role and accessible name, or by its stable handle. The name never rests
      // on the title, which the tip layer strips while its tip is open.
      role="button"
      aria-label={title}
      {...domHandleProps(cId)}
      {...{ [CONSTRAINT_TILE_ATTRIBUTE]: '' }}
      title={title}
      // The reveal clock counts the pointer over the box, whoever owns it: a
      // point under the tile must not make the tiles go away.
      onMouseEnter={(e) => { pointerOverRef.current = true; light(route.enter(e.nativeEvent, e.currentTarget) === 'tile'); onTileEnter?.() }}
      onMouseLeave={() => { pointerOverRef.current = false; light(false); onTileLeave?.() }}
      onPointerMove={(e) => {
        const taken = pointTook(e)
        if (pointerOverRef.current) light(!taken)
      }}
      // pointerleave, not mouseleave: the browser sends mouseleave only after
      // the canvas got its first move, and would wipe the hover that move set.
      onPointerLeave={() => route.leave()}
      onPointerUp={pointTook}
      onPointerCancel={pointTook}
      onDoubleClick={pointTook}
      onClick={(e) => {
        if (pointTook(e)) return
        e.stopPropagation()
        if (tileHold.suppressClick()) return  // the hold opened the menu
        selectSelf()
      }}
      onContextMenu={(e) => {
        if (pointTook(e)) return
        // The tile is a DOM overlay, so the canvas right-click listener never
        // sees this event. Select the tile first, exactly as a click does, and
        // hand the page the picked constraint so the menu can act without a hover.
        e.preventDefault()
        e.stopPropagation()
        selectSelf()
        onContextMenu?.([e.clientX, e.clientY])
      }}
      onPointerDown={(e) => {
        if (pointTook(e)) return
        e.stopPropagation()
        tileHold.onPointerDown(e, position => {
          selectSelf()
          onContextMenu?.(position)
        })
      }}
      style={{
        width: ICON_SIZE,
        height: ICON_SIZE,
        background: bgColor,
        borderRadius: 2,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
        cursor: hovered ? 'pointer' : undefined,
        // The Html anchor is pointer-events: none so its transparent box cannot
        // shadow the vertex it is anchored on; only the visible tiles opt back in.
        pointerEvents: 'auto',
        userSelect: 'none',
        WebkitUserSelect: 'none',
        WebkitTouchCallout: 'none',
        ...(outline && { outline: `1px solid ${outline}` }),
        // The collision view shows the box that takes clicks.
        ...(collisionDebug && { boxShadow: 'inset 0 0 0 1px #ffffff' }),
      }}
    >
      <Icon
        src={url}
        size={ICON_SIZE - 4}
        style={{ color: fgColor }}
      />
    </div>
  )
}

interface ConstraintOverlaysProps {
  constraints: Constraints
  sketch: Sketch
  extent: number
  featureId: string
  planeTransform?: PlaneTransform
  /** The constraints the solve could not use. Each gets a red tile at its first
   *  operand that still resolves locally (or the sketch origin), so the user can
   *  find and delete the dead row instead of hunting the warning text. */
  droppedConstraints?: readonly DroppedSketchConstraint[]
  /** The projections whose source did not resolve. Each gets a red tile that
   *  says so and carries the freeze actions in its right-click menu. */
  brokenProjections?: readonly BrokenProjection[]
  /** The authored constraint bodies, the only place a dropped constraint's
   *  operands still live; the solved map has no render for it. */
  authoredConstraints?: readonly PartConstraint[]
  /** A tile's own right-click: the page opens its context menu with the picked
   *  constraint, so a projected tile can offer the freeze actions. */
  onSelectionContextMenu?: (selectionId: string, pos: [number, number]) => void
  /** The sketch's geometry has moved out from under the last cold solve: the
   *  drag preview, or the held preview while the post-drag solve is in flight.
   *  The dimensions' geometry and the tile set with its verdicts are the
   *  solve's, so the overlay hides together with the area fill instead of
   *  showing a mix of live and pre-drag positions. */
  geometryStale?: boolean
}

/** One red tile per dropped constraint: the glyph the constraint would have had,
 *  anchored where its surviving operand is. A constraint whose every operand is
 *  gone anchors at the sketch origin, the one place a tile can still be found. */
function droppedConstraintTiles(
  dropped: readonly DroppedSketchConstraint[],
  authored: readonly PartConstraint[] | undefined,
  sketch: Sketch,
): { id: string; at: [number, number]; url: string; title: string; highlightIds: string[] }[] {
  const tiles: { id: string; at: [number, number]; url: string; title: string; highlightIds: string[] }[] = []
  for (const entry of dropped) {
    const part = authored?.find(c => c.id === entry.id)
    if (!part) continue
    const render = computeConstraintRender(part, sketch)
    const at = ('at' in render && render.at ? render.at : [0, 0]) as [number, number]
    const renderKind = typeof render.kind === 'string' ? render.kind : ''
    const defKind = CONSTRAINT_BY_KIND.get(entry.kind)?.renderKind ?? ''
    const url = getIconUrl(renderKind) ?? getIconUrl(defKind) ?? getIconUrl('symbol_unknown')
    if (!url) continue
    // The same hover rule as a live tile or dimension label of this row, so a
    // dropped dimension lights the operands its label would have lit.
    const owner = 'entity' in render && typeof render.entity === 'string' ? render.entity : ''
    // A row with no operand left anchors at the origin and answers to whatever
    // sits there.
    const highlighted = constraintHighlightIds(render.kind === 'unknown' ? { at } : render, sketch, owner)
    tiles.push({
      id: entry.id,
      at,
      url,
      title: ignoredConstraintWarning(entry.id, entry.kind, entry.reason, { constraints: authored }),
      highlightIds: highlighted.filter(id => id !== ''),
    })
  }
  return tiles
}

interface SymbolTile {
  url: string
  title: string
  key: string
  highlightIds: string[]
  superfluous?: boolean
  culprit?: boolean
  atExtreme?: boolean
}

/** One red tile per projection that lost its source, at the first of its
 *  elements that is drawn; it joins the grid of the tiles already there. A face
 *  outline has no element of its own, so its tile sits on one member and lights
 *  them all. */
function brokenProjectionTiles(
  broken: readonly BrokenProjection[],
  sketch: Sketch,
): { at: [number, number]; tile: SymbolTile }[] {
  const url = getIconUrl(CONSTRAINT_BY_KIND.get('projection')?.renderKind ?? '')
  if (!url) return []
  return broken.flatMap(({ constraint, entityIds, message }) => {
    const anchor = entityIds.find(id => sketch[id] !== undefined)
    if (anchor === undefined) return []
    const render = computeConstraintRender({ ...constraint, target: projectionTargetRef(anchor) }, sketch)
    if (!('at' in render) || !render.at) return []
    return [{
      at: render.at as [number, number],
      tile: { key: constraint.id, url, title: message, highlightIds: entityIds, culprit: true },
    }]
  })
}

export function ConstraintOverlays({ constraints, sketch, extent, featureId, planeTransform, droppedConstraints, brokenProjections, authoredConstraints, onSelectionContextMenu, geometryStale = false }: ConstraintOverlaysProps) {
  const showConstraintTiles = useSketchUiStore(s => s.showConstraintTiles)
  const dimOffset = extent * 0.1
  // The authored rows name a constraint in the user's words ("x distance 2"),
  // which is what an at-extreme tile's sentence needs; the solved render block
  // only knows its glyph.
  const authoredById = new Map((authoredConstraints ?? []).map(c => [c.id, c]))
  // The naming helpers read a sketch's entity rows; this overlay holds the
  // solved sketch keyed by id, so the list is built once for the arc names. The
  // feature id is the sketch's, so a `vertex:<feature>:<entity>:<key>` operand
  // resolves here exactly as it does in the build warning.
  const naming = {
    id: featureId,
    entities: Object.entries(sketch).map(([id, entity]) => ({ id, kind: getEntityKind(entity) })),
  }

  const symbolElements: React.ReactNode[] = []
  const dimElements: React.ReactNode[] = []

  // One anchor per point, sketch-wide. Grouping the anchors by render entity
  // first put two constraints at the same vertex into two Html anchors at the
  // same world position: the upper tile hid the lower one, and the amber
  // outline of a redundant tile underneath showed through the see-through idle
  // tile above it. Every tile of a joint now shares one grid, in authored
  // order, so a redundant twin sits beside the driver it duplicates.
  const atGroups = new Map<string, { at: [number, number]; icons: SymbolTile[] }>()
  const pushTile = (at: [number, number], tile: SymbolTile): void => {
    const atKey = `${Math.round(at[0] * 1000)}_${Math.round(at[1] * 1000)}`
    const group = atGroups.get(atKey)
    if (group === undefined) atGroups.set(atKey, { at, icons: [tile] })
    else group.icons.push(tile)
  }

  for (const [cid, c] of Object.entries(constraints)) {
    // One gate for the whole solve-derived overlay. A dimension's extension
    // lines, arrows and arc are baked into its render block, so they would stay
    // at the pre-drag geometry while the preview moves. A symbol tile usually
    // anchors on a solved `at`; the no-`at` fallback derives its bounds from the
    // live display sketch, but the tile set and its verdicts are still the
    // solve's, so hiding the lot avoids a mixed live/frozen set mid-drag. A
    // dim_label drag does not move geometry and is not stale.
    if (geometryStale) continue
    const r = c.render as { kind: string; at?: [number, number]; point?: string; entities?: string[]; points?: string[]; [key: string]: unknown }
    // The render's entity supplies the fallback anchor and the owning vertex
    // highlight; it is not a grouping key.
    const eid = (r.entity as string | undefined) || 'default'
    const entity = sketch[eid] as Entity | undefined

    if (r.kind.startsWith('symbol_')) {
      const url = getIconUrl(r.kind)
      if (!url) continue
      let at: [number, number]
      if (r.at) at = r.at
      else if (entity) {
        const bounds = getEntityBounds(entity)
        at = [bounds.maxX, bounds.maxY]
      } else continue  // no position available

      // The tile's anchor may be the bounds fallback rather than the render's
      // own `at`, so the proximity rule reads the anchor actually drawn.
      const highlightIds = constraintHighlightIds({ ...r, at }, sketch, eid)
      // A group's whole members and point members are already split by the
      // render, so the counts cannot miscount an entity id containing `:`.
      // An at-extreme tile's title is the full sentence rather than a name
      // suffix: the tile is the only thing hovering that constraint can reach,
      // and the sentence is the one place the user is told what to change. It
      // names the dimension and the arc the way the sketch warning does; a row
      // with no authored record falls back to the tile name (which keeps any
      // redundant or conflicting suffix). The free-entity list is the sketch
      // warning's; the tile does not carry the per-entity status.
      const authored = authoredById.get(cid)
      // The authored `hold` is the durable fact: a solve that lands through a
      // channel which does not forward the per-constraint verdict still knows
      // the row was kept on purpose. `held` on the solve result is the same
      // answer from the kernel's own flag walk.
      const held = authored?.hold === true || c.held === true
      const tileName = constraintTileLabel(r.kind, {
        ...(held ? { held: true } : c.superfluous ? { superfluous: true } : {}),
        ...(c.culprit ? { culprit: true } : {}),
      }, r.entities?.length ?? 0, r.points?.length ?? 0)
      const extremeNoun = authored
        ? extremeDimensionNoun(authored.kind, typeof authored.value === 'number' ? authored.value : undefined)
        : tileName
      const title = c.at_extreme
        ? extremeDimensionWarning(extremeNoun, extremeDimensionArcName(authored, naming))
        : tileName
      pushTile(at, {
        url, title, key: cid, highlightIds,
        superfluous: held ? undefined : c.superfluous, culprit: c.culprit, atExtreme: c.at_extreme,
      })

    } else {
      // The solve verdicts ride the interaction block so the dimension label
      // can paint itself: culprit deep red, redundant dimmed amber, at-extreme
      // blue with the sentence as its tooltip.
      // `entityId` stays the pick and drag owner; the hover lights every
      // operand through the same rule the tiles use.
      const el = renderDimension(cid, r, dimOffset, {
        featureId, entityId: eid,
        highlightIds: constraintHighlightIds(r, sketch, eid),
        ...(c.superfluous && authoredById.get(cid)?.hold !== true && c.held !== true
          ? { redundant: true } : {}),
        ...(c.culprit ? { culprit: true } : {}),
        ...(c.driven ? { driven: true } : {}),
        ...(authoredById.get(cid)?.name !== undefined ? { name: authoredById.get(cid)!.name } : {}),
        ...(c.at_extreme ? {
          // The hook paints at-extreme over the redundant dim: a row that only
          // repeats the radius is a different, more specific finding.
          atExtreme: true,
          atExtremeTitle: extremeDimensionWarning(
            extremeDimensionNoun(r.dimKind as string | undefined, typeof r.value === 'number' ? r.value : undefined),
            extremeDimensionArcName(authoredById.get(cid), naming),
          ),
        } : {}),
      }, planeTransform)
      if (el) dimElements.push(el)
    }
  }

  // `culprit` makes it an error marker the symbol toggle does not hide: it is
  // the only place the canvas says why the geometry is red.
  if (!geometryStale) {
    for (const { at, tile } of brokenProjectionTiles(brokenProjections ?? [], sketch)) pushTile(at, tile)
  }

  // A joint answers to the union of its tiles' highlight ids and the entities at
  // its anchor. The reveal hook turns the canvas hover into per-joint clocks.
  const joints: TileRevealJoint[] = []
  for (const [atKey, { at, icons }] of atGroups) {
    const source = jointSourceIds(
      icons.flatMap(icon => icon.highlightIds),
      findEntitiesAtPoint(sketch, at),
      id => sketch[id] !== undefined,
    )
    joints.push({ key: atKey, entityIds: source.entityIds, vertexIds: source.vertexIds, at })
  }

  // What a selection holds on screen without a hover: the joint of a selected
  // constraint (a clicked tile selects itself before its context menu opens, so
  // the menu's joint rides this too), and the joints of selected sketch
  // entities. The latter is the touch path: a tap has no hover, and the
  // geometry stays selected while its tiles are read.
  const normalSelection = useSketchEditorStore(s => s.normalSelection)
  const selectedConstraints = useMemo(() => selectedConstraintKeys(featureId, normalSelection), [featureId, normalSelection])
  const selectedGeometry = useMemo(() => selectionSources(featureId, normalSelection), [featureId, normalSelection])
  const jointByKey = new Map(joints.map(joint => [joint.key, joint]))
  // The toggle off hides ordinary tiles even while selected, so a held set only
  // exists while the ordinary tiles are allowed at all.
  const keptJoints = new Set<string>()
  if (!geometryStale && showConstraintTiles) {
    for (const [atKey, { icons }] of atGroups) {
      if (icons.some(icon => selectedConstraints.has(icon.key))
        || jointHasSource(jointByKey.get(atKey)!, selectedGeometry)) keptJoints.add(atKey)
    }
  }
  const { visible, tileEnter, tileLeave } = useTileReveal(featureId, joints, keptJoints, !geometryStale)

  // A joint's tiles form an explicit grid, three per row and further rows
  // below, so a busy vertex shows every constraint instead of stacking them.
  // A hidden joint is not mounted: an invisible tile would keep catching clicks
  // over the geometry it belongs to.
  for (const [atKey, { at, icons }] of atGroups) {
    const exempt = icons.some(icon => icon.culprit || icon.atExtreme || icon.superfluous)
    if (!exempt) {
      // The toggle off still hides every ordinary tile, hovered or selected;
      // exempt tiles are findings and stay.
      if (!showConstraintTiles || !visible.has(atKey)) continue
    }
    const cols = Math.min(icons.length, ICON_COLS)
    symbolElements.push(
      <OverlayHtml key={`icons-${atKey}`} position={[at[0], at[1], LABEL_Z_OFFSET]} style={{ pointerEvents: 'none' }}>
        <div style={{ marginLeft: 20, marginTop: -8, display: 'grid', gridTemplateColumns: `repeat(${cols}, ${ICON_SIZE}px)`, width: cols * ICON_SIZE + (cols - 1) * 2, gap: 2 }}>
          {icons.map(({ url, title, key, highlightIds, superfluous, culprit, atExtreme }) => (
            <ConstraintTile key={key} url={url} title={title} id={key} featureId={featureId} highlightIds={highlightIds} superfluous={superfluous} culprit={culprit} atExtreme={atExtreme} onTileEnter={() => tileEnter(atKey)} onTileLeave={() => tileLeave(atKey)} onContextMenu={onSelectionContextMenu ? pos => onSelectionContextMenu(`constraint:${featureId}:${key}`, pos) : undefined} />
          ))}
        </div>
      </OverlayHtml>
    )
  }

  // A dropped constraint is an error marker, not decoration: it keeps its red
  // tile even when the user hides the ordinary symbols, because hiding it would
  // leave only the tree's warning text to find a row that cannot be deleted from
  // the canvas. It still goes away while the geometry is stale: its anchor is
  // recomputed by computeConstraintRender against the live display sketch, but
  // the dropped list is the last solve's verdict, so it belongs to the same
  // solve-derived overlay set rather than sitting alone while every other tile
  // and dimension is hidden.
  const droppedElements: React.ReactNode[] = []
  if (!geometryStale) {
    for (const tile of droppedConstraintTiles(droppedConstraints ?? [], authoredConstraints, sketch)) {
      droppedElements.push(
        <OverlayHtml key={`dropped-${tile.id}`} position={[tile.at[0], tile.at[1], LABEL_Z_OFFSET]} style={{ pointerEvents: 'none' }}>
          <div style={{ marginLeft: 20, marginTop: -8, display: 'flex' }}>
            <ConstraintTile
              url={tile.url}
              title={tile.title}
              id={tile.id}
              featureId={featureId}
              highlightIds={tile.highlightIds}
              culprit
            />
          </div>
        </OverlayHtml>
      )
    }
  }

  return <>{[...symbolElements, ...dimElements, ...droppedElements]}</>
}
