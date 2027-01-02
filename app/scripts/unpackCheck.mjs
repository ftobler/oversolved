// Walks real installers produced by electron-builder and checks the packaged
// payload: the LGPL corresponding source beside OCCT, its pinned digests, the
// OCCT runtime files, and the hand-written Electron notice. It extracts each
// installer with the host tool (AppImage, dpkg-deb, 7-Zip) and searches the
// unpacked tree for app.asar.unpacked/dist rather than assuming one path.
//
// The portable Windows executable is only checked for existence and a
// non-trivial size. It is not LGPL-verified here; the NSIS installer is.

import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const appDir = path.resolve(scriptDir, '..')
const repoDir = path.resolve(appDir, '..')
const releaseDir = path.join(appDir, 'release')
const tmpRoot = path.join(repoDir, 'tmp')

const errors = []
const notes = []

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    createReadStream(file)
      .on('data', chunk => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject)
  })
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed (${result.status}):\n${result.stderr || result.stdout}`)
  }
}

function find7z() {
  const candidates = [
    process.env.SEVEN_ZIP,
    '7z',
    '7za',
    'C:\\Program Files\\7-Zip\\7z.exe',
    'C:\\Program Files (x86)\\7-Zip\\7z.exe',
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (path.isAbsolute(candidate) && !existsSync(candidate)) continue
    const probe = spawnSync(candidate, ['i'], { encoding: 'utf8' })
    if (!probe.error && probe.status === 0) return candidate
  }
  throw new Error('7-Zip (7z) is required to unpack the Windows installer')
}

function extractInstaller(file, workDir) {
  if (file.endsWith('.AppImage')) {
    chmodSync(file, 0o755)
    run(file, ['--appimage-extract'], { cwd: workDir })
    return
  }
  if (file.endsWith('.deb')) {
    const out = path.join(workDir, 'deb')
    mkdirSync(out, { recursive: true })
    run('dpkg-deb', ['-x', file, out])
    return
  }
  if (file.endsWith('.exe')) {
    const sevenZip = find7z()
    const out = path.join(workDir, 'nsis')
    mkdirSync(out, { recursive: true })
    run(sevenZip, ['x', `-o${out}`, '-y', file], { cwd: workDir })
    expandNested7z(out, sevenZip)
    return
  }
  throw new Error(`unknown installer type: ${path.basename(file)}`)
}

// electron-builder's NSIS executable commonly nests the app in an app-64.7z;
// unpack any archive found in the tree so the search is not tied to the
// installer layout.
function expandNested7z(root, sevenZip) {
  const processed = new Set()
  const queue = [root]
  while (queue.length > 0) {
    const dir = queue.shift()
    if (!existsSync(dir) || !statSync(dir).isDirectory()) continue
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        queue.push(full)
        continue
      }
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.7z')) continue
      if (processed.has(full)) continue
      processed.add(full)
      const out = `${full.slice(0, -3)}-extracted`
      mkdirSync(out, { recursive: true })
      run(sevenZip, ['x', `-o${out}`, '-y', full], { cwd: dir })
      queue.push(out)
    }
  }
}

function findDistRoots(root) {
  const roots = []
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const full = path.join(dir, entry.name)
      if (entry.name === 'app.asar.unpacked') {
        const dist = path.join(full, 'dist')
        if (existsSync(dist) && statSync(dist).isDirectory()) roots.push(dist)
        continue
      }
      walk(full)
    }
  }
  walk(root)
  return roots
}

function parseFetchSources() {
  const script = readFileSync(path.join(appDir, 'scripts', 'fetchOccSource.mjs'), 'utf8')
  return [...script.matchAll(/name:\s*'([^']+)',[\s\S]*?sha256:\s*'([0-9a-f]{64})'/g)]
    .map(match => ({ name: match[1], sha256: match[2] }))
}

function requireFile(file, label) {
  if (!existsSync(file) || !statSync(file).isFile()) {
    errors.push(`${label}: missing ${file}`)
    return false
  }
  return true
}

async function verifyDist(distDir, label) {
  const sourcePins = parseFetchSources()
  const pin = JSON.parse(readFileSync(path.join(appDir, 'occ.pin.json'), 'utf8'))
  if (sourcePins.length !== 2) {
    errors.push(`${label}: expected two OCCT source pins from fetchOccSource.mjs, found ${sourcePins.length}`)
  }
  for (const artifact of ['LICENSE_LGPL_21.txt', 'OCCT_LGPL_EXCEPTION.txt', 'bound.json']) {
    requireFile(path.join(distDir, 'occ', artifact), label)
  }
  const occtWasm = path.join(distDir, 'occ', 'occt.wasm')
  if (requireFile(occtWasm, label)) {
    const digest = await sha256File(occtWasm)
    if (digest !== pin.artifacts['occt.wasm']) {
      errors.push(`${label}: occ/occt.wasm sha256 ${digest} does not match occ.pin.json ${pin.artifacts['occt.wasm']}`)
    }
  }

  const sourceDir = path.join(distDir, 'third_party', 'opencascade', 'source')
  const sumsFile = path.join(sourceDir, 'SHA256SUMS')
  requireFile(sumsFile, label)
  let sumsLines = new Map()
  if (existsSync(sumsFile)) {
    for (const line of readFileSync(sumsFile, 'utf8').split('\n')) {
      const match = /^([0-9a-f]{64})\s+\*?(.+?)\s*$/i.exec(line)
      if (match) sumsLines.set(match[2], match[1].toLowerCase())
    }
  }
  for (const source of sourcePins) {
    const archive = path.join(sourceDir, source.name)
    if (!requireFile(archive, label)) continue
    const digest = await sha256File(archive)
    if (digest !== source.sha256) {
      errors.push(`${label}: ${source.name} sha256 ${digest} does not match fetchOccSource.mjs ${source.sha256}`)
    }
    const listed = sumsLines.get(source.name)
    if (listed !== source.sha256) {
      errors.push(`${label}: SHA256SUMS does not carry the pinned digest for ${source.name}`)
    }
  }

  const electronNotice = path.join(distDir, 'third_party', 'electron')
  for (const name of [
    'README.md',
    'LICENSE-electron.txt',
    'LICENSE-chromium.txt',
    'LICENSE-node.txt',
    'LICENSE-esbuild.txt',
  ]) {
    requireFile(path.join(electronNotice, name), label)
  }
}

async function main() {
  if (!existsSync(releaseDir)) {
    errors.push(`release directory does not exist: ${releaseDir}`)
    return
  }
  const entries = readdirSync(releaseDir)
    .filter(name => !name.endsWith('.blockmap') && name !== 'builder-debug.log' && name !== 'SHA256SUMS')
    .map(name => path.join(releaseDir, name))
    .filter(file => statSync(file).isFile())

  const expected = process.platform === 'linux'
    ? entries.filter(file => file.endsWith('.AppImage') || file.endsWith('.deb'))
    : process.platform === 'win32'
      ? entries.filter(file => file.toLowerCase().endsWith('.exe'))
      : []
  if (process.platform !== 'linux' && process.platform !== 'win32') {
    errors.push(`unsupported host platform for unpack check: ${process.platform}`)
    return
  }
  if (expected.length === 0) {
    errors.push(`no installers found in ${releaseDir} for ${process.platform}`)
    return
  }

  const portable = expected.filter(file => /portable/i.test(path.basename(file)))
  for (const file of portable) {
    const size = statSync(file).size
    if (size < 1024 * 1024) {
      errors.push(`portable executable is suspiciously small: ${path.basename(file)} (${size} bytes)`)
    }
    notes.push(`portable executable checked for existence and size only (not LGPL-verified): ${path.basename(file)}`)
  }

  const toExtract = process.platform === 'win32'
    ? expected.filter(file => !/portable/i.test(path.basename(file)))
    : expected
  if (process.platform === 'win32' && toExtract.length === 0) {
    errors.push('no NSIS installer found beside the portable executable')
  }

  mkdirSync(tmpRoot, { recursive: true })
  for (const file of toExtract) {
    const label = path.basename(file)
    const workDir = mkdtempSync(path.join(tmpRoot, 'desktop-unpack-'))
    try {
      extractInstaller(file, workDir)
      const distRoots = findDistRoots(workDir)
      if (distRoots.length === 0) {
        errors.push(`${label}: unpacked tree has no app.asar.unpacked/dist`)
        continue
      }
      for (const distRoot of distRoots) await verifyDist(distRoot, label)
      console.log(`${label}: checked ${distRoots.length} app.asar.unpacked/dist tree(s)`)
    } catch (error) {
      errors.push(`${label}: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      rmSync(workDir, { recursive: true, force: true })
    }
  }
}

await main()
for (const note of notes) console.log(`note: ${note}`)
if (errors.length > 0) {
  console.error('desktop:unpack-check failed:')
  for (const error of errors) console.error(`  ${error}`)
  process.exitCode = 1
} else {
  console.log('desktop:unpack-check: packaged dist payload verified')
}
