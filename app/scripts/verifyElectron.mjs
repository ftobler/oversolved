// Verifies a fresh copy of the Electron release zip against the release's
// SHASUMS256.txt before npm ci runs. This does not seed Electron's cache:
// npm ci's postinstall downloads its own copy from the same pinned release
// URL, and that second download is not compared against this checked copy.
// A mismatch in the checked copy still fails the workflow before any installer
// can be built.

import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { Readable, Transform } from 'node:stream'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const appDir = path.resolve(scriptDir, '..')
const repoDir = path.resolve(appDir, '..')
const tmpRoot = path.join(repoDir, 'tmp')

function fail(message) {
  console.error(`desktop:verify-electron: ${message}`)
  process.exitCode = 1
}

function lockedElectronVersion() {
  const lock = JSON.parse(readFileSync(path.join(appDir, 'package-lock.json'), 'utf8'))
  const version = lock.packages?.['node_modules/electron']?.version
  if (!version) throw new Error('package-lock.json has no locked electron package')
  return version
}

function releaseAsset(version) {
  const platform = process.platform === 'win32' ? 'win32' : process.platform === 'linux' ? 'linux' : null
  const arch = process.arch === 'x64' ? 'x64' : null
  if (platform === null || arch === null) {
    throw new Error(`unsupported host ${process.platform}/${process.arch}; desktop builds are Windows x64 and Linux x64`)
  }
  const zip = `electron-v${version}-${platform}-${arch}.zip`
  const base = `https://github.com/electron/electron/releases/download/v${version}`
  return { zip, shasumsUrl: `${base}/SHASUMS256.txt`, zipUrl: `${base}/${zip}` }
}

async function download(url) {
  const response = await fetch(url, { redirect: 'follow' })
  if (!response.ok || response.body === null) {
    throw new Error(`${response.status} ${response.statusText} for ${url}`)
  }
  return response
}

async function main() {
  const version = lockedElectronVersion()
  const { zip, shasumsUrl, zipUrl } = releaseAsset(version)
  console.log(`desktop:verify-electron: Electron ${version}, checking ${zip}`)

  const shasumsResponse = await download(shasumsUrl)
  const shasums = await shasumsResponse.text()
  let expected = null
  for (const line of shasums.split('\n')) {
    const match = /^([0-9a-f]{64})\s+\*?(.+?)\s*$/i.exec(line)
    if (match && match[2] === zip) expected = match[1].toLowerCase()
  }
  if (expected === null) throw new Error(`SHASUMS256.txt for Electron ${version} does not list ${zip}`)

  mkdirSync(tmpRoot, { recursive: true })
  const workDir = mkdtempSync(path.join(tmpRoot, 'electron-verify-'))
  const target = path.join(workDir, zip)
  try {
    const response = await download(zipUrl)
    const hash = createHash('sha256')
    const hasher = new Transform({
      transform(chunk, _encoding, callback) {
        hash.update(chunk)
        callback(null, chunk)
      },
    })
    await pipeline(Readable.fromWeb(response.body), hasher, createWriteStream(target))
    const actual = hash.digest('hex')
    if (actual !== expected) {
      throw new Error(`${zip} does not match SHASUMS256.txt\n  expected ${expected}\n  got      ${actual}`)
    }
    console.log(`desktop:verify-electron: ${zip} sha256 ${actual} matches SHASUMS256.txt`)
  } finally {
    if (existsSync(workDir)) rmSync(workDir, { recursive: true, force: true })
  }
}

try {
  await main()
} catch (error) {
  fail(error instanceof Error ? error.message : String(error))
}
