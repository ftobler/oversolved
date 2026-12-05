//! User-facing names and the variable-name rule, ported from
//! `utils/core/displayNames.ts` and `kernel/features/variable.ts`.
//!
//! A refusal message names what the user chose, never a raw id, so the reorder
//! guard and the variable rename need the same words the TypeScript helpers use.
//! Keeping them here means the refusal is produced inside the reducer instead of
//! being handed in through the context.

use serde_json::Value;

use crate::mutations::{feature_id, feature_kind, feature_label};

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
        "\"{name}\" is not a valid variable name: use letters, digits and _ only \
         (a - reads as minus in an expression). Try \"{}\".",
        sanitize_identifier(name)
    )
}

/// Why `name` cannot be variable `feature_id`'s new label, or None when it can.
pub(crate) fn variable_rename_problem(
    features: &[Value],
    feature_id_value: &str,
    name: &str,
) -> Option<String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Some("A variable needs a name.".to_string());
    }
    if !is_identifier(trimmed) {
        if trimmed.starts_with(|c: char| c.is_ascii_digit()) {
            return Some(format!(
                "\"{trimmed}\" is not a valid variable name: it must start with a letter or _."
            ));
        }
        return Some(invalid_variable_name_problem(trimmed));
    }
    if RESERVED.contains(&trimmed) {
        return Some(format!(
            "\"{trimmed}\" is a built-in constant and cannot name a variable."
        ));
    }
    let collision = features.iter().any(|feature| {
        feature_id(feature) != Some(feature_id_value)
            && feature_kind(feature) == Some("variable")
            && feature_label(feature) == Some(trimmed)
    });
    if collision {
        return Some(format!("A variable named \"{trimmed}\" already exists."));
    }
    None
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
            Some("A variable needs a name.".to_string())
        );
        assert_eq!(
            variable_rename_problem(&features, "v1", "2x"),
            Some(
                "\"2x\" is not a valid variable name: it must start with a letter or _."
                    .to_string()
            )
        );
        assert_eq!(
            variable_rename_problem(&features, "v1", "a-b"),
            Some(
                "\"a-b\" is not a valid variable name: use letters, digits and _ only \
                 (a - reads as minus in an expression). Try \"a_b\"."
                    .to_string()
            )
        );
        assert_eq!(
            variable_rename_problem(&features, "v1", "pi"),
            Some("\"pi\" is a built-in constant and cannot name a variable.".to_string())
        );
        assert_eq!(
            variable_rename_problem(&features, "v2", "width"),
            Some("A variable named \"width\" already exists.".to_string())
        );
        assert_eq!(variable_rename_problem(&features, "v1", "width"), None);
    }
}
