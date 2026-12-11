// The intent signal for the warm-up stages that are too rare to pay for at
// document open. The viewer options card asks for them as it opens, and the
// in-Canvas warm-up component subscribes. Kept free of three so a DOM-only
// component (the options card) can ask without pulling the renderer in.

export type WarmupIntentStage = 'section' | 'analysis' | 'ao'

type WarmupIntentListener = (stage: WarmupIntentStage) => void

const listeners = new Set<WarmupIntentListener>()

export function requestWarmupStage(stage: WarmupIntentStage): void {
  for (const listener of listeners) listener(stage)
}

export function subscribeWarmupStages(listener: WarmupIntentListener): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
