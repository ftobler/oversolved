//! The load gate's vocabulary: cap constants, field-level guards and the small
//! tables the validator and the rungs share.
//!
//! Every guard answers with the field path and the sentence the TypeScript
//! boundary used, because the loader suite, the drive and the banner all name a
//! refusal that way. The helpers below are hand ports of the TypeScript modules
//! the old loader imported; none of them may take a dependency the load gate
//! does not already have.

use serde_json::{Map, Value};

use super::eval;
use super::tables::is_vertex_point_key;

/// The version the ladder migrates to. A document at or past it skips every
/// rung; anything older runs the rungs it is behind.
pub const CURRENT_DOC_VERSION: u32 = 10;
pub const MAX_FEATURES: usize = 10_000;
pub const MAX_FEATURE_LIST: usize = 10_000;
/// A fit spline interpolates through the interior vertex keys plus `start` and
/// `end`.
pub const MAX_FIT_POINTS: usize = 64;
/// Two params per fit point plus the two end handles: a fit spline's block is the
/// largest kind.
pub const MAX_INITIAL_PARAMS: usize = 2 * MAX_FIT_POINTS + 4;
pub const MAX_EXPRESSION_LENGTH: usize = 10_000;
/// One axis (or one total) of instances.
pub const MAX_ARRAY_COUNT: usize = 1_000;
/// A rectangular grid's cell count.
pub const MAX_ARRAY_CELLS: usize = 100_000;

/// One refused load: where it was found and the phrase that completes
/// `<field> ...`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LoadRefusal {
    pub field: String,
    pub message: String,
    /// The migration warnings the rungs printed before the refusal. A refused
    /// document can still have been healed, and the old loader printed those
    /// warnings before the validator spoke.
    pub logs: Vec<String>,
}

impl LoadRefusal {
    pub fn new(field: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            field: field.into(),
            message: message.into(),
            logs: Vec::new(),
        }
    }
}

pub(crate) type R<T> = Result<T, LoadRefusal>;

pub(crate) fn fail<T>(field: &str, message: impl Into<String>) -> R<T> {
    Err(LoadRefusal::new(field, message))
}

/// The JavaScript `typeof`-based noun a guard uses for a wrong shape.
pub(crate) fn kind_of(value: &Value) -> String {
    match value {
        Value::Null => "null".to_string(),
        Value::Array(_) => "a list".to_string(),
        Value::String(_) => "a string".to_string(),
        Value::Number(_) => "a number".to_string(),
        Value::Bool(_) => "a boolean".to_string(),
        Value::Object(_) => "a object".to_string(),
    }
}

/// The noun for a required field, where an absent key is JavaScript's
/// `undefined` and reads differently from a written `null`.
pub(crate) fn kind_of_opt(value: Option<&Value>) -> String {
    match value {
        Some(value) => kind_of(value),
        None => "a undefined".to_string(),
    }
}

/// `JSON.stringify` for a required field: an absent key prints `undefined`,
/// which is not JSON but is what the sentence the old loader built said.
pub(crate) fn js_json_opt(value: Option<&Value>) -> String {
    match value {
        Some(value) => js_json(value),
        None => "undefined".to_string(),
    }
}

/// `JSON.stringify` for a value a refusal message names: the stable-JSON writer
/// already prints numbers and strings the way JavaScript does.
pub(crate) fn js_json(value: &Value) -> String {
    doc_core::hash::stable_json(value)
}

/// The JS string spelling of a finite number, for a message.
pub(crate) fn js_number(value: f64) -> String {
    doc_core::hash::stable_json(&Value::from(value))
}

/// A computed number as a JSON value, keeping an exact integer an integer:
/// `JSON.stringify(-90)` is `-90`, and the document text a host parses should
/// say the same thing.
pub(crate) fn number_value(value: f64) -> Value {
    if value.fract() == 0.0 && value >= i64::MIN as f64 && value <= i64::MAX as f64 {
        Value::from(value as i64)
    } else {
        Value::from(value)
    }
}

/// JavaScript's `String(value)`, for the one migrated field that stores a
/// non-string source as text.
pub(crate) fn js_string(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Number(_) => js_number(value.as_f64().unwrap_or_default()),
        Value::Bool(flag) => flag.to_string(),
        Value::Null => "null".to_string(),
        Value::Array(entries) => entries.iter().map(js_string).collect::<Vec<_>>().join(","),
        Value::Object(_) => "[object Object]".to_string(),
    }
}

pub(crate) fn is_record_list(value: &Value, max: usize) -> bool {
    match value {
        Value::Array(list) => list.len() <= max && list.iter().all(Value::is_object),
        _ => false,
    }
}

pub(crate) fn check_record<'a>(value: &'a Value, field: &str) -> R<&'a Map<String, Value>> {
    match value {
        Value::Object(map) => Ok(map),
        other => fail(field, format!("must be a mapping, got {}", kind_of(other))),
    }
}

pub(crate) fn check_record_opt<'a>(
    value: Option<&'a Value>,
    field: &str,
) -> R<&'a Map<String, Value>> {
    match value {
        Some(value) => check_record(value, field),
        None => fail(
            field,
            format!("must be a mapping, got {}", kind_of_opt(None)),
        ),
    }
}

pub(crate) fn check_list<'a>(value: &'a Value, field: &str, max: usize) -> R<&'a Vec<Value>> {
    match value {
        Value::Array(list) => {
            if list.len() > max {
                return fail(
                    field,
                    format!("has {} entries, the limit is {}", list.len(), max),
                );
            }
            Ok(list)
        }
        other => fail(field, format!("must be a list, got {}", kind_of(other))),
    }
}

pub(crate) fn each_entry<F>(list: &[Value], field: &str, check: F) -> R<()>
where
    F: Fn(&Value, &str) -> R<()>,
{
    for (index, entry) in list.iter().enumerate() {
        check(entry, &format!("{field}[{index}]"))?;
    }
    Ok(())
}

pub(crate) fn check_string(value: &Value, field: &str) -> R<()> {
    if value.is_string() {
        Ok(())
    } else {
        fail(field, format!("must be a string, got {}", kind_of(value)))
    }
}

pub(crate) fn check_string_opt(value: Option<&Value>, field: &str) -> R<()> {
    match value {
        Some(value) => check_string(value, field),
        None => fail(field, "must be a string, got a undefined"),
    }
}

pub(crate) fn check_ref(value: &Value, field: &str) -> R<()> {
    if value.is_string() {
        Ok(())
    } else {
        fail(
            field,
            format!("must be a reference string, got {}", kind_of(value)),
        )
    }
}

pub(crate) fn check_ref_opt(value: Option<&Value>, field: &str) -> R<()> {
    match value {
        Some(value) => check_ref(value, field),
        None => fail(field, "must be a reference string, got a undefined"),
    }
}

pub(crate) fn check_id(value: &Value, field: &str) -> R<()> {
    match value.as_str() {
        Some(text) if !text.is_empty() => Ok(()),
        _ => fail(
            field,
            format!("must be a non-empty id string, got {}", kind_of(value)),
        ),
    }
}

pub(crate) fn check_id_opt(value: Option<&Value>, field: &str) -> R<()> {
    match value {
        Some(value) => check_id(value, field),
        None => fail(field, "must be a non-empty id string, got a undefined"),
    }
}

pub(crate) fn check_boolean(value: &Value, field: &str) -> R<()> {
    if value.is_boolean() {
        Ok(())
    } else {
        fail(field, format!("must be a boolean, got {}", kind_of(value)))
    }
}

pub(crate) fn check_finite(value: &Value, field: &str) -> R<()> {
    if value.is_number() {
        Ok(())
    } else {
        fail(
            field,
            format!("must be a finite number, got {}", kind_of(value)),
        )
    }
}

pub(crate) fn check_finite_opt(value: Option<&Value>, field: &str) -> R<()> {
    match value {
        Some(value) => check_finite(value, field),
        None => fail(field, "must be a finite number, got a undefined"),
    }
}

pub(crate) fn check_integer(value: &Value, field: &str, min: f64) -> R<()> {
    check_finite(value, field)?;
    let number = value.as_f64().unwrap_or_default();
    if number.fract() != 0.0 || number < min {
        return fail(
            field,
            format!(
                "must be an integer >= {}, got {}",
                js_number(min),
                js_number(number)
            ),
        );
    }
    Ok(())
}

pub(crate) fn check_integer_opt(value: Option<&Value>, field: &str, min: f64) -> R<()> {
    match value {
        Some(value) => check_integer(value, field, min),
        None => fail(field, "must be a finite number, got a undefined"),
    }
}

pub(crate) fn check_enum(value: &Value, field: &str, allowed: &[&str]) -> R<()> {
    if let Some(text) = value.as_str() {
        if allowed.contains(&text) {
            return Ok(());
        }
    }
    let names = enum_names(allowed);
    fail(
        field,
        format!("must be one of {names}, got {}", js_json(value)),
    )
}

pub(crate) fn check_enum_opt(value: Option<&Value>, field: &str, allowed: &[&str]) -> R<()> {
    match value {
        Some(value) => check_enum(value, field, allowed),
        None => fail(
            field,
            format!(
                "must be one of {}, got {}",
                enum_names(allowed),
                js_json_opt(None)
            ),
        ),
    }
}

fn enum_names(allowed: &[&str]) -> String {
    allowed
        .iter()
        .map(|name| format!("\"{name}\""))
        .collect::<Vec<_>>()
        .join(", ")
}

/// A NumberOrExpr: a finite number, or an expression string the solve pipeline
/// evaluates later.
pub(crate) fn check_expr(value: &Value, field: &str) -> R<()> {
    match value {
        Value::Number(_) => Ok(()),
        Value::String(text) => {
            if text.encode_utf16().count() > MAX_EXPRESSION_LENGTH {
                fail(
                    field,
                    format!("is longer than {MAX_EXPRESSION_LENGTH} characters"),
                )
            } else {
                Ok(())
            }
        }
        other => fail(
            field,
            format!(
                "must be a number or an expression string, got {}",
                kind_of(other)
            ),
        ),
    }
}

pub(crate) fn check_optional<F>(map: &Map<String, Value>, key: &str, field: &str, check: F) -> R<()>
where
    F: Fn(&Value, &str) -> R<()>,
{
    match map.get(key) {
        None => Ok(()),
        Some(value) => check(value, &format!("{field}.{key}")),
    }
}

pub(crate) fn check_vec3(value: &Value, field: &str) -> R<()> {
    let list = check_list(value, field, 3)?;
    if list.len() != 3 {
        return fail(field, format!("must have 3 components, got {}", list.len()));
    }
    each_entry(list, field, check_finite)
}

pub(crate) fn check_vec3_opt(value: Option<&Value>, field: &str) -> R<()> {
    match value {
        Some(value) => check_vec3(value, field),
        None => fail(field, "must be a list, got a undefined"),
    }
}

pub(crate) fn check_expr_vec3(value: &Value, field: &str) -> R<()> {
    let list = check_list(value, field, 3)?;
    if list.len() != 3 {
        return fail(field, format!("must have 3 components, got {}", list.len()));
    }
    each_entry(list, field, check_expr)
}

pub(crate) fn check_ref_list(value: &Value, field: &str) -> R<()> {
    let list = check_list(value, field, MAX_FEATURE_LIST)?;
    each_entry(list, field, check_ref)
}

pub(crate) fn check_ref_or_ref_list(value: &Value, field: &str) -> R<()> {
    if value.is_array() {
        check_ref_list(value, field)
    } else {
        check_ref(value, field)
    }
}

/// A constraint operand: the wire spelling, or the resolved dict forms the
/// readers accept.
pub(crate) fn check_reference_operand(value: &Value, field: &str) -> R<()> {
    if let Some(text) = value.as_str() {
        if text.is_empty() {
            return fail(field, "must not be an empty reference string");
        }
        return Ok(());
    }
    let operand = check_record(value, field)?;
    if let Some(xy) = operand.get("external_xy") {
        let field = format!("{field}.external_xy");
        let list = check_list(xy, &field, 2)?;
        if list.len() != 2 {
            return fail(
                &field,
                format!("must have 2 components, got {}", list.len()),
            );
        }
        return each_entry(list, &field, check_finite);
    }
    check_id_opt(operand.get("entity"), &format!("{field}.entity"))?;
    match operand.get("point") {
        Some(Value::Null) | None => Ok(()),
        Some(point) => match point.as_str() {
            Some(key) if is_vertex_point_key(key) => Ok(()),
            _ => fail(
                &format!("{field}.point"),
                format!("must be a vertex-point key, got {}", js_json(point)),
            ),
        },
    }
}

/// The n-ary `refs` on a sugar constraint: operands, or the lowered
/// `{role, ref}` records under the same key.
pub(crate) fn check_reference_operand_list(value: &Value, field: &str) -> R<()> {
    let list = check_list(value, field, MAX_FEATURE_LIST)?;
    for (index, entry) in list.iter().enumerate() {
        let entry_field = format!("{field}[{index}]");
        if let Value::Object(record) = entry {
            if record.contains_key("role") || record.contains_key("ref") {
                match record.get("role") {
                    Some(Value::String(_)) | Some(Value::Number(_)) => {}
                    other => {
                        return fail(
                            &format!("{entry_field}.role"),
                            format!("must be a role name or code, got {}", kind_of_opt(other)),
                        )
                    }
                }
                let reference = match record.get("ref") {
                    Some(reference) => reference,
                    None => return fail(&format!("{entry_field}.ref"), "is required"),
                };
                check_reference_operand(reference, &format!("{entry_field}.ref"))?;
                continue;
            }
        }
        check_reference_operand(entry, &entry_field)?;
    }
    Ok(())
}

/// A count that expands in the builder: an integer within the cap, or an
/// expression string. A string whose value cannot be known yet passes.
pub(crate) fn check_count(value: &Value, field: &str) -> R<()> {
    match value {
        Value::Number(_) => {
            check_integer(value, field, 1.0)?;
            let count = value.as_f64().unwrap_or_default();
            if count > MAX_ARRAY_COUNT as f64 {
                return fail(
                    field,
                    format!(
                        "must be at most {MAX_ARRAY_COUNT}, got {}",
                        js_number(count)
                    ),
                );
            }
            Ok(())
        }
        Value::String(text) => {
            check_expr(value, field)?;
            let resolved = eval::eval_expr(text);
            if resolved.is_finite() {
                if resolved.fract() != 0.0 || resolved < 1.0 {
                    return fail(
                        field,
                        format!(
                            "evaluates to {}, expected a positive integer",
                            js_number(resolved)
                        ),
                    );
                }
                if resolved > MAX_ARRAY_COUNT as f64 {
                    return fail(
                        field,
                        format!(
                            "evaluates to {}, the limit is {MAX_ARRAY_COUNT}",
                            js_number(resolved)
                        ),
                    );
                }
            }
            Ok(())
        }
        other => fail(
            field,
            format!(
                "must be a number or an expression string, got {}",
                kind_of(other)
            ),
        ),
    }
}

/// A positive NumberOrExpr: a positive finite number, or a string that is
/// unresolvable now or evaluates positive.
pub(crate) fn check_positive_expr(value: &Value, field: &str) -> R<()> {
    check_expr(value, field)?;
    match value {
        Value::Number(_) => {
            let number = value.as_f64().unwrap_or_default();
            if number > 0.0 {
                Ok(())
            } else {
                fail(
                    field,
                    format!("must be positive, got {}", js_number(number)),
                )
            }
        }
        Value::String(text) => {
            let resolved = eval::eval_expr(text);
            if resolved.is_finite() && resolved <= 0.0 {
                return fail(
                    field,
                    format!(
                        "evaluates to {}, expected a positive number",
                        js_number(resolved)
                    ),
                );
            }
            Ok(())
        }
        _ => Ok(()),
    }
}
