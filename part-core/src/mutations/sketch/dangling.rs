//! `remove_dangling_content`: the sketch cleanup.
//!
//! The rule is that cleaning up never changes the sketch's shape, status or
//! degrees of freedom. The plan names what the last solve flagged; this module
//! decides what of it may go:
//!
//! - a constraint the solve called redundant or could not use, unless it is
//!   driven or held;
//! - a second projection on an already projected element, the row alone;
//! - a projection that never got geometry, with its element;
//! - a face projection whose source is gone and that cast nothing.
//!
//! A broken projection that still has geometry stays, dimensions included: it
//! is the user's to end (`freeze_projection`). The constraints naming a removed
//! element go through the delete reducer's own sweep, so a group loses one
//! member and nothing is left dangling.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{Map, Value};

use crate::mutations::DanglingContent;

use super::delete::{remove_rows, Doomed};
use super::freeze::{held_entity_id, is_projection, is_projection_position, member_ids};
use super::projection::face_projection_has_usable_cast;

/// Whether the sketch stores a position for a projection's element.
fn element_has_position(feature: &Map<String, Value>, entity_id: &str) -> bool {
    let entity = feature
        .get("entities")
        .and_then(Value::as_array)
        .and_then(|rows| {
            rows.iter()
                .find(|row| row.get("id").and_then(Value::as_str) == Some(entity_id))
        });
    entity.is_some_and(|entity| {
        let kind = entity
            .get("kind")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let stored = feature
            .get("initial")
            .and_then(|initial| initial.get(entity_id));
        is_projection_position(stored, kind, entity.get("handles"))
    })
}

/// The rows and elements of one sketch the plan may remove. The menu asks the
/// same question through `hasDanglingContentInDoc` in
/// `app/src/utils/yamlMutations/solveResult.ts`.
fn doomed_by_plan(feature: &Map<String, Value>, plan: &DanglingContent) -> Doomed {
    let flagged = |list: &[String], id: &str| list.iter().any(|held| held == id);
    let is_true = |row: &Value, key: &str| row.get(key).and_then(Value::as_bool) == Some(true);
    let mut doomed = Doomed::default();
    let mut seen_targets: BTreeSet<String> = BTreeSet::new();
    let rows = feature.get("constraints").and_then(Value::as_array);
    for constraint in rows.into_iter().flatten() {
        let Some(id) = constraint.get("id").and_then(Value::as_str) else {
            continue;
        };
        if !is_projection(constraint) {
            // A driven row is a measurement and a held one keeps a branch:
            // neither is dead weight, even when a plan names it.
            if flagged(&plan.constraints, id)
                && !is_true(constraint, "driven")
                && !is_true(constraint, "hold")
            {
                doomed.constraints.insert(id);
            }
            continue;
        }
        let target = held_entity_id(constraint).filter(|target| !target.is_empty());
        let repeated = target
            .as_ref()
            .is_some_and(|target| !seen_targets.insert(target.clone()));
        if !flagged(&plan.projections, id) {
            continue;
        }
        match target {
            Some(_) if repeated => doomed.constraints.insert(id),
            Some(target) => {
                if !element_has_position(feature, &target) {
                    doomed.constraints.insert(id);
                    doomed.entities.insert(&target);
                }
            }
            None => {
                let cast = constraint
                    .as_object()
                    .is_some_and(face_projection_has_usable_cast);
                if is_true(constraint, "dormant") && !cast {
                    doomed.constraints.insert(id);
                    for member in member_ids(constraint) {
                        doomed.entities.insert(member);
                    }
                }
            }
        }
    }
    doomed
}

/// Apply a cleanup plan, keyed by sketch id. An entry that names no sketch, or
/// nothing in it, changes nothing.
pub(crate) fn remove_dangling_content(doc: &mut Value, plans: &BTreeMap<String, DanglingContent>) {
    for (feature_id, plan) in plans {
        if let Some(feature) = super::find_sketch_mut(doc, feature_id) {
            let mut doomed = doomed_by_plan(feature, plan);
            remove_rows(feature, &mut doomed);
        }
    }
}
