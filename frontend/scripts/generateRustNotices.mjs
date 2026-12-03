// Collects the license text of every Rust crate compiled into the WebAssembly
// that ships with the app.
//
// The npm generator cannot see these: the solvers and the document package are
// built by wasm-pack from the Cargo workspace, and their dependencies are linked
// into public/wasm/*.wasm rather than resolved at runtime. Those binaries are
// served to every visitor, so nalgebra, serde and the rest are distributed
// exactly like React is, and owe the same notices.
//
// This one needs cargo and a populated registry, so it is run by hand or in CI
// rather than from a test. The test instead checks the committed bundle against
// Cargo.lock, which needs nothing installed.
//
// Usage:
//   node scripts/generateRustNotices.mjs            # write the bundle
//   node scripts/generateRustNotices.mjs --check     # fail if stale

import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const frontendDir = path.resolve(scriptDir, '..')
const repoDir = path.resolve(frontendDir, '..')
const outputPath = path.join(frontendDir, 'public', 'third_party', 'cargo', 'LICENSES.txt')

// The crates that become WebAssembly. Every other crate reaches the bundle
// through one of them; the resolve graph is walked from these roots.
const WASM_MANIFESTS = ['sketch-solver/Cargo.toml', 'mate-solver/Cargo.toml', 'doc-wasm/Cargo.toml']
const WASM_CRATES = new Set(['sketch-solver', 'mate-solver', 'doc-wasm'])

// The workspace's own crates are Oversolved, not third-party software. They are
// covered by the repository's LICENSE.md and must not be listed as dependencies
// with someone else's terms.
const OWN_CRATES = new Set([
  'solver-core', 'geom-core', 'sheet-core', 'export-2d', 'sketch-solver', 'mate-solver',
  'doc-core', 'drawing-core', 'part-core', 'doc-wasm',
])

const LICENSE_FILE = /^(LICENSE|LICENCE|COPYING|NOTICE)([-.].*)?$/i

// Canonical texts published beside the bundle, for crates that declare a
// license without vendoring one. Read from disk so an entry can never name a
// text that is not actually there.
const spdxDir = path.join(frontendDir, 'public', 'third_party', 'spdx')
const SPDX_FALLBACKS = new Set(
  existsSync(spdxDir)
    ? readdirSync(spdxDir).filter(name => name.endsWith('.txt')).map(name => name.slice(0, -4))
    : [],
)

// The workspace's resolve graph for the wasm target. Any workspace manifest
// selects the same whole-workspace graph, so one call serves every root.
//
// --filter-platform drops what does not apply to wasm32, but it does not drop
// build-dependencies or proc macros: syn, quote and friends come back even
// though they only ever run on the machine doing the compiling. That is left
// alone deliberately. Dev-dependencies are a different case: they never enter
// the shipped binary, and listing them would claim the wasm distributes ts-rs or
// schemars. The walk therefore follows normal and build edges only, not dev
// edges.
function cargoMetadata(manifest) {
  const raw = execFileSync('cargo', [
    'metadata',
    '--format-version', '1',
    '--manifest-path', manifest,
    '--filter-platform', 'wasm32-unknown-unknown',
  ], { cwd: repoDir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  return JSON.parse(raw)
}

// Crates vendor their license as one or more files beside Cargo.toml, and the
// dual-licensed ones ship both, so every match is kept rather than the first.
function licenseTexts(crateDir) {
  if (!existsSync(crateDir)) return []
  return readdirSync(crateDir)
    .filter(name => LICENSE_FILE.test(name))
    .sort()
    .map(name => ({ name, text: readFileSync(path.join(crateDir, name), 'utf8').trimEnd() }))
    .filter(entry => entry.text.length > 0)
}

function collect() {
  const metadata = cargoMetadata(WASM_MANIFESTS[0])
  const packages = new Map(metadata.packages.map(pkg => [pkg.id, pkg]))
  const nodes = new Map(metadata.resolve.nodes.map(node => [node.id, node]))

  // Walk from each wasm crate over normal and build edges. A dependency is
  // reachable only through the graph that compiles into a shipped binary; a dev
  // edge is followed by `cargo test`, never by wasm-pack.
  const reachable = new Set()
  const queue = metadata.packages
    .filter(pkg => WASM_CRATES.has(pkg.name))
    .map(pkg => pkg.id)
  while (queue.length > 0) {
    const id = queue.pop()
    if (reachable.has(id)) continue
    reachable.add(id)
    const node = nodes.get(id)
    if (!node) continue
    for (const dependency of node.deps) {
      // An empty/missing dep_kinds is over-listed rather than dropped: a crate
      // that ships without a notice is worse than a paragraph too many.
      if (dependency.dep_kinds.length === 0
        || dependency.dep_kinds.some(kind => kind.kind !== 'dev')) {
        queue.push(dependency.pkg)
      }
    }
  }

  const found = new Map()
  for (const id of reachable) {
    const pkg = packages.get(id)
    if (!pkg || OWN_CRATES.has(pkg.name)) continue
    const key = `${pkg.name}@${pkg.version}`
    if (found.has(key)) continue
    found.set(key, {
      name: pkg.name,
      version: pkg.version,
      license: pkg.license ?? null,
      repository: pkg.repository ?? null,
      texts: licenseTexts(path.dirname(pkg.manifest_path)),
    })
  }

  return [...found.values()].sort((a, b) =>
    a.name.localeCompare(b.name, 'en') || a.version.localeCompare(b.version, 'en'))
}

function render(packages) {
  const withoutText = packages.filter(entry => entry.texts.length === 0)
  const lines = []

  lines.push('Third-party licenses: Rust crates in the solver WebAssembly')
  lines.push('')
  lines.push('This file is generated by scripts/generateRustNotices.mjs from the cargo')
  lines.push('runtime dependency graphs of the sketch solver, the mate solver and the')
  lines.push('document package, which are compiled to WebAssembly and served from /wasm/.')
  lines.push('Each entry reproduces the license text the crate itself ships.')
  lines.push('')
  lines.push('It errs towards listing too much: the graph includes build-time crates such')
  lines.push('as syn and proc-macro2, which run on the machine doing the compiling and are')
  lines.push('not present in the WebAssembly. They are listed rather than filtered out,')
  lines.push('because listing a crate that owes nothing is harmless and the reverse is not.')
  lines.push('')
  lines.push('Two things are NOT here. Oversolved\'s own crates (solver-core, geom-core,')
  lines.push('sheet-core, export-2d, sketch-solver, mate-solver, doc-core, drawing-core, doc-wasm) are covered by the')
  lines.push('repository\'s LICENSE.md. The Rust standard library is linked into the')
  lines.push('WebAssembly but is not a package in any dependency graph, so cargo cannot')
  lines.push('report it; it is credited in ../toolchain/.')
  lines.push('')
  lines.push('Where a crate offers a choice of licenses, every text it ships is reproduced.')
  lines.push('Oversolved takes them under the permissive option, and the crate\'s own terms')
  lines.push('below are what governs.')
  lines.push('')
  lines.push(`Crates: ${packages.length}`)
  lines.push('')

  if (withoutText.length > 0) {
    lines.push('Crates that declare a license but vendor no text for it. Where a canonical')
    lines.push('copy of those terms is published beside this file, the entry names it.')
    lines.push('')
    for (const entry of withoutText) {
      lines.push(`  ${entry.name}@${entry.version}  ${entry.license ?? 'license not declared'}`)
    }
    lines.push('')
  }

  for (const entry of packages) {
    lines.push('='.repeat(78))
    lines.push('')
    lines.push(`${entry.name}@${entry.version}`)
    if (entry.license) lines.push(`License: ${entry.license}`)
    if (entry.repository) lines.push(`Source: ${entry.repository}`)
    lines.push('')
    if (entry.texts.length === 0) {
      lines.push('This crate vendors no license file of its own.')
      // Named rather than gestured at, so the test that checks every canonical
      // text is actually published has a filename to check.
      const canonical = (entry.license ?? '').split(/\s+(?:OR|AND)\s+/)
        .map(id => id.replace(/[()]/g, '').trim())
        .filter(id => SPDX_FALLBACKS.has(id))
      if (canonical.length > 0) {
        lines.push(`The terms are the standard text of ${canonical.join(' or ')}, in`)
        lines.push(canonical.map(id => `../spdx/${id}.txt`).join(' and ') + '.')
      }
      lines.push('')
      continue
    }
    for (const { name, text } of entry.texts) {
      lines.push(`--- ${name} ---`)
      lines.push('')
      lines.push(text)
      lines.push('')
    }
  }

  return lines.join('\n').trimEnd() + '\n'
}

function main() {
  const generated = render(collect())

  if (process.argv.includes('--check')) {
    const current = existsSync(outputPath) ? readFileSync(outputPath, 'utf8') : ''
    if (current === generated) {
      console.log(`rust notices are current (${outputPath})`)
      return
    }
    console.error('rust notices are stale. Run: npm run licenses:generate:rust')
    process.exitCode = 1
    return
  }

  mkdirSync(path.dirname(outputPath), { recursive: true })
  writeFileSync(outputPath, generated)
  console.log(`wrote ${outputPath}`)
}

main()
