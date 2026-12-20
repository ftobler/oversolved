/**
 * The synchronous facade over `sheet_recognize_bytes`, the same shape as
 * `wasm-kernel/profileLoops.ts`.
 *
 * The export is installed wherever the sketch package is loaded: the browser's
 * `initSketchSolver`, the node loaders, the forked runners, the vitest setup,
 * the bundle adopt and the trap reset. When it is not installed,
 * `recognizeSheet` throws "sheet core not loaded"; a caller never reads that as
 * "not a sheet".
 */

import {
  decodeSheetCodes,
  decodeSheetReply,
  encodeSheetInput,
} from '@/wasm-kernel/sheetCodec'
import type { NoteCode, RefusalCode, SheetFacts, SheetWireReply } from './sheetTypes'

export type SheetRecognizeBytes = (input: Uint8Array) => Uint8Array
export type SheetCodesBytes = (input: Uint8Array) => Uint8Array
/** The flat DXF entry: SHD1 bytes in, AC1015 DXF bytes out. */
export type SheetFlatDxfBytes = (input: Uint8Array) => Uint8Array

let recognizeBytes: SheetRecognizeBytes | null = null
let codesBytes: SheetCodesBytes | null = null
let flatDxfBytes: SheetFlatDxfBytes | null = null

/** Install the loaded export; null uninstalls, so a trapped instance leaves no
 *  function pointing into a dead heap. */
export function setSheetRecognizeBytes(bytes: SheetRecognizeBytes | null): void {
  recognizeBytes = bytes
}

/** Install the K6 code-list export (the same package). */
export function setSheetCodesBytes(bytes: SheetCodesBytes | null): void {
  codesBytes = bytes
}

/** Install the flat DXF export (the same package). */
export function setSheetFlatDxfBytes(bytes: SheetFlatDxfBytes | null): void {
  flatDxfBytes = bytes
}

export function sheetCoreAvailable(): boolean {
  return recognizeBytes !== null
}

export function sheetFlatDxfAvailable(): boolean {
  return flatDxfBytes !== null
}

/** Recognize one body. Throws "sheet core not loaded" when the package is not
 *  wired; a refusal is data inside the reply. */
export function recognizeSheet(facts: SheetFacts): SheetWireReply {
  if (recognizeBytes === null) {
    throw new Error('sheet core not loaded (run `just wasm`)')
  }
  return decodeSheetReply(recognizeBytes(encodeSheetInput(facts)))
}

/** One flat pattern as DXF bytes. Throws "sheet core not loaded" when the
 *  package is not wired; a bad SHD1 buffer throws the codec's sentence. */
export function flatDxf(input: Uint8Array): Uint8Array {
  if (flatDxfBytes === null) {
    throw new Error('sheet core not loaded (run `just wasm`)')
  }
  return flatDxfBytes(input)
}

/** The refusal and note code lists the Rust codec exports, with the default
 *  K-factor it owns. */
export function sheetCodeList(): {
  refusals: RefusalCode[]
  notes: NoteCode[]
  default_k: number
} {
  if (codesBytes === null) {
    throw new Error('sheet core not loaded (run `just wasm`)')
  }
  return decodeSheetCodes(codesBytes(new Uint8Array()))
}
