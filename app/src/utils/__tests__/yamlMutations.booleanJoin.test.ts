// Boolean tools writes land in the stored `tools` list for every operation,
// union included: the editor shows Target and Tools separately now, so a tool
// pick never becomes the target and removing a tool never promotes another.

import { describe, it, expect } from 'vitest'
import type { PartDoc } from '@/types/cad'
import {
  applyAddBooleanTool, applyRemoveBooleanTool, applySetBooleanField,
} from '@/utils/yamlMutations'
import { featureAt } from '@/testing/featureAccess'

const boolean0 = (doc: PartDoc) => featureAt(doc, 0, 'boolean').boolean

function unionDoc(target: string, tools: string[]): PartDoc {
  return {
    features: [{
      id: 'bool1', kind: 'boolean',
      boolean: { operation: 'union', target, tools },
    }],
  }
}

describe('boolean tool mutations', () => {
  it('adds a pick to tools even when the target is empty', () => {
    const doc = unionDoc('', [])
    applyAddBooleanTool(doc, 'bool1', '@body_a')
    expect(boolean0(doc).target).toBe('')
    expect(boolean0(doc).tools).toEqual(['@body_a'])
  })

  it('sets the target through the field setter', () => {
    const doc = unionDoc('', ['@body_b'])
    applySetBooleanField(doc, 'bool1', 'target', '@body_a')
    expect(boolean0(doc).target).toBe('@body_a')
    expect(boolean0(doc).tools).toEqual(['@body_b'])
  })

  it('still toggles a listed tool off', () => {
    const doc = unionDoc('@body_a', ['@body_b', '@body_c'])
    applyAddBooleanTool(doc, 'bool1', '@body_b')
    expect(boolean0(doc).tools).toEqual(['@body_c'])
  })

  it('removes only from tools and never promotes or clears the target', () => {
    const doc = unionDoc('@body_a', ['@body_b', '@body_c'])
    applyRemoveBooleanTool(doc, 'bool1', '@body_a')
    expect(boolean0(doc).target).toBe('@body_a')
    expect(boolean0(doc).tools).toEqual(['@body_b', '@body_c'])
    applyRemoveBooleanTool(doc, 'bool1', '@body_b')
    expect(boolean0(doc).target).toBe('@body_a')
    expect(boolean0(doc).tools).toEqual(['@body_c'])
  })

  it('keeps the same tool semantics for subtract', () => {
    const doc: PartDoc = {
      features: [{
        id: 'bool1', kind: 'boolean',
        boolean: { operation: 'subtract', target: '', tools: [] },
      }],
    }
    applyAddBooleanTool(doc, 'bool1', '@body_b')
    expect(boolean0(doc).target).toBe('')
    expect(boolean0(doc).tools).toEqual(['@body_b'])
    applyRemoveBooleanTool(doc, 'bool1', '@body_b')
    expect(boolean0(doc).tools).toEqual([])
  })
})
