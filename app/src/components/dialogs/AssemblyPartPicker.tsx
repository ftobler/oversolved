// The assembly editor's part picker: the shared DocumentPicker in insert or
// rebind mode, over parts and assemblies with the assembly cycle guard.

import DocumentPicker from '@/components/dialogs/DocumentPicker'

export type AssemblyPartPickerMode =
  | { kind: 'insert' }
  | { kind: 'rebind'; handle: string; currentDocId: string }

const INSERT_MODE: AssemblyPartPickerMode = { kind: 'insert' }

interface AssemblyPartPickerProps {
  isOpen: boolean
  mode?: AssemblyPartPickerMode
  selfUuid: string
  session: import('@/workspace/session').WorkspaceSession | null
  entries: readonly import('@/workspace/types').EntryMeta[] | null
  refreshing: boolean
  listError?: string | null
  onRefresh: () => void
  cycleReasonFor?: (docId: string) => string | undefined
  sourceKinds?: readonly import('@/components/dialogs/DocumentPicker').PickerDocumentKind[]
  onClose: () => void
  onPick: (docId: string, docRev: number) => void
}

export default function AssemblyPartPicker({
  isOpen,
  mode = INSERT_MODE,
  selfUuid,
  session,
  entries,
  refreshing,
  listError,
  onRefresh,
  cycleReasonFor,
  sourceKinds,
  onClose,
  onPick,
}: AssemblyPartPickerProps) {
  const rebind = mode.kind === 'rebind' ? mode : null
  return (
    <DocumentPicker
      isOpen={isOpen}
      title={rebind ? 'Replace part' : 'Insert part'}
      icon="library_add"
      confirmLabel={rebind ? 'Replace' : 'Insert'}
      initialSelectedId={rebind?.currentDocId}
      selfUuid={selfUuid}
      hideSelf
      session={session}
      entries={entries}
      refreshing={refreshing}
      listError={listError}
      onRefresh={onRefresh}
      sourceKinds={sourceKinds ?? ['part', 'assembly']}
      disabledReasonFor={(docId, kind) => kind === 'assembly' ? cycleReasonFor?.(docId) : undefined}
      onClose={onClose}
      onPick={(docId, docRev) => onPick(docId, docRev)}
    />
  )
}
