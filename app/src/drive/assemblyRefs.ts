// Drive-side mate references: an agent picks geometry on a PART (the same
// opaque queries `select` returns), while a mate stores only the durable
// `{part, anchor, anchor_descriptor}` pair. This module is the one translation
// between the two (D4).
//
// Queries are compared, never parsed: the selector/query grammar belongs to the
// kernel's query engine, so an exact-equality miss is refused with advice to
// re-run `select` rather than guessed at here. A selector is validated by the
// same grammar the part-side `select` tool uses, then compared; it is an
// authoring aid and is never stored.

import type { AssemblyDoc, PartResult, MateAnchorDescriptor, MateRef } from '@/types/cad'
import type { Anchor, PartMesh, PartBundle } from '@/kernel/partBundle'
import { PART_FRAME_ANCHORS, partFrameAnchorId } from '@/kernel/partBundle'
import { selectByPredicate, SelectorError, validateSelector, type Selector } from '@/kernel/select'
import { ASSEMBLY_BUILTIN_ANCHORS, ASSEMBLY_HANDLE } from '@/utils/assemblyBuiltins'
import { findInstance } from '@/utils/assemblyMutations'

/** A mate ref as an agent authors it: a part pick, an anchor id, or the frame.
 *  The selector is raw JSON: it is validated where it is resolved, exactly like
 *  the `select` tool's argument, so the sugar and refusals cannot drift. */
export type DriveMateRef = DrivePick & { part: string; leaf?: string; axis_from?: DriveAxisFrom }

/** One entity on a part, by any of the three authoring forms. */
type DrivePick = { query: string } | { selector: unknown } | { anchor: string }

/** The entity whose axis an axis-reading mate borrows: a pick on the ref's own
 *  part and leaf. `part` may repeat the ref's; another part is refused at the
 *  shape check. The drive never infers one: an agent names it. */
export type DriveAxisFrom = DrivePick & { part?: string }

/** The leaf part index and its path relative to the sub-assembly instance. */
export interface LeafAnchorIndex {
  index: PartAnchorIndex
  docId: string
  path: string
}

/** What a ref resolve needs to reach a sub-assembly: whether an instance is an
 *  assembly, its leaf paths, and the leaf part's own index. */
export interface DriveRefContext {
  isAssembly(handle: string): boolean
  leafPaths(handle: string): readonly string[]
  leafIndex(handle: string, leaf: string): LeafAnchorIndex | Error
}

/**
 * Everything a ref resolve needs about one part instance, built once per memo
 * entry beside the bundle. `byQuery` carries an entry for every query the build
 * emitted, with an empty list for an entity that offers no matable anchor.
 */
export interface PartAnchorIndex {
  anchors: Record<string, Anchor>
  byQuery: Map<string, string[]>
  parts: Record<string, PartResult>
}

export type ResolvedDriveRef =
  | { ok: true; ref: MateRef }
  | { ok: false; code: 'unknown-target' | 'unresolved-ref' | 'invalid-ref'; message: string }

/** The failure half: the classification a caller forwards into its own error. */
export type DriveRefFailure = Extract<ResolvedDriveRef, { ok: false }>

const BUILTIN_NAMES = Object.keys(ASSEMBLY_BUILTIN_ANCHORS)

/** The four frame names every part offers as a mate ref (PART_FRAME_ANCHORS). */
const PART_FRAME_NAMES = Object.keys(PART_FRAME_ANCHORS)

function anchorDescriptor(anchor: Anchor): MateAnchorDescriptor {
  return {
    geom_hash: anchor.geom_hash,
    kind: anchor.kind,
    created_by: anchor.created_by,
    point: anchor.point,
  }
}

// One body's positional join: entity slot i belongs to query i, and the loop is
// bounded by the ENTITY array (never the query array) so a short query array
// cannot drop the tail entities out of the index. An entity with no anchor keeps
// its empty list, which is the "no matable anchor" answer, not a missing query.
function indexPart(
  mesh: PartMesh,
  result: PartResult | undefined,
  byQuery: Map<string, string[]>,
): void {
  const join = (
    slots: string[][] | undefined,
    queries: readonly string[] | undefined,
  ): void => {
    if (!slots) return
    for (let i = 0; i < slots.length; i++) {
      const query = queries?.[i]
      if (query === undefined || query === '') continue
      byQuery.set(query, slots[i])
    }
  }
  join(mesh.entityAnchors?.faces, result?.mesh?.face_queries)
  join(mesh.entityAnchors?.edges, result?.edge_queries)
  join(mesh.entityAnchors?.vertices, result?.vertex_queries)
}

/**
 * Build the ref index for one bundle build. `bodies` is the same response the
 * bundle was built from, and its iteration order is the bundle's body order
 * (toPartBundle walks Object.values), so the positional join stays aligned.
 */
export function buildPartAnchorIndex(
  bundle: PartBundle,
  parts: Record<string, PartResult>,
): PartAnchorIndex {
  const byQuery = new Map<string, string[]>()
  const partResults = Object.values(parts)
  for (let i = 0; i < bundle.bodies.length; i++) {
    indexPart(bundle.bodies[i], partResults[i], byQuery)
  }
  return { anchors: bundle.anchors, byQuery, parts }
}

function builtinRef(ref: DriveMateRef): ResolvedDriveRef {
  if ('query' in ref || 'selector' in ref) {
    return {
      ok: false,
      code: 'unresolved-ref',
      message: `the assembly frame has only its four built-ins: ${BUILTIN_NAMES.join(', ')}; `
        + 'name one with {part: "__assembly", anchor: <name>}',
    }
  }
  if (!BUILTIN_NAMES.includes(ref.anchor)) {
    return {
      ok: false,
      code: 'unknown-target',
      message: `the assembly frame has no anchor "${ref.anchor}"; use one of ${BUILTIN_NAMES.join(', ')}`,
    }
  }
  return { ok: true, ref: { part: ASSEMBLY_HANDLE, anchor: ref.anchor } }
}

function anchorRef(part: string, id: string, anchor: Anchor): ResolvedDriveRef {
  return { ok: true, ref: { part, anchor: id, anchor_descriptor: anchorDescriptor(anchor) } }
}

function queryRef(
  part: string,
  query: string,
  index: PartAnchorIndex,
  docId: string,
  prefix = '',
): ResolvedDriveRef {
  const ids = index.byQuery.get(query)
  if (ids === undefined) {
    return {
      ok: false,
      code: 'unresolved-ref',
      message: `query not found in part "${docId}"; run select on that part's docHash and pass a query it returned`,
    }
  }
  if (ids.length === 0) {
    return {
      ok: false,
      code: 'unresolved-ref',
      message: 'the entity has no matable anchor (freeform faces and ellipse/spline edges have none)',
    }
  }
  if (ids.length > 1) {
    // One anchor per entity by construction (toPartBundle mints one per
    // element); more than one means the index is corrupt, so fail loud.
    throw new Error(`ref index maps one query to ${ids.length} anchors: ${query}`)
  }
  const anchor = index.anchors[ids[0]]
  if (!anchor) {
    return { ok: false, code: 'unresolved-ref', message: `query "${query}" names anchor ${ids[0]}, which the bundle does not carry` }
  }
  const stored = prefix === '' ? ids[0] : `${prefix}/${ids[0]}`
  return { ok: true, ref: { part, anchor: stored, anchor_descriptor: anchorDescriptor(anchor) } }
}

/** Every query a selector names in one part's build. Structural validation
 *  comes first: the engine only understands vectors, so the letter axis sugar
 *  must be expanded here, and a typo must read as a bad ref rather than as a
 *  candidate set that happened to project to NaN. */
export function selectorMatches(
  rawSelector: unknown,
  index: PartAnchorIndex,
): { ok: true; queries: string[] } | DriveRefFailure {
  let selector: Selector
  try {
    selector = validateSelector(rawSelector)
  } catch (e) {
    if (!(e instanceof SelectorError)) throw e
    return { ok: false, code: 'invalid-ref', message: e.message }
  }
  try {
    return { ok: true, queries: selectByPredicate(selector, index.parts).queries }
  } catch (e) {
    // The select engine owns the nearest-miss wording; pass it through.
    return { ok: false, code: 'unresolved-ref', message: e instanceof Error ? e.message : String(e) }
  }
}

function selectorQuery(ref: { selector: unknown }, index: PartAnchorIndex): { ok: true; query: string } | ResolvedDriveRef {
  const matched = selectorMatches(ref.selector, index)
  if (!matched.ok) return matched
  const { queries } = matched
  if (queries.length !== 1) {
    const shown = queries.slice(0, 4).map(query => `"${query}"`).join(', ')
    return {
      ok: false,
      code: 'unresolved-ref',
      message: `selector matched ${queries.length} entities; make it name exactly one`
        + (shown === '' ? '' : ` (first matches: ${shown})`),
    }
  }
  return { ok: true, query: queries[0] }
}

function resolveOnIndex(
  ref: DriveMateRef,
  index: PartAnchorIndex,
  docId: string,
  prefix: string,
  assembly: boolean,
): ResolvedDriveRef {
  if ('selector' in ref) {
    const selected = selectorQuery(ref, index)
    if (!('query' in selected)) return selected
    return queryRef(ref.part, selected.query, index, docId, prefix)
  }
  if ('query' in ref) return queryRef(ref.part, ref.query, index, docId, prefix)
  const frame = PART_FRAME_ANCHORS[ref.anchor]
  if (frame !== undefined) {
    const id = partFrameAnchorId(ref.anchor)!
    const anchor = index.anchors[id] ?? frame
    return anchorRef(ref.part, prefix === '' ? id : `${prefix}/${id}`, anchor)
  }
  const anchor = index.anchors[ref.anchor]
  if (!anchor) {
    return {
      ok: false,
      code: 'unresolved-ref',
      message: assembly
        ? `assembly "${docId}" has no anchor "${ref.anchor}"; use a frame anchor `
          + `(${PART_FRAME_NAMES.join(', ')}), a path-prefixed leaf anchor <leaf>/<anchor>, or pass leaf with a query or selector`
        : `part "${docId}" has no anchor "${ref.anchor}"; name one of the part frame anchors `
          + `(${PART_FRAME_NAMES.join(', ')}), use a query from select, or pass an anchor id the bundle reports`,
    }
  }
  return anchorRef(ref.part, prefix === '' ? ref.anchor : `${prefix}/${ref.anchor}`, anchor)
}

/**
 * Resolve one authored ref against the document and the part's build index.
 * `indexFor` returns the index for an instance handle, or the build error that
 * made it unavailable. A ref into a sub-assembly either names a composite
 * anchor (path-prefixed or a frame anchor), or names a `leaf` and resolves on
 * that leaf part's own index with the anchor id prefixed by the leaf path.
 */
export function resolveDriveRef(
  ref: DriveMateRef,
  doc: AssemblyDoc,
  indexFor: (handle: string) => PartAnchorIndex | Error,
  context?: DriveRefContext,
): ResolvedDriveRef {
  const { axis_from: axisFrom, ...pick } = ref
  const resolved = resolvePick(pick as DriveMateRef, doc, indexFor, context)
  if (!resolved.ok || axisFrom === undefined) return resolved
  if (ref.part === ASSEMBLY_HANDLE) {
    return {
      ok: false,
      code: 'invalid-ref',
      message: 'the assembly frame anchors author their own axes; axis_from applies to a part pick',
    }
  }
  // The source resolves exactly like the ref itself, on the same part and leaf,
  // so its stored id carries the same leaf prefix and descriptor.
  const { part: _samePart, ...sourcePick } = axisFrom
  const source = resolvePick(
    { ...sourcePick, part: ref.part, ...(ref.leaf !== undefined && { leaf: ref.leaf }) } as DriveMateRef,
    doc, indexFor, context,
  )
  if (!source.ok) return { ...source, message: `axis_from: ${source.message}` }
  return {
    ok: true,
    ref: {
      ...resolved.ref,
      axis_anchor: source.ref.anchor,
      ...(source.ref.anchor_descriptor && { axis_descriptor: source.ref.anchor_descriptor }),
    },
  }
}

function resolvePick(
  ref: DriveMateRef,
  doc: AssemblyDoc,
  indexFor: (handle: string) => PartAnchorIndex | Error,
  context?: DriveRefContext,
): ResolvedDriveRef {
  if (ref.part === ASSEMBLY_HANDLE) return builtinRef(ref)
  const instance = findInstance(doc, ref.part)
  if (!instance) {
    const handles = (doc.features ?? [])
      .filter(f => f.kind === 'part_instance' && f.instance)
      .map(f => f.instance!.handle)
    return {
      ok: false,
      code: 'unknown-target',
      message: `part "${ref.part}" is not an instance of this assembly; instances: ${handles.join(', ') || 'none'}`,
    }
  }
  const assembly = context?.isAssembly(ref.part) === true
  if (ref.leaf !== undefined) {
    if (!assembly || context === undefined) {
      return {
        ok: false,
        code: 'unknown-target',
        message: `part "${ref.part}" is not an assembly; leaf applies to a sub-assembly instance`,
      }
    }
    const paths = context.leafPaths(ref.part)
    if (!paths.includes(ref.leaf)) {
      return {
        ok: false,
        code: 'unknown-target',
        message: `leaf "${ref.leaf}" is not a leaf of assembly "${instance.doc_id}"; leaves: ${paths.join(', ') || 'none'}`,
      }
    }
    const leaf = context.leafIndex(ref.part, ref.leaf)
    if (leaf instanceof Error) {
      return { ok: false, code: 'unresolved-ref', message: `could not resolve leaf "${ref.leaf}" of "${instance.doc_id}": ${leaf.message}` }
    }
    return resolveOnIndex(ref, leaf.index, leaf.docId, leaf.path, false)
  }
  if (assembly && ('query' in ref || 'selector' in ref)) {
    const paths = context?.leafPaths(ref.part) ?? []
    return {
      ok: false,
      code: 'unresolved-ref',
      message: `part "${instance.doc_id}" is an assembly; name one of its leaves with leaf: "<leaf path>" `
        + `(leaves: ${paths.join(', ') || 'none'}) or use a path-prefixed anchor id`,
    }
  }
  const index = indexFor(ref.part)
  if (index instanceof Error) {
    return { ok: false, code: 'unresolved-ref', message: `could not build part "${instance.doc_id}": ${index.message}` }
  }
  return resolveOnIndex(ref, index, instance.doc_id, '', assembly)
}
