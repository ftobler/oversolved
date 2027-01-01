//! The pattern kinds, the retired `add_pattern` alias and the mirror: their
//! adds, setters and source chips, plus the skip-list and count rules they
//! share with the loader.

use std::collections::BTreeSet;

use serde_json::Value;

use doc_core::refusal::Refusal;

use super::{
    accepted_of, feature_mut, is_clear, kind_sub_mut, num, push_def, removable_index,
    remove_ref_at, set_feature_field, set_sub_field, text, toggle_in, toggle_ref, Bag,
};
use crate::load::checks::{MAX_ARRAY_CELLS, MAX_ARRAY_COUNT};
use crate::load::eval::eval_expr;
use crate::load::rungs::split_pattern_def;
use crate::load::tables::skip_problem;
use crate::mutations::admin::ensure_pattern_sources;
use crate::mutations::feature_kind;

const PATTERN_KINDS: [&str; 4] = [
    "linear_pattern",
    "circular_pattern",
    "curve_pattern",
    "instance_pattern",
];

const LINEAR_FIELDS: [&str; 22] = [
    "subject",
    "source_body",
    "operation",
    "source_features",
    "source_feature",
    "target_body",
    "count",
    "centered",
    "skip",
    "pitch",
    "direction",
    "direction_query",
    "invert",
    "direction_mode",
    "second_direction",
    "count_2",
    "centered_2",
    "pitch_2",
    "direction_2",
    "direction_2_query",
    "invert_2",
    "direction_2_mode",
];

const CIRCULAR_FIELDS: [&str; 15] = [
    "subject",
    "source_body",
    "operation",
    "source_features",
    "source_feature",
    "target_body",
    "count",
    "centered",
    "skip",
    "angle",
    "equal_spacing",
    "axis",
    "axis_origin",
    "axis_direction",
    "invert_axis",
];

const CURVE_FIELDS: [&str; 13] = [
    "subject",
    "source_body",
    "operation",
    "source_features",
    "source_feature",
    "target_body",
    "count",
    "skip",
    "spacing",
    "distance",
    "reverse",
    "orientation",
    "normal_ref",
];

const INSTANCE_FIELDS: [&str; 13] = [
    "subject",
    "source_body",
    "operation",
    "source_features",
    "source_feature",
    "target_body",
    "sketch",
    "targets",
    "reference",
    "orientation",
    "reverse_normal",
    "delete_original",
    "skip",
];

/// The retired single-kind field list, for the one-release alias.
const LEGACY_FIELDS: [&str; 31] = [
    "subject",
    "source_body",
    "operation",
    "source_features",
    "source_feature",
    "target_body",
    "mode",
    "count",
    "centered",
    "skip",
    "pitch",
    "direction",
    "direction_query",
    "invert",
    "count_x",
    "count_y",
    "centered_x",
    "centered_y",
    "pitch_x",
    "pitch_y",
    "direction_x",
    "direction_x_query",
    "invert_x",
    "direction_y",
    "direction_y_query",
    "invert_y",
    "step_angle",
    "axis",
    "axis_origin",
    "axis_direction",
    "invert_axis",
];

const MIRROR_FIELDS: [&str; 7] = [
    "subject",
    "body",
    "source_features",
    "target_body",
    "plane",
    "keep_original",
    "merge",
];

const GRID_KEYS: [&str; 6] = [
    "count_2",
    "centered_2",
    "pitch_2",
    "direction_2",
    "direction_2_query",
    "invert_2",
];

pub(super) fn apply(doc: &mut Value, kind: &str, payload: &Bag) -> Result<(), Refusal> {
    match kind {
        "add_linear_pattern" => add_linear_pattern(doc, payload),
        "set_linear_pattern_field" => set_linear_pattern_field(doc, payload),
        "add_circular_pattern" => add_circular_pattern(doc, payload),
        "set_circular_pattern_field" => set_circular_pattern_field(doc, payload),
        "add_curve_pattern" => add_curve_pattern(doc, payload),
        "set_curve_pattern_field" => {
            let (id, field) = (text(payload, "featureId"), text(payload, "field"));
            if field == "operation" && payload.get("value").and_then(Value::as_str) == Some("cut") {
                return Ok(());
            }
            set_sub_field(
                kind_sub_mut(doc, id, "curve_pattern"),
                field,
                payload.get("value"),
                None,
            );
        }
        "add_curve_pattern_path" => toggle_ref(doc, payload, "curve_pattern", "path", "pathQuery"),
        "remove_curve_pattern_path" => remove_ref_at(doc, payload, "curve_pattern", "path"),
        "add_instance_pattern" => add_instance_pattern(doc, payload),
        "set_instance_pattern_field" => set_instance_pattern_field(doc, payload),
        "add_instance_pattern_target" => {
            toggle_ref(doc, payload, "instance_pattern", "targets", "targetQuery")
        }
        "remove_instance_pattern_target" => {
            remove_ref_at(doc, payload, "instance_pattern", "targets")
        }
        "add_pattern" => add_pattern(doc, payload),
        "add_pattern_source" => return add_source(doc, payload, SourceOwner::Pattern),
        "remove_pattern_source" => return remove_source(doc, payload, SourceOwner::Pattern),
        "add_mirror" => add_mirror(doc, payload),
        "set_mirror_field" => set_mirror_field(doc, payload),
        "add_mirror_source" => return add_source(doc, payload, SourceOwner::Mirror),
        "remove_mirror_source" => return remove_source(doc, payload, SourceOwner::Mirror),
        other => {
            return Err(Refusal::new(
                doc_core::refusal::RefusalCode::UnknownMutation,
                format!("{other} is not a feature definition mutation"),
            ))
        }
    }
    Ok(())
}

// ─── counts ───

/// A count or its sibling as the loader reads it: a number, or an expression
/// evaluated where it can be; None when it cannot be known yet.
fn resolved_count(value: Option<&Value>) -> Option<f64> {
    let resolved = match value? {
        Value::String(expr) => eval_expr(expr),
        Value::Number(number) => number.as_f64()?,
        _ => return None,
    };
    resolved.is_finite().then_some(resolved)
}

/// `arrayCountProblem`: true when the loader would refuse this count. Count 1
/// is legal (it keeps only the original).
fn count_problem(count_2: bool, value: Option<&Value>, other: Option<&Value>) -> bool {
    let Some(resolved) = resolved_count(value) else {
        return false;
    };
    if resolved.fract() != 0.0 || resolved < 1.0 || resolved > MAX_ARRAY_COUNT as f64 {
        return true;
    }
    if !count_2 {
        return false;
    }
    match resolved_count(other) {
        Some(x) => x * resolved > MAX_ARRAY_CELLS as f64,
        None => false,
    }
}

fn count_like(value: Option<&Value>) -> Option<&Value> {
    value.filter(|value| value.is_number() || value.is_string())
}

/// `refusePatternCount`: a setter's count judged with its sibling, and the
/// pair judged against the cells cap while the second direction is on.
fn refuse_pattern_count(sub: &Bag, field: &str, value: Option<&Value>) -> bool {
    if field != "count" && field != "count_2" {
        return false;
    }
    let Some(value) = count_like(value) else {
        return false;
    };
    let sibling_key = if field == "count" { "count_2" } else { "count" };
    let sibling = count_like(sub.get(sibling_key));
    if count_problem(field == "count_2", Some(value), sibling) {
        return true;
    }
    if sub.get("second_direction") == Some(&Value::Bool(true)) {
        let x = if field == "count" {
            Some(value)
        } else {
            sub.get("count")
        };
        let y = if field == "count_2" {
            Some(value)
        } else {
            sub.get("count_2")
        };
        if count_like(x).is_some() && count_problem(true, y, x) {
            return true;
        }
    }
    false
}

/// The inline count a bulk add carries, judged on the authored value.
fn inline_count(bag: &Bag, key: &str) -> Option<Value> {
    count_like(bag.get(key)).cloned()
}

/// `inlineCountProblem`: a hidden count_2 on a one-direction row is not judged.
fn inline_count_problem(bag: &Bag) -> bool {
    let count = inline_count(bag, "count");
    let count_2 = inline_count(bag, "count_2");
    if count_2.is_some()
        && bag.get("second_direction") == Some(&Value::Bool(true))
        && count_problem(true, count_2.as_ref(), count.as_ref())
    {
        return true;
    }
    count.is_some() && count_problem(false, count.as_ref(), count_2.as_ref())
}

/// The alias's `count`, `count_x` and `count_y`, then the x-by-y cells cap.
fn legacy_count_problem(bag: &Bag) -> bool {
    for field in ["count", "count_x", "count_y"] {
        if let Some(value) = inline_count(bag, field) {
            if count_problem(false, Some(&value), None) {
                return true;
            }
        }
    }
    match (inline_count(bag, "count_x"), inline_count(bag, "count_y")) {
        (Some(x), Some(y)) => count_problem(true, Some(&y), Some(&x)),
        _ => false,
    }
}

// ─── skip lists ───

/// One skipped instance: `(i, j)` with j = 0 for a 1D index.
type SkipCell = (f64, f64);

/// The canonical stored list: sorted, deduplicated, and a row-0 cell spelled
/// as its bare index.
fn canonical_skip(cells: Vec<SkipCell>) -> Value {
    let mut unique: Vec<SkipCell> = Vec::new();
    for (i, j) in cells {
        // -0 and 0 are one key in the TypeScript map, as everywhere in JS.
        let cell = (i + 0.0, j + 0.0);
        if !unique.contains(&cell) {
            unique.push(cell);
        }
    }
    unique.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.total_cmp(&b.1)));
    Value::Array(
        unique
            .into_iter()
            .map(|(i, j)| {
                if j == 0.0 {
                    num(i)
                } else {
                    Value::Array(vec![num(i), num(j)])
                }
            })
            .collect(),
    )
}

/// JavaScript's `\s`, for the skip text's separators: Rust's whitespace plus
/// the BOM, minus NEL (U+0085), which Rust counts and JavaScript does not.
fn js_space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

/// One token of the skip text: `-?\d+(:-?\d+)?`, ASCII digits only.
fn skip_token(token: &str) -> Option<SkipCell> {
    let integer = |part: &str| -> Option<f64> {
        let digits = part.strip_prefix('-').unwrap_or(part);
        if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        part.parse::<f64>().ok()
    };
    let (i, j) = match token.split_once(':') {
        Some((i, j)) => (integer(i)?, integer(j)?),
        None => (integer(token)?, 0.0),
    };
    if i == 0.0 && j == 0.0 {
        return None;
    }
    Some((i, j))
}

/// `skipValue`: the editor text parsed, or a stored list checked; None is the
/// refusal (its sentence only reached a console warning).
fn pattern_skip(value: &Value) -> Option<Value> {
    if let Value::String(text) = value {
        let trimmed = text.trim_matches(js_space);
        let mut cells = Vec::new();
        for token in trimmed.split(|c: char| js_space(c) || c == ',') {
            if token.is_empty() {
                continue;
            }
            cells.push(skip_token(token)?);
        }
        return Some(canonical_skip(cells));
    }
    if skip_problem(value).is_some() {
        return None;
    }
    let cells = value
        .as_array()?
        .iter()
        .map(|entry| match entry {
            Value::Array(pair) => (
                pair[0].as_f64().unwrap_or_default(),
                pair[1].as_f64().unwrap_or_default(),
            ),
            other => (other.as_f64().unwrap_or_default(), 0.0),
        })
        .collect();
    Some(canonical_skip(cells))
}

/// A one-dimensional kind has no grid, so a `i:j` cell names nothing there.
fn linear_skip(value: &Value) -> Option<Value> {
    let parsed = pattern_skip(value)?;
    if parsed.as_array()?.iter().any(Value::is_array) {
        return None;
    }
    Some(parsed)
}

/// The skip an add or a setter writes; None refuses the write. A clear
/// spelling passes through for the setter rule to delete.
fn skip_write(value: &Value, cells: bool) -> Option<Value> {
    if is_clear(value) {
        return Some(value.clone());
    }
    if cells {
        pattern_skip(value)
    } else {
        linear_skip(value)
    }
}

// ─── the pattern adds ───

/// The legacy source spellings folded into the multi-source list.
fn fold_sources(accepted: &mut Bag) {
    if let Some(Value::String(single)) = accepted.get("source_features").cloned() {
        let list = if single.is_empty() {
            Vec::new()
        } else {
            vec![Value::String(single)]
        };
        accepted.insert("source_features".to_string(), Value::Array(list));
    }
    if !accepted.get("source_features").is_some_and(Value::is_array) {
        if let Some(Value::String(single)) = accepted.get("source_feature").cloned() {
            let list = if single.is_empty() {
                Vec::new()
            } else {
                vec![Value::String(single)]
            };
            accepted.insert("source_features".to_string(), Value::Array(list));
        }
    }
    accepted.shift_remove("source_feature");
}

/// The add's accepted fields with the sources folded and the skip parsed;
/// None when the skip is refused.
fn pattern_inline(payload: &Bag, allowed: &[&str], cells: bool) -> Option<Bag> {
    let mut accepted = accepted_of(payload, allowed);
    fold_sources(&mut accepted);
    if let Some(skip) = accepted.get("skip").cloned() {
        accepted.insert("skip".to_string(), skip_write(&skip, cells)?);
    }
    Some(accepted)
}

/// The keys an add cleared on purpose; a seed must not write them back.
fn cleared_keys(accepted: &Bag) -> BTreeSet<String> {
    accepted
        .iter()
        .filter(|(_, value)| is_clear(value))
        .map(|(key, _)| key.clone())
        .collect()
}

fn body_seed() -> Bag {
    let mut pattern = Bag::new();
    pattern.insert("subject".to_string(), Value::String("body".to_string()));
    pattern.insert("operation".to_string(), Value::String("add".to_string()));
    pattern
}

/// A feature subject inherits the source's own operation; a body subject
/// defaults to add.
fn settle_operation(pattern: &mut Bag) {
    if pattern.get("subject").and_then(Value::as_str) == Some("feature") {
        pattern.shift_remove("operation");
    } else if !pattern.contains_key("operation") {
        pattern.insert("operation".to_string(), Value::String("add".to_string()));
    }
}

/// Cut is an instance-pattern body option only; the other pattern kinds keep
/// Add and New and the reducer ignores a cut write there.
fn cut_on_other_pattern(accepted: &Bag) -> bool {
    accepted.get("operation").and_then(Value::as_str) == Some("cut")
}

/// A body-subject cut needs the target part it subtracts from.
fn cut_needs_target(sub: &Bag) -> bool {
    sub.get("operation").and_then(Value::as_str) == Some("cut")
        && sub.get("subject").and_then(Value::as_str) != Some("feature")
        && sub
            .get("target_body")
            .and_then(Value::as_str)
            .is_none_or(|target| target.trim().is_empty())
}

fn seed(pattern: &mut Bag, cleared: &BTreeSet<String>, key: &str, value: f64) {
    if !cleared.contains(key) && !pattern.contains_key(key) {
        pattern.insert(key.to_string(), num(value));
    }
}

/// Seed what a linear add reads; with the second direction off its grid keys
/// are values the solve never reads, so they go.
fn seed_linear(pattern: &mut Bag, cleared: &BTreeSet<String>) {
    seed(pattern, cleared, "count", 2.0);
    seed(pattern, cleared, "pitch", 20.0);
    if pattern.get("second_direction") == Some(&Value::Bool(true)) {
        seed(pattern, cleared, "count_2", 2.0);
        seed(pattern, cleared, "pitch_2", 20.0);
        return;
    }
    for key in GRID_KEYS {
        pattern.shift_remove(key);
    }
}

fn add_linear_pattern(doc: &mut Value, payload: &Bag) {
    let Some(accepted) = pattern_inline(payload, &LINEAR_FIELDS, true) else {
        return;
    };
    if cut_on_other_pattern(&accepted) || inline_count_problem(&accepted) {
        return;
    }
    let mut pattern = body_seed();
    super::merge_inline(&mut pattern, &accepted);
    settle_operation(&mut pattern);
    seed_linear(&mut pattern, &cleared_keys(&accepted));
    push_def(doc, payload, "linear_pattern", "Linear Pattern", pattern);
}

fn add_circular_pattern(doc: &mut Value, payload: &Bag) {
    let Some(accepted) = pattern_inline(payload, &CIRCULAR_FIELDS, false) else {
        return;
    };
    if cut_on_other_pattern(&accepted) || inline_count_problem(&accepted) {
        return;
    }
    let mut pattern = body_seed();
    super::merge_inline(&mut pattern, &accepted);
    settle_operation(&mut pattern);
    // The angle and equal spacing keep the kernel's full, even turn.
    seed(&mut pattern, &cleared_keys(&accepted), "count", 4.0);
    push_def(
        doc,
        payload,
        "circular_pattern",
        "Circular Pattern",
        pattern,
    );
}

fn add_curve_pattern(doc: &mut Value, payload: &Bag) {
    let Some(accepted) = pattern_inline(payload, &CURVE_FIELDS, false) else {
        return;
    };
    if cut_on_other_pattern(&accepted) || inline_count_problem(&accepted) {
        return;
    }
    let mut pattern = body_seed();
    super::merge_inline(&mut pattern, &accepted);
    // The path rides in the add like the sweep's; the payload has no inline
    // `path` (the typed parse refuses one), so pathQuery is the whole list.
    let query = text(payload, "pathQuery");
    let mut path: Vec<Value> = Vec::new();
    if !query.is_empty() {
        path.push(Value::String(query.to_string()));
    }
    pattern.insert("path".to_string(), Value::Array(path));
    settle_operation(&mut pattern);
    let cleared = cleared_keys(&accepted);
    seed(&mut pattern, &cleared, "count", 3.0);
    // Only distance mode reads a distance.
    if pattern.get("spacing").and_then(Value::as_str) == Some("distance") {
        seed(&mut pattern, &cleared, "distance", 20.0);
    }
    push_def(doc, payload, "curve_pattern", "Curve Pattern", pattern);
}

/// The stored targets with the retired `sketch` spelling folded in front.
fn instance_targets(targets: Option<&Value>, sketch: &str) -> Vec<Value> {
    let list: Vec<Value> = match targets {
        Some(Value::Array(items)) => items
            .iter()
            .filter(|item| item.is_string())
            .cloned()
            .collect(),
        _ => Vec::new(),
    };
    if sketch.is_empty() {
        return list;
    }
    let mut out = vec![Value::String(sketch.to_string())];
    out.extend(
        list.into_iter()
            .filter(|item| item.as_str() != Some(sketch)),
    );
    out
}

/// Store the one target list, dropping the key when it is empty.
fn write_instance_targets(sub: &mut Bag, targets: Vec<Value>) {
    sub.shift_remove("sketch");
    if targets.is_empty() {
        sub.shift_remove("targets");
    } else {
        sub.insert("targets".to_string(), Value::Array(targets));
    }
}

fn stored_sketch(sub: &Bag) -> String {
    sub.get("sketch")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn add_instance_pattern(doc: &mut Value, payload: &Bag) {
    let Some(accepted) = pattern_inline(payload, &INSTANCE_FIELDS, false) else {
        return;
    };
    let mut pattern = body_seed();
    super::merge_inline(&mut pattern, &accepted);
    let sketch = stored_sketch(&pattern);
    let targets = instance_targets(pattern.get("targets"), &sketch);
    write_instance_targets(&mut pattern, targets);
    settle_operation(&mut pattern);
    if cut_needs_target(&pattern) {
        return;
    }
    push_def(
        doc,
        payload,
        "instance_pattern",
        "Instance Pattern",
        pattern,
    );
}

/// The one-release alias: build the legacy row the old add built, then run it
/// through the loader's own split so it matches a migrated file byte for byte.
fn add_pattern(doc: &mut Value, payload: &Bag) {
    let Some(accepted) = pattern_inline(payload, &LEGACY_FIELDS, true) else {
        return;
    };
    if cut_on_other_pattern(&accepted) || legacy_count_problem(&accepted) {
        return;
    }
    let mut legacy = Bag::new();
    legacy.insert("subject".to_string(), Value::String("body".to_string()));
    legacy.insert("mode".to_string(), Value::String("linear".to_string()));
    legacy.insert("operation".to_string(), Value::String("add".to_string()));
    super::merge_inline(&mut legacy, &accepted);
    let cleared = cleared_keys(&accepted);
    match legacy.get("mode").and_then(Value::as_str) {
        Some("circular") => seed(&mut legacy, &cleared, "count", 4.0),
        Some("rectangular") => {
            seed(&mut legacy, &cleared, "count_x", 2.0);
            seed(&mut legacy, &cleared, "pitch_x", 20.0);
            seed(&mut legacy, &cleared, "count_y", 2.0);
            seed(&mut legacy, &cleared, "pitch_y", 20.0);
        }
        _ => {
            seed(&mut legacy, &cleared, "count", 2.0);
            seed(&mut legacy, &cleared, "pitch", 20.0);
        }
    }
    let (kind, mut def) = split_pattern_def(&legacy);
    settle_operation(&mut def);
    push_def(doc, payload, &kind, "Pattern", def);
}

// ─── the pattern setters ───

/// The materialized source list a setter writes from either spelling.
fn source_list(value: Option<&Value>) -> Value {
    match value {
        Some(Value::Array(items)) => Value::Array(
            items
                .iter()
                .filter(|item| item.is_string())
                .cloned()
                .collect(),
        ),
        Some(Value::String(single)) if !single.is_empty() => {
            Value::Array(vec![Value::String(single.clone())])
        }
        _ => Value::Array(Vec::new()),
    }
}

/// The shared body of the linear and circular setters. `cells` is whether a
/// grid cell is a legal skip entry.
fn set_pattern_field(
    doc: &mut Value,
    payload: &Bag,
    kind: &str,
    allowed: &[&str],
    cells: bool,
) -> Option<()> {
    let (id, field, value) = (
        text(payload, "featureId"),
        text(payload, "field"),
        payload.get("value"),
    );
    let sub = kind_sub_mut(doc, id, kind)?;
    if field == "operation" && value.and_then(Value::as_str) == Some("cut") {
        return None;
    }
    if refuse_pattern_count(sub, field, value) {
        return None;
    }
    let target_field = if field == "source_feature" {
        "source_features"
    } else {
        field
    };
    let stored = if target_field == "source_features" {
        Some(source_list(value))
    } else if target_field == "skip" {
        match value {
            Some(value) => Some(skip_write(value, cells)?),
            None => None,
        }
    } else {
        value.cloned()
    };
    if !set_sub_field(Some(sub), target_field, stored.as_ref(), Some(allowed)) {
        return None;
    }
    sub.shift_remove("source_feature");
    Some(())
}

fn set_linear_pattern_field(doc: &mut Value, payload: &Bag) {
    if set_pattern_field(doc, payload, "linear_pattern", &LINEAR_FIELDS, true).is_none() {
        return;
    }
    let field = text(payload, "field");
    let Some(sub) = kind_sub_mut(doc, text(payload, "featureId"), "linear_pattern") else {
        return;
    };
    sub.shift_remove("include_source");
    if field == "second_direction" {
        seed_linear(sub, &BTreeSet::new());
    }
    if field == "subject" && payload.get("value").and_then(Value::as_str) == Some("feature") {
        sub.shift_remove("operation");
    }
}

fn set_circular_pattern_field(doc: &mut Value, payload: &Bag) {
    if set_pattern_field(doc, payload, "circular_pattern", &CIRCULAR_FIELDS, false).is_none() {
        return;
    }
    let field = text(payload, "field");
    let Some(sub) = kind_sub_mut(doc, text(payload, "featureId"), "circular_pattern") else {
        return;
    };
    if field == "subject" && payload.get("value").and_then(Value::as_str) == Some("feature") {
        sub.shift_remove("operation");
    }
}

fn set_instance_pattern_field(doc: &mut Value, payload: &Bag) {
    let (id, field, value) = (
        text(payload, "featureId"),
        text(payload, "field"),
        payload.get("value"),
    );
    let Some(sub) = kind_sub_mut(doc, id, "instance_pattern") else {
        return;
    };
    // The cut target rule reads the document as the write would leave it, so
    // setting Cut without a target or clearing the target under Cut is a no-op.
    if field != "sketch" && field != "targets" && INSTANCE_FIELDS.contains(&field) {
        let proposed = |key: &str| -> Option<&Value> {
            if field == key {
                value
            } else {
                sub.get(key)
            }
        };
        let next_operation = proposed("operation")
            .and_then(Value::as_str)
            .filter(|operation| !operation.is_empty());
        let next_target = proposed("target_body")
            .and_then(Value::as_str)
            .filter(|target| !target.trim().is_empty());
        let next_subject = proposed("subject").and_then(Value::as_str);
        if next_operation == Some("cut") && next_subject != Some("feature") && next_target.is_none()
        {
            return;
        }
    }
    // The retired sketch field is an alias for the leading target; every
    // other write folds a lingering sketch key into the list first, so the
    // document never keeps the pair.
    let sketch = stored_sketch(sub);
    if field == "sketch" {
        let named = value.and_then(Value::as_str).unwrap_or("");
        let targets = instance_targets(sub.get("targets"), named);
        write_instance_targets(sub, targets);
        return;
    }
    if field == "targets" {
        write_instance_targets(sub, instance_targets(value, &sketch));
        return;
    }
    let targets = instance_targets(sub.get("targets"), &sketch);
    write_instance_targets(sub, targets);
    if INSTANCE_FIELDS.contains(&field) {
        set_feature_field(sub, field, value);
    }
}

// ─── source chips ───

#[derive(Clone, Copy)]
enum SourceOwner {
    Pattern,
    Mirror,
}

/// The sub-definition a source chip edits, or the refusal naming why the
/// click cannot land (a dead control reads worse than a named refusal).
fn source_sub<'a>(
    doc: &'a mut Value,
    id: &str,
    owner: SourceOwner,
    verb: &str,
) -> Result<&'a mut Bag, Refusal> {
    let what = {
        let feature = feature_mut(doc, id);
        let kind = feature
            .as_deref()
            .and_then(feature_kind)
            .map(str::to_string);
        let has_sub = feature.is_some_and(|feature| {
            kind.as_deref()
                .and_then(|kind| feature.get(kind))
                .is_some_and(Value::is_object)
        });
        let owned = match owner {
            SourceOwner::Pattern => kind
                .as_deref()
                .is_some_and(|kind| PATTERN_KINDS.contains(&kind)),
            SourceOwner::Mirror => kind.as_deref() == Some("mirror"),
        };
        if owned && has_sub {
            None
        } else {
            let shown = kind.clone().unwrap_or_else(|| "undefined".to_string());
            Some(match owner {
                SourceOwner::Pattern if !feature_exists(doc, id) => format!("no feature '{id}'"),
                SourceOwner::Pattern if owned => {
                    format!("feature '{id}' has no {shown} definition")
                }
                SourceOwner::Pattern => {
                    format!("feature '{id}' is not a pattern (its kind is {shown})")
                }
                SourceOwner::Mirror if owned => format!("feature '{id}' has no mirror definition"),
                SourceOwner::Mirror => format!("feature '{id}' is not a feature mirror"),
            })
        }
    };
    let noun = match owner {
        SourceOwner::Pattern => "pattern",
        SourceOwner::Mirror => "mirror",
    };
    if let Some(what) = what {
        return Err(Refusal::refused(format!(
            "{verb}_{noun}_source: {what}, so there is no source list to edit"
        )));
    }
    let feature = feature_mut(doc, id).expect("checked above");
    let kind = feature_kind(feature).expect("checked above").to_string();
    Ok(feature
        .get_mut(&kind)
        .and_then(Value::as_object_mut)
        .expect("checked above"))
}

fn feature_exists(doc: &mut Value, id: &str) -> bool {
    feature_mut(doc, id).is_some()
}

fn add_source(doc: &mut Value, payload: &Bag, owner: SourceOwner) -> Result<(), Refusal> {
    let source = text(payload, "sourceFeature").to_string();
    let sub = source_sub(doc, text(payload, "featureId"), owner, "add")?;
    if let Some(list) = ensure_pattern_sources(sub, true) {
        toggle_in(list, &source);
    }
    Ok(())
}

fn remove_source(doc: &mut Value, payload: &Bag, owner: SourceOwner) -> Result<(), Refusal> {
    let index = payload.get("index").cloned().unwrap_or(Value::Null);
    let sub = source_sub(doc, text(payload, "featureId"), owner, "remove")?;
    if let Some(list) = ensure_pattern_sources(sub, true) {
        if let Some(at) = removable_index(list.len(), &index) {
            list.remove(at);
        }
    }
    Ok(())
}

// ─── mirror ───

fn add_mirror(doc: &mut Value, payload: &Bag) {
    let mut accepted = accepted_of(payload, &MIRROR_FIELDS);
    if let Some(Value::String(single)) = accepted.get("source_features").cloned() {
        let list = if single.is_empty() {
            Vec::new()
        } else {
            vec![Value::String(single)]
        };
        accepted.insert("source_features".to_string(), Value::Array(list));
    }
    let feature_mirror = accepted.get("subject").and_then(Value::as_str) == Some("feature");
    let mut mirror = Bag::new();
    if feature_mirror {
        // The whole-body flags mean nothing on a feature mirror and the kernel
        // refuses them; a body pick is kept so switching back restores it.
        accepted.shift_remove("keep_original");
        accepted.shift_remove("merge");
        mirror.insert("subject".to_string(), Value::String("feature".to_string()));
        mirror.insert("plane".to_string(), Value::String(String::new()));
    } else {
        mirror.insert("subject".to_string(), Value::String("body".to_string()));
        mirror.insert("body".to_string(), Value::String(String::new()));
        mirror.insert("plane".to_string(), Value::String(String::new()));
        mirror.insert("keep_original".to_string(), Value::Bool(true));
        mirror.insert("merge".to_string(), Value::Bool(true));
    }
    super::merge_inline(&mut mirror, &accepted);
    push_def(doc, payload, "mirror", "Mirror", mirror);
}

fn set_mirror_field(doc: &mut Value, payload: &Bag) {
    let (id, field, value) = (
        text(payload, "featureId"),
        text(payload, "field"),
        payload.get("value"),
    );
    let Some(sub) = kind_sub_mut(doc, id, "mirror") else {
        return;
    };
    let feature_subject = sub.get("subject").and_then(Value::as_str) == Some("feature");
    if (field == "keep_original" || field == "merge") && feature_subject {
        return;
    }
    let stored = if field == "source_features" {
        Some(source_list(value))
    } else {
        value.cloned()
    };
    if !set_sub_field(Some(sub), field, stored.as_ref(), Some(&MIRROR_FIELDS)) {
        return;
    }
    if field == "subject" && value.and_then(Value::as_str) == Some("feature") {
        sub.shift_remove("keep_original");
        sub.shift_remove("merge");
    }
    if field == "source_features" {
        sub.shift_remove("source_feature");
    }
}
