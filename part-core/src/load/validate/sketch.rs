//! Sketch payload validation: entities, the initial block, constraints, the
//! projection's derived member map and the rigid-group rules.

use std::collections::BTreeSet;

use serde_json::{Map, Value};

use super::super::checks::{
    check_boolean, check_enum, check_finite, check_id, check_id_opt, check_list, check_optional,
    check_record, check_reference_operand, check_reference_operand_list, check_string,
    check_string_opt, fail, js_json, MAX_FEATURE_LIST, MAX_FIT_POINTS, MAX_INITIAL_PARAMS, R,
};
use super::super::tables::{
    derive_member_ids, entity_point_keys, is_dimension_constraint_kind,
    is_document_constraint_kind, is_drivable_constraint_kind, is_face_projection_source,
    is_holdable_constraint_kind, resolve_vertex_ref,
};

const HANDLE_MODES: [&str; 3] = ["start", "end", "both"];
const CONSTRAINT_OPERAND_KEYS: [&str; 9] = [
    "target", "a", "b", "line", "arc", "point", "point_a", "point_b", "circle",
];

pub(super) fn check_entity(value: &Value, field: &str) -> R<()> {
    let entity = check_record(value, field)?;
    check_id_opt(entity.get("id"), &format!("{field}.id"))?;
    check_string_opt(entity.get("kind"), &format!("{field}.kind"))?;
    check_optional(entity, "construction", field, check_boolean)?;
    if let Some(handles) = entity.get("handles") {
        let kind = entity.get("kind").and_then(Value::as_str);
        if kind != Some("fit_spline") {
            return fail(
                &format!("{field}.handles"),
                format!(
                    "is only valid on a fit_spline, not {}",
                    js_json(entity.get("kind").unwrap_or(&Value::Null))
                ),
            );
        }
        check_enum(handles, &format!("{field}.handles"), &HANDLE_MODES)?;
    }
    Ok(())
}

pub(super) fn check_fit_spline_initial(
    entity: &Value,
    initial: Option<&Map<String, Value>>,
    field: &str,
) -> R<()> {
    let kind = entity.get("kind").and_then(Value::as_str);
    if kind != Some("fit_spline") {
        return Ok(());
    }
    let id = entity.get("id").cloned().unwrap_or(Value::Null);
    let key = crate::load::checks::js_string(&id);
    let params = initial
        .and_then(|initial| initial.get(&key))
        .and_then(Value::as_array);
    let Some(params) = params else {
        return fail(
            &format!("{field}.{key}"),
            "a fit_spline needs an initial param list",
        );
    };
    let handles = match entity.get("handles").and_then(Value::as_str) {
        Some("both") => 2,
        Some("start") | Some("end") => 1,
        _ => 0,
    };
    let length = params.len();
    if length < 2 * handles {
        return fail(
            &format!("{field}.{key}"),
            format!(
                "has {length} params, expected 2N + {} with N >= 2",
                2 * handles
            ),
        );
    }
    let remaining = length - 2 * handles;
    if remaining < 4 || remaining % 2 != 0 {
        return fail(
            &format!("{field}.{key}"),
            format!(
                "has {length} params, expected 2N + {} with N >= 2",
                2 * handles
            ),
        );
    }
    let points = remaining / 2;
    if points > MAX_FIT_POINTS {
        return fail(
            &format!("{field}.{key}"),
            format!("has {points} fit points, the limit is {MAX_FIT_POINTS}"),
        );
    }
    Ok(())
}

pub(super) fn check_unique_entity_ids(entities: &[Value], field: &str) -> R<()> {
    let mut seen = BTreeSet::new();
    for (index, entity) in entities.iter().enumerate() {
        let Some(entity) = entity.as_object() else {
            continue;
        };
        let Some(id) = entity.get("id").and_then(Value::as_str) else {
            continue;
        };
        if !seen.insert(id.to_string()) {
            return fail(
                &format!("{field}[{index}].id"),
                format!(
                    "duplicates entity id {}; a sketch cannot hold two entities with the same id",
                    js_json(entity.get("id").unwrap_or(&Value::Null))
                ),
            );
        }
    }
    Ok(())
}

pub(super) fn check_initial(value: &Value, field: &str) -> R<()> {
    let initial = check_record(value, field)?;
    if initial.len() > MAX_FEATURE_LIST {
        return fail(
            field,
            format!(
                "has {} entries, the limit is {MAX_FEATURE_LIST}",
                initial.len()
            ),
        );
    }
    for (key, params) in initial {
        let params = check_list(params, &format!("{field}.{key}"), MAX_INITIAL_PARAMS)?;
        each_entry(params, &format!("{field}.{key}"), check_finite)?;
    }
    Ok(())
}

fn each_entry<F>(list: &[Value], field: &str, check: F) -> R<()>
where
    F: Fn(&Value, &str) -> R<()>,
{
    for (index, entry) in list.iter().enumerate() {
        check(entry, &format!("{field}[{index}]"))?;
    }
    Ok(())
}

pub(super) fn check_constraint(value: &Value, field: &str) -> R<()> {
    let constraint = check_record(value, field)?;
    check_id_opt(constraint.get("id"), &format!("{field}.id"))?;
    check_string_opt(constraint.get("kind"), &format!("{field}.kind"))?;
    let kind = constraint.get("kind").and_then(Value::as_str).unwrap_or("");
    if !is_document_constraint_kind(kind) {
        return fail(
            &format!("{field}.kind"),
            format!(
                "is not a constraint kind the sketch lowering can read, got {}",
                js_json(constraint.get("kind").unwrap_or(&Value::Null))
            ),
        );
    }
    for key in ["x", "y", "sign"] {
        check_optional(constraint, key, field, check_finite)?;
    }
    // A dimension value is a number or the expression text as typed. The
    // solver resolves the text; the load gate accepts the string spelling.
    check_optional(constraint, "value", field, |value, field| {
        if let Some(text) = value.as_str() {
            if text.trim().is_empty() {
                return fail(field, "must not be an empty expression");
            }
            Ok(())
        } else {
            check_finite(value, field)
        }
    })?;
    check_optional(constraint, "supplement", field, |value, field| {
        if value != &Value::Bool(true) {
            return fail(
                field,
                format!("must be true when present, got {}", js_json(value)),
            );
        }
        if kind != "angle" {
            return fail(
                field,
                format!("is only valid on an angle constraint, not {kind}"),
            );
        }
        Ok(())
    })?;
    check_optional(constraint, "driven", field, |value, field| {
        if value != &Value::Bool(true) {
            return fail(
                field,
                format!("must be true when present, got {}", js_json(value)),
            );
        }
        if !is_drivable_constraint_kind(kind) {
            return fail(
                field,
                format!("is not allowed on {kind}; only dimension constraints can be driven"),
            );
        }
        Ok(())
    })?;
    check_optional(constraint, "name", field, |value, field| {
        let Some(name) = value.as_str() else {
            return fail(
                field,
                format!(
                    "must be a string, got {}",
                    super::super::checks::kind_of(value)
                ),
            );
        };
        if name.trim().is_empty() {
            return fail(field, "must not be empty");
        }
        if !is_dimension_constraint_kind(kind) {
            return fail(
                field,
                format!("is only valid on a dimension constraint, not {kind}"),
            );
        }
        Ok(())
    })?;
    check_optional(constraint, "hold", field, |value, field| {
        if value != &Value::Bool(true) {
            return fail(
                field,
                format!("must be true when present, got {}", js_json(value)),
            );
        }
        if !is_holdable_constraint_kind(kind) {
            return fail(
                field,
                format!(
                    "is not allowed on {kind}; only valueless geometric constraints can be held"
                ),
            );
        }
        Ok(())
    })?;
    // The same rule `add_constraint` applies: a drawing style only a diameter has.
    check_optional(constraint, "linear_axis", field, |value, field| {
        if value != "x" && value != "y" {
            return fail(
                field,
                format!("must be \"x\" or \"y\", got {}", js_json(value)),
            );
        }
        if kind != "diameter" {
            return fail(
                field,
                format!("is only valid on a diameter constraint, not {kind}"),
            );
        }
        Ok(())
    })?;
    check_optional(constraint, "dormant", field, |value, field| {
        if value != &Value::Bool(true) {
            return fail(
                field,
                format!("must be true when present, got {}", js_json(value)),
            );
        }
        if kind != "projection" {
            return fail(
                field,
                format!("is only valid on a projection constraint, not {kind}"),
            );
        }
        Ok(())
    })?;
    for key in CONSTRAINT_OPERAND_KEYS {
        check_optional(constraint, key, field, check_reference_operand)?;
    }
    check_optional(constraint, "host", field, check_id)?;
    check_optional(constraint, "axis", field, check_string)?;
    check_optional(constraint, "refs", field, check_reference_operand_list)?;
    check_optional(constraint, "pos", field, |value, field| {
        let list = check_list(value, field, 2)?;
        if list.len() != 2 {
            return fail(field, format!("must have 2 components, got {}", list.len()));
        }
        each_entry(list, field, check_finite)
    })?;
    check_optional(constraint, "source", field, check_string)?;
    if kind == "projection" {
        let Some(source) = constraint.get("source") else {
            return fail(
                &format!("{field}.source"),
                "is required for a projection constraint",
            );
        };
        let source_text = source.as_str().unwrap_or("");
        let face_source = is_face_projection_source(source_text);
        if !face_source && constraint.get("target").is_none() {
            return fail(
                &format!("{field}.target"),
                "is required for a non-face projection",
            );
        }
        let derived_form = face_source && constraint.get("target").is_none();
        if let Some(members) = constraint.get("members") {
            if !derived_form {
                return fail(
                    &format!("{field}.members"),
                    "is only valid on a face projection without a target",
                );
            }
            check_projection_members(constraint, field, members)?;
        }
        if let Some(excluded) = constraint.get("excluded") {
            if !derived_form {
                return fail(
                    &format!("{field}.excluded"),
                    "is only valid on a face projection without a target",
                );
            }
            let list = check_list(excluded, &format!("{field}.excluded"), MAX_FEATURE_LIST)?;
            each_entry(list, &format!("{field}.excluded"), check_construction_token)?;
        }
        if let Some(construction) = constraint.get("construction") {
            if !derived_form {
                return fail(
                    &format!("{field}.construction"),
                    "is only valid on a face projection without a target",
                );
            }
            check_boolean(construction, &format!("{field}.construction"))?;
        }
        if let Some(cast) = constraint.get("cast") {
            if !derived_form || constraint.get("members").is_none() {
                return fail(
                    &format!("{field}.cast"),
                    "is only valid on a face projection's member map",
                );
            }
            check_projection_cast(constraint, field, cast)?;
        }
    } else if constraint.contains_key("members") || constraint.contains_key("excluded") {
        return fail(
            &format!("{field}.members"),
            "is only valid on a projection constraint",
        );
    } else if constraint.contains_key("construction") {
        return fail(
            &format!("{field}.construction"),
            "is only valid on a projection constraint",
        );
    } else if constraint.contains_key("cast") {
        return fail(
            &format!("{field}.cast"),
            "is only valid on a projection constraint",
        );
    }
    Ok(())
}

fn check_projection_members(
    constraint: &Map<String, Value>,
    field: &str,
    members_value: &Value,
) -> R<()> {
    let members_field = format!("{field}.members");
    let members = check_record(members_value, &members_field)?;
    let tokens: Vec<String> = members.keys().cloned().collect();
    if tokens.len() > MAX_FEATURE_LIST {
        return fail(
            &members_field,
            format!(
                "has {} entries, the limit is {MAX_FEATURE_LIST}",
                tokens.len()
            ),
        );
    }
    for token in &tokens {
        check_construction_token(&Value::String(token.clone()), &members_field)?;
        check_id(
            members.get(token).unwrap_or(&Value::Null),
            &format!(
                "{members_field}[{}]",
                js_json(&Value::String(token.clone()))
            ),
        )?;
    }
    let constraint_id = constraint.get("id").and_then(Value::as_str).unwrap_or("");
    let derived = derive_member_ids(constraint_id, &tokens);
    for token in &tokens {
        let expected = derived.get(token).cloned().unwrap_or_default();
        let actual = members.get(token).and_then(Value::as_str).unwrap_or("");
        if actual != expected {
            return fail(
                &format!("{members_field}[{}]", js_json(&Value::String(token.clone()))),
                format!(
                    "must be {} (the id derived from the constraint id and the construction token), got {}",
                    js_json(&Value::String(expected)),
                    js_json(&Value::String(actual.to_string()))
                ),
            );
        }
    }
    Ok(())
}

fn check_projection_cast(
    constraint: &Map<String, Value>,
    field: &str,
    cast_value: &Value,
) -> R<()> {
    let cast_field = format!("{field}.cast");
    let cast = check_record(cast_value, &cast_field)?;
    if cast.len() > MAX_FEATURE_LIST {
        return fail(
            &cast_field,
            format!(
                "has {} entries, the limit is {MAX_FEATURE_LIST}",
                cast.len()
            ),
        );
    }
    let members = constraint.get("members").and_then(Value::as_object);
    for (token, row) in cast {
        let token_field = format!("{cast_field}[{}]", js_json(&Value::String(token.clone())));
        check_construction_token(&Value::String(token.clone()), &token_field)?;
        if !members.is_some_and(|members| members.contains_key(token)) {
            return fail(
                &token_field,
                "must be a token in members; a cast key names a member the constraint owns",
            );
        }
        let row = check_record(row, &token_field)?;
        match row.get("kind").and_then(Value::as_str) {
            Some(kind) if !kind.is_empty() => {}
            _ => {
                return fail(
                    &format!("{token_field}.kind"),
                    format!(
                        "must be a non-empty kind string, got {}",
                        js_json(row.get("kind").unwrap_or(&Value::Null))
                    ),
                )
            }
        }
        let Some(params) = row.get("params") else {
            return fail(&format!("{token_field}.params"), "is required");
        };
        let params = check_list(params, &format!("{token_field}.params"), MAX_INITIAL_PARAMS)?;
        each_entry(params, &format!("{token_field}.params"), check_finite)?;
    }
    Ok(())
}

fn check_construction_token(value: &Value, field: &str) -> R<()> {
    let valid = match value.as_str() {
        Some(text) => text.strip_prefix("u|").is_some_and(|body| {
            !body.is_empty()
                && body
                    .chars()
                    .all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
        }),
        None => false,
    };
    if valid {
        Ok(())
    } else {
        fail(
            field,
            format!(
                "must be a construction UUID token (u|<uuid>), got {}",
                js_json(value)
            ),
        )
    }
}

/// A group's members are whole authored entities or single points of one
/// sketch, spelled `$<eid>` or `$<eid><key>`.
pub(super) fn check_group_constraints(feature: &Map<String, Value>, field: &str) -> R<()> {
    if feature.get("kind").and_then(Value::as_str) != Some("sketch") {
        return Ok(());
    }
    struct Info {
        kind: String,
        n_params: Option<usize>,
        handles: Option<String>,
    }
    let mut entity_ids = BTreeSet::new();
    let mut info_by_id: std::collections::BTreeMap<String, Info> =
        std::collections::BTreeMap::new();
    let initial = feature.get("initial").and_then(Value::as_object);
    if let Some(entities) = feature.get("entities").and_then(Value::as_array) {
        for entity in entities {
            let Some(entity) = entity.as_object() else {
                continue;
            };
            let (Some(id), Some(kind)) = (
                entity.get("id").and_then(Value::as_str),
                entity.get("kind").and_then(Value::as_str),
            ) else {
                continue;
            };
            entity_ids.insert(id.to_string());
            let handles = match entity.get("handles").and_then(Value::as_str) {
                Some("start") => Some("start".to_string()),
                Some("end") => Some("end".to_string()),
                Some("both") => Some("both".to_string()),
                _ => None,
            };
            let n_params = initial
                .and_then(|initial| initial.get(id))
                .and_then(Value::as_array)
                .map(Vec::len);
            info_by_id.insert(
                id.to_string(),
                Info {
                    kind: kind.to_string(),
                    n_params,
                    handles,
                },
            );
        }
    }
    let constraints: &[Value] = feature
        .get("constraints")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let mut projected = BTreeSet::new();
    for constraint in constraints {
        let Some(constraint) = constraint.as_object() else {
            continue;
        };
        if constraint.get("kind").and_then(Value::as_str) != Some("projection") {
            continue;
        }
        if let Some(target) = constraint.get("target").and_then(Value::as_str) {
            projected.insert(target.strip_prefix('$').unwrap_or(target).to_string());
        }
    }
    for (index, constraint) in constraints.iter().enumerate() {
        let Some(constraint) = constraint.as_object() else {
            continue;
        };
        if constraint.get("kind").and_then(Value::as_str) != Some("group") {
            continue;
        }
        let refs_field = format!("{field}.constraints[{index}].refs");
        let refs = match constraint.get("refs") {
            Some(Value::Array(refs)) if !refs.is_empty() => refs,
            _ => return fail(&refs_field, "a group needs at least one member"),
        };
        let mut whole = BTreeSet::new();
        let mut bare_whole = BTreeSet::new();
        let mut xy_whole = BTreeSet::new();
        let mut points: std::collections::BTreeMap<String, Vec<String>> =
            std::collections::BTreeMap::new();
        for (entry_index, reference) in refs.iter().enumerate() {
            let ref_field = format!("{refs_field}[{entry_index}]");
            let (id, point) = match reference.as_str() {
                Some(text) if text.starts_with('$') => {
                    match resolve_vertex_ref(&entity_ids, reference) {
                        Some(resolved) => (resolved.entity, resolved.point),
                        None => {
                            return fail(
                                &ref_field,
                                format!(
                                    "names no entity in this sketch, got {}",
                                    js_json(reference)
                                ),
                            )
                        }
                    }
                }
                _ => {
                    return fail(
                        &ref_field,
                        format!(
                            "must name an authored entity or point, got {}",
                            js_json(reference)
                        ),
                    )
                }
            };
            if projected.contains(&id) {
                return fail(
                    &ref_field,
                    format!(
                        "names projected entity {}; a group holds authored entities",
                        js_json(&Value::String(id))
                    ),
                );
            }
            match point {
                Some(point) => {
                    let keys = info_by_id.get(&id).and_then(|info| {
                        entity_point_keys(&info.kind, info.n_params, info.handles.as_deref())
                    });
                    if let (Some(info), Some(keys)) = (info_by_id.get(&id), keys.as_ref()) {
                        if !keys.contains(&point) {
                            return fail(
                                &ref_field,
                                format!(
                                    "names point {}, not a point of {} {}",
                                    js_json(&Value::String(point.clone())),
                                    info.kind,
                                    js_json(&Value::String(id.clone()))
                                ),
                            );
                        }
                    }
                    if info_by_id.get(&id).map(|info| info.kind.as_str()) == Some("point")
                        && point == "xy"
                    {
                        if bare_whole.contains(&id) {
                            return fail(
                                &refs_field,
                                format!(
                                    "names entity {} both whole and by point; drop the duplicate",
                                    js_json(&Value::String(id))
                                ),
                            );
                        }
                        xy_whole.insert(id.clone());
                        whole.insert(id);
                        continue;
                    }
                    points.entry(id).or_default().push(point);
                }
                None => {
                    if xy_whole.contains(&id) {
                        return fail(
                            &refs_field,
                            format!(
                                "names entity {} both whole and by point; drop the duplicate",
                                js_json(&Value::String(id))
                            ),
                        );
                    }
                    bare_whole.insert(id.clone());
                    whole.insert(id);
                }
            }
        }
        for id in &whole {
            if points.contains_key(id) {
                return fail(
                    &refs_field,
                    format!(
                        "names entity {} both whole and by point; drop the duplicate",
                        js_json(&Value::String(id.clone()))
                    ),
                );
            }
        }
        let point_count: usize = points.values().map(Vec::len).sum();
        if whole.is_empty() && point_count == 1 {
            return fail(
                &refs_field,
                "a group needs at least two points, or one whole entity",
            );
        }
    }
    Ok(())
}
