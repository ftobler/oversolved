import type { DrawingSectionOverlay } from '@/drawing/sectionPlacement'

/**
 * What a section or local cut gesture shows over the sheet: the dashed cross
 * under the pointer, the cut line or border as it will be drawn, the points it
 * holds on to and the frame of the new view. None of it takes a pointer event.
 */
export function SectionOverlay({ overlay, paperHeight, markRadius }: {
  overlay: DrawingSectionOverlay
  paperHeight: number
  // The radius of the anchor dot, in sheet millimetres at the current zoom.
  markRadius: number
}) {
  const { cross = [], lineSvg, marks = [], frame } = overlay
  return (
    <g className={`drawing-section-overlay${overlay.tone ? ` ${overlay.tone}` : ''}`} pointerEvents="none">
      {lineSvg !== undefined && (
        <g
          className={`drawing-section-line${overlay.replaces !== undefined ? ' dragged' : ''}`}
          dangerouslySetInnerHTML={{ __html: lineSvg }}
        />
      )}
      <g transform={`translate(0 ${paperHeight}) scale(1 -1)`}>
        {cross.map(([a, b], index) => (
          <line
            key={index}
            className="drawing-section-cross"
            x1={a[0]}
            y1={a[1]}
            x2={b[0]}
            y2={b[1]}
            strokeWidth={1}
            strokeDasharray="6 4"
            vectorEffect="non-scaling-stroke"
          />
        ))}
        {frame !== undefined && (
          <rect
            className="drawing-section-frame"
            x={frame.at[0] - frame.size[0] / 2}
            y={frame.at[1] - frame.size[1] / 2}
            width={frame.size[0]}
            height={frame.size[1]}
            fill="none"
            strokeWidth={1}
            strokeDasharray="6 4"
            vectorEffect="non-scaling-stroke"
          />
        )}
        {marks.map((at, index) => (
          <circle key={index} className="drawing-anchor-dot" cx={at[0]} cy={at[1]} r={markRadius} />
        ))}
      </g>
    </g>
  )
}
