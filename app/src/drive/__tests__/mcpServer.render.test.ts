// @vitest-environment node
//
// The MCP `render` protocol surface: schema, argument defaults and refusals,
// two-block success replies, text-only failures even when an image is carried,
// and the configurable createMcpServer seam preserving the image block.

import { describe, it, expect } from 'vitest'
import {
  createMcpServer,
  MCP_TOOLS,
  parseRenderArgs,
  type McpCadOps,
  type McpToolPayload,
  type McpToolResult,
} from '../mcpServer'
import { RENDER_VIEWS } from '../renderPng'

const IMAGE_DATA = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nWQAAAAASUVORK5CYII='

function fakeOps(render: (args: unknown) => Promise<McpToolResult>): {
  calls: Array<{ tool: string; args: unknown }>
  ops: McpCadOps
} {
  const calls: Array<{ tool: string; args: unknown }> = []
  const payload = (tool: string, args: unknown): Promise<McpToolPayload> => {
    calls.push({ tool, args })
    return Promise.resolve({ ok: true, tool })
  }
  const ops = {
    commands: (kind: 'part' | 'assembly' | 'drawing') => {
      calls.push({ tool: 'commands', args: { kind } })
      return Promise.resolve({ ok: true })
    },
    run: (args: unknown) => payload('run', args),
    measure: (args: unknown) => payload('measure', args),
    compare: (args: unknown) => payload('compare', args),
    export: (args: unknown) => payload('export', args),
    select: (args: unknown) => payload('select', args),
    render: (args: unknown) => {
      calls.push({ tool: 'render', args })
      return render(args)
    },
    partDocSchema: () => '{}',
    assemblyDocSchema: () => '{}',
    documentText: () => null,
  } as unknown as McpCadOps
  return { calls, ops }
}

function request(server: ReturnType<typeof createMcpServer>, id: number, method: string, params?: unknown) {
  return server.handle({ jsonrpc: '2.0', id, method, ...(params !== undefined && { params }) })
}

describe('render protocol', () => {
  it('lists render with the view enum and size bounds', async () => {
    const server = createMcpServer(fakeOps(async () => ({ payload: { ok: true } })).ops)
    const list = await request(server, 1, 'tools/list', {})
    const tools = (list as { result: { tools: Array<{ name: string; inputSchema: Record<string, unknown> }> } }).result.tools
    const render = tools.find(tool => tool.name === 'render')
    expect(render).toBeDefined()
    const properties = render!.inputSchema.properties as Record<string, Record<string, unknown>>
    expect(properties.view.enum).toEqual([...RENDER_VIEWS])
    expect(properties.width).toMatchObject({ type: 'integer', minimum: 1, maximum: 1600, default: 800 })
    expect(properties.height).toMatchObject({ type: 'integer', minimum: 1, maximum: 1600, default: 600 })
    expect(properties.out).toBeDefined()
  })

  it('returns the text payload then the PNG image block on success', async () => {
    const { ops, calls } = fakeOps(async () => ({
      payload: {
        ok: true,
        docHash: 'abc',
        kind: 'part',
        view: 'home',
        width: 800,
        height: 600,
        bodies: 1,
        bytes: 68,
        features: [],
      },
      image: { data: IMAGE_DATA, mimeType: 'image/png' },
    }))
    const server = createMcpServer(ops)
    const response = await request(server, 2, 'tools/call', {
      name: 'render',
      arguments: { doc: { features: [] } },
    })
    const result = (response as {
      result: { content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>; isError?: boolean }
    }).result
    expect(result.isError).toBeUndefined()
    expect(result.content).toHaveLength(2)
    expect(result.content[0].type).toBe('text')
    expect(result.content[0].text).not.toContain(IMAGE_DATA)
    const payload = JSON.parse(result.content[0].text!) as Record<string, unknown>
    expect(payload).toMatchObject({ ok: true, docHash: 'abc', kind: 'part', bodies: 1 })
    expect(result.content[1]).toEqual({ type: 'image', data: IMAGE_DATA, mimeType: 'image/png' })
    expect(calls[0].args).toMatchObject({ view: 'home', width: 800, height: 600, files: [] })
  })

  it('emits no image block and sets isError when ok is false even if an image is present', async () => {
    const { ops } = fakeOps(async () => ({
      payload: { ok: false, docHash: 'abc', error: 'no solid to render' },
      image: { data: IMAGE_DATA, mimeType: 'image/png' },
    }))
    const server = createMcpServer(ops)
    const response = await request(server, 3, 'tools/call', {
      name: 'render',
      arguments: { doc: { features: [] } },
    })
    const result = (response as {
      result: { content: Array<{ type: string; text: string }>; isError?: boolean }
    }).result
    expect(result.isError).toBe(true)
    expect(result.content).toHaveLength(1)
    expect(result.content[0].type).toBe('text')
    expect(JSON.parse(result.content[0].text)).toMatchObject({ ok: false, error: 'no solid to render' })
  })

  it('preserves the image block through a configured createMcpServer', async () => {
    const result: McpToolResult = {
      payload: { ok: true, docHash: 'cfg', kind: 'part', bodies: 1, bytes: 68 },
      image: { data: IMAGE_DATA, mimeType: 'image/png' },
    }
    const server = createMcpServer(
      {} as McpCadOps,
      {
        tools: MCP_TOOLS.filter(tool => tool.name === 'render'),
        dispatch: async (_ops, name) => {
          if (name !== 'render') throw new Error(`unexpected ${name}`)
          return result
        },
        resources: 'none',
      },
    )
    const init = await request(server, 4, 'initialize', { protocolVersion: '2024-11-05' })
    expect((init as { result: { capabilities: Record<string, unknown> } }).result.capabilities).toEqual({ tools: {} })
    expect(await request(server, 5, 'resources/list', {})).toMatchObject({ error: { code: -32601 } })
    const response = await request(server, 6, 'tools/call', {
      name: 'render',
      arguments: { doc: { features: [] } },
    })
    const content = (response as {
      result: { content: Array<{ type: string; text?: string; data?: string; mimeType?: string }> }
    }).result.content
    expect(content).toHaveLength(2)
    expect(JSON.parse(content[0].text!)).toMatchObject({ ok: true, docHash: 'cfg' })
    expect(content[1]).toEqual({ type: 'image', data: IMAGE_DATA, mimeType: 'image/png' })
  })

  it('defaults view, width and height in parseRenderArgs and refuses bad values by field', async () => {
    expect(parseRenderArgs({ doc: {} })).toMatchObject({
      view: 'home', width: 800, height: 600, files: [],
    })
    expect(parseRenderArgs({
      docHash: 'h', view: 'iso', width: 640, height: 480, out: 'tmp/x.png', docId: 'd',
      files: [{ id: 'f', path: 'tmp/f.step' }],
    })).toMatchObject({
      docHash: 'h', view: 'iso', width: 640, height: 480, out: 'tmp/x.png', docId: 'd',
      files: [{ id: 'f', path: 'tmp/f.step' }],
    })

    const cases: Array<[Record<string, unknown>, string]> = [
      [{ doc: {}, width: 0 }, 'width'],
      [{ doc: {}, width: 1601 }, 'width'],
      [{ doc: {}, height: 2.5 }, 'height'],
      [{ doc: {}, width: 1600, height: 1600 }, 'width'],
      [{ doc: {}, frobnicate: 1 }, 'frobnicate'],
      [{ doc: {}, view: 'diagonal' }, 'view'],
    ]
    for (const [args, field] of cases) {
      expect(() => parseRenderArgs(args)).toThrow(new RegExp(`"${field}"|${field}`))
    }

    const server = createMcpServer(fakeOps(async () => ({ payload: { ok: true } })).ops)
    const response = await request(server, 7, 'tools/call', {
      name: 'render',
      arguments: { doc: {}, height: 2.5 },
    })
    expect(response).toMatchObject({ error: { code: -32602 } })
    expect((response as { error: { message: string } }).error.message).toContain('field "height"')
  })
})
