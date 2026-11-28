// The render token one tessellated body mesh carries as `mesh_rev`.
//
// The mesh is cached in the cross-solve build state, which dies with the Worker
// (see the "cross-solve checkpoint cache" note in solveLocally.ts). A bare
// counter would therefore repeat its ids after a respawn, and the main thread
// would mistake the new Worker's mesh for the one it already holds. The nonce,
// minted once per module install, keeps two lifetimes apart; inside one lifetime
// the counter is the whole identity, because a reused mesh keeps its token and a
// re-tessellated body mints a new one.

/** A random prefix that no other installed copy of this module repeats. */
function mintNonce(): string {
  const webCrypto = globalThis.crypto
  // Node and every browser worker run this on a secure origin; the fallback is
  // for a context without Web Crypto, where a Math.random prefix is still a
  // fresh-per-module value (the counter carries the in-lifetime identity).
  if (webCrypto && typeof webCrypto.randomUUID === 'function') {
    return webCrypto.randomUUID().replace(/-/g, '').slice(0, 16)
  }
  return Math.floor(Math.random() * 0xffffffff).toString(36)
}

const nonce = mintNonce()
let counter = 0

/** The token for a mesh this module just tessellated: `<nonce>:<counter>`. */
export function nextMeshRev(): string {
  counter += 1
  return `${nonce}:${counter}`
}
