import { useEnvironment } from '@react-three/drei'

// The one environment map both viewports light their scenes with. One value in
// one place, for the same reason as LABEL_FONT: drei caches the parsed HDR
// under its URL (useLoader's key), so the startup preload below only helps a
// viewport whose <Environment files> is this exact string.
// Prefixed with the deploy base so a GitHub project page (/oversolved/) finds it.
export const ENV_HDR_URL: string = `${import.meta.env.BASE_URL}env.hdr`

/**
 * Loads the HDR at app startup, while the splash is up, instead of on the
 * first viewport mount. Resolves once the file is downloaded; a failure
 * rejects, and the caller only stops waiting on it.
 *
 * Two steps, in order. The fetch is what the splash can wait on: drei's
 * preload is suspend-react's fire-and-forget registration and returns nothing
 * to await. Fetching first also fills the HTTP cache, so the preload's own
 * request that follows is served from it instead of downloading the 1.5 MB a
 * second time in parallel. The preload then parses the HDR into drei's cache
 * under the key <Environment files={ENV_HDR_URL}> looks up, so the viewport's
 * first mount finds it and does not suspend.
 */
export async function preloadEnvironmentMap(): Promise<void> {
  const response = await fetch(ENV_HDR_URL)
  if (!response.ok) throw new Error(`env map: HTTP ${response.status}`)
  await response.arrayBuffer()
  useEnvironment.preload({ files: ENV_HDR_URL })
}
