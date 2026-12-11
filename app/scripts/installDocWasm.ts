// The headless entries (the drive CLI, the MCP server and the regen scripts)
// install the Node document package once. The load gate is Rust and its Node
// target reads the wasm synchronously, so the synchronous loader keeps its shape
// in a headless process exactly as it does in vitest.
//
// Imported for its side effect by every script that has no browser host to load
// the package for it. An absent package leaves the loader's own named refusal.

import { installPartLoadWasm } from '@/persistence/partLoad'
import { installAssemblyWasm } from '@/session/assemblyEngine'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'

const docWasm = loadDocWasmNode()
installPartLoadWasm(docWasm)
// The assembly replay and any headless assembly call open the same package
// through `session/assemblyEngine.ts`; installing it here keeps a process that
// only replays a repro from loading it twice.
installAssemblyWasm(docWasm)
