//! The authored hash: the content hash with the solver write-back removed.
//!
//! `drive/docHash.ts` `authoredHashOf` is the TypeScript mirror of this
//! projection, pinned equal to it by the parity fixtures on the same document
//! set. The projection removes `initial`, `edit_frame` and `part_style`
//! wholesale, `members`, `cast` and `dormant` from a constraint, and the
//! resolved `kind` of an entity a projection holds.
//! It walks the serialised document rather than the typed one so the removal is
//! the same key deletion the TypeScript code performs.

use std::collections::HashSet;

use serde_json::Value;

use crate::assembly::AssemblyDoc;
use crate::doc::PartDoc;

/// The hash of what the author wrote, invariant under the solver write-back.
pub fn authored_hash(doc: &PartDoc) -> String {
    let value = serde_json::to_value(doc).expect("a part document always serialises to JSON");
    authored_hash_value(&value)
}

/// The assembly counterpart. An assembly feature is never a sketch, so only the
/// `part_style` table is derived on it.
pub fn assembly_authored_hash(doc: &AssemblyDoc) -> String {
    let value = serde_json::to_value(doc).expect("an assembly document always serialises to JSON");
    authored_hash_value(&value)
}

/// The authored hash over an already-serialised document. The live part engine
/// holds its document as a `Value`, so it must not serialise and re-read a typed
/// copy per hash; this is the one projection both entry points share.
pub fn authored_hash_value(document: &Value) -> String {
    let mut value = document.clone();
    strip_derived(&mut value);
    doc_core::hash::doc_hash(&value)
}

fn strip_derived(value: &mut Value) {
    let Some(document) = value.as_object_mut() else {
        return;
    };
    document.shift_remove("part_style");
    let Some(features) = document.get_mut("features").and_then(Value::as_array_mut) else {
        return;
    };
    for feature in features {
        let Some(feature) = feature.as_object_mut() else {
            continue;
        };
        if feature.get("kind").and_then(Value::as_str) != Some("sketch") {
            continue;
        }
        feature.shift_remove("initial");
        // The edit-time frame is derived too: it is where the sketch resolved
        // when its edit ended, never what the author wrote.
        feature.shift_remove("edit_frame");
        let mut held: HashSet<String> = HashSet::new();
        if let Some(constraints) = feature.get_mut("constraints").and_then(Value::as_array_mut) {
            for constraint in constraints {
                let Some(constraint) = constraint.as_object_mut() else {
                    continue;
                };
                if constraint.get("kind").and_then(Value::as_str) == Some("projection") {
                    if let Some(target) = constraint.get("target").and_then(Value::as_str) {
                        held.insert(target.strip_prefix('$').unwrap_or(target).to_string());
                    }
                }
                constraint.shift_remove("members");
                constraint.shift_remove("cast");
                constraint.shift_remove("dormant");
            }
        }
        if held.is_empty() {
            continue;
        }
        if let Some(entities) = feature.get_mut("entities").and_then(Value::as_array_mut) {
            for entity in entities {
                let Some(entity) = entity.as_object_mut() else {
                    continue;
                };
                let is_held = entity
                    .get("id")
                    .and_then(Value::as_str)
                    .is_some_and(|id| held.contains(id));
                if is_held {
                    entity.shift_remove("kind");
                }
            }
        }
    }
}
