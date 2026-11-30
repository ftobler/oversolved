/**
 * Derive the OCC bindings this app actually uses, as the input for the OCCT
 * build.
 *
 * The build (ftobler/oversolved-occt) binds only the classes its
 * `bindings/classes.txt` lists, and the kernel touches a few dozen. A hand-kept
 * list goes stale the first time someone calls a new class, so the list is
 * derived from the tree: the declared embind surface in
 * src/kernel/occ/occTypes.ts, plus every `oc.` / `occ.` access in src/ (tests
 * included: the gated Real suites run against the same artifact). The result
 * is written to frontend/occ.used.json and `--check` fails when the two drift.
 *
 * The pinned release ships bound.json (since the bound-manifest release): every
 * class and enum the module registers, plus the build's skipped members and
 * their reasons. `--check` also fails when occ.used.json names a symbol that
 * release does not bind, naming the symbol and the capability bump to make, so
 * a missing binding fails a unit test instead of a WASM suite. A pin older
 * than bound.json only prints a notice. occ/__tests__/occt8SurfaceReal.test.ts
 * still proves the binary itself.
 *
 * Usage:
 *   node scripts/occUsage.mjs               # write occ.used.json
 *   node scripts/occUsage.mjs --check       # fail when occ.used.json is stale or unbound
 *   node scripts/occUsage.mjs symbols       # one symbol per line (build allowlist)
 *   node scripts/occUsage.mjs diff --classes <classes.txt>   # a bump's state (`just occt-diff`)
 *
 * --src DIR and --out FILE retarget the scan and the file, --pin FILE and
 * --cache-dir DIR the release, so the tests can drive fixture trees the way
 * occProvision.mjs does.
 */

import { readdirSync, readFileSync, statSync, writeFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const FRONTEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// The receivers the tree uses for the OCC module. `occ` doubles as the
// memoized loader in loadOcc.ts, which is why properties below the OCC naming
// rule are dropped rather than trusted blindly.
const RECEIVER = String.raw`(?<![\w$.])(?:oc|occ|occModule)\.([A-Za-z_$][A-Za-z0-9_$]*)`

// Emscripten runtime members, not OCCT classes: they come from the build's
// EXPORTED_RUNTIME_METHODS link flag (oversolved-occt's justfile) and cannot be
// expressed as a binding. They still count as used, so they are recorded, in
// their own list; a member added here must be added to that flag too.
const RUNTIME_MEMBERS = ['FS', 'getExceptionMessage', 'decrementExceptionRefcount']

// A binding name is everything OCCT names: at least one uppercase letter.
// This is what keeps `occ.load` (the memoized loader's method) and stray
// `occ.pin` matches out; every OCCT class, enum and function qualifies.
function looksLikeOcctName(name) {
  return /[A-Z]/.test(name)
}

function stripSuffix(digits) {
  return digits.replace(/_\d+$/, '')
}

/**
 * The top-level members of the two module interfaces in occTypes.ts. They are
 * what the kernel declares it touches, so they belong in the list even when a
 * current code path does not reach every one of them.
 */
export function declaredSymbols(occTypesSource, { raw = false } = {}) {
  const out = new Set()
  let inModuleInterface = false
  for (const line of occTypesSource.split('\n')) {
    if (/^export interface Occ(?:Base)?Module\b.*\{$/.test(line)) {
      inModuleInterface = true
      continue
    }
    if (inModuleInterface && line === '}') {
      inModuleInterface = false
      continue
    }
    if (!inModuleInterface) continue
    const member = /^  ([A-Za-z_$][A-Za-z0-9_$]*):/.exec(line)
    if (member) out.add(raw ? member[1] : stripSuffix(member[1]))
  }
  return [...out]
}

/** Comment text must not count as an access; strings keep the naming filter honest. */
function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map(line => {
      const i = line.indexOf('//')
      if (i < 0) return line
      const before = line.slice(0, i)
      if (before.endsWith(':')) return line  // https:// and friends
      const quotes = (before.match(/(?<!\\)['"`]/g) ?? []).length
      if (quotes % 2 === 1) return line  // inside a string literal
      return before
    })
    .join('\n')
}

function sourceFiles(dir) {
  const out = []
  const walk = (current) => {
    for (const name of readdirSync(current)) {
      const full = path.join(current, name)
      if (statSync(full).isDirectory()) {
        walk(full)
        continue
      }
      if (/\.(ts|tsx)$/.test(name) && !name.endsWith('.d.ts')) out.push(full)
    }
  }
  walk(dir)
  return out
}

/**
 * The full used-binding picture for a source tree. Returns sorted, deduped
 * `symbols` (OCCT bindings, overload suffixes stripped) and `runtime`
 * (emscripten members), plus the file each symbol was seen in for the report.
 */
export function scanUsage(srcDir) {
  const symbols = new Set()
  const runtime = new Set()
  const seenIn = new Map()
  // The spellings with an overload suffix (`gp_Ax2_3`): a release can bind the
  // class and skip one constructor overload, so the release check needs these
  // exact names, not only the stripped ones occ.used.json records.
  const overloads = new Set()
  const accessPattern = new RegExp(RECEIVER, 'g')

  const record = (name, file) => {
    const stripped = stripSuffix(name)
    if (stripped !== name && looksLikeOcctName(stripped) && !RUNTIME_MEMBERS.includes(stripped)) overloads.add(name)
    if (!seenIn.has(stripped)) seenIn.set(stripped, new Set())
    seenIn.get(stripped).add(file)
    if (RUNTIME_MEMBERS.includes(stripped)) runtime.add(stripped)
    else if (looksLikeOcctName(stripped)) symbols.add(stripped)
  }

  for (const file of sourceFiles(srcDir)) {
    const rel = path.relative(srcDir, file).split(path.sep).join('/')
    const text = stripComments(readFileSync(file, 'utf8'))
    for (const match of text.matchAll(accessPattern)) record(match[1], rel)
  }

  const occTypes = path.join(srcDir, 'kernel', 'occ', 'occTypes.ts')
  if (existsSync(occTypes)) {
    for (const raw of declaredSymbols(readFileSync(occTypes, 'utf8'), { raw: true })) {
      const name = stripSuffix(raw)
      if (RUNTIME_MEMBERS.includes(name)) runtime.add(name)
      else {
        symbols.add(name)
        if (raw !== name) overloads.add(raw)
      }
    }
  }

  return {
    symbols: [...symbols].sort(),
    runtime: [...runtime].sort(),
    overloads: [...overloads].sort(),
    seenIn,
  }
}

/** The committed shape. Sorted lists, so regeneration is byte-stable. */
export function usageDocument(usage) {
  return JSON.stringify({
    _comment:
      'Generated by scripts/occUsage.mjs from src/kernel/occ/occTypes.ts and every oc./occ. access in src/; ' +
      'checked against the pinned release\'s bound.json by --check; a symbol it lacks is a capability bump in oversolved-occt bindings/classes.txt. Regenerate with npm run occ:usage. ' +
      'symbols: OCCT bindings, overload suffixes stripped. runtime: emscripten members from build flags (must stay in them).',
    symbols: usage.symbols,
    runtime: usage.runtime,
  }, null, 2) + '\n'
}

// ─── against the pinned release ───

const BOUND = 'bound.json'
const PIN_PATH = path.join(FRONTEND_DIR, 'occ.pin.json')

/**
 * Where the pinned release's bound.json is, or why there is none. A pin that
 * predates bound.json (r3 and older) is `absent`; a pin that lists it whose
 * install lacks the file is `missing`, a broken install that must not read as
 * an old pin.
 */
export function locateBound(pin, cacheDir) {
  if (!(BOUND in (pin.artifacts ?? {}))) return { state: 'absent' }
  // A cache directory that was never created (an unprovisioned checkout, e.g.
  // the OCC-free CI leg) is not a broken install and not an old pin: there is
  // simply no release to check against, so it prints a notice instead of failing.
  // A directory that exists but lacks bound.json is the broken-install case.
  if (!existsSync(cacheDir)) return { state: 'uninstalled' }
  const file = path.join(cacheDir, BOUND)
  if (!existsSync(file)) return { state: 'missing', file }
  return { state: 'present', file, bound: JSON.parse(readFileSync(file, 'utf8')) }
}

/** Every bound class and enum, overload suffixes stripped, as occ.used.json spells them. */
export function boundSymbols(bound) {
  return new Set([...Object.keys(bound.classes ?? {}), ...Object.keys(bound.enums ?? {})].map(stripSuffix))
}

/**
 * Why the build left a name out, when its own record says: a constructor
 * overload (`gp_Ax2_3`) skipped for an unbound type, or a class dropped for a
 * protected destructor. Without one the class is simply not in classes.txt.
 */
function skipReason(bound, name) {
  const hit = (bound.skipped ?? []).find(({ member }) => member === name)
  return hit ? `${name}: ${hit.reason}` : undefined
}

/**
 * The used names the pinned release does not bind, each with the action to
 * take. A class counts by its stripped name; an overload spelling (`gp_Ax2_3`)
 * must be registered exactly, since the build can bind a class and skip one of
 * its constructors. Runtime members come from link flags, not bindings, so
 * they are never looked up.
 */
export function missingUsage(used, bound) {
  const released = boundSymbols(bound)
  const exact = new Set([...Object.keys(bound.classes ?? {}), ...Object.keys(bound.enums ?? {})])
  return [
    ...used.symbols.filter(s => !released.has(s)),
    ...(used.overloads ?? []).filter(s => released.has(stripSuffix(s)) && !exact.has(s)),
  ]
}

/** missingUsage as the failure text `--check` prints, or [] when nothing is missing. */
export function unboundUsage(used, bound, tag) {
  const missing = missingUsage(used, bound)
  if (missing.length === 0) return []
  const lines = missing.map(s => {
    const reason = skipReason(bound, s)
    return reason ? `${s} (the build skipped ${reason})` : s
  })
  return [
    `occ.used.json needs OCCT symbols the pinned release ${tag} does not bind:`,
    ...lines.map(l => `  - ${l}`),
    'Add them to external/oversolved-occt/bindings/classes.txt and release a new r<n>',
    '(feature/knowledgebase.agent.md, "OCC artifact delivery", capability bump); `just occt-diff` shows the state.',
  ]
}

/** The class names classes.txt lists, comments and blank lines dropped (bindgen.py's read_list). */
export function listedClasses(classesText) {
  return classesText.split('\n').map(l => l.split('#', 1)[0].trim()).filter(Boolean)
}

/**
 * The state of a bump in flight: used but not bound, and listed in the build
 * repo's classes.txt but not yet in a pinned release (added, not released or
 * not repinned).
 */
export function capabilityDiff(used, bound, classesText) {
  const released = boundSymbols(bound)
  return {
    usedNotBound: missingUsage(used, bound),
    listedNotReleased: classesText === undefined
      ? undefined
      : listedClasses(classesText).filter(c => !released.has(c)),
  }
}

// A path flag given without its value parses as `true`; that is a usage error,
// not a path.
function pathFlag(flags, name, fallback) {
  const value = flags[name] ?? fallback
  if (typeof value !== 'string') {
    console.error(`--${name} needs a path`)
    process.exit(2)
  }
  return path.resolve(value)
}

function readPin(flags) {
  return JSON.parse(readFileSync(pathFlag(flags, 'pin', PIN_PATH), 'utf8'))
}

function cacheDirOf(flags, pin) {
  return pathFlag(flags, 'cache-dir', path.join(FRONTEND_DIR, 'node_modules', '.occt', pin.tag))
}

/** The release half of `check`: problems to fail on, or a notice that it could not run. */
function checkRelease(usage, flags) {
  const pin = readPin(flags)
  const located = locateBound(pin, cacheDirOf(flags, pin))
  if (located.state === 'absent') {
    return { notice: `occ.pin.json (${pin.tag}) predates ${BOUND}: the release check needs a pin of a release that ships it` }
  }
  if (located.state === 'uninstalled') {
    return { notice: `${BOUND} is not installed for ${pin.tag}: run npm run occ:install` }
  }
  if (located.state === 'missing') {
    return { problems: [`${located.file} is missing although ${pin.tag} lists it: run npm run occ:install`] }
  }
  return { problems: unboundUsage(usage, located.bound, pin.tag) }
}

function parseArgs(argv) {
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--check') {
      flags.check = true
      continue
    }
    if (argv[i].startsWith('--')) {
      const value = argv[i + 1]
      if (value !== undefined && !value.startsWith('--')) {
        flags[argv[i].slice(2)] = value
        i++
      } else {
        flags[argv[i].slice(2)] = true
      }
    }
  }
  return flags
}

function describeDrift(committed, usage) {
  const lines = []
  const missing = usage.symbols.filter(s => !committed.symbols.includes(s))
  const stale = committed.symbols.filter(s => !usage.symbols.includes(s))
  const runtimeDrift = [
    ...usage.runtime.filter(s => !committed.runtime.includes(s)),
    ...committed.runtime.filter(s => !usage.runtime.includes(s)),
  ]
  for (const s of missing) {
    const files = usage.seenIn.get(s)
    lines.push(`used but missing from occ.used.json: ${s}${files ? ` (${[...files].join(', ')})` : ''}`)
  }
  for (const s of stale) lines.push(`listed but no longer used: ${s}`)
  for (const s of runtimeDrift) lines.push(`runtime member classification changed: ${s}`)
  return lines
}

function main() {
  const argv = process.argv.slice(2)
  const flags = parseArgs(argv)
  // A positional word (generate|check|symbols) is the command; `--check` and
  // bare invocations both land on the two obvious readings.
  const positionals = argv.filter(
    (arg, i) => !arg.startsWith('--') && (i === 0 || !argv[i - 1].startsWith('--')),
  )
  const command = flags.check ? 'check' : (positionals[0] ?? 'generate')
  const srcDir = path.resolve(flags.src ?? path.join(FRONTEND_DIR, 'src'))
  const outPath = path.resolve(flags.out ?? path.join(FRONTEND_DIR, 'occ.used.json'))

  const usage = scanUsage(srcDir)
  if (command === 'symbols') {
    for (const symbol of usage.symbols) console.log(symbol)
    return
  }

  const fresh = usageDocument(usage)
  if (command === 'generate') {
    writeFileSync(outPath, fresh)
    console.log(`wrote ${path.relative(FRONTEND_DIR, outPath)} (${usage.symbols.length} bindings, ${usage.runtime.length} runtime members, scanned ${path.relative(FRONTEND_DIR, srcDir)})`)
    return
  }
  if (command === 'check') {
    if (!existsSync(outPath)) {
      console.error(`${outPath} is missing: run npm run occ:usage`)
      process.exit(1)
    }
    const committed = JSON.parse(readFileSync(outPath, 'utf8'))
    const drift = describeDrift(committed, usage)
    if (drift.length > 0) {
      console.error('occ.used.json is stale against the source tree:')
      for (const line of drift) console.error(`  - ${line}`)
      console.error('Regenerate with npm run occ:usage and commit the result.')
      process.exit(1)
    }
    // A fixture tree (--src) is not the kernel the pin serves, so it is held to
    // a release only when the caller names one with --pin.
    if (flags.src === undefined || flags.pin !== undefined) {
      const release = checkRelease(usage, flags)
      if (release.notice) console.log(release.notice)
      if (release.problems?.length) {
        for (const line of release.problems) console.error(line)
        process.exit(1)
      }
    }
    return
  }
  if (command === 'diff') {
    const pin = readPin(flags)
    const located = locateBound(pin, cacheDirOf(flags, pin))
    if (located.state !== 'present') {
      console.log(located.state === 'absent'
        ? `occ.pin.json (${pin.tag}) predates ${BOUND}: no release surface to diff against`
        : located.state === 'uninstalled'
          ? `${BOUND} is not installed for ${pin.tag}: run npm run occ:install`
          : `${located.file} is missing although ${pin.tag} lists it: run npm run occ:install`)
      return
    }
    const classesPath = typeof flags.classes === 'string' ? path.resolve(flags.classes) : undefined
    const classesText = classesPath && existsSync(classesPath) ? readFileSync(classesPath, 'utf8') : undefined
    const diff = capabilityDiff(usage, located.bound, classesText)
    const list = (items) => (items.length ? items.map(s => `  - ${s}`).join('\n') : '  (none)')
    console.log(`used by the kernel, not bound by ${pin.tag}:\n${list(diff.usedNotBound)}`)
    if (diff.listedNotReleased === undefined) {
      console.log(`no build repo classes.txt at ${classesPath ?? '(not given)'}: run \`just occt-repo\``)
    } else {
      console.log(`listed in classes.txt, not in ${pin.tag} (not released or not repinned):\n${list(diff.listedNotReleased)}`)
    }
    return
  }
  console.error('usage: node scripts/occUsage.mjs [generate|check|symbols|diff] [--src DIR] [--out FILE] [--pin FILE] [--cache-dir DIR] [--classes FILE]')
  process.exit(2)
}

// Importing the module for its pure helpers (the vitest suite) must not run
// the CLI. Only a direct invocation parses argv.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
