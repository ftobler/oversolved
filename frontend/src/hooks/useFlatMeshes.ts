// The flat view's lazy mesh requests (spine, K7): ask the worker only for the
// bodies whose `sheet_view` is flat, key each request by the body's mesh
// revision plus the start feature's seed fields, and ignore a reply the user has
// already moved past. Folded bodies never request anything.

import { useEffect, useMemo, useRef, useState } from 'react'
import { flatMeshViaWorker } from '@/kernel/worker/solverClient'
import type { FlatMeshPayload } from '@/kernel/sheet/flatMesh'
import { sheetViewOf, type SheetViewEntry, type SheetViewFeature } from '@/utils/sheetView'
import { stableJson } from '@/kernel/builderHash'

export interface FlatMeshPartResult {
  mesh_rev?: string
}

export interface UseFlatMeshesInput {
  features: readonly SheetViewFeature[]
  partResults: Record<string, FlatMeshPartResult | undefined>
  sheets: Record<string, SheetViewEntry>
  // A caller that wants the requests parked (the assembly view, a test).
  enabled?: boolean
}

export interface UseFlatMeshesResult {
  meshes: Record<string, FlatMeshPayload>
  pending: ReadonlySet<string>
  // A body whose request was refused stays folded; the message is what the
  // status card shows.
  refusals: Record<string, string>
}

interface Target {
  partId: string
  key: string
}

interface Entry {
  key: string
  mesh: FlatMeshPayload
}

interface Refusal {
  key: string
  message: string
}

/** The start's seed fields, stable-stringified. A K or thickness change re-runs
 *  recognition without moving the folded mesh, so the mesh revision cannot see
 *  it. */
interface SeedParams {
  fixed_face?: unknown
  k_factor?: unknown
  thickness?: unknown
  default_radius?: unknown
  rips?: unknown
}

function seedSignature(feature: SheetViewFeature): string {
  const params = (feature as { sheet_metal_start?: SeedParams }).sheet_metal_start
  return stableJson({
    id: feature.id,
    fixed_face: params?.fixed_face,
    k_factor: params?.k_factor,
    thickness: params?.thickness,
    default_radius: params?.default_radius,
    rips: params?.rips,
  })
}

function targetsOf(input: UseFlatMeshesInput): Target[] {
  if (input.enabled === false) return []
  const byId = new Map(input.features.map((feature) => [feature.id, feature]))
  const views = sheetViewOf(input.features, input.partResults, input.sheets)
  const targets: Target[] = []
  for (const [partId, view] of Object.entries(views)) {
    if (view !== 'flat') continue
    const entry = input.sheets[partId]
    const start = entry === undefined ? undefined : byId.get(entry.start)
    if (entry === undefined || start === undefined) continue
    const meshRev = input.partResults[partId]?.mesh_rev ?? ''
    targets.push({ partId, key: `${meshRev}|${seedSignature(start)}` })
  }
  return targets.sort((a, b) => a.partId.localeCompare(b.partId))
}

export function targetsForFlatMeshes(input: UseFlatMeshesInput): Target[] {
  return targetsOf(input)
}

export function useFlatMeshes(input: UseFlatMeshesInput): UseFlatMeshesResult {
  // The target list is a value, not an identity: the page rebuilds `features`
  // and `partResults` every solve, so the effect keys on the serialized list
  // rather than on the arrays' references. Holding the array by that key keeps
  // the returned maps reference-stable across an unrelated re-render, which is
  // what stops the viewport re-meshing on every parent render.
  const nextTargets = targetsForFlatMeshes(input)
  const targetsKey = nextTargets.map((target) => `${target.partId}=${target.key}`).join('&')
  // eslint-disable-next-line react-hooks/exhaustive-deps -- nextTargets is the value for this key
  const targets = useMemo(() => nextTargets, [targetsKey])
  const [entries, setEntries] = useState<Record<string, Entry>>({})
  const [refusals, setRefusals] = useState<Record<string, Refusal>>({})
  const entriesRef = useRef(entries)
  const inFlight = useRef(new Map<string, string>())

  // Mirror the committed entries for the request effect, which runs on the
  // target key alone: reading state in that effect would either re-ask on every
  // render or go stale on the last one. A ref write in an effect, never render.
  useEffect(() => {
    entriesRef.current = entries
  }, [entries])

  useEffect(() => {
    for (const target of targets) {
      if (entriesRef.current[target.partId]?.key === target.key) continue
      if (inFlight.current.get(target.partId) === target.key) continue
      inFlight.current.set(target.partId, target.key)
      flatMeshViaWorker(target.partId).then(
        (mesh) => {
          // A newer request replaced this one (the body's build moved on, or
          // it folded): its reply is the only one that may settle.
          if (inFlight.current.get(target.partId) !== target.key) return
          inFlight.current.delete(target.partId)
          if (mesh === null) {
            setRefusals((previous) => ({
              ...previous,
              [target.partId]: { key: target.key, message: 'the solver worker is not available' },
            }))
            return
          }
          setEntries((previous) => ({ ...previous, [target.partId]: { key: target.key, mesh } }))
          setRefusals((previous) => {
            if (!(target.partId in previous)) return previous
            const next = { ...previous }
            delete next[target.partId]
            return next
          })
        },
        (error: unknown) => {
          if (inFlight.current.get(target.partId) !== target.key) return
          inFlight.current.delete(target.partId)
          const message = error instanceof Error ? error.message : String(error)
          setRefusals((previous) => ({ ...previous, [target.partId]: { key: target.key, message } }))
        },
      )
    }
  }, [targetsKey])  // eslint-disable-line react-hooks/exhaustive-deps

  // The exposed maps are scoped to the current targets and their keys, so a
  // body that folded, or whose build moved on, reads as absent without a state
  // write in an effect. The stored entry stays for a quick re-toggle. A target
  // with neither a mesh nor a refusal is still in flight (the request is about
  // to start or is waiting).
  return useMemo(() => {
    const meshes: Record<string, FlatMeshPayload> = {}
    const visibleRefusals: Record<string, string> = {}
    const pending = new Set<string>()
    for (const target of targets) {
      const entry = entries[target.partId]
      const entryMatches = entry !== undefined && entry.key === target.key
      if (entryMatches) meshes[target.partId] = entry.mesh
      const refusal = refusals[target.partId]
      const refusalMatches = refusal !== undefined && refusal.key === target.key
      if (refusalMatches) visibleRefusals[target.partId] = refusal.message
      if (!entryMatches && !refusalMatches) pending.add(target.partId)
    }
    return { meshes, pending, refusals: visibleRefusals }
  }, [targets, entries, refusals])
}
