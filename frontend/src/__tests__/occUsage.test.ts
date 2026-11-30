// The generated input for the OCCT build: occ.used.json lists the
// OCCT bindings the app touches, derived from occTypes.ts plus every `oc.` /
// `occ.` access in src/. The list must not drift from the code: the check test
// below fails when a new access is not in the file, and the fixture cases drive
// both directions plus the emscripten-runtime split without needing a real
// build. The release cases hold the list to the pinned release's bound.json, so
// a class the build does not bind fails here by name (a capability bump), not
// in a WASM suite.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const FRONTEND = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const SCRIPT = join(FRONTEND, 'scripts', 'occUsage.mjs')

interface Run {
  status: number
  stdout: string
  stderr: string
}

function run(args: string[], cwd = FRONTEND): Run {
  try {
    const stdout = execFileSync('node', [SCRIPT, ...args], { cwd, encoding: 'utf8' })
    return { status: 0, stdout, stderr: '' }
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string }
    return { status: err.status ?? -1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' }
  }
}

// A miniature source tree: occTypes.ts declaring the embind surface and one
// code file making accesses, the two inputs scanUsage reads.
function makeFixture(
  root: string,
  options: { declared?: string[]; code?: string } = {},
): { src: string; out: string } {
  const src = join(root, 'src')
  const occDir = join(src, 'kernel', 'occ')
  mkdirSync(occDir, { recursive: true })
  const declared = options.declared ?? []
  writeFileSync(
    join(occDir, 'occTypes.ts'),
    `export interface OccModule extends OccBaseModule {\n` +
      declared.map(name => `  ${name}: unknown\n`).join('') +
      `}\n`,
  )
  writeFileSync(join(src, 'app.ts'), options.code ?? '')
  return { src, out: join(root, 'occ.used.json') }
}

function readUsed(out: string): { symbols: string[]; runtime: string[] } {
  return JSON.parse(readFileSync(out, 'utf8'))
}

interface BoundFixture {
  classes?: Record<string, string[]>
  enums?: Record<string, string[]>
  skipped?: { member: string; reason: string }[]
}

// A pinned release in miniature: a pin and its install dir. `listed` puts
// bound.json in the pin's artifacts (a release that ships it); `installed`
// writes the file into the cache, so the two together cover old pins and
// broken installs.
function makeRelease(
  root: string,
  bound: BoundFixture,
  options: { listed?: boolean; installed?: boolean } = {},
): { pin: string; cacheDir: string } {
  const { listed = true, installed = true } = options
  const cacheDir = join(root, 'cache')
  mkdirSync(cacheDir, { recursive: true })
  const pin = join(root, 'occ.pin.json')
  const artifacts: Record<string, string> = { 'occt.js': '0'.repeat(64) }
  if (listed) artifacts['bound.json'] = '0'.repeat(64)
  writeFileSync(pin, JSON.stringify({ tag: 'occt-8.0.1-r9', occt: { version: '8.0.1' }, artifacts }))
  if (installed) {
    const classes = Object.fromEntries(Object.entries(bound.classes ?? {}).map(
      ([name, members]) => [name, { source: 'generated', members }]))
    writeFileSync(join(cacheDir, 'bound.json'), JSON.stringify({
      classes, enums: bound.enums ?? {}, skipped: bound.skipped ?? [], unbound_ranked: [],
    }))
  }
  return { pin, cacheDir }
}

function releaseArgs(release: { pin: string; cacheDir: string }): string[] {
  return ['--pin', release.pin, '--cache-dir', release.cacheDir]
}

describe('occUsage', () => {
  let workDir: string

  beforeAll(() => {
    workDir = mkdtempSync(join(tmpdir(), 'occUsage-'))
  })

  afterAll(() => {
    rmSync(workDir, { recursive: true, force: true })
  })

  it('the committed occ.used.json is current with the real tree', () => {
    const result = run(['--check'])
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
  })

  // The real-tree `--check` above already holds the list to the pinned release
  // once it ships bound.json; this case says so by name, and skips by name
  // while the pin is older.
  const pin = JSON.parse(readFileSync(join(FRONTEND, 'occ.pin.json'), 'utf8')) as { tag: string; artifacts: Record<string, string> }
  const realCacheDir = join(FRONTEND, 'node_modules', '.occt', pin.tag)
  const realBoundInstalled = existsSync(join(realCacheDir, 'bound.json'))
  it.skipIf(!('bound.json' in pin.artifacts) || !realBoundInstalled)(
    'the kernel uses only what the pinned release binds (skipped while the pin predates bound.json)',
    () => {
      const result = run(['--check'])
      expect(result.stderr).toBe('')
      expect(result.stdout).not.toContain('predates bound.json')
      expect(result.status).toBe(0)
    },
  )

  it('the committed list covers the bindings the kernel builds on', () => {
    const used = readUsed(join(FRONTEND, 'occ.used.json'))
    for (const symbol of ['BRepPrimAPI_MakeBox', 'TopoDS', 'BRepGProp', 'gp_Pnt']) {
      expect(used.symbols).toContain(symbol)
    }
    // Emscripten members are recorded apart from OCCT bindings: they come from
    // build flags, not from the binding generator.
    expect(used.runtime).toContain('FS')
    expect(used.symbols).not.toContain('FS')
  })

  it('fails when code accesses a binding missing from the list', () => {
    const { src, out } = makeFixture(join(workDir, 'missing'), {
      declared: ['gp_Pnt_3'],
      code: 'const a = new oc.gp_Pnt_3(0, 0, 0)\n',
    })
    expect(run(['generate', '--src', src, '--out', out]).status).toBe(0)

    // The new access arrives after the list was generated: exactly the drift a
    // slim build would ship as a missing binding.
    writeFileSync(join(src, 'app.ts'), 'const a = new oc.gp_Pnt_3(0, 0, 0)\nconst b = new oc.BRepPrimAPI_MakeBox_1(1, 1, 1)\n')
    const result = run(['check', '--src', src, '--out', out])
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('used but missing from occ.used.json: BRepPrimAPI_MakeBox')
    expect(result.stderr).toContain('app.ts')
    expect(result.stderr).toContain('npm run occ:usage')
  })

  it('fails when the list keeps a binding nothing uses any more', () => {
    const { src, out } = makeFixture(join(workDir, 'stale'), {
      code: 'const a = new oc.gp_Pnt_3(0, 0, 0)\n',
    })
    expect(run(['generate', '--src', src, '--out', out]).status).toBe(0)

    writeFileSync(join(src, 'app.ts'), '')
    const result = run(['check', '--src', src, '--out', out])
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('listed but no longer used: gp_Pnt')
  })

  it('overload suffixes collapse to one binding and declared members are kept', () => {
    const { src, out } = makeFixture(join(workDir, 'collapse'), {
      declared: ['BRep_Tool', 'gp_Ax2_3'],
      code: [
        'oc.BRepPrimAPI_MakeBox_1(1, 1, 1)',
        'oc.BRepPrimAPI_MakeBox_2(p, 1, 1, 1)',
        // gp_Dir_5 is the (x, y, z) overload the kernel uses: this file is in
        // the scanned tree, and the release check holds overload spellings
        // exactly (OCCT 8's gp_Dir_4 takes a gp_XYZ, which the build skips).
        'oc.gp_Dir_5(0, 0, 1)',
        '',
      ].join('\n'),
    })
    expect(run(['generate', '--src', src, '--out', out]).status).toBe(0)
    const used = readUsed(out)
    // The declared surface is kept even without a current call site, so a slim
    // build keeps the bindings occTypes.ts promises the kernel.
    expect(used.symbols).toEqual(['BRepPrimAPI_MakeBox', 'BRep_Tool', 'gp_Ax2', 'gp_Dir'])
  })

  it('records emscripten members in the runtime list, not as bindings', () => {
    const { src, out } = makeFixture(join(workDir, 'runtime'), {
      code: 'occ.FS.readFile("/a")\noc.getExceptionMessage(e)\noc.decrementExceptionRefcount(e)\n',
    })
    expect(run(['generate', '--src', src, '--out', out]).status).toBe(0)
    const used = readUsed(out)
    expect(used.symbols).toEqual([])
    expect(used.runtime).toEqual(['FS', 'decrementExceptionRefcount', 'getExceptionMessage'])
  })

  it('ignores lowercase properties and text in prose', () => {
    const { src, out } = makeFixture(join(workDir, 'prose'), {
      code: [
        '// occ.pin.json stays prose, occ.load is the memoized loader',
        "const name = 'occ.pin.json'",
        'occ.load()',
        'occ.pin.version',
        '',
      ].join('\n'),
    })
    expect(run(['generate', '--src', src, '--out', out]).status).toBe(0)
    const used = readUsed(out)
    expect(used.symbols).toEqual([])
    expect(used.runtime).toEqual([])
  })

  it('regeneration is byte-stable', () => {
    const { src, out } = makeFixture(join(workDir, 'stable'), {
      declared: ['gp_Pnt_3'],
      code: 'oc.TopExp_Explorer_2(x, e, e)\noc.gp_Vec_4(1, 2, 3)\n',
    })
    expect(run(['generate', '--src', src, '--out', out]).status).toBe(0)
    const first = readFileSync(out, 'utf8')
    expect(run(['generate', '--src', src, '--out', out]).status).toBe(0)
    expect(readFileSync(out, 'utf8')).toBe(first)
  })

  describe('against the pinned release bound.json', () => {
    // One fixture tree for every release case: a constructor overload, a
    // namespace, an enum and a runtime member, the four spellings check maps.
    // `unbound` are constructed through a spelled-out receiver, because this
    // file is itself in the scanned tree and must not list classes nothing binds.
    const OC = 'oc'
    function usageTree(name: string, unbound: string[] = []): { src: string; out: string } {
      const tree = makeFixture(join(workDir, name), {
        declared: ['TopAbs_ShapeEnum'],
        code: 'new oc.gp_Pnt_3(0, 0, 0)\noc.TopoDS.Face_1(s)\nocc.FS.readFile("/a")\n'
          + unbound.map(cls => `new ${OC}.${cls}(x)\n`).join(''),
      })
      expect(run(['generate', '--src', tree.src, '--out', tree.out]).status).toBe(0)
      return tree
    }
    const covering: BoundFixture = {
      classes: { gp_Pnt: ['Distance'], gp_Pnt_3: [], TopoDS: ['Face_1'] },
      enums: { TopAbs_ShapeEnum: ['TopAbs_FACE'] },
    }

    it('passes when every used symbol is bound, with overload classes and enums mapped', () => {
      const tree = usageTree('bound-ok')
      const release = makeRelease(join(workDir, 'bound-ok-release'), covering)
      const result = run(['check', '--src', tree.src, '--out', tree.out, ...releaseArgs(release)])
      expect(result.stderr).toBe('')
      expect(result.status).toBe(0)
    })

    it('fails naming the unbound class, the pinned tag and the bump to make', () => {
      const tree = usageTree('bound-missing', ['HLRBRep_HLRToShape'])
      const release = makeRelease(join(workDir, 'bound-missing-release'), covering)
      const result = run(['check', '--src', tree.src, '--out', tree.out, ...releaseArgs(release)])
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain('pinned release occt-8.0.1-r9 does not bind')
      expect(result.stderr).toContain('  - HLRBRep_HLRToShape')
      expect(result.stderr).toContain('bindings/classes.txt')
      // The runtime member is never looked up in the release.
      expect(result.stderr).not.toContain('FS')
    })

    // The likeliest gap a bump hits: the class binds, one constructor overload
    // is skipped for an unbound handle. Its stripped name is bound, so only the
    // exact spelling catches it (r3 binds gp_Ax2_1, _2 and _4, not _3).
    it('fails on a skipped constructor overload of a bound class, with the build skip reason', () => {
      const tree = usageTree('bound-skipped', ['HLRBRep_PolyAlgo_2'])
      const release = makeRelease(join(workDir, 'bound-skipped-release'), {
        classes: { ...covering.classes, HLRBRep_PolyAlgo: ['Update'], HLRBRep_PolyAlgo_1: [] },
        enums: covering.enums,
        skipped: [{ member: 'HLRBRep_PolyAlgo_2', reason: 'unbound Handle_HLRAlgo_PolyAlgo' }],
      })
      const result = run(['check', '--src', tree.src, '--out', tree.out, ...releaseArgs(release)])
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain('HLRBRep_PolyAlgo_2 (the build skipped HLRBRep_PolyAlgo_2: unbound Handle_HLRAlgo_PolyAlgo)')
    })

    it('a bound overload spelling passes, and an unlisted one fails without a reason', () => {
      const ok = usageTree('bound-overload-ok', ['HLRBRep_PolyAlgo_1'])
      const release = makeRelease(join(workDir, 'bound-overload-release'), {
        classes: { ...covering.classes, HLRBRep_PolyAlgo: [], HLRBRep_PolyAlgo_1: [] },
        enums: covering.enums,
      })
      expect(run(['check', '--src', ok.src, '--out', ok.out, ...releaseArgs(release)]).status).toBe(0)
      const bad = usageTree('bound-overload-bad', ['HLRBRep_PolyAlgo_3'])
      const result = run(['check', '--src', bad.src, '--out', bad.out, ...releaseArgs(release)])
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain('  - HLRBRep_PolyAlgo_3\n')
    })

    it('a pin older than bound.json prints a notice and does not fail', () => {
      const tree = usageTree('bound-absent', ['HLRBRep_HLRToShape'])
      const release = makeRelease(join(workDir, 'bound-absent-release'), covering, { listed: false })
      const result = run(['check', '--src', tree.src, '--out', tree.out, ...releaseArgs(release)])
      expect(result.status).toBe(0)
      expect(result.stdout).toContain('predates bound.json')
    })

    it('a pin listing bound.json whose install lacks it fails as a broken install', () => {
      const tree = usageTree('bound-broken')
      const release = makeRelease(join(workDir, 'bound-broken-release'), covering, { installed: false })
      const result = run(['check', '--src', tree.src, '--out', tree.out, ...releaseArgs(release)])
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain('is missing although occt-8.0.1-r9 lists it')
      expect(result.stderr).toContain('npm run occ:install')
    })

    it('a fixture tree without --pin is not held to the real release', () => {
      const tree = usageTree('bound-nopin', ['NoSuch_Class'])
      const result = run(['check', '--src', tree.src, '--out', tree.out])
      expect(result.status).toBe(0)
    })

    it('diff lists used-not-bound and listed-not-released', () => {
      const tree = usageTree('bound-diff', ['HLRBRep_HLRToShape'])
      const release = makeRelease(join(workDir, 'bound-diff-release'), covering)
      const classes = join(workDir, 'bound-diff-classes.txt')
      writeFileSync(classes, '# the build list\ngp_Pnt\nTopoDS\nTopAbs_ShapeEnum\nHLRBRep_Algo  # wanted for drawings\n')
      const result = run(['diff', '--src', tree.src, '--out', tree.out, '--classes', classes, ...releaseArgs(release)])
      expect(result.status).toBe(0)
      expect(result.stdout).toMatch(/not bound by occt-8\.0\.1-r9:\n {2}- HLRBRep_HLRToShape\n/)
      expect(result.stdout).toMatch(/not released or not repinned\):\n {2}- HLRBRep_Algo\n?$/)
    })

    it('diff without a build repo checkout says how to get one', () => {
      const tree = usageTree('bound-diff-norepo')
      const release = makeRelease(join(workDir, 'bound-diff-norepo-release'), covering)
      const result = run(['diff', '--src', tree.src, '--out', tree.out, '--classes', join(workDir, 'nowhere.txt'),
        ...releaseArgs(release)])
      expect(result.status).toBe(0)
      expect(result.stdout).toContain('just occt-repo')
    })
  })

  it('symbols prints the build allowlist, one per line', () => {
    const { src, out } = makeFixture(join(workDir, 'symbols'), {
      declared: ['BRep_Tool'],
      code: 'oc.gp_Pnt_3(0, 0, 0)\nocc.FS.readFile("/a")\n',
    })
    expect(run(['generate', '--src', src, '--out', out]).status).toBe(0)
    const result = run(['symbols', '--src', src, '--out', out])
    expect(result.status).toBe(0)
    expect(result.stdout.trim().split('\n')).toEqual(['BRep_Tool', 'gp_Pnt'])
  })
})
