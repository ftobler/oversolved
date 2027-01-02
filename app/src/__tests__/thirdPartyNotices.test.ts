import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// The compliance gate for what ships beside the app.
//
// Serving the built site distributes every bundled dependency to every visitor,
// and most of those licenses require their text to travel with the copy. That
// makes the notices a build output rather than documentation: they can go stale
// without anything failing to compile, and nobody notices until someone asks.
// So the suite treats them like any other derived artifact and fails when they
// drift from what is actually installed and actually deployed.

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const noticesDir = path.join(appDir, 'public', 'third_party')

function readNotices(...segments: string[]) {
  return readFileSync(path.join(noticesDir, ...segments), 'utf8')
}

function packageJson() {
  return JSON.parse(readFileSync(path.join(appDir, 'package.json'), 'utf8'))
}

function occPin(): {
  tag: string
  build_commit: string
  occt: { version: string; commit: string }
  artifacts: Record<string, string>
} {
  return JSON.parse(readFileSync(path.join(appDir, 'occ.pin.json'), 'utf8'))
}

describe('third-party notices', () => {
  // The whole point of generating the bundle: a dependency added without
  // regenerating would otherwise reach a deployment with no license at all.
  it('are current with the installed dependency graph', () => {
    expect(() => {
      execFileSync('node', ['scripts/generateThirdPartyNotices.mjs', '--check'], {
        cwd: appDir,
        stdio: 'pipe',
      })
    }).not.toThrow()
  })

  it('cover every declared production dependency', () => {
    const bundle = readNotices('npm', 'LICENSES.txt')
    for (const name of Object.keys(packageJson().dependencies)) {
      expect(bundle, `${name} is missing from the notices`).toContain(`\n${name}@`)
    }
  })

  // Fontsource declares these OFL-1.1, but Google publishes Material Icons
  // under Apache-2.0; the notices must carry the upstream terms.
  it('credit Material Icons under Apache-2.0, not the repackager\'s label', () => {
    const bundle = readNotices('npm', 'LICENSES.txt')
    for (const name of ['@fontsource/material-icons', '@fontsource/material-icons-outlined']) {
      const entry = bundle.split(`\n${name}@`)[1].split('\n=')[0]
      expect(entry, name).toMatch(/^[^\n]*\nLicense: Apache-2\.0\n/)
    }
  })

  it('publish the licenses the notices point at', () => {
    for (const file of [
      'README.md',
      'npm/LICENSES.txt',
      'opencascade/README.md',
      'opencascade/LICENSE-LGPL-2.1.txt',
      'opencascade/OCCT-EXCEPTION.txt',
    ]) {
      expect(existsSync(path.join(noticesDir, file)), `${file} is missing`).toBe(true)
    }
  })

  it('reproduce the LGPL and the Open CASCADE exception in full', () => {
    expect(readNotices('opencascade', 'LICENSE-LGPL-2.1.txt'))
      .toContain('GNU LESSER GENERAL PUBLIC LICENSE')
    expect(readNotices('opencascade', 'OCCT-EXCEPTION.txt'))
      .toContain('Open CASCADE exception (version 1.0)')
  })

  // The exception grants its permission on the condition that a work using OCCT
  // says prominently that it does. The sentence is therefore a term, not a
  // courtesy, and deleting it as boilerplate would break the grant.
  it('give the prominent notice the Open CASCADE exception requires', () => {
    const notice = 'makes use of and is based on facilities provided by the Open\nCASCADE Technology software'
    expect(readNotices('README.md')).toContain(notice)
    expect(readNotices('opencascade', 'README.md')).toContain(notice)
  })

  // A repin changes which OCCT binary is distributed, and therefore which
  // corresponding source the notices must offer. The pin file is the single
  // source of truth; occ:install downloads exactly what it names.
  it('document the OpenCascade release that occ.pin.json pins', () => {
    const pin = occPin()
    expect(packageJson().scripts['occ:install']).toContain('scripts/occProvision.mjs install')
    const doc = readNotices('opencascade', 'README.md')
    expect(doc, 'the release tag').toContain(pin.tag)
    expect(doc, 'the OCCT version').toContain(`V${pin.occt.version}`)
    expect(doc, 'the OCCT commit').toContain(pin.occt.commit)
    expect(doc, 'the build commit').toContain(pin.build_commit)
  })

  // The pin decides which files provisioning verifies and deploys, so the
  // notices have to name the same ones. A renamed or added artifact would
  // otherwise ship undeclared.
  it('name every OpenCascade artifact that occ:provision deploys', () => {
    const artifacts = Object.keys(occPin().artifacts)
    const doc = readNotices('opencascade', 'README.md')
    expect(artifacts.length).toBeGreaterThan(0)
    for (const artifact of artifacts) {
      expect(doc, `${artifact} is deployed but not documented`).toContain(artifact)
    }
  })

  // Relative links are how the notices point at the license texts. A broken one
  // is a notice that does not actually publish the terms it claims to.
  it('link only to files that are published', () => {
    const doc = readNotices('README.md')
    const links = [...doc.matchAll(/\]\(([^)]+)\)/g)].map(match => match[1])
    const relative = links.filter(href => !/^[a-z]+:/i.test(href) && !href.startsWith('#'))

    expect(relative.length).toBeGreaterThan(0)
    for (const href of relative) {
      const target = path.resolve(noticesDir, href)
      expect(existsSync(target), `${href} does not resolve to a published file`).toBe(true)
    }
  })

  // The solver crates are linked into public/wasm/*.wasm and served with the
  // app, so they are distributed as surely as any npm package. cargo is not
  // installed everywhere the frontend suite runs, so the regeneration check
  // skips where it cannot run, the same way the OCC.js tests do.
  describe('rust crates', () => {
    const hasCargo = (() => {
      try {
        execFileSync('cargo', ['--version'], { stdio: 'pipe' })
        return true
      } catch {
        return false
      }
    })()

    it('are published with the app', () => {
      const bundle = readNotices('cargo', 'LICENSES.txt')
      for (const crate of ['nalgebra', 'serde', 'wasm-bindgen']) {
        expect(bundle, `${crate} is missing from the rust notices`).toContain(`\n${crate}@`)
      }
    })

    it('do not list the workspace\'s own crates as third-party', () => {
      const bundle = readNotices('cargo', 'LICENSES.txt')
      for (const own of [
        'solver-core@', 'geom-core@', 'sheet-core@', 'sketch-solver@', 'mate-solver@',
        'doc-core@', 'drawing-core@', 'doc-wasm@',
      ]) {
        expect(bundle, `${own} is Oversolved's own code`).not.toContain(`\n${own}`)
      }
    })

    // ts-rs and schemars are doc-core dev-dependencies: they generate types at
    // build time and never enter a shipped binary.
    it('do not list build-time-only generators', () => {
      const bundle = readNotices('cargo', 'LICENSES.txt')
      for (const crate of ['ts-rs@', 'schemars@']) {
        expect(bundle, `${crate} never enters the wasm`).not.toContain(`\n${crate}`)
      }
    })

    it.skipIf(!hasCargo)('are current with the wasm dependency graph', () => {
      expect(() => {
        execFileSync('node', ['scripts/generateRustNotices.mjs', '--check'], {
          cwd: appDir,
          stdio: 'pipe',
        })
      }).not.toThrow()
    })
  })

  // Packages that ship no license text of their own are pointed at a canonical
  // copy instead. The pointer is only worth anything if the copy is there.
  it('publish every canonical license text the bundles fall back to', () => {
    const referenced = new Set<string>()
    for (const bundle of ['npm', 'cargo']) {
      const text = readNotices(bundle, 'LICENSES.txt')
      for (const match of text.matchAll(/\.\.\/spdx\/([^\s,.]+\.txt)/g)) referenced.add(match[1])
    }
    for (const file of referenced) {
      expect(existsSync(path.join(noticesDir, 'spdx', file)), `spdx/${file} is missing`).toBe(true)
    }
  })

  // The desktop shell's Electron runtime and bundled esbuild have no generated
  // notice bundle because they are devDependencies, but the desktop packages
  // distribute them. The hand-written notice covers the runtime, and the
  // table must point at it.
  describe('Electron desktop shell', () => {
    const lock = JSON.parse(readFileSync(path.join(appDir, 'package-lock.json'), 'utf8')) as {
      packages: Record<string, { version?: string }>
    }

    it('publishes the hand-written notices and links them from the index', () => {
      for (const file of [
        'electron/README.md',
        'electron/LICENSE-electron.txt',
        'electron/LICENSE-chromium.txt',
        'electron/LICENSE-node.txt',
        'electron/LICENSE-esbuild.txt',
      ]) {
        expect(existsSync(path.join(noticesDir, file)), `${file} is missing`).toBe(true)
      }
      const index = readNotices('README.md')
      const row = index.split('\n').find(line => line.includes('](electron/)'))
      expect(row, 'the third-party index has no row linking electron/').toBeTruthy()
      for (const file of ['LICENSE-electron.txt', 'LICENSE-chromium.txt', 'LICENSE-node.txt', 'LICENSE-esbuild.txt']) {
        expect(row, `${file} is not linked from the electron row`).toContain(`](electron/${file})`)
      }
    })

    it('names the locked Electron and esbuild versions', () => {
      const doc = readNotices('electron', 'README.md')
      expect(doc).toContain(`| ${lock.packages['node_modules/electron'].version} |`)
      expect(doc).toContain(`| ${lock.packages['node_modules/esbuild'].version} |`)
      expect(doc).toContain('releases.electronjs.org/releases.json')
      const chromium = doc.split('\n').find(line => line.startsWith('| Chromium |'))
      const node = doc.split('\n').find(line => line.startsWith('| Node.js |'))
      expect(chromium, 'the Chromium inventory row is missing').toMatch(/^\| Chromium \| \d+\.\d+\.\d+\.\d+ \|/)
      expect(node, 'the Node.js inventory row is missing').toMatch(/^\| Node\.js \| \d+\.\d+\.\d+ \|/)
      expect(readNotices('electron', 'LICENSE-electron.txt')).toContain('Permission is hereby granted')
      expect(readNotices('electron', 'LICENSE-chromium.txt')).toContain('Redistribution and use in source and binary forms')
      expect(readNotices('electron', 'LICENSE-node.txt')).toContain('Node.js is licensed for use as follows')
      expect(readNotices('electron', 'LICENSE-esbuild.txt')).toContain('MIT License')
    })
  })

  // The toolchain credits cover what neither package manager can see: code the
  // compiler linked in that was never a declared dependency of anything.
  it('credit the compiler runtime linked into the WebAssembly', () => {
    const doc = readNotices('toolchain', 'README.md')
    for (const component of ['Rust standard library', 'Emscripten', 'libc++']) {
      expect(doc, `${component} is shipped but not credited`).toContain(component)
    }
    for (const file of [
      'toolchain/LICENSE-rust-MIT.txt',
      'toolchain/LICENSE-rust-Apache-2.0.txt',
      'toolchain/LICENSE-emscripten.txt',
      'toolchain/LICENSE-libcxx-Apache-2.0-with-LLVM-exception.txt',
    ]) {
      expect(existsSync(path.join(noticesDir, file)), `${file} is missing`).toBe(true)
    }
  })

  // The corresponding source is served from the deployed site itself, at
  // relative links beside the binary. The archives are too large for the
  // repository, so the deploy fetches them against fetchOccSource.mjs's pins;
  // these two checks keep the notice, the pins and the deploy agreeing on that.
  describe('OpenCascade corresponding source', () => {
    const fetchScript = readFileSync(path.join(appDir, 'scripts', 'fetchOccSource.mjs'), 'utf8')
    const pinned = [...fetchScript.matchAll(/name: '([^']+)',[\s\S]*?sha256: '([0-9a-f]{64})'/g)]
      .map(match => ({ name: match[1], sha256: match[2] }))

    it('links every pinned archive beside the binary, with its digest', () => {
      const doc = readNotices('opencascade', 'README.md')
      expect(pinned.length, 'no pinned archives parsed from fetchOccSource.mjs').toBe(2)
      for (const { name, sha256 } of pinned) {
        expect(doc, `${name} is not linked`).toContain(`](source/${name})`)
        expect(doc, `${name}'s pinned digest is not listed`).toContain(sha256)
      }
    })

    // Serving the app distributes the library, so a deploy without the source
    // beside it would promise links that 404.
    it('is shipped by every deployment workflow', () => {
      const workflowDir = path.join(appDir, '..', '.github', 'workflows')
      const deploying = readdirSync(workflowDir).filter(name =>
        /deploy/i.test(readFileSync(path.join(workflowDir, name), 'utf8')))
      expect(deploying.length, 'expected the Pages deploy workflow').toBeGreaterThan(0)
      for (const name of deploying) {
        const text = readFileSync(path.join(workflowDir, name), 'utf8')
        expect(text, `${name} deploys without the OpenCascade source`)
          .toContain('fetchOccSource.mjs app/dist/third_party/opencascade/source')
      }
    })
  })

})
