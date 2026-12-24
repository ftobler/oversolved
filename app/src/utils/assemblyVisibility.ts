// Which solved bodies an assembly draws: the one visibility rule. The render
// groups, the ID pick layers and the store's pick cleanup all read it, so a body
// that is not on screen can never be hovered, clicked or left selected.

import type { PartInstance, PartResult } from '@/types/cad'
import { parseAssemblyEntityKey } from '@/utils/assemblyMeasurements'
import { assemblyPartId } from '@/utils/assemblyBodies'
import { getPartsToRender } from '@/utils/partRender'

/** Whether the bodies of `instance` are drawn: its own eye in the document. */
export function isPartShown(instance: PartInstance): boolean {
  return instance.visible !== false
}

export interface AssemblyDrawnInput {
  parts: Record<string, PartResult>
  instances: readonly PartInstance[]
}

/** The solved part ids (`assemblyPartId`) the scene draws. */
export function drawnPartIds({ parts, instances }: AssemblyDrawnInput): Set<string> {
  const byHandle = new Map(instances.map(inst => [inst.handle, inst]))
  const out = new Set<string>()
  for (const item of getPartsToRender(parts, undefined, undefined, undefined)) {
    const inst = byHandle.get(item.featureId)
    if (inst && isPartShown(inst)) out.add(item.partId)
  }
  return out
}

/** The entity picks that point at something on screen. */
export interface AssemblyEntityPicks {
  entitySelection: Set<string>
  hoveredEntity: string | null
  hoverHits: { entityKey: string }[]
  hoverLatched: boolean
  hoveredOrbKey: string | null
}

/**
 * What the picks lose when the drawn set goes from `before` to `after`, or null
 * when they lose nothing. Only a body that LEFT the scene drops its picks: a
 * built-in, or a body neither side has solved yet, is not this rule's to judge.
 */
export function dropHiddenPicks(
  picks: AssemblyEntityPicks,
  before: AssemblyDrawnInput,
  after: AssemblyDrawnInput,
): Partial<AssemblyEntityPicks> | null {
  if (before.parts === after.parts && before.instances === after.instances) return null
  // Most document edits happen with nothing picked; they skip the body walk.
  if (picks.entitySelection.size === 0 && picks.hoveredEntity === null && picks.hoverHits.length === 0) return null

  const was = drawnPartIds(before)
  const is = drawnPartIds(after)
  const left = (key: string): boolean => {
    const parsed = parseAssemblyEntityKey(key)
    if (!parsed) return false
    const id = assemblyPartId(parsed.handle, parsed.partIndex)
    return was.has(id) && !is.has(id)
  }

  const out: Partial<AssemblyEntityPicks> = {}
  const selection = [...picks.entitySelection].filter(key => !left(key))
  if (selection.length !== picks.entitySelection.size) out.entitySelection = new Set(selection)
  if (picks.hoveredEntity !== null && left(picks.hoveredEntity)) out.hoveredEntity = null
  const hits = picks.hoverHits.filter(hit => !left(hit.entityKey))
  if (hits.length !== picks.hoverHits.length) {
    out.hoverHits = hits
    // The orbs are redrawn from the remaining hits, so the aimed one may be gone;
    // and a latch over nothing would block the next live hover.
    out.hoveredOrbKey = null
    if (hits.length === 0) out.hoverLatched = false
  }
  return Object.keys(out).length === 0 ? null : out
}
