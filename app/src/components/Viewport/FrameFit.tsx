import { useFrame } from '@react-three/fiber'

interface FrameFitProps {
  // Runs at the start of every frame, before R3F draws it.
  onFrame: () => void
}

/**
 * The slot for camera work that has to land between a scene change and the
 * frame that first shows it.
 *
 * The load-time zoom-to-fit lives on this hook rather than in an effect: when
 * the solved geometry is committed, R3F draws the new scene on the next frame,
 * and a passive effect runs in a task that is not ordered against that draw, so
 * the first frame with the part could paint with the old camera. R3F runs every
 * `useFrame` subscriber before it renders (priority 0 before a manual draw such
 * as MsaaRender's), which is the ordering the fit needs.
 */
export default function FrameFit({ onFrame }: FrameFitProps) {
  useFrame(() => { onFrame() })
  return null
}
