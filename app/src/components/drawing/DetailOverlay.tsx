/** The circle of a detail that is not in the document yet, drawn as thin as the
 *  engine will draw it. It takes no pointer event. */
export function DetailCircleOverlay({ circle, paperHeight }: {
  circle: { at: [number, number]; radius: number }
  paperHeight: number
}) {
  return (
    <circle
      className="drawing-detail-circle"
      cx={circle.at[0]}
      cy={paperHeight - circle.at[1]}
      r={circle.radius}
      fill="none"
      strokeWidth={0.25}
      pointerEvents="none"
    />
  )
}

/**
 * The grab points in the middle of the selected details' circles. They exist
 * only while their detail is selected, so they never cover the part otherwise.
 * The painted dot always moves the circle; the reach around it gives way to the
 * detail's label where that lies over it, see `pointerPick` in the canvas.
 */
export function DetailMiddles({ middles, paperHeight, markRadius }: {
  middles: ReadonlyArray<{ id: string; at: [number, number]; radius: number }>
  paperHeight: number
  // The radius of the painted dot, in sheet millimetres at the current zoom.
  markRadius: number
}) {
  return middles.map(({ id, at, radius }) => (
    <g
      key={id}
      className="drawing-detail-middle"
      data-pick={`dc:${id}`}
      transform={`translate(${at[0]} ${paperHeight - at[1]})`}
    >
      {/* A wide reach, but never as far as the line that resizes. */}
      <circle r={Math.min(markRadius * 2.5, radius / 2)} fill="transparent" pointerEvents="all" />
      <circle className="drawing-detail-middle-dot" r={Math.min(markRadius, radius / 4)} pointerEvents="all" />
    </g>
  ))
}
