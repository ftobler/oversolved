// @vitest-environment node
//
// End-to-end MCP render over the spawned stdio server and the real kernel:
// PNG image blocks through the worker's software rasterizer, out-file copies,
// empty and failed-feature verdicts, hidden bodies and assembly instances, and
// the drawing refusal. Image assertions read the raw response because
// toolPayload only reads content[0].

import { describe, it, expect } from 'vitest'
import { mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { HOLE_ON_LINE_SKETCH } from './featureFixtures'
import { BOX_SCRIPT, TMP_DIR, driveUnavailable } from './driveCliHarness'
import { errorPayload, spawnMcp, toolPayload, type McpResponse } from './mcpStdioClient'

const OUT_DIR = path.join(TMP_DIR, 'render-mcp')

const PLATE_STEPS = [
  { mutation: { type: 'add_sketch', featureId: 'sk1', label: 'Plate', plane: '@builtin_plane_front' } },
  { mutation: { type: 'add_rect', featureId: 'sk1', p0: [0, 0], p1: [100, 60], p0Ref: '@builtin_origin', dimensions: true } },
  { mutation: { type: 'add_extrude', featureId: 'ex1', label: 'Plate', sketchQuery: '$sk1', distance: 10, operation: 'new' } },
]

const PIN_STEPS = [
  { mutation: { type: 'add_sketch', featureId: 'sk1', label: 'Pin', plane: '@builtin_plane_front' } },
  { mutation: { type: 'add_entity', featureId: 'sk1', kind: 'circle', params: [0, 0, 5], entityId: 'c1', dimensions: true } },
  { mutation: { type: 'add_constraint', featureId: 'sk1', kind: 'coincident', targets: ['vertex:sk1:c1:center', '@builtin_origin'] } },
  { mutation: { type: 'add_extrude', featureId: 'ex1', label: 'Pin', sketchQuery: '$sk1', distance: 20, operation: 'new' } },
]

const FLAT = (axis: [number, number, number], side: 'min' | 'max') => ({
  kind: 'face' as const,
  where: { and: [{ type: 'flatface' }, { extreme: { axis, side } }] },
})

const MATE = {
  mutation: {
    type: 'add_mate', featureId: 'm1', kind: 'fixed',
    ref_a: { part: 'plate', selector: FLAT([0, 0, 1], 'max') },
    ref_b: { part: 'pin', selector: FLAT([0, 0, 1], 'min') },
    flip: true,
  },
}

const TWO_PART_STEPS = [
  { mutation: { type: 'add_sketch', featureId: 'sk1', label: 'Plate', plane: '@builtin_plane_front' } },
  { mutation: { type: 'add_rect', featureId: 'sk1', p0: [0, 0], p1: [10, 6] } },
  { mutation: { type: 'add_extrude', featureId: 'ex1', label: 'Plate', sketchQuery: '$sk1', distance: 5, operation: 'new' } },
  { mutation: { type: 'add_sketch', featureId: 'sk2', label: 'Post', plane: '@builtin_plane_front' } },
  { mutation: { type: 'add_rect', featureId: 'sk2', p0: [20, 0], p1: [25, 5] } },
  { mutation: { type: 'add_extrude', featureId: 'ex2', label: 'Post', sketchQuery: '$sk2', distance: 5, operation: 'new' } },
  { mutation: { type: 'set_body_visibility', bodyId: 'body_ex1', visible: false } },
]

interface ContentBlock {
  type: string
  text?: string
  data?: string
  mimeType?: string
}

function rawResult(response: McpResponse): { content: ContentBlock[]; isError?: boolean } {
  expect(response.error, JSON.stringify(response.error)).toBeUndefined()
  return response.result as { content: ContentBlock[]; isError?: boolean }
}

function renderReply(response: McpResponse): {
  payload: Record<string, unknown>
  image: ContentBlock | undefined
  content: ContentBlock[]
} {
  const result = rawResult(response)
  expect(result.isError).toBeUndefined()
  const payload = JSON.parse(result.content[0].text!) as Record<string, unknown>
  return {
    payload,
    image: result.content.find(block => block.type === 'image'),
    content: result.content,
  }
}

function pngSize(base64: string): { width: number; height: number; bytes: Buffer } {
  const bytes = Buffer.from(base64, 'base64')
  expect(bytes.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
    bytes,
  }
}

describe.skipIf(driveUnavailable)('MCP render (real kernel)', () => {
  it('renders a part by docHash, inline, out file, empty document and drawings', async () => {
    mkdirSync(OUT_DIR, { recursive: true })
    const outFile = path.join(OUT_DIR, 'box.png')
    const client = spawnMcp()
    try {
      await client.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'mcpRender', version: '0' },
      })

      const built = toolPayload(await client.request('tools/call', {
        name: 'run',
        arguments: { steps: BOX_SCRIPT.steps, returnDoc: true },
      }))
      expect(built.ok).toBe(true)
      const docHash = built.docHash as string

      // Defaults: home view, 800 x 600, one PNG block after the text payload.
      const rendered = renderReply(await client.request('tools/call', {
        name: 'render',
        arguments: { docHash },
      }))
      expect(rendered.content[0].type).toBe('text')
      expect(rendered.content[0].text).not.toContain(rendered.image!.data!)
      expect(rendered.image).toMatchObject({ type: 'image', mimeType: 'image/png' })
      const png = pngSize(rendered.image!.data!)
      expect(png.width).toBe(800)
      expect(png.height).toBe(600)
      expect(rendered.payload).toMatchObject({
        ok: true, docHash, kind: 'part', view: 'home', width: 800, height: 600, bodies: 1,
      })
      expect(rendered.payload.features).toEqual([])
      expect(rendered.payload.bytes).toBe(png.bytes.length)

      // Render is read-only: the hash is unchanged and run on it solves to the
      // same document.
      const after = toolPayload(await client.request('tools/call', {
        name: 'run',
        arguments: { docHash, steps: [] },
      }))
      expect(after.docHash).toBe(docHash)
      expect(after.features).toEqual([])

      // out writes a copy and still returns the inline image.
      const withOut = renderReply(await client.request('tools/call', {
        name: 'render',
        arguments: { docHash, out: outFile },
      }))
      expect(withOut.payload).toMatchObject({ ok: true, file: outFile, bytes: expect.any(Number) })
      expect(withOut.payload.docHash).toBe(docHash)
      expect(withOut.image).toBeDefined()
      const fileBytes = readFileSync(outFile)
      expect(fileBytes.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      expect(fileBytes.byteLength).toBe(withOut.payload.bytes as number)

      // An unsafe out is refused before any solve.
      const badOut = errorPayload(await client.request('tools/call', {
        name: 'render',
        arguments: { docHash, out: '/etc/oversolved-render.png' },
      }))
      expect(badOut.ok).toBe(false)
      expect(String(badOut.error)).toContain('must resolve inside')

      // A write failure after the render succeeded answers ok false with no
      // image block, even though the pixels were produced.
      const failOut = path.join(OUT_DIR, 'write-fail-dir')
      mkdirSync(failOut, { recursive: true })
      const writeFailRaw = rawResult(await client.request('tools/call', {
        name: 'render',
        arguments: { docHash, out: failOut },
      }))
      expect(writeFailRaw.isError).toBe(true)
      expect(writeFailRaw.content).toHaveLength(1)
      expect(writeFailRaw.content[0].type).toBe('text')
      const writeFailPayload = JSON.parse(writeFailRaw.content[0].text!) as Record<string, unknown>
      expect(writeFailPayload.ok).toBe(false)
      expect(typeof writeFailPayload.error).toBe('string')
      expect(writeFailRaw.content.some(block => block.type === 'image')).toBe(false)

      // Inline doc and a non-default view/size.
      const inline = renderReply(await client.request('tools/call', {
        name: 'render',
        arguments: { doc: built.doc, view: 'top', width: 320, height: 240 },
      }))
      expect(inline.payload).toMatchObject({ ok: true, view: 'top', width: 320, height: 240, bodies: 1 })
      const inlinePng = pngSize(inline.image!.data!)
      expect([inlinePng.width, inlinePng.height]).toEqual([320, 240])

      // A fresh empty part has no solid to render.
      const empty = toolPayload(await client.request('tools/call', {
        name: 'run',
        arguments: { steps: [] },
      }))
      const emptyResponse = await client.request('tools/call', {
        name: 'render',
        arguments: { docHash: empty.docHash },
      })
      const emptyRaw = rawResult(emptyResponse)
      expect(emptyRaw.isError).toBe(true)
      expect(emptyRaw.content).toHaveLength(1)
      const emptyPayload = JSON.parse(emptyRaw.content[0].text!) as Record<string, unknown>
      expect(emptyPayload).toMatchObject({ ok: false, error: 'no solid to render', bodies: 0 })
      expect(emptyRaw.content.some(block => block.type === 'image')).toBe(false)

      // A drawing is refused inline and by its run docHash.
      const inlineDrawing = errorPayload(await client.request('tools/call', {
        name: 'render',
        arguments: { doc: { version: 1, kind: 'drawing', features: [] } },
      }))
      expect(String(inlineDrawing.error)).toBe(
        'a drawing has no 3D solid to render; export format "svg", "pdf" or "dxf" instead',
      )
      const drawingRun = toolPayload(await client.request('tools/call', {
        name: 'run',
        arguments: { kind: 'drawing', steps: [] },
      }))
      expect(drawingRun.ok, JSON.stringify(drawingRun)).toBe(true)
      const drawingHash = errorPayload(await client.request('tools/call', {
        name: 'render',
        arguments: { docHash: drawingRun.docHash },
      }))
      expect(String(drawingHash.error)).toBe(
        'a drawing has no 3D solid to render; export format "svg", "pdf" or "dxf" instead',
      )
    } finally {
      await client.close()
    }
  }, 240_000)

  it('renders assemblies, hidden instances and bodies, and a failed-feature part', async () => {
    const client = spawnMcp()
    try {
      await client.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'mcpRenderAssembly', version: '0' },
      })

      const plate = toolPayload(await client.request('tools/call', {
        name: 'run',
        arguments: { steps: PLATE_STEPS },
      }))
      const pin = toolPayload(await client.request('tools/call', {
        name: 'run',
        arguments: { steps: PIN_STEPS },
      }))
      const assembly = toolPayload(await client.request('tools/call', {
        name: 'run',
        arguments: {
          kind: 'assembly',
          parts: { plate: plate.docHash, pin: pin.docHash },
          returnDoc: true,
          steps: [
            { mutation: { type: 'add_part', handle: 'plate', part: 'plate', fixed: true } },
            { mutation: { type: 'add_part', handle: 'pin', part: 'pin', position: [30, 30, 40] } },
            MATE,
          ],
        },
      }))
      expect(assembly.ok, JSON.stringify(assembly)).toBe(true)
      const assemblyHash = assembly.docHash as string

      const rendered = renderReply(await client.request('tools/call', {
        name: 'render',
        arguments: { docHash: assemblyHash },
      }))
      expect(rendered.payload).toMatchObject({
        ok: true, kind: 'assembly', docHash: assemblyHash, bodies: 2, view: 'home',
      })
      expect(rendered.payload.instances).toBeUndefined()
      expect(rendered.payload.mateFrames).toBeUndefined()
      expect(rendered.payload.solve).toBeDefined()
      expect(rendered.payload.solve).not.toHaveProperty('mates')
      expect(rendered.payload.mates).toEqual([])
      expect(rendered.payload.parts).toEqual([])
      expect(typeof rendered.payload.summary).toBe('string')
      expect(pngSize(rendered.image!.data!).width).toBe(800)

      // Hide one top-level instance in an inline assembly doc: only the plate
      // draws.
      const hiddenDoc = structuredClone(assembly.doc) as {
        features: Array<{ kind?: string; instance?: { handle?: string; visible?: boolean } }>
      }
      const pinInstance = hiddenDoc.features.find(
        feature => feature.kind === 'part_instance' && feature.instance?.handle === 'pin',
      )
      expect(pinInstance).toBeDefined()
      pinInstance!.instance!.visible = false
      const hidden = renderReply(await client.request('tools/call', {
        name: 'render',
        arguments: {
          doc: hiddenDoc,
          parts: { plate: plate.docHash, pin: pin.docHash },
        },
      }))
      expect(hidden.payload).toMatchObject({ ok: true, kind: 'assembly', bodies: 1 })

      // A hidden body in part_style is skipped and the drawn count says so.
      const two = toolPayload(await client.request('tools/call', {
        name: 'run',
        arguments: { steps: TWO_PART_STEPS },
      }))
      expect(two.ok, JSON.stringify(two)).toBe(true)
      const oneHidden = renderReply(await client.request('tools/call', {
        name: 'render',
        arguments: { docHash: two.docHash },
      }))
      expect(oneHidden.payload).toMatchObject({ ok: true, kind: 'part', bodies: 1 })

      // A failed feature still renders the bodies that built, with ok true and
      // the failure in features.
      const failed = toolPayload(await client.request('tools/call', {
        name: 'run',
        arguments: { steps: HOLE_ON_LINE_SKETCH },
      }))
      expect(failed.ok).toBe(true)
      const failedRender = renderReply(await client.request('tools/call', {
        name: 'render',
        arguments: { docHash: failed.docHash },
      }))
      expect(failedRender.payload.ok).toBe(true)
      expect(failedRender.payload.bodies as number).toBeGreaterThan(0)
      expect(failedRender.payload.features).toEqual([
        expect.objectContaining({ id: 'h1', kind: 'hole', status: 'exception' }),
      ])
      expect(failedRender.image).toBeDefined()
    } finally {
      await client.close()
    }
  }, 240_000)
})
