//! Assembly-row rungs: the rotating-limit fold and the fixed-offset sign flip.

use serde_json::{Map, Value};

use super::super::checks::{self, CURRENT_DOC_VERSION, MAX_FEATURES};
use super::super::tables::normalize_mate_limit_deg;
use super::row_kind;

/// A rotating joint's authored degree pair folded once into the solver's signed
/// roll coordinate.
pub(super) fn step_mate_limit_degrees(doc: &mut Value, _logs: &mut Vec<String>) -> usize {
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
pub(super) fn step_mate_offset_plus_convention(doc: &mut Value, _logs: &mut Vec<String>) -> usize {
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
