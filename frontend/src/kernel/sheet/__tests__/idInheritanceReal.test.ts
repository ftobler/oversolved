// @vitest-environment node
//
// K5: identity is UUID plus resolved parent, never geometry. A split child
// inherits its parent's id, a split bend keeps its bend id, and an unnamed face
// yields the UnnamedElement note instead of a guessed identity.

import { describe, expect, it } from 'vitest'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { DisposeScope } from '@/kernel/occ/disposeScope'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { recognizeSheet, setSheetCodesBytes, setSheetRecognizeBytes } from '@/kernel/sheet/sheetCore'
import { loadSheetCodes, loadSheetRecognize } from '@/wasm-kernel/loadSheet'
import { sheetFactsOf } from '@/kernel/sheet/recognizeBody'
import { mintFaceUuid, splitFacePath } from '@/kernel/constructionName'
import { SHEET_FIXTURES } from '@/kernel/sheet/__fixtures__/sheetParts'
import { bodyOf, buildFixture } from '@/kernel/sheet/__fixtures__/harness'

const oc = occInstalled() ? await loadOcc() : null
if (oc) {
  loadSolver()
  setSheetRecognizeBytes(loadSheetRecognize())
  setSheetCodesBytes(loadSheetCodes())
}

function fixture(name: string) {
  const f = SHEET_FIXTURES.find(x => x.name === name)
  if (f === undefined) throw new Error(`no fixture ${name}`)
  return f
}

describe.skipIf(!oc)('id inheritance (real OCC)', () => {
  it('a split child UUID resolves to its parent and inherits the panel id', () => {
    const scope = new DisposeScope()
    try {
      const built = buildFixture(oc!, scope, fixture('plate'))
      const facts = sheetFactsOf(oc!, scope, bodyOf(built), built.seed)
      const parent = facts.uuids[built.fixedIndex]!
      const child = mintFaceUuid(splitFacePath(parent, 0))
      const names = {
        face_uuids: built.faceUuids.map((u, i) => (i === built.fixedIndex ? child : u)),
        edge_uuids: built.edgeUuids,
        face_ancestry: built.faceAncestry,
      }
      const seed = {
        ...built.seed,
        fixed_face: child,
        previous: { panels: [{ id: 'panel-1', faces: [parent] }], bends: [] },
      }
      const resolved = sheetFactsOf(oc!, scope, {
        solid: { face_uuids: names.face_uuids, edge_uuids: names.edge_uuids, face_ancestry: names.face_ancestry, imported: false },
        shape: built.shape,
      }, seed)
      expect(resolved.parent_uuid[built.fixedIndex]).toBe(parent)
      const reply = recognizeSheet(resolved)
      if (!reply.ok) throw new Error(JSON.stringify(reply.refusal))
      expect(reply.model.panels[0].id).toBe('panel-1')
    } finally {
      scope.dispose()
    }
  }, 120_000)

  it('a split bend keeps its bend id and a fresh child still names the bend', () => {
    const scope = new DisposeScope()
    try {
      const built = buildFixture(oc!, scope, fixture('l90'))
      const first = sheetFactsOf(oc!, scope, bodyOf(built), built.seed)
      const firstReply = recognizeSheet(first)
      if (!firstReply.ok) throw new Error('the L must recognize')
      const innerIndex = firstReply.model.bends[0].inner_faces[0]
      const innerUuid = first.uuids[innerIndex]!
      const child = mintFaceUuid(splitFacePath(innerUuid, 2))
      const moved = {
        ...first,
        uuids: first.uuids.map((u, i) => (i === innerIndex ? child : u)),
        parent_uuid: first.parent_uuid.map((u, i) => (i === innerIndex ? innerUuid : u)),
        seed: {
          ...first.seed,
          previous: { panels: [], bends: [{ id: 'bend-7', faces: [innerUuid] }] },
        },
      }
      const reply = recognizeSheet(moved)
      if (!reply.ok) throw new Error(JSON.stringify(reply.refusal))
      expect(reply.model.bends[0].id).toBe('bend-7')
    } finally {
      scope.dispose()
    }
  }, 120_000)

  it('a panel with no UUID notes UnnamedElement and takes a null id', () => {
    const scope = new DisposeScope()
    try {
      const built = buildFixture(oc!, scope, fixture('l90'))
      const facts = sheetFactsOf(oc!, scope, bodyOf(built), built.seed)
      const first = recognizeSheet(facts)
      if (!first.ok) throw new Error('the L must recognize')
      const far = first.model.panels[1]
      const farIndex = far.a_faces[0]
      const uuids = facts.uuids.map((u, i) => (i === farIndex ? null : u))
      const parent = facts.parent_uuid.map((u, i) => (i === farIndex ? null : u))
      const reply = recognizeSheet({ ...facts, uuids, parent_uuid: parent })
      if (!reply.ok) throw new Error(JSON.stringify(reply.refusal))
      expect(reply.notes.map(n => n.code)).toContain('unnamed_element')
      expect(reply.model.panels[1].id).toBeNull()
    } finally {
      scope.dispose()
    }
  }, 120_000)
})
