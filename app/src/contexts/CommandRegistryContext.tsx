import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { CommandRegistry, type CommandContext, type CommandTableView } from '@/utils/core/commandSpec'

// The mounted editor's command registry, injected so toolbars can read the
// enabled verdict from the same table the commands run from instead of
// recomputing disabled state from stores. Stored as the context-free view so
// each page's registry keeps its own context type. The provider is the bare
// context Provider (the PartEditorContext pattern), which keeps this file's
// non-component exports fast-refresh friendly.
const CommandRegistryValues = createContext<CommandTableView | null>(null)

export const CommandRegistryProvider = CommandRegistryValues.Provider

export function useCommandRegistry(): CommandTableView {
  const registry = useContext(CommandRegistryValues)
  if (!registry) throw new Error('useCommandRegistry must be used inside CommandRegistryProvider')
  return registry
}

/**
 * Re-renders the calling component whenever the registry's spec table changes,
 * and returns the revision those changes count. The page installs the specs
 * from an effect (`useCommandRegistration`), i.e. after the toolbar's first
 * render, so a verdict read during that render answers "unknown command" for a
 * command that is about to exist. Subscribing here makes the registering
 * commit re-run every verdict, whatever the mount order turned out to be.
 */
export function useCommandRevision(registry: CommandTableView): number {
  const subscribe = useCallback((onChange: () => void) => registry.subscribe(onChange), [registry])
  const revision = useCallback(() => registry.revision(), [registry])
  return useSyncExternalStore(subscribe, revision)
}

/**
 * One registry for the whole editor mount, whose context getter reads the
 * latest context the page built. Rebuilding the registry on every context
 * identity change emptied the spec table for one commit after each rebuild
 * (Undo flickered disabled on every drag preview, the keydown listener churned,
 * and a key pressed in that window hit an empty table). The layout effect
 * swaps the registry's context before paint and announces it so subscribers
 * re-read their verdicts; a render still sees the previous context until that
 * commit, which is the last committed context rather than a ref read in render.
 */
export function useCommandRegistryWithContext<Ctx extends CommandContext>(context: Ctx): CommandRegistry<Ctx> {
  const [registry] = useState(() => new CommandRegistry<Ctx>(() => context))
  const lastContextRef = useRef(context)
  useLayoutEffect(() => {
    if (lastContextRef.current === context) return
    lastContextRef.current = context
    registry.setContext(context)
  })
  return registry
}
