// The colour a selection mark is drawn with, so the screen shows its token as
// authored. Selection marks (pick edges and overlays, selected sketch lines and
// points, preview wires) carry the colour the output transform maps onto the
// token; shaded face tints and every other material stay tone mapped, since
// lighting sets their brightness anyway (RECONCILE, 2026-12-05). The reason
// this is a colour and not a material's `toneMapped={false}` is in
// viewportColor.ts, beside the inverse it runs.
import * as THREE from 'three'
import { useMemo } from 'react'
import { hexSrgb, linearForOutput } from '@/components/Viewport/viewportColor'
import { useViewOptionsStore } from '@/stores/viewOptionsStore'

/** The linear colour that presents as `hex` at `exposure`. */
export function markColor(hex: string, exposure = 1): THREE.Color {
  const [r, g, b] = linearForOutput(hexSrgb(hex), exposure)
  return new THREE.Color().setRGB(r, g, b, THREE.LinearSRGBColorSpace)
}

/**
 * `markColor` at the scene's live exposure. The Brightness row scales every
 * tone-mapped material, the mark's input included, so the mark is re-derived
 * on a slider move to stay on its token. One instance per hex and exposure, so
 * R3F sees a stable prop between renders.
 */
export function useMarkColor(hex: string): THREE.Color {
  const exposure = useViewOptionsStore(s => s.brightness)
  return useMemo(() => markColor(hex, exposure), [hex, exposure])
}
