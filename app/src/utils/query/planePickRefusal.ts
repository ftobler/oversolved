// The plane pick rule, shared by every field that takes a plane: the sketch's
// own plane, a mirror plane and a split plane. A pick field runs it before the
// value reaches the document, so an edge, vertex, part or sketch entity never
// becomes a plane and the field stays armed for a usable pick.

/** Why a pick cannot be a plane, or null when it can be. A builtin or datum
 *  plane id, or a flat-face query, passes; the kernel names a datum ref that
 *  turns out not to be a plane. */
export function planePickRefusal(id: string): string | null {
  if (id.startsWith('?')) {
    return id.endsWith(':flatface') ? null : 'pick a plane or a flat face, not an edge, vertex or curved face'
  }
  if (id.startsWith('@body_')) return 'pick a plane or a flat face, not a part'
  // A bare @ id is a builtin plane, a datum plane or a feature ref; the kernel
  // names the ones that are not planes, so the chip lets them through.
  if (id.startsWith('@') && !id.includes('/')) return null
  if (id.startsWith('@')) return 'pick a plane or a flat face, not a sketch entity'
  return 'pick a plane or a flat face'
}
