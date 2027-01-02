// The MCP server over the headless surface: a hand-rolled JSON-RPC 2.0 stdio
// protocol (initialize, tools/list, tools/call, resources/list, resources/read)
// with no SDK dependency. The transport is newline-delimited JSON, one message
// per line, which is what the MCP stdio transport specifies.
//
// The tool table is data (name, description, inputSchema) declared here, and
// every call is validated against the same shape before the injected ops run,
// so tools/list cannot advertise a call the server would refuse. The ops are
// injected: this module is framework-free and does no I/O itself, the entry
// script app/scripts/mcpServer.ts wires the real kernel, the shared
// headless operations and the filesystem.
//
// One warning for ops implementers: DocSession work must be serialized. The
// stdio loop awaits each message before reading the next, so the process-wide
// kernel state (solveLocally's cross-solve cache) never sees two sessions at
// once; an ops implementation that answers out of band would break that.

import { PART_DOC_SCHEMA_URI } from '@/persistence/partDocSchema'
import type { JsonObject } from '@/drive/jsonObject'
import { ASSEMBLY_DOC_SCHEMA_URI } from '@/persistence/assemblyDocSchema'
import { DRAWING_DOC_SCHEMA_TEXT, DRAWING_DOC_SCHEMA_URI } from '@/persistence/drawingDocSchema'
import { validateSelector, typeVocabulary, type Selector } from '@/kernel/select'
import { parseReference, type TranslationReference } from '@/translations/corpus'
import { MUTATION_CATALOG_URI, mutationCatalogPayload, filterMutationCatalog, catalogFamilyNames, MUTATION_DETAILS, type MutationDetail } from '@/drive/mutationCatalogPayload'
import { ASSEMBLY_DETAILS, type AssemblyDetail } from '@/drive/assemblyDetail'
import { DRAWING_MUTATION_CATALOG_TEXT, DRAWING_MUTATION_CATALOG_URI, filterDrawingCatalog } from '@/drive/drawingCatalog'
import { DOC_HANDLE_CAPACITY } from '@/drive/docHandleStore'
import { worldFrameSentence, REFERENCE_FRAME_SENTENCE } from '@/drive/worldFrame'
import { MCP_DOC_RESOURCE_TEMPLATE, SERVER_INSTRUCTIONS } from '@/drive/mcpInstructions'
export { MCP_DOC_RESOURCE_TEMPLATE } from '@/drive/mcpInstructions'
import { RENDER_VIEWS, type RenderView } from '@/drive/renderPng'
import { McpToolError } from '@/drive/toolError'

// The protocol revisions whose initialize handshake this server accepts. The
// three methods implemented here exist unchanged in all of them, so a client
// asking for one gets it back and anything else falls back to the oldest.
const KNOWN_PROTOCOL_VERSIONS = ['2024-11-05', '2025-03-26', '2025-06-18']
const DEFAULT_PROTOCOL_VERSION = '2024-11-05'

const SERVER_NAME = 'oversolved-mcp'
const SERVER_VERSION = '1.0.0'

/** One file the document's import_step features need: registry id plus path. */
export interface McpFileRef {
  id: string
  path: string
}

// A document argument is either the full doc or a docHash from an earlier
// call's reply. The store that resolves the hash lives in the entry script;
// this module only learns the shape. `run` may take neither (a fresh seeded
// document); the other tools need exactly one. mcpDocRef imports this shape so
// the protocol and the ops cannot drift.
export interface McpDocArguments {
  doc?: unknown
  docHash?: string
  // Only with neither doc nor docHash: which fresh document to start.
  kind?: 'part' | 'assembly' | 'drawing'
  // The assembly binding: doc_id -> part or assembly docHash or {doc}.
  parts?: Record<string, unknown>
  // The source binding: for a drawing, the doc_id a view names -> part or
  // assembly docHash or {doc}; for a part, its derive source doc_ids -> part
  // docHash or {doc}.
  // docHash or {doc}.
  sources?: object
}

export interface McpRunRequest extends McpDocArguments {
  steps: unknown[]
  docId?: string
  files: McpFileRef[]
  // Default false: the reply carries docHash, not the whole document.
  returnDoc?: boolean
  // 'all' lists every built feature in featureDeltas instead of this call's
  // changes; a warned feature that built follows the same rule.
  featureDeltas?: 'all'
  // 'all' lists every resolved frame instead of the ones this call touched or
  // moved.
  frames?: 'all'
  // Write the final document here: a part path is YAML or JSON by extension, an
  // assembly path is the workspace zip unless it names a document extension.
  // Project paths only; the entry script resolves and enforces the directory
  // rule.
  out?: string
  // Assembly replies only; undefined means the default (full).
  detail?: AssemblyDetail
}

export interface McpMeasureRequest extends McpDocArguments {
  docId?: string
  detail?: AssemblyDetail
  files: McpFileRef[]
  /** Answer one pick or pick pair instead of the whole document: one selection
   *  query for a single-pick readout, two for a pair. */
  between?: string[]
  // Flatten any body on request: sheet tracking is not required. A part names
  // the body by `face`; an assembly instance names it by `instance` and passes
  // `face` for an untracked imported body.
  flat?: { face?: string; instance?: string; k?: number; thickness?: number; outline?: boolean }
}

export interface McpExportRequest extends McpDocArguments {
  format: 'step' | 'stl' | 'dxf_flat' | 'svg' | 'pdf' | 'dxf'
  // Where the bytes are written, resolved against the repo root.
  out: string
  // A drawing export's sheet id (svg and dxf); omitted means the first sheet.
  sheet?: string
  // DXF only: keep only these layers (matched case-insensitively, trimmed
  // before the kernel sees them); omitted means every layer.
  layers?: string[]
  body?: string
  // The fixed face of an untracked body, for a flat export.
  face?: string
  // `step` only: write the flat solid instead of the folded body.
  flat?: boolean
  docId?: string
  files: McpFileRef[]
  // Assembly exports only; undefined means the default (full).
  detail?: AssemblyDetail
}

export interface DrawingAnchorPredicateInput {
  view: string
  source?: 'edge' | 'circle' | 'vertex' | 'outline'
  visible?: boolean
  orientation?: 'horizontal' | 'vertical'
  extreme?: 'x_min' | 'x_max' | 'y_min' | 'y_max'
  longest?: boolean
  radius?: number
  instance?: string
}

export interface McpSelectRequest extends McpDocArguments {
  selector?: Selector
  detail?: SelectDetail
  docId?: string
  files: McpFileRef[]
  /** A drawing select: the view and its anchor predicate. Circle anchors come
   *  back with role `whole` and outline anchors with role `outline`, so an
   *  `add_centre_mark` caller must change the role to `center` or `axis`. */
  drawing?: DrawingAnchorPredicateInput
}

export interface McpCompareRequest extends McpDocArguments {
  // Exactly one of reference / referencePath reaches the op.
  reference?: TranslationReference
  referencePath?: string
  docId?: string
  files: McpFileRef[]
}

export interface McpRenderRequest extends McpDocArguments {
  view: RenderView
  width: number
  height: number
  out?: string
  docId?: string
  files?: McpFileRef[]
}

// A tool payload: JSON-safe, carrying `ok` like every other Result in the
// project. `ok: false` means the tool ran and failed (a bad document, no
// solid, an unavailable kernel) and the server sets the MCP isError flag; an
// exception from ops is a bug and the server reports an internal error.
export interface McpToolPayload {
  ok: boolean
  [key: string]: unknown
}

// One MCP image content block. Only `render` returns one; the base64 data
// stays out of the text payload so `tools/call` replies with two blocks.
export interface McpToolImage {
  data: string
  mimeType: 'image/png'
}

// Every tool's internal result: the JSON payload plus an optional image block.
// Existing tools return a payload only; render uses the image on success.
export interface McpToolResult {
  payload: McpToolPayload
  image?: McpToolImage
}

// The MCP content blocks a tool reply can carry, text first and an image only
// for a successful render.
export interface McpTextContentBlock {
  type: 'text'
  text: string
}

export interface McpImageContentBlock {
  type: 'image'
  data: string
  mimeType: McpToolImage['mimeType']
}

export type McpContentBlock = McpTextContentBlock | McpImageContentBlock

export interface McpCadOps {
  commands(kind: 'part' | 'assembly' | 'drawing'): Promise<McpToolPayload>
  run(req: McpRunRequest): Promise<McpToolPayload>
  measure(req: McpMeasureRequest): Promise<McpToolPayload>
  compare(req: McpCompareRequest): Promise<McpToolPayload>
  export(req: McpExportRequest): Promise<McpToolPayload>
  // The part-document JSON Schema, served as the MCP resource. Injected as a
  // string so the server does not depend on the schema's build graph; only the
  // URI constant (from partDocSchema, the same source) is imported here.
  partDocSchema(): string
  assemblyDocSchema(): string
  select(req: McpSelectRequest): Promise<McpToolPayload>
  render(req: McpRenderRequest): Promise<McpToolResult>
  // A stored document as JSON text, addressed by the docHash a reply returned.
  // Null when the handle is unknown (evicted or never seen). This is the
  // out-of-band way to fetch the full document without inflating `run`.
  documentText(docHash: string): string | null
}

/** The optional protocol configuration a second surface (the live bridge)
 *  overrides; the defaults serve the headless tool set unchanged. */
export interface McpServerConfig<O = McpCadOps> {
  tools?: readonly McpToolDefinition[]
  dispatch?: (ops: O, name: string, args: unknown) => Promise<McpToolResult>
  resources?: 'headless' | 'none'
  instructions?: string
  serverName?: string
}

export interface McpToolDefinition {
  name: string
  description: string
  inputSchema: JsonObject
}

const FILE_LIST_SCHEMA = {
  type: 'array',
  description: 'The bytes a step names, by id: a STEP file for an import_step feature or an `add_step_part` '
    + 'step, or a DXF file for an `import_dxf` step\'s `file` field. Paths resolve '
    + 'against the repo root and must stay inside tmp/, bugreports/ or scratch/.',
  items: {
    type: 'object',
    required: ['id', 'path'],
    properties: { id: { type: 'string' }, path: { type: 'string' } },
    additionalProperties: false,
  },
}

const DOC_SCHEMA = {
  type: 'object',
  description: 'A full part document. Pass either doc or docHash.',
}

const DOC_HASH_SCHEMA = {
  type: 'string',
  description: `A content hash from an earlier reply. Pass either doc or docHash; the server keeps the last ${DOC_HANDLE_CAPACITY} documents.`,
}

const KIND_SCHEMA = {
  type: 'string',
  enum: ['part', 'assembly', 'drawing'],
  description: 'The document kind. On run it is used only with neither doc nor docHash: the kind of fresh document '
    + 'to start (default part); "drawing" starts one A3 landscape sheet. On measure, export, render and select it may name the kind '
    + 'when a doc payload is passed.',
}

/** The select reply-size values. Per tool: the assembly tools take
 *  ASSEMBLY_DETAILS instead, so the two sets are separate contracts. */
export const SELECT_DETAILS = ['full', 'queries'] as const
export type SelectDetail = typeof SELECT_DETAILS[number]

const DETAIL_SCHEMA = {
  type: 'string',
  enum: [...ASSEMBLY_DETAILS],
  description: 'Assembly replies only (default full); `detail` is per tool, and select takes its own enum ("full" | "queries"). '
    + 'run, summary: ok, docHash, solve verdict/dof/iters, mate and part problems, summary. '
    + 'measure, summary: the aggregate measures (bodies: the part count, volume, area, centroid, bbox and the topology counts), the solve verdict and the mate and part '
    + 'problems, with no perBody table and no one-line summary. changed: adds the poses that moved against the starting document\'s solve (run only), '
    + 'the mate frames of mates this call added, edited or that have a problem, solve.mates only for problem mates, and refused steps in full (accepted '
    + 'steps become stepsAccepted, except one carrying a captured report);a measure has no starting document, so it lists no poses. full: every instance, mate frame and step, plus perBody '
    + 'for measure. A drawing run takes the same levels: summary collapses accepted steps, changed also lists only '
    + 'views whose authored feature this call changed (every view when sources are bound), and full lists everything; '
    + 'a drawing measure always returns its view rows and refuses detail.',
}

// An export's `detail` shares the level names but not the run/measure key
// sets: the product is the file, so even `changed` trims to the summary form.
const EXPORT_DETAIL_SCHEMA = {
  type: 'string',
  enum: [...ASSEMBLY_DETAILS],
  description: 'Assembly exports only (default full); `detail` is per tool, and select takes its own enum ("full" | "queries"). '
    + 'summary keeps ok, docHash, the solve verdict, the mate and part problems, the one-line summary '
    + 'and the file fields. changed is treated as summary: an export has no starting document to compare against. full adds every instance pose.',
}

const SELECT_DETAIL_SCHEMA = {
  type: 'string',
  enum: [...SELECT_DETAILS],
  description: 'Reply-size control for this tool (default full). full returns count, the queries and the per-item geometry '
    + 'summary; queries returns only ok, docHash, count and the queries, for a match too large to carry the summary.',
}

// The assembly binding. A bound {doc} is loaded and stored under its own hash,
// so the assembly handle names the content it was built against.
const PARTS_SCHEMA = {
  type: 'object',
  description: 'Assembly binding: doc_id -> a part or assembly docHash from an earlier reply, or {doc} with the '
    + 'part or assembly document inline (an inline assembly has kind "assembly"). One flat doc_id namespace is shared '
    + 'by every level of the tree: a doc_id bound to two different documents is refused by name, and a circular '
    + 'assembly binding is refused with its doc_id path. An add_step_part step also grows this binding: its part '
    + 'document is bound under `step_<file id>` with the files map.',
  additionalProperties: {
    anyOf: [
      { type: 'string' },
      {
        type: 'object',
        required: ['doc'],
        properties: { doc: { type: 'object' } },
        additionalProperties: false,
      },
    ],
  },
}

// The source binding shared by drawings and derives: a drawing binds the
// doc_id a view names to a part or assembly; a part run binds each derive
// source doc_id to a part. An assembly docHash carries its flat part and
// sub-assembly binding with it.
const SOURCES_SCHEMA = {
  type: 'object',
  description: 'Source binding: sources.doc_id -> a part or assembly docHash from an earlier reply, or {doc} with '
    + 'the part (or assembly) document inline. A drawing binds every base view\'s source.doc_id with the matching '
    + 'kind; an assembly docHash carries the flat part and sub-assembly binding the assembly run minted. A part run '
    + 'binds each derive_part source doc_id to a part docHash or {doc}; a source may itself derive (bind its sources '
    + 'in the same map), while unbound sources and derive cycles are refused by name.',
  additionalProperties: {
    anyOf: [
      { type: 'string' },
      {
        type: 'object',
        required: ['doc'],
        properties: { doc: { type: 'object' } },
        additionalProperties: false,
      },
    ],
  },
}

const VEC3_SCHEMA = {
  type: 'array',
  description: 'A world-space 3-vector.',
  items: { type: 'number' },
  minItems: 3,
  maxItems: 3,
}

// Direction tests name a tangent for an edge and a normal/axis for a face. The
// edge rule matters for a filleted body: a boundary arc's underlying circle
// axis is not a direction, so only its tangent at mid-sweep is compared.
const DIRECTION_DESCRIPTION = 'Direction test: an edge compares its own tangent (a line\'s direction, an arc or partial '
  + 'ellipse\'s tangent at mid-sweep, a spline\'s tangent at its middle sample); a full circle has no single tangent and '
  + 'matches neither clause. A face compares its normal, or the analytic axis of a cylinder/cone/torus face.'

// An extreme axis is a vector; the three letters are sugar the validator maps to
// the matching unit vector, so a hand-written selector may use either spelling.
const EXTREME_AXIS_SCHEMA = {
  anyOf: [
    {
      type: 'string',
      enum: ['x', 'y', 'z'],
      description: 'Sugar for [1,0,0], [0,1,0] or [0,0,1].',
    },
    VEC3_SCHEMA,
  ],
  description: 'The world axis to project on: "x", "y", "z" or a 3-vector.',
}

// The structured selector grammar advertised to MCP clients. The authoritative
// check is validateSelector; the schema only holds the shape it can express
// cleanly. It deliberately does not cap a predicate at one property: with a cap
// the client's own schema validation replaced the server's message with the
// generic "at most 1 entry", while validateSelector names `and` and shows how
// to compose the keys. An unknown predicate is still rejected before the engine
// runs.
//
// The `type` description lists the real vocabulary from typeVocabulary, the
// same tables the engine's typeOf and the query hierarchy read, so the schema
// cannot advertise a name the selector would never match.

const TYPE_DESCRIPTION = `Edge kind (${typeVocabulary('edge').join(', ')}), face surface type (${typeVocabulary('face').join(', ')}) `
  + `or vertex type (${typeVocabulary('vertex').join(', ')}).`

// The convexity words are the analyser's dihedral classes, not a hand rule, so
// the description names where they come from: the rail example's two radii are
// a concave group and a convex group, and a seam is `other` (one face on both
// sides, so there is no dihedral to measure), never `tangent`.
const CONVEXITY_DESCRIPTION = 'Edge-only: the dihedral class BRepOffset_Analyse reports, one of "convex", "concave", '
  + '"tangent" or "other". The word is the analyser\'s: a slot wall\'s inside corner is concave and a mouth rim is '
  + 'whatever the kernel classifies, so read geometry.convexity to learn a part. A seam has one face on both sides, so '
  + 'the analyse reports it as "other", not "tangent"; {convexity:"tangent"} names real smooth joins only. An older '
  + 'solve with no class matches no value, never "other" by accident.'

const SEAM_DESCRIPTION = 'Edge-only: true for a face seam, the edge a face meets itself along (a full cylinder, cone, '
  + 'sphere or torus closes on itself). A face or vertex has no seam flag and matches neither value. {not:{seam:true}} '
  + 'is the filletable boundary of a revolved or shelled part.'

// A `$ref` fragment resolves against the schema-document root, which for a tool
// is the whole `inputSchema`. These definitions are therefore spread into that
// root as `$defs` and the `selector` property refs into them; nesting the
// definitions under the property would leave `#/$defs/selector` dangling.
const SELECTOR_DEFS: JsonObject = {
  $defs: {
    predicate: {
      type: 'object',
      description: 'A selector predicate. Each object carries exactly one key; wrap several tests in '
        + '"and", e.g. {"and":[{"type":"line"},{"parallel":[0,1,0]}]}.',
      minProperties: 1,
      properties: {
        and: { type: 'array', items: { $ref: '#/$defs/predicate' }, minItems: 1 },
        or: { type: 'array', items: { $ref: '#/$defs/predicate' }, minItems: 1 },
        not: { $ref: '#/$defs/predicate' },
        parallel: { ...VEC3_SCHEMA, description: DIRECTION_DESCRIPTION },
        perpendicular: { ...VEC3_SCHEMA, description: DIRECTION_DESCRIPTION },
        type: { type: 'string', description: TYPE_DESCRIPTION },
        extreme: {
          type: 'object',
          required: ['axis', 'side'],
          properties: { axis: EXTREME_AXIS_SCHEMA, side: { enum: ['min', 'max'] } },
          additionalProperties: false,
        },
        within: {
          type: 'object',
          required: ['axis'],
          properties: {
            axis: { enum: ['x', 'y', 'z'] },
            min: { type: 'number' },
            max: { type: 'number' },
          },
          additionalProperties: false,
          description: 'The element\'s whole bounding box must lie inside this world-axis range; a missing '
            + 'min or max is open on that side.',
        },
        center: {
          anyOf: [
            {
              type: 'object',
              required: ['point'],
              properties: {
                point: VEC3_SCHEMA,
                radius: { type: 'number', minimum: 0 },
              },
              additionalProperties: false,
              description: 'The point `extreme` projects must lie within `radius` of `point`: a line\'s midpoint, '
                + 'a circle, arc or ellipse\'s conic centre, a spline\'s middle sample, or a face centroid. The '
                + 'measure tolerance is always added to `radius`; omitting it leaves the tolerance alone.',
            },
            {
              type: 'object',
              required: ['axis'],
              properties: {
                axis: { enum: ['x', 'y', 'z'] },
                min: { type: 'number' },
                max: { type: 'number' },
                at: { type: 'number' },
              },
              additionalProperties: false,
              description: 'One coordinate of the point `extreme` projects must lie inside this world-axis range: '
                + 'a line\'s midpoint, a conic\'s centre, a spline\'s middle sample or a face centroid. `at` is '
                + 'sugar for min = max = at, matched within the measure tolerance.',
            },
          ],
          description: 'Either a 3D point distance (point/radius) or a world-axis range on the representative point (axis/min/max/at).',
        },
        on_face: { $ref: '#/$defs/selector' },
        created_by: { type: 'string' },
        radius: {
          anyOf: [
            { type: 'number' },
            {
              type: 'object',
              properties: { eq: { type: 'number' }, min: { type: 'number' }, max: { type: 'number' } },
              additionalProperties: false,
            },
          ],
        },
        convexity: {
          enum: ['convex', 'concave', 'tangent', 'other'],
          description: CONVEXITY_DESCRIPTION,
        },
        seam: { type: 'boolean', description: SEAM_DESCRIPTION },
        sheet: {
          type: 'object',
          required: ['role'],
          properties: {
            role: {
              enum: ['a_skin', 'b_skin', 'side', 'hole_wall', 'form',
                'outline_a', 'outline_b', 'tangent', 'thickness', 'hole_a', 'hole_b'],
              description: 'A tracked sheet\'s classified role from the recognizer\'s role tables, read by element '
                + 'identity, never geometry. Face roles: a_skin, b_skin, side, hole_wall, form. Edge roles: '
                + 'outline_a, outline_b, tangent, thickness, hole_a, hole_b.',
            },
            panel: {
              type: 'string',
              description: 'Narrow to one panel: "fixed", or a face query naming one of its A faces.',
            },
            bend: {
              type: 'string',
              description: 'Narrow to one bend: a face query naming one of its inner or outer faces.',
            },
          },
          additionalProperties: false,
          description: 'A sheet role (Convert must have tracked the body first). An untracked body is refused: '
            + '"not a sheet; convert it or use measure flat".',
        },
      },
      additionalProperties: false,
    },
    selector: {
      type: 'object',
      required: ['kind'],
      properties: {
        from: { type: 'string', description: 'The part id (stored as `body`) to restrict to; omit for every part.' },
        kind: {
          enum: ['edge', 'face', 'vertex'],
          description: 'Topology to pick. A vertex is a corner point: only the position predicates name one '
            + '(extreme, center, within, type "vertex", created_by); parallel, perpendicular, radius, convexity and '
            + 'seam match none.',
        },
        where: { $ref: '#/$defs/predicate' },
      },
      additionalProperties: false,
    },
  },
}

// The full document behind a run reply's docHash. A URI template rather than a
// listed resource: a session mints a new document per call, so the concrete
// URI cannot be known up front. This keeps the reply small (a 20-sketch ngon
// document is about 1500 lines) while the bytes stay one read away.
export const MCP_DOC_RESOURCE_PREFIX = 'oversolved://doc/'

export const MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'commands',
    description: 'List the command registry: id, label, shortcut, undoable, param fields and the enabled verdict. '
      + 'Pass kind "assembly" for the assembly editor\'s table or "drawing" for the drawing editor\'s; the default is '
      + 'the part table.',
    inputSchema: {
      type: 'object',
      properties: { kind: KIND_SCHEMA },
      additionalProperties: false,
    },
  },
  {
    name: 'mutations',
    description: 'List the mutation vocabulary grouped by family (sketch, features, picks, part style, document), '
      + 'with each type\'s summary and fields, plus ready-to-run example scripts. Mutation steps author geometry; '
      + 'commands act on the current selection. The full catalog is large: pass kind ("part", "assembly" or "drawing") '
      + 'and/or family (' + [...catalogFamilyNames(), 'drawing'].join(', ') + ') to fetch only that slice; pass type (one name or an array) '
      + 'to fetch one row, e.g. type: "add_shell"; pass detail: "index" for {type, summary} only. '
      + 'An unknown family is refused with the valid list, an unknown type with a did-you-mean when a close name exists.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: KIND_SCHEMA,
        family: { type: 'string', description: 'One family name; filters the part or assembly families.' },
        type: {
          anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
          description: 'One mutation type or an array of them, e.g. "add_shell" or ["add_hole", "add_extrude"].',
        },
        detail: {
          type: 'string',
          enum: [...MUTATION_DETAILS],
          description: 'Reply-size control for this tool (default full). full returns the normal catalog shape; '
            + 'index returns {type, summary} per row only.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'run',
    description: 'Run a script of command and mutation steps through one DocSession and the real kernel. '
      + 'Part scripts may also use edit-session steps { "edit": "open", "featureId": "..." } and { "edit": "close" }: '
      + 'opening pins the rollback slice and, where the browser editor sends one, the pick boundary (sketch and plane edits have none); '
      + 'closing spends any owed edit solve, restores the parked document rollback, and requests the exit solve for the run to settle. '
      + 'Returns per-step results, the solve state and the resulting docHash; chain calls with docHash. '
      + 'ok means the steps applied and the solve ran: a feature can fail (status exception or partial) or '
      + 'warn while ok stays true, and features lists every such feature with its id, kind, status and message '
      + '(an empty list is a clean build, so it also means every sketch is fully constrained). A refusal that '
      + 'names elements also carries the row hint { queries, faces, edges }, all selector-ready query strings for '
      + 'the elements in the message. An underconstrained '
      + 'sketch is a warning row (status underconstrained, the DOF count and the free entities by name, e.g. "line 1, point 2", '
      + 'in the message, and their raw ids in the row\'s free list): '
      + 'it never makes ok false, and its featureDeltas row carries the same dof so the count shrinks as constraints '
      + 'land. A dimension whose value equals the radius of the arc endpoint it names sits at that arc\'s extreme: its '
      + 'row only repeats the radius, the sketch reads underconstrained with the free entities named, and the row '
      + 'carries extreme: [constraintId] with the raw ids; the message says what to author instead. A feature the settle gave no verdict at all is listed with status '
      + 'missing and makes ok false, as does a kernel fault, which also sets solve.lastError. featureDeltas gives volume and bbox after each feature this call '
      + 'changed or touched, with the change from the previous checkpoint, so an additive step\'s contribution '
      + 'is visible without repeating the whole history; a partial or exception feature has no delta row, while a warned feature '
      + 'that built follows the same changed/touched rule and carries the warning text. A sketch or plane the steps touched is '
      + 'listed even when its checkpoint did not move, so a sketch\'s dof reads in the same call. '
      + 'A row\'s volume is the total over every live part; body and bodyVolume name the part the feature '
      + 'changed (its own reported part when that one changed, e.g. a merge_target cut\'s receiving part), and '
      + 'bodyVolume is that part\'s own volume. changedBodyCount is set when more than one part changed, and then '
      + 'body names the reported part only if it is one of them, so a disjoint array reports its count instead of '
      + 'naming its untouched source; body, bodyVolume and the count are absent when none changed, except that a '
      + 'rigid transform or mirror still names its part. '
      + 'Pass featureDeltas: "all" to inspect every built row instead. frames reports the resolved {origin, '
      + 'x_axis, y_axis, normal} of each sketch and add_plane feature this call touched or whose frame moved, so '
      + 'a face sketch\'s axes are read from the reply rather than guessed (a feature whose solve threw has no '
      + 'frame), and the key is omitted when nothing qualified; pass frames: "all" for every resolved frame. '
      + 'curves reports every helix the solve resolved, keyed by feature id, as {origin, axis, start, end, '
      + 'radius, pitch, turns, height, hand}; axis is the climb direction (negated by direction: reverse) and '
      + 'start is the point a sweep profile sits on. It is reported whole, not filtered to what this call '
      + 'touched, so a chained sweep still reads a helix built by an earlier call; the key is omitted when the '
      + 'solve resolved no helix. '
      + 'A part reply also names the document\'s length_unit (mm unless the document set inch): every length it '
      + 'returns is in that unit, while STEP and STL leave in millimetres; the compare rows are the exception, '
      + 'stated in millimetres and labelled compared_in. With steps: [] the given document is solved '
      + 'once and the same fields are returned, which is how to inspect a document, but its frames map still '
      + 'keeps only what this call moved; read an old frame with measure or frames: "all". A reply\'s docHash is stable: '
      + 'run with steps: [] on it (by docHash, or its exported YAML/JSON as doc) returns the same hash. '
      + 'solved says whether a settle ran for this document. A script that lands no mutation (every step refused) '
      + 'still settles the input document, so its existing warning rows (an underconstrained sketch) reach '
      + '`features` instead of an empty list that reads as a clean build; `solved: false` means no solve was '
      + 'attempted at all. A step the applier refused reports ok false with code no-change, or invalid-mutation '
      + 'when a value rule names the reason; an empty createdIds list is never the only hint. '
      + 'The summary lists every part the final solve holds live: '
      + 'that is the checkpoint part store, so it includes a part whose tessellation failed (the solve response\'s mesh map is not the part store). '
      + 'A refused step names the live prefix and how far the script got, and a step that timed out is worded as a '
      + 'timeout, never refused. A call that stalls returns the state the accepted prefix holds: ok false, its '
      + 'docHash, its settled steps plus the step that timed out (error code solve-timeout), solved true, and the '
      + 'out file when asked. A run defers its solves, so the stall usually lands in the final flush: the reply then '
      + 'names a synthetic final solve step after the applied ones and saves the document they authored. A stall '
      + 'before the first settle has no prefix; with an empty script and out it still '
      + 'saves the input document, with solved false. '
      + 'For an assembly, pass kind: "assembly" and parts to bind each instance doc_id to a part or sub-assembly docHash '
      + 'or {doc}; one flat doc_id namespace is shared by every level, a doc_id bound to two different documents is '
      + 'refused by name, and a circular binding is refused with its doc_id path. The reply carries solve, mates, parts, '
      + 'instances and mateFrames instead of features; a sub-assembly instance row also carries kind: "assembly" and '
      + 'its leaves at composed world poses, and a mate ref into a sub-assembly names a composite anchor '
      + '(<childHandle>/<anchorId>) or passes leaf with a query or selector. An add_step_part step imports a STEP from the files map as the part document that owns it and instances it, so no hand-made part document is needed; importing the same file id again reuses that part. Pass split: true on that step to give each solid its own part document and instance (<handle>_1..n), which is how one STEP file becomes an assembly of parts instead of one multi-body part. The full document is not returned by default (returnDoc: false); pass returnDoc: true, or read the '
      + 'resource ' + MCP_DOC_RESOURCE_TEMPLATE + ' with that docHash, when you need the bytes. Pass out to write '
      + 'the final document inside tmp/ or bugreports/. For an assembly, out defaults to the workspace zip (the '
      + 'assembly plus every bound part and file): a path with no extension or ending in .zip writes it, while an '
      + 'explicit .yaml or .json writes the assembly document alone and the reply\'s notes name the part documents '
      + 'whose part_instance doc_ids then do not resolve there. A part\'s out is YAML or JSON by extension. '
      + 'For a part with derive_part features, pass sources binding each source doc_id to a part docHash (or {doc}); '
      + 'a bound source may itself derive provided its own sources are bound in the same map. Unbound sources and derive '
      + 'cycles are refused by name, and a source that fails to build reports the derive red with the source\'s first failure. '
      + 'For a drawing, pass kind: "drawing", drawing mutation steps, and sources binding every doc_id a view names '
      + 'to a part or assembly docHash (or {doc}); the reply carries per step outcomes, per view { sheet, scale, bbox_mm, '
      + 'segments: { visible, hidden, thin }, algo, notes } and the drawing docHash. Projections are awaited before '
      + 'the reply, so no view is left pending. detail: "summary" collapses accepted steps; "changed" also lists only '
      + 'views whose authored feature this call changed, and lists every view when a sources binding is present, '
      + 'because a source part edit lives outside the drawing document; full (default) lists everything. A drawing '
      + 'out is YAML or JSON.',
    inputSchema: {
      type: 'object',
      required: ['steps'],
      properties: {
        doc: { ...DOC_SCHEMA, description: 'Starting document. Omit with docHash to start from a fresh seeded document.' },
        docHash: DOC_HASH_SCHEMA,
        kind: KIND_SCHEMA,
        parts: PARTS_SCHEMA,
        sources: SOURCES_SCHEMA,
        steps: { type: 'array', items: { type: 'object' }, description: 'Script steps: {command,params}, {mutation}, or (part only) an edit-session step {edit:"open",featureId} / {edit:"close"}; mutation types: see the `mutations` tool (part, assembly and drawing). A drawing run takes mutation steps only.' },
        returnDoc: { type: 'boolean', description: 'Include the full final document in the reply (default false; the docHash resource serves it either way).' },
        featureDeltas: { type: 'string', enum: ['all'], description: 'Pass "all" to list every built feature; the default lists only features this call changed or touched. A warned feature that built is included under the same rule and carries the warning text, and a sketch or plane the steps touched is listed even when its measure did not move.' },
        frames: { type: 'string', enum: ['all'], description: 'Pass "all" to list every resolved sketch and plane frame; the default lists only frames this call touched or moved.' },
        detail: DETAIL_SCHEMA,
        out: { type: 'string', description: 'assembly: workspace zip (the assembly plus every bound part and file) for a path with no extension or ending in .zip; an explicit .yaml or .json writes the assembly document alone, and the reply\'s notes name the part documents whose doc_id then does not resolve. part: YAML or JSON by extension, and .zip needs an assembly. The path must resolve inside tmp/ or bugreports/ (relative paths resolve against the repo root).' },
        docId: { type: 'string' },
        files: FILE_LIST_SCHEMA,
      },
      additionalProperties: false,
    },
  },
  {
    name: 'measure',
    description: 'Measure a document: part count (the reply key is `bodies`), volume, surface area, centroid, bounding box and B-rep counts, '
      + 'plus perBody: one entry per live part with its id, volume, area, centroid and bbox. '
      + 'An assembly measure under detail: "summary" or "changed" keeps the aggregate measures, the solve verdict and the mate and part '
      + 'problems, and omits perBody; it also returns no one-line summary. '
      + 'Pass `between` to answer one pick or pick pair instead: one selection query for a single-pick readout (an edge length, a diameter, '
      + 'a flat face area, a body volume), two for a pair. On an assembly the queries are its entity keys '
      + '(`<handle>|<partIndex>|<kind>|<index>`; `kind` is face, edge, vertex or body for the whole instance) or a `__builtin|<id>` frame key. '
      + 'A pick inside a sub-assembly resolves to the leaf part at its composed pose; `flat` on a sub-assembly instance is refused '
      + '(name a part instance). '
      + 'The reply is then `between: { kind, label, value, extra?, points?, note? }`: '
      + '`label` is the one readout vocabulary (`pitch`, `axial distance`, `center distance`, ...) and `extra` '
      + 'is every secondary readout in the order the HUD shows them (a pitch pair\'s center distance, axial offset, min gap and max span, '
      + 'a circle pair\'s dx/dy/dz, an angle\'s supplement, a body volume\'s surface area), and `points` holds the two witness points of a '
      + 'distance. `note` gives the reason a clearance reads 0 (`overlapping` or `touching`); a spline edge length, a face area, a body '
      + 'volume and any pair involving a whole part or a freeform face come from the kernel, every other cell from the analytic pair table. '
      + 'Also returns features, the same failed-or-warning feature list a run reply carries (an underconstrained '
      + 'sketch is a warning row and does not make ok false), frames, '
      + 'the resolved {origin, x_axis, y_axis, normal} of every sketch and add_plane feature, and curves, '
      + 'the resolved {origin, axis, start, end, radius, pitch, turns, height, hand} of every helix (axis is '
      + 'the climb direction); a feature with no '
      + 'verdict makes ok false, and a kernel fault is ok false with an error naming it. Every length is in the '
      + 'document\'s length_unit (mm when absent), named in the reply. '
      + 'A drawing measure takes kind: "drawing" (or a drawing docHash) and sources, and returns the per view rows '
      + 'above plus each view\'s frame { n, x, y }, `dimensions`: one row per dimension with its value, text and status, '
      + '`centre_marks`: one row per centre mark with its view and status, and `notes`: one row per note with its leader status.',
    inputSchema: {
      type: 'object',
      properties: {
        doc: DOC_SCHEMA,
        docHash: DOC_HASH_SCHEMA,
        kind: KIND_SCHEMA,
        parts: PARTS_SCHEMA,
        sources: SOURCES_SCHEMA,
        detail: DETAIL_SCHEMA,
        docId: { type: 'string' },
        files: FILE_LIST_SCHEMA,
        between: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: 2,
          description: 'One selection query (the same ids `select` and the editor use) for a single-pick readout, '
            + 'two for a pair: an ancestry query, `@<body>/<kind>/<index>` or a body id such as `@body_ex1`. '
            + 'On an assembly, an entity key `handle|partIndex|kind|index` (kind face, edge, vertex or body) '
            + 'or a `__builtin|<id>` frame key.',
        },
        flat: {
          type: 'object',
          description: 'Flatten any body, sheet tracking not required. A part body names its fixed face with '
            + '`face`; an assembly instance names `instance` and passes `face` for an untracked imported body. '
            + '`k` defaults to 0.5, `thickness` is checked against the solid. The reply is '
            + '`flat: { ok, thickness, k, area, bbox, min_web, panels, bend_table, forms, notes }` or '
            + '`flat: { ok: false, refusal: { text, faces, edges } }`; every panel and bend row is a query string. '
            + '`outline: true` adds the outline, holes and bend lines as curves with their source edge queries.',
          properties: {
            face: { type: 'string', description: 'The fixed face query (a part body, or an untracked assembly body).' },
            instance: { type: 'string', description: 'An assembly instance handle to flatten.' },
            k: { type: 'number', description: 'The K factor, 0..1 of the thickness.' },
            thickness: { type: 'number', description: 'An entered thickness; a disagreeing solid refuses.' },
            outline: { type: 'boolean', description: 'Add the outline, holes and bend lines as curves.' },
          },
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'render',
    description: 'Render a part or assembly document to a PNG image from a named orthographic view '
      + '(home, front, back, top, bottom, right, left or iso; default home) and return it as an MCP image content block '
      + 'after the text JSON payload. The payload carries ok, docHash, kind, view, width, height, bodies, bytes and the '
      + 'build verdict: features for a part, or solve (summary form), mates, parts and summary for an assembly. '
      + 'ok follows measure, not export: a part with a failed feature whose other bodies built still draws with the '
      + 'failure in features; ok is false when no body qualifies (error "no solid to render"), the solve gives no '
      + 'verdict or the kernel is unavailable, and an ok: false call has no image block. '
      + 'width and height default to 800 x 600, each 1..1600, product at most 1600000. '
      + 'Optionally pass out to write a copy of the PNG to a project path; the image is still returned inline and '
      + 'the payload adds file. A drawing has no 3D solid to render: export its svg, pdf or dxf instead.',
    inputSchema: {
      type: 'object',
      properties: {
        doc: DOC_SCHEMA,
        docHash: DOC_HASH_SCHEMA,
        kind: KIND_SCHEMA,
        parts: PARTS_SCHEMA,
        sources: SOURCES_SCHEMA,
        view: {
          type: 'string',
          enum: [...RENDER_VIEWS],
          default: 'home',
          description: 'Named orthographic view: home (default) or one of front, back, top, bottom, right, left, iso.',
        },
        width: {
          type: 'integer',
          minimum: 1,
          maximum: 1600,
          default: 800,
          description: 'Image width in pixels (1..1600); width * height must be at most 1600000.',
        },
        height: {
          type: 'integer',
          minimum: 1,
          maximum: 1600,
          default: 600,
          description: 'Image height in pixels (1..1600); width * height must be at most 1600000.',
        },
        out: {
          type: 'string',
          description: 'Optional file to write the PNG to as well; the image still returns inline. The path must resolve '
            + 'inside tmp/ or bugreports/ (relative paths resolve against the repo root). A missing parent directory is created.',
        },
        docId: { type: 'string' },
        files: FILE_LIST_SCHEMA,
      },
      additionalProperties: false,
    },
  },
  {
    name: 'compare',
    description: 'Measure a document and compare it against a reference at the reference\'s tolerance. '
      + 'Pass the reference inline or as referencePath (a project file under tmp/, bugreports/ or scratch/). '
      + 'Returns pass plus one row per measure (ours, theirs, delta, within); a failing row is data, not a tool error, '
      + 'but a settle with no verdict is ok:false and is not compared. A reference is millimetres by construction, '
      + 'so an inch document is measured then scaled into millimetres for the comparison; the reply names the '
      + 'document unit as length_unit and the rows as compared_in: "mm". '
      + REFERENCE_FRAME_SENTENCE,
    inputSchema: {
      type: 'object',
      properties: {
        doc: DOC_SCHEMA,
        docHash: DOC_HASH_SCHEMA,
        parts: PARTS_SCHEMA,
        reference: {
          type: 'object',
          description: 'A reference.json payload with the measures flat at the top level, for example '
            + '{"source":{"tool":"hand","version":"1","file":"-"},"tolerance":{"rel":1e-4,"abs":0.01},'
            + '"bodies":1,"volume":12000,"area":3800,"centroid":[20,5,-15],"bbox":[0,0,-30,40,10,0]}. '
            + 'bodies, volume, area, centroid and bbox are required (the CadQuery runner '
            + 'app/scripts/cadqueryReference.py emits all five). '
            + 'Optional topology ("report" | "strict"), faces and edges. The measures are top-level keys, '
            + 'not nested under "measures". Pass exactly one of reference or referencePath.',
        },
        referencePath: {
          type: 'string',
          description: 'Read the reference from this file instead of inline. Resolves against the repo root and '
            + 'must stay inside tmp/, bugreports/ or scratch/, parsed by the same validator as `reference`.',
        },
        docId: { type: 'string' },
        files: FILE_LIST_SCHEMA,
      },
      additionalProperties: false,
    },
  },
  {
    name: 'export',
    description: 'Export a document to STEP or STL and write the bytes to `out`. Returns the written path and size, '
      + 'plus features (part) or solve/mates/parts (assembly). For an assembly, detail: "summary" (or "changed", which is '
      + 'the same for an export) keeps ok, docHash, the solve verdict, the mate and part problems, the one-line summary and the '
      + 'file fields, and omits every instance pose; full adds them. '
      + 'A feature that failed, only partly applied, or '
      + 'warned, and an assembly whose solve did not run or whose mates or bound parts reported a problem, make '
      + 'the reply ok false with the file still written: the bytes are not the clean model the document describes. '
      + 'The carve-out is a sketch warning row (underconstrained, or fully constrained with an ignored constraint): '
      + 'it stays in features (or in a bound part\'s features), but the file is sound, so it does not make ok false. '
      + 'An unplaced sketch (status needs_plane) and any feature waiting on a required pick (status needs_pick) '
      + 'are not in that carve-out: no geometry was built, so they block export. '
      + 'A part export names length_unit (the document) and file_unit: "mm" (the bytes, since STEP and STL are '
      + 'written in millimetres). '
      + 'An unknown part id is a tool error naming the live part ids. '
      + 'For a drawing, pass kind: "drawing" (or a drawing docHash), format "svg", "pdf" or "dxf", and sources. '
      + 'A drawing view of an assembly projects every leaf of its sub-assembly tree at the solved composed poses. '
      + 'SVG and DXF take an optional sheet (default the first sheet) and are written in sheet millimetres at 1:1; '
      + 'PDF writes every sheet as its own page, in sheet order. A DXF export also takes an optional layers list, '
      + 'keeping only the named layers (matched case-insensitively) and filtering the reply notes the same way; '
      + 'omitting layers exports every layer. A drawing reply names the file unit (mm, or pt for PDF). '
      + 'A PDF note names any text character WinAnsi had to write as "?".',
    inputSchema: {
      type: 'object',
      required: ['format', 'out'],
      properties: {
        doc: DOC_SCHEMA,
        docHash: DOC_HASH_SCHEMA,
        kind: KIND_SCHEMA,
        parts: PARTS_SCHEMA,
        sources: SOURCES_SCHEMA,
        format: { type: 'string', enum: ['step', 'stl', 'dxf_flat', 'svg', 'pdf', 'dxf'] },
        out: { type: 'string', description: 'The file to write; the path must resolve inside tmp/ or bugreports/ (relative paths resolve against the repo root). A missing parent directory is created.' },
        sheet: { type: 'string', description: 'svg and dxf only: the sheet feature id; omitted exports the first sheet. PDF always exports every sheet.' },
        layers: { type: 'array', description: 'dxf only: keep only these layers, matched case-insensitively (names are trimmed); omitted exports every layer.', items: { type: 'string' } },
        body: { type: 'string', description: 'Export this single part id (stored as `body`); parts only. An assembly export takes no part and refuses one.' },
        face: { type: 'string', description: 'dxf_flat only: the fixed face of an untracked body, which is recognized on request.' },
        flat: { type: 'boolean', description: 'step only: write the flat solid (laser shops take a STEP blank).' },
        detail: EXPORT_DETAIL_SCHEMA,
        docId: { type: 'string' },
        files: FILE_LIST_SCHEMA,
      },
      additionalProperties: false,
    },
  },
  {
    name: 'select',
    description: 'Find faces, edges or vertices by predicate over the solved document and return the query strings a click '
      + 'would store, plus `count` (the number of matches) and, in full detail, a geometry summary per item. '
      + '`detail` is the reply-size control on this tool: "full" (default) returns count, the queries and every item; '
      + '"queries" returns the usual ok and docHash with only count and the queries, so pass detail: "queries" for a large '
      + 'match rather than spend the client\'s token limit on geometry. Run it after `run`, then feed the queries to a feature '
      + '(fillet, chamfer, hole, ...). Omit `where` to take every candidate: {from:"body_ex1",kind:"edge"} is '
      + 'all edges of that part. An edge direction test reads the edge\'s own tangent, so a fillet arc\'s underlying '
      + 'circle axis is not a direction; a full circle has no single tangent. A seam edge is the face meeting '
      + 'itself, not a boundary between two faces, so it has no direction to compare and matches neither parallel '
      + 'nor perpendicular; the other predicates still return it and a click can pick it. An edge also carries the '
      + 'analyser\'s dihedral class: geometry.convexity is "convex", "concave", "tangent" or "other", and '
      + 'geometry.seam says whether the edge is a seam. {convexity:"concave"} is a slot\'s inside corner group and '
      + '{convexity:"convex"} the outer ridges (the two radii on a rail slot profile); a seam has one face on both '
      + 'sides and reads other, so {seam:false} (or {not:{seam:true}}) is the filletable boundary of a revolved part. '
      + 'A vertex is a corner point, '
      + 'so name it with the position predicates: {kind:"vertex",where:{and:[{extreme:{axis:[0,0,1],side:"max"}},'
      + '{extreme:{axis:[1,0,0],side:"min"}},{extreme:{axis:[0,1,0],side:"min"}}]}} is the top x-min y-min corner, '
      + 'the workplane-on-a-vertex idiom. `on_face` is the face-to-edge aid and needs an inner kind "face". '
      + 'A `type` outside the kind\'s vocabulary is invalid params with the valid list '
      + 'and a "did you mean" hint. An empty match is an error naming the nearest-miss count per predicate. '
      + '`extreme` compares projections inside the pool the earlier clauses left, so a parallel face of '
      + 'another feature a fraction further along the axis wins; when two features have near-parallel faces, '
      + 'add `created_by` or `on_face`, or use a predicate that separates them. '
      + 'Returns the docHash it ran against. A drawing select takes kind: "drawing" and sources, and its selector names '
      + 'a view plus an anchor predicate ({view, source:"edge"|"circle"|"vertex"|"outline", visible, orientation, '
      + 'extreme, longest, radius}); the reply\'s anchors are ready for add_dimension or a note leader. An outline of a '
      + 'cylinder or cone is a line: alone it measures its length, and the two of one cylinder take kind "diameter". '
      + 'For add_centre_mark, '
      + 'change a circle anchor\'s role from whole to center, or an outline anchor\'s role to axis, because the mutation '
      + 'requires role center or axis. ' + worldFrameSentence(),
    inputSchema: {
      type: 'object',
      required: ['selector'],
      properties: {
        doc: DOC_SCHEMA,
        docHash: DOC_HASH_SCHEMA,
        kind: KIND_SCHEMA,
        sources: SOURCES_SCHEMA,
        selector: {
          description: 'A part predicate, or for a drawing {view, source, visible, orientation, extreme, longest, radius, instance}.',
          oneOf: [
            { $ref: '#/$defs/selector' },
            {
              type: 'object',
              required: ['view'],
              properties: {
                view: { type: 'string', description: 'The drawing view to search.' },
                source: { type: 'string', enum: ['edge', 'circle', 'vertex', 'outline'] },
                visible: { type: 'boolean' },
                orientation: { type: 'string', enum: ['horizontal', 'vertical'] },
                extreme: { type: 'string', enum: ['x_min', 'x_max', 'y_min', 'y_max'] },
                longest: { type: 'boolean' },
                radius: { type: 'number' },
                instance: { type: 'string', description: 'An assembly instance handle path (top/child/...).' },
              },
              additionalProperties: false,
            },
          ],
        },
        detail: SELECT_DETAIL_SCHEMA,
        docId: { type: 'string' },
        files: FILE_LIST_SCHEMA,
      },
      additionalProperties: false,
      ...SELECTOR_DEFS,
    },
  },
]

/** The resources the server advertises. The part-document schema is the one
 *  contract an agent reads before authoring a document, so it does not have to
 *  infer the format from tool-call examples. */
export const MCP_RESOURCES: readonly { uri: string; name: string; description: string; mimeType: string }[] = [
  {
    uri: PART_DOC_SCHEMA_URI,
    name: 'part-document-schema',
    description: 'JSON Schema for an Oversolved part document: feature refs are @id and params are nested under the kind key.',
    mimeType: 'application/schema+json',
  },
  {
    uri: ASSEMBLY_DOC_SCHEMA_URI,
    name: 'assembly-document-schema',
    description: 'JSON Schema for an Oversolved assembly document: part instances reference workspace doc_ids, and mates carry two anchors.',
    mimeType: 'application/schema+json',
  },
  {
    uri: MUTATION_CATALOG_URI,
    name: 'mutation-catalog',
    description: 'The mutation vocabulary grouped by family, plus ready-to-run example scripts. Same JSON as the `mutations` tool.',
    mimeType: 'application/json',
  },
  {
    uri: DRAWING_DOC_SCHEMA_URI,
    name: 'drawing-document-schema',
    description: 'JSON Schema for an Oversolved drawing document: a projection angle, a length unit, and an ordered feature log of sheets, views, notes, texts, dimensions and centre marks.',
    mimeType: 'application/schema+json',
  },
  {
    uri: DRAWING_MUTATION_CATALOG_URI,
    name: 'drawing-mutation-catalog',
    description: 'The drawing mutation vocabulary with each type\'s schema and a runnable example. Same rows the `mutations` tool serves for family "drawing".',
    mimeType: 'application/json',
  },
]

// Argument failures are JSON-RPC invalid-params, distinct from a tool that ran
// and failed; the message names the offending field.
export class McpInvalidParams extends Error {}
export type JsonRpcId = string | number | null

export interface JsonRpcSuccess {
  jsonrpc: '2.0'
  id: JsonRpcId
  result: unknown
}

export interface JsonRpcError {
  jsonrpc: '2.0'
  id: JsonRpcId
  error: { code: number; message: string }
}

export type JsonRpcResponse = JsonRpcSuccess | JsonRpcError

export interface McpServer {
  handle(message: unknown): Promise<JsonRpcResponse | null>
  // The stdio framing: parse one line, answer one line (null for a
  // notification or an unanswerable message).
  handleLine(line: string): Promise<string | null>
}

function success(id: JsonRpcId, result: unknown): JsonRpcSuccess {
  return { jsonrpc: '2.0', id, result }
}

function failure(id: JsonRpcId, code: number, message: string): JsonRpcError {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

function asObject(raw: unknown, what: string): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new McpInvalidParams(`${what} must be an object`)
  }
  return raw as Record<string, unknown>
}

// Field readers that name the field in the failure, so a caller learns which
// argument was wrong instead of guessing.
function optionalString(value: unknown, name: string): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new McpInvalidParams(`field "${name}" must be a string`)
  return value
}

function optionalPositive(value: unknown, name: string): number | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new McpInvalidParams(`field "${name}" must be a positive number`)
  }
  return value
}

function requiredObject(value: unknown, name: string): Record<string, unknown> {
  if (value === undefined) throw new McpInvalidParams(`field "${name}" is required`)
  return asObject(value, `field "${name}"`)
}

function readFiles(value: unknown): McpFileRef[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw new McpInvalidParams('field "files" must be an array')
  return value.map((entry, index) => {
    const record = asObject(entry, `field "files[${index}]"`)
    const id = record.id
    const path = record.path
    if (typeof id !== 'string' || id.length === 0) throw new McpInvalidParams(`field "files[${index}].id" must be a non-empty string`)
    if (typeof path !== 'string' || path.length === 0) throw new McpInvalidParams(`field "files[${index}].path" must be a non-empty string`)
    return { id, path }
  })
}

// The assembly binding: doc_id -> a part or assembly docHash string or {doc}.
// The value's document is validated by the loader in the op, but the shape is
// refused here with the path, so a typo is invalid params rather than a tool
// error.
function readParts(value: unknown, label = 'parts'): Record<string, unknown> | undefined {
  if (value === undefined || value === null) return undefined
  const record = asObject(value, `field "${label}"`)
  for (const [docId, entry] of Object.entries(record)) {
    if (typeof entry === 'string') continue
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new McpInvalidParams(`field "${label}.${docId}" must be a part or assembly docHash string or an object with a "doc" field`)
    }
    const fields = Object.keys(entry)
    if (!('doc' in entry)) {
      throw new McpInvalidParams(`field "${label}.${docId}" must be a part or assembly docHash string or an object with a "doc" field`)
    }
    for (const key of fields) {
      if (key !== 'doc') throw new McpInvalidParams(`field "${label}.${docId}" has unknown field "${key}"`)
    }
  }
  return record
}

function readKind(value: unknown): 'part' | 'assembly' | 'drawing' | undefined {
  if (value === undefined) return undefined
  if (value !== 'part' && value !== 'assembly' && value !== 'drawing') {
    throw new McpInvalidParams('field "kind" must be "part", "assembly" or "drawing"')
  }
  return value
}

function readSources(value: unknown): object | undefined {
  return readParts(value, 'sources')
}

function readDetail(value: unknown): AssemblyDetail | undefined {
  if (value === undefined) return undefined
  if (!(ASSEMBLY_DETAILS as readonly unknown[]).includes(value)) {
    throw new McpInvalidParams(`field "detail" must be one of ${ASSEMBLY_DETAILS.map(d => `"${d}"`).join(', ')}`)
  }
  return value as AssemblyDetail
}

function readMutationType(value: unknown): string | string[] | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    const out: string[] = []
    for (const [index, entry] of value.entries()) {
      if (typeof entry !== 'string') throw new McpInvalidParams(`field "type[${index}]" must be a string`)
      out.push(entry)
    }
    return out
  }
  throw new McpInvalidParams('field "type" must be a string or an array of strings')
}

function readMutationDetail(value: unknown): MutationDetail | undefined {
  if (value === undefined) return undefined
  if (!(MUTATION_DETAILS as readonly unknown[]).includes(value)) {
    throw new McpInvalidParams(`field "detail" must be one of ${MUTATION_DETAILS.map(d => `"${d}"`).join(', ')}`)
  }
  return value as MutationDetail
}

// Select's own enum, not a superset of the assembly values: an assembly
// spelling such as "summary" is refused by name rather than silently accepted.
function readSelectDetail(value: unknown): SelectDetail | undefined {
  if (value === undefined) return undefined
  if (!(SELECT_DETAILS as readonly unknown[]).includes(value)) {
    throw new McpInvalidParams(`field "detail" must be one of ${SELECT_DETAILS.map(d => `"${d}"`).join(', ')}`)
  }
  return value as SelectDetail
}

// Reject unknown fields by name: the inputSchema is additionalProperties false
// on every tool, so a typo must fail here rather than be silently ignored.
function rejectUnknown(record: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) throw new McpInvalidParams(`unknown field "${key}"`)
  }
}

function optionalBoolean(value: unknown, name: string): boolean | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') throw new McpInvalidParams(`field "${name}" must be a boolean`)
  return value
}

function optionalDocHash(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length === 0) {
    throw new McpInvalidParams('field "docHash" must be a non-empty string')
  }
  return value
}

// `run` starts fresh when given neither, so only the both-present case is
// invalid there; every other doc-taking tool needs exactly one of the two.
function readDocArguments(
  record: { [key: string]: unknown },
  mode: 'run' | 'exactly-one',
): McpDocArguments {
  const doc = record.doc === undefined ? undefined : asObject(record.doc, 'field "doc"')
  const docHash = optionalDocHash(record.docHash)
  const count = (doc === undefined ? 0 : 1) + (docHash === undefined ? 0 : 1)
  if (mode === 'exactly-one' && count !== 1) {
    throw new McpInvalidParams('pass exactly one of "doc" or "docHash"')
  }
  if (mode === 'run' && count === 2) {
    throw new McpInvalidParams('pass at most one of "doc" or "docHash"')
  }
  return {
    ...(doc !== undefined && { doc }),
    ...(docHash !== undefined && { docHash }),
  }
}

function parseRunArgs(raw: unknown): McpRunRequest {
  const record = asObject(raw ?? {}, 'arguments')
  rejectUnknown(record, ['doc', 'docHash', 'kind', 'parts', 'sources', 'steps', 'docId', 'files', 'returnDoc', 'featureDeltas', 'frames', 'out', 'detail'])
  if (!Array.isArray(record.steps)) throw new McpInvalidParams('field "steps" must be an array')
  for (const [index, step] of record.steps.entries()) asObject(step, `field "steps[${index}]"`)
  const returnDoc = optionalBoolean(record.returnDoc, 'returnDoc')
  const featureDeltas = record.featureDeltas
  if (featureDeltas !== undefined && featureDeltas !== 'all') {
    throw new McpInvalidParams('field "featureDeltas" must be "all" when present')
  }
  const frames = record.frames
  if (frames !== undefined && frames !== 'all') {
    throw new McpInvalidParams('field "frames" must be "all" when present')
  }
  const out = optionalString(record.out, 'out')
  const kind = readKind(record.kind)
  if (kind !== undefined && (record.doc !== undefined || record.docHash !== undefined)) {
    throw new McpInvalidParams('field "kind" only applies to a fresh document; pass doc or docHash to continue one')
  }
  const parts = readParts(record.parts)
  const sources = readSources(record.sources)
  const detail = readDetail(record.detail)
  return {
    ...readDocArguments(record, 'run'),
    ...(detail !== undefined && { detail }),
    ...(kind !== undefined && { kind }),
    ...(parts !== undefined && { parts }),
    ...(sources !== undefined && { sources }),
    steps: record.steps,
    ...(optionalString(record.docId, 'docId') !== undefined && { docId: record.docId as string }),
    files: readFiles(record.files),
    ...(returnDoc !== undefined && { returnDoc }),
    ...(featureDeltas !== undefined && { featureDeltas }),
    ...(frames !== undefined && { frames }),
    ...(out !== undefined && { out }),
  }
}

export function parseMeasureArgs(raw: unknown): McpMeasureRequest {
  const record = asObject(raw ?? {}, 'arguments')
  rejectUnknown(record, ['doc', 'docHash', 'kind', 'parts', 'sources', 'docId', 'files', 'detail', 'between', 'flat'])
  const parts = readParts(record.parts)
  const sources = readSources(record.sources)
  const kind = readKind(record.kind)
  const detail = readDetail(record.detail)
  const between = readBetween(record.between)
  const flat = readFlat(record.flat, between !== undefined)
  return {
    ...readDocArguments(record, 'exactly-one'),
    ...(kind !== undefined && { kind }),
    ...(detail !== undefined && { detail }),
    ...(parts !== undefined && { parts }),
    ...(sources !== undefined && { sources }),
    ...(between !== undefined && { between }),
    ...(flat !== undefined && { flat }),
    ...(optionalString(record.docId, 'docId') !== undefined && { docId: record.docId as string }),
    files: readFiles(record.files),
  }
}

/** The `render` arguments: a document and its kind, the named view, the pixel
 *  size and an optional output copy. Defaults land in the parsed request so the
 *  op always reads concrete view, width and height. */
export function parseRenderArgs(raw: unknown): McpRenderRequest {
  const record = asObject(raw ?? {}, 'arguments')
  rejectUnknown(record, [
    'doc', 'docHash', 'kind', 'parts', 'sources', 'docId', 'files', 'view', 'width', 'height', 'out',
  ])
  const docArguments = readDocArguments(record, 'exactly-one')
  const parts = readParts(record.parts)
  const sources = readSources(record.sources)
  const kind = readKind(record.kind)
  let view: RenderView = 'home'
  if (record.view !== undefined) {
    if (typeof record.view !== 'string' || !(RENDER_VIEWS as readonly unknown[]).includes(record.view)) {
      throw new McpInvalidParams(
        `field "view" must be one of ${RENDER_VIEWS.map(name => `"${name}"`).join(', ')}`,
      )
    }
    view = record.view as RenderView
  }
  const readSize = (value: unknown, name: 'width' | 'height', fallback: number): number => {
    if (value === undefined) return fallback
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      throw new McpInvalidParams(`field "${name}" must be an integer`)
    }
    if (value < 1 || value > 1600) {
      throw new McpInvalidParams(`field "${name}" must be between 1 and 1600`)
    }
    return value
  }
  const width = readSize(record.width, 'width', 800)
  const height = readSize(record.height, 'height', 600)
  if (width * height > 1_600_000) {
    throw new McpInvalidParams('field "width" * "height" must be at most 1600000')
  }
  const out = optionalString(record.out, 'out')
  return {
    ...docArguments,
    ...(kind !== undefined && { kind }),
    ...(parts !== undefined && { parts }),
    ...(sources !== undefined && { sources }),
    view,
    width,
    height,
    ...(out !== undefined && { out }),
    ...(optionalString(record.docId, 'docId') !== undefined && { docId: record.docId as string }),
    files: readFiles(record.files),
  }
}

/** The `flat` argument: a part body by `face`, or an assembly instance by
 *  `instance` (its `face` names an untracked imported body), plus optional K,
 *  thickness and outline. It cannot be combined with `between`. */
function readFlat(
  raw: unknown,
  hasBetween: boolean,
): { face?: string; instance?: string; k?: number; thickness?: number; outline?: boolean } | undefined {
  if (raw === undefined) return undefined
  if (hasBetween) throw new McpInvalidParams('field "flat" cannot be combined with "between"')
  const obj = requiredObject(raw, 'flat')
  rejectUnknown(obj, ['face', 'instance', 'k', 'thickness', 'outline'])
  const face = optionalString(obj.face, 'flat.face')
  const instance = optionalString(obj.instance, 'flat.instance')
  if (face === undefined && instance === undefined) {
    throw new McpInvalidParams('field "flat.face" (a part) or "flat.instance" (an assembly) is required')
  }
  const k = optionalPositive(obj.k, 'flat.k')
  const thickness = optionalPositive(obj.thickness, 'flat.thickness')
  if (obj.outline !== undefined && typeof obj.outline !== 'boolean') {
    throw new McpInvalidParams('field "flat.outline" must be a boolean')
  }
  return {
    ...(face !== undefined && { face }),
    ...(instance !== undefined && { instance }),
    ...(k !== undefined && { k }),
    ...(thickness !== undefined && { thickness }),
    ...(obj.outline === true && { outline: true }),
  }
}

/** The `between` argument: one or two selection queries. */
function readBetween(raw: unknown): string[] | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw)) throw new McpInvalidParams('field "between" must be an array of 1 or 2 selection queries')
  if (raw.length < 1 || raw.length > 2) {
    throw new McpInvalidParams('field "between" takes one query for a single pick or two for a pair')
  }
  const out = raw.map((entry, index) => {
    if (typeof entry !== 'string' || entry === '') {
      throw new McpInvalidParams(`field "between[${index}]" must be a non-empty selection query`)
    }
    return entry
  })
  return out
}

function parseCompareArgs(raw: unknown): McpCompareRequest {
  const record = asObject(raw ?? {}, 'arguments')
  rejectUnknown(record, ['doc', 'docHash', 'parts', 'reference', 'referencePath', 'docId', 'files'])
  const docArguments = readDocArguments(record, 'exactly-one')
  const referencePath = optionalString(record.referencePath, 'referencePath')
  if (referencePath !== undefined && record.reference !== undefined) {
    throw new McpInvalidParams('pass exactly one of "reference" or "referencePath"')
  }
  if (referencePath === undefined && record.reference === undefined) {
    throw new McpInvalidParams('pass exactly one of "reference" or "referencePath"')
  }
  let reference: TranslationReference | undefined
  if (record.reference !== undefined) {
    const referenceRaw = requiredObject(record.reference, 'reference')
    try {
      // The same validator the corpus and the CLI use, so a malformed reference
      // is invalid params here rather than a tool error after a build.
      reference = parseReference('reference', JSON.stringify(referenceRaw))
    } catch (e) {
      throw new McpInvalidParams(`field "reference": ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  const parts = readParts(record.parts)
  return {
    ...docArguments,
    ...(parts !== undefined && { parts }),
    ...(reference !== undefined && { reference }),
    ...(referencePath !== undefined && { referencePath }),
    ...(optionalString(record.docId, 'docId') !== undefined && { docId: record.docId as string }),
    files: readFiles(record.files),
  }
}

function parseExportArgs(raw: unknown): McpExportRequest {
  const record = asObject(raw ?? {}, 'arguments')
  rejectUnknown(record, ['doc', 'docHash', 'kind', 'parts', 'sources', 'format', 'out', 'sheet', 'layers', 'body', 'face', 'flat', 'docId', 'files', 'detail'])
  const docArguments = readDocArguments(record, 'exactly-one')
  const kind = readKind(record.kind)
  const format = record.format
  if (
    format !== 'step' &&
    format !== 'stl' &&
    format !== 'dxf_flat' &&
    format !== 'svg' &&
    format !== 'pdf' &&
    format !== 'dxf'
  ) {
    throw new McpInvalidParams(
      'field "format" must be "step", "stl", "dxf_flat", "svg", "pdf" or "dxf"',
    )
  }
  const out = record.out
  if (typeof out !== 'string' || out.length === 0) throw new McpInvalidParams('field "out" must be a non-empty string')
  const part = optionalString(record.body, 'body')
  const face = optionalString(record.face, 'face')
  const sheet = optionalString(record.sheet, 'sheet')
  if (sheet !== undefined && format !== 'svg' && format !== 'dxf') {
    throw new McpInvalidParams('field "sheet" applies to format "svg" or "dxf" only')
  }
  let layers: string[] | undefined
  if (record.layers !== undefined) {
    if (format !== 'dxf') {
      throw new McpInvalidParams('field "layers" applies to format "dxf" only')
    }
    // The same shape rule as import_dxf's layer filter: a non-empty list of
    // non-empty names. Names are trimmed here, because the Rust filter
    // matches case-insensitively without trimming.
    if (!Array.isArray(record.layers)) {
      throw new McpInvalidParams('field "layers" must be a list of layer names')
    }
    if (record.layers.length === 0) {
      throw new McpInvalidParams('field "layers" must name at least one layer; omit it to export every layer')
    }
    layers = record.layers.map((name, index) => {
      if (typeof name !== 'string' || name.trim().length === 0) {
        throw new McpInvalidParams(`field "layers[${index}]" must be a non-empty layer name`)
      }
      return name.trim()
    })
  }
  if (record.flat !== undefined && typeof record.flat !== 'boolean') {
    throw new McpInvalidParams('field "flat" must be a boolean')
  }
  if (record.flat === true && format !== 'step') {
    throw new McpInvalidParams('field "flat" applies to format "step" only')
  }
  if (face !== undefined && format !== 'dxf_flat') {
    throw new McpInvalidParams('field "face" applies to a flat DXF export (format "dxf_flat") only')
  }
  if (format === 'dxf_flat' && face !== undefined && part !== undefined) {
    throw new McpInvalidParams('pass "body" or "face" for a flat export, not both')
  }
  const parts = readParts(record.parts)
  const sources = readSources(record.sources)
  const detail = readDetail(record.detail)
  return {
    ...docArguments,
    ...(kind !== undefined && { kind }),
    ...(parts !== undefined && { parts }),
    ...(sources !== undefined && { sources }),
    format,
    out,
    ...(sheet !== undefined && { sheet }),
    ...(layers !== undefined && { layers }),
    ...(part !== undefined && { body: part }),
    ...(face !== undefined && { face }),
    ...(record.flat === true && { flat: true }),
    ...(detail !== undefined && { detail }),
    ...(optionalString(record.docId, 'docId') !== undefined && { docId: record.docId as string }),
    files: readFiles(record.files),
  }
}

function parseSelectArgs(raw: unknown): McpSelectRequest {
  const record = asObject(raw ?? {}, 'arguments')
  rejectUnknown(record, ['doc', 'docHash', 'kind', 'sources', 'selector', 'detail', 'docId', 'files'])
  const docArguments = readDocArguments(record, 'exactly-one')
  const kind = readKind(record.kind)
  const detail = readSelectDetail(record.detail)
  const sources = readSources(record.sources)
  if (kind === 'drawing') {
    const selectorRaw = requiredObject(record.selector, 'selector')
    rejectUnknown(selectorRaw, ['view', 'source', 'visible', 'orientation', 'extreme', 'longest', 'radius', 'instance'])
    const drawing = readDrawingPredicate(selectorRaw)
    return {
      ...docArguments,
      kind,
      ...(sources !== undefined && { sources }),
      drawing,
      ...(detail !== undefined && { detail }),
      ...(optionalString(record.docId, 'docId') !== undefined && { docId: record.docId as string }),
      files: readFiles(record.files),
    }
  }
  if (record.kind !== undefined) {
    throw new McpInvalidParams('field "kind" on select must be "drawing"; a part or assembly select takes no kind')
  }
  const selectorRaw = requiredObject(record.selector, 'selector')
  let selector: Selector
  try {
    selector = validateSelector(selectorRaw)
  } catch (e) {
    throw new McpInvalidParams(`field "selector": ${e instanceof Error ? e.message : String(e)}`)
  }
  return {
    ...docArguments,
    selector,
    ...(detail !== undefined && { detail }),
    ...(optionalString(record.docId, 'docId') !== undefined && { docId: record.docId as string }),
    files: readFiles(record.files),
  }
}

function readDrawingPredicate(record: { [key: string]: unknown }): DrawingAnchorPredicateInput {
  const view = record.view
  if (typeof view !== 'string' || view === '') {
    throw new McpInvalidParams('field "selector.view" must name a view id')
  }
  if (record.visible !== undefined && typeof record.visible !== 'boolean') {
    throw new McpInvalidParams('field "selector.visible" must be a boolean')
  }
  const source = optionalString(record.source, 'selector.source')
  if (source !== undefined && !['edge', 'circle', 'vertex', 'outline'].includes(source)) {
    throw new McpInvalidParams('field "selector.source" must be "edge", "circle", "vertex" or "outline"')
  }
  const orientation = optionalString(record.orientation, 'selector.orientation')
  if (orientation !== undefined && orientation !== 'horizontal' && orientation !== 'vertical') {
    throw new McpInvalidParams('field "selector.orientation" must be "horizontal" or "vertical"')
  }
  const extreme = optionalString(record.extreme, 'selector.extreme')
  if (extreme !== undefined && !['x_min', 'x_max', 'y_min', 'y_max'].includes(extreme)) {
    throw new McpInvalidParams('field "selector.extreme" must be "x_min", "x_max", "y_min" or "y_max"')
  }
  const longest = record.longest
  if (longest !== undefined && typeof longest !== 'boolean') {
    throw new McpInvalidParams('field "selector.longest" must be a boolean')
  }
  const radius = record.radius
  if (radius !== undefined && (typeof radius !== 'number' || !Number.isFinite(radius))) {
    throw new McpInvalidParams('field "selector.radius" must be a number')
  }
  const instance = optionalString(record.instance, 'selector.instance')
  return {
    view,
    ...(source !== undefined && { source: source as DrawingAnchorPredicateInput['source'] }),
    ...(record.visible === true || record.visible === false ? { visible: record.visible } : {}),
    ...(orientation !== undefined && { orientation: orientation as 'horizontal' | 'vertical' }),
    ...(extreme !== undefined && { extreme: extreme as DrawingAnchorPredicateInput['extreme'] }),
    ...(longest === true || longest === false ? { longest } : {}),
    ...(radius !== undefined && { radius: radius as number }),
    ...(instance !== undefined && { instance }),
  }
}

async function callTool(ops: McpCadOps, name: string, args: unknown): Promise<McpToolResult> {
  switch (name) {
    case 'commands': {
      const record = asObject(args ?? {}, 'arguments')
      rejectUnknown(record, ['kind'])
      return { payload: await ops.commands(readKind(record.kind) ?? 'part') }
    }
    case 'mutations': {
      const record = asObject(args ?? {}, 'arguments')
      rejectUnknown(record, ['kind', 'family', 'type', 'detail'])
      const kind = readKind(record.kind)
      const family = optionalString(record.family, 'family')
      const type = readMutationType(record.type)
      const detail = readMutationDetail(record.detail)
      // The drawing catalog is a separate generated document, so it is served
      // as its own slice rather than folded into the part/assembly families.
      if (kind === 'drawing' || family === 'drawing') {
        if (kind !== undefined && kind !== 'drawing') {
          throw new McpInvalidParams(`family "drawing" does not belong to kind "${kind}"`)
        }
        if (family !== undefined && family !== 'drawing') {
          throw new McpInvalidParams(`unknown drawing family "${family}"; valid drawing families: drawing`)
        }
        const drawing = filterDrawingCatalog({
          ...(type !== undefined && { type }),
          ...(detail !== undefined && { detail }),
        })
        if (!drawing.ok) throw new McpInvalidParams(drawing.error)
        return { payload: { ok: true, ...drawing.payload } }
      }
      const filtered = filterMutationCatalog(mutationCatalogPayload(), {
        ...(kind && { kind }),
        ...(family && { family }),
        ...(type !== undefined && { type }),
        ...(detail !== undefined && { detail }),
      })
      if (!filtered.ok) throw new McpInvalidParams(filtered.error)
      return { payload: { ok: true, ...filtered.payload } }
    }
    case 'run': return { payload: await ops.run(parseRunArgs(args)) }
    case 'measure': return { payload: await ops.measure(parseMeasureArgs(args)) }
    case 'compare': return { payload: await ops.compare(parseCompareArgs(args)) }
    case 'export': return { payload: await ops.export(parseExportArgs(args)) }
    case 'select': return { payload: await ops.select(parseSelectArgs(args)) }
    case 'render': return ops.render(parseRenderArgs(args))
    default: throw new McpInvalidParams(`unknown tool "${name}"`)
  }
}

function negotiatedProtocolVersion(params: unknown): string {
  const requested = (params as { protocolVersion?: unknown } | undefined)?.protocolVersion
  return typeof requested === 'string' && KNOWN_PROTOCOL_VERSIONS.includes(requested)
    ? requested
    : DEFAULT_PROTOCOL_VERSION
}

export function createMcpServer<O = McpCadOps>(ops: O, config: McpServerConfig<O> = {}): McpServer {
  const tools = config.tools ?? MCP_TOOLS
  const resourcesMode = config.resources ?? 'headless'
  const instructions = config.instructions ?? SERVER_INSTRUCTIONS
  const serverName = config.serverName ?? SERVER_NAME
  const dispatch = config.dispatch
    ?? ((o: O, name: string, args: unknown) => callTool(o as McpCadOps, name, args))
  async function handle(message: unknown): Promise<JsonRpcResponse | null> {
    if (typeof message !== 'object' || message === null || Array.isArray(message)) {
      return failure(null, -32600, 'invalid request: expected a JSON-RPC object')
    }
    const request = message as { id?: JsonRpcId; method?: unknown; params?: unknown }
    if (typeof request.method !== 'string') {
      // A message carrying result or error is a response to a request this
      // server never made; it is not a request and gets no answer.
      if ('result' in request || 'error' in request) return null
      return request.id === undefined ? null : failure(request.id, -32600, 'invalid request: missing method')
    }
    const id = request.id === undefined ? null : request.id
    const isNotification = request.id === undefined
    const methodNotFound = (): JsonRpcResponse | null =>
      isNotification ? null : failure(id, -32601, `unknown method "${request.method}"`)
    try {
      switch (request.method) {
        case 'initialize':
          return isNotification ? null : success(id, {
            protocolVersion: negotiatedProtocolVersion(request.params),
            capabilities: resourcesMode === 'none' ? { tools: {} } : { tools: {}, resources: {} },
            serverInfo: { name: serverName, version: SERVER_VERSION },
            instructions,
          })
        case 'notifications/initialized':
          return null
        case 'ping':
          return isNotification ? null : success(id, {})
        case 'tools/list':
          return isNotification ? null : success(id, { tools })
        case 'resources/list':
          if (resourcesMode === 'none') return methodNotFound()
          return isNotification ? null : success(id, { resources: MCP_RESOURCES })
        case 'resources/templates/list':
          if (resourcesMode === 'none') return methodNotFound()
          return isNotification ? null : success(id, {
            resourceTemplates: [{
              uriTemplate: MCP_DOC_RESOURCE_TEMPLATE,
              name: 'document-by-hash',
              description: `The full document behind a reply docHash, as JSON (a part document, an assembly with its parts, or a drawing). Unknown hashes are an invalid-params error naming the ${DOC_HANDLE_CAPACITY}-document bound.`,
              mimeType: 'application/json',
            }],
          })
        case 'resources/read': {
          if (resourcesMode === 'none') return methodNotFound()
          if (isNotification) return null
          const params = asObject(request.params ?? {}, 'params')
          const uri = params.uri
          if (typeof uri !== 'string') throw new McpInvalidParams('resources/read needs a resource uri')
          if (uri.startsWith(MCP_DOC_RESOURCE_PREFIX)) {
            const docHash = uri.slice(MCP_DOC_RESOURCE_PREFIX.length)
            if (docHash.length === 0) {
              throw new McpInvalidParams(`document resource needs a hash: ${MCP_DOC_RESOURCE_TEMPLATE}`)
            }
            const text = (ops as McpCadOps).documentText(docHash)
            if (text === null) {
              throw new McpInvalidParams(
                `unknown docHash "${docHash}" (the server keeps the last ${DOC_HANDLE_CAPACITY} documents; run again to mint one)`,
              )
            }
            return success(id, { contents: [{ uri, mimeType: 'application/json', text }] })
          }
          if (uri !== PART_DOC_SCHEMA_URI
            && uri !== ASSEMBLY_DOC_SCHEMA_URI
            && uri !== DRAWING_DOC_SCHEMA_URI
            && uri !== MUTATION_CATALOG_URI
            && uri !== DRAWING_MUTATION_CATALOG_URI) {
            throw new McpInvalidParams(`unknown resource uri "${uri}"`)
          }
          if (uri === DRAWING_DOC_SCHEMA_URI) {
            return success(id, {
              contents: [{ uri, mimeType: 'application/schema+json', text: DRAWING_DOC_SCHEMA_TEXT }],
            })
          }
          if (uri === DRAWING_MUTATION_CATALOG_URI) {
            return success(id, {
              contents: [{ uri, mimeType: 'application/json', text: DRAWING_MUTATION_CATALOG_TEXT }],
            })
          }
          if (uri === MUTATION_CATALOG_URI) {
            return success(id, {
              contents: [{
                uri,
                mimeType: 'application/json',
                text: JSON.stringify(mutationCatalogPayload(), null, 1),
              }],
            })
          }
          if (uri === ASSEMBLY_DOC_SCHEMA_URI) {
            return success(id, {
              contents: [{ uri, mimeType: 'application/schema+json', text: (ops as McpCadOps).assemblyDocSchema() }],
            })
          }
          return success(id, {
            contents: [{ uri, mimeType: 'application/schema+json', text: (ops as McpCadOps).partDocSchema() }],
          })
        }
        case 'tools/call': {
          if (isNotification) return null
          const params = asObject(request.params ?? {}, 'params')
          const name = params.name
          if (typeof name !== 'string') throw new McpInvalidParams('tools/call needs a tool name')
          let result: McpToolResult
          try {
            result = await dispatch(ops, name, params.arguments)
          } catch (e) {
            // A user error the op raised (a bad body id, an unreadable input
            // path) is a tool failure, not a server bug: answer it in the
            // payload so the client sees isError and a fixable message.
            if (!(e instanceof McpToolError)) throw e
            result = { payload: { ok: false, error: e.message } }
          }
          const content: McpContentBlock[] = [{
            type: 'text',
            text: JSON.stringify(result.payload, null, 1),
          }]
          // An image block rides only a successful payload, after the text
          // block; existing tools never produce one.
          if (result.image !== undefined && result.payload.ok === true) {
            content.push({ type: 'image', data: result.image.data, mimeType: result.image.mimeType })
          }
          return success(id, {
            content,
            ...(result.payload.ok === false && { isError: true }),
          })
        }
        default:
          return isNotification ? null : failure(id, -32601, `unknown method "${request.method}"`)
      }
    } catch (e) {
      if (e instanceof McpInvalidParams) return isNotification ? null : failure(id, -32602, e.message)
      // An ops bug must not kill the loop: report it and keep serving.
      return isNotification ? null : failure(id, -32603, e instanceof Error ? e.message : String(e))
    }
  }

  return {
    handle,
    handleLine: async (line: string): Promise<string | null> => {
      let message: unknown
      try {
        message = JSON.parse(line)
      } catch {
        return JSON.stringify(failure(null, -32700, 'parse error'))
      }
      const response = await handle(message)
      return response === null ? null : JSON.stringify(response)
    },
  }
}
