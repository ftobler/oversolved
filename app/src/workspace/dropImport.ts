import type { BagItem, ImportBag } from './import'
import { isStepFileName } from './stepImportMode'

// What a dropped DataTransfer carries, split by what the drop can do with it.
// A folder is only a NAME here: the drop hands out the FileSystemEntry API, not
// the FileSystemDirectoryHandle the library's folder picker walks, so reading a
// dropped folder is its own gesture and not this module's job.
export interface DropContents {
  files: File[]
  directories: string[]
}

// The synchronous read of a drop. Browsers clear the DataTransfer at the first
// await, so every item is read before this function returns anything.
//
// `items` is preferred because it is the only place a dropped folder is
// identifiable: an item is a file, and a folder has no File, only an entry that
// says isDirectory. A browser without items (or a synthetic event with none)
// falls back to `files`, which is what a plain file drop fills anyway.
export function dropContents(dataTransfer: DataTransfer | null): DropContents {
  const files: File[] = []
  const directories: string[] = []
  const items = dataTransfer?.items
  if (items !== undefined && items.length > 0) {
    for (const item of Array.from(items)) {
      if (item.kind !== 'file') continue
      const file = item.getAsFile()
      if (file !== null) {
        files.push(file)
        continue
      }
      const entry = item.webkitGetAsEntry?.()
      if (entry?.isDirectory) directories.push(entry.name)
    }
    return { files, directories }
  }
  return { files: dataTransfer === null ? [] : Array.from(dataTransfer.files), directories }
}

// The one three-way decision both document pages share. One STEP asks its import
// mode first, one other file is the page's single-file gesture (a single archive
// keeps its workspace restore), and two or more are one bag.
export type DropPlan =
  | { kind: 'step'; file: File }
  | { kind: 'file'; file: File }
  | { kind: 'bag'; files: File[] }

export function planDrop(files: readonly File[]): DropPlan | null {
  const [first, ...rest] = files
  if (first === undefined) return null
  if (rest.length > 0) return { kind: 'bag', files: [...files] }
  return isStepFileName(first.name) ? { kind: 'step', file: first } : { kind: 'file', file: first }
}

// A drop's files as one import bag: each read once, and each path kept distinct.
// Two files picked from different directories can share a basename, and a bag is
// keyed by path, so the later ones get the `(2)`, `(3)` suffix the folder walk's
// duplicates would otherwise lose.
export async function bagFromFiles(files: readonly File[]): Promise<ImportBag> {
  const used = new Set<string>()
  const items: BagItem[] = []
  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer())
    items.push({ path: uniquePath(file.name, used), bytes })
  }
  return { items }
}

function uniquePath(name: string, used: Set<string>): string {
  if (!used.has(name)) {
    used.add(name)
    return name
  }
  const dot = name.lastIndexOf('.')
  // A leading dot is a hidden file's name, not an extension: `.gitignore` stays
  // whole and a suffix lands after it.
  const stem = dot > 0 ? name.slice(0, dot) : name
  const extension = dot > 0 ? name.slice(dot) : ''
  let counter = 2
  let candidate = `${stem} (${counter})${extension}`
  while (used.has(candidate)) {
    counter += 1
    candidate = `${stem} (${counter})${extension}`
  }
  used.add(candidate)
  return candidate
}
