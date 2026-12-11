// The flat DXF path (phase 5): one sheet state in, the AC1015 file out. The
// state is UUID-keyed (K5); the SHD1 wire is canonical-index based like the
// recognizer's own model, so this module converts both ways and hands the
// bytes to `sheet_flat_dxf_bytes` in the worker.
//
// An ended-final body has no model or flat until this request: the caller
// resolves it first (`resolveFlatOnRequest`) and passes the recognized state.

import type { LengthUnit } from '@/types/cad'
import type { RecognizedSheetState } from './sheetState'
import type {
  BendTableRow,
  FlatCurve,
  FlatLoop,
  FlatPattern,
  SheetModelByUuid,
  WireFlatCurve,
  WireFlatLoop,
  WireFlatPattern,
  WireModel,
} from './sheetTypes'

type UuidPanel = SheetModelByUuid['panels'][number]
type UuidBend = SheetModelByUuid['bends'][number]
type UuidRip = SheetModelByUuid['rips'][number]
type UuidForm = SheetModelByUuid['forms'][number]
import { encodeFlatDxfInput, type FlatDxfInput } from '@/wasm-kernel/sheetCodec'
import { flatDxf } from './sheetCore'

/** The canonical index of a UUID, or null for an unnamed/absent reference. */
type Lookup = Map<string, number>

function lookupOf(list: readonly (string | null)[]): Lookup {
  const map = new Map<string, number>()
  list.forEach((uuid, index) => {
    if (uuid !== null && !map.has(uuid)) map.set(uuid, index)
  })
  return map
}

function indexOf(map: Lookup, uuid: string | null): number | null {
  if (uuid === null) return null
  return map.get(uuid) ?? null
}

function indicesOf(map: Lookup, uuids: readonly (string | null)[]): number[] {
  return uuids
    .map((uuid) => indexOf(map, uuid))
    .filter((index): index is number => index !== null)
}

function wireCurve(curve: FlatCurve, edges: Lookup): WireFlatCurve {
  const source = indexOf(edges, curve.source_edge)
  if (curve.kind === 'line') {
    return { kind: 'line', a: curve.a, b: curve.b, source_edge: source }
  }
  if (curve.kind === 'arc') {
    return {
      kind: 'arc',
      centre: curve.centre,
      radius: curve.radius,
      start_angle: curve.start_angle,
      end_angle: curve.end_angle,
      ccw: curve.ccw,
      source_edge: source,
    }
  }
  return { kind: 'spline', poles: curve.poles, knots: curve.knots, source_edge: source }
}

function wireLoop(loop: FlatLoop, edges: Lookup): WireFlatLoop {
  return loop.map((curve) => wireCurve(curve, edges))
}

function wirePanel(panel: UuidPanel, faces: Lookup, edges: Lookup): WireModel['panels'][number] {
  return {
    ...panel,
    a_faces: indicesOf(faces, panel.a_faces),
    b_faces: indicesOf(faces, panel.b_faces),
    loops: panel.loops.map((loop) => wireLoop(loop, edges)),
  }
}

function wireBend(bend: UuidBend, faces: Lookup): WireModel['bends'][number] {
  return {
    ...bend,
    inner_faces: indicesOf(faces, bend.inner_faces),
    outer_faces: indicesOf(faces, bend.outer_faces),
  }
}

function wireRip(rip: UuidRip, faces: Lookup, edges: Lookup): WireModel['rips'][number] {
  return {
    ...rip,
    wall_faces: indicesOf(faces, rip.wall_faces),
    edges: indicesOf(edges, rip.edges),
  }
}

function wireForm(form: UuidForm, faces: Lookup, edges: Lookup): WireModel['forms'][number] {
  return {
    ...form,
    faces: indicesOf(faces, form.faces),
    footprint: wireLoop(form.footprint, edges),
  }
}

/** The canonical model the Rust decoder expects. */
function canonicalModel(model: SheetModelByUuid, faces: Lookup, edges: Lookup): WireModel {
  return {
    ...model,
    panels: model.panels.map((panel) => wirePanel(panel, faces, edges)),
    bends: model.bends.map((bend) => wireBend(bend, faces)),
    rips: model.rips.map((rip) => wireRip(rip, faces, edges)),
    forms: model.forms.map((form) => wireForm(form, faces, edges)),
  }
}

/** The canonical flat pattern; its curves keep their canonical edge index so
 *  the Rust side can look the folded UUID up in `edge_uuids`. */
function canonicalFlat(flat: FlatPattern, edges: Lookup): WireFlatPattern {
  return {
    ...flat,
    outer: wireLoop(flat.outer, edges),
    holes: flat.holes.map((hole) => wireLoop(hole, edges)),
    forms: flat.forms.map((form) => ({
      ...form,
      footprint: wireLoop(form.footprint, edges),
    })),
    bend_table: flat.bend_table.map((row: BendTableRow) => ({ ...row })),
  }
}

export interface FlatDxfRequest {
  sheet: RecognizedSheetState
  partName: string
  bodyName: string
  unit: LengthUnit
  includeBendTable?: boolean
}

/** The SHD1 request one sheet state builds. Exported so a unit test can check
 *  the canonical mapping without the WASM package. */
export function flatDxfInput(request: FlatDxfRequest): FlatDxfInput {
  const { sheet } = request
  const faces = lookupOf(sheet.face_uuids)
  const edges = lookupOf(sheet.edge_uuids)
  return {
    unit: request.unit === 'inch' ? 1 : 4,
    part_name: request.partName,
    body_name: request.bodyName,
    include_bend_table: request.includeBendTable === true,
    model: canonicalModel(sheet.model, faces, edges),
    flat: canonicalFlat(sheet.flat, edges),
    face_uuids: [...sheet.face_uuids],
    edge_uuids: [...sheet.edge_uuids],
  }
}

/** The file name the dialog and the MCP export use: `<part>-<body>-flat.dxf`. */
export function flatDxfFileName(partName: string, sheetPartName: string): string {
  const clean = (text: string): string => {
    const trimmed = text.trim().replace(/\s+/g, '-')
    return trimmed === '' ? 'sheet' : trimmed.replace(/[\\/:*?"<>|]/g, '_')
  }
  return `${clean(partName)}-${clean(sheetPartName)}-flat.dxf`
}

/** One flat pattern as DXF bytes through the installed WASM export. */
export function flatDxfBytes(request: FlatDxfRequest): Uint8Array {
  return flatDxf(encodeFlatDxfInput(flatDxfInput(request)))
}
