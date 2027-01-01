import { describe, expect, it } from 'vitest'
import {
  NOT_OURS, OTHER_WORKSPACE, assemblyClipCentre, assemblyCopyMessage, buildAssemblyClip,
  parseAssemblyClip, planAssemblyPaste, serializeAssemblyClip, type AssemblyPartsClip,
  type AssemblyPasteContext,
} from '@/utils/clipboard/assemblyClipboard'
import { pasteParts } from '@/utils/assemblyMutations'
import type { AssemblyDoc, Transform3D } from '@/types/cad'

const pose = (tx: number): Transform3D => ({ tx, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 })

function instance(id: string, handle: string, docId: string, tx: number, fixed = false) {
  return {
    id, kind: 'part_instance' as const,
    instance: { handle, doc_id: docId, doc_rev: 2, transform: pose(tx), visible: true, ...(fixed && { fixed: true }) },
  }
}

// Three parts: a and b are copied, c is not. m1 joins the copied pair, m2 runs
// from a to the uncopied c, m3 pins b to the assembly frame.
function sourceDoc(): AssemblyDoc {
  return {
    kind: 'assembly',
    features: [
      instance('fa', 'a', 'd-a', 1, true),
      instance('fb', 'b', 'd-b', 2),
      instance('fc', 'c', 'd-c', 3),
      { id: 'm1', kind: 'mate', mate: {
        kind: 'rotating', label: 'Hinge', ref_a: { part: 'a', anchor: 'axis' },
        ref_b: { part: 'b', anchor: 'bore', axis_anchor: 'b/face' }, limit_min: -30, flip: true,
      } },
      { id: 'm2', kind: 'mate', mate: { kind: 'fixed', ref_a: { part: 'a', anchor: 'x' }, ref_b: { part: 'c', anchor: 'y' } } },
      { id: 'm3', kind: 'mate', mate: {
        kind: 'fixed', ref_a: { part: '__assembly', anchor: 'AssemblyOrigin' }, ref_b: { part: 'b', anchor: 'z' },
      } },
    ],
    part_style: { a: { name: 'Lid', color: '#ff0000' } } as AssemblyDoc['part_style'],
  }
}

function clip(): AssemblyPartsClip {
  return buildAssemblyClip(sourceDoc(), ['b', 'a'], { a: pose(10) }, 'ws-1', [40, 5, -2])!.clip
}

describe('buildAssemblyClip', () => {
  it('copies the parts in document order with their drawn pose, and only the internal mate', () => {
    const built = buildAssemblyClip(sourceDoc(), ['b', 'a'], { a: pose(10) }, 'ws-1', null)!
    expect(built.clip).not.toHaveProperty('center')
    expect(built.clip.parts).toEqual([
      // The settled pose wins over the stored seed; no fixed flag, no style.
      { key: 'a', doc_id: 'd-a', doc_rev: 2, transform: pose(10) },
      { key: 'b', doc_id: 'd-b', doc_rev: 2, transform: pose(2) },
    ])
    expect(built.clip.mates).toEqual([{
      kind: 'rotating', ref_a: { part: 'a', anchor: 'axis' },
      ref_b: { part: 'b', anchor: 'bore', axis_anchor: 'b/face' }, limit_min: -30, flip: true,
    }])
    // m2 (to the uncopied part) and m3 (to the frame) are dropped and counted.
    expect(built.droppedMates).toBe(2)
    expect(JSON.stringify(built.clip)).not.toContain('Lid')
  })

  it('returns null when no handle names an instance', () => {
    expect(buildAssemblyClip(sourceDoc(), ['m1', 'ghost'], {}, 'ws', null)).toBeNull()
  })

  it('round-trips through its text', () => {
    expect(parseAssemblyClip(serializeAssemblyClip(clip()))).toEqual(clip())
  })

  it('carries a part_id on copy and paste, and refuses a malformed one', () => {
    const doc = sourceDoc()
    const inst = doc.features![0] as { instance: { part_id?: string } }
    inst.instance.part_id = 'body_a'
    const built = buildAssemblyClip(doc, ['a'], {}, 'ws-1', null)!.clip
    expect(built.parts[0].part_id).toBe('body_a')
    const parsed = parseAssemblyClip(serializeAssemblyClip(built))
    expect(parsed).toEqual(built)
    const ctx: AssemblyPasteContext = {
      doc: { kind: 'assembly', features: [] },
      workspace: 'ws-1',
      knownPartIds: new Set(['d-a']),
      knownAssemblyIds: new Set(),
      nameOf: () => 'A',
      cycleReasonFor: () => undefined,
    }
    const plan = planAssemblyPaste(built, ctx)
    expect('parts' in plan && plan.parts[0].partId).toBe('body_a')
    const raw = JSON.parse(serializeAssemblyClip(built)) as { parts: Record<string, unknown>[] }
    raw.parts[0].part_id = ''
    expect(parseAssemblyClip(JSON.stringify(raw))).toEqual({
      reason: 'Part a in the clipboard is not valid: part_id must be a non-empty string when present.',
    })
  })
})

describe('parseAssemblyClip', () => {
  const text = (patch: (raw: Record<string, unknown>) => void): string => {
    const raw = JSON.parse(serializeAssemblyClip(clip())) as Record<string, unknown>
    patch(raw)
    return JSON.stringify(raw)
  }

  it('leaves text that is not ours to the caller as NOT_OURS', () => {
    expect(parseAssemblyClip('hello')).toEqual({ reason: NOT_OURS })
    expect(parseAssemblyClip('{"a":1}')).toEqual({ reason: NOT_OURS })
  })

  it('refuses a newer format and an unknown kind', () => {
    expect(parseAssemblyClip(text(raw => { raw.oversolved = 3 }))).toEqual({
      reason: 'The clipboard holds parts from a newer Oversolved (format 3); this version reads format 1.',
    })
    expect(parseAssemblyClip(text(raw => { raw.kind = 'features' }))).toEqual({
      reason: 'The clipboard holds features, which cannot be pasted into an assembly.',
    })
  })

  it('refuses malformed rows with their messages', () => {
    expect(parseAssemblyClip(text(raw => { (raw.parts as Record<string, unknown>[])[0].transform = { tx: 1 } }))).toEqual({
      reason: 'Part a in the clipboard is not valid: transform must hold seven finite numbers.',
    })
    expect(parseAssemblyClip(text(raw => { (raw.parts as Record<string, unknown>[])[1].key = 'a' }))).toEqual({
      reason: 'Part a in the clipboard is not valid: the key appears twice.',
    })
    expect(parseAssemblyClip(text(raw => { (raw.parts as Record<string, unknown>[])[0].doc_id = '' }))).toEqual({
      reason: 'Part a in the clipboard is not valid: doc_id must name a document.',
    })
    expect(parseAssemblyClip(text(raw => {
      ((raw.mates as Record<string, unknown>[])[0].ref_b as Record<string, unknown>).part = 'c'
    }))).toEqual({
      reason: 'Mate 1 in the clipboard is not valid: ref_b names c, which is not in the copied parts.',
    })
    expect(parseAssemblyClip(text(raw => { (raw.mates as Record<string, unknown>[])[0].kind = 'glue' }))).toEqual({
      reason: 'Mate 1 in the clipboard is not valid: unknown kind glue.',
    })
    expect(parseAssemblyClip(text(raw => { raw.parts = [] }))).toEqual({
      reason: 'The clipboard holds no assembly parts.',
    })
  })

  it('reads the centre, and falls back to the middle of the origins without one', () => {
    const parsed = parseAssemblyClip(text(() => {}))
    if ('reason' in parsed) throw new Error(parsed.reason)
    expect(assemblyClipCentre(parsed)).toEqual([40, 5, -2])

    const older = parseAssemblyClip(text(raw => { delete raw.center }))
    if ('reason' in older) throw new Error(older.reason)
    expect(older).not.toHaveProperty('center')
    // The origins sit at x 10 and x 2.
    expect(assemblyClipCentre(older)).toEqual([6, 0, 0])
  })

  it.each([[null], ['here'], [[1, 2]], [[1, 2, 3, 4]], [[1, 2, 'x']], [[1, 2, null]]])(
    'refuses the centre %j',
    center => {
      expect(parseAssemblyClip(text(raw => { raw.center = center }))).toEqual({
        reason: 'The parts in the clipboard are not valid: center must hold three finite numbers.',
      })
    },
  )

  it('drops fields the format does not carry', () => {
    const parsed = parseAssemblyClip(text(raw => {
      (raw.parts as Record<string, unknown>[])[0].fixed = true
      ;(raw.mates as Record<string, unknown>[])[0].label = 'Sneaky'
    }))
    if ('reason' in parsed) throw new Error(parsed.reason)
    expect(parsed.parts[0]).not.toHaveProperty('fixed')
    expect(parsed.mates[0]).not.toHaveProperty('label')
  })
})

function targetDoc(): AssemblyDoc {
  return {
    kind: 'assembly',
    features: [
      instance('fx', 'x', 'd-a', 0),
      { id: 'mx', kind: 'mate', mate: {
        kind: 'rotating', label: 'Rotating 1', ref_a: { part: 'x', anchor: 'p' }, ref_b: { part: 'x', anchor: 'q' },
      } },
    ],
  }
}

function context(overrides: Partial<AssemblyPasteContext> = {}): AssemblyPasteContext {
  let handle = 0
  let id = 0
  return {
    doc: targetDoc(),
    workspace: 'ws-1',
    knownPartIds: new Set(['d-a', 'd-b']),
    knownAssemblyIds: new Set(),
    nameOf: docId => ({ 'd-a': 'Lid', 'd-b': 'Box' })[docId],
    cycleReasonFor: () => undefined,
    mintHandle: () => `h${++handle}`,
    mintId: () => `id${++id}`,
    ...overrides,
  }
}

describe('planAssemblyPaste', () => {
  it('mints new handles and ids, keeps the pose and remaps the mate refs', () => {
    const plan = planAssemblyPaste(clip(), context())
    if ('reason' in plan) throw new Error(plan.reason)
    expect(plan.handles).toEqual(['h1', 'h2'])
    expect(plan.parts).toEqual([
      { docId: 'd-a', docRev: 2, handle: 'h1', featureId: 'id1', transform: pose(10) },
      { docId: 'd-b', docRev: 2, handle: 'h2', featureId: 'id2', transform: pose(2) },
    ])
    expect(plan.mates).toEqual([{
      id: 'id3',
      mate: {
        kind: 'rotating', ref_a: { part: 'h1', anchor: 'axis' },
        // A composite anchor names the sub-assembly's own inner child, which
        // the copy shares, so it is kept even when it spells the source key.
        ref_b: { part: 'h2', anchor: 'bore', axis_anchor: 'b/face' }, limit_min: -30, flip: true,
      },
    }])
  })

  it('moves every part by one shift, keeping rotations, layout and mates', () => {
    const turned = clip()
    turned.parts[1].transform = { tx: 2, ty: 3, tz: 4, qx: 0, qy: 0.6, qz: 0, qw: 0.8 }
    const still = planAssemblyPaste(turned, context())
    const moved = planAssemblyPaste(turned, context(), [100, -20, 0.5])
    if ('reason' in still || 'reason' in moved) throw new Error('refused')
    expect(moved.parts.map(p => p.transform)).toEqual([
      { ...pose(110), ty: -20, tz: 0.5 },
      { tx: 102, ty: -17, tz: 4.5, qx: 0, qy: 0.6, qz: 0, qw: 0.8 },
    ])
    expect(moved.mates).toEqual(still.mates)
    expect(still.parts.map(p => p.transform)).toEqual(turned.parts.map(p => p.transform))
  })

  it('never reuses a handle or id the target already holds', () => {
    const handles = ['x', 'x', 'n1', 'n2']
    const ids = ['fx', 'mx', 'i1', 'i2', 'i3']
    const plan = planAssemblyPaste(clip(), context({
      mintHandle: (_doc, taken) => {
        let next = handles.shift()!
        while (next === 'x' || taken.has(next)) next = handles.shift()!
        return next
      },
      mintId: () => ids.shift()!,
    }))
    if ('reason' in plan) throw new Error(plan.reason)
    expect(plan.handles).toEqual(['n1', 'n2'])
    expect(plan.parts.map(p => p.featureId)).toEqual(['i1', 'i2'])
    expect(plan.mates[0].id).toBe('i3')
  })

  it('lands through the reducer with a label that does not clash', () => {
    const plan = planAssemblyPaste(clip(), context())
    if ('reason' in plan) throw new Error(plan.reason)
    const after = pasteParts(targetDoc(), plan.parts, plan.mates)
    const mate = after.features!.find(f => f.id === 'id3')!.mate!
    expect(mate.label).toBe('Rotating 2')
  })

  it('pastes nothing when one document is unknown (all or none)', () => {
    expect(planAssemblyPaste(clip(), context({ knownPartIds: new Set(['d-a']) }))).toEqual({
      reason: 'Part Box no longer exists in this workspace.',
    })
    expect(planAssemblyPaste(clip(), context({ knownPartIds: new Set(['d-a']), nameOf: () => undefined }))).toEqual({
      reason: 'A copied part no longer exists in this workspace.',
    })
  })

  it('names another workspace when the clip came from one', () => {
    expect(planAssemblyPaste(clip(), context({ workspace: 'ws-2', knownPartIds: new Set() }))).toEqual({
      reason: OTHER_WORKSPACE,
    })
  })

  it('refuses a sub-assembly that would close a cycle, in the picker words', () => {
    const reason = 'Adding Box would make a circular assembly: this assembly > Box > this assembly'
    expect(planAssemblyPaste(clip(), context({
      cycleReasonFor: docId => (docId === 'd-b' ? reason : undefined),
    }))).toEqual({ reason })
  })

  it('skips the id check while the workspace list has not landed', () => {
    const plan = planAssemblyPaste(clip(), context({ knownPartIds: null }))
    expect('reason' in plan).toBe(false)
  })
})

describe('assemblyCopyMessage', () => {
  it('counts parts, carried mates and dropped mates', () => {
    expect(assemblyCopyMessage(1, 0, 0)).toBe('Copied 1 part.')
    expect(assemblyCopyMessage(2, 1, 3)).toBe('Copied 2 parts and 1 mate; 3 mates to other parts were not copied.')
    expect(assemblyCopyMessage(2, 2, 1)).toBe('Copied 2 parts and 2 mates; 1 mate to other parts was not copied.')
  })
})
