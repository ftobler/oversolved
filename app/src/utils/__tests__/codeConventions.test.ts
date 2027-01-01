/**
 * Enforce code conventions across the frontend source tree.
 * These tests catch regressions in naming and environment-access patterns.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { builtinModules } from 'node:module'
import { join } from 'path'
import {
  collectSourceFiles, productionFiles, stripComments, IMPORT_SPECIFIERS, resolveSpecifier,
} from '@/testing/sourceScan'

const SRC = join(__dirname, '../../')

const tsFiles = collectSourceFiles(SRC)
// "Source" means what Vite bundles, and the two rules below (no `process.env`,
// no underscore-prefixed exports) are both about that: one breaks at runtime in
// a browser, the other is an API-surface rule. Most tests live in a `__tests__`
// directory, but the kernel's real-OCC harnesses sit beside the module they
// drive, so the directory alone is not the test predicate -- a `*.test.ts`
// anywhere is a test and ships in nothing.
const srcOnlyFiles = productionFiles(SRC)

describe('circular dependency guards', () => {
  it('registry/ does not import from stores/', () => {
    const registryDir = join(SRC, 'registry')
    const registryFiles = productionFiles(registryDir)
    const violations: string[] = []
    for (const file of registryFiles) {
      const src = readFileSync(file, 'utf8')
      if (src.includes("from '@/stores/") || src.includes('from "@/stores/')) {
        violations.push(file.replace(SRC, 'src/'))
      }
    }
    expect(violations).toEqual([])
  })
})

describe('code conventions', () => {
  it('no underscore-prefixed exports', () => {
    const violations: string[] = []
    const re = /^export\s+(?:function|const|class|type|interface|enum)\s+_/m
    for (const file of srcOnlyFiles) {
      const src = readFileSync(file, 'utf8')
      if (re.test(src)) {
        violations.push(file.replace(SRC, 'src/'))
      }
    }
    expect(violations).toEqual([])
  })

  // The action-matrix shard dispatch is Node-only test scaffolding (the shard
  // test files import it; the product bundle never does), and it reads the
  // fork/range controls straight from process.env. It sits in src/testing, not
  // in a __tests__ directory, so the file predicate cannot see it.
  const PROCESS_ENV_ALLOWLIST = new Set([
    'testing/actionMatrix/actionMatrixRealShard.ts',
    'testing/actionMatrix/actionMatrixShards.ts',
    // The shared real-kernel gate is test support too: it reads
    // KERNEL_PROVISIONED from the runner's environment, like the shards.
    'testing/realKernel.ts',
  ])

  it('no process.env in source files (use import.meta.env)', () => {
    // The action-matrix shard driver is node-only test support: it reads the
    // runner's ACTION_MATRIX_* variables to choose a fork slice and is imported
    // by nothing the browser bundles, so process.env is its correct seam.
    const violations: string[] = []
    for (const file of srcOnlyFiles) {
      const rel = file.replace(SRC, 'src/').slice('src/'.length)
      const src = readFileSync(file, 'utf8')
      if (src.includes('process.env') && !PROCESS_ENV_ALLOWLIST.has(rel)) {
        violations.push(file.replace(SRC, 'src/'))
      }
    }
    expect(violations).toEqual([])
  })

  // A raw control byte makes `file` call the source `data` and makes plain grep
  // print nothing for it, so a search for any symbol in that file comes back empty
  // and reads as "the symbol does not exist". `query.ts` and `IdRegistry.ts` each
  // carried a raw 0x00 separator and cost a review pass real time. The separator is
  // fine, the byte in the source is not: write it as a unicode escape instead.
  it('no raw C0 control bytes in source (write them as \\uXXXX escapes)', () => {
    const allowed = new Set([0x09, 0x0a, 0x0d])  // tab, LF, CR
    expect(tsFiles.length).toBeGreaterThan(100)  // a broken walk would pass vacuously
    const violations: string[] = []
    for (const file of tsFiles) {
      const bytes = readFileSync(file)
      const hits: string[] = []
      let line = 1
      for (let i = 0; i < bytes.length && hits.length < 3; i++) {
        if (bytes[i] === 0x0a) line++
        else if (bytes[i] < 0x20 && !allowed.has(bytes[i])) {
          hits.push(`0x${bytes[i].toString(16).padStart(2, '0')} at line ${line}`)
        }
      }
      if (hits.length > 0) {
        violations.push(`${file.replace(SRC, 'src/')} (${hits.join(', ')})`)
      }
    }
    expect(violations).toEqual([])
  })
})

// Every loaded document crosses persistence/docSchema.ts, and that loader is
// the only file allowed to narrow a parsed payload to PartDoc/AssemblyDoc. A
// cast anywhere else is the old failure mode coming back: raw YAML asserted
// into a document type and surfacing later as an obscure builder error. The
// scan is source text on purpose: it answers "did we write a cast down", which
// is the thing that rots, and names the file and line when it did.
//
// The dev tooling beside the product (`app/scripts`, the drive CLI
// included) reads documents too, so it is scanned alongside `src`: same rule,
// or the CLI is the one load path left unchecked.
describe('loaded documents enter through the loader', () => {
  const ALLOWLIST = new Set(['persistence/docSchema.ts'])
  // Both spellings: the bare cast and the checked one the loader writes.
  const CAST = /\bas\s+(?:unknown\s+as\s+)?(PartDoc|AssemblyDoc)\b/
  const SCRIPTS = join(SRC, '..', 'scripts')
  const castScanFiles = [...srcOnlyFiles, ...collectSourceFiles(SCRIPTS)]

  it('no PartDoc/AssemblyDoc cast outside the loader module', () => {
    const violations: string[] = []
    let loaderHits = 0
    for (const file of castScanFiles) {
      const rel = file.startsWith(SRC) ? file.replace(SRC, 'src/') : file.replace(join(SRC, '..') + '/', '')
      const text = stripComments(readFileSync(file, 'utf8'))
      text.split('\n').forEach((line, i) => {
        if (!CAST.test(line)) return
        if (ALLOWLIST.has(rel.slice('src/'.length))) loaderHits++
        else violations.push(`${rel}:${i + 1}`)
      })
    }
    expect(violations).toEqual([])
    // Guards the guard: the loader's own narrowing must keep matching, or the
    // scan silently stopped seeing document casts anywhere.
    expect(loaderHits).toBeGreaterThan(0)
  })

  it('the read seams all import the loader', () => {
    const seams = [
      'hooks/useDocumentState.ts',
      'hooks/useAssemblyDoc.ts',
      'hooks/useAssemblySolve.ts',
      'utils/partExport.ts',
      'utils/assemblyExport.ts',
      'workspace/store.ts',
    ]
    for (const seam of seams) {
      const text = readFileSync(join(SRC, seam), 'utf8')
      expect(text, `${seam} must read documents through persistence/docSchema`).toContain("from '@/persistence/docSchema'")
    }
  })
})

// The assembly's pose is composed by the store accessor (settledPose /
// settledPoses) and the pure helpers (poseOffsetFor / drawnPose). A file that
// reaches into the raw `transforms` / `settlingOffsets` fields re-derives that
// composition and can silently forget the settling offset, which is exactly how
// a structural edit between a drag commit and its re-solve reverted the drag.
// Only the files that own or subscribe to the pose plumbing may read the raw
// fields; everyone else goes through the accessor.
describe('assembly pose reads are confined to the pose plumbing', () => {
  const ALLOWLIST = new Set([
    'stores/assemblyStore.ts',
    'hooks/useAssemblySolve.ts',
    'utils/assemblyRender.ts',
    'components/Viewport/AssemblyViewport.tsx',
    // The measurement readout resolves the same drawn-vs-baked pose the ID
    // snapshot is offset by, so its numbers describe the geometry on screen.
    // It needs both halves; a wrong composition here would read where the part
    // used to be, so it is held to the same rule the viewport is.
    'components/layout/AssemblyMeasurementDisplay.tsx',
  ])

  const FORBIDDEN = [
    /getState\(\)\.transforms/,
    /getState\(\)\.settlingOffsets/,
    /\bget\(\)\.transforms\b/,
    /\bget\(\)\.settlingOffsets\b/,
    /\bstore\.transforms\b/,
    /\bstore\.settlingOffsets\b/,
    /get\(\)\s*\[\s*['"]transforms['"]\s*\]/,
    /get\(\)\s*\[\s*['"]settlingOffsets['"]\s*\]/,
    /\bs\s*=>\s*s\.transforms\b/,
    /\bs\s*=>\s*s\.settlingOffsets\b/,
    /\bstate\.transforms\b/,
    /\bstate\.settlingOffsets\b/,
  ]

  it('reports the file and line of any raw pose read outside the allowlist', () => {
    // Comments are blanked (not deleted) so a doc comment naming a raw
    // field (this file's own rationale included) cannot fail the scan, and
    // the reported line numbers stay the lines in the real file.
    const violations: string[] = []
    let allowlistHits = 0
    for (const file of srcOnlyFiles) {
      const rel = file.replace(SRC, 'src/')
      const text = stripComments(readFileSync(file, 'utf8'))
      text.split('\n').forEach((line, i) => {
        if (!FORBIDDEN.some(re => re.test(line))) return
        if (ALLOWLIST.has(rel.slice('src/'.length))) allowlistHits++
        else violations.push(`${rel}:${i + 1}`)
      })
    }
    expect(violations).toEqual([])
    // Guards the guard: a regex that stopped matching would pass on an empty set
    // and report a clean tree forever.
    expect(allowlistHits).toBeGreaterThan(0)
  })
})

// A package that is only ever installed because something else happens to
// depend on it works right up until that something else drops it or moves to a
// different major, at which point the build breaks for a reason nothing in this
// repo explains. `three-stdlib` sat like that for months: imported directly by
// three viewport modules, declared nowhere, present only as a transitive of
// @react-three/drei. Type-only imports make it worse, because they vanish from
// the bundle and so never show up as a runtime failure.
//
// Deliberately a source-text scan and not a resolver: it answers "did we write
// this dependency down", which is the thing that rots, and it does so without
// needing node_modules to be installed at all.
describe('declared dependencies', () => {
  const PKG = JSON.parse(readFileSync(join(SRC, '..', 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>
    devDependencies?: Record<string, string>
  }
  const declared = new Set([
    ...Object.keys(PKG.dependencies ?? {}),
    ...Object.keys(PKG.devDependencies ?? {}),
  ])
  const builtins = new Set(builtinModules)

  // Comments are blanked first so a specifier quoted in prose (or an import
  // left commented out) cannot be mistaken for a live one, and safe for
  // `'https://...'` because the line-comment pattern requires a line start or
  // whitespace before the slashes.

  // The package a specifier names, i.e. what has to appear in package.json.
  function packageOf(specifier: string): string {
    const path = specifier.split('?')[0].split('/')  // drop Vite's ?url / ?worker suffix
    return specifier.startsWith('@') ? path.slice(0, 2).join('/') : path[0]
  }

  // Bare specifiers only: relative paths, the `@/` alias and node builtins are not packages.
  function isBarePackage(specifier: string): boolean {
    if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('@/')) return false
    if (specifier.startsWith('node:')) return false
    return !builtins.has(packageOf(specifier))
  }

  const imports = new Map<string, string[]>()  // package -> files importing it
  for (const file of tsFiles) {
    const text = stripComments(readFileSync(file, 'utf8'))
    for (const pattern of IMPORT_SPECIFIERS) {
      for (const match of text.matchAll(pattern)) {
        if (!isBarePackage(match[1])) continue
        const name = packageOf(match[1])
        const where = imports.get(name)
        if (where) where.push(file.replace(SRC, 'src/'))
        else imports.set(name, [file.replace(SRC, 'src/')])
      }
    }
  }

  it('finds the imports it is supposed to be checking', () => {
    // Guards the guard. A regex that stops matching would make the rule below
    // pass on an empty set and report a clean tree forever.
    expect(imports.size).toBeGreaterThan(10)
    expect([...imports.keys()]).toEqual(expect.arrayContaining(['react', 'three', 'zustand', 'vitest']))
  })

  it('declares every package src/ imports in package.json', () => {
    const undeclared = [...imports]
      .filter(([name]) => !declared.has(name))
      .map(([name, files]) => `${name} (e.g. ${files[0]})`)
      .sort()
    expect(undeclared).toEqual([])
  })
})

// The sketch editor store and its selection helpers advertise themselves as
// pure headless logic ("delete the Viewport, the logic still passes"), which
// only holds while nothing in their transitive import closure touches the
// Three.js / R3F layer. geometryMapping once reached `three` through the
// sketchHelpers re-export of ellipseAxisPoints; that link now points at the
// pure ellipseAxis module. This closure walk keeps future imports from silently
// pulling the rendering layer into the headless tests again.
describe('headless module purity', () => {
  const HEADLESS_ROOTS = [
    'stores/sketchEditorStore.ts',
    'picking/selectionHighlight.ts',
    'stores/stateInvariants.ts',
    'picking/highlightActive.ts',
    'picking/pickKey.ts',
  ]

  function closureImports(): { threeSpecifiers: string[]; files: string[] } {
    const seen = new Set<string>()
    const threeSpecifiers: string[] = []
    const queue = HEADLESS_ROOTS.map(root => join(SRC, root))
    while (queue.length > 0) {
      const file = queue.pop() as string
      if (seen.has(file)) continue
      seen.add(file)
      const text = stripComments(readFileSync(file, 'utf8'))
      for (const pattern of IMPORT_SPECIFIERS) {
        for (const match of text.matchAll(pattern)) {
          const specifier = match[1]
          if (specifier === 'three' || specifier.startsWith('@react-three/')) {
            threeSpecifiers.push(`${file.replace(SRC, 'src/')} -> ${specifier}`)
          }
          // The shared resolver lands `@/` and relative hops on the same
          // on-disk file; null (bare package, loader hint, miss) ends the
          // walk at that edge.
          const target = resolveSpecifier(SRC, file, specifier)
          if (target) queue.push(target)
        }
      }
    }
    const files = [...seen].map(f => f.replace(SRC, 'src/')).sort()
    return { threeSpecifiers, files }
  }

  it('transitive closure of the headless modules contains no three import', () => {
    const { threeSpecifiers, files } = closureImports()
    // Guards the guard: a broken resolver would report a clean closure on zero
    // files, so pin the deep modules that only reach the closure through the
    // store-to-geometryMapping chain.
    expect(files).toEqual(expect.arrayContaining([
      expect.stringContaining('stores/sketchEditorStore.ts'),
      expect.stringContaining('utils/geometry/geometryMapping.ts'),
      expect.stringContaining('utils/geometry/ellipseAxis.ts'),
    ]))
    expect(threeSpecifiers).toEqual([])
  })
})
