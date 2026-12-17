/**
 * The failure decision used to live inline in the feature tree behind a list of
 * feature kinds, so a kind nobody remembered to add could fail silently. These
 * tests pin the two things that replaced it: the answer depends on the RESULT,
 * never on the kind, and `status !== 'ok'` is not the rule.
 */
import { describe, it, expect } from 'vitest'
import { featureFailure } from '@/utils/core/featureFailure'
import { assemblyVerdict } from '@/utils/core/assemblyStatus'

describe('featureFailure', () => {
  it('reports no failure for a healthy result', () => {
    expect(featureFailure('ex1', { ex1: { status: 'ok', body_id: 'body_ex1' } }, {}))
      .toEqual({ failed: false, level: null, message: '' })
  })

  it('reports no failure when the feature has no result at all', () => {
    expect(featureFailure('ex1', {}, {}).failed).toBe(false)
    expect(featureFailure('ex1', undefined, undefined).failed).toBe(false)
    expect(featureFailure('ex1', { ex1: null }, {}).failed).toBe(false)
  })

  it('reports the exception a thrown leaf was caught with', () => {
    // kernel/builder.ts writes exactly this for EVERY kind that throws.
    expect(featureFailure('db1', { db1: { status: 'exception', exception: 'body not found' } }, {}))
      .toEqual({ failed: true, level: 'error', message: 'body not found' })
  })

  it('does not care which kind the result came from', () => {
    // The kinds the old kind list left out: delete_body, import_step, mirror,
    // sketch, plane. The result shape is identical, so the answer must be too.
    for (const fid of ['db1', 'imp1', 'mir1', 'sk1', 'pl1']) {
      const r = featureFailure(fid, { [fid]: { status: 'exception', exception: 'boom' } }, {})
      expect(r, fid).toEqual({ failed: true, level: 'error', message: 'boom' })
    }
  })

  it('treats a satisfiable sketch constraint status as a state, not a failure', () => {
    // A sketch NEVER returns 'ok' -- its status is its constraint level, so the
    // naive `status !== 'ok'` test reddened every sketch in the document.
    for (const status of ['fully_constrained', 'underconstrained']) {
      expect(featureFailure('sk1', { sk1: { status } }, {}).failed, status).toBe(false)
    }
  })

  it('marks an underconstrained sketch as a yellow warning with its DOF count', () => {
    // Free geometry is not good practice, so the row is yellow, but the sketch
    // still built: this is a warning, never the red of a failed feature and
    // never a failed export.
    const message = 'Underconstrained: 4 degrees of freedom. Free: l1, l2, l3, l4.'
    expect(featureFailure('sk1', { sk1: { status: 'underconstrained', solver_warning: message } }, {}))
      .toEqual({ failed: false, level: 'warning', message })
  })

  it('leaves a fully constrained sketch unmarked', () => {
    expect(featureFailure('sk1', { sk1: { status: 'fully_constrained', dof: 0 } }, {}))
      .toEqual({ failed: false, level: null, message: '' })
  })

  it('marks an overconstrained sketch as a hard error', () => {
    expect(featureFailure('sk1', { sk1: { status: 'overconstrained' } }, {}))
      .toEqual({ failed: true, level: 'error', message: 'the sketch is overconstrained' })
    // The culprit constraints the solve could not satisfy make the message
    // specific; a count is all a tree tooltip needs.
    expect(featureFailure('sk1', {
      sk1: {
        status: 'overconstrained',
        constraints: { c1: { culprit: true }, c2: { culprit: true }, c3: {} },
      },
    }, {}).message).toBe('the sketch is overconstrained (2 conflicting constraints)')
  })

  // A degenerate curve forces the same overconstrained verdict, but the bare
  // status word would hide the one thing the author can fix. The structured
  // degenerate list names the entity, so it is the message.
  it('names a degenerate entity instead of the bare overconstrained verdict', () => {
    const reason = 'circle radius 0 is not greater than TOL_TOPOLOGY_MERGE (0.00001), so the curve encloses no area'
    const warning = `entity c1 is degenerate (${reason}); it is left out of profiles`
    expect(featureFailure('sk1', {
      sk1: {
        status: 'overconstrained',
        solver_warning: warning,
        degenerate_entities: [{ id: 'c1', reason }],
      },
    }, {})).toEqual({
      failed: true,
      level: 'error',
      message: warning,
      // The card shows the count, not the coordinates-and-tolerance prose.
      summary: '1 entity is degenerate and is left out of profiles',
    })
  })

  // The 2026-12-12 report: a sketch solve joins every warning sentence into
  // `message`, so the card printed an underconstrained head, the free-entity
  // tail and degenerate prose at once. The summary is the one line the card
  // shows; the message keeps the full joined string for the name hover, MCP and
  // the regression baseline.
  it('briefs an underconstrained sketch as its DOF head and keeps the full warning', () => {
    const warning = 'Underconstrained: 12 degrees of freedom. Free: line 1, line 2, line 3, line 4, line 5 and 7 more. '
      + 'entity 3OvlZl6JO05m7kmq is degenerate (line start (-28.786704, 16.552355) and end (0, 0) are 0 apart, '
      + 'inside TOL_TOPOLOGY_MERGE (0.00001), so it has no length); it is left out of profiles'
    const result = featureFailure('sk1', {
      sk1: {
        status: 'underconstrained',
        dof: 12,
        free_entities: ['e1', 'e2'],
        degenerate_entities: [{ id: '3OvlZl6JO05m7kmq', reason: 'line start ... are 0 apart' }],
        solver_warning: warning,
      },
    }, {})
    expect(result.summary).toBe('Underconstrained: 12 degrees of freedom.')
    expect(result.message).toBe(warning)
    expect(result.level).toBe('warning')
    expect(result.failed).toBe(false)
  })

  it('briefs degenerate entities as one count sentence with no ids or coordinates', () => {
    const reason = 'line start (-28.786704, 16.552355) and end (0, 0) are 0 apart, '
      + 'inside TOL_TOPOLOGY_MERGE (0.00001), so it has no length'
    const message = `entity e1 is degenerate (${reason}); it is left out of profiles `
      + `entity e2 is degenerate (${reason}); it is left out of profiles`
    const result = featureFailure('sk1', {
      sk1: {
        status: 'fully_constrained',
        solver_warning: message,
        degenerate_entities: [{ id: 'e1', reason }, { id: 'e2', reason }],
      },
    }, {})
    expect(result.summary).toBe('2 entities are degenerate and are left out of profiles')
    expect(result.message).toBe(message)
    expect(result.summary).not.toContain('e1')
    expect(result.summary).not.toMatch(/28\.78|TOL_TOPOLOGY/)
  })

  it('gives a non-sketch warning no summary, so its card shows the one sentence', () => {
    const warning = 'the up to target pick no longer resolves; nothing was built'
    const result = featureFailure('ex1', { ex1: { status: 'ok', body_id: 'body_ex1', solver_warning: warning } }, {})
    expect(result.summary).toBeUndefined()
    expect(result.message).toBe(warning)
  })

  // A warning that is not about a degenerate entity must not displace the
  // conflict count: an ignored constraint can ride beside a genuine conflict.
  it('keeps the culprit count for an ignored-constraint warning', () => {
    expect(featureFailure('sk1', {
      sk1: {
        status: 'overconstrained',
        solver_warning: 'constraint c9 (horizontal) names operands it cannot use (bad shape) and was ignored.',
        constraints: { c1: { culprit: true }, c2: { culprit: true }, c3: {} },
      },
    }, {})).toEqual({
      failed: true,
      level: 'error',
      message: 'the sketch is overconstrained (2 conflicting constraints)',
    })
  })

  it('words an underconstrained sketch and assembly the same', () => {
    // The two editors read different solvers but must speak one language; a
    // user seeing the same count should not have to learn two sentences.
    const sketch = featureFailure('sk1', {
      sk1: { status: 'underconstrained', solver_warning: 'Underconstrained: 4 degrees of freedom. Free: l1, l2.' },
    }, {}).message
    const assembly = assemblyVerdict({
      verdict: 'underconstrained', dof: 4, mates: {}, parts: {},
    } as never).message
    expect(sketch.startsWith(assembly)).toBe(true)
    expect(assembly).toBe('Underconstrained: 4 degrees of freedom.')
  })

  it('marks an unplaced sketch as an incomplete warning, not an error', () => {
    const warning = 'Unplaced: the sketch has no plane; pick a plane to place it.'
    expect(featureFailure('sk1', { sk1: { status: 'needs_plane', solver_warning: warning } }, {}))
      .toEqual({ failed: false, level: 'warning', message: warning })
    expect(featureFailure('sk1', { sk1: { status: 'needs_plane' } }, {}))
      .toEqual({ failed: false, level: 'warning', message: warning })
  })

  it('marks a feature waiting on a required pick as an incomplete warning, not an error', () => {
    const warning = 'boolean: pick the target part to join'
    expect(featureFailure('bo1', { bo1: { status: 'needs_pick', solver_warning: warning } }, {}))
      .toEqual({ failed: false, level: 'warning', message: warning })
    expect(featureFailure('bo1', { bo1: { status: 'needs_pick' } }, {}))
      .toEqual({
        failed: false,
        level: 'warning',
        message: 'Incomplete: the feature needs a pick before it can build.',
      })
  })

  it('treats a suppressed feature as switched off, not failed', () => {
    // It used to render red AND struck through at the same time.
    expect(featureFailure('ex1', { ex1: { status: 'suppressed' } }, {}).failed).toBe(false)
  })

  it('counts an unrecognised status as a failure', () => {
    // 'error' is what extrude/revolve report for "no closed profile found".
    // A status word invented later must show up, not disappear.
    expect(featureFailure('ex1', { ex1: { status: 'error', exception: 'no closed profile found' } }, {}))
      .toEqual({ failed: true, level: 'error', message: 'no closed profile found' })
    expect(featureFailure('ex1', { ex1: { status: 'something_new' } }, {}).failed).toBe(true)
  })

  it('marks a partial result as a warning, not a hard error', () => {
    // A partial fillet/chamfer built a valid solid from the picks that resolved:
    // downstream stays solvable, so it must render as a warning, not the red of
    // an exception. The message still says how many picks failed.
    expect(featureFailure('fl1', { fl1: { status: 'partial', exception: '2 edges skipped' } }, {}))
      .toEqual({ failed: true, level: 'warning', message: '2 edges skipped' })
  })

  it('promotes a partial result to a hard error when its own body will not tessellate', () => {
    // The warning level only applies to a partial result whose solid is valid.
    // A partial whose body fails to tessellate is as broken as any error.
    expect(featureFailure('fl1', { fl1: { status: 'partial', body_id: 'body_ex1' } }, { body_ex1: { mesh_error: 'no shape' } }))
      .toEqual({ failed: true, level: 'error', message: 'no shape' })
  })

  it('fails when ANY body the feature made will not tessellate', () => {
    // A feature owns every body it made (kernel/features/partSplit.ts), so
    // reading `body_id` alone left a split sibling rendering nothing behind a
    // healthy row.
    const result = { ex1: { status: 'ok', body_id: 'body_ex1', body_ids: ['body_ex1', 'body_ex1_1'] } }
    const parts = { body_ex1: {}, body_ex1_1: { mesh_error: 'no shape' } }
    expect(featureFailure('ex1', result, parts)).toEqual({ failed: true, level: 'error', message: 'no shape' })
  })

  it('prefers the exception message over a mesh error', () => {
    const result = { ex1: { status: 'exception', exception: 'sketch not found', body_id: 'body_ex1' } }
    expect(featureFailure('ex1', result, { body_ex1: { mesh_error: 'no shape' } }).message)
      .toBe('sketch not found')
  })

  it('never shows a mark without words', () => {
    // The tree tooltip and the editor line both print the message; an empty
    // one left a red name that explained nothing.
    expect(featureFailure('ex1', { ex1: { status: 'exception' } }, {}))
      .toEqual({ failed: true, level: 'error', message: 'The feature failed to build.' })
    expect(featureFailure('fl1', { fl1: { status: 'partial' } }, {}))
      .toEqual({ failed: true, level: 'warning', message: 'Only part of the feature was applied.' })
  })

  it('marks a good solve that carries a solver warning as a warning', () => {
    // An up_to with no usable target built nothing: not what was asked for, and
    // this note is its only trace.
    expect(featureFailure('ex1', { ex1: { status: 'ok', body_id: 'body_ex1', solver_warning: 'up_to has no target; nothing was built' } }, {}))
      .toEqual({ failed: true, level: 'warning', message: 'up_to has no target; nothing was built' })
  })

  it('marks a shell whose sharp corners were replaced by an arc join', () => {
    // The 2026-11-12 report: the shell built, but with rounded corners the user
    // never asked for. It used to be a solver_note, which this file deliberately
    // ignores, so the tree stayed green while the geometry was substituted.
    const warning = 'shell: the sharp join was refused (build_not_done); corners were rounded. ' +
      'Set Corners to Round to accept this, or change the geometry'
    expect(featureFailure('sh1', { sh1: { status: 'ok', body_id: 'body_ex1', solver_warning: warning } }, {}))
      .toEqual({ failed: true, level: 'warning', message: warning })
  })

  it('does not mark a solver note: it describes geometry the solve did build', () => {
    // The tangent chain a blend ran along is informational, so the tree row and
    // the open editor stay unmarked.
    expect(featureFailure('fi1', {
      fi1: { status: 'ok', body_id: 'body_ex1', solver_note: 'fillet: 8 edges were filleted (7 not picked)' },
    }, {}))
      .toEqual({ failed: false, level: null, message: '' })
  })

  it('marks a sheet recognition note yellow without calling it a failure', () => {
    // The sheet transaction's own field: the build is a valid sheet, but the
    // recognizer took a named workaround the author must see.
    const note = 'a countersink was machined after forming; the flat uses its through loop'
    expect(featureFailure('h1', {
      h1: { status: 'ok', body_id: 'body_ex1', solver_note: note, sheet_note: note },
    }, {})).toEqual({ failed: false, level: 'warning', message: note })
  })

  it('joins a partial result exception with its solver warning', () => {
    expect(featureFailure('h1', { h1: { status: 'partial', exception: '1/4 sites missed', solver_warning: 'body deleted' } }, {}))
      .toEqual({ failed: true, level: 'warning', message: '1/4 sites missed; body deleted' })
  })

  it('keeps an error an error when a solver warning rides along', () => {
    // The hard failure is the message; the warning cannot soften it.
    expect(featureFailure('ex1', { ex1: { status: 'exception', exception: 'boom', solver_warning: 'note' } }, {}))
      .toEqual({ failed: true, level: 'error', message: 'boom' })
  })

  it('falls back to the mesh warning when an error result has no exception', () => {
    expect(featureFailure('ex1', { ex1: { status: 'error', mesh_warning: 'body has no shape' } }, {}).message)
      .toBe('body has no shape')
  })
})
