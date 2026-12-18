import { clearEditorCommandRegistry, setEditorCommandRegistry } from '@/hooks/commandRegistry'
import { assemblyContext, assemblyRegistry, partContext, partRegistry } from '@/pages/__tests__/commandFixtures'

// The Home button runs the view_home command, so a viewport mounted alone needs
// the editor's command table installed, its homeView port wired the way the page
// wires it: back into the viewport through the handle. Returns the uninstall.
export function installHomeCommand(editor: 'part' | 'assembly', homeView: () => void): () => void {
  const registry = editor === 'part'
    ? partRegistry(partContext({ homeView }))
    : assemblyRegistry(assemblyContext({ homeView }))
  setEditorCommandRegistry(editor, registry)
  return () => clearEditorCommandRegistry(editor, registry)
}
