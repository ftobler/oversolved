// The assembly viewport's measurement readout. Mirrors MeasurementDisplay (the
// part editor's), including its bottom-left slot in the viewport, but reads the
// assembly's own selection: the B-rep entity set,
// or the tree's part subject as a whole-instance pick. The picks resolve through
// the solved bundle's analytic facts, so the assembly states the same numbers
// the part editor does; a cell that needs OCC goes to the solver Worker with
// the parts and poses it names.

import { useMemo } from 'react'
import { useAssemblyStore } from '@/stores/assemblyStore'
import { computeAssemblyHud } from '@/utils/assemblyMeasurements'
import { useAssemblyKernelMeasure } from '@/hooks/useAssemblyKernelMeasure'
import { IDENTITY_TRANSFORM, relativeTransform, transformsEqual } from '@/utils/transform3d'
import { drawnPoseTable } from '@/utils/assemblyRender'
import { poseAnchorTable } from '@/kernel/anchorPose'
import type { Transform3D } from '@/types/cad'
import MeasurementList from '@/components/layout/MeasurementList'

interface Props {
  measurementIcon?: string
}

export default function AssemblyMeasurementDisplay({ measurementIcon }: Props) {
  const entitySelection = useAssemblyStore(s => s.entitySelection)
  const entityMateRefs = useAssemblyStore(s => s.entityMateRefs)
  const localAnchors = useAssemblyStore(s => s.localAnchors)
  const shapeFacts = useAssemblyStore(s => s.shapeFacts)
  const subject = useAssemblyStore(s => s.subject)
  const doc = useAssemblyStore(s => s.doc)
  const transforms = useAssemblyStore(s => s.transforms)
  const settlingOffsets = useAssemblyStore(s => s.settlingOffsets)
  const manipulation = useAssemblyStore(s => s.manipulation)
  const pickGeometryPose = useAssemblyStore(s => s.pickGeometryPose)

  const drawn = useMemo(
    () => drawnPoseTable(transforms, manipulation, settlingOffsets),
    [transforms, manipulation, settlingOffsets],
  )

  // A committed drag the re-solve has not re-meshed yet draws the bodies at the
  // settling pose, and a live drag offsets the grabbed part; the ID buffer
  // offsets its baked snapshot onto that drawn pose. The measurement follows
  // the same relative pose, or the readout would describe where the part used
  // to be. No pending offset is the common case and needs no record at all.
  const poseOffsets = useMemo<Record<string, Transform3D> | null>(() => {
    const handles = new Set([
      ...Object.keys(pickGeometryPose),
      ...Object.keys(transforms),
      ...Object.keys(settlingOffsets),
    ])
    if (manipulation !== null) handles.add(manipulation.handle)
    if (handles.size === 0) return null
    const out: Record<string, Transform3D> = {}
    for (const handle of handles) {
      const baked = pickGeometryPose[handle]
      const drawnHandle = drawn[handle]
      if (!drawnHandle || !baked) continue
      const delta = relativeTransform(drawnHandle, baked)
      if (!transformsEqual(delta, IDENTITY_TRANSFORM, 1e-9)) out[handle] = delta
    }
    return Object.keys(out).length > 0 ? out : null
  }, [drawn, transforms, settlingOffsets, manipulation, pickGeometryPose])

  // The anchors at the pose the facts were baked at, so a vertex pick takes the
  // same `poseOffsets` the face and edge facts do and lands on the drawn part.
  // A drawn-pose table here would be offset twice.
  const anchors = useMemo(
    () => poseAnchorTable(localAnchors, pickGeometryPose),
    [localAnchors, pickGeometryPose],
  )

  const measurement = useMemo(
    () => computeAssemblyHud(entitySelection, {
      entityMateRefs,
      anchors,
      shapeFacts,
      poseOffsets,
      subjectHandle: subject?.kind === 'part' ? subject.handle : null,
    }),
    [entitySelection, entityMateRefs, anchors, shapeFacts, poseOffsets, subject],
  )

  const kernel = useAssemblyKernelMeasure(measurement.ask, doc, drawn)

  return (
    <MeasurementList
      measurements={[...measurement.lines, ...kernel.lines]}
      more={measurement.more}
      pending={kernel.pending}
      measurementIcon={measurementIcon}
    />
  )
}
