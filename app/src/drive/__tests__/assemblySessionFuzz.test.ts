// The assembly session fuzz: seeded random operations, folds, undos and redo on
// the real Rust session, with a committed per-seed baseline. It is the phase's
// assembly ratchet: a change to a reducer, the session or the bake shows up as a
// moved hash or a moved undo depth and fails by seed.
//
// Run with ASSEMBLY_FUZZ_REGEN=1 to rewrite the baseline after an intentional
// change. Regenerating is a review step: the diff is the behaviour change.

import { describe, expect, it } from 'vitest'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { docHashOf } from '@/drive/docHash'
import { AssemblySession } from '@/session/assemblySession'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import type { AssemblyDoc, MateKind } from '@/types/cad'

const docWasm = loadDocWasmNode()
const Engine = docWasm?.AssemblyEngine
const describeReal = Engine ? describe : describe.skip

const SEEDS = Number(process.env.ASSEMBLY_FUZZ_SEEDS ?? 32)
const STEPS = Number(process.env.ASSEMBLY_FUZZ_STEPS ?? 30)
const REGEN = process.env.ASSEMBLY_FUZZ_REGEN === '1'

interface SeedSignature {
  finalHash: string
  transcriptHash: string
  undoDepth: number
  redoDepth: number
}

const baselinePath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  'assemblySessionFuzz.baseline.json',
)

function readBaseline(): Record<string, SeedSignature> {
  try {
    return JSON.parse(readFileSync(baselinePath, 'utf8')) as Record<string, SeedSignature>
  } catch {
    return {}
  }
}

/** mulberry32, the same tiny generator the drive's seeded ids use. */
function rng(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function emptyDoc(): AssemblyDoc {
  return {
    version: 10,
    kind: 'assembly',
    features: [
      { id: 'AssemblyOrigin', kind: 'origin' },
      { id: 'AssemblyTop', kind: 'plane' },
      { id: 'AssemblyFront', kind: 'plane' },
      { id: 'AssemblyRight', kind: 'plane' },
    ],
  }
}

function parts(doc: AssemblyDoc): string[] {
  return (doc.features ?? [])
    .filter(feature => feature.kind === 'part_instance')
    .map(feature => feature.instance!.handle)
}

function mates(doc: AssemblyDoc): string[] {
  return (doc.features ?? [])
    .filter(feature => feature.kind === 'mate')
    .map(feature => feature.id)
}

function planes(doc: AssemblyDoc): string[] {
  return (doc.features ?? [])
    .filter(feature => feature.kind === 'plane')
    .map(feature => feature.id)
}

const MATE_KINDS: MateKind[] = [
  'fixed', 'sliding', 'rotating', 'sliding_rotating',
  'spherical', 'parallel', 'parallel_plane_distance', 'tangential', 'copy_rotation',
]

function pick<T>(next: () => number, items: readonly T[]): T | undefined {
  if (items.length === 0) return undefined
  return items[Math.floor(next() * items.length) % items.length]
}

const TRANSFORM = { tx: 0, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 }

describeReal('assembly session fuzz', () => {
  const baseline = readBaseline()
  const nextBaseline: Record<string, SeedSignature> = {}

  for (let seed = 0; seed < SEEDS; seed++) {
    it(`seed ${seed} matches the committed baseline`, () => {
      const next = rng(0x9e3779b9 ^ seed)
      const session = new AssemblySession()
      const opened = session.open(emptyDoc(), { seed: seed * 2654435761, cap: 50 })
      expect(opened.ok).toBe(true)

      const transcript: Array<{ hash: string; version: number; undo: number; redo: number }> = []
      let minted = 0
      const counter = () => ++minted

      const record = () => {
        const doc = session.doc()!
        expect(session.docHash()).toBe(docHashOf(doc))
        expect(session.undoLength()).toBeLessThanOrEqual(50)
        expect(session.canUndo()).toBe(session.undoLength() > 0)
        expect(session.canRedo()).toBe(session.redoLength() > 0)
        transcript.push({
          hash: docHashOf(doc),
          version: session.version(),
          undo: session.undoLength(),
          redo: session.redoLength(),
        })
      }

      for (let step = 0; step < STEPS; step++) {
        const doc = session.doc()!
        const handle = pick(next, parts(doc)) ?? `h${counter()}`
        const mate = pick(next, mates(doc))
        const plane = pick(next, planes(doc)) ?? 'AssemblyTop'
        const roll = Math.floor(next() * 1000)
        let action = 'unknown'
        switch (Math.floor(next() * 18)) {
          case 0:
            action = 'add_part'
            expect(session.oneShot({
              type: 'add_part',
              docId: `d-${handle}`,
              docRev: roll,
              handle,
              featureId: `f${counter()}`,
            })).toBe(true)
            break
          case 1:
            action = 'duplicate_part'
            session.oneShot({
              type: 'duplicate_part', handle, newHandle: `h${counter()}`, featureId: `f${counter()}`,
            })
            break
          case 2:
            action = 'delete_part'
            session.oneShot({ type: 'delete_part', handle })
            break
          case 3:
            action = 'set_part_visible'
            session.oneShot({ type: 'set_part_visible', handle, visible: roll % 2 === 0 })
            break
          case 4:
            action = 'set_builtin_visible'
            session.oneShot({ type: 'set_builtin_visible', id: plane, visible: roll % 2 === 0 })
            break
          case 5:
            action = 'set_part_fixed'
            session.oneShot({ type: 'set_part_fixed', handle, fixed: roll % 2 === 0, transforms: {}, moved: [] })
            break
          case 6:
            action = 'set_part_position'
            session.oneShot({
              type: 'set_part_position',
              handle,
              pos: { tx: roll % 17, ty: roll % 7, tz: roll % 5 },
              transforms: {},
              moved: [],
            })
            break
          case 7:
            action = 'set_part_rotation'
            session.oneShot({
              type: 'set_part_rotation',
              handle,
              euler: { rx: roll % 90, ry: (roll * 3) % 90, rz: (roll * 7) % 90 },
              transforms: {},
              moved: [],
            })
            break
          case 8:
            action = 'set_part_doc'
            session.oneShot({ type: 'set_part_doc', handle, docId: `d${roll % 4}` })
            break
          case 9:
            action = 'set_part_transform'
            session.oneShot({
              type: 'set_part_transform',
              handle,
              transform: { ...TRANSFORM, tx: roll % 23 },
              transforms: {},
              moved: [],
            })
            break
          case 10:
            action = 'add_mate'
            session.oneShot({
              type: 'add_mate',
              kind: pick(next, MATE_KINDS)!,
              id: `m${counter()}`,
              ref_a: { part: handle, anchor: `a${roll % 3}` },
              ref_b: { part: handle, anchor: `b${roll % 3}` },
            })
            break
          case 11:
            action = 'set_mate_ref'
            if (mate) {
              session.oneShot({
                type: 'set_mate_ref',
                id: mate,
                field: roll % 2 === 0 ? 'ref_a' : 'ref_b',
                ref: { part: handle, anchor: `a${roll % 4}` },
                patch: roll % 3 === 0 ? { angle: roll % 60 } : undefined,
              })
            }
            break
          case 12:
            action = 'clear_mate_ref'
            if (mate) {
              session.oneShot({ type: 'clear_mate_ref', id: mate, field: roll % 2 === 0 ? 'ref_a' : 'ref_b' })
            }
            break
          case 13:
            action = 'delete_mate'
            if (mate) session.oneShot({ type: 'delete_mate', id: mate })
            break
          case 14:
            action = 'update_mate'
            if (mate) {
              session.oneShot({
                type: 'update_mate',
                id: mate,
                patch: roll % 2 === 0 ? { angle: roll % 60, flip: true } : { offset: null, ratio: roll % 5 },
              })
            }
            break
          case 15:
            action = 'undo or redo'
            if (next() < 0.6) {
              const depth = session.undoLength()
              const restored = session.undoEntries().at(-1)?.doc
              const moved = session.undo()
              expect(moved).toBe(depth > 0)
              if (moved && restored) expect(session.docHash()).toBe(docHashOf(restored))
            } else {
              const depth = session.redoLength()
              const restored = session.redoEntries().at(-1)?.doc
              const moved = session.redo()
              expect(moved).toBe(depth > 0)
              if (moved && restored) expect(session.docHash()).toBe(docHashOf(restored))
            }
            break
          case 16: {
            action = 'edit fold commit or cancel'
            expect(session.beginEdit('Edit assembly')).not.toBeNull()
            const before = session.docHash()
            const edits = 1 + Math.floor(next() * 3)
            for (let i = 0; i < edits; i++) {
              session.fold('Edit assembly', i % 2 === 0
                ? {
                  type: 'set_part_position',
                  handle,
                  pos: { tx: (roll + i) % 11, ty: 0, tz: 0 },
                  transforms: {},
                  moved: [],
                }
                : {
                  type: 'set_part_visible', handle, visible: (roll + i) % 2 === 0,
                })
            }
            if (next() < 0.5) {
              const depth = session.undoLength()
              session.cancelEdit()
              expect(session.docHash()).toBe(before)
              expect(session.undoLength()).toBe(depth)
            } else {
              const depth = session.undoLength()
              session.commitEdit('Edit assembly')
              expect(session.undoLength()).toBeGreaterThanOrEqual(depth)
            }
            break
          }
          case 17: {
            action = 'noop or refusal'
            if (next() < 0.5) {
              const version = session.version()
              const target = (doc.features ?? []).find(feature => (
                feature.kind === 'part_instance' && typeof feature.instance?.visible === 'boolean'
              ))?.instance
              if (target) {
                expect(session.oneShot({
                  type: 'set_part_visible', handle: target.handle, visible: target.visible === true,
                })).toBe(false)
              } else {
                expect(session.oneShot({
                  type: 'set_part_visible', handle: 'missing', visible: true,
                })).toBe(false)
              }
              expect(session.version()).toBe(version)
            } else {
              expect(() => session.oneShot({
                type: 'set_builtin_visible', id: 'AssemblyOrigin', visible: false,
              })).toThrow('The assembly origin is always shown')
            }
            break
          }
        }
        expect(action).toBeTruthy()
        record()
      }

      const finalHash = session.docHash()
      const signature: SeedSignature = {
        finalHash,
        transcriptHash: docHashOf(transcript),
        undoDepth: session.undoLength(),
        redoDepth: session.redoLength(),
      }
      nextBaseline[String(seed)] = signature
      if (!REGEN) {
        const expectedSignature = baseline[String(seed)]
        expect(expectedSignature, `seed ${seed} has no baseline entry; run ASSEMBLY_FUZZ_REGEN=1 npx vitest run src/drive/__tests__/assemblySessionFuzz.test.ts`)
          .toBeDefined()
        expect(signature, `seed ${seed} moved`).toEqual(expectedSignature)
      }
      session.close()
    })
  }

  if (REGEN) {
    it('writes the regenerated baseline', () => {
      writeFileSync(baselinePath, `${JSON.stringify(nextBaseline, null, 2)}\n`)
    })
  }
})
