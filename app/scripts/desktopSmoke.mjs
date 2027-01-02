// Linux packaged-shell smoke test. Starts the packaged executable under the
// inherited X display (the recipe and workflow run it under xvfb-run), drives
// it through Chromium DevTools Protocol with no renderer privileges, and
// asserts the app:// response, its security headers, a module worker and a real
// part solve from a STEP import. Exits non-zero on any failure.

import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const appDir = path.resolve(scriptDir, '..')
const releaseDir = path.join(appDir, 'release')
const tmpRoot = path.resolve(appDir, '..', 'tmp')
const selfPath = fileURLToPath(import.meta.url)

if (process.platform !== 'linux') {
  console.error('desktop:smoke is Linux-only; Windows acceptance is manual')
  process.exit(1)
}

// Running directly without a display still works when xvfb-run is installed.
if (!process.env.DISPLAY && process.env.DESKTOP_SMOKE_INSIDE_XVFB !== '1') {
  const result = spawnSync('xvfb-run', ['-a', process.execPath, selfPath], {
    stdio: 'inherit',
    env: { ...process.env, DESKTOP_SMOKE_INSIDE_XVFB: '1' },
  })
  process.exit(result.status ?? 1)
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function isExecutableFile(file) {
  try {
    const info = statSync(file)
    return info.isFile() && info.size > 10 * 1024 * 1024 && (info.mode & 0o111) !== 0
  } catch {
    return false
  }
}

function findExecutable() {
  const unpacked = path.join(releaseDir, 'linux-unpacked')
  if (existsSync(unpacked)) {
    const candidate = readdirSync(unpacked)
      .map(name => path.join(unpacked, name))
      .find(file => isExecutableFile(file) && !file.endsWith('.so') && !path.basename(file).startsWith('chrome'))
    if (candidate) return { executable: candidate, cleanup: () => {} }
  }
  const appImage = existsSync(releaseDir)
    ? readdirSync(releaseDir).find(name => name.endsWith('.AppImage'))
    : undefined
  if (!appImage) throw new Error(`no linux-unpacked executable or AppImage in ${releaseDir}`)
  const workDir = mkdtempSync(path.join(tmpRoot, 'desktop-smoke-appimage-'))
  const image = path.join(releaseDir, appImage)
  const result = spawnSync(image, ['--appimage-extract'], { cwd: workDir, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`AppImage extraction failed: ${result.stderr || result.stdout}`)
  const root = path.join(workDir, 'squashfs-root')
  const candidate = readdirSync(root)
    .map(name => path.join(root, name))
    .find(file => isExecutableFile(file) && !file.endsWith('.so') && !path.basename(file).startsWith('chrome'))
  if (!candidate) throw new Error('extracted AppImage has no executable')
  return { executable: candidate, cleanup: () => rmSync(workDir, { recursive: true, force: true }) }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

class Cdp {
  constructor(socket) {
    this.socket = socket
    this.nextId = 1
    this.pending = new Map()
    this.listeners = new Map()
    socket.on('message', data => {
      const message = JSON.parse(data.toString())
      if (message.id !== undefined) {
        const waiter = this.pending.get(message.id)
        if (!waiter) return
        this.pending.delete(message.id)
        if (message.error) waiter.reject(new Error(`${waiter.method}: ${message.error.message}`))
        else waiter.resolve(message.result)
        return
      }
      for (const listener of this.listeners.get(message.method) ?? []) listener(message.params)
    })
  }

  static connect(url) {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url)
      socket.once('open', () => resolve(new Cdp(socket)))
      socket.once('error', reject)
    })
  }

  on(method, listener) {
    const list = this.listeners.get(method) ?? []
    list.push(listener)
    this.listeners.set(method, list)
  }

  send(method, params = {}) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`${method} timed out`))
      }, 30000)
      this.pending.set(id, {
        method,
        resolve: value => { clearTimeout(timer); resolve(value) },
        reject: error => { clearTimeout(timer); reject(error) },
      })
      this.socket.send(JSON.stringify({ id, method, params }))
    })
  }

  close() {
    this.socket.close()
  }
}

async function waitForHttp(url, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs
  let lastError = null
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url)
      if (response.ok) return await response.json()
    } catch (error) {
      lastError = error
    }
    await sleep(250)
  }
  throw new Error(`timed out waiting for ${url}: ${lastError instanceof Error ? lastError.message : ''}`)
}

async function main() {
  mkdirSync(tmpRoot, { recursive: true })
  const { executable, cleanup } = findExecutable()
  const port = await freePort()
  const stderr = []
  const child = spawn(executable, [`--remote-debugging-port=${port}`, '--no-sandbox', '--disable-gpu'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: process.env,
  })
  let cdp = null
  let browser = null
  let exited = false
  child.on('exit', () => { exited = true })
  child.stderr.on('data', chunk => stderr.push(chunk.toString()))
  child.stdout.on('data', () => {})
  const pageErrors = []
  try {
    const version = await waitForHttp(`http://127.0.0.1:${port}/json/version`)
    const targets = await waitForHttp(`http://127.0.0.1:${port}/json/list`)
    const pageTarget = targets.find(target => target.type === 'page')
    if (!pageTarget?.webSocketDebuggerUrl) throw new Error('packaged app exposed no page target')
    if (version.webSocketDebuggerUrl) browser = await Cdp.connect(version.webSocketDebuggerUrl)
    cdp = await Cdp.connect(pageTarget.webSocketDebuggerUrl)
    await cdp.send('Runtime.enable')
    await cdp.send('Page.enable')
    await cdp.send('Network.enable')
    cdp.on('Runtime.exceptionThrown', event => {
      pageErrors.push(event.exceptionDetails?.text ?? 'uncaught page exception')
    })

    const evaluate = async expression => {
      const result = await cdp.send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      })
      if (result.exceptionDetails) {
        throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
      }
      return result.result.value
    }
    const waitFor = async (description, expression, timeoutMs = 60000) => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        const value = await evaluate(expression).catch(() => false)
        if (value) return value
        await sleep(250)
      }
      throw new Error(`timed out waiting for ${description}`)
    }
    const clickButton = async label => {
      const clicked = await evaluate(`(() => {
        const buttons = [...document.querySelectorAll('button')]
        const match = buttons.find(button =>
          button.textContent.trim() === ${JSON.stringify(label)}
          || button.getAttribute('aria-label') === ${JSON.stringify(label)}
          || button.getAttribute('title') === ${JSON.stringify(label)})
        if (!match) return false
        match.click()
        return true
      })()`)
      if (!clicked) throw new Error(`button not found: ${label}`)
    }

    await waitFor('page URL', "typeof location !== 'undefined' && location.href.startsWith('app://oversolved/')")
    const pageInfo = await evaluate(`(async () => {
      const response = await fetch('/index.html')
      const text = await response.text()
      return {
        url: location.href,
        status: response.status,
        csp: response.headers.get('content-security-policy') ?? '',
        nosniff: response.headers.get('x-content-type-options') ?? '',
        hasRoot: text.includes('<div id="root">'),
      }
    })()`)
    if (pageInfo.status !== 200 || !pageInfo.hasRoot) throw new Error('app://oversolved/index.html did not serve the app')
    if (!pageInfo.csp.includes("default-src 'self' blob:") || !pageInfo.csp.includes("'wasm-unsafe-eval'")) {
      throw new Error(`CSP header missing or wrong: ${pageInfo.csp}`)
    }
    if (pageInfo.nosniff !== 'nosniff') throw new Error('X-Content-Type-Options nosniff is missing')

    // Reload with target discovery armed so the boot-time module workers show
    // up as worker targets.
    let sawWorker = false
    const workerTypes = new Set(['worker', 'shared_worker', 'service_worker'])
    cdp.on('Target.attachedToTarget', event => {
      if (workerTypes.has(event.targetInfo?.type)) sawWorker = true
    })
    await cdp.send('Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
    }).catch(() => {})
    if (browser) {
      browser.on('Target.targetCreated', event => {
        if (workerTypes.has(event.targetInfo?.type)) sawWorker = true
      })
      await browser.send('Target.setDiscoverTargets', { discover: true })
    }
    await cdp.send('Page.reload', { ignoreCache: true })
    const workerDeadline = Date.now() + 30000
    while (!sawWorker && Date.now() < workerDeadline) {
      if (browser) {
        const { targetInfos } = await browser.send('Target.getTargets')
        if (targetInfos.some(info => workerTypes.has(info.type))) sawWorker = true
      }
      const listed = await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json()).catch(() => [])
      if (listed.some(info => workerTypes.has(info.type))) sawWorker = true
      if (!sawWorker) await sleep(250)
    }
    if (!sawWorker) throw new Error('no module worker target appeared')

    await waitFor('app ready', "document.body.innerText.includes('Welcome to Oversolved') || document.querySelector('button[title=\"New part workspace\"]') !== null")
    const hasWelcome = await evaluate("document.body.innerText.includes('Welcome to Oversolved')")
    if (hasWelcome) {
      await clickButton('OK')
      await waitFor('disclaimer gone', "!document.querySelector('.dialog-component-overlay')")
    }
    await waitFor('new part workspace button', "document.querySelector('button[title=\"New part workspace\"]') !== null")
    await evaluate("document.querySelector('button[title=\"New part workspace\"]').click()")
    await waitFor('workspace name field', "document.querySelector('input[placeholder=\"Workspace name\"]') !== null")
    await evaluate(`(() => {
      const input = document.querySelector('input[placeholder="Workspace name"]')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, 'Smoke')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })()`)
    await clickButton('Create')
    await waitFor('part editor route', "/^\\/workspaces\\/[^/]+\\/entries\\/[^/]+$/.test(location.pathname)")
    const workspaceId = await evaluate("location.pathname.split('/')[2]")

    // Return to the workspace view and import a STEP fixture through the
    // workspace upload input; the created part opens and solves in OCCT.
    await evaluate(`(() => {
      history.pushState({}, '', ${JSON.stringify(`/workspaces/${workspaceId}`)})
      dispatchEvent(new PopStateEvent('popstate'))
    })()`)
    await waitFor('workspace upload input', "document.querySelector('input[aria-label=\"Upload file\"]') !== null")
    const { root } = await cdp.send('DOM.getDocument', { depth: -1 })
    const { nodeId } = await cdp.send('DOM.querySelector', {
      nodeId: root.nodeId,
      selector: 'input[aria-label="Upload file"]',
    })
    if (!nodeId) throw new Error('workspace upload input not found in DOM')
    await cdp.send('DOM.setFileInputFiles', {
      nodeId,
      files: [path.join(appDir, 'src', 'kernel', 'occ', '__fixtures__', 'color_solid.step')],
    })
    await waitFor('STEP import dialog', "document.body.innerText.includes('Import color_solid.step')", 30000)
    await clickButton('Import')
    await waitFor('imported part row', "[...document.querySelectorAll('.workspace-entry-open')].some(button => button.getAttribute('aria-label') === 'color_solid')", 60000)
    await evaluate(`(() => {
      const button = [...document.querySelectorAll('.workspace-entry-open')]
        .find(candidate => candidate.getAttribute('aria-label') === 'color_solid')
      button.click()
    })()`)
    await waitFor('import step feature solved', `(() => {
      const icon = document.querySelector('.feature-item [aria-label="import step"]')
      if (!icon) return false
      const row = icon.closest('.feature-item')
      return row !== null && row.querySelector('.row-badge--error') === null
    })()`, 90000)
    if (pageErrors.length > 0) throw new Error(`page raised errors: ${pageErrors.join('; ')}`)
    console.log('desktop:smoke: app:// response, headers, module worker and STEP part solve passed')
  } catch (error) {
    console.error(`desktop:smoke failed: ${error instanceof Error ? error.message : String(error)}`)
    if (stderr.length > 0) console.error(stderr.join('').trim())
    process.exitCode = 1
  } finally {
    cdp?.close()
    browser?.close()
    if (!exited) child.kill('SIGTERM')
    await sleep(500)
    if (!exited) child.kill('SIGKILL')
    cleanup()
  }
}

await main()
