// The assembly's remaining degrees of freedom as a quiet readout beside the
// measurement text. An underconstrained assembly is normal while it moves, so
// it is neither a warning nor a banner; a fully constrained or errored solve
// says nothing here (the tree banner already carries the errors).

import { useAssemblyStore } from '@/stores/assemblyStore'

export default function AssemblyDofReadout() {
  const solveStatus = useAssemblyStore(s => s.solveStatus)
  if (solveStatus?.verdict !== 'underconstrained') return null
  const dof = solveStatus.dof ?? 0
  return (
    <div className="measurement-display dof-readout" data-testid="assembly-dof-readout">
      {dof} degree{dof === 1 ? '' : 's'} of freedom
    </div>
  )
}
