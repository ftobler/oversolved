import { EMPTY_ID, rgbToId } from './idEncoding'
import type { IdRegistry, IdRecord } from './IdRegistry'
import { SKETCH_VERTEX_LAYER_NAME } from './layerNames'
import { sketchFeatureIdOfKey } from './sketchPick'

export interface CollectedEntity {
  layer: string
  entityKey: string
}

export interface CollectedMark extends CollectedEntity {
  id: number
}

function collectMarks(
  pixels: Uint8Array,
  width: number,
  height: number,
  registry: IdRegistry,
): CollectedMark[] {
  const decoded = new Set<number>()  // pixel ids already looked up, skip re-decode
  const emitted = new Set<string>()  // (layer, entityKey) pairs already in `out`
  const out: CollectedMark[] = []
  const pairKey = (layer: string, entityKey: string) => `${layer}\0${entityKey}`

  const take = (id: number, rec: CollectedEntity): void => {
    const pk = pairKey(rec.layer, rec.entityKey)
    if (emitted.has(pk)) return
    emitted.add(pk)
    out.push({ layer: rec.layer, entityKey: rec.entityKey, id })
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      if (pixels[i + 3] === 0) continue
      const id = rgbToId(pixels[i], pixels[i + 1], pixels[i + 2])
      if (id === EMPTY_ID) continue
      if (decoded.has(id)) continue
      decoded.add(id)
      const rec: IdRecord | undefined = registry.lookup(id)
      if (!rec) continue
      take(id, rec)
      // A mark that lost its pixel to a co-located one owns no pixel anywhere,
      // so a box would never see it by scanning. It is inside the box just the
      // same -- the mark that covered it is -- and the cursor resolver already
      // hands both back, so the two selection routes agree.
      for (const other of registry.coincidentMarkIds(id)) {
        if (other === id || decoded.has(other)) continue
        decoded.add(other)
        const co = registry.lookup(other)
        if (co) take(other, co)
      }
    }
  }

  return out
}

/**
 * Walk a rectangular pixel buffer and collect every unique (layer, entityKey)
 * pair. Pixels with alpha=0 or EMPTY_ID are skipped. Unknown IDs are ignored.
 * Two distinct ids that decode to the same pair (a query collision when no UUID
 * backs the face) collapse to a single entry.
 *
 * `pixels` is a row-major RGBA Uint8Array (4 bytes per pixel). `width` / `height`
 * are the dimensions of the rectangle.
 *
 * Every pixel of that rectangle counts, unlike the cursor resolver, which keeps
 * only the disc inscribed in its window. The two are different affordances and
 * the difference is deliberate: a resolve is an aim at one point, so its reach
 * has to be the same in every direction, while a band is a region the user drew
 * and its corners are as much a part of it as its middle.
 */
export function collectEntitiesFromPixels(
  pixels: Uint8Array,
  width: number,
  height: number,
  registry: IdRegistry,
): CollectedEntity[] {
  return collectMarks(pixels, width, height, registry)
    .map(({ layer, entityKey }) => ({ layer, entityKey }))
}

/** The collected entries with the registry mark id kept, for callers that need
 *  to canonicalize co-located sketch point marks. */
export function collectEntityMarksFromPixels(
  pixels: Uint8Array,
  width: number,
  height: number,
  registry: IdRegistry,
): CollectedMark[] {
  return collectMarks(pixels, width, height, registry)
}

/**
 * Collapse sketch vertex marks that share a coordinate in the same sketch to
 * their group anchor, leaving every other layer's entries untouched. A band
 * over one corner must hand normalSelection one sketch point, not two aliases,
 * or a constraint sees two operands where the user sees one.
 */
export function canonicalizeBandMarks(
  marks: readonly CollectedMark[],
  registry: IdRegistry,
): CollectedEntity[] {
  const out: CollectedEntity[] = []
  const emitted = new Set<string>()
  for (const mark of marks) {
    if (mark.layer !== SKETCH_VERTEX_LAYER_NAME) {
      const pk = `${mark.layer}\0${mark.entityKey}`
      if (emitted.has(pk)) continue
      emitted.add(pk)
      out.push({ layer: mark.layer, entityKey: mark.entityKey })
      continue
    }
    const rec = registry.lookup(mark.id)
    if (!rec) continue
    const featureId = sketchFeatureIdOfKey(rec.entityKey)
    let canonicalKey = rec.entityKey
    for (const id of registry.coincidentMarkIds(mark.id)) {
      const other = registry.lookup(id)
      if (!other || other.layer !== SKETCH_VERTEX_LAYER_NAME) continue
      if (sketchFeatureIdOfKey(other.entityKey) !== featureId) continue
      canonicalKey = other.entityKey
      break
    }
    const pk = `${mark.layer}\0${canonicalKey}`
    if (emitted.has(pk)) continue
    emitted.add(pk)
    out.push({ layer: mark.layer, entityKey: canonicalKey })
  }
  return out
}
