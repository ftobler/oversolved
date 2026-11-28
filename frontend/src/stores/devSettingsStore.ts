import { create } from 'zustand'

/**
 * Developer-only settings that tweak solver behaviour for debugging. Not
 * persisted and not part of the document; they reset on reload.
 */
interface DevSettingsState {
  // When on, the rebuild button runs the extra `validateIncremental` fresh
  // full rebuild (the `_validate` branch of `build`) to diff incremental-vs-full
  // and populate the validation badge. That doubles the solve, so it is off by
  // default: a normal rebuild is a single build.
  validateOnRebuild: boolean
  setValidateOnRebuild: (v: boolean) => void
  // When on, every applied solve emits a `solve.apply` performance measure
  // covering the main-thread install (setWorld through the next paint). The
  // worker's own phases are invisible to the browser's Performance panel, so
  // this is the only way to read the half the reply cannot report.
  measureSolveApply: boolean
  setMeasureSolveApply: (v: boolean) => void
}

export const useDevSettingsStore = create<DevSettingsState>((set) => ({
  validateOnRebuild: false,
  setValidateOnRebuild: (v) => set({ validateOnRebuild: v }),
  measureSolveApply: false,
  setMeasureSolveApply: (v) => set({ measureSolveApply: v }),
}))
