import {
  DIMENSION_LABEL_LAYER_NAME, EDGE_LAYER_NAME, FACE_LAYER_NAME,
  FEATURE_HANDLE_LAYER_NAME, GIZMO_HANDLE_LAYER_NAME, ORIGIN_LAYER_NAME,
  PLANE_LAYER_NAME, REFERENCE_EDGE_LAYER_NAME, SKETCH_ENTITY_LAYER_NAME,
  SKETCH_SURFACE_LAYER_NAME, SKETCH_VERTEX_LAYER_NAME, VERTEX_LAYER_NAME,
} from './layerNames'

// What a lost layer means to the user, per layer. A layer name is an internal
// spelling (`sketchEntity`), and the message has to say what stopped being
// pickable without asking the reader to decode it.
const PICK_NOUN: Readonly<Record<string, string>> = {
  [FACE_LAYER_NAME]: 'faces',
  [EDGE_LAYER_NAME]: 'edges',
  [REFERENCE_EDGE_LAYER_NAME]: 'reference curves',
  [VERTEX_LAYER_NAME]: 'vertices',
  [PLANE_LAYER_NAME]: 'planes',
  [SKETCH_SURFACE_LAYER_NAME]: 'sketch areas',
  [SKETCH_ENTITY_LAYER_NAME]: 'sketch lines',
  [SKETCH_VERTEX_LAYER_NAME]: 'sketch points',
  [ORIGIN_LAYER_NAME]: 'the origin',
  [DIMENSION_LABEL_LAYER_NAME]: 'dimension labels',
  [FEATURE_HANDLE_LAYER_NAME]: 'feature handles',
  [GIZMO_HANDLE_LAYER_NAME]: 'the gizmo',
}

export function layerPickNoun(layer: string): string {
  return PICK_NOUN[layer] ?? 'that geometry'
}

/**
 * The one sentence a latched-out pick layer reports through the transient warn
 * channel. It names what stopped, says it was a drawing error rather than the
 * user's document, and promises the retry the latch now performs when the
 * layer's content changes. A re-admission is silent.
 */
export function layerLatchedMessage(layer: string): string {
  return `Picking on ${layerPickNoun(layer)} stopped after a drawing error; `
    + 'it will retry when the sketch changes.'
}
