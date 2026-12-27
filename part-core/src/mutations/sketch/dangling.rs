//! `remove_dangling_content`: the sketch cleanup.
//!
//! The rule is that cleaning up never changes the sketch's shape, status or
//! degrees of freedom. The plan names what the last solve flagged; this module
//! decides what of it may go:
//!
//! - a constraint the solve called redundant or could not use, unless it is
//!   driven or held, has a name an expression may read, or is read by another
//!   constraint that stays (`dependencies`);
//! - a second projection on an already projected element, the row alone;
//! - a projection that never got geometry, with its element;
//! - a face projection whose source is gone and that cast nothing;
//! - a projection the plan lists as `empty`: the solver write-back found its
//!   source gone and no geometry, so nothing stored is asked again. The row goes
//!   alone while another projection holds its element.
//! - an element lying on an equal one, whose constraints move there first
//!   (`dedupe`).
//!
//! A broken projection that still has geometry stays, dimensions included: it
//! is the user's to end (`freeze_projection`). The constraints naming a removed
//! element go through the delete reducer's own sweep, so a group loses one
//! member and nothing is left dangling.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{Map, Value};

use crate::mutations::DanglingContent;

use super::dedupe::merge_duplicates;
use super::delete::{refs_deleted_entity, remove_rows, Doomed};
use super::dependencies::removable_rows;
use super::freeze::{held_entity_id, is_projection, is_projection_position};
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

fn has_name(constraint: &Value) -> bool {
    let name = constraint.get("name").and_then(Value::as_str);
    name.is_some_and(|name| !name.trim().is_empty())
}

/// Whether a projection that is not itself `going` holds this element.
fn held_by_another(rows: Option<&Vec<Value>>, target: &str, going: &[String]) -> bool {
    rows.into_iter().flatten().any(|row| {
        is_projection(row)
            && held_entity_id(row).as_deref() == Some(target)
            && row
                .get("id")
                .and_then(Value::as_str)
                .is_some_and(|id| !going.iter().any(|gone| gone == id))
    })
}

/// The rows and elements of one sketch the plan may remove. The menu asks the
/// same question through `hasDanglingContentInDoc` in
/// `app/src/utils/yamlMutations/solveResult.ts`.
fn doomed_by_plan(
    feature: &Map<String, Value>,
    projections: &[String],
    constraints: &[String],
    empty_list: &[String],
) -> Doomed {
    let projections: BTreeSet<&str> = projections.iter().map(String::as_str).collect();
    let constraints: BTreeSet<&str> = constraints.iter().map(String::as_str).collect();
    let empty_set: BTreeSet<&str> = empty_list.iter().map(String::as_str).collect();
    let is_true = |row: &Value, key: &str| row.get(key).and_then(Value::as_bool) == Some(true);
    let mut doomed = Doomed::default();
    let mut unused: BTreeSet<&str> = BTreeSet::new();
    let mut seen_targets: BTreeSet<String> = BTreeSet::new();
    let rows = feature.get("constraints").and_then(Value::as_array);
    for constraint in rows.into_iter().flatten() {
        let Some(id) = constraint.get("id").and_then(Value::as_str) else {
            continue;
        };
        if !is_projection(constraint) {
            // A driven row is a measurement, a held one keeps a branch and a
            // name feeds expressions, in this sketch and in later features:
            // none is dead weight, even when a plan names it.
            if constraints.contains(id)
                && !is_true(constraint, "driven")
                && !is_true(constraint, "hold")
                && !has_name(constraint)
            {
                unused.insert(id);
            }
            continue;
        }
        let target = held_entity_id(constraint).filter(|target| !target.is_empty());
        let repeated = target
            .as_ref()
            .is_some_and(|target| !seen_targets.insert(target.clone()));
        let empty = empty_set.contains(id);
        if !empty && !projections.contains(id) {
            continue;
        }
        match target {
            // Nobody can undo an `empty` removal, so the element stays for any
            // other projection on it, which takes over: only the solve after
            // this one looks at its source.
            Some(target) if repeated || empty && held_by_another(rows, &target, empty_list) => {
                doomed.constraints.insert(id)
            }
            Some(target) => {
                if empty || !element_has_position(feature, &target) {
                    doomed.constraints.insert(id);
                    doomed.entities.insert(&target);
                }
            }
            None => {
                let cast = constraint
                    .as_object()
                    .is_some_and(face_projection_has_usable_cast);
                if empty || is_true(constraint, "dormant") && !cast {
                    doomed.constraints.insert(id);
                    doomed.faces.insert(id);
                }
            }
        }
    }
    if !unused.is_empty() {
        // A row on an element that goes leaves with it and reads nothing more.
        let staying: Vec<&Map<String, Value>> = rows
            .into_iter()
            .flatten()
            .filter_map(Value::as_object)
            .filter(|row| {
                row.get("kind").and_then(Value::as_str) == Some("group")
                    || !refs_deleted_entity(row, &doomed)
            })
            .collect();
        for id in removable_rows(feature, &staying, &unused) {
            doomed.constraints.insert(&id);
        }
    }
    doomed
}

/// Apply a cleanup plan, keyed by sketch id. An entry that names no sketch, or
/// nothing in it, changes nothing.
pub(crate) fn remove_dangling_content(doc: &mut Value, plans: &BTreeMap<String, DanglingContent>) {
    for (feature_id, plan) in plans {
        // The constraints were judged on the merged sketch. If a pair could not
        // be merged, one of them may be all that holds an element.
        let merged = plan
            .duplicates
            .as_ref()
            .is_none_or(|pairs| merge_duplicates(doc, feature_id, pairs));
        let constraints = if merged { &plan.constraints[..] } else { &[] };
        if let Some(feature) = super::find_sketch_mut(doc, feature_id) {
            let mut doomed = doomed_by_plan(feature, &plan.projections, constraints, &plan.empty);
            remove_rows(feature, &mut doomed);
        }
    }
}
