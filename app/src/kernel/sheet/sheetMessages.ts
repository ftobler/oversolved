/**
 * The K6 messages. Rust emits a code plus the element indices and measured and
 * expected numbers; this module turns one into the sentence the user reads.
 *
 * Labels come from the body's user-facing face and edge label scheme, never a
 * UUID or an explorer index. A missing label falls back to "face N"/"edge N",
 * which is still a user-facing ordinal.
 */

import type { NoteCode, RefusalCode, SheetNote, SheetRefusal } from './sheetTypes'

export interface SheetLabels {
  face(index: number): string
  edge(index: number): string
}

const defaultLabels: SheetLabels = {
  face: (i) => `face ${i}`,
  edge: (i) => `edge ${i}`,
}

function elements(faces: number[], edges: number[], labels: SheetLabels): string {
  const parts = [...faces.map(labels.face), ...edges.map(labels.edge)]
  return parts.length === 0 ? '' : ` (${parts.join(', ')})`
}

function numbers(refusal: SheetRefusal): string {
  if (refusal.measured === null || refusal.expected === null) return ''
  return `; measured ${refusal.measured.toFixed(4)}, expected ${refusal.expected.toFixed(4)}`
}

const REFUSAL_TEXT: Record<RefusalCode, (r: SheetRefusal, labels: SheetLabels) => string> = {
  thickness_mismatch: (r, l) =>
    `the sheet is not one thickness${elements(r.faces, [], l)}${numbers(r)}`,
  not_constant_thickness: (r, l) =>
    `the material is not constant thickness at ${elements(r.faces, [], l).trim()}`,
  radius_mismatch: (r, l) => `the bend radius disagrees at ${elements(r.faces, [], l).trim()}`,
  skin_edge_break: (r, l) =>
    `a fillet or chamfer changes the sheet's edge outline${elements(r.faces, r.edges, l)}; remove it or end the sheet`,
  non_normal_side: (r, l) =>
    `a side face is not normal to the sheet${elements(r.faces, r.edges, l)}; a bevelled edge cannot flatten`,
  form_touches_bend: (r, l) =>
    `a form touches a bend${elements(r.faces, r.edges, l)}; a form may only sit fully inside one panel`,
  lanced_form: (r, l) =>
    `a lanced form (a louver or an extruded hole) cannot flatten${elements(r.faces, r.edges, l)}`,
  rolled_surface: (r, l) =>
    `a rolled or doubly curved surface has no flat panel beside it${elements(r.faces, r.edges, l)}`,
  closed_loop: (r, l) =>
    `the bends close a loop${elements(r.faces, r.edges, l)}; cut a rip to open it`,
  unsupported_corner_patch: (r, l) =>
    `a doubly curved corner patch joins three bends${elements(r.faces, r.edges, l)}; add a corner relief`,
  flat_overlap: (r, l) =>
    `two parts of the flat touch or cross${elements(r.faces, r.edges, l)}${numbers(r)}; the folded part overlaps itself`,
  unsupported_surface: (r, l) =>
    `a surface has no flattening rule${elements(r.faces, r.edges, l)}`,
  kinked_bend: (r, l) =>
    `a bend is not tangent to its panels${elements(r.faces, r.edges, l)}; a kink is not a bend`,
  insert_bends: (r, l) =>
    `a sharp edge between two panels has no bend${elements(r.faces, r.edges, l)}; insert bends is a later feature`,
  freeform_bend_with_holes: (r, l) =>
    `a fitted freeform bend face has a hole${elements(r.faces, r.edges, l)}`,
  unsupported_bend_kind: (r, l) => `this bend kind is not supported yet${elements(r.faces, r.edges, l)}`,
  closed_hem: (r, l) => `a closed or teardrop hem cannot flatten${elements(r.faces, r.edges, l)}`,
  fixed_face_not_found: (r, l) => `the fixed face no longer exists${elements(r.faces, r.edges, l)}`,
  unnamed_fixed_face: (_r, _l) => `the fixed face has no identity and cannot anchor the sheet`,
  disconnected_sheet: (r, l) =>
    `the sheet has a separate region${elements(r.faces, r.edges, l)}; join it or flatten it alone`,
  no_panel: (r, l) => `no flat panel was found at the fixed face${elements(r.faces, r.edges, l)}`,
  chain_break: (r, l) => `a flat loop did not close${elements(r.faces, r.edges, l)}`,
  flat_area_mismatch: (r, l) =>
    `the flat could not be drawn, its area is not that of the folded faces${elements(r.faces, r.edges, l)}${numbers(r)}`,
}

const NOTE_TEXT: Record<NoteCode, (n: SheetNote, labels: SheetLabels) => string> = {
  cylinder_fit: (n, l) =>
    `a freeform bend face was fitted to a cylinder${elements(n.faces, n.edges, l)}`,
  post_form_hole: (n, l) =>
    `a hole was drilled through a formed bend; the flat takes it at the neutral fibre${elements(n.faces, n.edges, l)}`,
  countersink: (n, l) =>
    `a countersink was machined after forming; the flat uses its through loop${elements(n.faces, n.edges, l)}`,
  form_inside_panel: (n, l) =>
    `a closed form is marked, not cut out${elements(n.faces, n.edges, l)}`,
  unnamed_element: (n, l) =>
    `a panel or bend has no identity; its id changes on every rebuild${elements(n.faces, n.edges, l)}`,
  min_web: (n, l) => `a web is thinner than the sheet${elements(n.faces, n.edges, l)}`,
  pre_existing_gap: (n, l) => `a pre-existing gap was read as an open rip${elements(n.faces, n.edges, l)}`,
  hole_straddles_bend: (n, l) =>
    `a hole crosses a bend and a panel; its flat loop is piecewise${elements(n.faces, n.edges, l)}`,
}

export function refusalText(refusal: SheetRefusal, labels: SheetLabels = defaultLabels): string {
  return REFUSAL_TEXT[refusal.code](refusal, labels)
}

export function noteText(note: SheetNote, labels: SheetLabels = defaultLabels): string {
  return NOTE_TEXT[note.code](note, labels)
}
