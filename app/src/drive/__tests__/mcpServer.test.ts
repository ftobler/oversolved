// @vitest-environment node
//
// The MCP server protocol: initialize, tools/list, tools/call and the framing
// around them (parse errors, notifications, unknown methods), driven through
// fake ops so no kernel is needed. The real tools are pinned by the MCP e2e
// suite in mcpSmoke.test.ts.

import { describe, it, expect } from 'vitest'
import Ajv from 'ajv'
import { createMcpServer, MCP_TOOLS, type McpCadOps, type McpToolPayload } from '../mcpServer'
import { PREDICATE_KEYS } from '@/kernel/select'
import { MUTATION_CATALOG_URI } from '../mutationCatalogPayload'
import { DOC_HANDLE_CAPACITY } from '../docHandleStore'
import { REFERENCE_FRAME_SENTENCE, addPlaneFrameSentence, faceFrameSentence, worldFrameSentence } from '../worldFrame'

type FakeOps = {
  calls: Array<{ tool: string; args: unknown }>
  ops: McpCadOps
}

function fakeOps(answer: (tool: string, args: unknown) => McpToolPayload = () => ({ ok: true })): FakeOps {
  const calls: Array<{ tool: string; args: unknown }> = []
  const record = (tool: string) => async (args: unknown): Promise<McpToolPayload> => {
    calls.push({ tool, args })
    return answer(tool, args)
  }
  return {
    calls,
    ops: {
      commands: async (kind) => { calls.push({ tool: 'commands', args: { kind } }); return answer('commands', { kind }) },
      run: record('run') as McpCadOps['run'],
      measure: record('measure') as McpCadOps['measure'],
      compare: record('compare') as McpCadOps['compare'],
      export: record('export') as McpCadOps['export'],
      partDocSchema: () => '{"title":"Oversolved part document"}',
      assemblyDocSchema: () => '{"$schema":"http://json-schema.org/draft-07/schema#","title":"Oversolved assembly document"}',
      select: record('select') as McpCadOps['select'],
      render: async (args) => {
        calls.push({ tool: 'render', args })
        return { payload: answer('render', args) }
      },
      documentText: (docHash: string) => (docHash === 'known' ? '{"version":1}' : null),
    },
  }
}

function request(server: ReturnType<typeof createMcpServer>, id: number, method: string, params?: unknown) {
  return server.handle({ jsonrpc: '2.0', id, method, ...(params !== undefined && { params }) })
}

function expectError(response: Awaited<ReturnType<ReturnType<typeof createMcpServer>['handle']>>, code: number) {
  expect(response).toMatchObject({ jsonrpc: '2.0', error: { code } })
}

describe('createMcpServer', () => {
  it('answers initialize with the negotiated version, capabilities and server info', async () => {
    const server = createMcpServer(fakeOps().ops)
    const response = await request(server, 1, 'initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'test', version: '0' },
    })
    expect(response).toMatchObject({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'oversolved-mcp' },
      },
    })
    const instructions = (response as { result: { instructions: string } }).result.instructions
    expect(instructions).toContain('compare')
    // The frame sentence is generated from BUILTIN_PLANES, so compare the
    // served text with the generator rather than a hand-typed copy.
    expect(instructions).toContain(worldFrameSentence())
    // The face-frame sentence is generated from sketchFrameAxes for the same
    // reason: the six axis normals live in the code that computes them.
    expect(instructions).toContain(faceFrameSentence())
    // The add_plane mode frames are served as one sentence whose mode list is
    // checked against the plane schema by the faceFrameDocs test.
    expect(instructions).toContain(addPlaneFrameSentence())
    // The sheet paragraph, whose absence would leave an agent without the one
    // place the Convert/policy/measure contract is stated.
    expect(instructions).toContain('add_sheet_metal_start')
    expect(instructions).toContain('measure flat')
    expect(instructions).toContain('sheet` predicate')
    expect(instructions).toContain('add_centre_mark')
    expect(instructions).toContain("role from whole to center")
    expect(instructions).toContain('above_right')
    expect(instructions).toContain('never mirrored')
  })

  it('tells drawing callers the centre-mark select role conversion and measure rows', () => {
    const measure = MCP_TOOLS.find(tool => tool.name === 'measure')!
    const select = MCP_TOOLS.find(tool => tool.name === 'select')!
    expect(measure.description).toContain('`centre_marks`')
    expect(measure.description).toContain('one row per centre mark')
    expect(select.description).toContain('add_centre_mark')
    expect(select.description).toContain("role from whole to center")
    expect(select.description).toContain("outline anchor's role to axis")
  })

  it('falls back to the oldest known version for an unknown one', async () => {
    const server = createMcpServer(fakeOps().ops)
    const response = await request(server, 1, 'initialize', { protocolVersion: '1999-01-01' })
    expect((response as { result: { protocolVersion: string } }).result.protocolVersion).toBe('2024-11-05')
  })

  it('lists the tools with their schemas, and nothing else', async () => {
    const server = createMcpServer(fakeOps().ops)
    const response = await request(server, 2, 'tools/list', {})
    const tools = (response as { result: { tools: typeof MCP_TOOLS } }).result.tools
    expect(tools.map(t => t.name).sort()).toEqual(['commands', 'compare', 'export', 'measure', 'mutations', 'render', 'run', 'select'])
    for (const tool of tools) expect(tool.inputSchema).toMatchObject({ type: 'object' })
  })

  it('advertises a select schema whose refs compile and rejects unknown predicates', () => {
    const tool = MCP_TOOLS.find(t => t.name === 'select')
    expect(tool).toBeDefined()
    // Compiling resolves every $ref against the inputSchema root; a dangling one
    // (the definitions nested under properties.selector) throws here.
    const validate = new Ajv().compile(tool!.inputSchema)
    const call = (selector: unknown) => validate({ doc: {}, selector })
    expect(call({ kind: 'edge', where: { parallel: [0, 0, 1] } })).toBe(true)
    // Nested refs (and/or/not/on_face) resolve through the same hoisted $defs.
    expect(call({ kind: 'edge', where: { and: [{ parallel: [0, 0, 1] }, { not: { on_face: { kind: 'face' } } }] } })).toBe(true)
    // An unknown predicate fails additionalProperties on the predicate def.
    expect(call({ kind: 'edge', where: { frobnicate: [0, 0, 1] } })).toBe(false)
    // An extreme axis accepts the letter sugar as well as the vector.
    expect(call({ kind: 'face', where: { extreme: { axis: 'y', side: 'max' } } })).toBe(true)
    expect(call({ kind: 'face', where: { extreme: { axis: [0, 1, 0], side: 'max' } } })).toBe(true)
    expect(call({ kind: 'face', where: { extreme: { axis: 'up', side: 'max' } } })).toBe(false)
    // `detail` is select's own reply-size enum, exactly the two values.
    const properties = (tool!.inputSchema as { properties: Record<string, unknown> }).properties
    expect(properties.detail).toMatchObject({ type: 'string', enum: ['full', 'queries'] })
    expect(validate({ doc: {}, selector: { kind: 'edge' }, detail: 'queries' })).toBe(true)
    expect(validate({ doc: {}, selector: { kind: 'edge' }, detail: 'summary' })).toBe(false)
    // A position range: the axis is one letter, min/max are optional, and an
    // unknown key or axis is refused by the schema before the engine sees it.
    expect(call({ kind: 'edge', where: { within: { axis: 'z', min: 10, max: 20 } } })).toBe(true)
    expect(call({ kind: 'edge', where: { within: { axis: 'z' } } })).toBe(true)
    expect(call({ kind: 'edge', where: { within: { axis: 'up', min: 1 } } })).toBe(false)
    expect(call({ kind: 'edge', where: { within: { axis: 'z', near: 1 } } })).toBe(false)
    // A point match: the point is required, the radius is an optional
    // non-negative number, and an unknown key is refused by the schema.
    expect(call({ kind: 'edge', where: { center: { point: [0, 0, 3] } } })).toBe(true)
    expect(call({ kind: 'edge', where: { center: { point: [0, 0, 3], radius: 0.5 } } })).toBe(true)
    expect(call({ kind: 'edge', where: { center: { point: [0, 0, 3], radius: -1 } } })).toBe(false)
    expect(call({ kind: 'edge', where: { center: { radius: 1 } } })).toBe(false)
    expect(call({ kind: 'edge', where: { center: { point: [0, 0, 3], near: 1 } } })).toBe(false)
    // The schema leaves the one-key rule to validateSelector, which names
    // `and`; capping maxProperties here made the client report only "at most
    // 1 entry" and hid that guidance.
    expect(call({ kind: 'edge', where: { parallel: [0, 0, 1], type: 'line' } })).toBe(true)
    // The advertised predicate keys are the validator's grammar, so a predicate
    // added to one side only fails here rather than drifting silently.
    const predicateDef = (tool!.inputSchema as {
      $defs: { predicate: { properties: Record<string, unknown> } }
    }).$defs.predicate
    expect(Object.keys(predicateDef.properties).sort()).toEqual([...PREDICATE_KEYS].sort())
    // The `type` description lists the real vocabulary, derived from the same
    // tables the engine reads, so `plane` is not advertised as an alias.
    const schemaText = JSON.stringify(tool!.inputSchema)
    expect(schemaText).toContain('flatface')
    expect(schemaText).toContain('cylinderface')
  })

  it('warns that extreme can pick a near-parallel face of another feature', () => {
    // F2 from the spatula practice run: nothing in the reply says the winning
    // face belongs to another feature, so the trap has to be in the tool text.
    const select = MCP_TOOLS.find(tool => tool.name === 'select')!
    expect(select.description).toContain('near-parallel')
    expect(select.description).toContain('`created_by` or `on_face`')
  })

  it('calls a tool and returns its payload as text content', async () => {
    const { ops, calls } = fakeOps(() => ({ ok: true, value: 7 }))
    const server = createMcpServer(ops)
    const response = await request(server, 3, 'tools/call', { name: 'measure', arguments: { doc: { features: [] } } })
    expect(response).toMatchObject({ jsonrpc: '2.0', id: 3 })
    const result = (response as { result: { content: Array<{ type: string; text: string }>; isError?: boolean } }).result
    expect(result.isError).toBeUndefined()
    expect(JSON.parse(result.content[0].text)).toMatchObject({ ok: true, value: 7 })
    expect(calls).toEqual([{ tool: 'measure', args: { doc: { features: [] }, files: [] } }])
  })

  it('marks a tool payload with ok false as an error result', async () => {
    const server = createMcpServer(fakeOps(() => ({ ok: false, error: 'no solid' })).ops)
    const response = await request(server, 4, 'tools/call', { name: 'export', arguments: { doc: {}, format: 'step', out: 'x.step' } })
    const result = (response as { result: { isError?: boolean; content: Array<{ text: string }> } }).result
    expect(result.isError).toBe(true)
    expect(JSON.parse(result.content[0].text)).toMatchObject({ ok: false, error: 'no solid' })
  })

  it('rejects unknown tools and malformed arguments as invalid params', async () => {
    const server = createMcpServer(fakeOps().ops)
    expectError(await request(server, 5, 'tools/call', { name: 'nope', arguments: {} }), -32602)
    expectError(await request(server, 6, 'tools/call', { name: 'run', arguments: {} }), -32602)
    expectError(await request(server, 7, 'tools/call', { name: 'run', arguments: { steps: [], typo: 1 } }), -32602)
    expectError(await request(server, 8, 'tools/call', { name: 'export', arguments: { doc: {}, format: 'iges', out: 'x' } }), -32602)
    expectError(await request(server, 9, 'tools/call', { name: 'measure', arguments: { doc: {}, files: [{ id: 'f1' }] } }), -32602)
    expectError(await request(server, 16, 'tools/call', { name: 'commands', arguments: { typo: 1 } }), -32602)
  })

  it('reports unknown methods, parse errors and ops bugs without dying', async () => {
    const { ops } = fakeOps()
    const server = createMcpServer({
      ...ops,
      measure: async () => { throw new Error('kernel exploded') },
    })
    expectError(await request(server, 10, 'prompts/list'), -32601)
    const parseError = await server.handleLine('not json')
    expect(JSON.parse(parseError!)).toMatchObject({ id: null, error: { code: -32700 } })
    expectError(await request(server, 11, 'tools/call', { name: 'measure', arguments: { doc: {} } }), -32603)
    // Still serving after the bug.
    const ok = await request(server, 12, 'tools/call', { name: 'run', arguments: { steps: [] } })
    expect(ok).toMatchObject({ id: 12 })
  })

  it('advertises the part-document schema as a resource and serves it', async () => {
    const server = createMcpServer(fakeOps().ops)
    const list = await request(server, 17, 'resources/list', {})
    expect(list).toMatchObject({ id: 17 })
    const resources = (list as { result: { resources: unknown[] } }).result.resources
    expect(resources).toEqual(expect.arrayContaining([
      expect.objectContaining({ uri: 'oversolved://schema/part-document', mimeType: 'application/schema+json' }),
    ]))
    const read = await request(server, 18, 'resources/read', { uri: 'oversolved://schema/part-document' })
    const contents = (read as { result: { contents: Array<{ uri: string; mimeType: string; text: string }> } }).result.contents
    expect(contents[0].mimeType).toBe('application/schema+json')
    expect(JSON.parse(contents[0].text)).toMatchObject({ title: 'Oversolved part document' })
    expectError(await request(server, 19, 'resources/read', { uri: 'oversolved://nope' }), -32602)
    expectError(await request(server, 20, 'resources/read', {}), -32602)
  })

  it('serves a stored document by docHash as a resource template, without listing every hash', async () => {
    const server = createMcpServer(fakeOps().ops)
    const templates = await request(server, 30, 'resources/templates/list', {})
    expect(templates).toMatchObject({
      result: {
        resourceTemplates: [expect.objectContaining({ uriTemplate: 'oversolved://doc/{docHash}', mimeType: 'application/json' })],
      },
    })
    // A hash is a document, not an advertised static resource.
    const list = await request(server, 31, 'resources/list', {})
    const uris = (list as { result: { resources: Array<{ uri: string }> } }).result.resources.map(r => r.uri)
    expect(uris).not.toContain('oversolved://doc/known')

    const read = await request(server, 32, 'resources/read', { uri: 'oversolved://doc/known' })
    const contents = (read as { result: { contents: Array<{ uri: string; mimeType: string; text: string }> } }).result.contents
    expect(contents[0]).toMatchObject({ uri: 'oversolved://doc/known', mimeType: 'application/json' })
    expect(JSON.parse(contents[0].text)).toEqual({ version: 1 })

    const unknown = await request(server, 33, 'resources/read', { uri: 'oversolved://doc/gone' })
    expect(unknown).toMatchObject({ error: { code: -32602 } })
    expect((unknown as { error: { message: string } }).error.message).toContain(String(DOC_HANDLE_CAPACITY))
    expectError(await request(server, 34, 'resources/read', { uri: 'oversolved://doc/' }), -32602)
  })

  it('serves the mutation catalog as a tool and as the same resource', async () => {    const server = createMcpServer(fakeOps().ops)
    const tool = MCP_TOOLS.find(t => t.name === 'mutations')
    expect(tool).toBeDefined()
    expect(Object.keys((tool!.inputSchema as { properties: object }).properties)).toEqual(['kind', 'family', 'type', 'detail'])
    expectError(await request(server, 41, 'tools/call', { name: 'mutations', arguments: { typo: 1 } }), -32602)

    const call = await request(server, 42, 'tools/call', { name: 'mutations', arguments: {} })
    const text = (call as { result: { content: Array<{ text: string }> } }).result.content[0].text
    const payload = JSON.parse(text) as {
      families: Record<string, Array<{ type: string; summary: string; fields: unknown }>>
      examples: Array<{ name: string; steps: unknown[] }>
    }
    expect(payload.examples.map(example => example.name)).toEqual(['box', 'construction', 'filleted-box', 'tapered-block', 'twisted-bar', 'projection', 'projection-freeze', 'emboss-on-cylinder', 'wrap-on-cylinder', 'sheet-metal-end-bent', 'sheet-metal-end-flat', 'sheet-metal-start', 'sheet-edge-flange', 'sheet-bend'])
    expect(payload.families.sketch.some(entry => entry.type === 'add_sketch')).toBe(true)
    expect(payload.families.features.some(entry => entry.type === 'add_fillet')).toBe(true)

    const list = await request(server, 43, 'resources/list', {})
    const resources = (list as { result: { resources: unknown[] } }).result.resources
    expect(resources).toEqual(expect.arrayContaining([
      expect.objectContaining({ uri: MUTATION_CATALOG_URI, mimeType: 'application/json' }),
    ]))
    const read = await request(server, 44, 'resources/read', { uri: MUTATION_CATALOG_URI })
    const contents = (read as { result: { contents: Array<{ uri: string; mimeType: string; text: string }> } }).result.contents
    expect(contents[0].mimeType).toBe('application/json')
    // The resource and the tool are one JSON source, not two hand-kept copies;
    // the tool adds only the Result `ok` wrapper.
    const { ok: _ok, ...catalog } = payload as unknown as { ok: boolean } & Record<string, unknown>
    expect(JSON.parse(contents[0].text)).toEqual(catalog)
  })

  it('announces the resources capability and answers nothing to a resource notification', async () => {
    const server = createMcpServer(fakeOps().ops)
    const init = await request(server, 21, 'initialize', {})
    expect((init as { result: { capabilities: Record<string, unknown> } }).result.capabilities).toMatchObject({ resources: {} })
    expect(await server.handle({ jsonrpc: '2.0', method: 'resources/list' })).toBeNull()
  })

  it('answers nothing to notifications and to messages that are not requests', async () => {
    const server = createMcpServer(fakeOps().ops)
    expect(await server.handle({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull()
    expect(await server.handle({ jsonrpc: '2.0', method: 'tools/list' })).toBeNull()
    expect(await server.handle({ jsonrpc: '2.0', id: 1, result: {} })).toBeNull()
    expect(await server.handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }))).toBeNull()
  })

  it('answers ping and rejects a method-less request that carries an id', async () => {
    const server = createMcpServer(fakeOps().ops)
    expect(await request(server, 13, 'ping')).toMatchObject({ id: 13, result: {} })
    expectError(await server.handle({ jsonrpc: '2.0', id: 14 }), -32600)
  })

  it('validates file entries before they reach the ops', async () => {
    const { ops, calls } = fakeOps()
    const server = createMcpServer(ops)
    const response = await request(server, 15, 'tools/call', {
      name: 'measure',
      arguments: { doc: {}, files: [{ id: 'f1', path: 'box.step' }] },
    })
    expect(response).toMatchObject({ id: 15 })
    expect(calls[0].args).toMatchObject({ files: [{ id: 'f1', path: 'box.step' }] })
  })

  it('parses a drawing select into a view and an anchor predicate', async () => {
    const { ops, calls } = fakeOps()
    const server = createMcpServer(ops)

    const ok = await request(server, 40, 'tools/call', {
      name: 'select',
      arguments: {
        kind: 'drawing',
        doc: { oversolved: 1, kind: 'drawing', features: [] },
        sources: {},
        selector: { view: 'v1', source: 'edge', orientation: 'horizontal', longest: true },
      },
    })
    expect(ok).toMatchObject({ id: 40 })
    expect(calls[0]).toEqual({
      tool: 'select',
      args: expect.objectContaining({
        kind: 'drawing',
        drawing: { view: 'v1', source: 'edge', orientation: 'horizontal', longest: true },
      }),
    })

    expectError(await request(server, 41, 'tools/call', {
      name: 'select',
      arguments: { kind: 'drawing', doc: {}, selector: { source: 'edge' } },
    }), -32602)
    expectError(await request(server, 42, 'tools/call', {
      name: 'select',
      arguments: { kind: 'drawing', doc: {}, selector: { view: 'v1', frobnicate: 1 } },
    }), -32602)
    expectError(await request(server, 43, 'tools/call', {
      name: 'select',
      arguments: { kind: 'drawing', doc: {}, selector: { view: 'v1', orientation: 'diagonal' } },
    }), -32602)
  })

  it('validates the select selector and rejects unknown predicates', async () => {
    const { ops, calls } = fakeOps()
    const server = createMcpServer(ops)

    // A well-formed selector is validated and reaches the op.
    const ok = await request(server, 20, 'tools/call', {
      name: 'select',
      arguments: { doc: {}, selector: { kind: 'edge', where: { parallel: [0, 0, 1] } } },
    })
    expect(ok).toMatchObject({ id: 20 })
    expect(calls[0]).toEqual({ tool: 'select', args: expect.objectContaining({ selector: { kind: 'edge', where: { parallel: [0, 0, 1] } } }) })

    // An unknown predicate key is rejected by name, before the op runs.
    expectError(await request(server, 21, 'tools/call', {
      name: 'select',
      arguments: { doc: {}, selector: { kind: 'edge', where: { frobnicate: [0, 0, 1] } } },
    }), -32602)
    expectError(await request(server, 22, 'tools/call', { name: 'select', arguments: { doc: {} } }), -32602)
    expectError(await request(server, 23, 'tools/call', {
      name: 'select',
      arguments: { doc: {}, selector: { kind: 'solid' } },
    }), -32602)

    // A vertex selector is a legal kind: the corner-point idiom reaches the op.
    const vertex = await request(server, 27, 'tools/call', {
      name: 'select',
      arguments: { doc: {}, selector: { kind: 'vertex', where: { extreme: { axis: 'z', side: 'max' } } } },
    })
    expect(vertex).toMatchObject({ id: 27 })
    expect(calls.at(-1)).toEqual({
      tool: 'select',
      args: expect.objectContaining({
        selector: { kind: 'vertex', where: { extreme: { axis: [0, 0, 1], side: 'max' } } },
      }),
    })

    // Two side-by-side predicate keys reach validateSelector (the schema does
    // not cap the object), so the error can name `and` and show the wrap.
    const twoKeys = await request(server, 26, 'tools/call', {
      name: 'select',
      arguments: { doc: {}, selector: { kind: 'face', where: { type: 'flatface', extreme: { axis: 'y', side: 'max' } } } },
    })
    expectError(twoKeys, -32602)
    expect((twoKeys as { error: { message: string } }).error.message).toContain('wrap several keys in "and"')
    expect((twoKeys as { error: { message: string } }).error.message).toContain('{"and":[{"type":"line"}')

    // A wrong type name is invalid params with the vocabulary and a hint, not a
    // tool call that runs and matches nothing.
    const wrongType = await request(server, 24, 'tools/call', {
      name: 'select',
      arguments: { doc: {}, selector: { kind: 'face', where: { type: 'plane' } } },
    })
    expectError(wrongType, -32602)
    expect((wrongType as { error: { message: string } }).error.message).toContain('did you mean "flatface"')

    // The letter axis sugar reaches the op as a vector.
    const sugar = await request(server, 25, 'tools/call', {
      name: 'select',
      arguments: { doc: {}, selector: { kind: 'face', where: { extreme: { axis: 'y', side: 'max' } } } },
    })
    expect(sugar).toMatchObject({ id: 25 })
    expect(calls.at(-1)).toEqual({
      tool: 'select',
      args: expect.objectContaining({
        selector: { kind: 'face', where: { extreme: { axis: [0, 1, 0], side: 'max' } } },
      }),
    })

    // `detail` is select's own enum and reaches the op unchanged.
    const queriesOnly = await request(server, 28, 'tools/call', {
      name: 'select',
      arguments: { doc: {}, selector: { kind: 'edge' }, detail: 'queries' },
    })
    expect(queriesOnly).toMatchObject({ id: 28 })
    expect(calls.at(-1)).toEqual({
      tool: 'select',
      args: expect.objectContaining({ detail: 'queries' }),
    })

    // An unknown value, and the assembly value "summary", are refused by name
    // with select's own list: the per-tool enum is not a silent superset.
    const unknownDetail = await request(server, 29, 'tools/call', {
      name: 'select',
      arguments: { doc: {}, selector: { kind: 'edge' }, detail: 'nope' },
    })
    expectError(unknownDetail, -32602)
    expect((unknownDetail as { error: { message: string } }).error.message).toContain('"full"')
    expect((unknownDetail as { error: { message: string } }).error.message).toContain('"queries"')

    const assemblyDetail = await request(server, 30, 'tools/call', {
      name: 'select',
      arguments: { doc: {}, selector: { kind: 'edge' }, detail: 'summary' },
    })
    expectError(assemblyDetail, -32602)
    expect((assemblyDetail as { error: { message: string } }).error.message).toContain('"full"')
    expect((assemblyDetail as { error: { message: string } }).error.message).toContain('"queries"')
  })

  it('validates a compare reference through the corpus parser and passes it to the op', async () => {
    const { ops, calls } = fakeOps()
    const server = createMcpServer(ops)
    const reference = {
      source: { tool: 'test', version: '1', file: 'source.md' },
      tolerance: { rel: 1e-5, abs: 1e-6 },
      bodies: 1,
      volume: 10,
      area: 20,
      centroid: [0, 0, 0],
      bbox: [0, 0, 0, 1, 1, 1],
    }

    const ok = await request(server, 24, 'tools/call', {
      name: 'compare',
      arguments: { doc: { features: [] }, reference },
    })
    expect(ok).toMatchObject({ id: 24 })
    expect(calls[0]).toEqual({
      tool: 'compare',
      args: expect.objectContaining({
        reference: expect.objectContaining({ tolerance: { rel: 1e-5, abs: 1e-6 }, topology: 'report' }),
      }),
    })
  })

  it('describes the flat reference shape and the select frame from one generator', () => {
    const compare = MCP_TOOLS.find(t => t.name === 'compare')
    const reference = (compare!.inputSchema.properties as Record<string, { description: string }>).reference
    expect(reference.description).toContain('"bodies":1')
    expect(reference.description).toContain('not nested under "measures"')
    expect(reference.description).toContain('area, centroid and bbox are required')
    expect(reference.description).toContain('cadqueryReference.py')
    expect(compare!.description).toContain(REFERENCE_FRAME_SENTENCE)

    const select = MCP_TOOLS.find(t => t.name === 'select')
    expect(select!.description).toContain(worldFrameSentence())
  })

  it('names the nested-measures mistake when a compare reference carries one', async () => {
    const server = createMcpServer(fakeOps().ops)
    const response = await request(server, 29, 'tools/call', {
      name: 'compare',
      arguments: {
        doc: {},
        reference: {
          source: { tool: 'test', version: '1', file: 'source.md' },
          tolerance: { rel: 1e-5, abs: 1e-6 },
          measures: { bodies: 1, volume: 10, area: 20, centroid: [0, 0, 0], bbox: [0, 0, 0, 1, 1, 1] },
        },
      },
    })
    expect(response).toMatchObject({ error: { code: -32602 } })
    expect((response as { error: { message: string } }).error.message).toMatch(/top level/)
  })

  it('rejects a malformed compare reference as invalid params', async () => {
    const server = createMcpServer(fakeOps().ops)
    const base = {
      source: { tool: 'test', version: '1', file: 'source.md' },
      tolerance: { rel: 1e-5, abs: 1e-6 },
      bodies: 1,
      volume: 10,
      area: 20,
      centroid: [0, 0, 0],
      bbox: [0, 0, 0, 1, 1, 1],
    }
    const noTolerance = { ...base } as Record<string, unknown>
    delete noTolerance.tolerance
    expectError(await request(server, 25, 'tools/call', {
      name: 'compare',
      arguments: { doc: {}, reference: noTolerance },
    }), -32602)
    expectError(await request(server, 26, 'tools/call', {
      name: 'compare',
      arguments: { doc: {}, reference: { ...base, bbox: [0, 0, 0, 1, 1] } },
    }), -32602)
    expectError(await request(server, 27, 'tools/call', { name: 'compare', arguments: { doc: {} } }), -32602)
  })

  it('requires exactly one of doc or docHash, except run which may start fresh', async () => {
    const { ops, calls } = fakeOps()
    const server = createMcpServer(ops)
    const reference = {
      source: { tool: 'test', version: '1', file: 'source.md' },
      tolerance: { rel: 1e-5, abs: 1e-6 },
      bodies: 1,
      volume: 10,
      area: 20,
      centroid: [0, 0, 0],
      bbox: [0, 0, 0, 1, 1, 1],
    }
    const docTools: Array<[string, Record<string, unknown>]> = [
      ['measure', {}],
      ['compare', { reference }],
      ['export', { format: 'step', out: 'x.step' }],
      ['select', { selector: { kind: 'edge' } }],
      ['render', {}],
    ]
    let id = 50
    for (const [name, extra] of docTools) {
      // Neither: the tool has no document to act on.
      expectError(await request(server, id++, 'tools/call', { name, arguments: { ...extra } }), -32602)
      // Both: ambiguous, even when the two would name the same document.
      expectError(await request(server, id++, 'tools/call', {
        name,
        arguments: { ...extra, doc: {}, docHash: 'abc' },
      }), -32602)
    }

    // A single docHash reaches the op, so a caller can chain without the doc.
    const measure = await request(server, 60, 'tools/call', {
      name: 'measure',
      arguments: { docHash: 'abc' },
    })
    expect(measure).toMatchObject({ id: 60 })
    expect(calls.at(-1)).toEqual({ tool: 'measure', args: { docHash: 'abc', files: [] } })

    // run starts a fresh seeded document with neither, but both is ambiguous.
    expectError(await request(server, 61, 'tools/call', {
      name: 'run',
      arguments: { steps: [], doc: {}, docHash: 'abc' },
    }), -32602)
    const fresh = await request(server, 62, 'tools/call', { name: 'run', arguments: { steps: [] } })
    expect(fresh).toMatchObject({ id: 62 })
    expect(calls.at(-1)).toEqual({ tool: 'run', args: { steps: [], files: [] } })
    const chained = await request(server, 63, 'tools/call', {
      name: 'run',
      arguments: { steps: [], docHash: 'abc' },
    })
    expect(chained).toMatchObject({ id: 63 })
    expect(calls.at(-1)).toEqual({ tool: 'run', args: { docHash: 'abc', steps: [], files: [] } })

    expectError(await request(server, 64, 'tools/call', {
      name: 'run',
      arguments: { steps: [], returnDoc: 'yes' },
    }), -32602)
    expectError(await request(server, 65, 'tools/call', {
      name: 'run',
      arguments: { steps: [], docHash: '' },
    }), -32602)
  })

  it('parses the run out/featureDeltas/frames options and a compare referencePath', async () => {
    const { ops, calls } = fakeOps()
    const server = createMcpServer(ops)

    await request(server, 70, 'tools/call', {
      name: 'run',
      arguments: { steps: [], out: 'tmp/x.json', featureDeltas: 'all', frames: 'all' },
    })
    expect(calls.at(-1)).toEqual({
      tool: 'run',
      args: { steps: [], files: [], out: 'tmp/x.json', featureDeltas: 'all', frames: 'all' },
    })
    expectError(await request(server, 71, 'tools/call', {
      name: 'run',
      arguments: { steps: [], featureDeltas: 'changed' },
    }), -32602)
    expectError(await request(server, 76, 'tools/call', {
      name: 'run',
      arguments: { steps: [], frames: 'changed' },
    }), -32602)
    expectError(await request(server, 72, 'tools/call', {
      name: 'run',
      arguments: { steps: [], out: 7 },
    }), -32602)

    // An assembly export takes the same detail levels; an unknown one is
    // invalid params naming the valid list.
    await request(server, 76, 'tools/call', {
      name: 'export',
      arguments: { doc: {}, format: 'step', out: 'tmp/x.step', detail: 'summary' },
    })
    expect(calls.at(-1)).toEqual({
      tool: 'export',
      args: { doc: {}, format: 'step', out: 'tmp/x.step', detail: 'summary', files: [] },
    })
    const badDetail = await request(server, 77, 'tools/call', {
      name: 'export',
      arguments: { doc: {}, format: 'step', out: 'tmp/x.step', detail: 'brief' },
    })
    expectError(badDetail, -32602)
    const message = (badDetail as { error: { message: string } }).error.message
    expect(message).toContain('field "detail"')
    for (const level of ['summary', 'changed', 'full']) expect(message).toContain(level)

    await request(server, 73, 'tools/call', {
      name: 'compare',
      arguments: { doc: {}, referencePath: 'tmp/reference.json' },
    })
    expect(calls.at(-1)).toEqual({
      tool: 'compare',
      args: { doc: {}, referencePath: 'tmp/reference.json', files: [] },
    })
    const inline = {
      source: { tool: 'test', version: '1', file: 'source.md' },
      tolerance: { rel: 1e-5, abs: 1e-6 },
      bodies: 1,
      volume: 10,
      area: 20,
      centroid: [0, 0, 0],
      bbox: [0, 0, 0, 1, 1, 1],
    }
    expectError(await request(server, 74, 'tools/call', {
      name: 'compare',
      arguments: { doc: {}, reference: inline, referencePath: 'tmp/reference.json' },
    }), -32602)
    expectError(await request(server, 75, 'tools/call', {
      name: 'compare',
      arguments: { doc: {} },
    }), -32602)
  })

  it('parses export layers for a DXF export and trims the names', async () => {
    const { ops, calls } = fakeOps()
    const server = createMcpServer(ops)
    await request(server, 80, 'tools/call', {
      name: 'export',
      arguments: { doc: {}, format: 'dxf', out: 'tmp/x.dxf', layers: [' VISIBLE ', 'hidden'] },
    })
    expect(calls.at(-1)).toEqual({
      tool: 'export',
      args: { doc: {}, format: 'dxf', out: 'tmp/x.dxf', layers: ['VISIBLE', 'hidden'], files: [] },
    })
    const exportTool = MCP_TOOLS.find(tool => tool.name === 'export')!
    expect(exportTool.inputSchema).toMatchObject({
      properties: { layers: { type: 'array', items: { type: 'string' } } },
    })
  })

  it('rejects export layers on non-DXF formats and malformed layer lists', async () => {
    const { ops } = fakeOps()
    const server = createMcpServer(ops)
    for (const format of ['step', 'stl', 'dxf_flat', 'svg', 'pdf']) {
      expectError(await request(server, 81, 'tools/call', {
        name: 'export',
        arguments: { doc: {}, format, out: 'tmp/x', layers: ['VISIBLE'] },
      }), -32602)
    }
    for (const layers of ['VISIBLE', [], [1], ['VISIBLE', ''], ['  ']]) {
      expectError(await request(server, 82, 'tools/call', {
        name: 'export',
        arguments: { doc: {}, format: 'dxf', out: 'tmp/x.dxf', layers },
      }), -32602)
    }
  })

  it('returns a failing compare as data, not an error result', async () => {
    const { ops } = fakeOps(() => ({ ok: true, pass: false, rows: [{ measure: 'volume', within: false }] }))
    const server = createMcpServer(ops)
    const response = await request(server, 28, 'tools/call', {
      name: 'compare',
      arguments: {
        doc: {},
        reference: {
          source: { tool: 'test', version: '1', file: 'source.md' },
          tolerance: { rel: 1e-5, abs: 1e-6 },
          bodies: 1,
          volume: 10,
          area: 20,
          centroid: [0, 0, 0],
          bbox: [0, 0, 0, 1, 1, 1],
        },
      },
    })
    const result = (response as { result: { isError?: boolean; content: Array<{ text: string }> } }).result
    expect(result.isError).toBeUndefined()
    expect(JSON.parse(result.content[0].text)).toMatchObject({ ok: true, pass: false })
  })

  it('validates kind and the assembly parts binding by path', async () => {
    const { ops, calls } = fakeOps()
    const server = createMcpServer(ops)

    // kind only applies to a fresh document.
    expectError(await request(server, 80, 'tools/call', {
      name: 'run',
      arguments: { steps: [], kind: 'assembly', doc: { kind: 'assembly', features: [] } },
    }), -32602)
    expectError(await request(server, 81, 'tools/call', {
      name: 'run',
      arguments: { steps: [], kind: 'cube' },
    }), -32602)

    // A parts entry of the wrong shape names its path.
    const wrong = await request(server, 82, 'tools/call', {
      name: 'run',
      arguments: { steps: [], kind: 'assembly', parts: { rail: { document: {} } } },
    })
    expectError(wrong, -32602)
    expect((wrong as { error: { message: string } }).error.message).toContain('parts.rail')

    // A well-formed binding reaches the op with kind.
    const ok = await request(server, 83, 'tools/call', {
      name: 'run',
      arguments: { steps: [], kind: 'assembly', parts: { rail: 'abc' } },
    })
    expect(ok).toMatchObject({ id: 83 })
    expect(calls.at(-1)).toEqual({
      tool: 'run',
      args: { steps: [], files: [], kind: 'assembly', parts: { rail: 'abc' } },
    })
  })

  it('routes commands kind and serves the assembly schema', async () => {
    const { ops, calls } = fakeOps()
    const server = createMcpServer(ops)

    const assembly = await request(server, 84, 'tools/call', { name: 'commands', arguments: { kind: 'assembly' } })
    expect(assembly).toMatchObject({ id: 84 })
    expect(calls.at(-1)).toEqual({ tool: 'commands', args: { kind: 'assembly' } })
    const part = await request(server, 85, 'tools/call', { name: 'commands', arguments: {} })
    expect(part).toMatchObject({ id: 85 })
    expect(calls.at(-1)).toEqual({ tool: 'commands', args: { kind: 'part' } })

    const list = await request(server, 86, 'resources/list', {})
    const resources = (list as { result: { resources: Array<{ uri: string }> } }).result.resources
    expect(resources.map(resource => resource.uri)).toContain('oversolved://schema/assembly-document')
    const read = await request(server, 87, 'resources/read', { uri: 'oversolved://schema/assembly-document' })
    const contents = (read as { result: { contents: Array<{ text: string; mimeType: string }> } }).result.contents
    expect(contents[0].mimeType).toBe('application/schema+json')
    expect(JSON.parse(contents[0].text)).toMatchObject({ $schema: 'http://json-schema.org/draft-07/schema#' })
  })

  it('lists the assembly kind and parts on the run tool schema', () => {
    const run = MCP_TOOLS.find(tool => tool.name === 'run')!
    const properties = run.inputSchema.properties as Record<string, unknown>
    expect(properties.kind).toBeDefined()
    expect(properties.parts).toBeDefined()
    const measure = MCP_TOOLS.find(tool => tool.name === 'measure')!
    expect((measure.inputSchema.properties as Record<string, unknown>).parts).toBeDefined()
    // The published export schema advertises the same detail levels the parser
    // accepts, so tools/list cannot promise a call the server refuses.
    const exportTool = MCP_TOOLS.find(tool => tool.name === 'export')!
    expect((exportTool.inputSchema.properties as Record<string, { enum?: unknown[] }>).detail?.enum)
      .toEqual(['summary', 'changed', 'full'])
  })

  it('advertises the frames: "all" opt-in and describes the touched-only default', () => {
    const run = MCP_TOOLS.find(tool => tool.name === 'run')!
    const properties = run.inputSchema.properties as Record<string, { type?: string; enum?: string[]; description?: string }>
    expect(properties.frames).toMatchObject({ type: 'string', enum: ['all'] })
    expect(properties.frames.description).toContain('touched or moved')
    expect(run.description).toContain('frames: "all"')
    // The old contract promised the full map on every call, which is the defect
    // this argument closes.
    expect(run.description).not.toContain('frames reports each sketch')
    expect(run.description).toContain('length_unit')
  })
})
