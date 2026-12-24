// The two scripts the first agent session built against the MCP server: a
// 40 x 30 box on the Top plane extruded 10 along +Y, and the same box with its
// four vertical (Y-parallel) edges filleted at radius 3. They live here, in a
// normal module, so the `mutations` tool serves them and the catalog tests run
// exactly the same steps through the real kernel.
//
// The edge queries are the ancestry strings `select` mints for this box: run as
// `select {kind:'edge', where:{parallel:[0,1,0]}}` on the document BOX_STEPS
// builds, they name its four Y-parallel edges (Y is up). They embed the sketch
// entity ids add_rect minted, and those repeat because a drive run seeds each
// step from the authored document before it and the step's own content
// (drive/seededIds.ts), so the same fresh document and steps mint the same ids
// regardless of chunking or how many solves the run defers. A ScriptStep is a
// command id or a mutation, so it cannot express a `select` step: the example
// carries the queries that step produced instead of the step itself.

import type { ScriptStep } from '@/drive/scriptRunner'

export interface MutationExample {
  name: string
  summary: string
  steps: ScriptStep[]
}

const BOX_STEPS: ScriptStep[] = [
  { mutation: { type: 'add_sketch', featureId: 'sk1', label: 'Rectangle', plane: '@builtin_plane_top' } },
  {
    mutation: {
      type: 'add_rect', featureId: 'sk1', p0: [0, 0], p1: [40, 30],
      p0Ref: '@builtin_origin', dimensions: true,
    },
  },
  { mutation: { type: 'add_extrude', featureId: 'ex1', label: 'Extrude', sketchQuery: '$sk1', distance: 10, operation: 'new' } },
]

// Construction geometry takes the flag at creation: the 30 x 20 rectangle is
// reference only, so the 20 x 10 profile extrudes to 1000 mm3.
const CONSTRUCTION_STEPS: ScriptStep[] = [
  { mutation: { type: 'add_sketch', featureId: 'sk1', label: 'Profile', plane: '@builtin_plane_top' } },
  {
    mutation: {
      type: 'add_rect', featureId: 'sk1', p0: [0, 0], p1: [20, 10],
      p0Ref: '@builtin_origin', dimensions: true,
    },
  },
  {
    mutation: {
      type: 'add_rect', featureId: 'sk1', p0: [0, 0], p1: [30, 20],
      p0Ref: '@builtin_origin', dimensions: true, construction: true,
    },
  },
  { mutation: { type: 'add_extrude', featureId: 'ex1', label: 'Extrude', sketchQuery: '$sk1', distance: 5, operation: 'new' } },
]

const FILLET_EDGES = [
  '?15,4,9,15,15,7,7;@u|e_24cea39158504826@ex1@body_ex1@sk1/eKPSVl164lTIlYEW@sk1/usUy8mnQpMYZgmKh@cls_xn@cls_zn:straightedge',
  '?15,4,9,15,15,7,7;@u|e_0690305d0af3e858@ex1@body_ex1@sk1/Xkck0RRPy6V4_iVJ@sk1/usUy8mnQpMYZgmKh@cls_xn@cls_zp:straightedge',
  '?15,4,9,15,15,7,7;@u|e_b3ae1e70492e31eb@ex1@body_ex1@sk1/FTWh9huZRvo1rGJ6@sk1/eKPSVl164lTIlYEW@cls_xp@cls_zn:straightedge',
  '?15,4,9,15,15,7,7;@u|e_8b99a2435cb5d089@ex1@body_ex1@sk1/Xkck0RRPy6V4_iVJ@sk1/FTWh9huZRvo1rGJ6@cls_xp@cls_zp:straightedge',
]

const FILLET_STEPS: ScriptStep[] = [
  ...BOX_STEPS,
  { mutation: { type: 'add_fillet', featureId: 'fi1', label: 'Fillet', edges: FILLET_EDGES, radius: 3 } },
]

const TAPERED_BLOCK_STEPS: ScriptStep[] = [
  { mutation: { type: 'add_sketch', featureId: 'sk1', label: 'Rectangle', plane: '@builtin_plane_top' } },
  {
    mutation: {
      type: 'add_rect', featureId: 'sk1', p0: [0, 0], p1: [18, 18],
      p0Ref: '@builtin_origin', dimensions: true,
    },
  },
  {
    mutation: {
      type: 'add_extrude', featureId: 'ex1', label: 'Extrude',
      sketchQuery: '$sk1', distance: 10, taper: 15, operation: 'new',
    },
  },
]

// A 10 x 10 profile twisted a quarter turn over its 40 mm height: rotation
// preserves the section area, so the volume is still area * distance.
const TWISTED_BAR_STEPS: ScriptStep[] = [
  { mutation: { type: 'add_sketch', featureId: 'sk1', label: 'Rectangle', plane: '@builtin_plane_top' } },
  {
    mutation: {
      type: 'add_rect', featureId: 'sk1', p0: [0, 0], p1: [10, 10],
      p0Ref: '@builtin_origin', dimensions: true,
    },
  },
  {
    mutation: {
      type: 'add_extrude', featureId: 'ex1', label: 'Extrude',
      sketchQuery: '$sk1', distance: 40, twist: 90, operation: 'new',
    },
  },
]

// The projection path: the box's +Y face, one of its edges projected into the
// sketch, and a rectangle whose corner is anchored to that projected vertex.
// The sketch's numbers depend on the projection, not on the face centroid, so
// the law's normal face-sketch drift cannot reinterpret them.
export const TOP_FACE = '?15,4,9,15,15,15,15,c,7;@u|u_42825f874782e937@ex1@body_ex1@sk1/FTWh9huZRvo1rGJ6@sk1/Xkck0RRPy6V4_iVJ@sk1/eKPSVl164lTIlYEW@sk1/usUy8mnQpMYZgmKh@ex1/cap|end@cls_yp:flatface'
export const TOP_EDGE = '?15,4,9,15,c,7,7;@u|e_37a33df87b666c99@ex1@body_ex1@sk1/Xkck0RRPy6V4_iVJ@ex1/cap|end@cls_yp@cls_zp:straightedge'

const PROJECTION_STEPS: ScriptStep[] = [
  ...BOX_STEPS,
  { mutation: { type: 'add_sketch', featureId: 'sk2', label: 'Boss', plane: TOP_FACE } },
  {
    mutation: {
      type: 'add_projected_entity', featureId: 'sk2', kind: 'line',
      source: TOP_EDGE, entityId: 'pe1',
    },
  },
  {
    mutation: {
      type: 'add_rect', featureId: 'sk2', p0: [0, 0], p1: [20, 10],
      p0Ref: 'vertex:sk2:pe1:start', dimensions: true,
    },
  },
  {
    mutation: {
      type: 'add_extrude', featureId: 'ex2', label: 'Boss',
      sketchQuery: '$sk2', distance: 5, operation: 'add',
    },
  },
]

// The frozen variant of the projection path: the boss sketch is unlinked from
// the box before the box moves. `freeze_projection` writes the projected line as
// ordinary fixed geometry, so the boss stays where the user saw it while the
// source body translates +20 in X; the volume therefore stays 13000 mm3.
const PROJECTION_FREEZE_STEPS: ScriptStep[] = [
  ...BOX_STEPS,
  { mutation: { type: 'add_sketch', featureId: 'sk2', label: 'Boss', plane: TOP_FACE } },
  {
    mutation: {
      type: 'add_projected_entity', featureId: 'sk2', kind: 'line',
      source: TOP_EDGE, entityId: 'pe1',
    },
  },
  { mutation: { type: 'freeze_projection', featureId: 'sk2', target: 'pe1', mode: 'fixed' } },
  {
    mutation: {
      type: 'add_rect', featureId: 'sk2', p0: [0, 0], p1: [20, 10],
      p0Ref: 'vertex:sk2:pe1:start', dimensions: true,
    },
  },
  {
    mutation: {
      type: 'add_extrude', featureId: 'ex2', label: 'Boss',
      sketchQuery: '$sk2', distance: 5, operation: 'add',
    },
  },
  {
    mutation: {
      type: 'add_transform', featureId: 'tr1', label: 'Move source',
      bodies: ['@body_ex1'], operation: 'replace', translation: [20, 0, 0],
    },
  },
]

// The user's emboss workflow: a cylinder, a footprint on a plane in front of
// its curved wall, and `add` up to that wall with a +0.5 surface slab. Face 2 of
// the sorted cylinder is the lateral face (the two discs are flat, so they sort
// first); the real test pins the query and the volume.
const EMBOSS_ON_CYLINDER_STEPS: ScriptStep[] = [
  { mutation: { type: 'add_sketch', featureId: 'sk1', label: 'Circle', plane: '@builtin_plane_front' } },
  {
    mutation: {
      type: 'add_entity', featureId: 'sk1', kind: 'circle', params: [0, 0, 20],
      entityId: 'c1', dimensions: true,
    },
  },
  {
    mutation: {
      type: 'add_constraint', featureId: 'sk1', kind: 'coincident',
      targets: ['vertex:sk1:c1:center', '@builtin_origin'],
    },
  },
  {
    mutation: {
      type: 'add_extrude', featureId: 'ex1', label: 'Cylinder',
      sketchQuery: '$sk1', distance: 30, operation: 'new',
    },
  },
  { mutation: { type: 'add_sketch', featureId: 'sk2', label: 'Footprint', plane: '@builtin_plane_top' } },
  {
    mutation: {
      type: 'add_rect', featureId: 'sk2', p0: [-5, -25], p1: [5, -5],
      entityIds: ['r1', 'r2', 'r3', 'r4'], dimensions: true,
    },
  },
  {
    mutation: {
      type: 'add_constraint', featureId: 'sk2', kind: 'point_distance_x',
      targets: ['vertex:sk2:r1:start', '@builtin_origin'], value: 5, sign: 1,
    },
  },
  {
    mutation: {
      type: 'add_constraint', featureId: 'sk2', kind: 'point_distance_y',
      targets: ['vertex:sk2:r1:start', '@builtin_origin'], value: 25, sign: 1,
    },
  },
  {
    mutation: {
      type: 'add_extrude', featureId: 'ex2', label: 'Emboss',
      sketchQuery: '$sk2', distance: 1, operation: 'add', termination: 'up_to',
      up_to: '@body_ex1/face/2', up_to_start: 'surface', up_to_offset: 0.5,
    },
  },
]

// The same cylinder and footprint wrapped instead of embossed: the footprint is
// bent onto the wall, so its 10 is the arc around and its 20 the height, and the
// wall raised 0.5 is the exact annular sector 20 * (10 / 40) * (20.5^2 - 20^2).
// Top contains the cylinder's Z axis, so the projected axis is the sketch's y
// and the footprint centred on x = 0 lands on the wall facing +Y.
const WRAP_ON_CYLINDER_STEPS: ScriptStep[] = [
  ...EMBOSS_ON_CYLINDER_STEPS.slice(0, -1),
  {
    mutation: {
      type: 'add_wrap', featureId: 'wr1', label: 'Wrap',
      sketchQuery: '$sk2', target: '@body_ex1/face/2', height: 0.5, operation: 'add',
    },
  },
]

// The sheet-metal path: a plate converted with its top face fixed, a cut that
// the recognizer accepts, then an add the policy refuses on purpose. The example
// is the one place the refusal sentence is demonstrated; the catalog test runs
// only its validation, and the real suite asserts each outcome.
const SHEET_METAL_START_STEPS: ScriptStep[] = [
  ...BOX_STEPS,
  {
    mutation: {
      type: 'add_sheet_metal_start', featureId: 'sm1', label: 'Convert',
      // The box's top face, the same query TOP_FACE carries (the drive seeds
      // ids deterministically, so this pastes onto the box steps).
      fixed_face: TOP_FACE,
    },
  },
  { mutation: { type: 'add_sketch', featureId: 'skh', label: 'Hole', plane: '@builtin_plane_top' } },
  {
    mutation: {
      type: 'add_entity', featureId: 'skh', kind: 'circle', params: [10, 15, 2],
      entityId: 'hc1', dimensions: true,
    },
  },
  {
    mutation: {
      type: 'add_constraint', featureId: 'skh', kind: 'coincident',
      targets: ['vertex:skh:hc1:center', '@builtin_origin'],
    },
  },
  {
    mutation: {
      type: 'add_extrude', featureId: 'ex2', label: 'Hole cut',
      sketchQuery: '$skh', distance: 20, direction: 'normal', operation: 'cut',
    },
  },
  {
    mutation: {
      type: 'add_extrude', featureId: 'ex3', label: 'Refused add',
      sketchQuery: '$skh', distance: 5, operation: 'add',
    },
  },
]

// A 46 x 40 plate plus two adjacent 90 degree edge flanges and a hole in one
// flange. The selectors name the top skin as the fixed face and, after Convert,
// the two outline edges on that skin by role and extreme. The hole face is the
// +x flange's outer skin, chosen after re-recognition; a point at the face
// centroid, pinned fixed, is the drill site.
const SHEET_EDGE_FLANGE_STEPS: ScriptStep[] = [
  { mutation: { type: 'add_sketch', featureId: 'sk1', label: 'Plate', plane: '@builtin_plane_front' } },
  {
    mutation: {
      type: 'add_rect', featureId: 'sk1', p0: [0, 0], p1: [46, 40],
      p0Ref: '@builtin_origin', dimensions: true,
    },
  },
  {
    mutation: {
      type: 'add_extrude', featureId: 'ex1', label: 'Plate', sketchQuery: '$sk1',
      distance: 2, operation: 'new',
    },
  },
  {
    mutation: {
      type: 'add_sheet_metal_start', featureId: 'sm1', label: 'Convert',
      fixed_face: { selector: { kind: 'face', where: { extreme: { axis: 'z', side: 'min' } } } },
      default_radius: 2,
    },
  },
  {
    mutation: {
      type: 'add_sheet_edge_flange', featureId: 'fl1', label: 'Edge flange',
      // Two adjacent edges in one fuse: the corner stays open and both bends
      // arrive together. The selectors are the same ones `select` returns.
      edges: [
        {
          selector: {
            kind: 'edge',
            where: {
              and: [
                { sheet: { role: 'outline_a', panel: 'fixed' } },
                { extreme: { axis: 'x', side: 'max' } },
              ],
            },
          },
        },
        {
          selector: {
            kind: 'edge',
            where: {
              and: [
                { sheet: { role: 'outline_a', panel: 'fixed' } },
                { extreme: { axis: 'y', side: 'max' } },
              ],
            },
          },
        },
      ],
      length: 20, length_ref: 'outer', angle: 90, direction: 'up',
    },
  },
  {
    mutation: {
      type: 'add_sketch', featureId: 'skh', label: 'Flange hole',
      // The +x flange's outer skin; the face frame's origin is its centroid,
      // so a point at (0, 0) is the hole's centre.
      plane: {
        selector: {
          kind: 'face',
          where: {
            and: [
              { parallel: [1, 0, 0] },
              { extreme: { axis: 'x', side: 'max' } },
            ],
          },
        },
      },
    },
  },
  {
    mutation: {
      type: 'add_entity', featureId: 'skh', kind: 'point', params: [0, 0], entityId: 'hp1',
    },
  },
  {
    mutation: {
      type: 'add_constraint', featureId: 'skh', kind: 'fixed',
      targets: ['vertex:skh:hp1:xy'],
    },
  },
  {
    mutation: {
      // The face sketch's normal points out of the flange, so the cut runs
      // reverse into the 2 mm wall.
      type: 'add_hole', featureId: 'ho1', label: 'Flange hole',
      sketch: '@skh', diameter: 6, depth_mode: 'through_all', direction: 'reverse',
    },
  },
]

// End leaves sheet mode with a plain B-rep: bent keeps the folded body, while
// flat installs the flat body as the part's real shape.
const SHEET_METAL_END_BENT_STEPS: ScriptStep[] = [
  ...BOX_STEPS,
  {
    mutation: {
      type: 'add_sheet_metal_start', featureId: 'sm1', label: 'Convert', fixed_face: TOP_FACE,
    },
  },
  {
    mutation: {
      type: 'add_sheet_metal_end', featureId: 'end1', label: 'End', start: '@sm1', result: 'bent',
    },
  },
]

// End flat hands the part the flat solid; a later cut is an ordinary feature
// on that B-rep and no sheet remains.
const SHEET_METAL_END_FLAT_STEPS: ScriptStep[] = [
  ...BOX_STEPS,
  {
    mutation: {
      type: 'add_sheet_metal_start', featureId: 'sm1', label: 'Convert', fixed_face: TOP_FACE,
    },
  },
  {
    mutation: {
      type: 'add_sheet_metal_end', featureId: 'end1', label: 'End', start: '@sm1', result: 'flat',
    },
  },
  { mutation: { type: 'add_sketch', featureId: 'skend', label: 'Corner cut', plane: '@builtin_plane_top' } },
  {
    mutation: {
      type: 'add_rect', featureId: 'skend', p0: [0, 0], p1: [8, 8],
      p0Ref: '@builtin_origin', dimensions: true,
    },
  },
  {
    mutation: {
      type: 'add_extrude', featureId: 'exend', label: 'Corner cut',
      sketchQuery: '$skend', distance: 20, direction: 'normal', operation: 'cut',
    },
  },
]

// A 60 x 20 x 1 plate with a straight sketch line across it at x = 30, then a
// 90 degree sheet bend along that line. The line lies on the plate's B skin
// plane (the front plane the plate was extruded from) and runs past both long
// edges, so the bend clips it to the panel outline.
const SHEET_BEND_STEPS: ScriptStep[] = [
  { mutation: { type: 'add_sketch', featureId: 'sk1', label: 'Plate', plane: '@builtin_plane_front' } },
  {
    mutation: {
      type: 'add_rect', featureId: 'sk1', p0: [0, 0], p1: [60, 20],
      p0Ref: '@builtin_origin', dimensions: true,
    },
  },
  {
    mutation: {
      type: 'add_extrude', featureId: 'ex1', label: 'Plate', sketchQuery: '$sk1',
      distance: 1, operation: 'new',
    },
  },
  { mutation: { type: 'add_sketch', featureId: 'skline', label: 'Bend line', plane: '@builtin_plane_front' } },
  {
    mutation: {
      type: 'add_entity', featureId: 'skline', kind: 'line',
      params: [30, -5, 30, 25], entityId: 'line1',
    },
  },
  { mutation: { type: 'add_constraint', featureId: 'skline', kind: 'fixed', targets: ['vertex:skline:line1:start'] } },
  { mutation: { type: 'add_constraint', featureId: 'skline', kind: 'fixed', targets: ['vertex:skline:line1:end'] } },
  {
    mutation: {
      type: 'add_sheet_metal_start', featureId: 'sm1', label: 'Convert',
      fixed_face: { selector: { kind: 'face', where: { extreme: { axis: 'z', side: 'max' } } } },
      default_radius: 1,
    },
  },
  {
    mutation: {
      type: 'add_sheet_bend', featureId: 'sb1', label: 'Bend',
      line: '@skline/line1', angle: 90, direction: 'up', fixed_side: 'left', line_position: 'middle',
    },
  },
]

export const MUTATION_EXAMPLES: readonly MutationExample[] = [
  {
    name: 'box',
    summary: 'A 40 x 30 sketch on Top extruded 10 along +Y: 12000 mm3.',
    steps: BOX_STEPS,
  },
  {
    name: 'construction',
    summary: 'A 20 x 10 profile plus a construction 30 x 20 rectangle created with construction: true: the construction rectangle bounds no profile, so 1000 mm3.',
    steps: CONSTRUCTION_STEPS,
  },
  {
    name: 'filleted-box',
    summary: 'The box with its four Y-parallel edges filleted at radius 3: 11922.743 mm3.',
    steps: FILLET_STEPS,
  },
  {
    name: 'tapered-block',
    summary: 'An 18 x 18 sketch on Top extruded 10 with taper 15: 2371.112 mm3.',
    steps: TAPERED_BLOCK_STEPS,
  },
  {
    name: 'twisted-bar',
    summary: 'A 10 x 10 sketch on Top extruded 40 with twist 90: 4000 mm3.',
    steps: TWISTED_BAR_STEPS,
  },
  {
    name: 'projection',
    summary: 'A 20 x 10 boss on the box top, its corner anchored to a projected face edge: 13000 mm3.',
    steps: PROJECTION_STEPS,
  },
  {
    name: 'projection-freeze',
    summary: 'The same boss frozen to fixed geometry before its source part moves +20 in X: still 13000 mm3.',
    steps: PROJECTION_FREEZE_STEPS,
  },
  {
    name: 'emboss-on-cylinder',
    summary: 'A 0.5 raised footprint on a 20 mm cylinder wall, up_to the curved face with up_to_start surface: 37800.157 mm3.',
    steps: EMBOSS_ON_CYLINDER_STEPS,
  },
  {
    name: 'wrap-on-cylinder',
    summary: 'The same footprint wrapped onto the 20 mm cylinder wall and raised 0.5: 37800.362 mm3, lengths kept on the wall.',
    steps: WRAP_ON_CYLINDER_STEPS,
  },
  {
    name: 'sheet-metal-end-bent',
    summary: 'The plate converted and ended bent: the folded body becomes an ordinary part with no sheet.',
    steps: SHEET_METAL_END_BENT_STEPS,
  },
  {
    name: 'sheet-metal-end-flat',
    summary: 'The plate ended flat, then a corner cut: the flat solid is the part and the cut is an ordinary feature.',
    steps: SHEET_METAL_END_FLAT_STEPS,
  },
  {
    name: 'sheet-metal-start',
    summary: 'A plate converted to sheet metal, a cut across it (accepted), then an add (refused by the sheet policy on purpose).',
    steps: SHEET_METAL_START_STEPS,
  },
  {
    name: 'sheet-edge-flange',
    summary: 'A 46 x 40 plate converted, two 90 degree edge flanges on adjacent outline edges selected by sheet role and extreme, then a hole in one flange.',
    steps: SHEET_EDGE_FLANGE_STEPS,
  },
  {
    name: 'sheet-bend',
    summary: 'A 60 x 20 x 1 plate converted and bent 90 degrees along a straight sketch line across it; the flat stays the original 60 x 20 blank.',
    steps: SHEET_BEND_STEPS,
  },
]
