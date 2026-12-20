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
use crate::mutations::names::{
    entity_display_name, feature_display_name, rewrite_expression_name, variable_rename_problem,
};
use crate::mutations::{
    default_plane_definition, existing_features_mut, feature_id, feature_kind, feature_label,
    features_mut, features_of, non_empty, round_stored, stored_number, PartContext,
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
    existing_features_mut(doc)?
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
            map.shift_remove(key);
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
            map.shift_remove(key);
        }
    }
}

#[cfg(test)]
fn suppressed(feature: &Value) -> bool {
    feature.get("suppressed").and_then(Value::as_bool) == Some(true)
}

/// The reference kinds that own a visibility overlay in the tree. A body is
/// shown from the Parts card, so a feature of any other kind has nothing for a
/// visibility write to toggle.
fn is_reference_kind(kind: &str) -> bool {
    matches!(kind, "sketch" | "helix" | "plane")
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
    if let Some(features) = existing_features_mut(doc) {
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
    if let Some(features) = existing_features_mut(doc) {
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
        // The frame belonged to the old pick. The next resolving solve, either
        // this edit's or the seed, records the new plane's frame. A re-pick
        // also adopts the current frame rule, so a legacy stamp does not carry
        // to the new plane.
        map.shift_remove("edit_frame");
        map.shift_remove("frame_rule");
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
        if value.is_null() {
            // A non-finite number crosses JSON as null; the TypeScript applier
            // refused the add rather than storing an invalid definition.
            return false;
        }
        if let Some(number) = value.as_f64() {
            match stored_number(number) {
                Some(stored) => *value = crate::mutations::defs::num(stored),
                None => return false,
            }
        } else if let Some(items) = value.as_array_mut() {
            for item in items {
                if let Some(number) = item.as_f64() {
                    *item = crate::mutations::defs::num(round_stored(number));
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
        // The TypeScript applier chose the default for a falsy definition
        // (`definition ? {...definition} : default`); a JSON null is the
        // crossing's spelling of an absent one.
        Some(Value::Null) | Some(Value::Bool(false)) | None => default_plane_definition(),
        Some(Value::Number(number)) if number.as_f64() == Some(0.0) => default_plane_definition(),
        Some(Value::String(text)) if text.is_empty() => default_plane_definition(),
        Some(Value::Object(map)) => Value::Object(map),
        // A truthy non-object is not a plane definition. Spreading a number or
        // a boolean yields no fields in JavaScript, so the empty object matches
        // those; a non-empty string or array would spread into junk index keys,
        // which the reducer deliberately does not reproduce.
        Some(_) => Value::Object(Map::new()),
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
                Some(stored) => crate::mutations::defs::num(stored),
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
    // Changing the definition is a re-pick of the plane: it adopts the current
    // world-up rule, while a saved sketch on it keeps its own legacy stamp and
    // the solve records the old frame beside the new primary one.
    map.shift_remove("frame_rule");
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
        let old_name = feature_label(feature).unwrap_or("").trim().to_string();
        let features = features_of(doc).map(Vec::as_slice).unwrap_or(&[]);
        if let Some(problem) = variable_rename_problem(features, feature_id_value, trimmed) {
            return Err(Refusal::refused(problem));
        }
        if let Some(feature) = find_feature_mut(doc, feature_id_value) {
            set_string(feature, "label", Some(trimmed.to_string()));
        }
        if !old_name.is_empty() && old_name != trimmed {
            rewrite_expression_name(doc, &old_name, trimmed);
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
) -> Result<(), Refusal> {
    let Some(feature) = find_feature_mut(doc, feature_id_value) else {
        // The applier contract: a missing feature is a silent no-op, unlike a
        // found feature whose kind owns no overlay.
        return Ok(());
    };
    let kind = feature_kind(feature).unwrap_or("");
    if !(is_reference_kind(kind) || kind == "origin") {
        return Err(Refusal::refused(
            "Only a sketch, helix, plane or the origin has a visibility toggle. \
             Hide the body from the Parts card.",
        ));
    }
    if visible_value {
        set_flag(feature, "visible", None);
        spend_auto_hide(feature, ctx);
    } else {
        set_flag(feature, "visible", Some(false));
    }
    Ok(())
}

fn toggle_visibility(doc: &mut Value, ctx: &PartContext, matches: fn(&Value) -> bool) {
    let Some(features) = existing_features_mut(doc) else {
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
        feature_kind(feature).is_some_and(is_reference_kind)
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
            root.shift_remove("length_unit");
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
/// dropped so a pick edit cannot silently lose the source. The source chips in
/// the defs family edit through the same list.
pub(crate) fn ensure_pattern_sources(
    sub: &mut Map<String, Value>,
    with_legacy: bool,
) -> Option<&mut Vec<Value>> {
    let list = match sub.shift_remove("source_features") {
        Some(Value::Array(list)) => {
            sub.shift_remove("source_feature");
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
            sub.shift_remove("source_feature");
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
    let current = sub.shift_remove(field);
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
                Some("hole") => "hole",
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
        "targets" => match feature_kind(feature) {
            Some("instance_pattern") => {
                normalize_ref_list(sub_mut(feature, "instance_pattern")?, "targets")
            }
            Some("derive_part") => normalize_ref_list(sub_mut(feature, "derive_part")?, "targets"),
            _ => None,
        },
        "source_features" => {
            let (key, with_legacy) = match feature_kind(feature) {
                Some("linear_pattern") => ("linear_pattern", true),
                Some("circular_pattern") => ("circular_pattern", true),
                Some("curve_pattern") => ("curve_pattern", true),
                Some("instance_pattern") => ("instance_pattern", true),
                Some("mirror") => ("mirror", true),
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
mod tests;
