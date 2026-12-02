// Stage 6f: what the assembly viewport draws, asserted without a viewport.

import { describe, it, expect } from 'vitest'
import type { AssemblyDoc, PartResult, PartInstance, Transform3D } from '@/types/cad'
import { ASSEMBLY_BUILTIN_DEFAULTS } from '@/utils/assemblyBuiltins'
import {
  capBandsFor,
  drawnPoseTable,
  getAssemblyBuiltins,
  getAssemblyBuiltinsToRender,
  getAssemblyPartGroups,
  gizmoOrientation,
  gizmoOrigin,
  partBasesFor,
} from '@/utils/assemblyRender'
import type { ManipulationSession } from '@/utils/partManipulation'
import { IDENTITY_TRANSFORM, quatFromAxisAngle, makeTransform } from '@/utils/transform3d'
import type { BundleSheet } from '@/kernel/partBundle'

function instance(handle: string, extra: Partial<PartInstance> = {}): PartInstance {
  return { handle, doc_id: `doc-${handle}`, doc_rev: 1, transform: { ...IDENTITY_TRANSFORM }, ...extra }
}

function part(handle: string, index: number): PartResult {
  return {
    id: `${handle}:body_${index}`,
    created_by: handle,
    modified_by: [],
    mesh: { vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), faces: new Uint32Array([0, 1, 2]) },
  }
}

function partDict(...handles: string[]): Record<string, PartResult> {
  const out: Record<string, PartResult> = {}
  for (const h of handles) out[`${h}:body_0`] = part(h, 0)
  return out
}

function session(handle: string, seed: Transform3D, current: Transform3D): ManipulationSession {
  return { handle, seed, current }
}

/** One rectangle flat at the origin, in the part's own frame. */
function bundleSheet(): BundleSheet {
  return {
    thickness: 2,
    k: 0.44,
    bend_table: [],
    flat: {
      outer: [
        { kind: 'line', a: [0, 0], b: [10, 0], source_edge: 'e1' },
        { kind: 'line', a: [10, 0], b: [10, 20], source_edge: 'e2' },
        { kind: 'line', a: [10, 20], b: [0, 20], source_edge: 'e3' },
        { kind: 'line', a: [0, 20], b: [0, 0], source_edge: 'e4' },
      ],
      holes: [],
      bend_lines: [],
      forms: [],
      bend_table: [],
      fixed_frame: { rot: [1, 0, 0, 0, 1, 0, 0, 0, 1], trans: [0, 0, 0] },
      area: 200,
      bbox: [[0, 0], [10, 20]],
      min_web: 0,
    },
  }
}

// The defaults carry no `visible`: the planes are hidden, but the origin is the
// assembly's own datum and is always drawn. shown() flags the planes on.
const shownDefaults = ASSEMBLY_BUILTIN_DEFAULTS.map(f => ({ ...f, visible: true }))

describe('getAssemblyBuiltinsToRender', () => {
  it('draws the origin and its three planes once the planes are shown', () => {
    const doc: AssemblyDoc = { kind: 'assembly', features: shownDefaults }
    const items = getAssemblyBuiltinsToRender(doc)

    expect(items.map(i => i.id)).toEqual(['AssemblyOrigin', 'AssemblyTop', 'AssemblyFront', 'AssemblyRight'])
    expect(items[0].kind).toBe('origin')
    // Same orientation convention as the part editor's reference planes.
    expect(items.find(i => i.id === 'AssemblyFront')!.rotation).toEqual([0, 0, 0])
    expect(items.find(i => i.id === 'AssemblyTop')!.rotation).toEqual([-Math.PI / 2, 0, 0])
    expect(items.find(i => i.id === 'AssemblyRight')!.rotation).toEqual([0, Math.PI / 2, 0])
  })

  it('draws exactly the origin by default: only the planes are opt-in', () => {
    const doc: AssemblyDoc = { kind: 'assembly', features: [...ASSEMBLY_BUILTIN_DEFAULTS] }
    expect(getAssemblyBuiltinsToRender(doc).map(i => i.id)).toEqual(['AssemblyOrigin'])
  })

  it('ignores a stored visible:false on the origin', () => {
    const doc: AssemblyDoc = {
      kind: 'assembly',
      features: ASSEMBLY_BUILTIN_DEFAULTS.map(f => (
        f.kind === 'origin' ? { ...f, visible: false } : f
      )),
    }
    expect(getAssemblyBuiltinsToRender(doc).map(i => i.id)).toEqual(['AssemblyOrigin'])
  })

  it('draws the origin from the static anchors even with no features', () => {
    expect(getAssemblyBuiltinsToRender({ kind: 'assembly', features: [] }).map(i => i.id)).toEqual(['AssemblyOrigin'])
  })

  it('draws only the origin and the shown planes', () => {
    const doc: AssemblyDoc = {
      kind: 'assembly',
      features: ASSEMBLY_BUILTIN_DEFAULTS.map(f => ({ ...f, visible: f.id === 'AssemblyTop' })),
    }
    expect(getAssemblyBuiltinsToRender(doc).map(i => i.id)).toEqual(['AssemblyOrigin', 'AssemblyTop'])
  })

  it('ignores part instances, mates and an absent doc', () => {
    const doc: AssemblyDoc = {
      kind: 'assembly',
      features: [
        ...shownDefaults,
        { id: 'f1', kind: 'part_instance', instance: instance('p1') },
      ],
    }
    expect(getAssemblyBuiltinsToRender(doc)).toHaveLength(4)
    expect(getAssemblyBuiltinsToRender(null)).toEqual([])
  })

  it('does not render a part built-in that happens to share a feature id', () => {
    const doc: AssemblyDoc = { kind: 'assembly', features: [{ id: 'Top', kind: 'plane', visible: true }] }
    // The origin comes from the assembly's own anchors, not from a matching row.
    expect(getAssemblyBuiltinsToRender(doc).map(i => i.id)).toEqual(['AssemblyOrigin'])
  })
})

describe('getAssemblyBuiltins', () => {
  it('lists every built-in and reports the origin visible, the planes hidden by default', () => {
    const doc: AssemblyDoc = { kind: 'assembly', features: [...ASSEMBLY_BUILTIN_DEFAULTS] }
    const rows = getAssemblyBuiltins(doc)
    expect(rows.map(r => r.id)).toEqual(['AssemblyOrigin', 'AssemblyTop', 'AssemblyFront', 'AssemblyRight'])
    expect(rows.find(r => r.id === 'AssemblyOrigin')!.visible).toBe(true)
    expect(rows.filter(r => r.kind === 'plane').every(r => r.visible === false)).toBe(true)
    expect(rows.find(r => r.id === 'AssemblyTop')!.label).toBe('Top')
  })

  it('reports the origin visible even when the document stored visible:false', () => {
    const doc: AssemblyDoc = {
      kind: 'assembly',
      features: [{ id: 'AssemblyOrigin', kind: 'origin', visible: false }],
    }
    expect(getAssemblyBuiltins(doc)[0].visible).toBe(true)
  })

  it('reflects a shown plane', () => {
    const doc: AssemblyDoc = {
      kind: 'assembly',
      features: ASSEMBLY_BUILTIN_DEFAULTS.map(f => ({ ...f, visible: f.id === 'AssemblyFront' })),
    }
    expect(getAssemblyBuiltins(doc).find(r => r.id === 'AssemblyFront')!.visible).toBe(true)
  })

  it('lists nothing for an absent doc', () => {
    expect(getAssemblyBuiltins(null)).toEqual([])
  })
})

describe('getAssemblyPartGroups', () => {
  it('groups each instance-s bodies and leaves them at their solved pose', () => {
    const groups = getAssemblyPartGroups(partDict('p1', 'p2'), [instance('p1'), instance('p2')], null, new Set())

    expect(groups.map(g => g.handle)).toEqual(['p1', 'p2'])
    expect(groups[0].items).toHaveLength(1)
    // The solved transform is already baked into the vertices worker-side.
    expect(groups[0].position).toEqual([0, 0, 0])
    expect(groups[0].quaternion).toEqual([0, 0, 0, 1])
  })

  it('drops a hidden instance and an instance with no bodies', () => {
    const groups = getAssemblyPartGroups(
      partDict('p1', 'p2'),
      [instance('p1', { visible: false }), instance('p2'), instance('p3')],
      null,
      new Set(),
    )
    expect(groups.map(g => g.handle)).toEqual(['p2'])
  })

  it('marks the selected instance', () => {
    const groups = getAssemblyPartGroups(partDict('p1', 'p2'), [instance('p1'), instance('p2')], null, new Set(['p2']))
    expect(groups.map(g => g.selected)).toEqual([false, true])
  })

  it('swaps only the sheet body and places the flat at the solved instance pose', () => {
    const parts: Record<string, PartResult> = {
      'p1:body_0': part('p1', 0),
      'p1:body_1': part('p1', 1),
    }
    const folded = parts['p1:body_1'].mesh
    const groups = getAssemblyPartGroups(parts, [instance('p1')], null, new Set(), {}, {
      flatInstances: new Set(['p1']),
      // The first body has no flat: the array keeps body order.
      sheets: { p1: [undefined, bundleSheet()] },
      solvedTransforms: { p1: { ...IDENTITY_TRANSFORM, tx: 100 } },
    })
    const items = groups[0].items
    // The non-sheet body keeps its folded mesh; the sheet body draws the blank.
    expect(items[0].mesh).toEqual(parts['p1:body_0'].mesh)
    expect(items[1].mesh).not.toBe(folded)
    const xs = (items[1].mesh!.vertices as [number, number, number][]).map(v => v[0])
    expect(Math.min(...xs)).toBeCloseTo(100, 9)
    expect(Math.max(...xs)).toBeCloseTo(110, 9)
    // The blank's own edges travel with it.
    const edgeXs = items[1].edges.map(edge => edge.kind === 'line' ? edge.start[0] : Number.NaN)
    expect(Math.min(...edgeXs)).toBeCloseTo(100, 9)
  })

  it('still swaps the sheet body when a child leaf filter drops an earlier body', () => {
    const parts: Record<string, PartResult> = {
      'sub:body_0': { ...part('sub', 0), leaf_path: 'left' },
      'sub:body_1': { ...part('sub', 1), leaf_path: 'right' },
    }
    const groups = getAssemblyPartGroups(parts, [instance('sub')], null, new Set(), {}, {
      hiddenLeafPaths: new Set(['sub/left']),
      flatInstances: new Set(['sub']),
      sheets: { sub: [undefined, bundleSheet()] },
      solvedTransforms: { sub: IDENTITY_TRANSFORM },
    })
    expect(groups[0].items.map(item => item.leafPath)).toEqual(['right'])
    // The remaining item is body_1, so it draws the flat, not body_0's folded mesh.
    expect(groups[0].items[0].mesh).not.toEqual(parts['sub:body_1'].mesh)
  })

  it('filters one child leaf by the view-only eye and highlights the selected one', () => {
    const leaf = (index: number, leafPath: string): PartResult => ({
      ...part('sub', index),
      leaf_path: leafPath,
    })
    const parts: Record<string, PartResult> = {
      'sub:body_0': leaf(0, 'left'),
      'sub:body_1': leaf(1, 'right'),
    }
    const all = getAssemblyPartGroups(parts, [instance('sub')], null, new Set())
    expect(all[0].items.map(item => item.leafPath)).toEqual(['left', 'right'])

    const filtered = getAssemblyPartGroups(parts, [instance('sub')], null, new Set(), {}, {
      hiddenLeafPaths: new Set(['sub/left']),
      selectedLeafPath: 'right',
    })
    expect(filtered[0].items.map(item => item.leafPath)).toEqual(['right'])
    expect(filtered[0].selectedLeaf).toBe('right')
  })

  it('offsets only the dragged part, by the drag delta', () => {
    const drag = session('p2', IDENTITY_TRANSFORM, { ...IDENTITY_TRANSFORM, tx: 3, ty: 4 })
    const groups = getAssemblyPartGroups(partDict('p1', 'p2'), [instance('p1'), instance('p2')], drag, new Set())

    expect(groups[0].manipulating).toBe(false)
    expect(groups[0].position).toEqual([0, 0, 0])
    expect(groups[1].manipulating).toBe(true)
    expect(groups[1].position[0]).toBeCloseTo(3, 6)
    expect(groups[1].position[1]).toBeCloseTo(4, 6)
  })

  it('measures the offset against the session seed, so a mate-displaced part still tracks the pointer', () => {
    // The part was seeded at x=10 and dragged 2 further; the drawn mesh sits
    // wherever the mate solve put it, and must move by exactly the drag delta.
    const seed: Transform3D = { ...IDENTITY_TRANSFORM, tx: 10 }
    const drag = session('p1', seed, { ...seed, tx: 12 })
    const groups = getAssemblyPartGroups(partDict('p1'), [instance('p1')], drag, new Set())
    expect(groups[0].position[0]).toBeCloseTo(2, 6)
  })

  it('carries a gizmo rotation into the group quaternion', () => {
    const q = quatFromAxisAngle([0, 0, 1], Math.PI / 2)
    const drag = session('p1', IDENTITY_TRANSFORM, makeTransform([0, 0, 0], q))
    const groups = getAssemblyPartGroups(partDict('p1'), [instance('p1')], drag, new Set())
    expect(groups[0].quaternion[2]).toBeCloseTo(Math.SQRT1_2, 6)
    expect(groups[0].quaternion[3]).toBeCloseTo(Math.SQRT1_2, 6)
  })

  // What this function buys, and what it does not, spelled out so the next
  // reader knows where the memo protecting it has to sit.
  //
  // It is a pure rebuild: called twice with the very same arguments it returns
  // content-equal groups whose objects and `items` arrays are all NEW. Only the
  // leaves it does not construct -- the BodyRenderItem objects out of
  // getBodiesToRender, and the typed-array meshes inside them -- carry through.
  //
  // So the identity every AssemblyPartMesh sees is decided entirely upstream, by
  // whether AssemblyViewport's `groups` memo re-runs. That memo is keyed on
  // `instances` among others, which is exactly why the store hands back the
  // array it already holds when nothing about the parts changed
  // (`sameInstances`, stores/assemblyStore.ts). Without that, a doc edit that
  // moved no part still landed here and re-minted the whole render tree.
  it('rebuilds every group and items array it returns, keeping only the leaves', () => {
    const parts = partDict('p1', 'p2')
    const instances = [instance('p1'), instance('p2')]

    const first = getAssemblyPartGroups(parts, instances, null, new Set())
    const second = getAssemblyPartGroups(parts, instances, null, new Set())

    expect(second).toEqual(first)  // content-equal, group for group
    expect(second).not.toBe(first)
    for (let i = 0; i < first.length; i++) {
      expect(second[i]).not.toBe(first[i])
      expect(second[i].items).not.toBe(first[i].items)
      expect(second[i].items.map(it => it.key)).toEqual(first[i].items.map(it => it.key))
      // The mesh is the expensive part and it is never rebuilt: the render item
      // hands on the very Float32Array the solve produced.
      for (let j = 0; j < first[i].items.length; j++) {
        expect(second[i].items[j].mesh.vertices).toBe(first[i].items[j].mesh.vertices)
      }
    }
  })
})

describe('gizmoOrigin', () => {
  const solved: Record<string, Transform3D> = { p1: { ...IDENTITY_TRANSFORM, tx: 5 } }

  it('sits at the part-s solved origin', () => {
    const groups = getAssemblyPartGroups(partDict('p1'), [instance('p1')], null, new Set(['p1']))
    expect(gizmoOrigin('p1', groups, solved, [instance('p1')])).toEqual([5, 0, 0])
  })

  it('follows a live drag', () => {
    const drag = session('p1', IDENTITY_TRANSFORM, { ...IDENTITY_TRANSFORM, ty: 2 })
    const groups = getAssemblyPartGroups(partDict('p1'), [instance('p1')], drag, new Set(['p1']))
    const o = gizmoOrigin('p1', groups, solved, [instance('p1')])!
    expect(o[0]).toBeCloseTo(5, 6)
    expect(o[1]).toBeCloseTo(2, 6)
  })

  it('falls back to the placed transform before the first solve, and is null with no selection', () => {
    const groups = getAssemblyPartGroups(partDict('p1'), [instance('p1', { transform: { ...IDENTITY_TRANSFORM, tz: 7 } })], null, new Set(['p1']))
    expect(gizmoOrigin('p1', groups, {}, [instance('p1', { transform: { ...IDENTITY_TRANSFORM, tz: 7 } })])).toEqual([0, 0, 7])
    expect(gizmoOrigin(null, groups, solved, [instance('p1')])).toBeNull()
  })
})

describe('gizmoOrientation', () => {
  it('matches the part-s solved orientation, so the triad tilts with the part', () => {
    const q = quatFromAxisAngle([0, 0, 1], Math.PI / 2)
    const solved: Record<string, Transform3D> = { p1: makeTransform([0, 0, 0], q) }
    const groups = getAssemblyPartGroups(partDict('p1'), [instance('p1')], null, new Set(['p1']))
    const o = gizmoOrientation('p1', groups, solved, [instance('p1')])!
    expect(o[2]).toBeCloseTo(Math.SQRT1_2, 6)
    expect(o[3]).toBeCloseTo(Math.SQRT1_2, 6)
  })

  it('composes a live gizmo rotation onto the solved orientation', () => {
    // Solved at +90-deg about Z, then dragged another +90; the triad shows 180.
    const solved: Record<string, Transform3D> = { p1: makeTransform([0, 0, 0], quatFromAxisAngle([0, 0, 1], Math.PI / 2)) }
    const drag = session('p1', IDENTITY_TRANSFORM, makeTransform([0, 0, 0], quatFromAxisAngle([0, 0, 1], Math.PI / 2)))
    const groups = getAssemblyPartGroups(partDict('p1'), [instance('p1')], drag, new Set(['p1']))
    const o = gizmoOrientation('p1', groups, solved, [instance('p1')])!
    expect(o[2]).toBeCloseTo(1, 6)  // sin(90 deg) about Z
    expect(o[3]).toBeCloseTo(0, 6)  // cos(90 deg)
  })

  it('is null with no selection', () => {
    const groups = getAssemblyPartGroups(partDict('p1'), [instance('p1')], null, new Set(['p1']))
    expect(gizmoOrientation(null, groups, {}, [instance('p1')])).toBeNull()
  })
})

describe('drawnPoseTable', () => {
  it('carries a live drag and a settling offset onto the baked pose', () => {
    const solved: Record<string, Transform3D> = {
      p1: makeTransform([10, 0, 0], [0, 0, 0, 1]),
      p2: makeTransform([0, 10, 0], [0, 0, 0, 1]),
    }
    const drag = session('p1', solved.p1, { ...solved.p1, tx: 13 })
    const settling = { p2: { ...IDENTITY_TRANSFORM, ty: 5 } }

    const table = drawnPoseTable(solved, drag, settling)
    // The dragged part is at its solved pose plus the drag delta.
    expect([table.p1.tx, table.p1.ty]).toEqual([13, 0])
    // The settling part is at its baked pose plus the owed offset.
    expect([table.p2.tx, table.p2.ty]).toEqual([0, 15])
  })

  it('includes a handle that only has a settling offset', () => {
    const table = drawnPoseTable({}, null, { p9: { ...IDENTITY_TRANSFORM, tz: 4 } })
    expect(table.p9.tz).toBe(4)
  })

  it('is empty at rest', () => {
    expect(drawnPoseTable({}, null, {})).toEqual({})
  })
})

describe('capBandsFor', () => {
  it('numbers every drawn body uniquely across part groups', () => {
    const groups = getAssemblyPartGroups(
      {
        'p1:body_0': part('p1', 0),
        'p1:body_1': part('p1', 1),
        'p2:body_0': part('p2', 0),
      },
      [instance('p1'), instance('p2')],
      null,
      new Set(),
    )
    const bands = capBandsFor(groups)
    expect([...bands.keys()]).toEqual(['p1:body_0', 'p1:body_1', 'p2:body_0'])
    expect(new Set(bands.values()).size).toBe(3)
    expect([...bands.values()]).toEqual([0, 1, 2])
  })

  it('is empty with no groups', () => {
    expect(capBandsFor([]).size).toBe(0)
  })
})

describe('partBasesFor', () => {
  it('turns each part world basis with its own transform', () => {
    const q = quatFromAxisAngle([0, 0, 1], Math.PI / 2)
    const bases = partBasesFor({ p1: makeTransform([0, 0, 0], q) })
    // +90 deg about Z maps local x onto world +y.
    expect(bases.p1[0][0]).toBeCloseTo(0, 6)
    expect(bases.p1[0][1]).toBeCloseTo(1, 6)
  })

  it('is empty with no solved transform', () => {
    expect(partBasesFor({})).toEqual({})
  })
})
