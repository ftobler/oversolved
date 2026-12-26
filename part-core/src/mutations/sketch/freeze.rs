//! `applyFreezeProjection`: the deliberate, link-free version of a projected
//! entity. One mutation removes the projection and pins the geometry it held,
//! so a later source edit, delete or reorder cannot move it.
//!
//! A face projection reuses the delete path with its recorded member rows (the
//! drive flushes first and records them, so a replay never solves), then pins
//! each written row; a single-entity projection removes the constraint and pins
//! the held entity. The solver's `fixed` on a whole-entity target pins every
//! param of every kind, so one row per entity is the minimal set. Every refusal
//! is raised before any row is written.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use doc_core::refusal::Refusal;

use crate::mutations::names::{constraint_display_name, entity_display_name, feature_display_name};
use crate::mutations::IdMint;

use super::delete::{delete, MaterializedMember};
use super::ids::unique_constraint_id;
use super::{find_sketch, find_sketch_mut, materialize};

/// Whether a freeze pins what it froze (`fixed`, the default) or leaves it free.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum FreezeMode {
    #[default]
    Fixed,
    Free,
}

pub(super) fn is_projection(row: &Value) -> bool {
    row.get("kind").and_then(Value::as_str) == Some("projection")
}

/// A face projection is the projection with no `target` ref.
fn is_face_projection(row: &Value) -> bool {
    is_projection(row) && row.get("target").is_none()
}

pub(super) fn held_entity_id(row: &Value) -> Option<String> {
    let target = row.get("target")?.as_str()?;
    Some(target.strip_prefix('$').unwrap_or(target).to_string())
}

pub(super) fn member_ids(row: &Value) -> Vec<&str> {
    row.get("members")
        .and_then(Value::as_object)
        .map(|members| members.values().filter_map(Value::as_str).collect())
        .unwrap_or_default()
}

/// The default `initial` block of an entity kind, and its fixed param count
/// (None for the variable-size fit spline), from the entity registry.
fn entity_layout(kind: &str) -> Option<(Vec<f64>, Option<usize>)> {
    Some(match kind {
        "line" | "project" => (vec![0.0; 4], Some(4)),
        "circle" => (vec![0.0; 3], Some(3)),
        "arc" | "ellipse" => (vec![0.0; 5], Some(5)),
        "spline" => (vec![0.0; 8], Some(8)),
        "fit_spline" => (vec![0.0, 0.0, 1.0, 1.0], None),
        "point" => (vec![0.0; 2], Some(2)),
        _ => return None,
    })
}

fn fit_handle_count(handles: Option<&Value>) -> usize {
    match handles.and_then(Value::as_str) {
        Some("both") => 2,
        Some("start" | "end") => 1,
        _ => 0,
    }
}

/// `isProjectionPosition`: a stored block in the declared kind's own layout
/// that is not the registry default a never-resolved projection displays. A
/// point is the exception: its default is the sketch origin, a real place, so
/// any stored block of a point is a position.
pub(super) fn is_projection_position(
    stored: Option<&Value>,
    kind: &str,
    handles: Option<&Value>,
) -> bool {
    let Some(stored) = stored.and_then(Value::as_array) else {
        return false;
    };
    let Some((mut defaults, count)) = entity_layout(kind) else {
        return false;
    };
    let handle_count = fit_handle_count(handles);
    defaults.extend(std::iter::repeat_n(0.0, 2 * handle_count));
    let is_default = kind != "point"
        && stored.len() == defaults.len()
        && stored
            .iter()
            .zip(&defaults)
            .all(|(value, default)| value.as_f64() == Some(*default));
    if is_default {
        return false;
    }
    match count {
        Some(count) => stored.len() == count,
        None => {
            let fit_params = stored.len().saturating_sub(2 * handle_count);
            stored.len() >= 2 * handle_count && fit_params >= 4 && fit_params % 2 == 0
        }
    }
}

/// The refusal when a single-entity projection has no baked position to fix
/// (the hand-edited "left out of the profile" state). The remedy is deleting
/// the projection, which the text names.
fn position_problem(sketch: &Value, row: &Value, features: &[Value]) -> Option<String> {
    let cid = row.get("id").and_then(Value::as_str).unwrap_or_default();
    let name = constraint_display_name(sketch, cid).unwrap_or_else(|| "the projection".to_string());
    let Some(entity_id) = held_entity_id(row) else {
        return Some(format!(
            "{name} holds no entity; delete the projection instead"
        ));
    };
    let entity = sketch
        .get("entities")
        .and_then(Value::as_array)
        .and_then(|rows| {
            rows.iter()
                .find(|e| e.get("id").and_then(Value::as_str) == Some(entity_id.as_str()))
        });
    let entity_name =
        entity_display_name(sketch, &entity_id).unwrap_or_else(|| "the picked entity".to_string());
    let Some(entity) = entity else {
        return Some(format!(
            "{name} holds {entity_name}, which is not an entity of {}; delete the projection instead",
            feature_display_name(Some(sketch), features)
        ));
    };
    let kind = entity
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let stored = sketch
        .get("initial")
        .and_then(|initial| initial.get(&entity_id));
    if !is_projection_position(stored, kind, entity.get("handles")) {
        return Some(format!(
            "{name} holds {entity_name}, which has no position to freeze; delete the projection instead"
        ));
    }
    None
}

/// The member rows a face freeze may write: ids the constraint still owns and
/// has not excluded, each once, the same filter the delete path applies.
fn face_freeze_rows(row: &Value, materialize: &[MaterializedMember]) -> Vec<MaterializedMember> {
    let members = row.get("members").and_then(Value::as_object);
    let live = member_ids(row);
    let excluded: Vec<&str> = row
        .get("excluded")
        .and_then(Value::as_array)
        .map(|list| list.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    let mut rows: Vec<MaterializedMember> = Vec::new();
    for candidate in materialize {
        if !live.contains(&candidate.id.as_str()) {
            continue;
        }
        // The last token naming the id wins, as `new Map(entries)` keeps it.
        let token = members.and_then(|members| {
            members
                .iter()
                .filter(|(_, id)| id.as_str() == Some(candidate.id.as_str()))
                .map(|(token, _)| token.as_str())
                .next_back()
        });
        if token.is_some_and(|token| excluded.contains(&token)) {
            continue;
        }
        if !rows.iter().any(|kept| kept.id == candidate.id) {
            rows.push(candidate.clone());
        }
    }
    rows
}

fn push_fixed(feature: &mut Map<String, Value>, entity_id: &str, mint: &mut IdMint) {
    materialize(feature, &["constraints"]);
    let Some(constraints) = feature.get_mut("constraints").and_then(Value::as_array_mut) else {
        return;
    };
    let id = unique_constraint_id(constraints, "fixed", mint);
    let mut row = Map::new();
    row.insert("id".to_string(), Value::from(id));
    row.insert("kind".to_string(), Value::from("fixed"));
    row.insert("target".to_string(), Value::from(format!("${entity_id}")));
    constraints.push(Value::Object(row));
}

pub(crate) fn freeze_projection(
    doc: &mut Value,
    feature_id: &str,
    target: &str,
    mode: FreezeMode,
    rows: Option<&[MaterializedMember]>,
    mint: &mut IdMint,
) -> Result<(), Refusal> {
    // A stale feature id is a no-op, the contract every sketch reducer keeps.
    let Some(feature) = find_sketch(doc, feature_id) else {
        return Ok(());
    };
    let sketch = Value::Object(feature.clone());
    let features: Vec<Value> = doc
        .get("features")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let constraints: &[Value] = sketch
        .get("constraints")
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice);
    let local = format!("${target}");
    // A constraint id wins, because a face projection has no other spelling;
    // a held entity id and a face member id resolve through the rows.
    let resolved = constraints
        .iter()
        .find(|row| row.get("id").and_then(Value::as_str) == Some(target) && is_projection(row))
        .map(|row| (row, held_entity_id(row)))
        .or_else(|| {
            constraints
                .iter()
                .find(|row| {
                    is_projection(row) && row.get("target").and_then(Value::as_str) == Some(&local)
                })
                .map(|row| (row, Some(target.to_string())))
        })
        .or_else(|| {
            constraints
                .iter()
                .find(|row| is_face_projection(row) && member_ids(row).contains(&target))
                .map(|row| (row, None))
        });
    let Some((row, entity_id)) = resolved else {
        return Err(Refusal::refused(format!(
            "freeze_projection: that pick names no projection in {}; \
             pass a projected entity, a projection constraint, or one of its members",
            feature_display_name(Some(&sketch), &features)
        )));
    };
    let cid = row
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let tile = vec![format!("constraint:{feature_id}:{cid}")];

    if is_face_projection(row) {
        let frozen = face_freeze_rows(row, rows.unwrap_or(&[]));
        if frozen.is_empty() {
            let name = constraint_display_name(&sketch, &cid)
                .unwrap_or_else(|| "the projection".to_string());
            return Err(Refusal::refused(format!(
                "freeze_projection: {name} in {} has no solved member rows to freeze; \
                 rebuild the source, or delete the projection",
                feature_display_name(Some(&sketch), &features)
            )));
        }
        // The delete path writes the rows under their derived ids and removes
        // the constraint, so constraints already on a member keep working.
        delete(doc, &tile, Some(&frozen));
        if mode == FreezeMode::Fixed {
            if let Some(next) = find_sketch_mut(doc, feature_id) {
                for member in &frozen {
                    push_fixed(next, &member.id, mint);
                }
            }
        }
        return Ok(());
    }

    if let Some(problem) = position_problem(&sketch, row, &features) {
        return Err(Refusal::refused(format!("freeze_projection: {problem}")));
    }
    let entity_id = entity_id.or_else(|| held_entity_id(row));
    delete(doc, &tile, None);
    if mode == FreezeMode::Fixed {
        if let (Some(entity_id), Some(next)) = (entity_id, find_sketch_mut(doc, feature_id)) {
            push_fixed(next, &entity_id, mint);
        }
    }
    Ok(())
}
