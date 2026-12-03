// One loader, used by tests that start from a shape an older writer stored.
// The TypeScript rungs are gone, so a fixture that needs healing runs the same
// Rust gate the app runs instead of calling a retired migration helper.

import { loadPartDoc, type LoadedPartDoc } from '@/persistence/docSchema'

/** Load a part fixture through the real gate, so the test starts from the
 *  migrated document the editor would see. Throws when the fixture is refused,
 *  naming the field, because a refused fixture is a broken test, not a case. */
export function healedPartDoc(raw: unknown): LoadedPartDoc {
  const loaded = loadPartDoc(raw)
  if (!loaded.ok) {
    throw new Error(`the fixture is refused at ${loaded.error.field}: ${loaded.error.message}`)
  }
  return loaded.doc
}
