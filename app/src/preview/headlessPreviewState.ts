// Module-level state for the headless preview queue. Kept in its own leaf so
// the assembly builder can read the generation without importing the queue's
// entry module (and forming a cycle with it).

const generations = new Map<string, number>()

export const previewChains = new Map<string, Promise<void>>()
export const previewInFlight = new Set<string>()

export function currentHeadlessPreviewGeneration(workspace: string): number {
  return generations.get(workspace) ?? 0
}

export function bumpHeadlessPreviewGeneration(workspace: string): number {
  const next = currentHeadlessPreviewGeneration(workspace) + 1
  generations.set(workspace, next)
  return next
}

export function resetHeadlessPreviewQueueState(): void {
  generations.clear()
  previewChains.clear()
  previewInFlight.clear()
}
