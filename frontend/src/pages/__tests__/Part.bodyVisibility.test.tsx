import { describe, it, expect } from 'vitest'
import { applyPortedMutation } from '@/session/partMutationBridge'
import type { PartDoc } from '@/types/cad'

const applySetPartVisibility = (doc: PartDoc, partId: string, visible: boolean) =>
  applyPortedMutation(doc, { type: 'set_body_visibility', bodyId: partId, visible })

describe('applySetBodyVisibility', () => {
  it('creates part_style holding only the target body when part_style is undefined', () => {
    const doc = { kind: 'part', version: 1, features: [] } as PartDoc
    applySetPartVisibility(doc, 'body_1', false)
    expect(doc.part_style).toEqual({ body_1: { visible: false } })
  })

  it('toggles body visibility back to true without leaving extra fields', () => {
    const doc = { kind: 'part', version: 1, features: [] } as PartDoc
    applySetPartVisibility(doc, 'body_1', false)
    applySetPartVisibility(doc, 'body_1', true)
    expect(doc.part_style).toEqual({ body_1: { visible: true } })
  })

  it('does not leak visibility through shared part_style entries', () => {
    const shared = { name: 'array part' }
    const doc = {
      kind: 'part',
      version: 1,
      features: [],
      part_style: {
        body_ca1: shared,
        body_ca1_1: shared,
      },
    } as PartDoc

    applySetPartVisibility(doc, 'body_ca1', false)

    expect(doc.part_style?.body_ca1?.visible).toBe(false)
    expect(doc.part_style?.body_ca1_1?.visible).toBeUndefined()
    expect(doc.part_style?.body_ca1).not.toBe(doc.part_style?.body_ca1_1)
  })
})
