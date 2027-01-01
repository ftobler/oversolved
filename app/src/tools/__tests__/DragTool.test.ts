import { describe, it, expect, vi, afterEach } from 'vitest'
import { createDragTool } from '@/tools/DragTool'
import type { DragToolContext } from '@/tools/DragTool'
import { setLastDragSolve } from '@/utils/geometry/dragSolveRegistry'
import { setSketchCallback } from '@/stores/sketchEditorCallbacks'
import type { PartDoc, Sketch } from '@/types/cad'

function createMockContext(overrides: Partial<DragToolContext> = {}): DragToolContext {
  return {
    normalSelection: new Set<string>(),
    hoveredSelectionId: null,
    isPointerDown: false,
    activeFeatureId: 'S1',
    hoveredVertexId: 'vertex:S1:L1:start',
    hoveredVertexPosition: [0, 0],
    hoveredSnapKind: null,
    onMutation: null,
    drag: null,
    dragPending: null,
    dragSnap: null,
    setDrag: vi.fn(),
    setDragPending: vi.fn(),
    setDragSnap: vi.fn(),
    startClient: [100, 100],
    pushMode: vi.fn(),
    popMode: vi.fn(),
    ...overrides,
  }
}

afterEach(() => {
  setLastDragSolve(null)
  setSketchCallback('getSketch', null)
  setSketchCallback('getDoc', null)
})

describe('DragTool', () => {
  describe('onPointerDown', () => {
    it('sets drag pending when hovering vertex', () => {
      const setDragPending = vi.fn()
      const tool = createDragTool()
      const context = createMockContext({
        setDragPending,
        activeFeatureId: 'S1',
        hoveredVertexId: 'vertex:S1:L1:start',
      })

      const result = tool.handlers.onPointerDown!({} as PointerEvent, [10, 10], context)

      expect(result).toBeNull()
      expect(setDragPending).toHaveBeenCalledWith(expect.objectContaining({
        type: 'vertex',
        vertexId: 'vertex:S1:L1:start',
        featureId: 'S1',
        entityId: 'L1',
        vertexKey: 'start',
      }))
    })

    it('sets drag pending for edge drag when hovering entity', () => {
      const setDragPending = vi.fn()
      const tool = createDragTool()
      const context = createMockContext({
        setDragPending,
        activeFeatureId: 'S1',
        hoveredVertexId: 'entity:S1:L1',
      })

      tool.handlers.onPointerDown!({} as PointerEvent, [10, 10], context)

      expect(setDragPending).toHaveBeenCalledWith(expect.objectContaining({
        type: 'edge',
        vertexId: 'entity:S1:L1',
        featureId: 'S1',
        entityId: 'L1',
      }))
    })

    it('an edge pending drag on a circle is unchanged at pointer-down', () => {
      // The tool stays solver-free: the mode (translate / radius / locked) is
      // resolved downstream by the WASM drag probe, not here. Pointer-down only
      // records a pending edge drag.
      const setDragPending = vi.fn()
      const tool = createDragTool()
      const context = createMockContext({
        setDragPending,
        activeFeatureId: 'S1',
        hoveredVertexId: 'entity:S1:C1',
      })

      tool.handlers.onPointerDown!({} as PointerEvent, [10, 10], context)

      expect(setDragPending).toHaveBeenCalledWith(expect.objectContaining({
        type: 'edge',
        vertexId: 'entity:S1:C1',
        featureId: 'S1',
        entityId: 'C1',
        vertexKey: '',
      }))
    })

    it('returns null when no hovered id', () => {
      const tool = createDragTool()
      const context = createMockContext({ hoveredVertexId: null })

      const result = tool.handlers.onPointerDown!({} as PointerEvent, [10, 10], context)

      expect(result).toBeNull()
    })

    it('returns null when no activeFeatureId', () => {
      const tool = createDragTool()
      const context = createMockContext({ activeFeatureId: null })

      const result = tool.handlers.onPointerDown!({} as PointerEvent, [10, 10], context)

      expect(result).toBeNull()
    })

    it('groups a vertex press when the vertex and another entity are selected', () => {
      const setDragPending = vi.fn()
      const tool = createDragTool()
      const context = createMockContext({
        setDragPending,
        normalSelection: new Set(['vertex:S1:L1:start', 'entity:S1:L2']),
        hoveredVertexId: 'vertex:S1:L1:start',
        activeFeatureId: 'S1',
      })

      tool.handlers.onPointerDown!({} as PointerEvent, [10, 10], context)

      expect(setDragPending).toHaveBeenCalledWith(expect.objectContaining({
        type: 'vertex',
        entityId: 'L1',
        vertexKey: 'start',
        group: [
          { entityId: 'L2', vertexKey: 'edge' },
          { entityId: 'L1', vertexKey: 'start' },
        ],
      }))
    })

    it('carries the whole coordinate point group on the pending drag', () => {
      const setDragPending = vi.fn()
      const tool = createDragTool()
      const sketch = {
        L1: { start: [0, 0], end: [5, 0] },
        L2: { start: [5, 0], end: [5, 5] },
      } as unknown as Sketch
      setSketchCallback('getSketch', () => sketch)
      const context = createMockContext({
        setDragPending,
        activeFeatureId: 'S1',
        hoveredVertexId: 'vertex:S1:L1:end',
      })

      tool.handlers.onPointerDown!({} as PointerEvent, [10, 10], context)

      expect(setDragPending).toHaveBeenCalledWith(expect.objectContaining({
        type: 'vertex',
        pointMembers: [
          { entityId: 'L1', vertexKey: 'end' },
          { entityId: 'L2', vertexKey: 'start' },
        ],
        pointGroupMembers: [
          { entityId: 'L1', vertexKey: 'end' },
          { entityId: 'L2', vertexKey: 'start' },
        ],
      }))
    })

    it('omits a held/projected member from writable members but keeps it in the full group', () => {
      const setDragPending = vi.fn()
      const tool = createDragTool()
      const sketch = {
        L1: { start: [0, 0], end: [5, 0] },
        L2: { start: [5, 0], end: [5, 5] },
      } as unknown as Sketch
      const doc = {
        version: 1, kind: 'part',
        features: [{
          id: 'S1', kind: 'sketch',
          entities: [{ id: 'L1', kind: 'line' }, { id: 'L2', kind: 'line' }],
          constraints: [{ id: 'p', kind: 'projection', target: '$L2', source: '@S0/L1' }],
        }],
      } as unknown as PartDoc
      setSketchCallback('getSketch', () => sketch)
      setSketchCallback('getDoc', () => doc)
      const context = createMockContext({
        setDragPending,
        activeFeatureId: 'S1',
        hoveredVertexId: 'vertex:S1:L1:end',
      })

      tool.handlers.onPointerDown!({} as PointerEvent, [10, 10], context)

      expect(setDragPending).toHaveBeenCalledWith(expect.objectContaining({
        type: 'vertex',
        pointMembers: [{ entityId: 'L1', vertexKey: 'end' }],
        pointGroupMembers: [
          { entityId: 'L1', vertexKey: 'end' },
          { entityId: 'L2', vertexKey: 'start' },
        ],
      }))
    })

    it('drops a held pressed anchor from writable members and keeps the free partner', () => {
      const setDragPending = vi.fn()
      const tool = createDragTool()
      const sketch = {
        L1: { start: [0, 0], end: [5, 0] },
        L2: { start: [5, 0], end: [5, 5] },
      } as unknown as Sketch
      const doc = {
        version: 1, kind: 'part',
        features: [{
          id: 'S1', kind: 'sketch',
          entities: [{ id: 'L1', kind: 'line' }, { id: 'L2', kind: 'line' }],
          constraints: [{ id: 'p', kind: 'projection', target: '$L1', source: '@S0/L1' }],
        }],
      } as unknown as PartDoc
      setSketchCallback('getSketch', () => sketch)
      setSketchCallback('getDoc', () => doc)
      const context = createMockContext({
        setDragPending,
        activeFeatureId: 'S1',
        hoveredVertexId: 'vertex:S1:L1:end',
      })

      tool.handlers.onPointerDown!({} as PointerEvent, [10, 10], context)

      expect(setDragPending).toHaveBeenCalledWith(expect.objectContaining({
        type: 'vertex',
        pointMembers: [{ entityId: 'L2', vertexKey: 'start' }],
        pointGroupMembers: [
          { entityId: 'L1', vertexKey: 'end' },
          { entityId: 'L2', vertexKey: 'start' },
        ],
      }))
    })
  })

  describe('onPointerMove', () => {
    it('initiates vertex drag when threshold exceeded', () => {
      const setDragPending = vi.fn()
      const setDrag = vi.fn()
      const tool = createDragTool()
      const context = createMockContext({
        setDragPending,
        setDrag,
        startClient: [100, 100],
        dragPending: {
          type: 'vertex',
          vertexId: 'vertex:S1:L1:start',
          featureId: 'S1',
          entityId: 'L1',
          vertexKey: 'start',
          startWorld: [0, 0],
        },
      })

      tool.handlers.onPointerMove!({ clientX: 200, clientY: 200 } as PointerEvent, [10, 10], null, context)

      expect(setDrag).toHaveBeenCalled()
    })

    it('initiates edge drag when threshold exceeded, resolves startWorld', () => {
      const setDrag = vi.fn()
      const tool = createDragTool()
      const context = createMockContext({
        setDrag,
        startClient: [100, 100],
        dragPending: {
          type: 'edge',
          vertexId: 'entity:S1:L1',
          featureId: 'S1',
          entityId: 'L1',
          vertexKey: '',
          startWorld: [0, 0],
        },
      })

      tool.handlers.onPointerMove!({ clientX: 200, clientY: 200 } as PointerEvent, [5, 5], null, context)

      // A gesture starts uncommitted; only pointer-up can say a solve is coming.
      expect(setDrag).toHaveBeenCalledWith(expect.objectContaining({
        type: 'edge',
        startWorld: [5, 5],  // resolved from worldPt (cursor position at activation)
        currentWorld: [5, 5],
      }), false)
    })

    it('starts a vertex-pressed group at the activation point', () => {
      const setDrag = vi.fn()
      const tool = createDragTool()
      const group = [
        { entityId: 'L2', vertexKey: 'edge' },
        { entityId: 'L1', vertexKey: 'start' },
      ]
      const context = createMockContext({
        setDrag,
        startClient: [100, 100],
        dragPending: {
          type: 'vertex',
          vertexId: 'vertex:S1:L1:start',
          featureId: 'S1',
          entityId: 'L1',
          vertexKey: 'start',
          startWorld: [0, 0],
          group,
        },
      })

      tool.handlers.onPointerMove!({ clientX: 200, clientY: 200 } as PointerEvent, [5, 5], null, context)

      // A group drag is a translation, so its startWorld is the cursor at
      // activation, not the press point the vertex gesture kept.
      expect(setDrag).toHaveBeenCalledWith(expect.objectContaining({
        type: 'vertex',
        startWorld: [5, 5],
        currentWorld: [5, 5],
        group,
      }), false)
    })

    it('leaves per-move updates to the view once a drag is live', () => {
      const setDrag = vi.fn()
      const tool = createDragTool()
      const context = createMockContext({
        setDrag,
        startClient: [100, 100],
        dragPending: {
          type: 'vertex',
          vertexId: 'vertex:S1:L1:start',
          featureId: 'S1',
          entityId: 'L1',
          vertexKey: 'start',
          startWorld: [0, 0],
        },
        drag: {
          type: 'vertex',
          vertexId: 'vertex:S1:L1:start',
          featureId: 'S1',
          entityId: 'L1',
          vertexKey: 'start',
          startWorld: [0, 0],
          currentWorld: [1, 1],
          startClient: [100, 100],
        },
      })

      tool.handlers.onPointerMove!({ clientX: 220, clientY: 240 } as PointerEvent, [4.2, 2.4], null, context)

      // The tool's context always carries drag: null at activation; Dragging.tsx
      // owns the live update, so the tool must not re-publish here.
      expect(setDrag).not.toHaveBeenCalled()
    })

    it('ignores a move when no drag is pending', () => {
      const setDrag = vi.fn()
      const tool = createDragTool()
      const context = createMockContext({ setDrag, dragPending: null, drag: null })

      tool.handlers.onPointerMove!({ clientX: 200, clientY: 200 } as PointerEvent, [1, 1], null, context)

      expect(setDrag).not.toHaveBeenCalled()
    })

    it('does not initiate drag when below threshold', () => {
      const setDrag = vi.fn()
      const tool = createDragTool()
      const context = createMockContext({
        setDrag,
        dragPending: {
          type: 'vertex',
          vertexId: 'vertex:S1:L1:start',
          featureId: 'S1',
          entityId: 'L1',
          vertexKey: 'start',
          startWorld: [0, 0],
        },
      })

      tool.handlers.onPointerMove!({} as PointerEvent, [0.01, 0.01], null, context)

      expect(setDrag).not.toHaveBeenCalled()
    })
  })

  describe('onPointerUp', () => {
    it('emits move_vertex when drag completed', () => {
      const setDragPending = vi.fn()
      const setDrag = vi.fn()
      const onMutation = vi.fn()
      const tool = createDragTool()
      const context = createMockContext({
        setDragPending,
        setDrag,
        onMutation,
        dragPending: {
          type: 'vertex',
          vertexId: 'vertex:S1:L1:start',
          featureId: 'S1',
          entityId: 'L1',
          vertexKey: 'start',
          startWorld: [0, 0],
        },
        drag: {
          type: 'vertex',
          vertexId: 'vertex:S1:L1:start',
          featureId: 'S1',
          entityId: 'L1',
          vertexKey: 'start',
          startWorld: [0, 0],
          currentWorld: [10, 10],
          startClient: [100, 100],
        },
      })

      tool.handlers.onPointerUp!({} as PointerEvent, [10, 10], null, context)

      expect(onMutation).toHaveBeenCalledWith({
        type: 'move_vertex',
        featureId: 'S1',
        entityId: 'L1',
        vertexKey: 'start',
        to: [10, 10],
      })
      // The clear and the commit verdict are one write.
      expect(setDrag).toHaveBeenCalledWith(null, true)
    })

    it('emits move_entity when edge drag completed', () => {
      const setDrag = vi.fn()
      const onMutation = vi.fn()
      const tool = createDragTool()
      const context = createMockContext({
        onMutation,
        setDrag,
        dragPending: {
          type: 'edge',
          vertexId: 'entity:S1:L1',
          featureId: 'S1',
          entityId: 'L1',
          vertexKey: '',
          startWorld: [2, 3],
        },
        drag: {
          type: 'edge',
          vertexId: 'entity:S1:L1',
          featureId: 'S1',
          entityId: 'L1',
          vertexKey: '',
          startWorld: [2, 3],
          currentWorld: [7, 9],
          startClient: [100, 100],
        },
      })

      tool.handlers.onPointerUp!({} as PointerEvent, [7, 9], null, context)

      expect(onMutation).toHaveBeenCalledWith({
        type: 'move_entity',
        featureId: 'S1',
        entityId: 'L1',
        delta: [5, 6],  // 7-2, 9-3
      })
      expect(setDrag).toHaveBeenCalledWith(null, true)
    })

    it('reports no commit for a locked edge drag, which emits no mutation', () => {
      // A fully constrained circle resolves to 'locked' and commits nothing, so
      // no solve is coming. The hold must not freeze this gesture's preview.
      const onMutation = vi.fn()
      const setDrag = vi.fn()
      setLastDragSolve({ featureId: 'S1', mode: 'locked' })
      const tool = createDragTool()
      const context = createMockContext({
        onMutation,
        setDrag,
        dragPending: {
          type: 'edge',
          vertexId: 'entity:S1:C1',
          featureId: 'S1',
          entityId: 'C1',
          vertexKey: '',
          startWorld: [2, 3],
        },
        drag: {
          type: 'edge',
          vertexId: 'entity:S1:C1',
          featureId: 'S1',
          entityId: 'C1',
          vertexKey: '',
          startWorld: [2, 3],
          currentWorld: [7, 9],
          startClient: [100, 100],
        },
      })

      tool.handlers.onPointerUp!({} as PointerEvent, [7, 9], null, context)

      expect(onMutation).not.toHaveBeenCalled()
      expect(setDrag).toHaveBeenCalledWith(null, false)
    })

    it('reports no commit when no onMutation sink is registered', () => {
      // A mutation exists but nothing will apply it, so no solve is coming.
      const setDrag = vi.fn()
      const tool = createDragTool()
      const context = createMockContext({
        onMutation: null,
        setDrag,
        dragPending: {
          type: 'edge',
          vertexId: 'entity:S1:L1',
          featureId: 'S1',
          entityId: 'L1',
          vertexKey: '',
          startWorld: [2, 3],
        },
        drag: {
          type: 'edge',
          vertexId: 'entity:S1:L1',
          featureId: 'S1',
          entityId: 'L1',
          vertexKey: '',
          startWorld: [2, 3],
          currentWorld: [7, 9],
          startClient: [100, 100],
        },
      })

      tool.handlers.onPointerUp!({} as PointerEvent, [7, 9], null, context)

      expect(setDrag).toHaveBeenCalledWith(null, false)
    })

    it('does not emit when movement below threshold', () => {
      const onMutation = vi.fn()
      const tool = createDragTool()
      const context = createMockContext({
        onMutation,
        dragPending: {
          type: 'vertex',
          vertexId: 'vertex:S1:L1:start',
          featureId: 'S1',
          entityId: 'L1',
          vertexKey: 'start',
          startWorld: [0, 0],
        },
      })

      tool.handlers.onPointerUp!({} as PointerEvent, [0.01, 0.01], null, context)

      expect(onMutation).not.toHaveBeenCalled()
    })
  })

  describe('tool properties', () => {
    it('has correct id', () => {
      const tool = createDragTool()
      expect(tool.id).toBe('drag')
    })

    it('has correct category', () => {
      const tool = createDragTool()
      expect(tool.category).toBe('drag')
    })

    it('supports vertex, edge, and dim_label drag modes', () => {
      const tool = createDragTool()
      expect(tool.dragModes).toContain('vertex')
      expect(tool.dragModes).toContain('edge')
      expect(tool.dragModes).toContain('dim_label')
    })
  })
})
