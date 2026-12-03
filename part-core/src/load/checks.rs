//! The load gate's vocabulary: cap constants, field-level guards and the small
//! tables the validator and the rungs share.
//!
//! Every guard answers with the field path and the sentence the TypeScript
//! boundary used, because the loader suite, the drive and the banner all name a
//! refusal that way. The helpers below are hand ports of the TypeScript modules
//! the old loader imported; none of them may take a dependency the load gate
//! does not already have.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{Map, Value};

use super::eval;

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
}

impl LoadRefusal {
    pub fn new(field: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            field: field.into(),
            message: message.into(),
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
    check_id(
        operand.get("entity").unwrap_or(&Value::Null),
        &format!("{field}.entity"),
    )?;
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
                            format!(
                                "must be a role name or code, got {}",
                                kind_of(other.unwrap_or(&Value::Null))
                            ),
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

// ─── the shared tables ───

const VERTEX_POINT_KEYS: [&str; 10] = [
    "start", "end", "center", "xy", "major1", "major2", "minor1", "minor2", "c1", "c2",
];

const MAX_FIT_POINT_KEY: u32 = 62;

/// True when `key` names a vertex point: a fixed key or an interior `fit<k>`.
pub(crate) fn is_vertex_point_key(key: &str) -> bool {
    if VERTEX_POINT_KEYS.contains(&key) {
        return true;
    }
    match key.strip_prefix("fit") {
        Some(index) => match index.parse::<u32>() {
            Ok(number) => (1..=MAX_FIT_POINT_KEY).contains(&number),
            Err(_) => false,
        },
        None => false,
    }
}

fn vertex_point_key_suffixes() -> Vec<String> {
    let mut keys = VERTEX_POINT_KEYS
        .iter()
        .map(|key| (*key).to_string())
        .collect::<Vec<_>>();
    for index in 1..=MAX_FIT_POINT_KEY {
        keys.push(format!("fit{index}"));
    }
    keys
}

/// A resolved constraint/query ref: the entity and, for a sub-point, its key.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Resolved {
    pub entity: String,
    pub point: Option<String>,
}

/// Parse a ref against a sketch's entity ids: whole-entity membership wins, and
/// a suffix split needs a known entity.
pub(crate) fn resolve_vertex_ref(known: &BTreeSet<String>, reference: &Value) -> Option<Resolved> {
    match reference {
        Value::Object(map) => {
            let entity = map.get("entity")?.as_str()?;
            if !known.contains(entity) {
                return None;
            }
            match map.get("point") {
                None | Some(Value::Null) => Some(Resolved {
                    entity: entity.to_string(),
                    point: None,
                }),
                Some(point) => match point.as_str() {
                    Some(key) if is_vertex_point_key(key) => Some(Resolved {
                        entity: entity.to_string(),
                        point: Some(key.to_string()),
                    }),
                    _ => None,
                },
            }
        }
        Value::String(reference) => {
            let bare = reference.strip_prefix('$')?;
            if known.contains(bare) {
                return Some(Resolved {
                    entity: bare.to_string(),
                    point: None,
                });
            }
            let mut best: Option<Resolved> = None;
            for key in vertex_point_key_suffixes() {
                if bare.len() <= key.len() || !bare.ends_with(&key) {
                    continue;
                }
                let entity = &bare[..bare.len() - key.len()];
                if !known.contains(entity) {
                    continue;
                }
                let longer = best
                    .as_ref()
                    .is_none_or(|current| entity.len() > current.entity.len());
                if longer {
                    best = Some(Resolved {
                        entity: entity.to_string(),
                        point: Some(key),
                    });
                }
            }
            best
        }
        _ => None,
    }
}

/// The point count of a fit-spline block of `n_params` scalars, when it is one
/// (`2 N + 2 h` with `N >= 2`).
fn fit_spline_point_count(n_params: usize, handles: Option<&str>) -> Option<usize> {
    let handle_count = match handles {
        Some("both") => 2,
        Some("start") | Some("end") => 1,
        _ => 0,
    };
    if n_params < 2 * handle_count {
        return None;
    }
    let remaining = n_params - 2 * handle_count;
    if remaining < 4 || remaining % 2 != 0 {
        return None;
    }
    Some(remaining / 2)
}

/// The point keys a constraint or a foreign-vertex projection may name on an
/// entity of `kind`.
pub(crate) fn entity_point_keys(
    kind: &str,
    n_params: Option<usize>,
    handles: Option<&str>,
) -> Option<BTreeSet<String>> {
    let fixed: &[&str] = match kind {
        "fit_spline" => {
            let points = fit_spline_point_count(n_params?, handles)?;
            let mut keys = BTreeSet::new();
            keys.insert("start".to_string());
            for index in 1..points.saturating_sub(1) {
                keys.insert(format!("fit{index}"));
            }
            keys.insert("end".to_string());
            if matches!(handles, Some("start") | Some("both")) {
                keys.insert("c1".to_string());
            }
            if matches!(handles, Some("end") | Some("both")) {
                keys.insert("c2".to_string());
            }
            return Some(keys);
        }
        "line" => &["start", "end"],
        "circle" => &["center"],
        "arc" => &["center", "start", "end"],
        "ellipse" => &["center", "major1", "major2", "minor1", "minor2"],
        "spline" => &["start", "c1", "c2", "end"],
        "point" => &["xy"],
        _ => return None,
    };
    Some(fixed.iter().map(|key| (*key).to_string()).collect())
}

/// True for the kinds a `line_distance` treats as a point on its first operand.
pub(crate) fn is_point_like_entity_kind(kind: Option<&str>) -> bool {
    matches!(kind, Some("point" | "circle" | "arc" | "ellipse"))
}

/// The constraint kinds the sketch lowering can read: the solver's wire table
/// plus the sugar kinds a lowering expands.
pub(crate) fn is_document_constraint_kind(kind: &str) -> bool {
    matches!(
        kind,
        "horizontal"
            | "vertical"
            | "length"
            | "radius"
            | "diameter"
            | "line_distance"
            | "coincident"
            | "normal"
            | "parallel"
            | "angle"
            | "tangent"
            | "equal_length"
            | "point_distance"
            | "midpoint"
            | "concentric"
            | "fixed"
            | "radius_difference"
            | "point_distance_x"
            | "point_distance_y"
            | "group"
            | "colinear"
            | "projection"
            | "ngon"
            | "dock"
    )
}

pub(crate) fn is_drivable_constraint_kind(kind: &str) -> bool {
    matches!(
        kind,
        "length"
            | "radius"
            | "diameter"
            | "point_distance"
            | "point_distance_x"
            | "point_distance_y"
            | "line_distance"
            | "angle"
    )
}

pub(crate) fn is_holdable_constraint_kind(kind: &str) -> bool {
    matches!(
        kind,
        "horizontal"
            | "vertical"
            | "coincident"
            | "concentric"
            | "equal_length"
            | "parallel"
            | "normal"
            | "tangent"
            | "midpoint"
            | "fixed"
            | "colinear"
    )
}

/// The hex (or, for a token with no hex characters, the alphanumeric) body of a
/// construction token, used only to spell a derived member id.
fn token_hex(token: &str) -> String {
    let part = token
        .strip_prefix("u|")
        .or_else(|| token.strip_prefix("@u|"))
        .unwrap_or(token);
    let hex = part
        .to_lowercase()
        .chars()
        .filter(|ch| ch.is_ascii_hexdigit())
        .collect::<String>();
    if !hex.is_empty() {
        return hex;
    }
    part.to_lowercase()
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .collect()
}

const MEMBER_ID_HEX: usize = 8;

/// Stable member ids for `tokens`: `<cid>.<first 8 hex>`, lengthened by four hex
/// characters at a time until every id in this constraint is unique.
pub(crate) fn derive_member_ids(
    constraint_id: &str,
    tokens: &[String],
) -> BTreeMap<String, String> {
    let sorted: Vec<String> = {
        let set: BTreeSet<String> = tokens.iter().cloned().collect();
        set.into_iter().collect()
    };
    let hex = sorted
        .iter()
        .map(|token| (token.clone(), token_hex(token)))
        .collect::<BTreeMap<_, _>>();
    let mut widths = sorted
        .iter()
        .map(|token| (token.clone(), MEMBER_ID_HEX))
        .collect::<BTreeMap<_, _>>();
    for _ in 0..=16 {
        let ids = sorted
            .iter()
            .map(|token| {
                let body = &hex[token];
                let width = widths[token].min(body.len());
                (token.clone(), format!("{constraint_id}.{}", &body[..width]))
            })
            .collect::<BTreeMap<_, _>>();
        let mut groups: BTreeMap<&String, Vec<&String>> = BTreeMap::new();
        for token in &sorted {
            groups.entry(&ids[token]).or_default().push(token);
        }
        let collisions = groups
            .values()
            .filter(|group| group.len() > 1)
            .collect::<Vec<_>>();
        if collisions.is_empty() {
            return ids;
        }
        for group in collisions {
            for token in group {
                *widths.get_mut(*token).expect("a known token") += 4;
            }
        }
        let past_the_end = sorted
            .iter()
            .all(|token| widths[token] > hex[token].len() + 16);
        if past_the_end {
            break;
        }
    }
    sorted
        .iter()
        .enumerate()
        .map(|(index, token)| {
            (
                token.clone(),
                format!("{constraint_id}.{}.{index}", hex[token]),
            )
        })
        .collect()
}

/// `parseAncestry`'s type restriction, for the one question the loader asks of
/// a projection source: does it name a face?
fn ancestry_type_restriction(source: &str) -> Option<String> {
    let rest = source.strip_prefix('?')?;
    let semi = rest.find(';')?;
    let lengths_hex = &rest[..semi];
    let rest = &rest[semi + 1..];
    let mut lengths = Vec::new();
    for field in lengths_hex.split(',') {
        if field.is_empty() || !field.chars().all(|ch| ch.is_ascii_hexdigit()) {
            return None;
        }
        lengths.push(usize::from_str_radix(field, 16).ok()?);
    }
    let tail = if lengths.len() == 1 && lengths[0] == 0 {
        rest
    } else {
        let mut pos = 0usize;
        for length in lengths {
            if length == 0 || pos + length > rest.len() {
                return None;
            }
            pos += length;
        }
        &rest[pos..]
    };
    if tail.is_empty() {
        return None;
    }
    if let Some(after) = tail.strip_prefix(':') {
        let type_part = match after.find('@') {
            Some(at) => &after[..at],
            None => after,
        };
        return if type_part.is_empty() {
            None
        } else {
            Some(type_part.to_string())
        };
    }
    if tail.starts_with('@') {
        return None;
    }
    None
}

/// True when `source` names a face; a face projection has no target and derives
/// its members instead of holding one entity.
pub(crate) fn is_face_projection_source(source: &str) -> bool {
    match ancestry_type_restriction(source) {
        Some(restriction) => matches!(
            restriction.as_str(),
            "flatface" | "cylinderface" | "coneface" | "sphereface" | "torusface" | "face"
        ),
        None => false,
    }
}

/// One standard thread's table row.
pub(crate) struct ThreadRow {
    pub nominal: f64,
    pub pitch: f64,
}

/// The entries the loader cross-checks a cosmetic thread against. Unknown
/// designations load; a known one must agree with the table.
pub(crate) fn thread_entry(designation: &str) -> Option<ThreadRow> {
    let row = match designation {
        "M2x0.4" => (2.0, 0.4),
        "M2.5x0.45" => (2.5, 0.45),
        "M3x0.5" => (3.0, 0.5),
        "M4x0.7" => (4.0, 0.7),
        "M5x0.8" => (5.0, 0.8),
        "M6x1" => (6.0, 1.0),
        "M8x1.25" => (8.0, 1.25),
        "M10x1.5" => (10.0, 1.5),
        "M12x1.75" => (12.0, 1.75),
        "1/4-20 UNC" => (6.35, 1.27),
        "5/16-18 UNC" => (7.9375, 1.4111),
        "3/8-16 UNC" => (9.525, 1.5875),
        "1/4-28 UNF" => (6.35, 0.9071),
        "5/16-24 UNF" => (7.9375, 1.0583),
        "3/8-24 UNF" => (9.525, 1.0583),
        _ => return None,
    };
    Some(ThreadRow {
        nominal: row.0,
        pitch: row.1,
    })
}

/// Fold an authored rotating limit into the solver's signed (-180, 180] roll
/// coordinate. A non-finite input yields 0 so a malformed value never lands in
/// the document as NaN.
pub(crate) fn normalize_mate_limit_deg(deg: f64) -> f64 {
    if !deg.is_finite() {
        return 0.0;
    }
    let wrapped = ((deg % 360.0) + 360.0) % 360.0;
    if wrapped > 180.0 {
        wrapped - 360.0
    } else {
        wrapped
    }
}

/// kind -> sub-def key. A kind absent here keeps every param feature-level.
pub(crate) fn feature_def_subkey(kind: &str) -> Option<&'static str> {
    Some(match kind {
        "extrude" => "extrude",
        "revolve" => "revolve",
        "sweep" => "sweep",
        "wrap" => "wrap",
        "fillet" => "fillet",
        "chamfer" => "chamfer",
        "shell" => "shell",
        "boolean" => "boolean",
        "linear_pattern" => "linear_pattern",
        "circular_pattern" => "circular_pattern",
        "curve_pattern" => "curve_pattern",
        "instance_pattern" => "instance_pattern",
        "delete_body" => "delete_body",
        "hole" => "hole",
        "transform" => "transform",
        "mirror" => "mirror",
        "split" => "split",
        "variable" => "variable",
        "helix" => "helix",
        "plane" => "definition",
        "sheet_metal_start" => "sheet_metal_start",
        "sheet_edge_flange" => "sheet_edge_flange",
        _ => return None,
    })
}

/// The refusal one stored skip list earns, or null.
pub(crate) fn skip_problem(skip: &Value) -> Option<String> {
    let Value::Array(entries) = skip else {
        return Some(format!(
            "skip must be a list of instance numbers, got {}",
            js_json(skip)
        ));
    };
    for (index, entry) in entries.iter().enumerate() {
        let at = format!("skip[{index}]");
        match entry {
            Value::Number(_) => {
                let number = entry.as_f64().unwrap_or_default();
                if number.fract() != 0.0 {
                    return Some(format!(
                        "{at} must be a whole instance number, got {}",
                        js_json(entry)
                    ));
                }
                if number == 0.0 {
                    return Some("instance 0 is the original and cannot be skipped".to_string());
                }
            }
            Value::Array(pair) => {
                let integers = pair.len() == 2
                    && pair.iter().all(|part| match part.as_f64() {
                        Some(number) => number.fract() == 0.0,
                        None => false,
                    });
                if !integers {
                    return Some(format!(
                        "{at} must be an integer or a [column, row] pair of integers, got {}",
                        js_json(entry)
                    ));
                }
                let first = pair[0].as_f64().unwrap_or_default();
                let second = pair[1].as_f64().unwrap_or_default();
                if first == 0.0 && second == 0.0 {
                    return Some("instance 0:0 is the original and cannot be skipped".to_string());
                }
            }
            other => {
                return Some(format!(
                    "{at} must be an integer or a [column, row] pair of integers, got {}",
                    js_json(other)
                ))
            }
        }
    }
    None
}

/// The refusal a two-count grid earns, or null. Only literal counts are judged;
/// an expression is checked after it resolves.
pub(crate) fn array_cells_problem(x: Option<f64>, y: Option<f64>) -> Option<String> {
    let (x, y) = (x?, y?);
    let cells = x * y;
    if cells <= MAX_ARRAY_CELLS as f64 {
        return None;
    }
    Some(format!(
        "count x count_2 is {}, the limit is {MAX_ARRAY_CELLS}",
        js_number(cells)
    ))
}

/// The refusal the editor and the loader share for one array count. `other` is
/// the second direction's count, for the cells cap.
pub fn array_count_problem(field: &str, value: &Value, other: Option<&Value>) -> Option<String> {
    let resolved = resolve_number(value)?;
    if resolved.fract() != 0.0 || resolved < 1.0 {
        return Some(format!(
            "must be a whole number of at least 1; 1 keeps only the original, got {}",
            js_number(resolved)
        ));
    }
    if resolved > MAX_ARRAY_COUNT as f64 {
        return Some(format!(
            "must be at most {MAX_ARRAY_COUNT}, got {}",
            js_number(resolved)
        ));
    }
    if field == "count_2" {
        return array_cells_problem(resolve_number_opt(other), Some(resolved));
    }
    None
}

fn resolve_number(value: &Value) -> Option<f64> {
    match value {
        Value::Number(_) => value.as_f64().filter(|number| number.is_finite()),
        Value::String(text) => {
            let number = eval::eval_expr(text);
            number.is_finite().then_some(number)
        }
        _ => None,
    }
}

fn resolve_number_opt(value: Option<&Value>) -> Option<f64> {
    value.and_then(resolve_number)
}
