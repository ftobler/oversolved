//! The migration rungs, in the order `persistence/docSchema.ts` ran them, plus
//! the every-load cleanup the part loader applied after the ladder.
//!
//! Each rung mutates the raw `Value` in place and returns how many things it
//! rewrote, so the caller can report what was healed. Rungs run before
//! validation, on documents that may be malformed, so each narrows what it
//! touches and skips anything that does not have the shape it heals: a garbage
//! document reaches the validator untouched and is refused there.

use std::collections::BTreeSet;

use serde_json::{Map, Value};

mod assembly;
mod sketch;

use assembly::{step_mate_limit_degrees, step_mate_offset_plus_convention};
use sketch::{
    step_drop_dead_axis_constraints, step_line_distance_operand_order, step_projection_constraint,
    step_sketch_frame_legacy, step_sketch_plane_front,
};

use super::checks::{self, is_record_list, MAX_FEATURES, MAX_FEATURE_LIST};
use super::tables::feature_def_subkey;

type Step = fn(&mut Value, &mut Vec<String>) -> usize;

/// The rungs in run order, with the version each brings a document up to.
const STEPS: [(&str, u32, Step); 14] = [
    ("sketch-plane-front", 11, step_sketch_plane_front),
    ("sketch-frame-legacy", 12, step_sketch_frame_legacy),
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

/// True when a document at `from_version` is behind a rung that targets `to`.
fn is_behind(from_version: f64, to: u32) -> bool {
    from_version < f64::from(to)
}

/// Run the ladder from `from_version`; returns the ids of the rungs that changed
/// something, in run order.
pub(crate) fn migrate(doc: &mut Value, from_version: f64, logs: &mut Vec<String>) -> Vec<String> {
    let mut applied = Vec::new();
    for (id, to, apply) in STEPS {
        if !is_behind(from_version, to) {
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

/// The version a rung brings a document up to, for the fixture's own `to`.
#[cfg(test)]
pub(crate) fn rung_version(id: &str) -> Option<u32> {
    STEPS
        .iter()
        .find(|(step_id, _, _)| *step_id == id)
        .map(|(_, to, _)| *to)
}

/// The rungs a document at `from_version` runs, in order. The golden test pins
/// this against a literal table so a moved `to` cannot silently change which
/// documents a rung heals.
#[cfg(test)]
pub(crate) fn rungs_behind(from_version: f64) -> Vec<&'static str> {
    STEPS
        .iter()
        .filter(|(_, to, _)| is_behind(from_version, *to))
        .map(|(id, _, _)| *id)
        .collect()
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
        if row_kind(row) != Some("pattern") {
            continue;
        }
        let Some(Value::Object(sub)) = row.get_mut("pattern") else {
            continue;
        };
        if sub.get("source_features").is_some_and(Value::is_array) {
            if sub.shift_remove("source_feature").is_some() {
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
        sub.shift_remove("source_feature");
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
/// means. The `add_pattern` alias reducer calls it too, so an aliased row and a
/// migrated one are the same bytes.
pub(crate) fn split_pattern_def(legacy: &Map<String, Value>) -> (String, Map<String, Value>) {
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
        row.shift_remove("pattern");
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
        sub.shift_remove("sketch");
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

/// Every non-base flat field moved into its kind's sub-def, where the solver
/// adapter reads it. Flat wins on conflict; the shadowed value is logged.
fn step_canonical_feature_params(doc: &mut Value, logs: &mut Vec<String>) -> usize {
    if !is_migratable_part(doc) {
        return 0;
    }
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
                    "id" | "kind" | "label" | "visible" | "suppressed" | "frame_rule"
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
            row.shift_remove(&key);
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
    if !is_migratable_part(doc) {
        return 0;
    }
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
        sub.shift_remove("body");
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
            row.shift_remove("file_data");
            dropped += 1;
        }
    }
    dropped
}

/// Drop a stored `edit_frame` the app could not draw with. It is a display
/// hint, never authored intent, so a wrong arity, a non-finite number or a
/// matrix that is not a proper rotation is dropped instead of refusing the
/// document. A row of any other kind does not own the field and loses it too,
/// so the gate and the typed mirror agree on where the key may appear.
pub(crate) fn sanitize_edit_frames(doc: &mut Value) -> usize {
    let Some(features) = doc.get_mut("features").and_then(Value::as_array_mut) else {
        return 0;
    };
    let mut dropped = 0;
    for feature in features {
        let Some(row) = feature.as_object_mut() else {
            continue;
        };
        if row.get("kind").and_then(Value::as_str) != Some("sketch") {
            if row.shift_remove("edit_frame").is_some() {
                dropped += 1;
            }
            continue;
        }
        let Some(frame) = row.get("edit_frame") else {
            continue;
        };
        let valid = serde_json::from_value::<crate::doc::PlaneTransform>(frame.clone())
            .ok()
            .is_some_and(|frame| is_proper_rotation(&frame));
        if !valid && row.shift_remove("edit_frame").is_some() {
            dropped += 1;
        }
    }
    dropped
}

/// Whether the matrix is a rotation within a loose tolerance: the rows are
/// orthonormal and the determinant is +1. A solve-produced frame always is; a
/// hand-edited or truncated one may not be.
fn is_proper_rotation(frame: &crate::doc::PlaneTransform) -> bool {
    let rows = [
        [frame.rotation[0], frame.rotation[1], frame.rotation[2]],
        [frame.rotation[3], frame.rotation[4], frame.rotation[5]],
        [frame.rotation[6], frame.rotation[7], frame.rotation[8]],
    ];
    let dot = |a: [f64; 3], b: [f64; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    for (i, row) in rows.iter().enumerate() {
        for (j, other) in rows.iter().enumerate() {
            let expected = if i == j { 1.0 } else { 0.0 };
            if (dot(*row, *other) - expected).abs() > 1e-3 {
                return false;
            }
        }
    }
    let determinant = dot(rows[0], cross(rows[1], rows[2]));
    (determinant - 1.0).abs() <= 1e-2
}

fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

/// A through_all cut stores no distance; a stale one is dropped on every load,
/// including a current-stamped document. An empty `taper` or `twist` is the
/// documented clear, so the loaded document reads as if the key was never
/// authored (the TypeScript loader dropped the pair during its def check).
pub(crate) fn normalize_part_value(doc: &mut Value) {
    normalize_through_all_distance(doc);
    normalize_hole_locations(doc);
    normalize_derive_part(doc);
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
                sub.shift_remove(key);
            }
        }
    }
}

/// A legacy hole `sketch` string reads as a one-item list, and an empty string
/// as the empty list; writers always store a list.
pub(crate) fn normalize_hole_locations(doc: &mut Value) {
    let Some(features) = doc.get_mut("features").and_then(Value::as_array_mut) else {
        return;
    };
    for feature in features.iter_mut() {
        let Value::Object(row) = feature else {
            continue;
        };
        if row_kind(row) != Some("hole") {
            continue;
        }
        let Some(Value::Object(sub)) = row.get_mut("hole") else {
            continue;
        };
        let Some(Value::String(sketch)) = sub.get("sketch") else {
            continue;
        };
        let list = if sketch.is_empty() {
            Vec::new()
        } else {
            vec![Value::String(sketch.clone())]
        };
        sub.insert("sketch".to_string(), Value::Array(list));
    }
}

/// A derive is only `new`: a stored `operation` of `new`, or none at all, had
/// no geometry effect beyond making new bodies, so `operation` and
/// `target_body` are stripped on every load. A stored non-new operation is
/// left in place for `check_derive_part` to refuse by name. An absent or empty
/// `targets` list was geometry-neutral, so it and the orientation fields read
/// only on that old target path are stripped too; a non-empty list stays for
/// refusal by name.
pub(crate) fn normalize_derive_part(doc: &mut Value) {
    let Some(features) = doc.get_mut("features").and_then(Value::as_array_mut) else {
        return;
    };
    for feature in features.iter_mut() {
        let Value::Object(row) = feature else {
            continue;
        };
        if row_kind(row) != Some("derive_part") {
            continue;
        }
        let Some(Value::Object(sub)) = row.get_mut("derive_part") else {
            continue;
        };
        let is_new = match sub.get("operation") {
            None => true,
            Some(Value::String(operation)) => operation == "new",
            Some(_) => false,
        };
        if is_new {
            sub.shift_remove("operation");
            sub.shift_remove("target_body");
        }
        let empty_targets = match sub.get("targets") {
            None => true,
            Some(Value::Array(targets)) => targets.is_empty(),
            Some(_) => false,
        };
        if empty_targets {
            sub.shift_remove("targets");
            for key in ["orientation", "rotation", "flip"] {
                sub.shift_remove(key);
            }
        }
    }
}

/// An assembly document's format stamp, written when the key is absent. The
/// typed mirror requires `kind`, but the validator treats it as optional (only a
/// present wrong value refuses), so a stored document without it used to pass
/// the gate and then fail to deserialise with "missing field `kind`". The
/// repair runs on every load, like the part cleanups, and a present wrong value
/// is still left to the validator, which refuses it by field name.
pub(crate) fn stamp_assembly_kind(doc: &mut Value) -> bool {
    let Value::Object(map) = doc else {
        return false;
    };
    if map.contains_key("kind") {
        return false;
    }
    map.insert("kind".to_string(), Value::String("assembly".to_string()));
    true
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
        sub.shift_remove("distance");
        sub.shift_remove("depth");
    }
}
