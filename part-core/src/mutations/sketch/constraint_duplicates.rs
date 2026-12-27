//! When one constraint says the same as another: the refusal of a pick that
//! would copy a stored row, and the rows an element merge makes equal.

use serde_json::{Map, Value};

use crate::mutations::names::constraint_display_name;
use crate::mutations::{round_stored, ConstraintValue};

use super::constraint_problems::{constraint_rows, operand_subject, SketchFacts};

const SYMMETRIC_CONSTRAINT_KINDS: [&str; 11] = [
    "coincident",
    "concentric",
    "equal_length",
    "parallel",
    "normal",
    "tangent",
    "colinear",
    "horizontal",
    "vertical",
    "point_distance",
    "radius_difference",
];

/// `storedRef`: a stored operand in the `$`/`@` wire spelling.
fn stored_ref(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => Some(text.clone()),
        Value::Object(map) => {
            let entity = map.get("entity")?.as_str()?;
            let point = map.get("point").and_then(Value::as_str).unwrap_or("");
            Some(format!("${entity}{point}"))
        }
        _ => None,
    }
}

/// `storedOperands`: the refs a stored row holds, in the order written.
fn stored_operands(c: &Map<String, Value>) -> Vec<String> {
    let refs = |keys: &[&str]| -> Vec<String> {
        keys.iter()
            .filter_map(|key| c.get(*key))
            .filter_map(stored_ref)
            .collect()
    };
    if let Some(target) = c.get("target") {
        return stored_ref(target).into_iter().collect();
    }
    if c.contains_key("a") || c.contains_key("b") {
        return refs(&["a", "b"]);
    }
    if c.contains_key("line") {
        return refs(&["line", "point"]);
    }
    if c.contains_key("point_a") || c.contains_key("point_b") {
        return refs(&["point_a", "point_b", "point"]);
    }
    if let Some(Value::Array(list)) = c.get("refs") {
        return list.iter().filter_map(stored_ref).collect();
    }
    Vec::new()
}

/// `storedTarget`: a pick in the stored wire form.
fn stored_target(target: &str, feature_id: &str) -> String {
    if target.starts_with('$') || target.starts_with('@') {
        return target.to_string();
    }
    let parts: Vec<&str> = target.split(':').collect();
    if parts[0] == "vertex" && parts.get(1) == Some(&feature_id) {
        if let (Some(eid), Some(key)) = (parts.get(2), parts.get(3)) {
            return format!("${eid}{key}");
        }
    }
    if parts[0] == "entity" && parts.get(1) == Some(&feature_id) {
        if let Some(eid) = parts.get(2) {
            return format!("${eid}");
        }
    }
    if target.starts_with("dock:") || target.starts_with("isect:") {
        target.to_string()
    } else {
        format!("${target}")
    }
}

/// `storedSign`: any negative is -1, an absent or non-number sign is absent.
fn stored_sign(sign: Option<&Value>) -> Option<i8> {
    let sign = sign?.as_f64()?;
    Some(if sign < 0.0 { -1 } else { 1 })
}

/// JavaScript's default `sort` order: UTF-16 code units.
fn js_sort(list: &mut [String]) {
    list.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
}

/// `duplicateConstraintOf`: the stored row this pick would copy exactly.
fn duplicate_constraint_of<'a>(
    facts: &'a SketchFacts,
    kind: &str,
    targets: &[String],
    value: Option<&ConstraintValue>,
    sign: Option<f64>,
    supplement: Option<bool>,
    wanted_driven: bool,
) -> Option<&'a Map<String, Value>> {
    if targets.is_empty() {
        return None;
    }
    let wanted: Vec<String> = targets
        .iter()
        .map(|target| stored_target(target, &facts.feature_id))
        .collect();
    let unordered = SYMMETRIC_CONSTRAINT_KINDS.contains(&kind) || kind == "group";
    let mut wanted_key = wanted.clone();
    if unordered {
        js_sort(&mut wanted_key);
    }
    let wanted_sign = sign
        .filter(|sign| sign.is_finite())
        .map(|sign| if sign < 0.0 { -1 } else { 1 });
    for c in constraint_rows(facts.feature) {
        if c.get("kind").and_then(Value::as_str) != Some(kind) {
            continue;
        }
        // A driven row is not sent to the solver, so a driving row over it
        // adds the constraint rather than duplicating it.
        if !wanted_driven && c.get("driven") == Some(&Value::Bool(true)) {
            continue;
        }
        if !row_value_matches(c, value, supplement) {
            continue;
        }
        if stored_sign(c.get("sign")) != wanted_sign {
            continue;
        }
        let mut held = stored_operands(c);
        if held.len() != wanted.len() {
            continue;
        }
        if unordered {
            js_sort(&mut held);
        }
        if held == wanted_key {
            return Some(c);
        }
    }
    None
}

/// Whether two rows of one sketch ask for the same thing, so that one of them
/// adds nothing: the rule of `duplicate_constraint_of`, where the fields a pick
/// cannot author have to agree as well.
pub(super) fn is_copy_of(held: &Map<String, Value>, row: &Map<String, Value>) -> bool {
    let kind = row.get("kind").and_then(Value::as_str).unwrap_or("");
    let unpicked = ["arc", "host", "axis", "x", "y", "circle", "driven"];
    if held.get("kind").and_then(Value::as_str) != Some(kind)
        || unpicked.iter().any(|key| held.get(*key) != row.get(*key))
    {
        return false;
    }
    let value = match row.get("value") {
        None => None,
        Some(Value::String(text)) => Some(ConstraintValue::Expr(text.clone())),
        Some(number) => match number.as_f64() {
            Some(number) => Some(ConstraintValue::Number(number)),
            None => return false,
        },
    };
    let supplement = (kind == "angle").then(|| row.get("supplement") == Some(&Value::Bool(true)));
    // A distance from a line that names no side measures on the positive one.
    let default_sign = (kind == "line_distance").then_some(1);
    let sign = |c: &Map<String, Value>| stored_sign(c.get("sign")).or(default_sign);
    let (mut theirs, mut ours) = (stored_operands(held), stored_operands(row));
    if SYMMETRIC_CONSTRAINT_KINDS.contains(&kind) || kind == "group" {
        js_sort(&mut theirs);
        js_sort(&mut ours);
    }
    !ours.is_empty()
        && theirs == ours
        && sign(held) == sign(row)
        && row_value_matches(held, value.as_ref(), supplement)
}

/// What two rows have to share before `is_copy_of` can hold: the kind and the
/// operands in any order. Rows are grouped by it, so that finding the copies in
/// a large sketch does not compare every row with every other.
pub(super) fn copy_key(row: &Map<String, Value>) -> Vec<String> {
    let mut key = stored_operands(row);
    key.sort_unstable();
    let kind = row.get("kind").and_then(Value::as_str).unwrap_or("");
    key.push(kind.to_string());
    key
}

/// Whether a stored row holds this value; no value matches no value.
fn row_value_matches(
    row: &Map<String, Value>,
    value: Option<&ConstraintValue>,
    supplement: Option<bool>,
) -> bool {
    match (row.get("value"), value) {
        (None, None) => true,
        (Some(held), Some(wanted)) => match supplement {
            Some(flag) => angle_value_matches(
                held,
                row.get("supplement") == Some(&Value::Bool(true)),
                wanted,
                flag,
            ),
            None => stored_value_matches(held, wanted),
        },
        _ => false,
    }
}

/// Whether a stored value is the same authored dimension. A number compares on
/// the document grid; an expression compares as the text the row stores, so an
/// identical string is the exact copy and a different one is a new row.
fn stored_value_matches(held: &Value, wanted: &ConstraintValue) -> bool {
    match wanted {
        ConstraintValue::Number(number) if number.is_finite() => {
            held.as_f64() == Some(round_stored(*number))
        }
        ConstraintValue::Expr(text) => held.as_str() == Some(text.trim()),
        ConstraintValue::Number(_) => false,
    }
}

/// Whether two angle rows pin the same theta. The value is what each label
/// shows and the flag names its wedge, so 45 flagged and 135 unflagged are the
/// same constraint while 45 flagged and 45 unflagged conflict. An expression
/// cannot be compared numerically: the same text in the same wedge only.
fn angle_value_matches(
    held: &Value,
    held_supplement: bool,
    wanted: &ConstraintValue,
    wanted_supplement: bool,
) -> bool {
    let theta = |value: f64, flagged: bool| {
        if flagged {
            round_stored(180.0 - value)
        } else {
            value
        }
    };
    match wanted {
        ConstraintValue::Number(number) if number.is_finite() => {
            held.as_f64().is_some_and(|held| {
                theta(held, held_supplement) == theta(round_stored(*number), wanted_supplement)
            })
        }
        ConstraintValue::Expr(_) => {
            held_supplement == wanted_supplement && stored_value_matches(held, wanted)
        }
        ConstraintValue::Number(_) => false,
    }
}

/// `duplicateConstraintProblem`. `supplement` is a new angle row's authored
/// wedge, so its value compares as theta; None for every other kind.
pub(crate) fn duplicate_constraint_problem(
    facts: &SketchFacts,
    kind: &str,
    targets: &[String],
    value: Option<&ConstraintValue>,
    sign: Option<f64>,
    supplement: Option<bool>,
    wanted_driven: bool,
) -> Option<String> {
    let duplicate =
        duplicate_constraint_of(facts, kind, targets, value, sign, supplement, wanted_driven)?;
    let id = duplicate.get("id").and_then(Value::as_str).unwrap_or("");
    let name = constraint_display_name(&facts.sketch_value(), id)
        .unwrap_or_else(|| "the same constraint".to_string());
    let subjects: Vec<String> = targets
        .iter()
        .map(|target| operand_subject(target, facts))
        .collect();
    Some(format!(
        "{} on {} is already {name}; a duplicate adds nothing",
        kind.replace('_', " "),
        subjects.join(", ")
    ))
}
