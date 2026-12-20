// @vitest-environment node
//
// The MCP part-run derive binding over stdio with the real kernel: a bound
// source part is resolved by docHash, the host derives it with a subtract, the
// reply docHash reopens with the same binding, and an unbound run is refused
// by name before a solve starts.
import { describe, it, expect } from 'vitest'
import { spawnMcp, toolPayload, errorPayload } from './mcpStdioClient'
import { driveUnavailable } from './driveCliHarness'

const SOURCE_STEPS = [
  { mutation: { type: 'add_sketch', featureId: 'skCut', label: 'Cutter', plane: '@builtin_plane_front' } },
  {
    mutation: {
      type: 'add_rect', featureId: 'skCut', p0: [0, 0], p1: [4, 4], p0Ref: '@builtin_origin', dimensions: true,
    },
  },
  {
    mutation: {
      type: 'add_extrude', featureId: 'exCut', label: 'Cutter', sketchQuery: '$skCut', distance: 20, operation: 'new',
    },
  },
]

const HOST_STEPS = [
  { mutation: { type: 'add_sketch', featureId: 'skPlate', label: 'Plate', plane: '@builtin_plane_front' } },
  {
    mutation: {
      type: 'add_rect', featureId: 'skPlate', p0: [0, 0], p1: [40, 20], p0Ref: '@builtin_origin', dimensions: true,
    },
  },
  {
    mutation: {
      type: 'add_extrude', featureId: 'exPlate', label: 'Plate', sketchQuery: '$skPlate', distance: 5, operation: 'new',
    },
  },
  { mutation: { type: 'add_sketch', featureId: 'skPts', label: 'Points', plane: '@builtin_plane_front' } },
  {
    mutation: {
      type: 'add_entity', featureId: 'skPts', kind: 'point', params: [20, 10], entityId: 'p1',
    },
  },
  {
    mutation: {
      type: 'add_derive_part', featureId: 'dv1', label: 'Punch', source: 'cutter',
      targets: ['@skPts'], operation: 'subtract', target_body: '@body_exPlate',
    },
  },
]

describe.skipIf(driveUnavailable)('MCP derive part run (real OCC + Rust solver)', () => {
  it('binds a source part, subtracts it, reopens by docHash and refuses an unbound source', async () => {
    const client = spawnMcp()
    try {
      const source = toolPayload(await client.request('tools/call', {
        name: 'run', arguments: { steps: SOURCE_STEPS },
      }))
      expect(source.ok).toBe(true)
      expect(typeof source.docHash).toBe('string')

      const host = toolPayload(await client.request('tools/call', {
        name: 'run',
        arguments: { steps: HOST_STEPS, sources: { cutter: source.docHash } },
      }))
      expect(host.ok).toBe(true)
      const warnings = (host.features as Array<{ id: string; status: string }>)
        .filter(feature => !(feature.id === 'skPts' && feature.status === 'underconstrained'))
      expect(warnings).toEqual([])
      expect(typeof host.docHash).toBe('string')

      const measured = toolPayload(await client.request('tools/call', {
        name: 'measure',
        arguments: { docHash: host.docHash, sources: { cutter: source.docHash } },
      }))
      expect(measured.ok).toBe(true)
      expect((measured.features as Array<{ id: string; status: string }>)
        .filter(feature => !(feature.id === 'skPts' && feature.status === 'underconstrained'))).toEqual([])
      expect(measured.volume as number).toBeCloseTo(4000 - 4 * 4 * 5, 4)

      const unbound = errorPayload(await client.request('tools/call', {
        name: 'measure',
        arguments: { docHash: host.docHash },
      }))
      expect(unbound.ok).toBe(false)
      expect(String(unbound.error)).toContain('unbound derive source(s): cutter')
    } finally {
      await client.close()
    }
  }, 240_000)
})
