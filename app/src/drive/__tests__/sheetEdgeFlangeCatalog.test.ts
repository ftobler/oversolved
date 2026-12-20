// @vitest-environment node
//
// The MCP contract for an edge flange pick: the catalog text says the Edges
// field takes outline edges or sketch lines lying on them.
import { describe, it, expect } from 'vitest'
import { mutationInfoOf } from '../mutationCatalog'

describe('the sheet edge-flange catalog text', () => {
  it('says edges take outline edges or sketch lines on them', () => {
    const add = mutationInfoOf('add_sheet_edge_flange')
    expect(add.fields.edges.note).toContain('sketch line')
    expect(add.note).toContain('sketch line')
    const addEdge = mutationInfoOf('add_sheet_edge_flange_edge')
    expect(addEdge.fields.edgeQuery.note).toContain('sketch line')
  })

  it('lists the offset fields on the add row', () => {
    const add = mutationInfoOf('add_sheet_edge_flange')
    expect(add.fields.start_offset).toBeDefined()
    expect(add.fields.end_offset).toBeDefined()
  })
})
