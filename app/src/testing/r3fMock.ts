import { vi } from 'vitest'

/**
 * Module shape for `vi.mock('@react-three/fiber', ...)` in suites that render a
 * scene component to plain DOM, without a Canvas. Call it from an async factory:
 *
 *   vi.mock('@react-three/fiber', async () => (await import('@/testing/r3fMock')).r3fMockModule())
 *
 * `useThree` takes a selector or none, and hands out one state object for the
 * module's life like the real store: effects key off the identity of
 * `invalidate`, so a fresh one per render would run them every time. Pass a
 * hoisted spy as `invalidate` to assert on the frames a component asks for.
 */
export function r3fMockModule(camera: Record<string, unknown> = {}, invalidate: () => void = vi.fn()) {
  const state = { camera, invalidate }
  return {
    useFrame: vi.fn(),
    useThree: (selector?: (s: typeof state) => unknown) => (selector ? selector(state) : state),
  }
}
