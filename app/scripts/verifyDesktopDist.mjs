// Pre-packaging check for the desktop shell: the Electron package serves
// app/dist as-is, so every file the shell and the app loader fetch must already
// be there before electron-builder runs. Runs without Electron or a display.

import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const appDir = path.resolve(scriptDir, '..')
const distDir = path.join(appDir, 'dist')

const requiredFiles = [
  'index.html',
  'occ/occt.js',
  'occ/occt.wasm',
  'wasm/sketch_solver.js',
  'wasm/sketch_solver_bg.wasm',
  'wasm/mate_solver.js',
  'wasm/mate_solver_bg.wasm',
  'wasm/doc_wasm.js',
  'wasm/doc_wasm_bg.wasm',
  'env.hdr',
  'third_party/electron/README.md',
  'third_party/electron/LICENSE-electron.txt',
  'third_party/electron/LICENSE-chromium.txt',
  'third_party/electron/LICENSE-node.txt',
  'third_party/electron/LICENSE-esbuild.txt',
]

const errors = []

function requirePath(relative, wantDirectory = false) {
  const full = path.join(distDir, relative)
  if (!existsSync(full)) {
    errors.push(`missing: dist/${relative}`)
    return
  }
  const info = statSync(full)
  if (wantDirectory && !info.isDirectory()) errors.push(`not a directory: dist/${relative}`)
  if (!wantDirectory && !info.isFile()) errors.push(`not a file: dist/${relative}`)
}

for (const relative of requiredFiles) requirePath(relative)
requirePath('third_party', true)
requirePath('third_party/opencascade/source', true)

const indexPath = path.join(distDir, 'index.html')
if (existsSync(indexPath)) {
  const html = readFileSync(indexPath, 'utf8')
  const refs = [...html.matchAll(/\b(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)]
    .map(match => match[1] ?? match[2] ?? '')
  for (const raw of refs) {
    if (raw === '' || raw.startsWith('#') || raw.startsWith('//')) continue
    if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) continue
    const clean = raw.split(/[?#]/, 1)[0]
    const relative = clean.startsWith('/') ? clean.slice(1) : clean
    const target = path.resolve(distDir, relative)
    const inside = target === distDir || target.startsWith(`${distDir}${path.sep}`)
    if (!inside) {
      errors.push(`index.html reference escapes dist: ${raw}`)
      continue
    }
    if (!existsSync(target) || !statSync(target).isFile()) {
      errors.push(`index.html reference does not resolve to a file: ${raw} (dist/${relative})`)
    }
  }
}

if (errors.length > 0) {
  console.error('desktop:verify failed:')
  for (const error of errors) console.error(`  ${error}`)
  process.exitCode = 1
} else {
  console.log('desktop:verify: dist layout is complete for the desktop shell')
}
