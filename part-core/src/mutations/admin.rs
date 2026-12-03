//! Feature administration: the feature log's own writers (add, delete, reorder,
//! suppression, visibility, rename, plane authoring and pick-field reordering).
//!
//! These reducers are the strangler's second family. They write the union's base
//! fields and its structural order only, so a feature's payload never changes
//! shape here. The two derivations that stay TypeScript for now (which
//! sketch-class features are consumed, and which ids the document shows) reach
//! a reducer through `PartContext`.

use serde_json::{json, Map, Value};

use crate::kinds::LengthUnit;
use crate::mutations::names::{entity_display_name, feature_display_name, variable_rename_problem};
use crate::mutations::{
    default_plane_definition, feature_id, feature_kind, features_mut, features_of, non_empty,
    round_stored, stored_number, PartContext,
};

use doc_core::refusal::Refusal;

/// The reference features every document starts with. Their ids can be neither
/// deleted nor moved, and the reorder clamp counts them even in a document that
/// does not carry all four.
const BUILTIN_FEATURE_IDS: [&str; 4] = ["Origin", "Top", "Front", "Right"];

/// The closed set of chip keys a pick-list edit may name.
pub const PICK_FIELD_NAMES: [&str; 8] = [
    "edges",
    "faces",
    "tools",
    "bodies",
    "sketch",
    "path",
    "targets",
    "source_features",
];

fn is_builtin(id: &str) -> bool {
    BUILTIN_FEATURE_IDS.contains(&id)
}

fn find_index(doc: &Value, id: &str) -> Option<usize> {
    features_of(doc)?
        .iter()
        .position(|feature| feature_id(feature) == Some(id))
}

fn find_feature<'a>(doc: &'a Value, id: &str) -> Option<&'a Value> {
    features_of(doc)?
        .iter()
        .find(|feature| feature_id(feature) == Some(id))
}

fn find_feature_mut<'a>(doc: &'a mut Value, id: &str) -> Option<&'a mut Value> {
    features_mut(doc)?
        .iter_mut()
        .find(|feature| feature_id(feature) == Some(id))
}

fn set_flag(feature: &mut Value, key: &str, value: Option<bool>) {
    let Some(map) = feature.as_object_mut() else {
        return;
    };
    match value {
        Some(value) => {
            map.insert(key.to_string(), Value::Bool(value));
        }
        None => {
            map.remove(key);
        }
    }
}

fn set_string(feature: &mut Value, key: &str, value: Option<String>) {
    let Some(map) = feature.as_object_mut() else {
        return;
    };
    match value {
        Some(value) => {
            map.insert(key.to_string(), Value::String(value));
        }
        None => {
            map.remove(key);
        }
    }
}

#[cfg(test)]
fn suppressed(feature: &Value) -> bool {
    feature.get("suppressed").and_then(Value::as_bool) == Some(true)
}

/// Whether `feature` is one of the reference planes the bulk plane toggle works
/// on. A builtin id counts even if a document mistyped its kind.
pub(crate) fn is_plane_visibility_target(feature: &Value) -> bool {
    let id = feature_id(feature).unwrap_or("");
    if id == "Origin" {
        return false;
    }
    if feature_kind(feature) == Some("plane") {
        return true;
    }
    matches!(id, "Top" | "Front" | "Right")
}

pub(crate) fn hide_planes(doc: &mut Value) {
    if let Some(features) = features_mut(doc) {
        for feature in features {
            if is_plane_visibility_target(feature) {
                set_flag(feature, "visible", Some(false));
            }
        }
    }
}

/// The reference planes are only needed until the first sketch has one; only
/// the first bind hides them, so a user who shows them again is never overruled.
fn hide_planes_if_first_bound_sketch(doc: &mut Value, sketch_id: &str) {
    let another_bound = features_of(doc)
        .map(|features| {
            features.iter().any(|feature| {
                feature_kind(feature) == Some("sketch")
                    && feature_id(feature) != Some(sketch_id)
                    && feature
                        .get("plane")
                        .and_then(Value::as_str)
                        .is_some_and(|plane| !plane.is_empty())
            })
        })
        .unwrap_or(false);
    if !another_bound {
        hide_planes(doc);
    }
}

pub(crate) fn add_sketch(
    doc: &mut Value,
    feature_id_value: &str,
    label: Option<&str>,
    plane: Option<&str>,
) {
    let mut feature = Map::new();
    feature.insert(
        "id".to_string(),
        Value::String(feature_id_value.to_string()),
    );
    feature.insert("kind".to_string(), Value::String("sketch".to_string()));
    if let Some(label) = non_empty(label) {
        feature.insert("label".to_string(), Value::String(label));
    }
    if let Some(plane) = non_empty(plane) {
        feature.insert("plane".to_string(), Value::String(plane));
    }
    if let Some(features) = features_mut(doc) {
        features.push(Value::Object(feature));
    }
    // A pre-bound plane is the first sketch's "inserted" moment too; hiding the
    // planes before the push would look for the wrong feature list.
    if non_empty(plane).is_some() {
        hide_planes_if_first_bound_sketch(doc, feature_id_value);
    }
}

pub(crate) fn delete_feature(doc: &mut Value, feature_id_value: &str) {
    if is_builtin(feature_id_value) {
        return;
    }
    if let Some(features) = features_mut(doc) {
        features.retain(|feature| feature_id(feature) != Some(feature_id_value));
    }
}

pub(crate) fn set_feature_plane(doc: &mut Value, feature_id_value: &str, plane: &str) {
    let Some(feature) = find_feature_mut(doc, feature_id_value) else {
        return;
    };
    if feature_kind(feature) != Some("sketch") {
        return;
    }
    let was_bound = feature
        .get("plane")
        .and_then(Value::as_str)
        .is_some_and(|held| !held.is_empty());
    // The TypeScript applier stores the string verbatim, including an empty
    // one: the key's presence is the caller's, and `!!plane` is what decides
    // whether this was a bind.
    if let Some(map) = feature.as_object_mut() {
        map.insert("plane".to_string(), Value::String(plane.to_string()));
    }
    if !was_bound && !plane.is_empty() {
        hide_planes_if_first_bound_sketch(doc, feature_id_value);
    }
}

/// Round the numbers of a freshly built definition; false when one is not a
/// finite number. A definition is written straight into its literal, so it
/// crosses the same stored-precision boundary a feature scalar does.
fn round_numeric_fields(definition: &mut Value) -> bool {
    let Some(map) = definition.as_object_mut() else {
        return true;
    };
    for value in map.values_mut() {
        if let Some(number) = value.as_f64() {
            match stored_number(number) {
                Some(stored) => *value = Value::from(stored),
                None => return false,
            }
        } else if let Some(items) = value.as_array_mut() {
            for item in items {
                if let Some(number) = item.as_f64() {
                    *item = Value::from(round_stored(number));
                }
            }
        }
    }
    true
}

pub(crate) fn add_plane(
    doc: &mut Value,
    feature_id_value: &str,
    label: Option<&str>,
    definition: Option<Value>,
    before: Option<&str>,
) -> Result<(), Refusal> {
    let mut definition = match definition {
        Some(Value::Null) | None => default_plane_definition(),
        Some(value) => value,
    };
    // The definition is copied: a journaled add_plane replays its payload, and
    // rounding it in place would rewrite the record the journal still holds.
    if !round_numeric_fields(&mut definition) {
        return Ok(());
    }
    let mut feature = Map::new();
    feature.insert(
        "id".to_string(),
        Value::String(feature_id_value.to_string()),
    );
    feature.insert("kind".to_string(), Value::String("plane".to_string()));
    if let Some(label) = non_empty(label) {
        feature.insert("label".to_string(), Value::String(label));
    }
    feature.insert("definition".to_string(), definition);
    if let Some(features) = features_mut(doc) {
        features.push(Value::Object(feature));
    }
    if let Some(before) = before {
        move_feature_before(doc, feature_id_value, before)?;
    }
    Ok(())
}

pub(crate) fn set_plane_definition_field(
    doc: &mut Value,
    feature_id_value: &str,
    field: &str,
    value: &Value,
) -> Result<(), Refusal> {
    let Some(feature) = find_feature_mut(doc, feature_id_value) else {
        return Ok(());
    };
    if feature_kind(feature) != Some("plane") {
        return Ok(());
    }
    let Some(map) = feature.as_object_mut() else {
        return Ok(());
    };
    if !map.get("definition").is_some_and(Value::is_object) {
        map.insert("definition".to_string(), Value::Object(Map::new()));
    }
    let stored = match value {
        Value::Number(number) => {
            let Some(number) = number.as_f64() else {
                return Ok(());
            };
            match stored_number(number) {
                Some(stored) => Value::from(stored),
                // A non-finite number would seed NaN into the document and
                // survive every reload, so the write is refused whole.
                None => return Ok(()),
            }
        }
        other => other.clone(),
    };
    if let Some(definition) = map.get_mut("definition").and_then(Value::as_object_mut) {
        definition.insert(field.to_string(), stored);
    }
    Ok(())
}

pub(crate) fn rename_feature(
    doc: &mut Value,
    feature_id_value: &str,
    label: &str,
) -> Result<(), Refusal> {
    let trimmed = label.trim();
    let Some(feature) = find_feature(doc, feature_id_value) else {
        return Ok(());
    };
    if feature_kind(feature) == Some("variable") {
        let features = features_of(doc).map(Vec::as_slice).unwrap_or(&[]);
        if let Some(problem) = variable_rename_problem(features, feature_id_value, trimmed) {
            return Err(Refusal::refused(problem));
        }
        if let Some(feature) = find_feature_mut(doc, feature_id_value) {
            set_string(feature, "label", Some(trimmed.to_string()));
        }
        return Ok(());
    }
    if let Some(feature) = find_feature_mut(doc, feature_id_value) {
        set_string(feature, "label", non_empty(Some(trimmed)));
    }
    Ok(())
}

/// A consumed sketch is hidden by the derived rule whatever its flag says, so
/// showing it spends the one-shot auto-hide: from here on `visible` is the
/// user's setting.
fn spend_auto_hide(feature: &mut Value, ctx: &PartContext) {
    let Some(id) = feature_id(feature) else {
        return;
    };
    let sketch_class = matches!(feature_kind(feature), Some("sketch") | Some("helix"));
    if sketch_class && ctx.has_consumed(id) {
        set_flag(feature, "auto_hidden", Some(true));
    }
}

pub(crate) fn set_feature_visibility(
    doc: &mut Value,
    feature_id_value: &str,
    visible_value: bool,
    ctx: &PartContext,
) {
    let Some(feature) = find_feature_mut(doc, feature_id_value) else {
        return;
    };
    if visible_value {
        set_flag(feature, "visible", None);
        spend_auto_hide(feature, ctx);
    } else {
        set_flag(feature, "visible", Some(false));
    }
}

fn toggle_visibility(doc: &mut Value, ctx: &PartContext, matches: fn(&Value) -> bool) {
    let Some(features) = features_mut(doc) else {
        return;
    };
    // "Visible" as the user sees it: a consumed sketch counts as hidden even
    // with no flag, and the context carries that answer.
    let any_visible = features
        .iter()
        .filter(|feature| matches(feature))
        .filter_map(feature_id)
        .any(|id| ctx.has_visible(id));
    for feature in features.iter_mut().filter(|feature| matches(feature)) {
        set_flag(
            feature,
            "visible",
            if any_visible { Some(false) } else { None },
        );
    }
    if !any_visible {
        for feature in features.iter_mut().filter(|feature| matches(feature)) {
            spend_auto_hide(feature, ctx);
        }
    }
}

pub(crate) fn toggle_sketch_plane_visibility(doc: &mut Value, ctx: &PartContext) {
    toggle_visibility(doc, ctx, |feature| {
        matches!(feature_kind(feature), Some("sketch") | Some("helix"))
            || feature_kind(feature) == Some("plane")
    });
}

pub(crate) fn toggle_plane_visibility(doc: &mut Value, ctx: &PartContext) {
    toggle_visibility(doc, ctx, is_plane_visibility_target);
}

pub(crate) fn set_feature_suppression(
    doc: &mut Value,
    feature_id_value: &str,
    suppressed_value: bool,
) {
    if is_builtin(feature_id_value) {
        return;
    }
    if let Some(feature) = find_feature_mut(doc, feature_id_value) {
        set_flag(feature, "suppressed", suppressed_value.then_some(true));
    }
}

/// Millimetres is the default and is stored as the absence of the key, so
/// switching back leaves a document byte-identical to one that never left mm.
pub(crate) fn set_length_unit(doc: &mut Value, unit: LengthUnit) {
    let Some(root) = doc.as_object_mut() else {
        return;
    };
    match unit {
        LengthUnit::Mm => {
            root.remove("length_unit");
        }
        LengthUnit::Inch => {
            root.insert("length_unit".to_string(), json!("inch"));
        }
    }
}

fn anchor_index(doc: &Value, before: Option<&str>, after: Option<&str>) -> Option<i64> {
    let id = before.or(after)?;
    let at = find_index(doc, id)? as i64;
    Some(if before.is_some() { at } else { at + 1 })
}

pub(crate) fn move_feature_before(
    doc: &mut Value,
    feature_id_value: &str,
    before_id: &str,
) -> Result<(), Refusal> {
    let Some(to_index) = anchor_index(doc, Some(before_id), None) else {
        return Ok(());
    };
    reorder_features(doc, feature_id_value, Some(to_index), None, None)
}

pub(crate) fn reorder_features(
    doc: &mut Value,
    feature_id_value: &str,
    to_index: Option<i64>,
    before: Option<&str>,
    after: Option<&str>,
) -> Result<(), Refusal> {
    if features_of(doc).is_none() {
        return Ok(());
    }
    if is_builtin(feature_id_value) {
        return Ok(());
    }
    let Some(to_index) = to_index.or_else(|| anchor_index(doc, before, after)) else {
        return Ok(());
    };
    let Some(from_index) = find_index(doc, feature_id_value) else {
        return Ok(());
    };
    let from_index = from_index as i64;
    // Ensure user features cannot be placed before the builtins.
    let clamped_to = to_index.max(BUILTIN_FEATURE_IDS.len() as i64);
    // Dropping on the feature itself or its immediate successor is a no-op.
    if from_index == clamped_to || from_index + 1 == clamped_to {
        return Ok(());
    }
    if let Some(problem) = reorder_projection_problem(doc, feature_id_value, clamped_to) {
        return Err(Refusal::refused(problem));
    }
    let features = features_mut(doc).expect("checked above");
    let feature = features.remove(from_index as usize);
    // After removal, if the original fromIndex was before the target, everything
    // shifted left by one, so the insert lands at clampedTo - 1 to keep the
    // effective position the user hovered over. JavaScript's splice clamps an
    // index past the end to the end, and the reorder clamp counts four builtins
    // even in a document that carries fewer rows.
    let insert_index = if from_index < clamped_to {
        clamped_to - 1
    } else {
        clamped_to
    };
    let insert_index = insert_index.min(features.len() as i64) as usize;
    features.insert(insert_index, feature);
    Ok(())
}

/// A projection source is `@<sketchId>/<entityId>[/<vertexKey>]`; a builtin or
/// any other `@` ref is not a sketch-to-sketch dependency.
fn parse_projection_sketch_source(source: &str) -> Option<(&str, &str)> {
    if !source.starts_with('@') || source.starts_with("@builtin_") {
        return None;
    }
    let mut parts = source[1..].split('/');
    let sketch_id = parts.next()?;
    let entity_id = parts.next()?;
    if sketch_id.is_empty() || entity_id.is_empty() {
        return None;
    }
    Some((sketch_id, entity_id))
}

/// Why moving `feature_id_value` into `to_index` would put a projection's
/// consumer sketch at or before its source sketch, or None when the move is
/// free.
fn reorder_projection_problem(
    doc: &Value,
    feature_id_value: &str,
    to_index: i64,
) -> Option<String> {
    let features = features_of(doc).map(Vec::as_slice).unwrap_or(&[]);
    let from_index = features
        .iter()
        .position(|feature| feature_id(feature) == Some(feature_id_value))?
        as i64;
    let clamped_to = to_index.max(BUILTIN_FEATURE_IDS.len() as i64);
    if from_index == clamped_to || from_index + 1 == clamped_to {
        return None;
    }
    let mut order: Vec<String> = features
        .iter()
        .filter_map(feature_id)
        .map(str::to_string)
        .collect();
    let moving = order.remove(from_index as usize);
    let insert_index = if from_index < clamped_to {
        clamped_to - 1
    } else {
        clamped_to
    };
    let insert_index = insert_index.min(order.len() as i64) as usize;
    order.insert(insert_index, moving);
    for (consumer_at, consumer_id) in order.iter().enumerate() {
        let Some(consumer) = features
            .iter()
            .find(|feature| feature_id(feature) == Some(consumer_id.as_str()))
        else {
            continue;
        };
        if feature_kind(consumer) != Some("sketch") {
            continue;
        }
        let Some(constraints) = consumer.get("constraints").and_then(Value::as_array) else {
            continue;
        };
        for constraint in constraints {
            if constraint.get("kind").and_then(Value::as_str) != Some("projection") {
                continue;
            }
            let Some(source) = constraint.get("source").and_then(Value::as_str) else {
                continue;
            };
            let Some((source_sketch, entity_id)) = parse_projection_sketch_source(source) else {
                continue;
            };
            // Only pairs the move itself can affect: another feature's
            // projection is untouched by a single splice.
            if consumer_id != feature_id_value && source_sketch != feature_id_value {
                continue;
            }
            let Some(source_at) = order.iter().position(|id| id == source_sketch) else {
                continue;
            };
            if source_at < consumer_at {
                continue;
            }
            let moving_name = feature_display_name(
                features
                    .iter()
                    .find(|feature| feature_id(feature) == Some(feature_id_value)),
                features,
            );
            let consumer_name = feature_display_name(Some(consumer), features);
            let source_sketch_feature = features
                .iter()
                .find(|feature| feature_id(feature) == Some(source_sketch));
            let source_name = feature_display_name(source_sketch_feature, features);
            let projected_name = source_sketch_feature
                .and_then(|sketch| entity_display_name(sketch, entity_id))
                .unwrap_or_else(|| "a picked operand".to_string());
            let relation = if feature_id_value == consumer_id {
                format!("above {source_name}")
            } else if feature_id_value == source_sketch {
                format!("below {consumer_name}")
            } else {
                "to that position".to_string()
            };
            return Some(format!(
                "cannot move {moving_name} {relation}: {consumer_name} projects {projected_name} \
                 (a sketch can only project earlier sketches)"
            ));
        }
    }
    None
}

/// The sub-definition a pick field lives under, when the feature kind has one.
fn sub_mut<'a>(feature: &'a mut Value, key: &str) -> Option<&'a mut Map<String, Value>> {
    feature.get_mut(key).and_then(Value::as_object_mut)
}

/// Materialize the multi-source list a pattern mutation indexes: a legacy row
/// carries the singular `source_feature`, which is seeded into the list and then
/// dropped so a pick edit cannot silently lose the source.
fn ensure_pattern_sources(
    sub: &mut Map<String, Value>,
    with_legacy: bool,
) -> Option<&mut Vec<Value>> {
    let list = match sub.remove("source_features") {
        Some(Value::Array(list)) => {
            sub.remove("source_feature");
            list
        }
        other => {
            let single = other
                .as_ref()
                .and_then(Value::as_str)
                .map(str::to_string)
                .or_else(|| {
                    if with_legacy {
                        sub.get("source_feature")
                            .and_then(Value::as_str)
                            .map(str::to_string)
                    } else {
                        None
                    }
                });
            sub.remove("source_feature");
            single
                .filter(|text| !text.is_empty())
                .map(|text| vec![Value::String(text)])
                .unwrap_or_default()
        }
    };
    sub.insert("source_features".to_string(), Value::Array(list));
    sub.get_mut("source_features").and_then(Value::as_array_mut)
}

/// Rewrite a stored `string | string[]` ref field into the live array the list
/// edits write through, exactly as `normalizeStoredRefList` does.
fn normalize_ref_list<'a>(
    sub: &'a mut Map<String, Value>,
    field: &str,
) -> Option<&'a mut Vec<Value>> {
    let current = sub.remove(field);
    let list = match current {
        Some(Value::Array(list)) => list,
        Some(Value::String(text)) if !text.is_empty() => vec![Value::String(text)],
        _ => Vec::new(),
    };
    sub.insert(field.to_string(), Value::Array(list));
    sub.get_mut(field).and_then(Value::as_array_mut)
}

/// The live array a pick-list edit writes through. A missing sub-def returns
/// None so the edit no-ops instead of inventing a key.
fn pick_field_array<'a>(feature: &'a mut Value, field: &str) -> Option<&'a mut Vec<Value>> {
    match field {
        "edges" => match feature_kind(feature) {
            Some("fillet") => sub_mut(feature, "fillet")?.get_mut("edges")?.as_array_mut(),
            Some("chamfer") => sub_mut(feature, "chamfer")?
                .get_mut("edges")?
                .as_array_mut(),
            _ => None,
        },
        "faces" => {
            let key = match feature_kind(feature) {
                Some("shell") => "shell",
                Some("move_face") => "move_face",
                Some("delete_face") => "delete_face",
                _ => return None,
            };
            sub_mut(feature, key)?.get_mut("faces")?.as_array_mut()
        }
        "tools" => sub_mut(feature, "boolean")?
            .get_mut("tools")?
            .as_array_mut(),
        "bodies" => {
            let key = match feature_kind(feature) {
                Some("delete_body") => "delete_body",
                Some("transform") => "transform",
                Some("split") => "split",
                _ => return None,
            };
            sub_mut(feature, key)?.get_mut("bodies")?.as_array_mut()
        }
        "sketch" => {
            let key = match feature_kind(feature) {
                Some("extrude") => "extrude",
                Some("revolve") => "revolve",
                Some("sweep") => "sweep",
                _ => return None,
            };
            normalize_ref_list(sub_mut(feature, key)?, "sketch")
        }
        "path" => {
            let key = match feature_kind(feature) {
                Some("sweep") => "sweep",
                Some("curve_pattern") => "curve_pattern",
                _ => return None,
            };
            normalize_ref_list(sub_mut(feature, key)?, "path")
        }
        "targets" => {
            if feature_kind(feature) != Some("instance_pattern") {
                return None;
            }
            normalize_ref_list(sub_mut(feature, "instance_pattern")?, "targets")
        }
        "source_features" => {
            let (key, with_legacy) = match feature_kind(feature) {
                Some("linear_pattern") => ("linear_pattern", true),
                Some("circular_pattern") => ("circular_pattern", true),
                Some("curve_pattern") => ("curve_pattern", true),
                Some("instance_pattern") => ("instance_pattern", true),
                Some("mirror") => ("mirror", false),
                _ => return None,
            };
            ensure_pattern_sources(sub_mut(feature, key)?, with_legacy)
        }
        _ => None,
    }
}

pub(crate) fn reorder_pick_field(
    doc: &mut Value,
    feature_id_value: &str,
    field: &str,
    from_index: i64,
    to_index: i64,
) {
    let Some(feature) = find_feature_mut(doc, feature_id_value) else {
        return;
    };
    // The resolution has to run even when the indexes are out of range: the
    // TypeScript helper normalizes a bare string ref into a list first, and a
    // rejected reorder keeps that normalization in the document.
    let Some(list) = pick_field_array(feature, field) else {
        return;
    };
    let len = list.len() as i64;
    if from_index < 0 || from_index >= len || to_index < 0 || to_index >= len {
        return;
    }
    let moved = list.remove(from_index as usize);
    list.insert(to_index as usize, moved);
}

pub(crate) fn clear_pick_field(doc: &mut Value, feature_id_value: &str, field: &str) {
    if !PICK_FIELD_NAMES.contains(&field) {
        return;
    }
    let Some(feature) = find_feature_mut(doc, feature_id_value) else {
        return;
    };
    if let Some(list) = pick_field_array(feature, field) {
        list.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mutations::PartMutation;
    use crate::mutations::{apply_json, feature_label, parse_mutation};
    use serde_json::json;

    fn doc(value: Value) -> Value {
        value
    }

    fn features(doc: &Value) -> &[Value] {
        features_of(doc).map(Vec::as_slice).unwrap_or(&[])
    }

    #[test]
    fn a_sketch_adds_with_its_optional_label_and_plane() {
        let mut doc = doc(json!({ "version": 10, "kind": "part", "features": [] }));
        add_sketch(&mut doc, "s1", Some("Base"), Some("@builtin_plane_top"));
        let feature = &features(&doc)[0];
        assert_eq!(feature_kind(feature), Some("sketch"));
        assert_eq!(feature_label(feature), Some("Base"));
        assert_eq!(feature["plane"], json!("@builtin_plane_top"));
    }

    #[test]
    fn the_first_bound_sketch_hides_the_planes_once() {
        let mut doc = doc(json!({
            "version": 10, "kind": "part",
            "features": [
                { "id": "Origin", "kind": "origin" },
                { "id": "Top", "kind": "plane" },
                { "id": "Front", "kind": "plane" },
                { "id": "Right", "kind": "plane" }
            ]
        }));
        add_sketch(&mut doc, "s1", None, Some("@builtin_plane_top"));
        assert_eq!(features(&doc)[1]["visible"], json!(false));
        // Showing them again is the user's decision, and a second bind leaves it.
        for feature in features_mut(&mut doc).expect("features") {
            if is_plane_visibility_target(feature) {
                set_flag(feature, "visible", None);
            }
        }
        add_sketch(&mut doc, "s2", None, Some("@builtin_plane_front"));
        assert!(features(&doc)[1].get("visible").is_none());
    }

    #[test]
    fn a_builtin_id_cannot_be_deleted_or_suppressed() {
        let mut doc = doc(json!({
            "version": 10, "kind": "part",
            "features": [{ "id": "Top", "kind": "plane" }, { "id": "s1", "kind": "sketch" }]
        }));
        delete_feature(&mut doc, "Top");
        set_feature_suppression(&mut doc, "Top", true);
        assert_eq!(features(&doc).len(), 2);
        assert!(!suppressed(&features(&doc)[0]));
        delete_feature(&mut doc, "s1");
        assert_eq!(features(&doc).len(), 1);
    }

    #[test]
    fn showing_a_consumed_sketch_spends_the_one_shot_hide() {
        let mut doc = doc(json!({
            "version": 10, "kind": "part",
            "features": [{ "id": "s1", "kind": "sketch" }, { "id": "x1", "kind": "extrude", "extrude": { "sketch": "$s1" } }]
        }));
        let ctx = PartContext {
            consumed_sketch_ids: vec!["s1".to_string()],
            visible_feature_ids: vec!["x1".to_string()],
        };
        set_feature_visibility(&mut doc, "s1", true, &ctx);
        assert_eq!(features(&doc)[0]["auto_hidden"], json!(true));
    }

    #[test]
    fn a_toggle_reads_the_derived_visibility_not_the_flag() {
        let mut doc = doc(json!({
            "version": 10, "kind": "part",
            "features": [
                { "id": "s1", "kind": "sketch" },
                { "id": "h1", "kind": "helix", "helix": { "radius": 1, "pitch": 1, "turns": 2 } }
            ]
        }));
        // Both are consumed and therefore hidden on screen even though neither
        // carries a flag; the toggle must show them, not hide them again.
        let ctx = PartContext {
            consumed_sketch_ids: vec!["s1".to_string(), "h1".to_string()],
            visible_feature_ids: Vec::new(),
        };
        toggle_sketch_plane_visibility(&mut doc, &ctx);
        assert!(features(&doc)[0].get("visible").is_none());
        assert_eq!(features(&doc)[0]["auto_hidden"], json!(true));
    }

    #[test]
    fn a_reorder_anchor_lands_above_or_below_its_feature() {
        let mut doc = doc(json!({
            "version": 10, "kind": "part",
            "features": [
                { "id": "Origin", "kind": "origin" },
                { "id": "Top", "kind": "plane" },
                { "id": "Front", "kind": "plane" },
                { "id": "Right", "kind": "plane" },
                { "id": "a", "kind": "sketch" },
                { "id": "b", "kind": "sketch" }
            ]
        }));
        reorder_features(&mut doc, "b", None, Some("a"), None).expect("the move is free");
        let ids: Vec<&str> = features(&doc).iter().filter_map(feature_id).collect();
        assert_eq!(ids, ["Origin", "Top", "Front", "Right", "b", "a"]);
        reorder_features(&mut doc, "b", None, None, Some("a")).expect("the move is free");
        let ids: Vec<&str> = features(&doc).iter().filter_map(feature_id).collect();
        assert_eq!(ids, ["Origin", "Top", "Front", "Right", "a", "b"]);
    }

    #[test]
    fn a_user_feature_cannot_be_placed_before_the_builtins() {
        let mut doc = doc(json!({
            "version": 10, "kind": "part",
            "features": [
                { "id": "Origin", "kind": "origin" },
                { "id": "Top", "kind": "plane" },
                { "id": "Front", "kind": "plane" },
                { "id": "Right", "kind": "plane" },
                { "id": "a", "kind": "sketch" },
                { "id": "b", "kind": "sketch" }
            ]
        }));
        reorder_features(&mut doc, "b", Some(0), None, None).expect("the move clamps");
        assert_eq!(feature_id(&features(&doc)[4]), Some("b"));
    }

    #[test]
    fn a_reorder_past_the_end_lands_at_the_end_like_splice() {
        let mut doc = doc(json!({
            "version": 10, "kind": "part",
            "features": [{ "id": "s1", "kind": "sketch" }, { "id": "s2", "kind": "sketch" }]
        }));
        reorder_features(&mut doc, "s2", Some(0), None, None).expect("the move clamps");
        let ids: Vec<&str> = features(&doc).iter().filter_map(feature_id).collect();
        assert_eq!(ids, ["s1", "s2"]);
    }

    #[test]
    fn a_move_that_inverts_a_projection_is_refused_with_the_pair() {
        let mut doc = doc(json!({
            "version": 10, "kind": "part",
            "features": [
                { "id": "Origin", "kind": "origin" },
                { "id": "Top", "kind": "plane" },
                { "id": "Front", "kind": "plane" },
                { "id": "Right", "kind": "plane" },
                { "id": "s1", "kind": "sketch", "entities": [{ "id": "l1", "kind": "line" }] },
                { "id": "s2", "kind": "sketch", "constraints": [
                    { "id": "p1", "kind": "projection", "target": "$l1", "source": "@s1/l1" }
                ] }
            ]
        }));
        let error = reorder_features(&mut doc, "s2", None, Some("s1"), None)
            .expect_err("the consumer cannot go above its source");
        assert_eq!(
            error.message,
            "cannot move sketch 2 above sketch 1: sketch 2 projects line 1 \
             (a sketch can only project earlier sketches)"
        );
    }

    #[test]
    fn a_plane_definition_field_is_stored_rounded() {
        let mut doc = doc(json!({
            "version": 10, "kind": "part",
            "features": [{ "id": "p1", "kind": "plane", "definition": { "mode": "offset" } }]
        }));
        set_plane_definition_field(&mut doc, "p1", "offset", &json!(1.23456789))
            .expect("a finite number stores");
        assert_eq!(features(&doc)[0]["definition"]["offset"], json!(1.234568));
        assert_eq!(features(&doc)[0]["definition"]["mode"], json!("offset"));
    }

    #[test]
    fn a_pick_list_reorder_normalizes_a_bare_sketch_ref_first() {
        let mut doc = doc(json!({
            "version": 10, "kind": "part",
            "features": [{ "id": "e1", "kind": "extrude", "extrude": { "sketch": "$s1" } }]
        }));
        // The move is out of range; the normalization it performs first stays,
        // exactly as the TypeScript helper leaves it.
        reorder_pick_field(&mut doc, "e1", "sketch", 2, 0);
        assert_eq!(features(&doc)[0]["extrude"]["sketch"], json!(["$s1"]));
    }

    #[test]
    fn clearing_an_unknown_pick_field_writes_nothing() {
        let mut doc = doc(json!({
            "version": 10, "kind": "part",
            "features": [{ "id": "f1", "kind": "fillet", "fillet": { "edges": ["@e1"], "radius": 1 } }]
        }));
        clear_pick_field(&mut doc, "f1", "bogus");
        clear_pick_field(&mut doc, "f1", "edges");
        assert_eq!(features(&doc)[0]["fillet"]["edges"], json!([]));
    }

    #[test]
    fn length_unit_mm_is_the_absence_of_the_key() {
        let mut doc =
            doc(json!({ "version": 10, "kind": "part", "features": [], "length_unit": "inch" }));
        set_length_unit(&mut doc, LengthUnit::Mm);
        assert!(doc.get("length_unit").is_none());
        set_length_unit(&mut doc, LengthUnit::Inch);
        assert_eq!(doc["length_unit"], json!("inch"));
    }

    #[test]
    fn the_boundary_reads_the_typescript_payload_spelling() {
        let mutation = parse_mutation(
            r#"{"type":"set_part_transparency","bodyId":"body_1","transparency":0.25}"#,
        )
        .expect("the payload reads");
        assert_eq!(
            mutation,
            PartMutation::SetPartTransparency {
                body_id: "body_1".to_string(),
                transparency: Some(0.25)
            }
        );
        let applied = apply_json(
            r#"{"version":10,"kind":"part","features":[]}"#,
            r#"{"type":"set_part_transparency","bodyId":"body_1","transparency":0.25}"#,
            "{}",
        )
        .expect("the mutation applies");
        let value: Value = serde_json::from_str(&applied).expect("valid JSON");
        assert_eq!(value["part_style"]["body_1"]["transparency"], json!(0.25));
    }

    #[test]
    fn a_refused_reorder_reports_the_refusal_as_json() {
        let doc = json!({
            "version": 10, "kind": "part",
            "features": [
                { "id": "Origin", "kind": "origin" },
                { "id": "Top", "kind": "plane" },
                { "id": "Front", "kind": "plane" },
                { "id": "Right", "kind": "plane" },
                { "id": "s1", "kind": "sketch", "entities": [{ "id": "l1", "kind": "line" }] },
                { "id": "s2", "kind": "sketch", "constraints": [
                    { "id": "p1", "kind": "projection", "target": "$l1", "source": "@s1/l1" }
                ] }
            ]
        });
        let failure = apply_json(
            &doc.to_string(),
            r#"{"type":"reorder_features","featureId":"s2","before":"s1"}"#,
            "{}",
        )
        .expect_err("the move is refused");
        let report: Value = serde_json::from_str(&failure).expect("the refusal is JSON");
        assert_eq!(report["ok"], json!(false));
        assert_eq!(report["code"], json!("refused"));
        assert!(report["message"]
            .as_str()
            .is_some_and(|message| message.starts_with("cannot move sketch 2 above sketch 1")));
    }
}
