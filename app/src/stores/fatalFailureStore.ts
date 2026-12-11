import { create } from 'zustand'

// A fatal that happens outside React's render path: a kernel trap, a window
// error or an unhandled rejection. They all reach the same editor-scope
// FailurePanel through this store, so a worker trap reads like a render throw
// instead of a console line. The shell (App) subscribes; the reporter is the
// recovery layer, which has already written the local crash record.
//
// Not part of a document, so it records no undo entry and is never stored: a
// reload is the only exit the panel offers.
export interface FatalFailure {
  message: string
  at: number
}

interface FatalFailureState {
  failure: FatalFailure | null
  report: (message: string) => void
  clear: () => void
}

export const useFatalFailureStore = create<FatalFailureState>(set => ({
  failure: null,
  report: message => set({ failure: { message, at: Date.now() } }),
  clear: () => set({ failure: null }),
}))
