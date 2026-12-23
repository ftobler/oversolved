// The one place a document kind maps to its icon, so a part, an assembly and a
// drawing look the same wherever the app names the kind.
import assemblyIcon from '@/assets/icons/assembly.svg'
import drawingIcon from '@/assets/icons/drawing.svg'
import partIcon from '@/assets/icons/feature-part.svg'

export type DocumentKind = 'part' | 'assembly' | 'drawing'

export const DOCUMENT_KIND_ICONS: Readonly<Record<DocumentKind, string>> = {
  part: partIcon,
  assembly: assemblyIcon,
  drawing: drawingIcon,
}
