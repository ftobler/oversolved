//! User-facing names and the variable-name rule, ported from
//! `utils/core/displayNames.ts` and `kernel/features/variable.ts`.
//!
//! A refusal message names what the user chose, never a raw id, so the reorder
//! guard and the variable rename need the same words the TypeScript helpers use.
//! Keeping them here means the refusal is produced inside the reducer instead of
//! being handed in through the context.

use serde_json::Value;

use crate::mutations::{feature_id, feature_kind, feature_label, features_of};

/// Kind words whose stored spelling differs from the words the UI uses.
fn feature_kind_word(kind: &str) -> String {
    if kind == "delete_body" {
        "delete part".to_string()
    } else {
        kind.replace('_', " ")
    }
}

/// The word the user reads for an entity kind, from the entity registry. Null
/// for a kind the app does not have.
fn entity_kind_word(kind: &str) -> Option<&'static str> {
    Some(match kind {
        "line" => "line",
        "circle" => "circle",
        "arc" => "arc",
        "ellipse" => "ellipse",
        "spline" => "bezier",
        "fit_spline" => "spline",
        "point" => "point",
        "project" => "project",
        _ => return None,
    })
}

/// One entity's name: its 1-based ordinal among the sketch's entities of that
/// kind. Null for a dangling ref or an unknown kind.
pub(crate) fn entity_display_name(sketch: &Value, eid: &str) -> Option<String> {
    let entities = sketch.get("entities").and_then(Value::as_array);
    let entities = entities.map(Vec::as_slice).unwrap_or(&[]);
    let at = entities
        .iter()
        .position(|entity| entity.get("id").and_then(Value::as_str) == Some(eid))?;
    let kind = entities[at].get("kind").and_then(Value::as_str)?;
    let word = entity_kind_word(kind)?;
    let mut ordinal = 0;
    for entity in entities.iter().take(at + 1) {
        if entity.get("kind").and_then(Value::as_str) == Some(kind) {
            ordinal += 1;
        }
    }
    Some(format!("{word} {ordinal}"))
}

/// The lower-cased registry label of a constraint kind
/// (`registry/constraintRegistry.ts`). A vitest pins this table to the
/// registry, so a relabel there fails until it is mirrored here.
pub(crate) fn constraint_kind_word(kind: &str) -> Option<&'static str> {
    Some(match kind {
        "horizontal" => "horizontal",
        "vertical" => "vertical",
        "coincident" => "coincident",
        "concentric" => "concentric",
        "equal_length" => "equal",
        "parallel" => "parallel",
        "normal" => "normal",
        "tangent" => "tangent",
        "midpoint" => "midpoint",
        "fixed" => "fixed",
        "group" => "group",
        "colinear" => "colinear",
        "projection" => "projection",
        "length" => "length",
        "radius" => "radius",
        "diameter" => "diameter",
        "point_distance" => "point distance",
        "point_distance_x" => "horizontal point distance",
        "point_distance_y" => "vertical point distance",
        "line_distance" => "line distance",
        "angle" => "angle",
        "radius_difference" => "radius difference",
        _ => return None,
    })
}

/// One constraint's name: its kind word and 1-based ordinal among the sketch's
/// constraints of that kind (`constraintDisplayName`).
pub(crate) fn constraint_display_name(sketch: &Value, cid: &str) -> Option<String> {
    let constraints = sketch.get("constraints").and_then(Value::as_array);
    let constraints = constraints.map(Vec::as_slice).unwrap_or(&[]);
    let at = constraints
        .iter()
        .position(|row| row.get("id").and_then(Value::as_str) == Some(cid))?;
    let kind = constraints[at].get("kind").and_then(Value::as_str)?;
    let word = constraint_kind_word(kind)?;
    let ordinal = constraints
        .iter()
        .take(at + 1)
        .filter(|row| row.get("kind").and_then(Value::as_str) == Some(kind))
        .count();
    Some(format!("{word} {ordinal}"))
}

/// Normalise a label or kind spelling for the default-label comparison.
fn normalise_kind_text(text: &str) -> String {
    text.trim()
        .replace('_', " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

/// The add commands' default label for a kind, title-cased per word.
fn default_kind_label(word: &str) -> String {
    word.split(' ')
        .map(|part| {
            let mut chars = part.chars();
            match chars.next() {
                Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn default_label_prefixes(kind: &str) -> Option<&'static str> {
    Some(match kind {
        "linear_pattern" => "Linear Pattern",
        "circular_pattern" => "Circular Pattern",
        "curve_pattern" => "Curve Pattern",
        "instance_pattern" => "Instance Pattern",
        _ => return None,
    })
}

fn default_label_aliases(kind: &str) -> &'static [&'static str] {
    match kind {
        "linear_pattern" | "circular_pattern" | "curve_pattern" => &["Pattern"],
        _ => &[],
    }
}

/// Split a label into its kind text and an optional trailing generated ordinal.
/// The TypeScript regex is `^(.+?)(?:\s+(\d+))?$`: the lazy group plus the
/// anchored end makes the suffix the LAST whitespace-delimited run of digits.
fn split_trailing_ordinal(label: &str) -> Option<(&str, Option<&str>)> {
    let trimmed = label.trim();
    if trimmed.is_empty() {
        return None;
    }
    // The digits are an ASCII suffix, but the separator is `\s+`: any Unicode
    // whitespace run, matching `trim_end` and JavaScript's `\s`.
    let digits_start = trimmed.trim_end_matches(|c: char| c.is_ascii_digit()).len();
    if digits_start == trimmed.len() {
        return Some((trimmed, None));
    }
    let before = &trimmed[..digits_start];
    let kind = before.trim_end();
    if kind.len() == before.len() {
        // Digits attached to a non-space (an identifier), not an ordinal suffix.
        return Some((trimmed, None));
    }
    if kind.is_empty() {
        return Some((trimmed, None));
    }
    Some((kind, Some(&trimmed[digits_start..])))
}

/// Whether a label merely repeats the kind (an add command's default label).
fn repeats_kind_word(kind: &str, label: &str, word: &str) -> bool {
    let Some((label_kind, ordinal)) = split_trailing_ordinal(label) else {
        return false;
    };
    if normalise_kind_text(label_kind) != normalise_kind_text(word) {
        return false;
    }
    if let Some(_ordinal) = ordinal {
        return label_kind == label_kind.to_lowercase()
            || default_label_prefixes(kind) == Some(label_kind);
    }
    let mut defaults = vec![default_kind_label(word), word.to_string()];
    defaults.extend(
        default_label_aliases(kind)
            .iter()
            .map(|entry| entry.to_string()),
    );
    defaults.iter().any(|candidate| candidate == label)
}

/// One feature's name as the user reads it: its label, or its kind and 1-based
/// ordinal among the features of that kind. Never the id.
pub(crate) fn feature_display_name(feature: Option<&Value>, features: &[Value]) -> String {
    let id = feature.and_then(feature_id).unwrap_or("");
    let row = features
        .iter()
        .find(|candidate| !id.is_empty() && feature_id(candidate) == Some(id))
        .or(feature);
    let kind = row
        .and_then(feature_kind)
        .or_else(|| feature.and_then(feature_kind))
        .unwrap_or("feature");
    let word = feature_kind_word(kind);
    let label = row.and_then(feature_label).unwrap_or("").trim();
    if !label.is_empty() && !repeats_kind_word(kind, label, &word) {
        return format!("{word} '{label}'");
    }
    let mut ordinal = 0;
    for candidate in features {
        if feature_kind(candidate) != Some(kind) {
            continue;
        }
        ordinal += 1;
        if feature_id(candidate) == Some(id) {
            return format!("{word} {ordinal}");
        }
    }
    format!("the {word}")
}

fn is_identifier(name: &str) -> bool {
    let mut chars = name.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !(first.is_ascii_alphabetic() || first == '_' || first == '$') {
        return false;
    }
    chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '$')
}

const RESERVED: &[&str] = &["pi", "e", "i", "Infinity", "NaN", "true", "false", "null"];

/// Replace invalid identifier characters with `_`; prefix a leading digit;
/// fall back to `var`. Shared by the rename refusal's suggestion and the
/// variable add. The TypeScript regex replaces UTF-16 code units, so a
/// character outside the BMP becomes two underscores there and here.
pub(crate) fn sanitize_identifier(text: &str) -> String {
    let mut cleaned = String::with_capacity(text.len());
    for c in text.chars() {
        if c.is_ascii_alphanumeric() || c == '_' || c == '$' {
            cleaned.push(c);
        } else {
            for _ in 0..c.len_utf16() {
                cleaned.push('_');
            }
        }
    }
    if !cleaned
        .chars()
        .any(|c| c.is_ascii_alphanumeric() || c == '$')
    {
        return "var".to_string();
    }
    if cleaned.starts_with(|c: char| c.is_ascii_digit()) {
        return format!("var_{cleaned}");
    }
    cleaned
}

fn invalid_variable_name_problem(name: &str) -> String {
    format!(
        "\"{name}\" is not a valid name: use letters, digits and _ only \
         (a - reads as minus in an expression). Try \"{}\".",
        sanitize_identifier(name)
    )
}

/// Which document element a name is being given to, so the duplicate check can
/// exclude the element being renamed and a clear can detect references.
#[derive(Clone, Copy)]
pub(crate) enum NameOwner<'a> {
    Expression(&'a str),
    Dimension {
        feature_id: &'a str,
        constraint_id: &'a str,
    },
}

/// Why `name` cannot be given to `owner`, or None when it can. Expressions and
/// named dimensions share one namespace: both kinds of collision are checked
/// from every owner, and a cleared dimension name is refused while any
/// expression still references it.
pub(crate) fn name_problem(doc: &Value, owner: NameOwner<'_>, name: &str) -> Option<String> {
    let features = features_of(doc).map(Vec::as_slice).unwrap_or(&[]);
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return match owner {
            NameOwner::Expression(_) => Some("An expression needs a name.".to_string()),
            NameOwner::Dimension {
                feature_id: feature_id_value,
                constraint_id,
            } => {
                let old = features
                    .iter()
                    .find(|feature| feature_id(feature) == Some(feature_id_value))
                    .and_then(|feature| {
                        feature
                            .get("constraints")
                            .and_then(Value::as_array)
                            .and_then(|rows| {
                                rows.iter().find_map(|row| {
                                    (row.get("id").and_then(Value::as_str) == Some(constraint_id))
                                        .then(|| row.get("name").and_then(Value::as_str))
                                        .flatten()
                                })
                            })
                    })
                    .map(str::trim)
                    .filter(|old| !old.is_empty());
                let old = old?;
                first_reference_feature(
                    doc,
                    old,
                    Some((feature_id_value, constraint_id)),
                )
                .map(|index| {
                    format!(
                        "The name \"{old}\" is used by {}; remove that reference before clearing it.",
                        feature_display_name(Some(&features[index]), features)
                    )
                })
            }
        };
    }
    if !is_identifier(trimmed) {
        if trimmed.starts_with(|c: char| c.is_ascii_digit()) {
            return Some(format!(
                "\"{trimmed}\" is not a valid name: it must start with a letter or _."
            ));
        }
        return Some(invalid_variable_name_problem(trimmed));
    }
    if RESERVED.contains(&trimmed) {
        let phrase = match owner {
            NameOwner::Expression(_) => "an expression",
            NameOwner::Dimension { .. } => "a dimension",
        };
        return Some(format!(
            "\"{trimmed}\" is a built-in constant and cannot name {phrase}."
        ));
    }
    let expression_collision = features.iter().any(|feature| {
        feature_kind(feature) == Some("variable")
            && feature_label(feature) == Some(trimmed)
            && !matches!(owner, NameOwner::Expression(id) if feature_id(feature) == Some(id))
    });
    if expression_collision {
        return Some(format!("An expression named \"{trimmed}\" already exists."));
    }
    let dimension_collision = features.iter().any(|feature| {
        if feature_kind(feature) != Some("sketch") {
            return false;
        }
        feature
            .get("constraints")
            .and_then(Value::as_array)
            .is_some_and(|rows| {
                rows.iter().any(|row| {
                    if row.get("name").and_then(Value::as_str) != Some(trimmed) {
                        return false;
                    }
                    !matches!(
                        owner,
                        NameOwner::Dimension { feature_id, constraint_id }
                            if feature.get("id").and_then(Value::as_str) == Some(feature_id)
                                && row.get("id").and_then(Value::as_str) == Some(constraint_id)
                    )
                })
            })
    });
    if dimension_collision {
        return Some(format!("A dimension named \"{trimmed}\" already exists."));
    }
    None
}

/// Why `name` cannot be variable `feature_id`'s new label, or None when it can.
/// Kept as the slice-shaped entry older callers and tests read; the rule itself
/// lives in `name_problem`.
pub(crate) fn variable_rename_problem(
    features: &[Value],
    feature_id_value: &str,
    name: &str,
) -> Option<String> {
    let doc = serde_json::json!({ "features": features });
    name_problem(&doc, NameOwner::Expression(feature_id_value), name)
}

/// The expression-capable payload of a feature kind: its sub-dictionary key
/// (empty for a feature-level field) and the fields that may hold expressions.
/// Mirrors `EXPR_FIELDS_BY_KIND` in `app/src/kernel/evalExpr.ts`.
fn expression_fields(kind: &str) -> Option<(&'static str, &'static [&'static str])> {
    Some(match kind {
        "variable" => ("variable", &["expression"]),
        "extrude" => ("extrude", &["distance", "taper", "twist", "up_to_offset"]),
        "revolve" => ("revolve", &["angle"]),
        "wrap" => ("wrap", &["height"]),
        "fillet" => ("fillet", &["radius"]),
        "chamfer" => ("chamfer", &["distance", "angle", "distance2"]),
        "shell" => ("shell", &["thickness"]),
        "move_face" => ("move_face", &["distance"]),
        "hole" => (
            "hole",
            &[
                "diameter",
                "depth",
                "cb_diameter",
                "cb_depth",
                "cs_angle",
                "tip_angle",
                "thread_depth",
            ],
        ),
        "surface_mark" => ("surface_mark", &["length"]),
        "linear_pattern" => (
            "linear_pattern",
            &[
                "count",
                "pitch",
                "count_2",
                "pitch_2",
                "direction",
                "direction_2",
            ],
        ),
        "circular_pattern" => ("circular_pattern", &["count", "angle"]),
        "curve_pattern" => ("curve_pattern", &["count", "distance"]),
        "derive_part" => ("derive_part", &["rotation"]),
        "transform" => ("transform", &["rotation_angle", "scale"]),
        "plane" => (
            "definition",
            &["offset", "angle", "rotation", "rotation_angle"],
        ),
        "helix" => (
            "helix",
            &[
                "radius",
                "pitch",
                "turns",
                "height",
                "helix_angle",
                "offset",
                "start_angle",
            ],
        ),
        "sheet_bend" => ("sheet_bend", &["angle", "radius"]),
        "sheet_metal_start" => (
            "sheet_metal_start",
            &["thickness", "k_factor", "default_radius", "rips.gap"],
        ),
        "sheet_edge_flange" => (
            "sheet_edge_flange",
            &["length", "angle", "radius", "start_offset", "end_offset"],
        ),
        "import_step" => ("", &["scale"]),
        "boolean" => ("boolean", &["clearance"]),
        _ => return None,
    })
}

fn is_identifier_start(byte: u8) -> bool {
    byte.is_ascii_alphabetic() || byte == b'_' || byte == b'$'
}

fn is_identifier_continue(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'$'
}

/// Replace (or, without a replacement, detect) whole identifier tokens in a
/// math expression. Quoted strings are left alone.
fn map_identifiers(expr: &str, name: &str, replacement: Option<&str>) -> (String, bool) {
    let bytes = expr.as_bytes();
    let mut out = String::with_capacity(expr.len());
    let mut changed = false;
    let mut i = 0;
    let mut quote: Option<char> = None;
    let mut escaped = false;
    while i < bytes.len() {
        let byte = bytes[i];
        if let Some(open) = quote {
            let ch = expr[i..]
                .chars()
                .next()
                .expect("byte index is a char boundary");
            out.push(ch);
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == open {
                quote = None;
            }
            i += ch.len_utf8();
            continue;
        }
        if byte == b'\'' || byte == b'"' {
            quote = Some(byte as char);
            out.push(byte as char);
            i += 1;
            continue;
        }
        if is_identifier_start(byte) {
            let start = i;
            i += 1;
            while i < bytes.len() && is_identifier_continue(bytes[i]) {
                i += 1;
            }
            let token = &expr[start..i];
            let is_function_callee = expr[i..]
                .chars()
                .find(|c| !c.is_whitespace())
                .is_some_and(|c| c == '(');
            if token == name && !is_function_callee {
                changed = true;
                out.push_str(replacement.unwrap_or(token));
            } else {
                out.push_str(token);
            }
            continue;
        }
        let ch = expr[i..]
            .chars()
            .next()
            .expect("byte index is a char boundary");
        out.push(ch);
        i += ch.len_utf8();
    }
    (out, changed)
}

fn expression_references(expr: &str, name: &str) -> bool {
    map_identifiers(expr, name, None).1
}

fn rewrite_expression_value(value: &mut Value, from: &str, to: &str) -> bool {
    match value {
        Value::String(text) => {
            let (next, changed) = map_identifiers(text, from, Some(to));
            if changed {
                *text = next;
            }
            changed
        }
        Value::Array(items) => {
            let mut changed = false;
            for item in items {
                changed |= rewrite_expression_value(item, from, to);
            }
            changed
        }
        _ => false,
    }
}

fn value_references(value: &Value, name: &str) -> bool {
    match value {
        Value::String(text) => expression_references(text, name),
        Value::Array(items) => items.iter().any(|item| value_references(item, name)),
        _ => false,
    }
}

/// The value at a field path (`rips.gap` names a nested payload object's field).
fn field_path<'a>(map: &'a serde_json::Map<String, Value>, path: &str) -> Option<&'a Value> {
    let mut parts = path.split('.');
    let mut value = map.get(parts.next()?)?;
    for part in parts {
        value = value.as_object()?.get(part)?;
    }
    Some(value)
}

fn field_path_mut<'a>(
    map: &'a mut serde_json::Map<String, Value>,
    path: &str,
) -> Option<&'a mut Value> {
    let mut parts = path.split('.');
    let mut value = map.get_mut(parts.next()?)?;
    for part in parts {
        value = value.as_object_mut()?.get_mut(part)?;
    }
    Some(value)
}

fn rewrite_feature_expression_names(feature: &mut Value, from: &str, to: &str) -> bool {
    let Some(kind) = feature_kind(feature).map(str::to_string) else {
        return false;
    };
    if kind == "sketch" {
        let Some(rows) = feature.get_mut("constraints").and_then(Value::as_array_mut) else {
            return false;
        };
        let mut changed = false;
        for row in rows {
            if let Some(value) = row.as_object_mut().and_then(|row| row.get_mut("value")) {
                changed |= rewrite_expression_value(value, from, to);
            }
        }
        return changed;
    }
    let Some((subkey, fields)) = expression_fields(&kind) else {
        return false;
    };
    let mut changed = false;
    let rewrite_map = |map: &mut serde_json::Map<String, Value>, changed: &mut bool| {
        for field in fields {
            if let Some(value) = field_path_mut(map, field) {
                *changed |= rewrite_expression_value(value, from, to);
            }
        }
    };
    if !subkey.is_empty() {
        if let Some(map) = feature.get_mut(subkey).and_then(Value::as_object_mut) {
            rewrite_map(map, &mut changed);
        }
    }
    if let Some(map) = feature.as_object_mut() {
        rewrite_map(map, &mut changed);
    }
    changed
}

/// Rewrite every feature expression that names `from` as a whole identifier to
/// `to`, returning whether anything changed. Covers variable expressions, all
/// expression-capable feature fields and sketch dimension values.
pub(crate) fn rewrite_expression_name(doc: &mut Value, from: &str, to: &str) -> bool {
    if from.is_empty() || from == to {
        return false;
    }
    let Some(features) = doc.get_mut("features").and_then(Value::as_array_mut) else {
        return false;
    };
    let mut changed = false;
    for feature in features {
        changed |= rewrite_feature_expression_names(feature, from, to);
    }
    changed
}

fn feature_references_name(feature: &Value, name: &str, skip: Option<(&str, &str)>) -> bool {
    let Some(kind) = feature_kind(feature) else {
        return false;
    };
    if kind == "sketch" {
        let Some(rows) = feature.get("constraints").and_then(Value::as_array) else {
            return false;
        };
        return rows.iter().any(|row| {
            if let Some((feature_id_value, constraint_id)) = skip {
                if feature_id(feature) == Some(feature_id_value)
                    && row.get("id").and_then(Value::as_str) == Some(constraint_id)
                {
                    return false;
                }
            }
            row.get("value")
                .is_some_and(|value| value_references(value, name))
        });
    }
    let Some((subkey, fields)) = expression_fields(kind) else {
        return false;
    };
    let map_references = |map: &serde_json::Map<String, Value>| {
        fields
            .iter()
            .any(|field| field_path(map, field).is_some_and(|value| value_references(value, name)))
    };
    if !subkey.is_empty()
        && feature
            .get(subkey)
            .and_then(Value::as_object)
            .is_some_and(map_references)
    {
        return true;
    }
    feature.as_object().is_some_and(map_references)
}

/// Whether a driving dimension of `sketch` other than `constraint_id` reads
/// `name`. A driven row measures, so its stored text claims nothing.
pub(crate) fn driving_sibling_references_name(
    sketch: &serde_json::Map<String, Value>,
    constraint_id: &str,
    name: &str,
) -> bool {
    sketch
        .get("constraints")
        .and_then(Value::as_array)
        .is_some_and(|rows| {
            rows.iter().any(|row| {
                row.get("id").and_then(Value::as_str) != Some(constraint_id)
                    && row.get("driven").and_then(Value::as_bool) != Some(true)
                    && row
                        .get("value")
                        .is_some_and(|value| value_references(value, name))
            })
        })
}

fn first_reference_feature(doc: &Value, name: &str, skip: Option<(&str, &str)>) -> Option<usize> {
    features_of(doc)?
        .iter()
        .position(|feature| feature_references_name(feature, name, skip))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sketch(id: &str, label: Option<&str>) -> Value {
        json!({
            "id": id,
            "kind": "sketch",
            "label": label,
            "entities": [
                { "id": "l1", "kind": "line" },
                { "id": "c1", "kind": "circle" },
                { "id": "l2", "kind": "line" }
            ]
        })
    }

    #[test]
    fn an_entity_name_is_the_kind_word_and_its_own_kind_ordinal() {
        let sketch = sketch("s1", None);
        assert_eq!(
            entity_display_name(&sketch, "l1").as_deref(),
            Some("line 1")
        );
        assert_eq!(
            entity_display_name(&sketch, "l2").as_deref(),
            Some("line 2")
        );
        assert_eq!(
            entity_display_name(&sketch, "c1").as_deref(),
            Some("circle 1")
        );
        assert_eq!(entity_display_name(&sketch, "gone"), None);
    }

    #[test]
    fn a_feature_name_prefers_a_deliberate_label_and_falls_back_to_the_ordinal() {
        let features = vec![
            sketch("s1", None),
            sketch("s2", Some("Base profile")),
            sketch("s3", Some("Sketch")),
        ];
        assert_eq!(
            feature_display_name(Some(&features[0]), &features),
            "sketch 1"
        );
        assert_eq!(
            feature_display_name(Some(&features[1]), &features),
            "sketch 'Base profile'"
        );
        // A label that only repeats the kind reads as the ordinal.
        assert_eq!(
            feature_display_name(Some(&features[2]), &features),
            "sketch 3"
        );
    }

    #[test]
    fn a_generated_pattern_label_falls_back_to_the_ordinal() {
        let pattern = json!({
            "id": "p1", "kind": "linear_pattern", "label": "Linear Pattern 4",
            "linear_pattern": { "count": 2 }
        });
        let features = vec![pattern];
        assert_eq!(
            feature_display_name(Some(&features[0]), &features),
            "linear pattern 1"
        );
    }

    #[test]
    fn a_generated_label_with_a_run_of_spaces_still_falls_back() {
        // The TypeScript regex's `\s+` absorbs the whole run; a single-space
        // split would leave a trailing space in the kind text and keep the label.
        let pattern = json!({
            "id": "p1", "kind": "linear_pattern", "label": "Linear Pattern  4",
            "linear_pattern": { "count": 2 }
        });
        let features = vec![pattern];
        assert_eq!(
            feature_display_name(Some(&features[0]), &features),
            "linear pattern 1"
        );
    }

    #[test]
    fn a_generated_label_with_a_tab_still_falls_back() {
        let pattern = json!({
            "id": "p1", "kind": "linear_pattern", "label": "linear pattern\t4",
            "linear_pattern": { "count": 2 }
        });
        let features = vec![pattern];
        assert_eq!(
            feature_display_name(Some(&features[0]), &features),
            "linear pattern 1"
        );
    }

    #[test]
    fn the_variable_rename_rule_names_each_problem() {
        let variable = json!({
            "id": "v1", "kind": "variable", "label": "width",
            "variable": { "expression": 3 }
        });
        let features = vec![variable];
        assert_eq!(
            variable_rename_problem(&features, "v1", "  "),
            Some("An expression needs a name.".to_string())
        );
        assert_eq!(
            variable_rename_problem(&features, "v1", "2x"),
            Some("\"2x\" is not a valid name: it must start with a letter or _.".to_string())
        );
        assert_eq!(
            variable_rename_problem(&features, "v1", "a-b"),
            Some(
                "\"a-b\" is not a valid name: use letters, digits and _ only \
                 (a - reads as minus in an expression). Try \"a_b\"."
                    .to_string()
            )
        );
        assert_eq!(
            variable_rename_problem(&features, "v1", "pi"),
            Some("\"pi\" is a built-in constant and cannot name an expression.".to_string())
        );
        assert_eq!(
            variable_rename_problem(&features, "v2", "width"),
            Some("An expression named \"width\" already exists.".to_string())
        );
        assert_eq!(variable_rename_problem(&features, "v1", "width"), None);
    }

    #[test]
    fn a_sheet_bend_expression_rename_covers_angle_and_radius() {
        let mut doc = json!({
            "features": [{
                "id": "sb1", "kind": "sheet_bend",
                "sheet_bend": { "line": "@sk1/line1", "angle": "bend_angle * 2", "radius": "bend_radius" },
            }],
        });
        assert!(rewrite_expression_name(&mut doc, "bend_angle", "a"));
        assert!(rewrite_expression_name(&mut doc, "bend_radius", "r"));
        assert_eq!(
            doc["features"][0]["sheet_bend"],
            json!({ "line": "@sk1/line1", "angle": "a * 2", "radius": "r" })
        );
    }

    #[test]
    fn expressions_and_dimensions_share_one_name_namespace() {
        let doc = json!({
            "features": [
                {
                    "id": "sk1", "kind": "sketch",
                    "constraints": [{ "id": "d1", "kind": "length", "name": "slot_len" }],
                },
                {
                    "id": "v1", "kind": "variable", "label": "width",
                    "variable": { "expression": 3 },
                },
            ],
        });
        assert_eq!(
            name_problem(&doc, NameOwner::Expression("v1"), "slot_len",),
            Some("A dimension named \"slot_len\" already exists.".to_string())
        );
        assert_eq!(
            name_problem(
                &doc,
                NameOwner::Dimension {
                    feature_id: "sk1",
                    constraint_id: "d1",
                },
                "width",
            ),
            Some("An expression named \"width\" already exists.".to_string())
        );
        assert_eq!(
            name_problem(
                &doc,
                NameOwner::Dimension {
                    feature_id: "sk1",
                    constraint_id: "d1",
                },
                "slot_len",
            ),
            None
        );
        assert_eq!(
            name_problem(
                &doc,
                NameOwner::Dimension {
                    feature_id: "sk1",
                    constraint_id: "d1",
                },
                "pi",
            ),
            Some("\"pi\" is a built-in constant and cannot name a dimension.".to_string())
        );
    }

    #[test]
    fn a_reference_scan_skips_strings_and_function_callees() {
        let doc = json!({
            "features": [
                {
                    "id": "sk1", "kind": "sketch",
                    "constraints": [{ "id": "d1", "kind": "length", "name": "slot_len" }],
                },
                {
                    "id": "ex1", "kind": "extrude", "label": "side",
                    "extrude": { "distance": "max(1, 2) + 'slot_len'", "taper": 3 },
                },
            ],
        });
        let owner = NameOwner::Dimension {
            feature_id: "sk1",
            constraint_id: "d1",
        };
        assert_eq!(name_problem(&doc, owner, ""), None);

        let called = json!({
            "features": [
                {
                    "id": "sk1", "kind": "sketch",
                    "constraints": [{ "id": "d1", "kind": "length", "name": "slot_len" }],
                },
                {
                    "id": "ex1", "kind": "extrude", "label": "side",
                    "extrude": { "distance": "max(slot_len, 2)", "taper": 3 },
                },
            ],
        });
        assert_eq!(
            name_problem(&called, owner, ""),
            Some(
                "The name \"slot_len\" is used by extrude 'side'; remove that reference before clearing it."
                    .to_string()
            )
        );
    }

    #[test]
    fn sheet_offset_expressions_rename_with_the_variable() {
        let mut doc = json!({
            "features": [
                {
                    "id": "fl1", "kind": "sheet_edge_flange",
                    "sheet_edge_flange": {
                        "edges": ["?e1"], "length": 10,
                        "start_offset": "width / 2", "end_offset": "width",
                    },
                },
            ],
        });
        assert!(rewrite_expression_name(&mut doc, "width", "w"));
        let flange = &doc["features"][0]["sheet_edge_flange"];
        assert_eq!(flange["start_offset"], json!("w / 2"));
        assert_eq!(flange["end_offset"], json!("w"));
    }

    #[test]
    fn a_rename_rewrites_whole_identifier_tokens_only() {
        let mut doc = json!({
            "features": [
                {
                    "id": "sk1", "kind": "sketch",
                    "constraints": [
                        { "id": "d1", "kind": "length", "name": "slot_len", "value": "slot_len_2+slot_len" },
                    ],
                },
                {
                    "id": "ex1", "kind": "extrude",
                    "extrude": { "distance": "sqrt(slot_len) + 'slot_len' + slot_len / 2", "taper": 3 },
                },
            ],
        });
        assert!(rewrite_expression_name(&mut doc, "slot_len", "slot"));
        assert_eq!(
            doc["features"][0]["constraints"][0]["value"],
            "slot_len_2+slot"
        );
        assert_eq!(
            doc["features"][1]["extrude"]["distance"],
            "sqrt(slot) + 'slot_len' + slot / 2"
        );
        assert_eq!(doc["features"][1]["extrude"]["taper"], 3);

        let mut function_name = json!({
            "features": [
                {
                    "id": "v1", "kind": "variable", "label": "max",
                    "variable": { "expression": 1 },
                },
                {
                    "id": "ex1", "kind": "extrude",
                    "extrude": { "distance": "max(1, 2) + max" },
                },
            ],
        });
        assert!(rewrite_expression_name(&mut function_name, "max", "limit"));
        assert_eq!(
            function_name["features"][1]["extrude"]["distance"],
            "max(1, 2) + limit"
        );
    }

    #[test]
    fn a_rename_rewrites_sheet_metal_expressions_including_nested_rip_gap() {
        let mut doc = json!({
            "features": [
                {
                    "id": "sm1", "kind": "sheet_metal_start",
                    "sheet_metal_start": {
                        "fixed_face": "?f1", "thickness": "wall/2", "k_factor": 0.44,
                        "rips": { "targets": ["?e1"], "gap": "wall/10" },
                    },
                },
                {
                    "id": "ef1", "kind": "sheet_edge_flange",
                    "sheet_edge_flange": {
                        "edges": ["?e1"], "length": "wall*2", "radius": "wall/4",
                    },
                },
            ],
        });
        assert!(feature_references_name(&doc["features"][0], "wall", None));
        assert!(feature_references_name(&doc["features"][1], "wall", None));
        assert!(rewrite_expression_name(&mut doc, "wall", "width"));
        assert_eq!(
            doc["features"][0]["sheet_metal_start"]["thickness"],
            "width/2"
        );
        assert_eq!(
            doc["features"][0]["sheet_metal_start"]["rips"]["gap"],
            "width/10"
        );
        assert_eq!(doc["features"][1]["sheet_edge_flange"]["length"], "width*2");
        assert_eq!(doc["features"][1]["sheet_edge_flange"]["radius"], "width/4");
    }
}
