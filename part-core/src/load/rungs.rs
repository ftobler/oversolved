//! The migration rungs, in the order `persistence/docSchema.ts` ran them, plus
//! the every-load cleanup the part loader applied after the ladder.
//!
//! Each rung mutates the raw `Value` in place and returns how many things it
//! rewrote, so the caller can report what was healed. Rungs run before
//! validation, on documents that may be malformed, so each narrows what it
//! touches and skips anything that does not have the shape it heals: a garbage
//! document reaches the validator untouched and is refused there.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{Map, Value};

use super::checks::{
    self, feature_def_subkey, is_point_like_entity_kind, is_record_list, normalize_mate_limit_deg,
    resolve_vertex_ref, CURRENT_DOC_VERSION, MAX_FEATURES, MAX_FEATURE_LIST,
};

type Step = fn(&mut Value, &mut Vec<String>) -> usize;

/// The rungs in run order, with the version each brings a document up to.
const STEPS: [(&str, u32, Step); 12] = [
    ("pattern-source-features", 8, step_pattern_source_features),
    ("pattern-split", 9, step_pattern_split),
    (
        "instance-pattern-targets",
        10,
        step_instance_pattern_targets,
    ),
    (
        "line-distance-operand-order",
        7,
        step_line_distance_operand_order,
    ),
    ("projection-constraint", 6, step_projection_constraint),
    ("mate-limit-degrees", 5, step_mate_limit_degrees),
    (
        "mate-offset-plus-convention",
        4,
        step_mate_offset_plus_convention,
    ),
    ("canonical-feature-params", 3, step_canonical_feature_params),
    ("feature-refs-absolute", 3, step_feature_refs_absolute),
    (
        "drop-dead-axis-constraints",
        2,
        step_drop_dead_axis_constraints,
    ),
    ("plural-body-picks", 2, step_plural_part_picks),
    (
        "drop-redundant-inline-step-payload",
        2,
        step_drop_redundant_inline_step_payload,
    ),
];

/// Run the ladder from `from_version`; returns the ids of the rungs that changed
/// something, in run order.
pub(crate) fn migrate(doc: &mut Value, from_version: f64, logs: &mut Vec<String>) -> Vec<String> {
    let mut applied = Vec::new();
    for (id, to, apply) in STEPS {
        if from_version >= f64::from(to) {
            continue;
        }
        if apply(doc, logs) > 0 {
            applied.push(id.to_string());
        }
    }
    applied
}

/// The rung ids in run order, for the golden fixture set. A rung without a
/// fixture is a hole in the ratchet, so the golden test walks this list.
#[cfg(test)]
pub(crate) fn rung_ids() -> Vec<&'static str> {
    STEPS.iter().map(|(id, _, _)| *id).collect()
}

/// Run one rung by id over a value. The golden test drives the same function the
/// ladder does, one rung at a time, so a fixture pins the rung rather than the
/// ladder's whole output.
#[cfg(test)]
pub(crate) fn apply_rung(id: &str, doc: &mut Value, logs: &mut Vec<String>) -> Option<usize> {
    STEPS
        .iter()
        .find(|(step_id, _, _)| *step_id == id)
        .map(|(_, _, apply)| apply(doc, logs))
}

fn features_mut(doc: &mut Value) -> Option<&mut Vec<Value>> {
    doc.get_mut("features").and_then(Value::as_array_mut)
}

fn row_kind(row: &Map<String, Value>) -> Option<&str> {
    row.get("kind").and_then(Value::as_str)
}

/// The shape the part-document heals share: a features list of mappings, with
/// the two nested lists `drop_dead_axis_constraints` walks.
fn is_migratable_part(doc: &Value) -> bool {
    let Some(features) = doc.get("features") else {
        return true;
    };
    if !is_record_list(features, MAX_FEATURES) {
        return false;
    }
    for feature in features.as_array().into_iter().flatten() {
        let Some(row) = feature.as_object() else {
            return false;
        };
        for key in ["entities", "constraints"] {
            if let Some(value) = row.get(key) {
                if !is_record_list(value, MAX_FEATURE_LIST) {
                    return false;
                }
            }
        }
        for key in ["transform", "delete_body"] {
            if let Some(value) = row.get(key) {
                if !value.is_object() {
                    return false;
                }
            }
        }
    }
    true
}

/// A retired `source_feature` scalar folded into `source_features`, the list a
/// pattern now carries. A stale scalar beside a real list is dropped.
fn step_pattern_source_features(doc: &mut Value, _logs: &mut Vec<String>) -> usize {
    let Some(features) = features_mut(doc) else {
        return 0;
    };
    let mut rewritten = 0;
    for feature in features.iter_mut() {
        let Value::Object(row) = feature else {
            continue;
        };
        if row_kind(row) != Some("pattern") {
            continue;
        }
        let Some(Value::Object(sub)) = row.get_mut("pattern") else {
            continue;
        };
        if sub.get("source_features").is_some_and(Value::is_array) {
            if sub.remove("source_feature").is_some() {
                rewritten += 1;
            }
            continue;
        }
        let Some(scalar) = sub.get("source_feature").and_then(Value::as_str) else {
            continue;
        };
        let list = if scalar.is_empty() {
            Vec::new()
        } else {
            vec![Value::String(scalar.to_string())]
        };
        sub.insert("source_features".to_string(), Value::Array(list));
        sub.remove("source_feature");
        rewritten += 1;
    }
    rewritten
}

const SOURCE_FIELDS: [&str; 6] = [
    "subject",
    "source_body",
    "operation",
    "source_features",
    "source_feature",
    "target_body",
];
const DIRECTION_1_FIELDS: [&str; 6] = [
    "count",
    "centered",
    "pitch",
    "direction",
    "direction_query",
    "invert",
];
const CIRCULAR_FIELDS: [&str; 8] = [
    "count",
    "centered",
    "angle",
    "equal_spacing",
    "axis",
    "axis_origin",
    "axis_direction",
    "invert_axis",
];

fn pick(from: &Map<String, Value>, keys: &[&str]) -> Map<String, Value> {
    let mut out = Map::new();
    for key in keys {
        if let Some(value) = from.get(*key) {
            out.insert((*key).to_string(), value.clone());
        }
    }
    out
}

/// The retired single `pattern` kind split into the linear or circular kind it
/// means.
fn split_pattern_def(legacy: &Map<String, Value>) -> (String, Map<String, Value>) {
    let mut def = pick(legacy, &SOURCE_FIELDS);
    let mode = legacy
        .get("mode")
        .and_then(Value::as_str)
        .unwrap_or("linear");
    if mode == "circular" {
        def.extend(pick(legacy, &CIRCULAR_FIELDS));
        if let Some(skip) = legacy.get("skip") {
            let filtered = match skip {
                Value::Array(entries) => {
                    Value::Array(entries.iter().filter(|e| e.is_number()).cloned().collect())
                }
                other => other.clone(),
            };
            def.insert("skip".to_string(), filtered);
        }
        match legacy.get("step_angle") {
            None | Some(Value::Null) => {
                def.insert("angle".to_string(), Value::from(360));
                def.insert("equal_spacing".to_string(), Value::Bool(true));
            }
            Some(step) => {
                def.insert("angle".to_string(), step.clone());
                def.insert("equal_spacing".to_string(), Value::Bool(false));
            }
        }
        return ("circular_pattern".to_string(), def);
    }
    if mode != "rectangular" {
        def.extend(pick(legacy, &DIRECTION_1_FIELDS));
    }
    if let Some(skip) = legacy.get("skip") {
        def.insert("skip".to_string(), skip.clone());
    }
    if mode == "rectangular" {
        def.insert("second_direction".to_string(), Value::Bool(true));
        let axis2 = [
            ("count_2", "count_y"),
            ("centered_2", "centered_y"),
            ("pitch_2", "pitch_y"),
            ("direction_2", "direction_y"),
            ("direction_2_query", "direction_y_query"),
            ("invert_2", "invert_y"),
        ];
        for (key, legacy_key) in axis2 {
            if let Some(value) = legacy.get(legacy_key) {
                def.insert(key.to_string(), value.clone());
            }
        }
        let axis1 = [
            ("count", "count_x"),
            ("centered", "centered_x"),
            ("pitch", "pitch_x"),
            ("direction", "direction_x"),
            ("direction_query", "direction_x_query"),
            ("invert", "invert_x"),
        ];
        for (key, legacy_key) in axis1 {
            if let Some(value) = legacy.get(legacy_key) {
                def.insert(key.to_string(), value.clone());
            }
        }
    }
    ("linear_pattern".to_string(), def)
}

fn step_pattern_split(doc: &mut Value, _logs: &mut Vec<String>) -> usize {
    if !is_migratable_part(doc) {
        return 0;
    }
    let Some(features) = features_mut(doc) else {
        return 0;
    };
    let mut split = 0;
    for feature in features.iter_mut() {
        let Value::Object(row) = feature else {
            continue;
        };
        if row_kind(row) != Some("pattern") {
            continue;
        }
        let Some(Value::Object(legacy)) = row.get("pattern") else {
            continue;
        };
        let (kind, def) = split_pattern_def(legacy);
        row.remove("pattern");
        row.insert("kind".to_string(), Value::String(kind.clone()));
        row.insert(kind, Value::Object(def));
        split += 1;
    }
    split
}

/// The instance pattern's retired `sketch` folded into its leading target.
fn step_instance_pattern_targets(doc: &mut Value, _logs: &mut Vec<String>) -> usize {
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
        if row_kind(row) != Some("instance_pattern") {
            continue;
        }
        let Some(Value::Object(sub)) = row.get_mut("instance_pattern") else {
            continue;
        };
        let Some(sketch) = sub.get("sketch").and_then(Value::as_str) else {
            continue;
        };
        let sketch = sketch.to_string();
        let mut list = match sub.get("targets") {
            Some(Value::Array(targets)) => targets
                .iter()
                .filter(|target| target.as_str() != Some(sketch.as_str()))
                .cloned()
                .collect::<Vec<_>>(),
            _ => Vec::new(),
        };
        let had_targets = sub.get("targets").is_some_and(Value::is_array);
        sub.remove("sketch");
        if !sketch.is_empty() {
            list.insert(0, Value::String(sketch));
            sub.insert("targets".to_string(), Value::Array(list));
        } else if had_targets {
            sub.insert("targets".to_string(), Value::Array(list));
        }
        rewritten += 1;
    }
    rewritten
}

/// A point-first `line_distance` rewritten to line-first, the order the solver
/// reads.
fn step_line_distance_operand_order(doc: &mut Value, _logs: &mut Vec<String>) -> usize {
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
fn step_projection_constraint(doc: &mut Value, _logs: &mut Vec<String>) -> usize {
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
                        entity.remove("source");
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

/// A rotating joint's authored degree pair folded once into the solver's signed
/// roll coordinate.
fn step_mate_limit_degrees(doc: &mut Value, _logs: &mut Vec<String>) -> usize {
    let Some(features) = doc.get_mut("features").and_then(Value::as_array_mut) else {
        return 0;
    };
    if features.len() > MAX_FEATURES || !features.iter().all(Value::is_object) {
        return 0;
    }
    let mut rewritten = 0;
    for feature in features.iter_mut() {
        let Value::Object(row) = feature else {
            continue;
        };
        if row_kind(row) != Some("mate") {
            continue;
        }
        let Some(Value::Object(mate)) = row.get_mut("mate") else {
            continue;
        };
        if mate.get("kind").and_then(Value::as_str) != Some("rotating") {
            continue;
        }
        let (Some(min), Some(max)) = (
            mate.get("limit_min").and_then(Value::as_f64),
            mate.get("limit_max").and_then(Value::as_f64),
        ) else {
            continue;
        };
        if max - min >= 360.0 {
            continue;
        }
        let folded_min = normalize_mate_limit_deg(min);
        let folded_max = normalize_mate_limit_deg(max);
        if folded_min > folded_max {
            continue;
        }
        if folded_min != min {
            mate.insert("limit_min".to_string(), checks::number_value(folded_min));
            rewritten += 1;
        }
        if folded_max != max {
            mate.insert("limit_max".to_string(), checks::number_value(folded_max));
            rewritten += 1;
        }
    }
    rewritten
}

/// A stored fixed-mate offset flipped from the old minus convention to plus.
/// Not idempotent, so a flip stamps the document with the current version.
fn step_mate_offset_plus_convention(doc: &mut Value, _logs: &mut Vec<String>) -> usize {
    let flips = match doc.get("kind") {
        Some(Value::String(kind)) => kind == "assembly",
        Some(_) => false,
        None => doc
            .get("features")
            .and_then(Value::as_array)
            .is_some_and(|features| {
                features
                    .iter()
                    .any(|feature| feature.get("kind").and_then(Value::as_str) == Some("mate"))
            }),
    };
    if !flips {
        return 0;
    }
    let Some(features) = doc.get_mut("features").and_then(Value::as_array_mut) else {
        return 0;
    };
    if features.len() > MAX_FEATURES || !features.iter().all(Value::is_object) {
        return 0;
    }
    let mut flipped = 0;
    for feature in features.iter_mut() {
        let Value::Object(row) = feature else {
            continue;
        };
        if row_kind(row) != Some("mate") {
            continue;
        }
        let Some(Value::Object(mate)) = row.get_mut("mate") else {
            continue;
        };
        if mate.get("kind").and_then(Value::as_str) != Some("fixed") {
            continue;
        }
        if negate_mate_offset(mate) {
            flipped += 1;
        }
    }
    if flipped > 0 {
        doc["version"] = Value::from(CURRENT_DOC_VERSION);
    }
    flipped
}

fn negate_mate_offset(mate: &mut Map<String, Value>) -> bool {
    let Some(offset) = mate.get("offset").cloned() else {
        return false;
    };
    match offset {
        Value::Number(_) => {
            let value = offset.as_f64().unwrap_or_default();
            mate.insert(
                "offset".to_string(),
                checks::number_value(negate_number(value)),
            );
            true
        }
        Value::String(text) => {
            mate.insert("offset".to_string(), Value::String(format!("-({text})")));
            true
        }
        Value::Object(mut components) => {
            let mut touched = false;
            for component in ["x", "y", "z"] {
                match components.get(component).cloned() {
                    Some(Value::Number(_)) => {
                        let value = components[component].as_f64().unwrap_or_default();
                        components.insert(
                            component.to_string(),
                            checks::number_value(negate_number(value)),
                        );
                        touched = true;
                    }
                    Some(Value::String(text)) => {
                        components
                            .insert(component.to_string(), Value::String(format!("-({text})")));
                        touched = true;
                    }
                    _ => {}
                }
            }
            mate.insert("offset".to_string(), Value::Object(components));
            touched
        }
        _ => false,
    }
}

fn negate_number(value: f64) -> f64 {
    if value == 0.0 {
        0.0
    } else {
        -value
    }
}

/// Every non-base flat field moved into its kind's sub-def, where the solver
/// adapter reads it. Flat wins on conflict; the shadowed value is logged.
fn step_canonical_feature_params(doc: &mut Value, logs: &mut Vec<String>) -> usize {
    let Some(features) = doc.get_mut("features").and_then(Value::as_array_mut) else {
        return 0;
    };
    let mut moved = 0;
    for feature in features.iter_mut() {
        let Value::Object(row) = feature else {
            continue;
        };
        let Some(kind) = row.get("kind").and_then(Value::as_str).map(str::to_string) else {
            continue;
        };
        let Some(sub_key) = feature_def_subkey(&kind) else {
            continue;
        };
        let flat: Vec<String> = row
            .keys()
            .filter(|key| {
                !matches!(
                    key.as_str(),
                    "id" | "kind" | "label" | "visible" | "suppressed"
                ) && key.as_str() != sub_key
            })
            .cloned()
            .collect();
        if flat.is_empty() {
            continue;
        }
        let mut sub = match row.get(sub_key) {
            Some(Value::Object(existing)) => existing.clone(),
            _ => Map::new(),
        };
        let mut dropped = Vec::new();
        for key in flat {
            let value = row.get(&key).cloned().unwrap_or(Value::Null);
            if let Some(existing) = sub.get(&key) {
                if checks::js_json(existing) != checks::js_json(&value) {
                    dropped.push(format!("{kind}.{key}"));
                }
            }
            sub.insert(key.clone(), value);
            row.remove(&key);
        }
        row.insert(sub_key.to_string(), Value::Object(sub));
        moved += 1;
        if !dropped.is_empty() {
            logs.push(format!(
                "docSchema: flat params moved into the sub-def, overriding the nested value: {}",
                dropped.join(", ")
            ));
        }
    }
    moved
}

/// A feature-level ref in the legacy `$id` spelling rewritten to the canonical
/// `@id`, when the bare id names a feature in this document.
fn step_feature_refs_absolute(doc: &mut Value, _logs: &mut Vec<String>) -> usize {
    let Some(features) = doc.get_mut("features").and_then(Value::as_array_mut) else {
        return 0;
    };
    let known: BTreeSet<String> = features
        .iter()
        .filter_map(|feature| feature.get("id").and_then(Value::as_str))
        .map(str::to_string)
        .collect();
    let mut rewritten = 0;
    for feature in features.iter_mut() {
        let Value::Object(row) = feature else {
            continue;
        };
        let Some(kind) = row.get("kind").and_then(Value::as_str) else {
            continue;
        };
        let Some(sub_key) = feature_def_subkey(kind) else {
            continue;
        };
        let Some(sub) = row.get(sub_key) else {
            continue;
        };
        let (value, count) = rewrite_feature_refs(sub, &known);
        if count > 0 {
            row.insert(sub_key.to_string(), value);
            rewritten += 1;
        }
    }
    rewritten
}

fn rewrite_feature_refs(value: &Value, known: &BTreeSet<String>) -> (Value, usize) {
    match value {
        Value::String(text) => match feature_ref_id(text) {
            Some(id) if text.starts_with('$') && known.contains(&id) => {
                (Value::String(format!("@{id}")), 1)
            }
            _ => (value.clone(), 0),
        },
        Value::Array(list) => {
            if list.len() > MAX_FEATURE_LIST {
                return (value.clone(), 0);
            }
            let mut count = 0;
            let out = list
                .iter()
                .map(|entry| {
                    let (entry, added) = rewrite_feature_refs(entry, known);
                    count += added;
                    entry
                })
                .collect::<Vec<_>>();
            if count > 0 {
                (Value::Array(out), count)
            } else {
                (value.clone(), 0)
            }
        }
        Value::Object(map) => {
            let mut count = 0;
            let mut changed = false;
            let mut out = Map::new();
            for (key, entry) in map {
                let (rewritten, added) = rewrite_feature_refs(entry, known);
                count += added;
                if &rewritten != entry {
                    changed = true;
                }
                out.insert(key.clone(), rewritten);
            }
            if changed {
                (Value::Object(out), count)
            } else {
                (value.clone(), 0)
            }
        }
        _ => (value.clone(), 0),
    }
}

/// The feature id a feature-level reference names, or null for every other ref
/// form.
fn feature_ref_id(reference: &str) -> Option<String> {
    let sigil = reference.chars().next()?;
    if sigil != '@' && sigil != '$' {
        return None;
    }
    let part = &reference[sigil.len_utf8()..];
    if part.is_empty() || part.contains('/') {
        return None;
    }
    if sigil == '$' && part.contains('.') {
        return None;
    }
    Some(part.to_string())
}

/// horizontal/vertical constraints whose two-point form references a whole
/// non-point entity: the residual is degenerate and already satisfied.
fn step_drop_dead_axis_constraints(doc: &mut Value, _logs: &mut Vec<String>) -> usize {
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

/// The singular `body` pick folded into the plural `bodies` list.
fn step_plural_part_picks(doc: &mut Value, _logs: &mut Vec<String>) -> usize {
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
        let Some(sub_key) = row_kind(row).and_then(|kind| match kind {
            "transform" => Some("transform"),
            "delete_body" => Some("delete_body"),
            _ => None,
        }) else {
            continue;
        };
        let Some(Value::Object(sub)) = row.get_mut(sub_key) else {
            continue;
        };
        if !sub.get("bodies").is_some_and(Value::is_array) {
            if let Some(body) = sub.get("body").and_then(Value::as_str) {
                let bodies = if body.is_empty() {
                    Vec::new()
                } else {
                    vec![Value::String(body.to_string())]
                };
                sub.insert("bodies".to_string(), Value::Array(bodies));
                rewritten += 1;
            }
        }
        sub.remove("body");
    }
    rewritten
}

/// A stored inline STEP payload dropped when the file registry already holds the
/// bytes. Only the pair is redundant; a payload with no `file_id` is left for
/// the workspace migration, which is the only half that can store its bytes.
fn step_drop_redundant_inline_step_payload(doc: &mut Value, _logs: &mut Vec<String>) -> usize {
    let Some(features) = doc.get_mut("features").and_then(Value::as_array_mut) else {
        return 0;
    };
    if features.len() > MAX_FEATURES || !features.iter().all(Value::is_object) {
        return 0;
    }
    let mut dropped = 0;
    for feature in features.iter_mut() {
        let Value::Object(row) = feature else {
            continue;
        };
        if row_kind(row) != Some("import_step") {
            continue;
        }
        let has_file = row
            .get("file_id")
            .and_then(Value::as_str)
            .is_some_and(|file| !file.is_empty());
        if !has_file {
            continue;
        }
        let has_payload = row
            .get("file_data")
            .and_then(Value::as_str)
            .is_some_and(|data| !data.is_empty());
        if has_payload {
            row.remove("file_data");
            dropped += 1;
        }
    }
    dropped
}

/// A through_all cut stores no distance; a stale one is dropped on every load,
/// including a current-stamped document. An empty `taper` or `twist` is the
/// documented clear, so the loaded document reads as if the key was never
/// authored (the TypeScript loader dropped the pair during its def check).
pub(crate) fn normalize_part_value(doc: &mut Value) {
    normalize_through_all_distance(doc);
    let Some(features) = doc.get_mut("features").and_then(Value::as_array_mut) else {
        return;
    };
    for feature in features.iter_mut() {
        let Value::Object(row) = feature else {
            continue;
        };
        if row_kind(row) != Some("extrude") {
            continue;
        }
        let Some(Value::Object(sub)) = row.get_mut("extrude") else {
            continue;
        };
        for key in ["taper", "twist"] {
            if sub.get(key).and_then(Value::as_str) == Some("") {
                sub.remove(key);
            }
        }
    }
}

pub(crate) fn normalize_through_all_distance(doc: &mut Value) {
    let Some(features) = doc.get_mut("features").and_then(Value::as_array_mut) else {
        return;
    };
    for feature in features.iter_mut() {
        let Value::Object(row) = feature else {
            continue;
        };
        if row_kind(row) != Some("extrude") {
            continue;
        }
        let Some(Value::Object(sub)) = row.get_mut("extrude") else {
            continue;
        };
        if sub.get("termination").and_then(Value::as_str) != Some("through_all") {
            continue;
        }
        if !sub.contains_key("distance") && !sub.contains_key("depth") {
            continue;
        }
        sub.remove("distance");
        sub.remove("depth");
    }
}
