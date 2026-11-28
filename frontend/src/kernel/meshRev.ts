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
  // 64 random bits in every context: randomUUID needs a secure origin,
  // getRandomValues does not. A narrower fallback would be a real bug, not just
  // a missed cache: a nonce that repeats after a respawn would let the main
  // thread keep the dead Worker's part.
  if (typeof webCrypto.randomUUID === 'function') {
    return webCrypto.randomUUID().replace(/-/g, '').slice(0, 16)
  }
  const bytes = new Uint8Array(8)
  webCrypto.getRandomValues(bytes)
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

const nonce = mintNonce()
let counter = 0

/** The token for a mesh this module just tessellated: `<nonce>:<counter>`. */
export function nextMeshRev(): string {
  counter += 1
  return `${nonce}:${counter}`
}
