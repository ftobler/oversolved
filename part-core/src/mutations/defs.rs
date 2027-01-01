//! Feature definitions: every reducer that builds a feature's own payload or
//! edits one field or pick list inside it (extrude, revolve, sweep, wrap,
//! fillet, chamfer, shell, move/delete face, boolean, the patterns, delete
//! body, hole, transform, mirror, split, variable, helix, import and sheet
//! metal).
//!
//! These reducers work on the payload as a JSON bag, the same object the
//! TypeScript appliers spread into a definition: the typed `PartMutation`
//! variant is the contract (field names, requiredness, `deny_unknown_fields`),
//! and serialising it back yields exactly the keys the caller sent, with an
//! explicit null kept apart from an absent key. That distinction is load
//! bearing here: a null or an empty string clears a key, an absent one writes
//! nothing.
//!
//! A write the TypeScript applier answered with a console warning is a silent
//! no-op here (`Ok(())` with whatever the applier had already written), and
//! only the source-chip refusals are user-facing errors.

mod derive;
mod patterns;

use serde_json::{Map, Value};

use doc_core::refusal::Refusal;

use crate::mutations::names::sanitize_identifier;
use crate::mutations::{feature_id, feature_kind, round_stored, EDGE_FLANGE_K_HINT};

pub(crate) type Bag = Map<String, Value>;

/// The payload keys every add carries beside its definition fields.
const META_KEYS: [&str; 4] = ["type", "featureId", "label", "insertAt"];

/// The distance a blind extrude is re-seeded with when it leaves through_all.
pub const DEFAULT_EXTRUDE_DISTANCE: f64 = 10.0;

/// The height a wrap starts with when the add does not name one.
pub const DEFAULT_WRAP_HEIGHT: f64 = 1.0;

// ─── JSON value rules ───

/// JavaScript truthiness of a JSON value.
pub(crate) fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(flag) => *flag,
        Value::Number(number) => number.as_f64().is_some_and(|x| x != 0.0 && !x.is_nan()),
        Value::String(text) => !text.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

/// The clear spelling of a setter: null or the empty string deletes the key.
pub(crate) fn is_clear(value: &Value) -> bool {
    value.is_null() || value.as_str() == Some("")
}

/// A number as JavaScript writes it back: an integral value is an integer, so
/// the re-serialised document reads `2`, not `2.0`.
pub(crate) fn num(value: f64) -> Value {
    if value.fract() == 0.0 && value.abs() < 9_007_199_254_740_992.0 {
        Value::from(value as i64)
    } else {
        Value::from(value)
    }
}

/// `round(value)` from `helpers.ts`, as a stored JSON number.
pub(crate) fn rounded(value: f64) -> Value {
    num(round_stored(value))
}

/// A numeric tuple rounds component by component; anything else passes.
fn round_components(items: &[Value]) -> Value {
    Value::Array(
        items
            .iter()
            .map(|item| match item.as_f64() {
                Some(x) if item.is_number() => rounded(x),
                _ => item.clone(),
            })
            .collect(),
    )
}

/// `setFeatureField`: the one boundary every stored feature scalar crosses.
/// An absent, null or empty value deletes the key; a number is rounded onto
/// the document grid; a list holding a number rounds per component.
pub(crate) fn set_feature_field(sub: &mut Bag, field: &str, value: Option<&Value>) {
    match value {
        None => {
            sub.shift_remove(field);
        }
        Some(value) if is_clear(value) => {
            sub.shift_remove(field);
        }
        Some(Value::Number(number)) => {
            let stored = number.as_f64().map(rounded).unwrap_or(Value::Null);
            sub.insert(field.to_string(), stored);
        }
        Some(Value::Array(items)) if items.iter().any(Value::is_number) => {
            sub.insert(field.to_string(), round_components(items));
        }
        Some(value) => {
            sub.insert(field.to_string(), value.clone());
        }
    }
}

/// `mergeInlineFields`: copy an add's inline fields through the setter rule.
pub(crate) fn merge_inline(target: &mut Bag, inline: &Bag) {
    for (field, value) in inline {
        set_feature_field(target, field, Some(value));
    }
}

/// `roundNumericFields` over a freshly built definition. A JSON number is
/// always finite, so unlike the TypeScript helper this cannot refuse.
fn round_numeric_fields(def: &mut Bag) {
    for value in def.values_mut() {
        if let Some(x) = value.as_f64().filter(|_| value.is_number()) {
            *value = rounded(x);
        } else if let Value::Array(items) = value {
            *value = round_components(items);
        }
    }
}

/// The add's definition fields: the payload without its meta keys and
/// without the named extras the reducer reads itself.
pub(crate) fn inline_of(payload: &Bag, extra: &[&str]) -> Bag {
    payload
        .iter()
        .filter(|(key, _)| !META_KEYS.contains(&key.as_str()) && !extra.contains(&key.as_str()))
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect()
}

/// The inline fields an allow-list accepts.
pub(crate) fn accepted_of(payload: &Bag, allowed: &[&str]) -> Bag {
    inline_of(payload, &[])
        .into_iter()
        .filter(|(key, _)| allowed.contains(&key.as_str()))
        .collect()
}

pub(crate) fn text<'a>(payload: &'a Bag, key: &str) -> &'a str {
    payload.get(key).and_then(Value::as_str).unwrap_or("")
}

fn label_or(payload: &Bag, fallback: &str) -> Value {
    Value::String(
        payload
            .get("label")
            .and_then(Value::as_str)
            .unwrap_or(fallback)
            .to_string(),
    )
}

/// A pick list from the payload: absent or null is the empty list.
fn pick_list(payload: &Bag, key: &str) -> Value {
    match payload.get(key) {
        Some(Value::Array(items)) => Value::Array(items.clone()),
        _ => Value::Array(Vec::new()),
    }
}

/// `sketchQuery ? [sketchQuery] : []`.
fn ref_seed(query: &str) -> Value {
    if query.is_empty() {
        Value::Array(Vec::new())
    } else {
        Value::Array(vec![Value::String(query.to_string())])
    }
}

/// `removableIndex`: a whole, in-range index; anything else is a silent no-op.
pub(crate) fn removable_index(len: usize, index: &Value) -> Option<usize> {
    let at = index.as_f64().filter(|_| index.is_number())?;
    if at.fract() != 0.0 || at < 0.0 || at >= len as f64 {
        return None;
    }
    Some(at as usize)
}

/// Toggle one string in a list: drop the first copy, else append it.
pub(crate) fn toggle_in(list: &mut Vec<Value>, value: &str) {
    match list.iter().position(|held| held.as_str() == Some(value)) {
        Some(index) => {
            list.remove(index);
        }
        None => list.push(Value::String(value.to_string())),
    }
}

// ─── the document ───

/// The first feature with this id, as `findFeature` reads it.
pub(crate) fn feature_mut<'a>(doc: &'a mut Value, id: &str) -> Option<&'a mut Value> {
    doc.get_mut("features")?
        .as_array_mut()?
        .iter_mut()
        .find(|feature| feature_id(feature) == Some(id))
}

/// `feature?.kind === kind ? feature[kind] : undefined`, for an object payload.
pub(crate) fn kind_sub_mut<'a>(doc: &'a mut Value, id: &str, kind: &str) -> Option<&'a mut Bag> {
    let feature = feature_mut(doc, id)?;
    if feature_kind(feature) != Some(kind) {
        return None;
    }
    feature.get_mut(kind)?.as_object_mut()
}

/// Append a feature, creating the list when the document has none.
pub(crate) fn push_feature(doc: &mut Value, feature: Bag) {
    let Some(root) = doc.as_object_mut() else {
        return;
    };
    let entry = root.entry("features").or_insert(Value::Null);
    if !truthy(entry) {
        *entry = Value::Array(Vec::new());
    }
    if let Some(features) = entry.as_array_mut() {
        features.push(Value::Object(feature));
    }
}

fn new_feature(payload: &Bag, kind: &str, label: Value) -> Bag {
    let mut feature = Bag::new();
    feature.insert(
        "id".to_string(),
        Value::String(text(payload, "featureId").to_string()),
    );
    feature.insert("kind".to_string(), Value::String(kind.to_string()));
    feature.insert("label".to_string(), label);
    feature
}

fn push_def(doc: &mut Value, payload: &Bag, kind: &str, fallback: &str, def: Bag) {
    let mut feature = new_feature(payload, kind, label_or(payload, fallback));
    feature.insert(kind.to_string(), Value::Object(def));
    push_feature(doc, feature);
}

/// The generic setter body: no sub-definition, or a field outside a closed
/// set, is a silent no-op; otherwise the value crosses `set_feature_field`.
pub(crate) fn set_sub_field(
    sub: Option<&mut Bag>,
    field: &str,
    value: Option<&Value>,
    allowed: Option<&[&str]>,
) -> bool {
    let Some(sub) = sub else {
        return false;
    };
    if allowed.is_some_and(|allowed| !allowed.contains(&field)) {
        return false;
    }
    set_feature_field(sub, field, value);
    true
}

fn setter_parts(payload: &Bag) -> (&str, &str, Option<&Value>) {
    (
        text(payload, "featureId"),
        text(payload, "field"),
        payload.get("value"),
    )
}

fn plain_setter(doc: &mut Value, payload: &Bag, kind: &str, allowed: Option<&[&str]>) {
    let (id, field, value) = setter_parts(payload);
    set_sub_field(kind_sub_mut(doc, id, kind), field, value, allowed);
}

// ─── the dispatch ───

/// Apply one defs-family mutation from its serialised payload.
pub(crate) fn apply(doc: &mut Value, payload: &Bag) -> Result<(), Refusal> {
    let kind = text(payload, "type");
    match kind {
        "add_extrude" => add_extrude(doc, payload),
        "set_extrude_field" => set_extrude_field(doc, payload),
        "add_extrude_profile" => toggle_ref(doc, payload, "extrude", "sketch", "sketchQuery"),
        "remove_extrude_profile" => remove_ref_at(doc, payload, "extrude", "sketch"),
        "add_revolve" => add_revolve(doc, payload),
        "set_revolve_field" => plain_setter(doc, payload, "revolve", None),
        "add_revolve_profile" => toggle_ref(doc, payload, "revolve", "sketch", "sketchQuery"),
        "remove_revolve_profile" => remove_ref_at(doc, payload, "revolve", "sketch"),
        "add_wrap" => add_with_seed(doc, payload, "wrap", "Wrap", wrap_seed(payload)),
        "set_wrap_field" => plain_setter(doc, payload, "wrap", None),
        "add_sweep" => add_with_seed(doc, payload, "sweep", "Sweep", sweep_seed(payload)),
        "set_sweep_field" => plain_setter(doc, payload, "sweep", None),
        "add_sweep_profile" => toggle_ref(doc, payload, "sweep", "sketch", "sketchQuery"),
        "remove_sweep_profile" => remove_ref_at(doc, payload, "sweep", "sketch"),
        "add_sweep_path" => toggle_ref(doc, payload, "sweep", "path", "pathQuery"),
        "remove_sweep_path" => remove_ref_at(doc, payload, "sweep", "path"),
        "add_import_step" => add_import_step(doc, payload),
        "add_fillet" => add_fillet(doc, payload),
        "add_chamfer" => add_chamfer(doc, payload),
        "set_fillet_field" => plain_setter(doc, payload, "fillet", None),
        "set_chamfer_field" => set_chamfer_field(doc, payload),
        "add_fillet_edge" => toggle_list(doc, payload, "fillet", "edges", "edgeQuery"),
        "remove_fillet_edge" => remove_list_at(doc, payload, "fillet", "edges"),
        "add_chamfer_edge" => toggle_list(doc, payload, "chamfer", "edges", "edgeQuery"),
        "remove_chamfer_edge" => remove_list_at(doc, payload, "chamfer", "edges"),
        "add_shell" => add_shell(doc, payload),
        "set_shell_field" => set_shell_field(doc, payload),
        "add_shell_face" => toggle_list(doc, payload, "shell", "faces", "faceQuery"),
        "remove_shell_face" => remove_list_at(doc, payload, "shell", "faces"),
        "add_move_face" => add_move_face(doc, payload),
        "set_move_face_field" => plain_setter(doc, payload, "move_face", None),
        "add_move_face_ref" => toggle_list(doc, payload, "move_face", "faces", "faceQuery"),
        "remove_move_face_ref" => remove_list_at(doc, payload, "move_face", "faces"),
        "add_delete_face" => add_delete_face(doc, payload),
        "add_delete_face_ref" => toggle_list(doc, payload, "delete_face", "faces", "faceQuery"),
        "remove_delete_face_ref" => remove_list_at(doc, payload, "delete_face", "faces"),
        "add_boolean" => add_with_seed(doc, payload, "boolean", "Boolean", boolean_seed()),
        "set_boolean_field" => plain_setter(doc, payload, "boolean", None),
        "add_boolean_tool" => add_boolean_tool(doc, payload),
        "remove_boolean_tool" => remove_boolean_tool(doc, payload),
        "add_delete_body" => add_delete_body(doc, payload),
        "add_delete_body_ref" => toggle_parts(doc, payload, "delete_body"),
        "remove_delete_body_ref" => remove_parts_at(doc, payload, "delete_body"),
        "add_hole" => add_hole(doc, payload),
        "set_hole_field" => set_hole_field(doc, payload),
        "add_hole_location" => toggle_ref(doc, payload, "hole", "sketch", "locationQuery"),
        "remove_hole_location" => remove_ref_at(doc, payload, "hole", "sketch"),
        "add_surface_mark" => add_surface_mark(doc, payload),
        "set_surface_mark_field" => set_surface_mark_field(doc, payload),
        "add_surface_mark_face" => toggle_list(doc, payload, "surface_mark", "faces", "faceQuery"),
        "remove_surface_mark_face" => remove_list_at(doc, payload, "surface_mark", "faces"),
        "add_transform" => add_transform(doc, payload)?,
        "set_transform_field" => set_transform_field(doc, payload)?,
        "add_transform_body" => toggle_parts(doc, payload, "transform"),
        "remove_transform_body" => remove_parts_at(doc, payload, "transform"),
        "add_split" => add_split(doc, payload),
        "set_split_field" => plain_setter(doc, payload, "split", Some(&SPLIT_FIELDS)),
        "add_split_body" => toggle_list(doc, payload, "split", "bodies", "bodyQuery"),
        "remove_split_body" => remove_list_at(doc, payload, "split", "bodies"),
        "add_variable" => add_variable(doc, payload),
        "set_variable_field" => plain_setter(doc, payload, "variable", None),
        "add_helix" => add_helix(doc, payload),
        "set_helix_field" => set_helix_field(doc, payload),
        "add_sheet_metal_start" => add_sheet_metal_start(doc, payload),
        "set_sheet_metal_start_field" => set_sheet_metal_start_field(doc, payload),
        "add_sheet_edge_flange" => add_sheet_edge_flange(doc, payload),
        "set_sheet_edge_flange_field" => {
            if text(payload, "field") == "k" {
                return Err(Refusal::refused(EDGE_FLANGE_K_HINT));
            }
            plain_setter(doc, payload, "sheet_edge_flange", Some(&EDGE_FLANGE_FIELDS))
        }
        "add_sheet_edge_flange_edge" => {
            toggle_list(doc, payload, "sheet_edge_flange", "edges", "edgeQuery")
        }
        "remove_sheet_edge_flange_edge" => {
            remove_list_at(doc, payload, "sheet_edge_flange", "edges")
        }
        "add_sheet_bend" => add_sheet_bend(doc, payload),
        "set_sheet_bend_field" => {
            plain_setter(doc, payload, "sheet_bend", Some(&SHEET_BEND_FIELDS))
        }
        "set_sheet_view" => set_sheet_view(doc, payload),
        "add_sheet_metal_end" => add_sheet_metal_end(doc, payload),
        "set_sheet_metal_end_field" => plain_setter(
            doc,
            payload,
            "sheet_metal_end",
            Some(&SHEET_METAL_END_FIELDS),
        ),
        "add_derive_part" | "set_derive_source" => return derive::apply(doc, kind, payload),
        _ => return patterns::apply(doc, kind, payload),
    }
    Ok(())
}

// ─── extrude ───

/// The operation-change side flip: cut works into the material the face normal
/// points away from, so a switch to cut takes the opposite side and a switch
/// back to add returns it. New keeps whatever side the user chose, and
/// symmetric has no side. Shared by the operation and through_all setters so
/// both couple the direction the same way.
fn switch_operation(sub: &mut Bag, previous_operation: &str, next_operation: &str) {
    let direction = sub
        .get("direction")
        .and_then(Value::as_str)
        .unwrap_or("normal");
    match (previous_operation, next_operation, direction) {
        ("add" | "new", "cut", "normal") => {
            sub.insert(
                "direction".to_string(),
                Value::String("reverse".to_string()),
            );
        }
        ("cut", "add", "reverse") => {
            sub.insert("direction".to_string(), Value::String("normal".to_string()));
        }
        _ => {}
    }
}

fn set_extrude_field(doc: &mut Value, payload: &Bag) {
    let (id, field, value) = setter_parts(payload);
    let Some(sub) = kind_sub_mut(doc, id, "extrude") else {
        return;
    };
    let previous_operation = sub
        .get("operation")
        .and_then(Value::as_str)
        .unwrap_or("add")
        .to_string();
    set_feature_field(sub, field, value);
    let value_text = value.and_then(Value::as_str);
    // The flip is part of this write, so one change stays one undo step.
    if field == "operation" {
        let next_operation = if value.is_none_or(is_clear) {
            "add"
        } else {
            value_text.unwrap_or("")
        };
        switch_operation(sub, &previous_operation, next_operation);
    }
    // Choosing through_all preselects the cut it describes through the same
    // side flip. It is a preselect, not a lock: the operation stays editable.
    // This reducer keeps the stored operation and side when leaving
    // through_all, the headless drive matches it, and the feature editor
    // (FeatureItemEditors) remembers the pre-through pair and restores it in
    // its leave batch while the stored values still equal the preselect.
    if field == "termination" && value_text == Some("through_all") && previous_operation != "cut" {
        sub.insert("operation".to_string(), Value::String("cut".to_string()));
        switch_operation(sub, &previous_operation, "cut");
    }
    // The distance is hidden under through_all, so a direct write must not
    // resurrect a value nobody can see; the kernel reads `depth` as its alias.
    if sub.get("termination").and_then(Value::as_str) == Some("through_all")
        && (field == "distance" || field == "depth")
    {
        sub.shift_remove("distance");
        sub.shift_remove("depth");
    }
    // Taper and twist are hidden off blind and under symmetric, and the
    // kernel refuses them there, so the switch clears them.
    if field == "direction" && value_text == Some("symmetric") {
        sub.shift_remove("taper");
        sub.shift_remove("twist");
    }
    if field == "termination" && matches!(value_text, Some("up_to" | "up_to_next" | "through_all"))
    {
        sub.shift_remove("taper");
        sub.shift_remove("twist");
    }
    if field == "termination" && !matches!(value_text, Some("up_to" | "up_to_next")) {
        sub.shift_remove("up_to_start");
    }
    if field == "termination" {
        if value_text == Some("through_all") {
            sub.shift_remove("distance");
            sub.shift_remove("depth");
        } else {
            // Leaving through_all settles a legacy `depth` under the current
            // name, then re-seeds the editor default only when neither held one.
            if !sub.contains_key("distance") {
                if let Some(depth) = sub.get("depth").cloned() {
                    sub.insert("distance".to_string(), depth);
                }
            }
            sub.shift_remove("depth");
            if !sub.contains_key("distance") {
                sub.insert("distance".to_string(), num(DEFAULT_EXTRUDE_DISTANCE));
            }
        }
    }
}

/// A taper or twist: the clear spellings store nothing, a number is rounded.
fn optional_scalar(value: Option<&Value>) -> Option<Value> {
    match value {
        None => None,
        Some(value) if is_clear(value) => None,
        Some(Value::Number(number)) => number.as_f64().map(rounded),
        Some(value) => Some(value.clone()),
    }
}

fn add_extrude(doc: &mut Value, payload: &Bag) {
    let termination = payload.get("termination").filter(|value| !is_clear(value));
    let through_all = termination.and_then(Value::as_str) == Some("through_all");
    // Every termination but through_all reads the distance, so its absence is
    // the boundary's refusal rather than a silent default depth.
    let distance = match payload.get("distance") {
        None if !through_all => return,
        None => None,
        Some(value) => match value.as_f64().filter(|_| value.is_number()) {
            Some(distance) => Some(distance),
            None => return,
        },
    };
    let up_to = payload.get("up_to").filter(|value| !is_clear(value));
    // A zero offset is the clear, like an empty up_to.
    let up_to_offset = match payload.get("up_to_offset") {
        None | Some(Value::Null) => None,
        Some(Value::Number(number)) => match number.as_f64() {
            Some(0.0) => None,
            Some(x) => Some(rounded(x)),
            None => None,
        },
        Some(Value::String(text)) if text.is_empty() => None,
        Some(value) => Some(value.clone()),
    };
    let mut extrude = Bag::new();
    extrude.insert("sketch".to_string(), ref_seed(text(payload, "sketchQuery")));
    if let (Some(distance), false) = (distance, through_all) {
        extrude.insert("distance".to_string(), rounded(distance));
    }
    let direction = payload
        .get("direction")
        .filter(|value| !value.is_null())
        .cloned()
        .unwrap_or_else(|| Value::String("normal".to_string()));
    extrude.insert("direction".to_string(), direction);
    if let Some(taper) = optional_scalar(payload.get("taper")) {
        extrude.insert("taper".to_string(), taper);
    }
    if let Some(twist) = optional_scalar(payload.get("twist")) {
        extrude.insert("twist".to_string(), twist);
    }
    if let Some(termination) = termination {
        extrude.insert("termination".to_string(), termination.clone());
    }
    if let Some(up_to) = up_to {
        extrude.insert("up_to".to_string(), up_to.clone());
    }
    if let Some(offset) = up_to_offset {
        extrude.insert("up_to_offset".to_string(), offset);
    }
    if payload.get("up_to_start").and_then(Value::as_str) == Some("surface") {
        extrude.insert(
            "up_to_start".to_string(),
            Value::String("surface".to_string()),
        );
    }
    for key in ["operation", "merge_target"] {
        if let Some(value) = payload.get(key) {
            extrude.insert(key.to_string(), value.clone());
        }
    }
    push_def(doc, payload, "extrude", "Extrude", extrude);
}

// ─── ref lists (`string | string[]`) ───

/// `normalizeRefList`: the live list, a truthy scalar as one entry, or empty.
fn ref_list(value: Option<&Value>) -> Vec<Value> {
    match value {
        Some(Value::Array(items)) => items.clone(),
        Some(value) if truthy(value) => vec![value.clone()],
        _ => Vec::new(),
    }
}

pub(crate) fn toggle_ref(doc: &mut Value, payload: &Bag, kind: &str, field: &str, query: &str) {
    let query = text(payload, query).to_string();
    let Some(sub) = kind_sub_mut(doc, text(payload, "featureId"), kind) else {
        return;
    };
    let mut list = ref_list(sub.get(field));
    toggle_in(&mut list, &query);
    sub.insert(field.to_string(), Value::Array(list));
}

pub(crate) fn remove_ref_at(doc: &mut Value, payload: &Bag, kind: &str, field: &str) {
    let index = payload.get("index").cloned().unwrap_or(Value::Null);
    let Some(sub) = kind_sub_mut(doc, text(payload, "featureId"), kind) else {
        return;
    };
    let mut list = ref_list(sub.get(field));
    // An out-of-range remove leaves even a scalar spelling as it was.
    let Some(at) = removable_index(list.len(), &index) else {
        return;
    };
    list.remove(at);
    sub.insert(field.to_string(), Value::Array(list));
}

// ─── pick lists (`string[]`) ───

fn list_mut<'a>(
    doc: &'a mut Value,
    payload: &Bag,
    kind: &str,
    field: &str,
) -> Option<&'a mut Vec<Value>> {
    kind_sub_mut(doc, text(payload, "featureId"), kind)?
        .get_mut(field)?
        .as_array_mut()
}

fn toggle_list(doc: &mut Value, payload: &Bag, kind: &str, field: &str, query: &str) {
    let query = text(payload, query).to_string();
    if let Some(list) = list_mut(doc, payload, kind, field) {
        toggle_in(list, &query);
    }
}

fn remove_list_at(doc: &mut Value, payload: &Bag, kind: &str, field: &str) {
    let index = payload.get("index").cloned().unwrap_or(Value::Null);
    if let Some(list) = list_mut(doc, payload, kind, field) {
        if let Some(at) = removable_index(list.len(), &index) {
            list.remove(at);
        }
    }
}

/// `_ensureParts`: a legacy singular `body` seeds the plural list a body
/// mutator indexes, so the original pick survives the next save.
fn ensure_parts(sub: &mut Bag) -> Option<&mut Vec<Value>> {
    if !sub.get("bodies").is_some_and(truthy) {
        let seeded = match sub.get("body") {
            Some(Value::String(body)) if !body.is_empty() => vec![Value::String(body.clone())],
            _ => Vec::new(),
        };
        sub.insert("bodies".to_string(), Value::Array(seeded));
        sub.shift_remove("body");
    }
    sub.get_mut("bodies")?.as_array_mut()
}

fn toggle_parts(doc: &mut Value, payload: &Bag, kind: &str) {
    let query = text(payload, "bodyQuery").to_string();
    let Some(sub) = kind_sub_mut(doc, text(payload, "featureId"), kind) else {
        return;
    };
    if let Some(list) = ensure_parts(sub) {
        toggle_in(list, &query);
    }
}

fn remove_parts_at(doc: &mut Value, payload: &Bag, kind: &str) {
    let index = payload.get("index").cloned().unwrap_or(Value::Null);
    let Some(sub) = kind_sub_mut(doc, text(payload, "featureId"), kind) else {
        return;
    };
    if let Some(list) = ensure_parts(sub) {
        if let Some(at) = removable_index(list.len(), &index) {
            list.remove(at);
        }
    }
}

// ─── revolve, wrap, sweep, boolean, import ───

fn add_revolve(doc: &mut Value, payload: &Bag) {
    let angle = payload.get("angle").cloned().unwrap_or(Value::Null);
    let Some(angle) = angle.as_f64().filter(|_| angle.is_number()) else {
        return;
    };
    let mut revolve = Bag::new();
    revolve.insert("sketch".to_string(), ref_seed(text(payload, "sketchQuery")));
    revolve.insert("angle".to_string(), rounded(angle));
    // A stored pick, not a default: an absent axis stays absent.
    if let Some(axis) = payload.get("axis").filter(|axis| truthy(axis)) {
        revolve.insert("axis".to_string(), axis.clone());
    }
    merge_inline(
        &mut revolve,
        &inline_of(payload, &["sketchQuery", "angle", "axis"]),
    );
    push_def(doc, payload, "revolve", "Revolve", revolve);
}

fn wrap_seed(payload: &Bag) -> (Bag, Vec<&'static str>) {
    let mut wrap = Bag::new();
    wrap.insert("sketch".to_string(), ref_seed(text(payload, "sketchQuery")));
    wrap.insert("height".to_string(), num(DEFAULT_WRAP_HEIGHT));
    (wrap, vec!["sketchQuery"])
}

fn sweep_seed(payload: &Bag) -> (Bag, Vec<&'static str>) {
    let mut sweep = Bag::new();
    sweep.insert("sketch".to_string(), ref_seed(text(payload, "sketchQuery")));
    sweep.insert("path".to_string(), ref_seed(text(payload, "pathQuery")));
    (sweep, vec!["sketchQuery", "pathQuery"])
}

fn boolean_seed() -> (Bag, Vec<&'static str>) {
    let mut boolean = Bag::new();
    boolean.insert("operation".to_string(), Value::String("union".to_string()));
    boolean.insert("target".to_string(), Value::String(String::new()));
    boolean.insert("tools".to_string(), Value::Array(Vec::new()));
    (boolean, Vec::new())
}

/// A seeded definition with every remaining payload field merged inline.
fn add_with_seed(
    doc: &mut Value,
    payload: &Bag,
    kind: &str,
    fallback: &str,
    (mut def, read): (Bag, Vec<&'static str>),
) {
    merge_inline(&mut def, &inline_of(payload, &read));
    push_def(doc, payload, kind, fallback, def);
}

fn add_import_step(doc: &mut Value, payload: &Bag) {
    let mut feature = Bag::new();
    feature.insert(
        "id".to_string(),
        Value::String(text(payload, "featureId").to_string()),
    );
    feature.insert("kind".to_string(), Value::String("import_step".to_string()));
    feature.insert(
        "file_id".to_string(),
        Value::String(text(payload, "fileId").to_string()),
    );
    if let Some(label) = payload.get("label").filter(|label| truthy(label)) {
        feature.insert("label".to_string(), label.clone());
    }
    if let Some(scale) = payload.get("scale") {
        feature.insert("scale".to_string(), scale.clone());
    }
    push_feature(doc, feature);
}

/// `value ?? fallback` for a payload key.
fn or_default(payload: &Bag, key: &str, fallback: Value) -> Value {
    payload
        .get(key)
        .filter(|value| !value.is_null())
        .cloned()
        .unwrap_or(fallback)
}

fn add_boolean_tool(doc: &mut Value, payload: &Bag) {
    let tool = text(payload, "tool").to_string();
    let Some(sub) = kind_sub_mut(doc, text(payload, "featureId"), "boolean") else {
        return;
    };
    let mut tools = match sub.get("tools") {
        Some(Value::Array(tools)) => tools.clone(),
        _ => Vec::new(),
    };
    toggle_in(&mut tools, &tool);
    sub.insert("tools".to_string(), Value::Array(tools));
}

fn remove_boolean_tool(doc: &mut Value, payload: &Bag) {
    let tool = text(payload, "tool").to_string();
    let Some(sub) = kind_sub_mut(doc, text(payload, "featureId"), "boolean") else {
        return;
    };
    let mut tools = match sub.get("tools") {
        Some(Value::Array(tools)) => tools.clone(),
        _ => Vec::new(),
    };
    tools.retain(|listed| listed.as_str() != Some(tool.as_str()));
    sub.insert("tools".to_string(), Value::Array(tools));
}

// ─── fillet, chamfer, shell, move face, delete face ───

fn add_fillet(doc: &mut Value, payload: &Bag) {
    let mut fillet = Bag::new();
    fillet.insert("edges".to_string(), pick_list(payload, "edges"));
    fillet.insert(
        "radius".to_string(),
        or_default(payload, "radius", num(1.0)),
    );
    round_numeric_fields(&mut fillet);
    push_def(doc, payload, "fillet", "Fillet", fillet);
}

fn add_chamfer(doc: &mut Value, payload: &Bag) {
    let mut chamfer = Bag::new();
    chamfer.insert("edges".to_string(), pick_list(payload, "edges"));
    chamfer.insert(
        "distance".to_string(),
        or_default(payload, "distance", num(1.0)),
    );
    chamfer.insert(
        "kind".to_string(),
        or_default(payload, "kind", Value::String("distance".to_string())),
    );
    chamfer.insert("angle".to_string(), or_default(payload, "angle", num(45.0)));
    // The asymmetric fields are stored only when authored.
    if let Some(distance2) = payload.get("distance2") {
        chamfer.insert("distance2".to_string(), distance2.clone());
    }
    if payload.get("reverse") == Some(&Value::Bool(true)) {
        chamfer.insert("reverse".to_string(), Value::Bool(true));
    }
    round_numeric_fields(&mut chamfer);
    push_def(doc, payload, "chamfer", "Chamfer", chamfer);
}

fn set_chamfer_field(doc: &mut Value, payload: &Bag) {
    let (id, field, value) = setter_parts(payload);
    let Some(sub) = kind_sub_mut(doc, id, "chamfer") else {
        return;
    };
    set_feature_field(sub, field, value);
    // The editor shows Distance 2 the moment Two distances is picked while the
    // kernel falls back to `distance`; seed the shown value so both agree.
    let two = value.and_then(Value::as_str) == Some("two_distance");
    if field == "kind" && two && sub.get("distance2").is_none_or(Value::is_null) {
        let seed = or_default(sub, "distance", num(1.0));
        sub.insert("distance2".to_string(), seed);
    }
}

/// A thickness the loader would refuse: strictly positive after the round.
fn refuse_shell_thickness(field: &str, value: Option<&Value>) -> bool {
    if field != "thickness" {
        return false;
    }
    match value.and_then(|value| value.as_f64().filter(|_| value.is_number())) {
        Some(thickness) => round_stored(thickness) <= 0.0,
        None => false,
    }
}

fn add_shell(doc: &mut Value, payload: &Bag) {
    let mut shell = Bag::new();
    shell.insert("faces".to_string(), pick_list(payload, "faces"));
    shell.insert(
        "thickness".to_string(),
        or_default(payload, "thickness", num(1.0)),
    );
    shell.insert(
        "direction".to_string(),
        or_default(payload, "direction", Value::String("inward".to_string())),
    );
    if payload.get("join").and_then(Value::as_str) == Some("arc") {
        shell.insert("join".to_string(), Value::String("arc".to_string()));
    }
    round_numeric_fields(&mut shell);
    if refuse_shell_thickness("thickness", shell.get("thickness")) {
        return;
    }
    push_def(doc, payload, "shell", "Shell", shell);
}

fn set_shell_field(doc: &mut Value, payload: &Bag) {
    let (id, field, value) = setter_parts(payload);
    let Some(sub) = kind_sub_mut(doc, id, "shell") else {
        return;
    };
    if refuse_shell_thickness(field, value) {
        return;
    }
    // Sharp is the default join, stored as the key's absence.
    if field == "join" && value.and_then(Value::as_str) == Some("sharp") {
        sub.shift_remove("join");
        return;
    }
    set_feature_field(sub, field, value);
}

const MOVE_FACE_FIELDS: [&str; 2] = ["faces", "distance"];
const SURFACE_MARK_FIELDS: [&str; 5] = ["faces", "full_length", "length", "reverse", "mark"];

fn add_move_face(doc: &mut Value, payload: &Bag) {
    let mut move_face = Bag::new();
    move_face.insert("faces".to_string(), Value::Array(Vec::new()));
    move_face.insert("distance".to_string(), num(5.0));
    merge_inline(&mut move_face, &accepted_of(payload, &MOVE_FACE_FIELDS));
    push_def(doc, payload, "move_face", "Move Face", move_face);
}

fn add_delete_face(doc: &mut Value, payload: &Bag) {
    let mut delete_face = Bag::new();
    delete_face.insert("faces".to_string(), pick_list(payload, "faces"));
    push_def(doc, payload, "delete_face", "Delete Face", delete_face);
}

// ─── delete body, hole, transform, split ───

fn add_delete_body(doc: &mut Value, payload: &Bag) {
    let mut delete_body = Bag::new();
    delete_body.insert("bodies".to_string(), pick_list(payload, "bodies"));
    push_def(doc, payload, "delete_body", "Delete Part", delete_body);
}

fn add_hole(doc: &mut Value, payload: &Bag) {
    let mut hole = Bag::new();
    hole.insert("sketch".to_string(), Value::Array(Vec::new()));
    hole.insert("diameter".to_string(), num(10.0));
    hole.insert("depth_mode".to_string(), Value::String("blind".to_string()));
    hole.insert("depth".to_string(), num(20.0));
    hole.insert(
        "direction".to_string(),
        Value::String("reverse".to_string()),
    );
    let defined = inline_of(payload, &[]);
    for (key, value) in &defined {
        hole.insert(key.clone(), value.clone());
    }
    // A legacy string sketch and an empty string both land as a location list.
    let locations = ref_list(hole.get("sketch"));
    hole.insert("sketch".to_string(), Value::Array(locations));
    // An inline empty target is the clear of that pick: store none, so the
    // solve drills the body its drill sites sit on.
    if hole
        .get("target")
        .is_some_and(|target| target.as_str() == Some(""))
    {
        hole.shift_remove("target");
    }
    // A through_all bore is sized by the body it cuts, so the blind default
    // depth is not part of its contract.
    let through_all = hole.get("depth_mode").and_then(Value::as_str) == Some("through_all");
    if through_all && !defined.contains_key("depth") {
        hole.shift_remove("depth");
    }
    round_numeric_fields(&mut hole);
    push_def(doc, payload, "hole", "Hole", hole);
}

fn set_hole_field(doc: &mut Value, payload: &Bag) {
    let (id, field, value) = setter_parts(payload);
    let Some(sub) = kind_sub_mut(doc, id, "hole") else {
        return;
    };
    // The sketch pick is a location list: a legacy string becomes a one-item
    // list and an empty string the empty list.
    if field == "sketch" {
        match value {
            Some(Value::String(sketch)) => {
                let list = if sketch.is_empty() {
                    Vec::new()
                } else {
                    vec![Value::String(sketch.clone())]
                };
                sub.insert("sketch".to_string(), Value::Array(list));
                return;
            }
            Some(Value::Array(items)) => {
                sub.insert("sketch".to_string(), Value::Array(items.clone()));
                return;
            }
            _ => {}
        }
    }
    set_feature_field(sub, field, value);
}

fn add_surface_mark(doc: &mut Value, payload: &Bag) {
    let mut mark = Bag::new();
    mark.insert("faces".to_string(), pick_list(payload, "faces"));
    mark.insert("full_length".to_string(), Value::Bool(true));
    let accepted = accepted_of(payload, &SURFACE_MARK_FIELDS);
    merge_inline(&mut mark, &accepted);
    if !mark.contains_key("mark") {
        mark.insert(
            "mark".to_string(),
            serde_json::json!({ "type": "thread", "nominal": 6.0, "pitch": 1.0 }),
        );
    }
    round_numeric_fields(&mut mark);
    push_def(doc, payload, "surface_mark", "Surface mark", mark);
}

fn set_surface_mark_field(doc: &mut Value, payload: &Bag) {
    let (id, field, value) = setter_parts(payload);
    let Some(sub) = kind_sub_mut(doc, id, "surface_mark") else {
        return;
    };
    if field == "faces" {
        match value {
            Some(Value::String(reference)) => {
                let list = if reference.is_empty() {
                    Vec::new()
                } else {
                    vec![Value::String(reference.clone())]
                };
                sub.insert("faces".to_string(), Value::Array(list));
                return;
            }
            Some(Value::Array(items)) => {
                sub.insert("faces".to_string(), Value::Array(items.clone()));
                return;
            }
            _ => {}
        }
    }
    set_feature_field(sub, field, value);
}

const TRANSFORM_TRANSLATION_FIELDS: [&str; 6] = [
    "translation",
    "translation_from",
    "translation_to",
    "direction_query",
    "distance",
    "invert",
];

/// The active translation kind a transform payload or stored definition means:
/// the authored kind, or the legacy inference (both point refs present is
/// target, otherwise manual).
fn transform_translation_kind(sub: &Map<String, Value>) -> &'static str {
    match sub.get("kind").and_then(Value::as_str) {
        Some("manual") => "manual",
        Some("target") => "target",
        Some("direction_distance") => "direction_distance",
        Some("directive_length") => "directive_length",
        _ => {
            let point_ref = |key: &str| {
                sub.get(key)
                    .and_then(Value::as_str)
                    .is_some_and(|text| !text.is_empty())
            };
            if point_ref("translation_from") && point_ref("translation_to") {
                "target"
            } else {
                "manual"
            }
        }
    }
}

fn transform_reads_field(kind: &str, field: &str) -> bool {
    match kind {
        "manual" => field == "translation",
        "target" => field == "translation_from" || field == "translation_to",
        "direction_distance" => matches!(field, "direction_query" | "distance" | "invert"),
        "directive_length" => field == "direction_query" || field == "invert",
        _ => true,
    }
}

fn refuse_unread_transform_field(mutation: &str, kind: &str, field: &str) -> Result<(), Refusal> {
    if TRANSFORM_TRANSLATION_FIELDS.contains(&field) && !transform_reads_field(kind, field) {
        return Err(Refusal::refused(format!(
            "{mutation} field \"{field}\": {field} is not read in {kind} mode"
        )));
    }
    Ok(())
}

fn refuse_negative_transform_distance(
    mutation: &str,
    field: &str,
    value: &Value,
) -> Result<(), Refusal> {
    if field == "distance" && value.as_f64().is_some_and(|number| number < 0.0) {
        return Err(Refusal::refused(format!(
            "{mutation} field \"distance\" must be 0 or more, got {value}"
        )));
    }
    Ok(())
}

fn add_transform(doc: &mut Value, payload: &Bag) -> Result<(), Refusal> {
    let kind = transform_translation_kind(payload);
    for field in TRANSFORM_TRANSLATION_FIELDS {
        let Some(value) = payload.get(field) else {
            continue;
        };
        if value.is_null() {
            continue;
        }
        refuse_unread_transform_field("add_transform", kind, field)?;
        refuse_negative_transform_distance("add_transform", field, value)?;
    }
    let mut transform = Bag::new();
    transform.insert("bodies".to_string(), Value::Array(Vec::new()));
    transform.insert("operation".to_string(), Value::String("new".to_string()));
    let supplied = |key: &str| payload.get(key).is_some_and(|value| !value.is_null());
    let point_ref = |key: &str| {
        payload
            .get(key)
            .and_then(Value::as_str)
            .is_some_and(|text| !text.is_empty())
    };
    // Old payloads with both point refs and no kind keep their no-kind shape so
    // the kernel keeps taking the legacy point-pair path.
    if !supplied("kind") && !(point_ref("translation_from") && point_ref("translation_to")) {
        transform.insert("kind".to_string(), Value::String("manual".to_string()));
    }
    transform.insert("translation".to_string(), Value::Array(vec![num(0.0); 3]));
    transform.insert("rotation_angle".to_string(), num(0.0));
    transform.insert("scale".to_string(), num(1.0));
    merge_inline(&mut transform, &inline_of(payload, &[]));
    // The axis spelling's seeded zero angle is not authored intent beside an
    // Euler triple, and the kernel refuses the pair.
    if supplied("rotation_euler") && !supplied("rotation_angle") {
        transform.shift_remove("rotation_angle");
    }
    push_def(doc, payload, "transform", "Transform", transform);
    Ok(())
}

fn set_transform_field(doc: &mut Value, payload: &Bag) -> Result<(), Refusal> {
    let (id, field, value) = setter_parts(payload);
    let Some(sub) = kind_sub_mut(doc, id, "transform") else {
        return Ok(());
    };
    if let Some(value) = value {
        if !value.is_null() {
            let kind = transform_translation_kind(sub);
            refuse_unread_transform_field("set_transform_field", kind, field)?;
            refuse_negative_transform_distance("set_transform_field", field, value)?;
        }
    }
    set_feature_field(sub, field, value);
    Ok(())
}

const SPLIT_KEEPS: [&str; 3] = ["above", "below", "both"];
const SPLIT_FIELDS: [&str; 3] = ["bodies", "plane", "keep"];

fn add_split(doc: &mut Value, payload: &Bag) {
    let keep = payload.get("keep");
    if let Some(keep) = keep {
        if !keep
            .as_str()
            .is_some_and(|keep| SPLIT_KEEPS.contains(&keep))
        {
            return;
        }
    }
    let mut split = Bag::new();
    split.insert("bodies".to_string(), pick_list(payload, "bodies"));
    split.insert(
        "plane".to_string(),
        or_default(payload, "plane", Value::String(String::new())),
    );
    // A new split keeps both sides unless the payload names one.
    split.insert(
        "keep".to_string(),
        keep.cloned()
            .unwrap_or_else(|| Value::String("both".to_string())),
    );
    push_def(doc, payload, "split", "Split", split);
}

// ─── variable, helix ───

const VARIABLE_FIELDS: [&str; 3] = ["expression", "value", "unit"];

/// The sanitised base, made unique against the other variables' labels with
/// `_2`, `_3`, ...: the label is the downstream reference name.
fn unique_variable_name(base: &str, doc: &Value) -> String {
    let name = sanitize_identifier(base);
    let mut used: Vec<&str> = Vec::new();
    if let Some(features) = doc.get("features").and_then(Value::as_array) {
        for feature in features {
            if feature_kind(feature) == Some("variable") {
                if let Some(label) = feature.get("label").and_then(Value::as_str) {
                    used.push(label);
                }
            }
            if feature_kind(feature) == Some("sketch") {
                if let Some(rows) = feature.get("constraints").and_then(Value::as_array) {
                    for row in rows {
                        if let Some(name) = row.get("name").and_then(Value::as_str) {
                            used.push(name);
                        }
                    }
                }
            }
        }
    }
    if !used.contains(&name.as_str()) {
        return name;
    }
    let mut counter = 2;
    while used.contains(&format!("{name}_{counter}").as_str()) {
        counter += 1;
    }
    format!("{name}_{counter}")
}

fn add_variable(doc: &mut Value, payload: &Bag) {
    let base = payload
        .get("label")
        .and_then(Value::as_str)
        .unwrap_or("var");
    let name = unique_variable_name(base, doc);
    let mut variable = Bag::new();
    variable.insert("expression".to_string(), num(0.0));
    merge_inline(&mut variable, &accepted_of(payload, &VARIABLE_FIELDS));
    let mut feature = new_feature(payload, "variable", Value::String(name));
    feature.insert("variable".to_string(), Value::Object(variable));
    push_feature(doc, feature);
}

const HELIX_FIELDS: [&str; 14] = [
    "reference",
    "radius_mode",
    "mode",
    "hand",
    "direction",
    "height_from_reference",
    "radius",
    "pitch",
    "turns",
    "height",
    "helix_angle",
    "offset",
    "start_angle",
    "auto_hidden",
];

/// A helix angle the loader would refuse: its parametrisation degenerates at
/// 0 and 90, judged on the rounded value the write would store.
fn refuse_helix_angle(field: &str, value: Option<&Value>) -> bool {
    if field != "helix_angle" {
        return false;
    }
    match value.and_then(|value| value.as_f64().filter(|_| value.is_number())) {
        Some(angle) => {
            let angle = round_stored(angle);
            !(angle > 0.0 && angle < 90.0)
        }
        None => false,
    }
}

fn add_helix(doc: &mut Value, payload: &Bag) {
    let mut helix = Bag::new();
    for (key, value) in [
        ("radius_mode", Value::String("derived".to_string())),
        ("mode", Value::String("pitch_turns".to_string())),
        ("pitch", num(1.0)),
        ("turns", num(5.0)),
        ("height", num(5.0)),
        ("helix_angle", num(5.0)),
        ("offset", num(0.0)),
        ("start_angle", num(0.0)),
        ("hand", Value::String("right".to_string())),
        ("direction", Value::String("normal".to_string())),
    ] {
        helix.insert(key.to_string(), value);
    }
    let mut accepted = accepted_of(payload, &HELIX_FIELDS);
    accepted.shift_remove("auto_hidden");
    if refuse_helix_angle("helix_angle", accepted.get("helix_angle")) {
        return;
    }
    merge_inline(&mut helix, &accepted);
    let mut feature = new_feature(payload, "helix", label_or(payload, "Helix"));
    feature.insert("helix".to_string(), Value::Object(helix));
    // The one-shot hide stamp belongs to the feature row, not the helix def.
    if let Some(hidden) = payload.get("auto_hidden") {
        feature.insert("auto_hidden".to_string(), hidden.clone());
    }
    push_feature(doc, feature);
}

fn set_helix_field(doc: &mut Value, payload: &Bag) {
    let (id, field, value) = setter_parts(payload);
    let Some(sub) = kind_sub_mut(doc, id, "helix") else {
        return;
    };
    if refuse_helix_angle(field, value) {
        return;
    }
    set_feature_field(sub, field, value);
}

// ─── sheet metal ───

const SHEET_METAL_START_FIELDS: [&str; 5] = [
    "fixed_face",
    "thickness",
    "k_factor",
    "default_radius",
    "rips",
];
const EDGE_FLANGE_FIELDS: [&str; 8] = [
    "edges",
    "length",
    "length_ref",
    "angle",
    "direction",
    "radius",
    "start_offset",
    "end_offset",
];
const SHEET_BEND_FIELDS: [&str; 6] = [
    "line",
    "angle",
    "direction",
    "radius",
    "fixed_side",
    "line_position",
];
const SHEET_METAL_END_FIELDS: [&str; 2] = ["start", "result"];

/// The rips bag a write may carry, copied field by field; a non-object is no
/// rips at all.
fn sheet_rips(value: &Value) -> Option<Value> {
    let raw = value.as_object()?;
    let mut rips = Bag::new();
    if let Some(Value::Array(targets)) = raw.get("targets") {
        rips.insert("targets".to_string(), Value::Array(targets.clone()));
    }
    for key in ["gap", "relief"] {
        if let Some(value) = raw.get(key) {
            rips.insert(key.to_string(), value.clone());
        }
    }
    Some(Value::Object(rips))
}

fn add_sheet_metal_start(doc: &mut Value, payload: &Bag) {
    let mut start = Bag::new();
    // Empty is the form's "waiting for the pick" state; the leaf refuses it.
    start.insert("fixed_face".to_string(), Value::String(String::new()));
    start.insert("k_factor".to_string(), num(sheet_core::DEFAULT_K_FACTOR));
    let mut accepted = accepted_of(payload, &SHEET_METAL_START_FIELDS);
    if let Some(rips) = accepted.shift_remove("rips") {
        if let Some(rips) = sheet_rips(&rips) {
            accepted.insert("rips".to_string(), rips);
        }
    }
    merge_inline(&mut start, &accepted);
    push_def(
        doc,
        payload,
        "sheet_metal_start",
        "Convert to sheet metal",
        start,
    );
}

fn set_sheet_metal_start_field(doc: &mut Value, payload: &Bag) {
    let (id, field, value) = setter_parts(payload);
    let stored = if field == "rips" {
        value.and_then(sheet_rips)
    } else {
        value.cloned()
    };
    set_sub_field(
        kind_sub_mut(doc, id, "sheet_metal_start"),
        field,
        stored.as_ref(),
        Some(&SHEET_METAL_START_FIELDS),
    );
}

fn add_sheet_edge_flange(doc: &mut Value, payload: &Bag) {
    let mut flange = Bag::new();
    flange.insert("edges".to_string(), pick_list(payload, "edges"));
    flange.insert(
        "length".to_string(),
        or_default(payload, "length", num(10.0)),
    );
    for (key, fallback) in [("length_ref", "outer"), ("angle", ""), ("direction", "up")] {
        let fallback = if key == "angle" {
            num(90.0)
        } else {
            Value::String(fallback.to_string())
        };
        flange.insert(key.to_string(), or_default(payload, key, fallback));
    }
    let mut accepted = accepted_of(payload, &EDGE_FLANGE_FIELDS);
    accepted.shift_remove("edges");
    merge_inline(&mut flange, &accepted);
    round_numeric_fields(&mut flange);
    push_def(doc, payload, "sheet_edge_flange", "Edge flange", flange);
}

fn add_sheet_bend(doc: &mut Value, payload: &Bag) {
    let mut bend = Bag::new();
    // Empty is the form's waiting-for-the-pick state; the leaf refuses it.
    bend.insert(
        "line".to_string(),
        Value::String(text(payload, "line").to_string()),
    );
    for (key, fallback) in [
        ("angle", num(90.0)),
        ("direction", Value::String("up".to_string())),
        ("fixed_side", Value::String("left".to_string())),
        ("line_position", Value::String("middle".to_string())),
    ] {
        bend.insert(key.to_string(), or_default(payload, key, fallback));
    }
    let mut accepted = accepted_of(payload, &SHEET_BEND_FIELDS);
    accepted.shift_remove("line");
    merge_inline(&mut bend, &accepted);
    round_numeric_fields(&mut bend);
    push_def(doc, payload, "sheet_bend", "Sheet bend", bend);
}

/// The view toggle is a top-level field the kernel never reads.
fn set_sheet_view(doc: &mut Value, payload: &Bag) {
    let view = text(payload, "view").to_string();
    let Some(feature) = feature_mut(doc, text(payload, "featureId")) else {
        return;
    };
    if feature_kind(feature) != Some("sheet_metal_start")
        || !matches!(view.as_str(), "folded" | "flat")
    {
        return;
    }
    if let Some(map) = feature.as_object_mut() {
        map.insert("sheet_view".to_string(), Value::String(view));
    }
}

fn add_sheet_metal_end(doc: &mut Value, payload: &Bag) {
    let mut end = Bag::new();
    // An empty start is the form's waiting state; the leaf refuses it.
    end.insert("start".to_string(), Value::String(String::new()));
    end.insert("result".to_string(), Value::String("bent".to_string()));
    merge_inline(&mut end, &accepted_of(payload, &SHEET_METAL_END_FIELDS));
    push_def(doc, payload, "sheet_metal_end", "End sheet metal", end);
}

#[cfg(test)]
mod tests;
