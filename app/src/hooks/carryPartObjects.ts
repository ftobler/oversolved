// Keeps a body object across a solve when its render mesh is unchanged.
//
// The Worker's mesh reuse (kernel/builderMeshReuse.ts) leaves an untouched
// body's mesh object in the build state and stamps each freshly tessellated body
// with a new `mesh_rev` (kernel/meshRev.ts). The wire cannot carry object
// identity, but it can carry that token, so the main thread recovers identity
// here: a body whose token equals the one under the same key in a world it
// already renders is the same mesh, and keeping the previous O object is what
// makes Part3D's geometry, face/edge/vertex registration and hint-index memos
// (all keyed on `mesh`/`edges`) hit instead of rebuilding every buffer.
//
// Pure and read-only: a carried object must be treated as immutable, which it
// already is (nothing on the main thread writes a body after a solve).

/** The one field the carry reads. Structural so a test or a wire shape can
 *  carry bodies without a full `PartResult`. */
export interface MeshRevvedPart {
  mesh_rev?: string
}

/**
 * `incoming` with every body the previous worlds prove unchanged replaced by
 * its previous object. `previous` is the world(s) the viewport is currently
 * showing: the final parts and, during a feature edit, the pick parts too (the
 * Worker may hand the same mesh object to both). A body with no `mesh_rev` is
 * never carried, and a token only matches under the same part key: the rev
 * names one body's mesh, not a global generation.
 */
export function carryPartObjects<T extends MeshRevvedPart>(
  incoming: Record<string, T>,
  previous: ReadonlyArray<Record<string, T> | undefined>,
): Record<string, T> {
  let carried: Record<string, T> | null = null
  for (const [partId, next] of Object.entries(incoming)) {
    const rev = next.mesh_rev
    if (rev === undefined) continue
    const prior = previous.find(world => world?.[partId]?.mesh_rev === rev)?.[partId]
    if (prior === undefined) continue
    // Copy on the first carry only, so a solve that changed every body hands
    // `setWorld` the wire's own record unchanged.
    carried ??= { ...incoming }
    carried[partId] = prior
  }
  return carried ?? incoming
}

/**
 * True when `incoming` cannot be proven the same meshes as `previous`: a body
 * was added or removed, a token moved, or a body carries no token at all. The
 * solve seam uses this to decide whether per-primitive pick claims and hover
 * are still valid; a solve whose meshes are unchanged (a visibility or view
 * toggle's clean build) keeps the user's picks instead of clearing them.
 */
export function meshSetChanged(
  incoming: Record<string, MeshRevvedPart>,
  previous: Record<string, MeshRevvedPart> | undefined,
): boolean {
  const prev = previous ?? {}
  const keys = Object.keys(incoming)
  if (keys.length !== Object.keys(prev).length) return true
  return keys.some((key) => {
    const rev = incoming[key]?.mesh_rev
    return rev === undefined || prev[key]?.mesh_rev !== rev
  })
}
