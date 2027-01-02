// Bundles the Electron main process into one CommonJS file. The renderer is
// the ordinary Vite build in dist/; this bundle only covers the shell and its
// dist server, so electron remains external and everything else is inlined.
//
// dist-electron/package.json marks the folder as CommonJS because app/ is
// `"type": "module"`: without it Electron loads main.js as ESM and the CJS
// bundle fails on require().

import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outDir = path.join(appDir, 'dist-electron')

await build({
  absWorkingDir: appDir,
  entryPoints: ['electron/main.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: 'dist-electron/main.js',
  external: ['electron'],
  logLevel: 'info',
})

mkdirSync(outDir, { recursive: true })
writeFileSync(path.join(outDir, 'package.json'), '{\n  "type": "commonjs"\n}\n')
console.log('Built dist-electron/main.js')
