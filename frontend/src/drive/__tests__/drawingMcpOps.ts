// An in-process MCP ops table for the drawing suites. The protocol module,
// resources and reply shaping are the real ones; only the kernel boundary is
// local, so a catalog or resource test needs no worker thread.

import type { DrawingDoc } from '@/types/generated/drawing'
import type { PartDoc } from '@/types/cad'
import { DocHandleStore } from '@/drive/docHandleStore'
import { createMcpServer, type McpCadOps, type McpToolPayload } from '@/drive/mcpServer'
import {
  DEFAULT_DRAWING_DETAIL,
  drawingExportReply,
  drawingMeasureReply,
  drawingRunReply,
} from '@/drive/drawingDetail'
import { drawingCommandCatalog, type DrawingScriptStep } from '@/drive/headlessDrawing'
import { exportDrawing, measureDrawing, runDrawing } from '@/drive/headlessOps'
import { resolveSources } from '@/drive/mcpDocRef'

function drawingDocAt(hash: string | undefined, documents: DocHandleStore): DrawingDoc | null {
  if (hash === undefined) return null
  const entry = documents.getEntry(hash)
  return entry !== undefined && entry.kind === 'drawing' ? entry.doc : null
}

export function createDrawingMcpOps(): { ops: McpCadOps; documents: DocHandleStore; server: ReturnType<typeof createMcpServer> } {
  const documents = new DocHandleStore()

  const ops: McpCadOps = {
    partDocSchema: () => '{}',
    assemblyDocSchema: () => '{}',

    documentText: (hash) => {
      const entry = documents.getEntry(hash)
      if (entry === undefined) return null
      if (entry.kind === 'part' || entry.kind === 'drawing') return JSON.stringify(entry.doc)
      const parts: Record<string, string> = {}
      for (const [docId, partDoc] of Object.entries(entry.parts)) parts[docId] = JSON.stringify(partDoc)
      return JSON.stringify({ kind: 'assembly', assembly: entry.doc, parts })
    },

    async commands(kind) {
      return { ok: true, commands: kind === 'drawing' ? drawingCommandCatalog() : [] }
    },

    async run(req) {
      const binding = resolveSources(req.sources, documents)
      if (!binding.ok) return { ok: false, error: binding.error }
      const sources = new Map<string, PartDoc>(Object.entries(binding.parts))
      const inputDoc = drawingDocAt(req.docHash, documents)
      if (req.docHash !== undefined && inputDoc === null) {
        return { ok: false, error: 'the docHash is not a drawing' }
      }
      if (req.doc !== undefined) {
        const doc = req.doc as { kind?: unknown }
        if (doc.kind !== 'drawing') return { ok: false, error: 'the document is not a drawing' }
      }
      const result = await runDrawing({
        doc: inputDoc ?? (req.doc as DrawingDoc | undefined) ?? null,
        steps: req.steps as DrawingScriptStep[],
        sources,
      })
      return drawingRunReply(
        result,
        req.detail ?? DEFAULT_DRAWING_DETAIL,
        req.returnDoc === true,
        documents,
        inputDoc,
      )
    },

    async measure(req): Promise<McpToolPayload> {
      const binding = resolveSources(req.sources, documents)
      if (!binding.ok) return { ok: false, error: binding.error }
      const doc = drawingDocAt(req.docHash, documents) ?? (req.doc as DrawingDoc | undefined)
      if (doc === undefined || doc === null) return { ok: false, error: 'no drawing: pass doc or docHash' }
      const result = await measureDrawing(doc, { sources: new Map(Object.entries(binding.parts)) })
      return drawingMeasureReply(result, documents)
    },

    async export(req) {
      if (req.format !== 'svg') return { ok: false, error: 'a drawing exports format "svg"' }
      const binding = resolveSources(req.sources, documents)
      if (!binding.ok) return { ok: false, error: binding.error }
      const doc = drawingDocAt(req.docHash, documents) ?? (req.doc as DrawingDoc | undefined)
      if (doc === undefined || doc === null) return { ok: false, error: 'no drawing: pass doc or docHash' }
      const result = await exportDrawing(doc, {
        sources: new Map(Object.entries(binding.parts)),
        ...(req.sheet !== undefined && { sheet: req.sheet }),
      })
      return { ...drawingExportReply(result, documents), svg: result.svg }
    },

    async compare() {
      return { ok: false, error: 'compare runs on a part or assembly' }
    },

    async select() {
      return { ok: false, error: 'select runs on a part document' }
    },
  }

  return { ops, documents, server: createMcpServer(ops) }
}

/** Send one tool call through the protocol and parse its JSON payload. */
export async function callTool(
  server: ReturnType<typeof createMcpServer>,
  name: string,
  args: unknown,
): Promise<McpToolPayload> {
  const response = await server.handle({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args },
  })
  if (response === null || 'error' in response) throw new Error(JSON.stringify(response))
  const content = (response.result as { content: Array<{ text: string }> }).content
  return JSON.parse(content[0].text) as McpToolPayload
}
