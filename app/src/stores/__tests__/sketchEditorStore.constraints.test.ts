import { describe, it, expect, vi } from 'vitest'
import { useSketchEditorStore, setSketchCallback, type PendingConstraint } from '@/stores/sketchEditorStore'
import { installSketchStoreSetup } from './helpers/sketchEditorStoreTestSetup'
import { useEditorState } from '@/hooks/useEditorState'
import { ancestry, emitWire } from '@/utils/query'

describe('sketchEditorStore', () => {
  installSketchStoreSetup()

  describe('deleteSelected', () => {
    it('dispatches mutation and clears selection', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('S1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L1')
      useSketchEditorStore.getState().toggleNormalSelection('constraint:S1:C1')

      useSketchEditorStore.getState().deleteSelected()

      expect(handler).toHaveBeenCalledOnce()
      expect(handler).toHaveBeenCalledWith({
        type: 'delete',
        targets: expect.arrayContaining(['entity:S1:L1', 'constraint:S1:C1']),
      })
      expect(useSketchEditorStore.getState().normalSelection.size).toBe(0)
    })

    it('does nothing with no selection', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().deleteSelected()
      expect(handler).not.toHaveBeenCalled()
    })

    it('does nothing with no mutation handler', () => {
      useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L1')
      // no handler set, should not throw
      expect(() => useSketchEditorStore.getState().deleteSelected()).not.toThrow()
    })
  })

  describe('applyOffset', () => {
    it('dispatches apply_offset with the selected entity ids and distance', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('Sketch1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:L1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:C2')

      useSketchEditorStore.getState().applyOffset(4)

      expect(handler).toHaveBeenCalledOnce()
      expect(handler).toHaveBeenCalledWith({
        type: 'apply_offset',
        featureId: 'Sketch1',
        sourceIds: expect.arrayContaining(['L1', 'C2']),
        distance: 4,
      })
    })

    it('ignores non-entity selections and other features', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('Sketch1')
      useSketchEditorStore.getState().toggleNormalSelection('constraint:Sketch1:C1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:Other:L9')

      useSketchEditorStore.getState().applyOffset(2)
      expect(handler).not.toHaveBeenCalled()
    })

    it('does nothing with no selection or no handler', () => {
      useSketchEditorStore.getState().setActiveFeatureId('Sketch1')
      expect(() => useSketchEditorStore.getState().applyOffset(2)).not.toThrow()
    })
  })

  describe('mirrorSelection', () => {
    it('dispatches mirror_entities with the selection split into axis and sources', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('Sketch1')
      useEditorState.setState({
      entityKindMap: {
        'entity:Sketch1:AX': 'line',
        'entity:Sketch1:C1': 'circle',
        'entity:Sketch1:C2': 'circle',
      },
    })
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:AX')
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:C1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:C2')

      expect(useSketchEditorStore.getState().mirrorSelection()).toBeNull()
      expect(handler).toHaveBeenCalledOnce()
      expect(handler).toHaveBeenCalledWith({
        type: 'mirror_entities',
        featureId: 'Sketch1',
        sourceIds: expect.arrayContaining(['C1', 'C2']),
        line: 'AX',
      })
    })

    it('refuses a selection with no line, and with two lines, naming the rule', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('Sketch1')
      useEditorState.setState({
      entityKindMap: { 'entity:Sketch1:C1': 'circle', 'entity:Sketch1:AX': 'line', 'entity:Sketch1:L2': 'line' },
    })

      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:C1')
      expect(useSketchEditorStore.getState().mirrorSelection()).toContain('selected line')
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:AX')
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:L2')
      // Two lines and no construction flag: nothing says which is the axis.
      expect(useSketchEditorStore.getState().mirrorSelection()).toContain('exactly one construction line')
      // Both flagged construction is just as ambiguous.
      useEditorState.setState({ constructionEntityKeys: new Set(['entity:Sketch1:AX', 'entity:Sketch1:L2']) })
      expect(useSketchEditorStore.getState().mirrorSelection()).toContain('exactly one construction line')
      expect(handler).not.toHaveBeenCalled()
    })

    it('mirrors lines across the one selected construction line', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('Sketch1')
      useEditorState.setState({
        entityKindMap: { 'entity:Sketch1:AX': 'line', 'entity:Sketch1:L2': 'line', 'entity:Sketch1:L3': 'line' },
        constructionEntityKeys: new Set(['entity:Sketch1:AX']),
      })
      for (const id of ['L2', 'AX', 'L3']) useSketchEditorStore.getState().toggleNormalSelection(`entity:Sketch1:${id}`)

      expect(useSketchEditorStore.getState().mirrorSelection()).toBeNull()
      expect(handler).toHaveBeenCalledWith({
        type: 'mirror_entities', featureId: 'Sketch1', sourceIds: ['L2', 'L3'], line: 'AX',
      })
    })

    it('refuses an axis-only selection: there is nothing to mirror', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('Sketch1')
      useEditorState.setState({ entityKindMap: { 'entity:Sketch1:AX': 'line' } })
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:AX')

      expect(useSketchEditorStore.getState().mirrorSelection()).toContain('besides the axis line')
      expect(handler).not.toHaveBeenCalled()
    })

    it('a vertex selection rides along: it is neither axis nor source', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('Sketch1')
      useEditorState.setState({
      entityKindMap: { 'entity:Sketch1:AX': 'line', 'entity:Sketch1:C1': 'circle' },
    })
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:AX')
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:C1')
      useSketchEditorStore.getState().toggleNormalSelection('vertex:Sketch1:C1:center')

      expect(useSketchEditorStore.getState().mirrorSelection()).toBeNull()
      expect(handler).toHaveBeenCalledWith({
        type: 'mirror_entities',
        featureId: 'Sketch1',
        sourceIds: ['C1'],
        line: 'AX',
      })
    })
  })

  describe('applyConstraint', () => {
    it('dispatches add_constraint with selected targets', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('Sketch1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:L1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:L2')

      useSketchEditorStore.getState().applyConstraint('horizontal')

      expect(handler).toHaveBeenCalledOnce()
      expect(handler).toHaveBeenCalledWith({
        type: 'add_constraint',
        featureId: 'Sketch1',
        kind: 'horizontal',
        targets: expect.arrayContaining(['entity:Sketch1:L1', 'entity:Sketch1:L2']),
      })
    })

    it('dispatches parallel constraint with two selected lines', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('Sketch1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:L1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:L2')

      useSketchEditorStore.getState().applyConstraint('parallel')

      expect(handler).toHaveBeenCalledOnce()
      expect(handler).toHaveBeenCalledWith({
        type: 'add_constraint',
        featureId: 'Sketch1',
        kind: 'parallel',
        targets: expect.arrayContaining(['entity:Sketch1:L1', 'entity:Sketch1:L2']),
      })
    })

    it('ignores a carried plane and names the two lines as the operands', () => {
      // The bugreport path: Top was selected in part view, the sketch opened
      // with it still selected, and each line click added to that invisible
      // pick. A plane is never an operand, so the two lines are the pick.
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('S1')
      useSketchEditorStore.getState().setEntityKindMap({
        'entity:S1:L1': 'line',
        'entity:S1:L2': 'line',
      })
      useSketchEditorStore.getState().toggleNormalSelection('@builtin_plane_top')
      useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L2')

      expect(useSketchEditorStore.getState().applyConstraint('equal_length')).toBeNull()

      expect(handler).toHaveBeenCalledWith({
        type: 'add_constraint',
        featureId: 'S1',
        kind: 'equal_length',
        targets: ['entity:S1:L1', 'entity:S1:L2'],
      })
    })

    it('ignores a carried plane and refuses the lone remaining line by count', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('S1')
      useSketchEditorStore.getState().setEntityKindMap({ 'entity:S1:L1': 'line' })
      useSketchEditorStore.getState().toggleNormalSelection('@builtin_plane_top')
      useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L1')

      expect(useSketchEditorStore.getState().applyConstraint('equal_length'))
        .toBe('Equal needs two operands (two lines, or two arcs/circles), got one')
      expect(handler).not.toHaveBeenCalled()
    })

    it('keeps the arity refusal for a lone constraint tile pick', () => {
      // A constraint tile is not an operand, but a lone tile still answers the
      // command's own arity refusal; it must not become a silent ok.
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('S1')
      useSketchEditorStore.getState().toggleNormalSelection('constraint:S1:C1')

      expect(useSketchEditorStore.getState().applyConstraint('equal_length'))
        .toBe('Equal needs two operands (two lines, or two arcs/circles), got one')
      expect(handler).not.toHaveBeenCalled()
    })

    it('ignores a constraint tile beside two lines', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('S1')
      useSketchEditorStore.getState().setEntityKindMap({
        'entity:S1:L1': 'line',
        'entity:S1:L2': 'line',
      })
      useSketchEditorStore.getState().toggleNormalSelection('constraint:S1:C1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L2')

      expect(useSketchEditorStore.getState().applyConstraint('equal_length')).toBeNull()
      expect(handler).toHaveBeenCalledWith({
        type: 'add_constraint',
        featureId: 'S1',
        kind: 'equal_length',
        targets: ['entity:S1:L1', 'entity:S1:L2'],
      })
    })

    it('rejects parallel between two arcs (entityKinds guard)', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('Sketch1')
      useSketchEditorStore.getState().setEntityKindMap({
        'entity:Sketch1:A1': 'arc',
        'entity:Sketch1:A2': 'arc',
      })
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:A1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:A2')

      useSketchEditorStore.getState().applyConstraint('parallel')

      expect(handler).not.toHaveBeenCalled()
    })

    it('returns a rejection message (naming the kinds) when operand kinds are not allowed', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('Sketch1')
      useSketchEditorStore.getState().setEntityKindMap({
        'entity:Sketch1:A1': 'arc',
        'entity:Sketch1:A2': 'arc',
      })
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:A1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:A2')

      const reason = useSketchEditorStore.getState().applyConstraint('parallel')

      expect(reason).toBeTruthy()
      expect(reason).toMatch(/parallel/i)
      expect(reason).toMatch(/arc/)
      expect(handler).not.toHaveBeenCalled()
    })

    it('rejects a tangent of an ellipse and an arc with the pair sentence', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('Sketch1')
      useSketchEditorStore.getState().setEntityKindMap({
        'entity:Sketch1:E1': 'ellipse',
        'entity:Sketch1:A1': 'arc',
        'entity:Sketch1:F1': 'fit_spline',
      })
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:E1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:A1')

      const reason = useSketchEditorStore.getState().applyConstraint('tangent')

      expect(reason).toBe('tangent does not apply to ellipse and arc')
      expect(handler).not.toHaveBeenCalled()
    })

    it('accepts a tangent of an arc and a fit_spline', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('Sketch1')
      useSketchEditorStore.getState().setEntityKindMap({
        'entity:Sketch1:E1': 'ellipse',
        'entity:Sketch1:A1': 'arc',
        'entity:Sketch1:F1': 'fit_spline',
      })
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:A1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:F1')

      expect(useSketchEditorStore.getState().applyConstraint('tangent')).toBeNull()
      expect(handler).toHaveBeenCalledOnce()
    })

    it('returns null when the constraint is authored', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('Sketch1')
      useSketchEditorStore.getState().setEntityKindMap({
        'entity:Sketch1:L1': 'line',
        'entity:Sketch1:L2': 'line',
      })
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:L1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:L2')

      expect(useSketchEditorStore.getState().applyConstraint('parallel')).toBeNull()
      expect(handler).toHaveBeenCalledOnce()
    })

    it('refuses an add the redundancy gate rejects, with no mutation', () => {
      // The port runs the real solver on a draft copy (Part.tsx wires it); the
      // store contract here is that a true answer stops the add before any
      // mutation object exists, and the reason names the overconstraint.
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      setSketchCallback('checkRedundantAdd', () => true)
      useSketchEditorStore.getState().setActiveFeatureId('Sketch1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:L1')

      const reason = useSketchEditorStore.getState().applyConstraint('length')

      expect(reason).toMatch(/would overconstrain/i)
      expect(reason).toMatch(/length/i)
      expect(handler).not.toHaveBeenCalled()
    })

    it('authors a locally redundant satisfied geometric add as hold, with an info message', () => {
      // Option B: the rank walk is local, so refusing it would rule out the
      // crossed branch. One mutation carries the flag, no refusal is returned,
      // and the picks go with a normal successful add.
      const handler = vi.fn()
      const messages = vi.fn()
      setSketchCallback('onMutation', handler)
      setSketchCallback('showMessage', messages)
      setSketchCallback('checkRedundantAdd', () => 'hold')
      useSketchEditorStore.getState().setActiveFeatureId('S1')
      useSketchEditorStore.getState().setEntityKindMap({
        'entity:S1:L2': 'line', 'entity:S1:L0': 'line',
      })
      useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L2')
      useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L0')

      expect(useSketchEditorStore.getState().applyConstraint('parallel')).toBeNull()
      expect(handler).toHaveBeenCalledOnce()
      expect(handler).toHaveBeenCalledWith({
        type: 'add_constraint', featureId: 'S1', kind: 'parallel',
        targets: ['entity:S1:L2', 'entity:S1:L0'], hold: true,
      })
      expect(messages).toHaveBeenCalledWith({
        title: expect.stringContaining('Parallel'),
        message: 'Parallel is implied locally; kept to hold this configuration.',
        variant: 'info',
      })
      expect(useSketchEditorStore.getState().normalSelection.size).toBe(0)
    })

    it('a plain redundant verdict still refuses and keeps the picks', () => {
      const handler = vi.fn()
      const messages = vi.fn()
      setSketchCallback('onMutation', handler)
      setSketchCallback('showMessage', messages)
      setSketchCallback('checkRedundantAdd', () => true)
      useSketchEditorStore.getState().setActiveFeatureId('S1')
      useSketchEditorStore.getState().setEntityKindMap({
        'entity:S1:L2': 'line', 'entity:S1:L0': 'line',
      })
      useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L2')
      useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L0')

      expect(useSketchEditorStore.getState().applyConstraint('parallel'))
        .toMatch(/would overconstrain/i)
      expect(handler).not.toHaveBeenCalled()
      expect(messages).not.toHaveBeenCalled()
      expect(useSketchEditorStore.getState().normalSelection.size).toBe(2)
    })

    it('refuses a conflicting add, emitting nothing and keeping the picks', () => {
      const handler = vi.fn()
      const messages = vi.fn()
      setSketchCallback('onMutation', handler)
      setSketchCallback('showMessage', messages)
      setSketchCallback('checkRedundantAdd', () => 'conflict')
      useSketchEditorStore.getState().setActiveFeatureId('S1')
      useSketchEditorStore.getState().setEntityKindMap({
        'entity:S1:L2': 'line', 'entity:S1:L0': 'line',
      })
      useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L2')
      useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L0')

      const reason = useSketchEditorStore.getState().applyConstraint('parallel')

      expect(reason).toMatch(/overconstrain/i)
      expect(handler).not.toHaveBeenCalled()
      expect(messages).not.toHaveBeenCalled()
      expect(useSketchEditorStore.getState().normalSelection.size).toBe(2)
    })

    it('projects the origin and authors the coincident as one undo group', () => {
      const handler = vi.fn()
      const batch = vi.fn()
      setSketchCallback('onMutation', handler)
      setSketchCallback('onMutationBatch', batch)
      useSketchEditorStore.getState().setActiveFeatureId('S1')
      useSketchEditorStore.getState().toggleNormalSelection('vertex:S1:c1:center')
      useSketchEditorStore.getState().toggleNormalSelection('@builtin_origin')

      expect(useSketchEditorStore.getState().applyConstraint('coincident')).toBeNull()

      expect(handler).not.toHaveBeenCalled()
      expect(batch).toHaveBeenCalledOnce()
      const group = batch.mock.calls[0][0]
      expect(group).toHaveLength(2)
      expect(group[0]).toMatchObject({
        type: 'add_projected_entity', featureId: 'S1', kind: 'point', source: '@builtin_origin',
      })
      const projectionId = group[0].entityId
      expect(projectionId).toBeTruthy()
      expect(group[1]).toEqual({
        type: 'add_constraint',
        featureId: 'S1',
        kind: 'coincident',
        targets: ['vertex:S1:c1:center', `vertex:S1:${projectionId}:xy`],
      })
    })

    it('reuses a projected origin already in the sketch and adds only the constraint', () => {
      const handler = vi.fn()
      const batch = vi.fn()
      setSketchCallback('onMutation', handler)
      setSketchCallback('onMutationBatch', batch)
      setSketchCallback('getSketch', () => ({ P1: { x: 0, y: 0 } }) as never)
      // The production port reads the document feature's recorded projections;
      // the solved map carries geometry only.
      setSketchCallback('getProjectedSources', () => ([
        { source: '@builtin_origin', entityId: 'P1', kind: 'point' },
      ]))
      useSketchEditorStore.getState().setActiveFeatureId('S1')
      useSketchEditorStore.getState().toggleNormalSelection('vertex:S1:c1:center')
      useSketchEditorStore.getState().toggleNormalSelection('@builtin_origin')

      useSketchEditorStore.getState().applyConstraint('coincident')

      expect(batch).not.toHaveBeenCalled()
      expect(handler).toHaveBeenCalledWith({
        type: 'add_constraint',
        featureId: 'S1',
        kind: 'coincident',
        targets: ['vertex:S1:c1:center', 'vertex:S1:P1:xy'],
      })
    })

    it('refuses a redundant add without emitting its projection (no orphan entity)', () => {
      const handler = vi.fn()
      const batch = vi.fn()
      const gate = vi.fn<(pending: PendingConstraint) => boolean>(() => true)
      setSketchCallback('onMutation', handler)
      setSketchCallback('onMutationBatch', batch)
      setSketchCallback('checkRedundantAdd', gate)
      useSketchEditorStore.getState().setActiveFeatureId('S1')
      useSketchEditorStore.getState().toggleNormalSelection('vertex:S1:c1:center')
      useSketchEditorStore.getState().toggleNormalSelection('@builtin_origin')

      const reason = useSketchEditorStore.getState().applyConstraint('coincident')

      expect(reason).toMatch(/would overconstrain/i)
      // The probe sees the projection as a prelude so a not-yet-existing target
      // is resolvable, and the refusal still leaves the document untouched.
      const pending = gate.mock.calls[0]?.[0]
      expect(pending?.prelude).toHaveLength(1)
      expect(pending?.prelude?.[0]).toMatchObject({ type: 'add_projected_entity' })
      expect(batch).not.toHaveBeenCalled()
      expect(handler).not.toHaveBeenCalled()
    })

    it('projects a B-rep vertex picked from the body instead of dropping it', () => {
      const handler = vi.fn()
      const batch = vi.fn()
      const partVertex = emitWire(ancestry(['@b1'], 'vertex'))
      setSketchCallback('onMutation', handler)
      setSketchCallback('onMutationBatch', batch)
      useSketchEditorStore.getState().setActiveFeatureId('S1')
      useSketchEditorStore.getState().toggleNormalSelection('vertex:S1:L1:start')
      useSketchEditorStore.getState().toggleNormalSelection(partVertex)

      useSketchEditorStore.getState().applyConstraint('coincident')

      expect(batch).toHaveBeenCalledOnce()
      const group = batch.mock.calls[0][0]
      expect(group[0]).toMatchObject({
        type: 'add_projected_entity', featureId: 'S1', kind: 'point', source: partVertex,
      })
      expect(group[1].targets[1]).toBe(`vertex:S1:${group[0].entityId}:xy`)
    })

    it('projects a B-rep edge with its curve kind for the operand-kind check', () => {
      const handler = vi.fn()
      const batch = vi.fn()
      const partEdge = emitWire(ancestry(['@b1'], 'edge'))
      setSketchCallback('onMutation', handler)
      setSketchCallback('onMutationBatch', batch)
      setSketchCallback('resolveProjectedEdge', () => ({ kind: 'circle', degenerate: false }))
      useSketchEditorStore.getState().setActiveFeatureId('S1')
      useSketchEditorStore.getState().setEntityKindMap({ 'entity:S1:C1': 'circle' })
      useSketchEditorStore.getState().toggleNormalSelection('entity:S1:C1')
      useSketchEditorStore.getState().toggleNormalSelection(partEdge)

      useSketchEditorStore.getState().applyConstraint('concentric')

      expect(batch).toHaveBeenCalledOnce()
      const group = batch.mock.calls[0][0]
      expect(group[0]).toMatchObject({
        type: 'add_projected_entity', featureId: 'S1', kind: 'circle', source: partEdge,
      })
      expect(group[1].targets).toEqual(['entity:S1:C1', `entity:S1:${group[0].entityId}`])
    })

    it('emits nothing when the add would drop, leaving no orphan projection', () => {
      // The probe found the drafted add appends nothing (a `dropped` verdict
      // reaches the store as null). Its planned origin projection must go with
      // it, not land as a stray point.
      const handler = vi.fn()
      const batch = vi.fn()
      setSketchCallback('onMutation', handler)
      setSketchCallback('onMutationBatch', batch)
      setSketchCallback('checkRedundantAdd', () => null)
      useSketchEditorStore.getState().setActiveFeatureId('S1')
      useSketchEditorStore.getState().toggleNormalSelection('@builtin_origin')
      useSketchEditorStore.getState().toggleNormalSelection('vertex:S1:l1:start')

      expect(useSketchEditorStore.getState().applyConstraint('coincident')).toBeNull()

      expect(batch).not.toHaveBeenCalled()
      expect(handler).not.toHaveBeenCalled()
    })

    it('refuses concentric on a sketch circle plus a projected line edge', () => {
      // The projected edge's kind comes from the plan, not entityKindMap: if the
      // fallback is lost the unknown kind is filtered out and the add passes.
      const handler = vi.fn()
      const batch = vi.fn()
      const partEdge = emitWire(ancestry(['@b1'], 'edge'))
      setSketchCallback('onMutation', handler)
      setSketchCallback('onMutationBatch', batch)
      setSketchCallback('resolveProjectedEdge', () => ({ kind: 'line', degenerate: false }))
      useSketchEditorStore.getState().setActiveFeatureId('S1')
      useSketchEditorStore.getState().setEntityKindMap({ 'entity:S1:C1': 'circle' })
      useSketchEditorStore.getState().toggleNormalSelection('entity:S1:C1')
      useSketchEditorStore.getState().toggleNormalSelection(partEdge)

      const reason = useSketchEditorStore.getState().applyConstraint('concentric')

      // The B-rep applicability rule judges the projected kind before the
      // entity-kind table, so a body line is refused with the reason it cannot
      // be a centre, not a generic kind mismatch.
      expect(reason).toMatch(/needs a circle, arc or ellipse/)
      expect(reason).toMatch(/line/)
      expect(batch).not.toHaveBeenCalled()
      expect(handler).not.toHaveBeenCalled()
    })

    it('does not pre-project an origin for apply_projection', () => {
      const handler = vi.fn()
      const batch = vi.fn()
      setSketchCallback('onMutation', handler)
      setSketchCallback('onMutationBatch', batch)
      useSketchEditorStore.getState().setActiveFeatureId('S1')
      useSketchEditorStore.getState().toggleNormalSelection('@builtin_origin')

      useSketchEditorStore.getState().applyConstraint('projection')

      // The projection command authors the held entity itself; the pre-step
      // would leave a second, source-less projection behind.
      expect(batch).not.toHaveBeenCalled()
      expect(handler).toHaveBeenCalledWith({
        type: 'add_constraint', featureId: 'S1', kind: 'projection', targets: ['@builtin_origin'],
      })
    })

    it('asks the redundancy gate with the pending add and authors on a false answer', () => {
      const handler = vi.fn()
      const gate = vi.fn(() => false)
      setSketchCallback('onMutation', handler)
      setSketchCallback('checkRedundantAdd', gate)
      useSketchEditorStore.getState().setActiveFeatureId('Sketch1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:L1')

      expect(useSketchEditorStore.getState().applyConstraint('length')).toBeNull()
      expect(gate).toHaveBeenCalledWith({
        featureId: 'Sketch1',
        kind: 'length',
        targets: ['entity:Sketch1:L1'],
      })
      expect(handler).toHaveBeenCalledOnce()
    })

    it('returns a rejection message for a single non-line horizontal target', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('Sketch1')
      useSketchEditorStore.getState().setEntityKindMap({ 'entity:Sketch1:C1': 'circle' })
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:C1')

      const reason = useSketchEditorStore.getState().applyConstraint('horizontal')

      expect(reason).toMatch(/line/i)
      expect(handler).not.toHaveBeenCalled()
    })

    it('returns a rejection message for a malformed midpoint operand set', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('S1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L2')

      expect(useSketchEditorStore.getState().applyConstraint('midpoint')).toBeTruthy()
      expect(handler).not.toHaveBeenCalled()
    })

    it('returns a rejection message for a colinear that is not two lines or a point and a line', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('Sketch1')
      useSketchEditorStore.getState().setEntityKindMap({
        'entity:Sketch1:L1': 'line',
        'entity:Sketch1:C1': 'circle',
      })
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:L1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:C1')

      const reason = useSketchEditorStore.getState().applyConstraint('colinear')

      expect(reason).toMatch(/two lines or a point and a line/)
      expect(handler).not.toHaveBeenCalled()
    })

    it('authors a colinear of two lines', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('Sketch1')
      useSketchEditorStore.getState().setEntityKindMap({
        'entity:Sketch1:L1': 'line',
        'entity:Sketch1:L2': 'line',
      })
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:L1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:L2')

      expect(useSketchEditorStore.getState().applyConstraint('colinear')).toBeNull()
      expect(handler).toHaveBeenCalledWith({
        type: 'add_constraint',
        featureId: 'Sketch1',
        kind: 'colinear',
        targets: expect.arrayContaining(['entity:Sketch1:L1', 'entity:Sketch1:L2']),
      })
    })

    it('returns null (no toast) when there is nothing to act on', () => {
      setSketchCallback('onMutation', vi.fn())
      expect(useSketchEditorStore.getState().applyConstraint('horizontal')).toBeNull()
    })

    it('rejects parallel mixing a line and a circle', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('Sketch1')
      useSketchEditorStore.getState().setEntityKindMap({
        'entity:Sketch1:L1': 'line',
        'entity:Sketch1:C1': 'circle',
      })
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:L1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:C1')

      useSketchEditorStore.getState().applyConstraint('parallel')

      expect(handler).not.toHaveBeenCalled()
    })

    it('allows parallel between two lines when kinds are known', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('Sketch1')
      useSketchEditorStore.getState().setEntityKindMap({
        'entity:Sketch1:L1': 'line',
        'entity:Sketch1:L2': 'line',
      })
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:L1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:L2')

      useSketchEditorStore.getState().applyConstraint('parallel')

      expect(handler).toHaveBeenCalledOnce()
    })

    it('rejects concentric between two lines', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('Sketch1')
      useSketchEditorStore.getState().setEntityKindMap({
        'entity:Sketch1:L1': 'line',
        'entity:Sketch1:L2': 'line',
      })
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:L1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:L2')

      useSketchEditorStore.getState().applyConstraint('concentric')

      expect(handler).not.toHaveBeenCalled()
    })

    it('refuses equal picked with one line, naming the two operands it needs', () => {
      // The bugreport row: one line selected, [e] pressed. The command must name
      // the refusal (the Cannot apply toast) instead of the applier's dev-only
      // warning, and emit nothing.
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('Sketch1')
      useSketchEditorStore.getState().setEntityKindMap({ 'entity:Sketch1:L1': 'line' })
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:L1')

      expect(useSketchEditorStore.getState().applyConstraint('equal_length'))
        .toBe('Equal needs two operands (two lines, or two arcs/circles), got one')
      expect(handler).not.toHaveBeenCalled()
    })

    it('refuses equal picked with one vertex', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('Sketch1')
      useSketchEditorStore.getState().toggleNormalSelection('vertex:Sketch1:L1:start')

      expect(useSketchEditorStore.getState().applyConstraint('equal_length'))
        .toBe('Equal needs two operands (two lines, or two arcs/circles), got one')
      expect(handler).not.toHaveBeenCalled()
    })

    it('refuses parallel with one line and concentric with one circle', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('Sketch1')
      useSketchEditorStore.getState().setEntityKindMap({
        'entity:Sketch1:L1': 'line',
        'entity:Sketch1:C1': 'circle',
      })

      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:L1')
      expect(useSketchEditorStore.getState().applyConstraint('parallel'))
        .toBe('Parallel needs two operands (two lines), got one')

      useSketchEditorStore.getState().clearSelectionAndHover()
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:C1')
      expect(useSketchEditorStore.getState().applyConstraint('concentric'))
        .toBe('Concentric needs two operands (two arcs/circles/ellipses), got one')
      expect(handler).not.toHaveBeenCalled()
    })

    it('still authors equal for two lines with both operands', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('Sketch1')
      useSketchEditorStore.getState().setEntityKindMap({
        'entity:Sketch1:L1': 'line',
        'entity:Sketch1:L2': 'line',
      })
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:L1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:L2')

      expect(useSketchEditorStore.getState().applyConstraint('equal_length')).toBeNull()
      expect(handler).toHaveBeenCalledWith({
        type: 'add_constraint',
        featureId: 'Sketch1',
        kind: 'equal_length',
        targets: expect.arrayContaining(['entity:Sketch1:L1', 'entity:Sketch1:L2']),
      })
    })

    it('allows equal between two circles (equal radius)', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('Sketch1')
      useSketchEditorStore.getState().setEntityKindMap({
        'entity:Sketch1:C1': 'circle',
        'entity:Sketch1:C2': 'circle',
      })
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:C1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:C2')

      useSketchEditorStore.getState().applyConstraint('equal_length')

      expect(handler).toHaveBeenCalledOnce()
    })

    it('allows equal between an arc and a circle', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('Sketch1')
      useSketchEditorStore.getState().setEntityKindMap({
        'entity:Sketch1:A1': 'arc',
        'entity:Sketch1:C1': 'circle',
      })
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:A1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:C1')

      useSketchEditorStore.getState().applyConstraint('equal_length')

      expect(handler).toHaveBeenCalledOnce()
    })

    it('rejects equal mixing a line and a circle (no shared measure)', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('Sketch1')
      useSketchEditorStore.getState().setEntityKindMap({
        'entity:Sketch1:L1': 'line',
        'entity:Sketch1:C1': 'circle',
      })
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:L1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:C1')

      useSketchEditorStore.getState().applyConstraint('equal_length')

      expect(handler).not.toHaveBeenCalled()
    })

    it('allows equal between two lines', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('Sketch1')
      useSketchEditorStore.getState().setEntityKindMap({
        'entity:Sketch1:L1': 'line',
        'entity:Sketch1:L2': 'line',
      })
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:L1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:Sketch1:L2')

      useSketchEditorStore.getState().applyConstraint('equal_length')

      expect(handler).toHaveBeenCalledOnce()
    })

    it('does nothing with empty selection', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().applyConstraint('horizontal')
      expect(handler).not.toHaveBeenCalled()
    })

    it('does nothing with no activeFeatureId', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L1')
      useSketchEditorStore.getState().applyConstraint('horizontal')
      expect(handler).not.toHaveBeenCalled()
    })

    it('does nothing with no mutation handler', () => {
      useSketchEditorStore.getState().setActiveFeatureId('S1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L1')
      expect(() => useSketchEditorStore.getState().applyConstraint('horizontal')).not.toThrow()
    })

    describe('midpoint', () => {
      it('accepts 1 entity + 1 vertex', () => {
        const handler = vi.fn()
        setSketchCallback('onMutation', handler)
        useSketchEditorStore.getState().setActiveFeatureId('S1')
        useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L1')
        useSketchEditorStore.getState().toggleNormalSelection('vertex:S1:L1:start')
        useSketchEditorStore.getState().applyConstraint('midpoint')
        expect(handler).toHaveBeenCalledOnce()
        expect(handler).toHaveBeenCalledWith({
          type: 'add_constraint',
          featureId: 'S1',
          kind: 'midpoint',
          targets: expect.arrayContaining(['entity:S1:L1', 'vertex:S1:L1:start']),
        })
      })

      it('accepts 3 vertices', () => {
        const handler = vi.fn()
        setSketchCallback('onMutation', handler)
        useSketchEditorStore.getState().setActiveFeatureId('S1')
        useSketchEditorStore.getState().toggleNormalSelection('vertex:S1:L1:start')
        useSketchEditorStore.getState().toggleNormalSelection('vertex:S1:L2:end')
        useSketchEditorStore.getState().toggleNormalSelection('vertex:S1:L3:start')
        useSketchEditorStore.getState().applyConstraint('midpoint')
        expect(handler).toHaveBeenCalledOnce()
        expect(handler).toHaveBeenCalledWith({
          type: 'add_constraint',
          featureId: 'S1',
          kind: 'midpoint',
          targets: expect.arrayContaining(['vertex:S1:L1:start', 'vertex:S1:L2:end', 'vertex:S1:L3:start']),
        })
      })

      it('rejects 1 entity only', () => {
        const handler = vi.fn()
        setSketchCallback('onMutation', handler)
        useSketchEditorStore.getState().setActiveFeatureId('S1')
        useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L1')
        useSketchEditorStore.getState().applyConstraint('midpoint')
        expect(handler).not.toHaveBeenCalled()
      })

      it('rejects 2 entities', () => {
        const handler = vi.fn()
        setSketchCallback('onMutation', handler)
        useSketchEditorStore.getState().setActiveFeatureId('S1')
        useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L1')
        useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L2')
        useSketchEditorStore.getState().applyConstraint('midpoint')
        expect(handler).not.toHaveBeenCalled()
      })

      it('rejects 1 entity + 2 vertices', () => {
        const handler = vi.fn()
        setSketchCallback('onMutation', handler)
        useSketchEditorStore.getState().setActiveFeatureId('S1')
        useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L1')
        useSketchEditorStore.getState().toggleNormalSelection('vertex:S1:L1:start')
        useSketchEditorStore.getState().toggleNormalSelection('vertex:S1:L1:end')
        useSketchEditorStore.getState().applyConstraint('midpoint')
        expect(handler).not.toHaveBeenCalled()
      })
    })

    describe('group', () => {
      function select(...picks: string[]) {
        for (const pick of picks) useSketchEditorStore.getState().toggleNormalSelection(pick)
      }

      it('dispatches one add_constraint over every selected entity', () => {
        const handler = vi.fn()
        setSketchCallback('onMutation', handler)
        useSketchEditorStore.getState().setActiveFeatureId('S1')
        select('entity:S1:L1', 'entity:S1:L2', 'entity:S1:C1')

        expect(useSketchEditorStore.getState().applyConstraint('group')).toBeNull()
        expect(handler).toHaveBeenCalledOnce()
        expect(handler).toHaveBeenCalledWith({
          type: 'add_constraint',
          featureId: 'S1',
          kind: 'group',
          targets: expect.arrayContaining(['entity:S1:L1', 'entity:S1:L2', 'entity:S1:C1']),
        })
      })

      it('drops a circle center covered by its own circle', () => {
        const handler = vi.fn()
        setSketchCallback('onMutation', handler)
        useEditorState.setState({ entityKindMap: { 'entity:S1:C1': 'circle' } })
        useSketchEditorStore.getState().setActiveFeatureId('S1')
        select('entity:S1:C1', 'vertex:S1:C1:center')

        expect(useSketchEditorStore.getState().applyConstraint('group')).toBeNull()
        expect(handler).toHaveBeenCalledWith({
          type: 'add_constraint',
          featureId: 'S1',
          kind: 'group',
          targets: ['entity:S1:C1'],
        })
      })

      it('drops all four endpoints covered by their two lines', () => {
        const handler = vi.fn()
        setSketchCallback('onMutation', handler)
        useEditorState.setState({
          entityKindMap: { 'entity:S1:L1': 'line', 'entity:S1:L2': 'line' },
        })
        useSketchEditorStore.getState().setActiveFeatureId('S1')
        select(
          'entity:S1:L1', 'entity:S1:L2',
          'vertex:S1:L1:start', 'vertex:S1:L1:end',
          'vertex:S1:L2:start', 'vertex:S1:L2:end',
        )

        expect(useSketchEditorStore.getState().applyConstraint('group')).toBeNull()
        expect(handler).toHaveBeenCalledWith({
          type: 'add_constraint',
          featureId: 'S1',
          kind: 'group',
          targets: ['entity:S1:L1', 'entity:S1:L2'],
        })
      })

      it('groups uncovered control points as point members', () => {
        const handler = vi.fn()
        setSketchCallback('onMutation', handler)
        useEditorState.setState({ entityKindMap: { 'entity:S1:SP': 'spline' } })
        useSketchEditorStore.getState().setActiveFeatureId('S1')
        select('vertex:S1:SP:c1', 'vertex:S1:SP:c2')

        expect(useSketchEditorStore.getState().applyConstraint('group')).toBeNull()
        expect(handler).toHaveBeenCalledWith({
          type: 'add_constraint',
          featureId: 'S1',
          kind: 'group',
          targets: ['vertex:S1:SP:c1', 'vertex:S1:SP:c2'],
        })
      })

      it('keeps a line whole and the orphan endpoint of another line a point', () => {
        const handler = vi.fn()
        setSketchCallback('onMutation', handler)
        useEditorState.setState({
          entityKindMap: { 'entity:S1:L1': 'line', 'entity:S1:L2': 'line' },
        })
        useSketchEditorStore.getState().setActiveFeatureId('S1')
        select('entity:S1:L1', 'vertex:S1:L2:end')

        expect(useSketchEditorStore.getState().applyConstraint('group')).toBeNull()
        expect(handler).toHaveBeenCalledWith({
          type: 'add_constraint',
          featureId: 'S1',
          kind: 'group',
          targets: ['entity:S1:L1', 'vertex:S1:L2:end'],
        })
      })

      it('stores a lone Point as its whole entity', () => {
        const handler = vi.fn()
        setSketchCallback('onMutation', handler)
        useEditorState.setState({ entityKindMap: { 'entity:S1:P1': 'point' } })
        useSketchEditorStore.getState().setActiveFeatureId('S1')
        select('vertex:S1:P1:xy')

        expect(useSketchEditorStore.getState().applyConstraint('group')).toBeNull()
        expect(handler).toHaveBeenCalledWith({
          type: 'add_constraint',
          featureId: 'S1',
          kind: 'group',
          targets: ['entity:S1:P1'],
        })
      })

      it('stores a Point and a line both whole', () => {
        const handler = vi.fn()
        setSketchCallback('onMutation', handler)
        useEditorState.setState({
          entityKindMap: { 'entity:S1:P1': 'point', 'entity:S1:L2': 'line' },
        })
        useSketchEditorStore.getState().setActiveFeatureId('S1')
        select('vertex:S1:P1:xy', 'entity:S1:L2')

        expect(useSketchEditorStore.getState().applyConstraint('group')).toBeNull()
        expect(handler).toHaveBeenCalledWith({
          type: 'add_constraint',
          featureId: 'S1',
          kind: 'group',
          targets: ['entity:S1:P1', 'entity:S1:L2'],
        })
      })

      it('refuses a single sub-point with the at-least-two-points sentence', () => {
        const handler = vi.fn()
        setSketchCallback('onMutation', handler)
        useEditorState.setState({ entityKindMap: { 'entity:S1:SP': 'spline' } })
        useSketchEditorStore.getState().setActiveFeatureId('S1')
        select('vertex:S1:SP:c1')

        const reason = useSketchEditorStore.getState().applyConstraint('group')

        expect(reason).toContain('at least two points')
        expect(handler).not.toHaveBeenCalled()
      })

      it('skips a projected member in a mixed selection', () => {
        const handler = vi.fn()
        setSketchCallback('onMutation', handler)
        setSketchCallback('getProjectedSources', () => [{ entityId: 'L1', kind: 'line' }])
        useSketchEditorStore.getState().setActiveFeatureId('S1')
        select('entity:S1:L1', 'entity:S1:L2')

        expect(useSketchEditorStore.getState().applyConstraint('group')).toBeNull()
        expect(handler).toHaveBeenCalledWith({
          type: 'add_constraint',
          featureId: 'S1',
          kind: 'group',
          targets: ['entity:S1:L2'],
        })
      })

      it('authors nothing when the selection names no member', () => {
        const handler = vi.fn()
        setSketchCallback('onMutation', handler)
        useSketchEditorStore.getState().setActiveFeatureId('S1')
        select('constraint:S1:C1', 'dock:constraint:1')

        // No mutation at all: an empty `targets` list would reach the applier
        // and is one shape rule away from a stored `refs: []`.
        expect(useSketchEditorStore.getState().applyConstraint('group')).toBeNull()
        expect(handler).not.toHaveBeenCalled()
      })

      it('refuses a member from another sketch', () => {
        const handler = vi.fn()
        setSketchCallback('onMutation', handler)
        useSketchEditorStore.getState().setActiveFeatureId('S1')
        select('entity:Other:L9', 'entity:S1:L1')

        const reason = useSketchEditorStore.getState().applyConstraint('group')

        expect(reason).toContain('another sketch')
        expect(handler).not.toHaveBeenCalled()
      })

      it('refuses projected geometry when it is all that is selected', () => {
        const handler = vi.fn()
        setSketchCallback('onMutation', handler)
        setSketchCallback('getProjectedSources', () => [{ entityId: 'L1', kind: 'line' }])
        useSketchEditorStore.getState().setActiveFeatureId('S1')
        select('entity:S1:L1')

        const reason = useSketchEditorStore.getState().applyConstraint('group')

        expect(reason).toContain('projected geometry')
        expect(handler).not.toHaveBeenCalled()
      })
    })

    describe('selection after the apply', () => {
      it('clears the normal selection once the constraint is authored', () => {
        const handler = vi.fn()
        setSketchCallback('onMutation', handler)
        useSketchEditorStore.getState().setActiveFeatureId('S1')
        // A primitive pick claim, so the empty selectedPicks below is not vacuous.
        useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L1', 'S1#L1')
        expect(useSketchEditorStore.getState().selectedPicks.size).toBe(1)

        expect(useSketchEditorStore.getState().applyConstraint('horizontal')).toBeNull()

        const state = useSketchEditorStore.getState()
        expect(handler).toHaveBeenCalledOnce()
        expect(state.normalSelection.size).toBe(0)
        expect(state.selectedPicks.size).toBe(0)
        expect(state.selectionDomain).toBe('sketch_2d')
      })

      it('clears the selection when a projection and the constraint ride one batch', () => {
        const handler = vi.fn()
        const batch = vi.fn()
        setSketchCallback('onMutation', handler)
        setSketchCallback('onMutationBatch', batch)
        useSketchEditorStore.getState().setActiveFeatureId('S1')
        useSketchEditorStore.getState().toggleNormalSelection('vertex:S1:L1:start')
        useSketchEditorStore.getState().toggleNormalSelection('@builtin_origin')

        expect(useSketchEditorStore.getState().applyConstraint('coincident')).toBeNull()

        expect(batch).toHaveBeenCalledOnce()
        expect(useSketchEditorStore.getState().normalSelection.size).toBe(0)
      })

      it('clears the filtered non-operands beside the real operands', () => {
        // The plane/edge pick was never an operand, but the act consumed the
        // selection as a whole, so it goes too.
        const handler = vi.fn()
        setSketchCallback('onMutation', handler)
        useSketchEditorStore.getState().setActiveFeatureId('S1')
        useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L1')
        useSketchEditorStore.getState().toggleNormalSelection('@ex1/edge/0')
        expect(useSketchEditorStore.getState().selectionDomain).toBe('mixed')

        expect(useSketchEditorStore.getState().applyConstraint('horizontal')).toBeNull()

        expect(handler).toHaveBeenCalledWith({
          type: 'add_constraint',
          featureId: 'S1',
          kind: 'horizontal',
          targets: ['entity:S1:L1'],
        })
        const state = useSketchEditorStore.getState()
        expect(state.normalSelection.has('@ex1/edge/0')).toBe(false)
        expect(state.normalSelection.size).toBe(0)
        expect(state.selectionDomain).toBe('sketch_2d')
      })

      it('keeps the selection when the operand count refuses', () => {
        const handler = vi.fn()
        setSketchCallback('onMutation', handler)
        useSketchEditorStore.getState().setActiveFeatureId('S1')
        useSketchEditorStore.getState().setEntityKindMap({ 'entity:S1:L1': 'line' })
        useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L1')

        expect(useSketchEditorStore.getState().applyConstraint('parallel'))
          .toBe('Parallel needs two operands (two lines), got one')

        expect(useSketchEditorStore.getState().normalSelection).toEqual(new Set(['entity:S1:L1']))
        expect(handler).not.toHaveBeenCalled()
      })

      it('keeps the selection when the redundancy gate refuses the add', () => {
        const handler = vi.fn()
        setSketchCallback('onMutation', handler)
        setSketchCallback('checkRedundantAdd', () => true)
        useSketchEditorStore.getState().setActiveFeatureId('S1')
        useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L1')

        expect(useSketchEditorStore.getState().applyConstraint('length')).toMatch(/would overconstrain/i)

        expect(useSketchEditorStore.getState().normalSelection).toEqual(new Set(['entity:S1:L1']))
        expect(handler).not.toHaveBeenCalled()
      })

      it('keeps the selection when the probe says the add would append nothing', () => {
        const handler = vi.fn()
        const batch = vi.fn()
        setSketchCallback('onMutation', handler)
        setSketchCallback('onMutationBatch', batch)
        setSketchCallback('checkRedundantAdd', () => null)
        useSketchEditorStore.getState().setActiveFeatureId('S1')
        useSketchEditorStore.getState().toggleNormalSelection('@builtin_origin')
        useSketchEditorStore.getState().toggleNormalSelection('vertex:S1:l1:start')

        expect(useSketchEditorStore.getState().applyConstraint('coincident')).toBeNull()

        expect(batch).not.toHaveBeenCalled()
        expect(handler).not.toHaveBeenCalled()
        expect(useSketchEditorStore.getState().normalSelection)
          .toEqual(new Set(['@builtin_origin', 'vertex:S1:l1:start']))
      })

      it('leaves the hover standing, the cursor is still over the geometry', () => {
        const handler = vi.fn()
        setSketchCallback('onMutation', handler)
        useSketchEditorStore.getState().setActiveFeatureId('S1')
        useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L1')
        useSketchEditorStore.getState().setHover('entity:S1:L1', null)

        expect(useSketchEditorStore.getState().applyConstraint('horizontal')).toBeNull()

        expect(useSketchEditorStore.getState().hoveredSelectionId).toBe('entity:S1:L1')
        expect(useSketchEditorStore.getState().normalSelection.size).toBe(0)
      })

      it('clears after a successful group', () => {
        const handler = vi.fn()
        setSketchCallback('onMutation', handler)
        useSketchEditorStore.getState().setActiveFeatureId('S1')
        useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L1')
        useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L2')

        expect(useSketchEditorStore.getState().applyConstraint('group')).toBeNull()

        expect(handler).toHaveBeenCalledOnce()
        expect(useSketchEditorStore.getState().normalSelection.size).toBe(0)
      })
    })
  })

  describe('toggleConstruction', () => {
    it('dispatches toggle_construction with entity targets', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L2')
      useSketchEditorStore.getState().toggleConstruction()
      expect(handler).toHaveBeenCalledWith({
        type: 'toggle_construction',
        targets: expect.arrayContaining(['entity:S1:L1', 'entity:S1:L2']),
      })
    })

    it('filters out non-entity selection items', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L1')
      useSketchEditorStore.getState().toggleNormalSelection('vertex:S1:L1:start')
      useSketchEditorStore.getState().toggleNormalSelection('constraint:S1:C1')
      useSketchEditorStore.getState().toggleConstruction()
      expect(handler).toHaveBeenCalledWith({
        type: 'toggle_construction',
        targets: ['entity:S1:L1'],
      })
    })

    it('dispatches a face projection member as one whole-wire toggle', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().toggleNormalSelection('entity:S1:fp1.e1')
      useSketchEditorStore.getState().toggleConstruction()
      // One mutation names the member; the applier flips the owning
      // constraint's flag once, so undo takes back the whole wire together.
      expect(handler).toHaveBeenCalledTimes(1)
      expect(handler).toHaveBeenCalledWith({
        type: 'toggle_construction',
        targets: ['entity:S1:fp1.e1'],
      })
    })

    it('does nothing when only non-entity items are selected', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().toggleNormalSelection('vertex:S1:L1:start')
      useSketchEditorStore.getState().toggleConstruction()
      expect(handler).not.toHaveBeenCalled()
    })

    it('does nothing with empty selection', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().toggleConstruction()
      expect(handler).not.toHaveBeenCalled()
    })

    it('does nothing with no mutation handler', () => {
      useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L1')
      expect(() => useSketchEditorStore.getState().toggleConstruction()).not.toThrow()
    })
  })

  describe('deleteSelected', () => {
    it('skips entities from a different feature', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('S1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:S2:L1')
      useSketchEditorStore.getState().deleteSelected()
      expect(handler).toHaveBeenCalledWith({
        type: 'delete',
        targets: ['entity:S1:L1'],
      })
    })

    it('does nothing when all selected entities belong to other features', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('S1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:S2:L1')
      useSketchEditorStore.getState().deleteSelected()
      expect(handler).not.toHaveBeenCalled()
    })

    it('clears selection after dispatch', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('S1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L1')
      useSketchEditorStore.getState().deleteSelected()
      expect(useSketchEditorStore.getState().normalSelection.size).toBe(0)
    })

    it('clears hoveredConstraintEntityIds after dispatch', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useEditorState.setState({
    activeFeatureId: 'S1',
    normalSelection: new Set(['constraint:S1:C1']),
    hoveredConstraintEntityIds: new Set(['entity:S1:L1']),
  })
      useSketchEditorStore.getState().deleteSelected()
      expect(useSketchEditorStore.getState().hoveredConstraintEntityIds.size).toBe(0)
    })

    it('deletes only matching sketch entities and skips feature and body ids in a mixed selection', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useSketchEditorStore.getState().setActiveFeatureId('S1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L1')
      useSketchEditorStore.getState().toggleNormalSelection('@ex1')
      useSketchEditorStore.getState().toggleNormalSelection('@body_ex1')
      useSketchEditorStore.getState().deleteSelected()
      expect(handler).toHaveBeenCalledWith({
        type: 'delete',
        targets: ['entity:S1:L1'],
      })
      expect(useSketchEditorStore.getState().normalSelection.size).toBe(0)
    })

    it('constraint click replaces selection instead of accumulating (bug fix: delete too much)', () => {
      useSketchEditorStore.getState().setActiveFeatureId('S1')
      useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L1')
      // Simulate clicking a constraint tile/dim label
      const st = useSketchEditorStore.getState()
      st.clearNormalSelection()
      st.addToNormalSelection('constraint:S1:C1')
      expect(useSketchEditorStore.getState().normalSelection).toEqual(new Set(['constraint:S1:C1']))
    })
  })

  describe('dimension constraint deletion', () => {
    it('deleteSelected removes dimension constraint when selected', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useEditorState.setState({
    activeFeatureId: 'S1',
    normalSelection: new Set(['constraint:S1:c_dim_linear_abc']),
  })

      useSketchEditorStore.getState().deleteSelected()

      expect(handler).toHaveBeenCalledOnce()
      expect(handler).toHaveBeenCalledWith({
        type: 'delete',
        targets: ['constraint:S1:c_dim_linear_abc'],
      })
      expect(useSketchEditorStore.getState().normalSelection.size).toBe(0)
    })

    it('deleteSelected does not clear non-matching selection', () => {
      const handler = vi.fn()
      setSketchCallback('onMutation', handler)
      useEditorState.setState({
    activeFeatureId: 'S1',
    normalSelection: new Set(['entity:S1:L1', 'constraint:S1:C1']),
  })
      useSketchEditorStore.getState().deleteSelected()
      expect(handler).toHaveBeenCalledWith({
        type: 'delete',
        targets: ['entity:S1:L1', 'constraint:S1:C1'],
      })
    })
  })

  describe('body operands: applicability and the projection batch', () => {
    const EDGE = emitWire(ancestry(['@b1'], 'edge'))
    const EDGE2 = emitWire(ancestry(['@b2'], 'edge'))
    const PART_VERTEX = emitWire(ancestry(['@b1'], 'vertex'))

    interface Run {
      reason: string | null
      group: import('@/types/cad').Mutation[] | undefined
    }

    function run(
      kind: string,
      picks: readonly string[],
      facts: Record<string, { kind: string; degenerate: boolean }> = {},
    ): Run {
      const batch = vi.fn()
      setSketchCallback('onMutation', () => {})
      setSketchCallback('onMutationBatch', batch)
      setSketchCallback('checkRedundantAdd', () => false)
      setSketchCallback('resolveProjectedEdge', (query: string) =>
        facts[query] ?? { kind: 'line', degenerate: false })
      useSketchEditorStore.getState().setActiveFeatureId('S1')
      useSketchEditorStore.getState().setEntityKindMap({
        'entity:S1:L1': 'line',
        'entity:S1:L2': 'line',
        'entity:S1:C1': 'circle',
        'entity:S1:A1': 'arc',
      })
      useSketchEditorStore.getState().clearNormalSelection()
      for (const pick of picks) useSketchEditorStore.getState().toggleNormalSelection(pick)
      const reason = useSketchEditorStore.getState().applyConstraint(kind)
      return { reason, group: batch.mock.calls[0]?.[0] }
    }

    const projectionKind = (group: import('@/types/cad').Mutation[] | undefined) =>
      group?.[0]?.type === 'add_projected_entity' ? group[0].kind : undefined
    const projectionId = (group: import('@/types/cad').Mutation[] | undefined) =>
      group?.[0]?.type === 'add_projected_entity' ? group[0].entityId : undefined

    it('coincident: a sketch point and a body vertex', () => {
      const { reason, group } = run('coincident', ['vertex:S1:L1:start', PART_VERTEX])
      expect(reason).toBeNull()
      expect(group?.map(m => m.type)).toEqual(['add_projected_entity', 'add_constraint'])
      expect(projectionKind(group)).toBe('point')
      expect(group?.[1]).toMatchObject({
        targets: ['vertex:S1:L1:start', `vertex:S1:${projectionId(group)}:xy`],
      })
    })

    it('coincident: a sketch point and a body line edge (point on the curve)', () => {
      const { reason, group } = run('coincident', ['vertex:S1:L1:start', EDGE])
      expect(reason).toBeNull()
      expect(projectionKind(group)).toBe('line')
      expect(group?.[1]).toMatchObject({
        targets: ['vertex:S1:L1:start', `entity:S1:${projectionId(group)}`],
      })
    })

    it('coincident: a body vertex and a sketch curve', () => {
      const { reason, group } = run('coincident', [PART_VERTEX, 'entity:S1:A1'])
      expect(reason).toBeNull()
      expect(projectionKind(group)).toBe('point')
      // Picked body vertex first, so the stored pair keeps that order.
      expect(group?.[1]).toMatchObject({
        targets: [`vertex:S1:${projectionId(group)}:xy`, 'entity:S1:A1'],
      })
    })

    it('horizontal: two points, one of them a body vertex', () => {
      const { reason, group } = run('horizontal', ['vertex:S1:L1:start', PART_VERTEX])
      expect(reason).toBeNull()
      expect(projectionKind(group)).toBe('point')
      expect(group?.[1]).toMatchObject({
        kind: 'horizontal',
        targets: ['vertex:S1:L1:start', `vertex:S1:${projectionId(group)}:xy`],
      })
    })

    it('parallel and normal: a sketch line and a body line edge', () => {
      for (const kind of ['parallel', 'normal']) {
        const { reason, group } = run(kind, ['entity:S1:L1', EDGE])
        expect(reason).toBeNull()
        expect(projectionKind(group)).toBe('line')
        expect(group?.[1]).toMatchObject({ kind, targets: ['entity:S1:L1', `entity:S1:${projectionId(group)}`] })
      }
    })

    it('colinear: a sketch point and a body line', () => {
      const { reason, group } = run('colinear', ['vertex:S1:L1:start', EDGE])
      expect(reason).toBeNull()
      expect(projectionKind(group)).toBe('line')
    })

    it('equal_length: a sketch line with a body line, and an arc with a body circle', () => {
      const line = run('equal_length', ['entity:S1:L1', EDGE])
      expect(line.reason).toBeNull()
      expect(projectionKind(line.group)).toBe('line')
      const arc = run('equal_length', ['entity:S1:A1', EDGE2], { [EDGE2]: { kind: 'circle', degenerate: false } })
      expect(arc.reason).toBeNull()
      expect(projectionKind(arc.group)).toBe('circle')
    })

    it('concentric: a sketch circle with a body circle, and with a body vertex as centre', () => {
      const curve = run('concentric', ['entity:S1:C1', EDGE], { [EDGE]: { kind: 'circle', degenerate: false } })
      expect(curve.reason).toBeNull()
      expect(projectionKind(curve.group)).toBe('circle')
      const centre = run('concentric', ['entity:S1:C1', PART_VERTEX])
      expect(centre.reason).toBeNull()
      expect(projectionKind(centre.group)).toBe('point')
    })

    it('tangent: a sketch line and a body circle edge', () => {
      const { reason, group } = run('tangent', ['entity:S1:L1', EDGE], { [EDGE]: { kind: 'circle', degenerate: false } })
      expect(reason).toBeNull()
      expect(projectionKind(group)).toBe('circle')
    })

    it('midpoint: a sketch point with a body line, a body vertex with a sketch line, three points', () => {
      expect(run('midpoint', ['vertex:S1:L1:start', EDGE]).reason).toBeNull()
      expect(run('midpoint', [PART_VERTEX, 'entity:S1:L1']).reason).toBeNull()
      const three = run('midpoint', ['vertex:S1:L1:start', 'vertex:S1:L1:end', PART_VERTEX])
      expect(three.reason).toBeNull()
      expect(projectionKind(three.group)).toBe('point')
    })

    it('point_distance: a sketch point and a body vertex', () => {
      const { reason, group } = run('point_distance', ['vertex:S1:L1:start', PART_VERTEX])
      expect(reason).toBeNull()
      expect(projectionKind(group)).toBe('point')
    })

    it('line_distance stores the line first when the sketch point was picked first', () => {
      const { reason, group } = run('line_distance', ['vertex:S1:L1:start', EDGE])
      expect(reason).toBeNull()
      expect(group?.[1]).toMatchObject({
        targets: [`entity:S1:${projectionId(group)}`, 'vertex:S1:L1:start'],
      })
    })

    it('line_distance refuses a pair without a whole line and says what to use', () => {
      for (const picks of [
        ['vertex:S1:L1:start', 'entity:S1:C1'],
        ['vertex:S1:L1:start', 'vertex:S1:L2:end'],
        ['vertex:S1:L1:start', PART_VERTEX],
      ]) {
        const { reason, group } = run('line_distance', picks)
        expect(reason).toBe('Line distance needs a whole line; use a point distance instead.')
        expect(group).toBeUndefined()
      }
    })

    it('refuses every body-only pick and emits no orphan projection', () => {
      const { reason, group } = run('parallel', [EDGE, EDGE2])
      expect(reason).toBe('Both picks are body geometry; nothing in the sketch would move.')
      expect(group).toBeUndefined()
    })

    it('refuses a lone body edge for the single-operand kinds', () => {
      const horizontal = run('horizontal', [EDGE])
      expect(horizontal.reason).toMatch(/nothing to move/)
      expect(horizontal.group).toBeUndefined()
      const length = run('length', [EDGE])
      expect(length.reason).toMatch(/pinned in place/)
      expect(length.group).toBeUndefined()
    })

    it('refuses an end-on body line for the directional kinds', () => {
      const facts = { [EDGE]: { kind: 'line', degenerate: true } }
      const parallel = run('parallel', ['entity:S1:L1', EDGE], facts)
      expect(parallel.reason).toMatch(/end-on/)
      expect(parallel.group).toBeUndefined()
      const colinear = run('colinear', ['entity:S1:L1', EDGE], facts)
      expect(colinear.reason).toMatch(/end-on/)
      expect(colinear.group).toBeUndefined()
    })

    it('refuses a body ellipse for equal and two curves for coincident', () => {
      const ellipse = run('equal_length', ['entity:S1:C1', EDGE], { [EDGE]: { kind: 'ellipse', degenerate: false } })
      expect(ellipse.reason).toMatch(/ellipse/)
      expect(ellipse.group).toBeUndefined()
      const coincident = run('coincident', ['entity:S1:L1', EDGE])
      expect(coincident.reason).toMatch(/two curves/)
      expect(coincident.group).toBeUndefined()
    })

    it('refuses fixed on a body pick and authors no group from one', () => {
      const fixed = run('fixed', [PART_VERTEX])
      expect(fixed.reason).toMatch(/already pinned/)
      expect(fixed.group).toBeUndefined()
      // The Group command reads its own membership before any projection is
      // planned; a body pick is not a member, so it authors nothing.
      const group = run('group', [EDGE])
      expect(group.reason).toBeNull()
      expect(group.group).toBeUndefined()
    })

    it('reuses a recorded projection on a second constraint instead of stacking one', () => {
      setSketchCallback('onMutation', () => {})
      const batch = vi.fn()
      setSketchCallback('onMutationBatch', batch)
      setSketchCallback('checkRedundantAdd', () => false)
      setSketchCallback('getProjectedSources', () => ([
        { source: EDGE, entityId: 'PE', kind: 'line' },
      ]))
      useSketchEditorStore.getState().setActiveFeatureId('S1')
      useSketchEditorStore.getState().setEntityKindMap({ 'entity:S1:L1': 'line' })
      useSketchEditorStore.getState().toggleNormalSelection('entity:S1:L1')
      useSketchEditorStore.getState().toggleNormalSelection(EDGE)
      expect(useSketchEditorStore.getState().applyConstraint('parallel')).toBeNull()
      expect(batch).not.toHaveBeenCalled()
    })
  })
})
