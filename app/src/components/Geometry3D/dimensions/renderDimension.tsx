import type { ReactNode } from 'react'
import type { PlaneTransform } from '@/types/cad'
import { dimensionPromptLabel } from '@/registry/constraintRegistry'
import type { DimInteraction } from './useDimInteraction'
import { LinearDimension } from './Linear'
import { RadiusDimension, DiameterDimension } from './Radial'
import { AngleDimension } from './Angle'

/** The owning feature/entity for a dimension's drag interaction. When omitted
 *  the dimension renders read-only (no pointer handlers). The verdict fields
 *  ride along so the label can carry the solve's markings; `atExtremeTitle` is
 *  the sentence the label shows while hovered. */
export type DimInteractionBase = Pick<
  DimInteraction,
  'featureId' | 'entityId' | 'highlightIds' | 'redundant' | 'culprit' | 'atExtreme' | 'atExtremeTitle' | 'driven' | 'name'
>

function interactionFor(base: DimInteractionBase | undefined, cid: string, promptLabel: string): DimInteraction | undefined {
  return base ? { ...base, constraintId: cid, promptLabel } : undefined
}

/** Render the dimension element for a constraint render block, or null when the
 *  block is not a (renderable) dimension. Shared by the editable and read-only
 *  constraint overlays. */
export function renderDimension(
  cid: string,
  r: { kind: string; [key: string]: unknown },
  dimOffset: number,
  base?: DimInteractionBase,
  planeTransform?: PlaneTransform,
): ReactNode | null {
  switch (r.kind) {
    case 'dim_linear': {
      const dim = r as { kind: string; dimKind?: string; p1: [number, number]; p2: [number, number]; normal: [number, number]; value: number; pos?: [number, number] }
      // A linear-style diameter edits with the diameter's words. Its measured
      // points sit on the circle's axis, so a row with no `pos` (a script add)
      // takes the default offset from the circle's edge, not from its middle.
      const isDiameter = dim.dimKind === 'diameter'
      const prompt = dimensionPromptLabel(isDiameter ? 'dim_diameter' : 'dim_linear')
      const offset = isDiameter
        ? dimOffset + Math.hypot(dim.p2[0] - dim.p1[0], dim.p2[1] - dim.p1[1]) / 2
        : dimOffset
      return <LinearDimension key={cid} cid={cid} dim={dim} dimOffset={offset} interaction={interactionFor(base, cid, prompt)} planeTransform={planeTransform} />
    }
    case 'dim_radius': {
      const dim = r as { kind: string; p1: [number, number]; p2: [number, number]; value: number; pos?: [number, number] }
      return <RadiusDimension key={cid} cid={cid} dim={dim} interaction={interactionFor(base, cid, dimensionPromptLabel('dim_radius'))} planeTransform={planeTransform} />
    }
    case 'dim_diameter': {
      const dim = r as { kind: string; p1: [number, number]; p2: [number, number]; value: number; pos?: [number, number] }
      return <DiameterDimension key={cid} cid={cid} dim={dim} interaction={interactionFor(base, cid, dimensionPromptLabel('dim_diameter'))} planeTransform={planeTransform} />
    }
    case 'dim_angle': {
      const dim = r as { kind: string; p1: [number, number]; p2: [number, number]; p3: [number, number]; p4: [number, number]; value: number; pos?: [number, number]; supplement?: true }
      if (!dim.p3 || !dim.p4) return null
      return <AngleDimension key={cid} cid={cid} dim={dim} interaction={interactionFor(base, cid, dimensionPromptLabel('dim_angle'))} planeTransform={planeTransform} />
    }
    default:
      return null
  }
}
