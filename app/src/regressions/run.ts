/**
 * The regression runner: build one case through the real kernel once and turn
 * the live result into readable failing rows.
 *
 * The build is `buildAndMeasureLocally` (one pass for both the per-feature
 * solve statuses and the final body measures), so a case never pays two
 * builds. A failure is data: the runner returns `issues`, each shaped
 * `<check>: ours=<live> expected=<checks.json>`; the suite formats them as
 * `<case>/<check>: ours=... expected=...`. The checks are the readable part;
 * `snapshot.json`, when present, keeps the older per-body face/edge fingerprint
 * diff that measures alone would miss.
 */

import { buildAndMeasureLocally } from '@/kernel/solveLocally'
import { compareMeasures } from '@/kernel/occ/measureTolerance'
import { partSpecFromText } from '@/utils/partExport'
import { buildBaselineBody } from '@/wasm-kernel/baselineBody'
import type { MeasureRecord } from '@/kernel/occ/measure'
import type {
  RegressionCase,
  RegressionChecks,
  RegressionSnapshot,
  RegressionSnapshotPart,
} from './corpus'

export interface RegressionIssue {
  // The check within the case, e.g. `volume`, `features/<id>`,
  // `snapshot/<body>/face_hashes`.
  check: string
  ours: string
  expected: string
}

export interface RegressionBuild {
  measures: MeasureRecord
  statuses: Record<string, string>
  details: Record<string, string>
  snapshot: RegressionSnapshot
}

export interface RegressionRun extends RegressionBuild {
  issues: RegressionIssue[]
  // Rows the case reports but does not enforce (`topology: report`). They never
  // fail a case; the suite prints them as warnings.
  warnings: RegressionIssue[]
  pass: boolean
}

function formatValue(value: unknown): string {
  return Array.isArray(value) ? `[${value.join(', ')}]` : String(value)
}

/** The recipe's feature ids, the keys `features.except` may name. */
export function recipeFeatureIds(doc: Record<string, unknown>): string[] {
  const features = (doc.features as Array<Record<string, unknown>> | undefined) ?? []
  return features
    .map((feature) => feature.id)
    .filter((id): id is string => typeof id === 'string' && id !== '')
}

/** Build one case from its recipe and reduce the bodies to the snapshot shape.
 *  `names` also freezes each body's construction names; it is opt-in per case,
 *  because a case that only wants geometry fingerprints stays smaller and a
 *  regen never adds the fields a case did not ask for. */
export async function buildRegression(
  name: string,
  recipe: string,
  options: { names?: boolean } = {},
): Promise<RegressionBuild> {
  const doc = partSpecFromText(recipe)
  const built = await buildAndMeasureLocally(doc)
  if (built === null) {
    throw new Error(`regressions/${name}: buildAndMeasureLocally returned null (OCC.js unavailable?)`)
  }

  const statuses: Record<string, string> = {}
  const details: Record<string, string> = {}
  for (const [fid, result] of Object.entries(built.response.result)) {
    const row = result as Record<string, unknown> | null
    if (row === null || typeof row !== 'object') continue
    if (typeof row.status === 'string') statuses[fid] = row.status
    if (typeof row.exception === 'string' && row.exception !== '') details[fid] = row.exception
    else if (typeof row.solver_warning === 'string' && row.solver_warning !== '') details[fid] = row.solver_warning
  }

  const parts: Record<string, RegressionSnapshotPart> = {}
  for (const [bid, body] of Object.entries(built.response.bodies)) {
    const row = body as Record<string, unknown>
    const golden = buildBaselineBody(bid, row)
    // The construction names, sorted and nulls dropped: the same shape the
    // hashes pin, but for the naming transfer itself. Face names ride on the
    // mesh (one per rendered face); edge names on the body row.
    const namesOf = (list: unknown): string[] | undefined => {
      if (!Array.isArray(list)) return undefined
      return list.filter((name): name is string => typeof name === 'string').sort()
    }
    const mesh = row.mesh as { face_uuids?: unknown } | undefined
    const faceNames = options.names === true ? namesOf(mesh?.face_uuids) : undefined
    const edgeNames = options.names === true ? namesOf(row.edge_uuids) : undefined
    parts[bid] = {
      created_by: golden.created_by,
      modified_by: golden.modified_by,
      face_hashes: golden.face_hashes,
      edge_hashes: golden.edge_hashes,
      ...(faceNames !== undefined && { face_names: faceNames }),
      ...(edgeNames !== undefined && { edge_names: edgeNames }),
    }
  }
  return { measures: built.measures, statuses, details, snapshot: { bodies: parts } }
}

function sorted(values: readonly string[]): string[] {
  return [...values].sort()
}

function sameSorted(a: readonly string[], b: readonly string[]): boolean {
  const left = sorted(a)
  const right = sorted(b)
  return left.length === right.length && left.every((value, i) => value === right[i])
}

function hashSetIssue(check: string, ours: readonly string[], expected: readonly string[]): RegressionIssue | null {
  if (sameSorted(ours, expected)) return null
  const oursSet = new Set(ours)
  const expectedSet = new Set(expected)
  const extra = [...oursSet].filter((hash) => !expectedSet.has(hash)).length
  const missing = [...expectedSet].filter((hash) => !oursSet.has(hash)).length
  return {
    check,
    ours: `${ours.length} hashes (${extra} extra)`,
    expected: `${expected.length} hashes (${missing} missing)`,
  }
}

function snapshotIssues(ours: RegressionSnapshot, expected: RegressionSnapshot): RegressionIssue[] {
  const issues: RegressionIssue[] = []
  const ids = [...new Set([...Object.keys(ours.bodies), ...Object.keys(expected.bodies)])].sort()
  for (const id of ids) {
    const live = ours.bodies[id]
    const want = expected.bodies[id]
    if (live === undefined) {
      issues.push({ check: `snapshot/${id}`, ours: 'missing', expected: 'present' })
      continue
    }
    if (want === undefined) {
      issues.push({ check: `snapshot/${id}`, ours: 'present', expected: 'missing' })
      continue
    }
    if (live.created_by !== want.created_by) {
      issues.push({ check: `snapshot/${id}/created_by`, ours: live.created_by, expected: want.created_by })
    }
    if (!sameSorted(live.modified_by, want.modified_by)) {
      issues.push({
        check: `snapshot/${id}/modified_by`,
        ours: formatValue(sorted(live.modified_by)),
        expected: formatValue(sorted(want.modified_by)),
      })
    }
    for (const field of ['face_hashes', 'edge_hashes'] as const) {
      const issue = hashSetIssue(`snapshot/${id}/${field}`, live[field], want[field])
      if (issue !== null) issues.push(issue)
    }
    // Names are pinned only by a case that states them; the geometry fingerprints
    // above stay the default contract.
    for (const field of ['face_names', 'edge_names'] as const) {
      if (want[field] === undefined) continue
      const issue = hashSetIssue(`snapshot/${id}/${field}`, live[field] ?? [], want[field])
      if (issue !== null) issues.push(issue)
    }
  }
  return issues
}

/** Compare one live build against a case's checks; pure, no kernel. */
export function regressionIssues(
  checks: RegressionChecks,
  recipeFeatureIdsInRecipe: readonly string[],
  build: RegressionBuild,
): RegressionIssue[] {
  return regressionMeasureRows(checks, build)
    .filter((row) => row.enforced)
    .map((row) => ({ check: row.check, ours: row.ours, expected: row.expected }))
    .concat(regressionFeatureIssues(checks, recipeFeatureIdsInRecipe, build))
    .concat(regressionWarningIssues(checks, build))
}

/**
 * Rows the case states in `report` topology mode. They are compared but not
 * enforced, so the suite prints them as warnings rather than dropping them.
 */
export function regressionWarnings(
  checks: RegressionChecks,
  build: RegressionBuild,
): RegressionIssue[] {
  return regressionMeasureRows(checks, build)
    .filter((row) => !row.enforced)
    .map((row) => ({ check: row.check, ours: row.ours, expected: row.expected }))
}

interface ComparedRow {
  check: string
  ours: string
  expected: string
  enforced: boolean
}

function regressionMeasureRows(checks: RegressionChecks, build: RegressionBuild): ComparedRow[] {
  const measured = compareMeasures(build.measures, checks.measures, {
    tolerance: checks.tolerance,
    topology: checks.topology,
  })
  const rows: ComparedRow[] = []
  for (const row of measured.rows) {
    if (row.within) continue
    rows.push({
      check: row.measure,
      ours: formatValue(row.ours),
      expected: formatValue(row.theirs),
      enforced: row.enforced,
    })
  }
  return rows
}

function regressionFeatureIssues(
  checks: RegressionChecks,
  recipeFeatureIdsInRecipe: readonly string[],
  build: RegressionBuild,
): RegressionIssue[] {
  const issues: RegressionIssue[] = []
  for (const id of recipeFeatureIdsInRecipe) {
    const expected = checks.features.except?.[id] ?? checks.features.default
    const live = build.statuses[id]
    if (live === undefined) {
      const detail = build.details[id]
      issues.push({
        check: `features/${id}`,
        ours: detail === undefined ? 'missing' : `missing (${detail})`,
        expected,
      })
    } else if (live !== expected) {
      const detail = build.details[id]
      issues.push({
        check: `features/${id}`,
        ours: detail === undefined ? live : `${live} (${detail})`,
        expected,
      })
    }
  }
  return issues
}

/**
 * The readable warning checks: each named feature's solve text (its warning or,
 * for a failed row, its exception) must contain the stated substring. This is
 * what pins WHY a case looks the way it does, not only that its measures match.
 */
function regressionWarningIssues(checks: RegressionChecks, build: RegressionBuild): RegressionIssue[] {
  const rows: RegressionIssue[] = []
  for (const [id, needle] of Object.entries(checks.warnings ?? {})) {
    const detail = build.details[id]
    if (detail !== undefined && detail.includes(needle)) continue
    rows.push({
      check: `warnings/${id}`,
      ours: detail === undefined ? 'no warning' : detail,
      expected: `contains ${JSON.stringify(needle)}`,
    })
  }
  return rows
}

/** The cross-check the meta-test also applies: every id a case names must exist
 *  in its recipe. Shared by the in-process and child build paths. */
export function assertCaseFeatureIds(regressionCase: RegressionCase, featureIds: readonly string[]): void {
  const except = regressionCase.checks.features.except
  if (except !== undefined) {
    for (const id of Object.keys(except)) {
      if (!featureIds.includes(id)) {
        throw new Error(
          `regressions/${regressionCase.name}/checks.json.features.except.${id}: unknown feature id; ` +
          `the recipe has ${featureIds.length} feature(s): ${featureIds.join(', ')}`,
        )
      }
    }
  }
  for (const id of Object.keys(regressionCase.checks.warnings ?? {})) {
    if (!featureIds.includes(id)) {
      throw new Error(
        `regressions/${regressionCase.name}/checks.json.warnings.${id}: unknown feature id; ` +
        `the recipe has ${featureIds.length} feature(s): ${featureIds.join(', ')}`,
      )
    }
  }
}

/** Build and compare one case. */
export async function runRegressionCase(regressionCase: RegressionCase): Promise<RegressionRun> {
  const doc = partSpecFromText(regressionCase.recipe)
  const featureIds = recipeFeatureIds(doc)
  // Arm the same cross-check the meta-test applies to the real corpus.
  assertCaseFeatureIds(regressionCase, featureIds)

  const build = await buildRegression(regressionCase.name, regressionCase.recipe, {
    names: regressionCase.checks.names === true,
  })
  return compareRegressionBuild(regressionCase, featureIds, build)
}

/**
 * Compare one live build (from this process or from `heavyBuild.ts`'s child)
 * against the case's checks. Split out so a heavy case can build elsewhere and
 * still report its rows exactly like an in-process one.
 */
export function compareRegressionBuild(
  regressionCase: RegressionCase,
  featureIds: readonly string[],
  build: RegressionBuild,
): RegressionRun {
  const issues = regressionIssues(regressionCase.checks, featureIds, build)
  const warnings = regressionWarnings(regressionCase.checks, build)
  // The snapshot is diffed only when the case carries one; `loadRegressionCase`
  // already enforces `snapshot: true` <=> `snapshot.json`.
  if (regressionCase.snapshot !== null) {
    issues.push(...snapshotIssues(build.snapshot, regressionCase.snapshot))
  }
  return { ...build, issues, warnings, pass: issues.length === 0 }
}

/** Render failing rows as `<case>/<check>: ours=... expected=...`. */
export function issueLines(name: string, issues: readonly RegressionIssue[]): string[] {
  return issues.map((issue) => `${name}/${issue.check}: ours=${issue.ours} expected=${issue.expected}`)
}

/** `soft` warns, `hard` fails; `REGRESSION_SOFT=1` downgrades every case. */
export function regressionFailureIsSoft(severity: 'hard' | 'soft', softAll: boolean): boolean {
  return softAll || severity === 'soft'
}
