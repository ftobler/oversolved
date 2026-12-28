// An angle dimension without stored rays reads whichever wedge its text is in.
// Once the user has settled on a value, its rays are stored and the text can
// go anywhere. Only the engine sees the projection that names them.

import type { DrawingSession } from './session'

/** Stores, inside the open preview, the wedge angle dimension `id` measures
 *  now. Anything that is not a measured angle is left as it is. */
export function holdAngle(session: DrawingSession, id: string): void {
  const value = session.handle.angleRays(id)
  if (value === null) return
  session.preview({ type: 'set_dimension_field', target: `@${id}`, field: 'rays', value })
}
