// The quick-doc card's open state: one session-wide UI bit, never a Mutation
// or undo entry. It stays put across feature edits so a reader who opened the
// About card for one kind keeps it open on the next, and it is not persisted.
import { create } from 'zustand'

interface QuickDocState {
  open: boolean
  setOpen: (open: boolean) => void
  toggle: () => void
}

export const useQuickDocStore = create<QuickDocState>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
  toggle: () => set((state) => ({ open: !state.open })),
}))
