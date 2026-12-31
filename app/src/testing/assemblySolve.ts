import { useAssemblyStore } from '@/stores/assemblyStore'
import type { PartResult } from '@/types/cad'

// Fixture seed: publish solved bodies with the applied-solve marker a first
// full solve carries, so the viewport's load fit treats the fixture as a solved
// document instead of one still waiting for its bodies.
export function seedSolvedAssemblyParts(parts: Record<string, PartResult>): void {
  useAssemblyStore.setState({ parts, solveApplied: 1 })
}
