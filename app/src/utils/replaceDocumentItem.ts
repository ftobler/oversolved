// PURE LOGIC -- no React, no store, no three.js.
//
// The "Replace part" entry of the assembly and drawing menus. Both menus and
// the picker they open take their words from here, so the entry and the dialog
// it raises cannot name the replaced document differently.
import type { ContextMenuItem } from '@/utils/contextMenuItem'
import type { DocumentKind } from '@/utils/documentKindIcons'
import contextReplaceIcon from '@/assets/icons/context-replace.svg'

/** The wording follows the document being replaced, not the one picked. A
 *  document of unknown kind (missing, or not listed yet) reads as a part. */
export function replaceDocumentLabel(kind: DocumentKind | undefined): string {
  return kind === 'assembly' ? 'Replace assembly' : 'Replace part'
}

export function replaceDocumentItem(kind: DocumentKind | undefined, onClick: () => void): ContextMenuItem {
  return { label: replaceDocumentLabel(kind), icon: contextReplaceIcon, onClick }
}
