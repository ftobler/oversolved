//! Sketch-row rungs: the line-distance operand order, the legacy projection
//! entity and the dead axis constraints.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{Map, Value};

use super::super::checks;
use super::super::tables::{is_point_like_entity_kind, resolve_vertex_ref};
use super::{features_mut, is_migratable_part, row_kind};

/// A sketch stored before the absent-plane Front default was removed gets the
/// Front plane written explicitly, so a saved document keeps the placement it
/// was solved on instead of becoming unplaced on reload.
pub(super) fn step_sketch_plane_front(doc: &mut Value, _logs: &mut Vec<String>) -> usize {
    if !is_migratable_part(doc) {
        return 0;
    }
    let Some(features) = features_mut(doc) else {
        return 0;
    };
    let mut written = 0;
    for feature in features.iter_mut() {
        let Value::Object(row) = feature else {
            continue;
        };
        if row_kind(row) != Some("sketch") {
            continue;
        }
        let needs_plane = match row.get("plane") {
            None => true,
            Some(Value::String(text)) => text.trim().is_empty(),
            Some(_) => false,
        };
        if needs_plane {
            row.insert(
                "plane".to_string(),
                Value::String("@builtin_plane_front".to_string()),
            );
            written += 1;
        }
    }
    written
}

/// Whether a sketch's plane query names one of the three canonical builtins.
/// Builtins keep their canonical frames under the world-up rule, so only a
/// non-builtin plane needs the legacy stamp to freeze its old axes.
fn is_builtin_plane_query(plane: &str) -> bool {
    let trimmed = plane.trim();
    if trimmed.is_empty() {
        return false;
    }
    let bare = trimmed.trim_start_matches(['@', '$']);
    matches!(
        bare,
        "builtin_plane_front"
            | "builtin_plane_top"
            | "builtin_plane_right"
            | "Front"
            | "Top"
            | "Right"
    )
}

/// Whether a derived plane feature's frame can depend on the in-plane axis
/// rule. Explicit point/line/edge modes build their axes from authored geometry
/// and are identical under both rules.
fn plane_depends_on_frame_rule(row: &Map<String, Value>) -> bool {
    // Before the version-3 canonical-params rung a plane definition is flat
    // on the feature row, so read the mode from either shape.
    let definition = row
        .get("definition")
        .and_then(Value::as_object)
        .unwrap_or(row);
    matches!(
        definition.get("mode").and_then(Value::as_str),
        Some("on_face" | "offset" | "plane_point" | "mid_plane" | "origin_rotation")
    )
}

/// A sketch saved before the world-up frame rule gets a legacy stamp when its
/// plane is not a builtin, so its stored local coordinates keep their old world
/// placement and horizontal/vertical meaning. A derived plane feature whose
/// frame depends on the rule is stamped too, keeping its old primary axes for
/// non-sketch consumers while new sketches still read the world-up frame.
pub(super) fn step_sketch_frame_legacy(doc: &mut Value, _logs: &mut Vec<String>) -> usize {
    if !is_migratable_part(doc) {
        return 0;
    }
    let Some(features) = features_mut(doc) else {
        return 0;
    };
    let mut stamped = 0;
    for feature in features.iter_mut() {
        let Value::Object(row) = feature else {
            continue;
        };
        let kind = row_kind(row);
        let sketch = kind == Some("sketch");
        if !sketch && !(kind == Some("plane") && plane_depends_on_frame_rule(row)) {
            continue;
        }
        if row.contains_key("frame_rule") {
            continue;
        }
        if sketch {
            let Some(plane) = row.get("plane").and_then(Value::as_str) else {
                continue;
            };
            // A blank plane is unplaced: there is no old frame to freeze.
            if plane.trim().is_empty() || is_builtin_plane_query(plane) {
                continue;
            }
        }
        row.insert(
            "frame_rule".to_string(),
            Value::String("legacy".to_string()),
        );
        stamped += 1;
    }
    stamped
}

/// A point-first `line_distance` rewritten to line-first, the order the solver
/// reads.
pub(super) fn step_line_distance_operand_order(doc: &mut Value, _logs: &mut Vec<String>) -> usize {
    if !is_migratable_part(doc) {
        return 0;
    }
    let Some(features) = features_mut(doc) else {
        return 0;
    };
    let mut rewritten = 0;
    for feature in features.iter_mut() {
        let Value::Object(row) = feature else {
            continue;
        };
        if row_kind(row) != Some("sketch") {
            continue;
        }
        let mut ids = BTreeSet::new();
        let mut kinds: BTreeMap<String, String> = BTreeMap::new();
        if let Some(entities) = row.get("entities").and_then(Value::as_array) {
            for entity in entities {
                let Some(entity) = entity.as_object() else {
                    continue;
                };
                if let (Some(id), Some(kind)) = (
                    entity.get("id").and_then(Value::as_str),
                    entity.get("kind").and_then(Value::as_str),
                ) {
                    ids.insert(id.to_string());
                    kinds.insert(id.to_string(), kind.to_string());
                }
            }
        }
        let Some(constraints) = row.get_mut("constraints").and_then(Value::as_array_mut) else {
            continue;
        };
        for constraint in constraints.iter_mut() {
            let Value::Object(constraint) = constraint else {
                continue;
            };
            if constraint.get("kind").and_then(Value::as_str) != Some("line_distance") {
                continue;
            }
            let (Some(a), Some(b)) = (constraint.get("a").cloned(), constraint.get("b").cloned())
            else {
                continue;
            };
            let a_point = is_external_xy(&a)
                || a.as_str() == Some("@builtin_origin")
                || resolve_vertex_ref(&ids, &a).is_some_and(|resolved| {
                    resolved.point.is_some()
                        || is_point_like_entity_kind(
                            kinds.get(&resolved.entity).map(String::as_str),
                        )
                });
            let b_line = resolve_vertex_ref(&ids, &b).is_some_and(|resolved| {
                resolved.point.is_none()
                    && kinds.get(&resolved.entity).map(String::as_str) == Some("line")
            });
            if !a_point || !b_line {
                continue;
            }
            constraint.insert("a".to_string(), b);
            constraint.insert("b".to_string(), a);
            rewritten += 1;
        }
    }
    rewritten
}

fn is_external_xy(reference: &Value) -> bool {
    reference
        .as_object()
        .and_then(|operand| operand.get("external_xy"))
        .is_some_and(Value::is_array)
}

const BASE_KIND_MIGRATION: [(&str, &str); 6] = [
    ("projected_line", "line"),
    ("projected_circle", "circle"),
    ("projected_arc", "arc"),
    ("projected_point", "point"),
    ("projected_ellipse", "ellipse"),
    ("projected_spline", "spline"),
];

/// A v5 projection-as-entity source becomes a plain entity plus a `projection`
/// constraint holding it.
pub(super) fn step_projection_constraint(doc: &mut Value, _logs: &mut Vec<String>) -> usize {
    if !is_migratable_part(doc) {
        return 0;
    }
    let Some(features) = features_mut(doc) else {
        return 0;
    };
    let mut rewritten = 0;
    for feature in features.iter_mut() {
        let Value::Object(row) = feature else {
            continue;
        };
        if row_kind(row) != Some("sketch") {
            continue;
        }
        if let Some(entities) = row.get_mut("entities").and_then(Value::as_array_mut) {
            for entity in entities.iter_mut() {
                let Value::Object(entity) = entity else {
                    continue;
                };
                let Some(kind) = entity.get("kind").and_then(Value::as_str) else {
                    continue;
                };
                let Some((_, base)) = BASE_KIND_MIGRATION.iter().find(|(from, _)| *from == kind)
                else {
                    continue;
                };
                entity.insert("kind".to_string(), Value::String((*base).to_string()));
                rewritten += 1;
            }
        }
        let entity_count = row
            .get("entities")
            .and_then(Value::as_array)
            .map_or(0, Vec::len);
        for index in 0..entity_count {
            let source = {
                let Some(entities) = row.get_mut("entities").and_then(Value::as_array_mut) else {
                    break;
                };
                let Value::Object(entity) = &mut entities[index] else {
                    continue;
                };
                match entity.get("source") {
                    None | Some(Value::Null) => continue,
                    Some(Value::String(text)) if text.is_empty() => continue,
                    Some(source) => {
                        let source = source.clone();
                        entity.shift_remove("source");
                        source
                    }
                }
            };
            if let Some(text) = source.as_str() {
                if text.starts_with('$') {
                    rewritten += 1;
                    continue;
                }
            }
            if !row.get("constraints").is_some_and(Value::is_array) {
                row.insert("constraints".to_string(), Value::Array(Vec::new()));
            }
            let entity_id = row
                .get("entities")
                .and_then(Value::as_array)
                .and_then(|entities| entities.get(index))
                .and_then(|entity| entity.get("id"))
                .cloned()
                .unwrap_or(Value::Null);
            let Some(constraints) = row.get_mut("constraints").and_then(Value::as_array_mut) else {
                continue;
            };
            let mut existing = constraints
                .iter()
                .filter_map(|constraint| constraint.get("id").and_then(Value::as_str))
                .map(str::to_string)
                .collect::<BTreeSet<_>>();
            let mut constraint_id = format!("proj_{}", checks::js_string(&entity_id));
            if existing.contains(&constraint_id) {
                let mut counter = 2;
                while existing.contains(&format!("{constraint_id}_{counter}")) {
                    counter += 1;
                }
                constraint_id = format!("{constraint_id}_{counter}");
            }
            existing.insert(constraint_id.clone());
            let mut constraint = Map::new();
            constraint.insert("id".to_string(), Value::String(constraint_id));
            constraint.insert("kind".to_string(), Value::String("projection".to_string()));
            constraint.insert(
                "target".to_string(),
                Value::String(format!("${}", checks::js_string(&entity_id))),
            );
            constraint.insert(
                "source".to_string(),
                Value::String(checks::js_string(&source)),
            );
            constraints.push(Value::Object(constraint));
            rewritten += 1;
        }
    }
    rewritten
}

/// horizontal/vertical constraints whose two-point form references a whole
/// non-point entity: the residual is degenerate and already satisfied.
pub(super) fn step_drop_dead_axis_constraints(doc: &mut Value, _logs: &mut Vec<String>) -> usize {
    if !is_migratable_part(doc) {
        return 0;
    }
    let Some(features) = features_mut(doc) else {
        return 0;
    };
    let mut removed = 0;
    for feature in features.iter_mut() {
        let Value::Object(row) = feature else {
            continue;
        };
        if row_kind(row) != Some("sketch") {
            continue;
        }
        let mut kinds: BTreeMap<String, String> = BTreeMap::new();
        if let Some(entities) = row.get("entities").and_then(Value::as_array) {
            for entity in entities {
                let Some(entity) = entity.as_object() else {
                    continue;
                };
                if let (Some(id), Some(kind)) = (
                    entity.get("id").and_then(Value::as_str),
                    entity.get("kind").and_then(Value::as_str),
                ) {
                    kinds.insert(id.to_string(), kind.to_string());
                }
            }
        }
        let Some(constraints) = row.get_mut("constraints").and_then(Value::as_array_mut) else {
            continue;
        };
        let before = constraints.len();
        constraints.retain(|constraint| {
            let Some(constraint) = constraint.as_object() else {
                return true;
            };
            let kind = constraint.get("kind").and_then(Value::as_str);
            if !matches!(kind, Some("horizontal" | "vertical")) {
                return true;
            }
            let (Some(a), Some(b)) = (constraint.get("a"), constraint.get("b")) else {
                return true;
            };
            is_point_operand(a, &kinds) && is_point_operand(b, &kinds)
        });
        removed += before - constraints.len();
    }
    removed
}

fn is_point_operand(reference: &Value, kinds: &BTreeMap<String, String>) -> bool {
    let Some(text) = reference.as_str() else {
        return false;
    };
    if text.starts_with('@') {
        return true;
    }
    let Some(bare) = text.strip_prefix('$') else {
        return false;
    };
    if let Some(kind) = kinds.get(bare) {
        return kind == "point";
    }
    for key in vertex_suffixes() {
        if bare.len() > key.len() && bare.ends_with(&key) {
            let entity = &bare[..bare.len() - key.len()];
            if kinds.contains_key(entity) {
                return true;
            }
        }
    }
    false
}

fn vertex_suffixes() -> Vec<String> {
    let mut keys = [
        "start", "end", "center", "xy", "major1", "major2", "minor1", "minor2", "c1", "c2",
    ]
    .iter()
    .map(|key| (*key).to_string())
    .collect::<Vec<_>>();
    for index in 1..=62 {
        keys.push(format!("fit{index}"));
    }
    keys
}
