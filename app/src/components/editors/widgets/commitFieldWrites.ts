import type { Mutation } from '@/types/cad'
import type { FieldWrite, WidgetBaseProps } from './fieldTypes'

/**
 * Commit what one control writes. Several fields from one gesture (a thread and
 * its tap drill) go through the group seam, so they are one undo step; a bare
 * editor render without the seam applies them one by one.
 */
export function commitFieldWrites(
  writes: FieldWrite | FieldWrite[],
  mutationType: string,
  { fid, onMutation, onMutationBatch }: WidgetBaseProps,
): void {
  const mutations = [writes].flat().map(({ field, value }) =>
    ({ type: mutationType, featureId: fid, field, value }) as Mutation)
  if (mutations.length > 1 && onMutationBatch) onMutationBatch(mutations)
  else for (const mutation of mutations) onMutation(mutation)
}
