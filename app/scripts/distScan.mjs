// Post-build production gate: scan app/dist for the dev-only drive bridge.
// DRIVE_ENABLED must fold to false in a production build, so neither the
// window.__oversolved surface, the live bridge connection string scheme nor the
// auth-frame shape may appear in any published or packaged bundle.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const distDir = path.resolve(scriptDir, '..', 'dist')

const PATTERNS = [
  { name: '__oversolved', test: text => text.includes('__oversolved') },
  { name: 'oversolved-agent://', test: text => text.includes('oversolved-agent://') },
  {
    name: 'auth-frame shape',
    test: text => /["']?kind["']?\s*:\s*["']auth["']/.test(text),
  },
]

function listFiles(dir) {
  const out = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    const info = statSync(full)
    if (info.isDirectory()) out.push(...listFiles(full))
    else if (info.isFile()) out.push(full)
  }
  return out
}

if (!existsSync(distDir)) {
  console.error(`dist-scan: ${distDir} does not exist; run the production build first`)
  process.exitCode = 1
} else {
  const hits = []
  const files = listFiles(distDir)
  for (const file of files) {
    const text = readFileSync(file, 'utf8')
    for (const pattern of PATTERNS) {
      if (pattern.test(text)) {
        hits.push(`${path.relative(distDir, file)}: ${pattern.name}`)
      }
    }
  }
  if (hits.length > 0) {
    console.error('dist-scan: the production bundle still carries the dev-only drive bridge:')
    for (const hit of hits) console.error(`  ${hit}`)
    process.exitCode = 1
  } else {
    console.log(`dist-scan: clean (${files.length} files scanned)`)
  }
}
