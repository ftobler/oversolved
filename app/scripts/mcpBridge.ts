// The live MCP bridge entry. Started by hand with `just mcpbridge`: it binds
// 127.0.0.1 on OVERSOLVED_MCPBRIDGE_PORT (default 5123), generates a fresh
// token, prints the browser connection string and the MCP URL once to stdout,
// and keeps diagnostics on stderr. Restarting regenerates the token and drops
// every tab, because the pasted connection string is the consent.

import { randomBytes } from 'node:crypto'
import { startBridgeServer } from './mcpBridgeServer'

function portFromEnv(): number {
  const raw = process.env.OVERSOLVED_MCPBRIDGE_PORT
  if (raw === undefined || raw.trim() === '') return 5123
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`OVERSOLVED_MCPBRIDGE_PORT must be an integer between 0 and 65535, got "${raw}"`)
  }
  return port
}

async function main(): Promise<void> {
  const port = portFromEnv()
  const token = randomBytes(32).toString('base64url')
  let server
  try {
    server = await startBridgeServer({ token, port })
  } catch (e) {
    const code = (e as { code?: string }).code
    if (code === 'EADDRINUSE') {
      console.error(
        `oversolved-mcpbridge: port ${port} is already in use; `
        + 'stop the running bridge or set OVERSOLVED_MCPBRIDGE_PORT',
      )
      process.exitCode = 1
      return
    }
    throw e
  }
  console.log(`mcp: ${server.mcpUrl}`)
  console.log(`connect: ${server.connectionString}`)
  const shutdown = (): void => {
    void server.close().finally(() => process.exit(0))
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
}

main().catch((e: unknown) => {
  console.error(`oversolved-mcpbridge: ${e instanceof Error ? e.message : String(e)}`)
  process.exitCode = 1
})
