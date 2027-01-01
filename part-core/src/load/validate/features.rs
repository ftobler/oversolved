//! Feature-level validation: the base fields every row carries, the per-kind
//! sub-definition checks, and the pattern/skip rules the editor shares.

use serde_json::{Map, Value};

use super::super::checks::{
    check_boolean, check_count, check_enum, check_expr, check_expr_vec3, check_finite,
    check_id_opt, check_list, check_optional, check_positive_expr, check_record, check_record_opt,
    check_ref, check_ref_list, check_ref_or_ref_list, check_string, check_string_opt, check_vec3,
    each_entry, fail, js_json, js_number, MAX_ARRAY_COUNT, MAX_FEATURE_LIST, R,
};
use super::super::tables::{array_cells_problem, skip_problem};
use super::sketch;

const DIRECTIONS: [&str; 3] = ["normal", "reverse", "symmetric"];
const OPERATIONS: [&str; 3] = ["add", "cut", "new"];
const PLANE_MODES: [&str; 9] = [
    "offset",
    "mid_plane",
    "three_point",
    "plane_point",
    "line_angle",
    "edge_point",
    "on_face",
    "on_face_edge_angle",
    "origin_rotation",
];
const ROTATION_AXES: [&str; 3] = ["x", "y", "z"];

type DefCheck = fn(&Map<String, Value>, &str) -> R<()>;

pub(super) fn check_feature(value: &Value, field: &str) -> R<()> {
    let feature = check_record(value, field)?;
    check_id_opt(feature.get("id"), &format!("{field}.id"))?;
    check_string_opt(feature.get("kind"), &format!("{field}.kind"))?;
    for key in ["label", "file_id", "file_data"] {
        check_optional(feature, key, field, check_string)?;
    }
    for key in ["plane", "drag_anchor"] {
        check_optional(feature, key, field, check_ref)?;
    }
    for key in ["visible", "suppressed", "auto_hidden"] {
        check_optional(feature, key, field, check_boolean)?;
    }
    if matches!(
        feature.get("kind").and_then(Value::as_str),
        Some("sketch" | "plane")
    ) {
        check_optional(feature, "frame_rule", field, |value, field| {
            check_enum(value, field, &["legacy"])
        })?;
    }
    if let Some(entities) = feature.get("entities") {
        let entities_field = format!("{field}.entities");
        let list = check_list(entities, &entities_field, MAX_FEATURE_LIST)?;
        each_entry(list, &entities_field, sketch::check_entity)?;
        sketch::check_unique_entity_ids(list, &entities_field)?;
    }
    if let Some(constraints) = feature.get("constraints") {
        let constraints_field = format!("{field}.constraints");
        let list = check_list(constraints, &constraints_field, MAX_FEATURE_LIST)?;
        each_entry(list, &constraints_field, sketch::check_constraint)?;
    }
    sketch::check_group_constraints(feature, field)?;
    if let Some(initial) = feature.get("initial") {
        sketch::check_initial(initial, &format!("{field}.initial"))?;
    }
    if let Some(entities) = feature.get("entities").and_then(Value::as_array) {
        let initial = feature.get("initial").and_then(Value::as_object);
        for entity in entities {
            if entity.is_object() {
                sketch::check_fit_spline_initial(entity, initial, &format!("{field}.initial"))?;
            }
        }
    }
    check_defs(feature, field)
}

fn check_defs(feature: &Map<String, Value>, field: &str) -> R<()> {
    let kind = feature.get("kind").and_then(Value::as_str);
    if let Some(kind) = kind {
        let check: Option<DefCheck> = match kind {
            "extrude" => Some(check_extrude),
            "revolve" => Some(check_revolve),
            "sweep" => Some(check_sweep),
            "wrap" => Some(check_wrap),
            "fillet" => Some(check_fillet),
            "chamfer" => Some(check_chamfer),
            "shell" => Some(check_shell),
            "move_face" => Some(check_move_face),
            "delete_face" => Some(check_delete_face),
            "boolean" => Some(check_boolean_def),
            "linear_pattern" => Some(check_linear_pattern),
            "circular_pattern" => Some(check_circular_pattern),
            "curve_pattern" => Some(check_curve_pattern),
            "instance_pattern" => Some(check_instance_pattern),
            "derive_part" => Some(check_derive_part),
            "delete_body" => Some(check_delete_part),
            "hole" => Some(check_hole),
            "surface_mark" => Some(check_surface_mark),
            "transform" => Some(check_transform),
            "mirror" => Some(check_mirror),
            "split" => Some(check_split),
            "variable" => Some(check_variable),
            "helix" => Some(check_helix),
            "import_step" => Some(check_import_step),
            _ => None,
        };
        if let Some(check) = check {
            if let Some(sub) = feature.get(kind) {
                let sub_field = format!("{field}.{kind}");
                let sub = check_record_opt(Some(sub), &sub_field)?;
                check(sub, &sub_field)?;
            }
        }
    }
    if let Some(definition) = feature.get("definition") {
        check_plane_def(definition, &format!("{field}.definition"))?;
    }
    Ok(())
}

pub(crate) fn check_plane_def(value: &Value, field: &str) -> R<()> {
    let def = super::super::checks::check_record(value, field)?;
    check_optional(def, "mode", field, |value, field| {
        check_enum(value, field, &PLANE_MODES)
    })?;
    for key in [
        "plane", "plane2", "p1", "p2", "p3", "point", "line", "edge", "face",
    ] {
        check_optional(def, key, field, check_ref)?;
    }
    for key in ["offset", "angle", "rotation", "rotation_angle"] {
        check_optional(def, key, field, check_expr)?;
    }
    check_optional(def, "origin", field, check_ref_or_vec3)?;
    check_optional(def, "rotation_axis", field, check_rotation_axis)
}

fn check_ref_or_vec3(value: &Value, field: &str) -> R<()> {
    if value.is_array() {
        check_vec3(value, field)
    } else {
        check_ref(value, field)
    }
}

fn check_rotation_axis(value: &Value, field: &str) -> R<()> {
    if value.is_array() {
        check_vec3(value, field)
    } else {
        check_enum(value, field, &ROTATION_AXES)
    }
}

fn check_extrude(sub: &Map<String, Value>, field: &str) -> R<()> {
    check_optional(sub, "sketch", field, check_ref_or_ref_list)?;
    check_optional(sub, "distance", field, check_expr)?;
    check_optional(sub, "depth", field, check_expr)?;
    check_optional(sub, "taper", field, check_expr)?;
    check_optional(sub, "twist", field, check_expr)?;
    check_optional(sub, "direction", field, |value, field| {
        check_enum(value, field, &DIRECTIONS)
    })?;
    check_optional(sub, "termination", field, |value, field| {
        check_enum(
            value,
            field,
            &["blind", "up_to", "up_to_next", "through_all"],
        )
    })?;
    let stored_distance = sub.get("distance").or_else(|| sub.get("depth"));
    if sub.get("termination").and_then(Value::as_str) != Some("through_all")
        && stored_distance.is_none()
    {
        return fail(
            &format!("{field}.distance"),
            "is required unless termination is through_all",
        );
    }
    check_optional(sub, "up_to", field, check_ref)?;
    check_optional(sub, "up_to_offset", field, check_expr)?;
    check_optional(sub, "up_to_start", field, |value, field| {
        check_enum(value, field, &["sketch", "surface"])
    })?;
    check_optional(sub, "operation", field, |value, field| {
        check_enum(value, field, &OPERATIONS)
    })?;
    check_optional(sub, "merge_target", field, check_ref)
}

fn check_revolve(sub: &Map<String, Value>, field: &str) -> R<()> {
    check_optional(sub, "sketch", field, check_ref_or_ref_list)?;
    check_optional(sub, "angle", field, check_expr)?;
    check_optional(sub, "direction", field, |value, field| {
        check_enum(value, field, &DIRECTIONS)
    })?;
    check_optional(sub, "axis", field, check_ref)?;
    check_optional(sub, "operation", field, |value, field| {
        check_enum(value, field, &OPERATIONS)
    })?;
    check_optional(sub, "merge_target", field, check_ref)
}

fn check_sweep(sub: &Map<String, Value>, field: &str) -> R<()> {
    check_optional(sub, "sketch", field, check_ref_or_ref_list)?;
    check_optional(sub, "path", field, check_ref_or_ref_list)?;
    check_optional(sub, "transition", field, |value, field| {
        check_enum(value, field, &["mitre", "round"])
    })?;
    check_optional(sub, "multisection", field, check_boolean)?;
    check_optional(sub, "operation", field, |value, field| {
        check_enum(value, field, &OPERATIONS)
    })?;
    check_optional(sub, "merge_target", field, check_ref)
}

fn check_wrap(sub: &Map<String, Value>, field: &str) -> R<()> {
    check_optional(sub, "sketch", field, check_ref_or_ref_list)?;
    check_optional(sub, "target", field, check_ref)?;
    check_optional(sub, "height", field, check_positive_expr)?;
    check_optional(sub, "operation", field, |value, field| {
        check_enum(value, field, &OPERATIONS)
    })?;
    check_optional(sub, "merge_target", field, check_ref)
}

fn check_fillet(sub: &Map<String, Value>, field: &str) -> R<()> {
    check_optional(sub, "edges", field, check_ref_list)?;
    check_optional(sub, "radius", field, check_expr)
}

fn check_chamfer(sub: &Map<String, Value>, field: &str) -> R<()> {
    check_optional(sub, "edges", field, check_ref_list)?;
    check_optional(sub, "distance", field, check_expr)?;
    check_optional(sub, "kind", field, |value, field| {
        check_enum(
            value,
            field,
            &["distance", "angle_distance", "two_distance"],
        )
    })?;
    check_optional(sub, "angle", field, check_expr)?;
    check_optional(sub, "distance2", field, check_expr)?;
    check_optional(sub, "reverse", field, |value, field| {
        if value.is_boolean() {
            Ok(())
        } else {
            fail(field, format!("must be a boolean, got {}", js_json(value)))
        }
    })
}

fn check_shell(sub: &Map<String, Value>, field: &str) -> R<()> {
    check_optional(sub, "faces", field, check_ref_list)?;
    check_optional(sub, "thickness", field, check_positive_expr)?;
    check_optional(sub, "direction", field, |value, field| {
        check_enum(value, field, &["inward", "outward"])
    })?;
    check_optional(sub, "join", field, |value, field| {
        check_enum(value, field, &["sharp", "arc"])
    })?;
    check_optional(sub, "source_body", field, check_ref)
}

fn check_move_face(sub: &Map<String, Value>, field: &str) -> R<()> {
    check_optional(sub, "faces", field, check_ref_list)?;
    check_optional(sub, "distance", field, check_expr)
}

fn check_boolean_def(sub: &Map<String, Value>, field: &str) -> R<()> {
    check_optional(sub, "operation", field, |value, field| {
        check_enum(value, field, &["union", "subtract", "intersect"])
    })?;
    check_optional(sub, "target", field, check_ref)?;
    check_optional(sub, "tools", field, check_ref_list)?;
    check_optional(sub, "keep_tools", field, check_boolean)?;
    check_optional(sub, "clearance", field, check_expr)
}

fn check_delete_part(sub: &Map<String, Value>, field: &str) -> R<()> {
    check_optional(sub, "bodies", field, check_ref_list)
}

fn check_delete_face(sub: &Map<String, Value>, field: &str) -> R<()> {
    check_optional(sub, "faces", field, check_ref_list)
}

/// A thread is its two numbers and an optional name; any other key (the
/// retired `designation` included) is refused by name so an old document says
/// which field it carried.
fn check_thread(value: &Value, field: &str) -> R<()> {
    let thread = super::super::checks::check_record(value, field)?;
    for key in thread.keys() {
        if !matches!(key.as_str(), "nominal" | "pitch" | "name") {
            return fail(
                &format!("{field}.{key}"),
                format!(
                    "is not a thread field; a thread carries nominal, pitch and an optional name, got `{key}`"
                ),
            );
        }
    }
    let nominal = thread.get("nominal").unwrap_or(&Value::Null);
    let pitch = thread.get("pitch").unwrap_or(&Value::Null);
    super::super::checks::check_finite(nominal, &format!("{field}.nominal"))?;
    super::super::checks::check_finite(pitch, &format!("{field}.pitch"))?;
    let nominal_value = nominal.as_f64().unwrap_or_default();
    let pitch_value = pitch.as_f64().unwrap_or_default();
    if nominal_value <= 0.0 {
        return fail(&format!("{field}.nominal"), "must be positive");
    }
    if pitch_value <= 0.0 {
        return fail(&format!("{field}.pitch"), "must be positive");
    }
    if pitch_value >= nominal_value {
        return fail(
            &format!("{field}.pitch"),
            format!(
                "must be smaller than nominal {} mm, got {}",
                js_number(nominal_value),
                js_number(pitch_value)
            ),
        );
    }
    if let Some(name) = thread.get("name") {
        check_string(name, &format!("{field}.name"))?;
    }
    Ok(())
}

/// A knurl is a pattern, a positive pitch and an optional name; any other key
/// is refused by name.
fn check_knurl(value: &Value, field: &str) -> R<()> {
    let knurl = super::super::checks::check_record(value, field)?;
    for key in knurl.keys() {
        if !matches!(key.as_str(), "pattern" | "pitch" | "name") {
            return fail(
                &format!("{field}.{key}"),
                format!(
                    "is not a knurl field; a knurl carries pattern, pitch and an optional name, got `{key}`"
                ),
            );
        }
    }
    let pattern = knurl.get("pattern").unwrap_or(&Value::Null);
    check_enum(
        pattern,
        &format!("{field}.pattern"),
        &["straight", "diagonal_left", "diagonal_right", "diamond"],
    )?;
    let pitch = knurl.get("pitch").unwrap_or(&Value::Null);
    super::super::checks::check_finite(pitch, &format!("{field}.pitch"))?;
    let pitch_value = pitch.as_f64().unwrap_or_default();
    if pitch_value <= 0.0 {
        return fail(&format!("{field}.pitch"), "must be positive");
    }
    if let Some(name) = knurl.get("name") {
        check_string(name, &format!("{field}.name"))?;
    }
    Ok(())
}

fn check_surface_mark(sub: &Map<String, Value>, field: &str) -> R<()> {
    check_optional(sub, "faces", field, check_ref_list)?;
    check_optional(sub, "full_length", field, check_boolean)?;
    check_optional(sub, "length", field, check_positive_expr)?;
    check_optional(sub, "reverse", field, check_boolean)?;
    let Some(mark) = sub.get("mark") else {
        return fail(&format!("{field}.mark"), "is required");
    };
    let mark_field = format!("{field}.mark");
    let mark = super::super::checks::check_record(mark, &mark_field)?;
    match mark.get("type").and_then(Value::as_str) {
        Some("thread") => {
            let mut thread = Map::new();
            for (key, value) in mark {
                if key != "type" {
                    thread.insert(key.clone(), value.clone());
                }
            }
            check_thread(&Value::Object(thread), &mark_field)
        }
        Some("knurl") => {
            let mut knurl = Map::new();
            for (key, value) in mark {
                if key != "type" {
                    knurl.insert(key.clone(), value.clone());
                }
            }
            check_knurl(&Value::Object(knurl), &mark_field)
        }
        other => fail(
            &format!("{mark_field}.type"),
            format!(
                "must be \"thread\" or \"knurl\", got {}",
                js_string_value(other)
            ),
        ),
    }
}

fn js_string_value(value: Option<&str>) -> String {
    match value {
        Some(text) => serde_json::Value::String(text.to_string()).to_string(),
        None => "a missing value".to_string(),
    }
}

fn check_hole(sub: &Map<String, Value>, field: &str) -> R<()> {
    check_optional(sub, "sketch", field, check_ref_or_ref_list)?;
    check_optional(sub, "diameter", field, check_expr)?;
    check_optional(sub, "depth_mode", field, |value, field| {
        check_enum(value, field, &["blind", "through_all"])
    })?;
    if sub.get("depth_mode").and_then(Value::as_str) == Some("blind") && !sub.contains_key("depth")
    {
        return fail(&format!("{field}.depth"), "is required for a blind hole");
    }
    check_optional(sub, "depth", field, check_expr)?;
    check_optional(sub, "direction", field, |value, field| {
        check_enum(value, field, &["normal", "reverse"])
    })?;
    check_optional(sub, "target", field, check_ref)?;
    check_optional(sub, "style", field, |value, field| {
        check_enum(value, field, &["simple", "counterbore", "countersink"])
    })?;
    check_optional(sub, "cb_diameter", field, check_expr)?;
    check_optional(sub, "cb_depth", field, check_expr)?;
    check_optional(sub, "cs_angle", field, check_expr)?;
    check_optional(sub, "tip", field, |value, field| {
        check_enum(value, field, &["flat", "drill_point"])
    })?;
    check_optional(sub, "tip_angle", field, check_expr)?;
    check_optional(sub, "thread", field, check_thread)?;
    check_optional(sub, "thread_depth", field, check_expr)
}

fn check_transform(sub: &Map<String, Value>, field: &str) -> R<()> {
    check_optional(sub, "bodies", field, check_ref_list)?;
    check_optional(sub, "operation", field, |value, field| {
        check_enum(value, field, &["new", "replace"])
    })?;
    check_optional(sub, "kind", field, |value, field| {
        check_enum(
            value,
            field,
            &["manual", "target", "direction_distance", "directive_length"],
        )
    })?;
    check_optional(sub, "translation", field, check_vec3)?;
    for key in [
        "translation_from",
        "translation_to",
        "direction_query",
        "rotation_axis",
        "scale_center_from",
    ] {
        check_optional(sub, key, field, check_ref)?;
    }
    check_optional(sub, "rotation_angle", field, check_expr)?;
    if let Some(distance) = sub.get("distance") {
        check_expr(distance, &format!("{field}.distance"))?;
        if let Some(number) = distance.as_f64() {
            if number < 0.0 {
                return fail(
                    &format!("{field}.distance"),
                    format!("must be a non-negative number, got {}", js_number(number)),
                );
            }
        }
    }
    check_optional(sub, "invert", field, check_boolean)?;
    for key in [
        "rotation_euler",
        "rotation_axis_origin",
        "rotation_axis_direction",
        "scale_center",
    ] {
        check_optional(sub, key, field, check_vec3)?;
    }
    check_optional(sub, "scale", field, check_expr)
}

fn check_mirror(sub: &Map<String, Value>, field: &str) -> R<()> {
    check_optional(sub, "subject", field, |value, field| {
        check_enum(value, field, &["body", "feature"])
    })?;
    check_optional(sub, "body", field, check_ref)?;
    check_optional(sub, "source_features", field, check_ref_list)?;
    check_optional(sub, "target_body", field, check_ref)?;
    check_optional(sub, "plane", field, check_ref)?;
    check_optional(sub, "keep_original", field, check_boolean)?;
    check_optional(sub, "merge", field, check_boolean)
}

fn check_split(sub: &Map<String, Value>, field: &str) -> R<()> {
    check_optional(sub, "bodies", field, check_ref_list)?;
    check_optional(sub, "plane", field, check_ref)?;
    check_optional(sub, "keep", field, |value, field| {
        check_enum(value, field, &["above", "below", "both"])
    })
}

/// The shared pattern source fields. Only an instance pattern admits `cut`
/// beside Add and New; the other three keep the shared two-value list.
fn check_pattern_source(sub: &Map<String, Value>, field: &str, operations: &[&str]) -> R<()> {
    check_optional(sub, "subject", field, |value, field| {
        check_enum(value, field, &["body", "feature"])
    })?;
    check_optional(sub, "source_body", field, check_ref)?;
    check_optional(sub, "source_features", field, check_ref_list)?;
    check_optional(sub, "source_feature", field, check_ref)?;
    check_optional(sub, "target_body", field, check_ref)?;
    check_optional(sub, "operation", field, |value, field| {
        check_enum(value, field, operations)
    })
}

fn check_linear_pattern(sub: &Map<String, Value>, field: &str) -> R<()> {
    check_pattern_source(sub, field, &["add", "new"])?;
    if let Some(count) = sub.get("count") {
        check_count(count, &format!("{field}.count"))?;
    }
    if let Some(count) = sub.get("count_2") {
        check_count(count, &format!("{field}.count_2"))?;
    }
    check_count_grid_problem(sub, field)?;
    for key in ["pitch", "pitch_2"] {
        if let Some(value) = sub.get(key) {
            check_expr(value, &format!("{field}.{key}"))?;
        }
    }
    for key in ["direction", "direction_2"] {
        check_optional(sub, key, field, check_expr_vec3)?;
    }
    for key in ["direction_query", "direction_2_query"] {
        check_optional(sub, key, field, check_ref)?;
    }
    for key in ["direction_mode", "direction_2_mode"] {
        check_optional(sub, key, field, |value, field| {
            check_enum(
                value,
                field,
                &["direction_distance", "directive_length", "manual"],
            )
        })?;
    }
    for key in [
        "invert",
        "invert_2",
        "centered",
        "centered_2",
        "second_direction",
    ] {
        check_optional(sub, key, field, check_boolean)?;
    }
    check_skip(sub, field, true, "a circular pattern")
}

fn check_circular_pattern(sub: &Map<String, Value>, field: &str) -> R<()> {
    check_pattern_source(sub, field, &["add", "new"])?;
    if let Some(count) = sub.get("count") {
        check_count(count, &format!("{field}.count"))?;
    }
    if let Some(angle) = sub.get("angle") {
        check_expr(angle, &format!("{field}.angle"))?;
        if let Some(number) = angle.as_f64() {
            if number < 0.0 {
                return fail(
                    &format!("{field}.angle"),
                    format!(
                        "must be a non-negative number of degrees, got {}",
                        js_number(number)
                    ),
                );
            }
        }
    }
    check_optional(sub, "equal_spacing", field, check_boolean)?;
    for key in ["centered", "invert_axis"] {
        check_optional(sub, key, field, check_boolean)?;
    }
    for key in ["axis_origin", "axis_direction"] {
        check_optional(sub, key, field, check_vec3)?;
    }
    check_optional(sub, "axis", field, check_ref)?;
    check_skip(sub, field, false, "a circular pattern")
}

fn check_curve_pattern(sub: &Map<String, Value>, field: &str) -> R<()> {
    check_pattern_source(sub, field, &["add", "new"])?;
    check_optional(sub, "path", field, check_ref_or_ref_list)?;
    if let Some(count) = sub.get("count") {
        check_count(count, &format!("{field}.count"))?;
    }
    check_optional(sub, "spacing", field, |value, field| {
        check_enum(value, field, &["equal", "distance"])
    })?;
    if let Some(distance) = sub.get("distance") {
        check_expr(distance, &format!("{field}.distance"))?;
    }
    check_optional(sub, "reverse", field, check_boolean)?;
    check_optional(sub, "orientation", field, |value, field| {
        check_enum(value, field, &["tangent", "normal_to", "fixed"])
    })?;
    check_optional(sub, "normal_ref", field, check_ref)?;
    check_skip(sub, field, false, "a curve pattern")
}

fn check_derive_part(sub: &Map<String, Value>, field: &str) -> R<()> {
    match sub.get("source") {
        Some(source) => check_ref(source, &format!("{field}.source"))?,
        None => return fail(&format!("{field}.source"), "is required"),
    }
    // normalize_part_value strips a `new` (or absent) operation together with
    // any target_body; a leftover operation is a retired non-new one.
    if let Some(operation) = sub.get("operation") {
        let name = operation
            .as_str()
            .map(str::to_string)
            .unwrap_or_else(|| js_json(operation));
        return fail(
            &format!("{field}.operation"),
            format!(
                "derive is always 'new', got '{name}'; a derive only makes new bodies and never names a target part"
            ),
        );
    }
    // An absent or empty targets list was stripped by normalize_part_value;
    // a leftover non-empty list is a retired placement and is refused by name.
    if sub.contains_key("targets") {
        return fail(
            &format!("{field}.targets"),
            "derive no longer takes target locations; a derive makes one copy at the host origin, and Instance Pattern places copies at points or a sketch",
        );
    }
    Ok(())
}

fn check_instance_pattern(sub: &Map<String, Value>, field: &str) -> R<()> {
    check_pattern_source(sub, field, &["add", "new", "cut"])?;
    check_optional(sub, "sketch", field, check_ref)?;
    check_optional(sub, "targets", field, check_ref_list)?;
    check_optional(sub, "reference", field, check_ref)?;
    check_optional(sub, "orientation", field, |value, field| {
        check_enum(value, field, &["normal", "fixed"])
    })?;
    check_optional(sub, "reverse_normal", field, check_boolean)?;
    check_optional(sub, "delete_original", field, check_boolean)?;
    // A cut subtracts from a target part, so the body subject's cut names one.
    if sub.get("subject").and_then(Value::as_str) != Some("feature")
        && sub.get("operation").and_then(Value::as_str) == Some("cut")
        && sub
            .get("target_body")
            .and_then(Value::as_str)
            .is_none_or(|ref_| ref_.trim().is_empty())
    {
        return fail(
            &format!("{field}.target_body"),
            "is required when operation is cut; pick the target part",
        );
    }
    check_skip(sub, field, false, "an instance pattern")
}

fn check_count_grid_problem(sub: &Map<String, Value>, field: &str) -> R<()> {
    if sub.get("second_direction") != Some(&Value::Bool(true)) {
        return Ok(());
    }
    let x = sub.get("count").and_then(Value::as_f64);
    let y = sub.get("count_2").and_then(Value::as_f64);
    if let Some(problem) = array_cells_problem(x, y) {
        return fail(&format!("{field}.count"), problem);
    }
    Ok(())
}

fn check_skip(sub: &Map<String, Value>, field: &str, allow_cells: bool, feature: &str) -> R<()> {
    let Some(skip) = sub.get("skip") else {
        return Ok(());
    };
    let skip_field = format!("{field}.skip");
    let Value::Array(entries) = skip else {
        return fail(
            &skip_field,
            format!(
                "must be a list of instance numbers, got {}",
                super::super::checks::kind_of(skip)
            ),
        );
    };
    if entries.len() > MAX_ARRAY_COUNT {
        return fail(
            &skip_field,
            format!(
                "must hold at most {MAX_ARRAY_COUNT} entries, got {}",
                entries.len()
            ),
        );
    }
    if let Some(problem) = skip_problem(skip) {
        return fail(&skip_field, problem);
    }
    if !allow_cells && entries.iter().any(Value::is_array) {
        return fail(
            &skip_field,
            format!("must be whole instance numbers; {feature} has no grid cells"),
        );
    }
    Ok(())
}

fn check_variable(sub: &Map<String, Value>, field: &str) -> R<()> {
    check_optional(sub, "expression", field, check_expr)?;
    check_optional(sub, "value", field, check_finite)?;
    check_optional(sub, "unit", field, check_string)
}

fn check_helix(sub: &Map<String, Value>, field: &str) -> R<()> {
    check_optional(sub, "reference", field, check_ref)?;
    check_optional(sub, "radius_mode", field, |value, field| {
        check_enum(value, field, &["derived", "entered"])
    })?;
    check_optional(sub, "mode", field, |value, field| {
        check_enum(
            value,
            field,
            &[
                "pitch_turns",
                "pitch_height",
                "turns_height",
                "angle_turns",
                "angle_height",
            ],
        )
    })?;
    check_optional(sub, "hand", field, |value, field| {
        check_enum(value, field, &["right", "left"])
    })?;
    check_optional(sub, "direction", field, |value, field| {
        check_enum(value, field, &["normal", "reverse"])
    })?;
    check_optional(sub, "height_from_reference", field, check_boolean)?;
    for key in [
        "radius",
        "pitch",
        "turns",
        "height",
        "helix_angle",
        "offset",
        "start_angle",
    ] {
        check_optional(sub, key, field, check_expr)?;
    }
    if let Some(angle) = sub.get("helix_angle").and_then(Value::as_f64) {
        if angle <= 0.0 || angle >= 90.0 {
            return fail(
                &format!("{field}.helix_angle"),
                format!("must be between 0 and 90 degrees, got {}", js_number(angle)),
            );
        }
    }
    Ok(())
}

fn check_import_step(sub: &Map<String, Value>, field: &str) -> R<()> {
    check_optional(sub, "file_id", field, check_string)?;
    check_optional(sub, "file_data", field, check_string)?;
    check_optional(sub, "scale", field, check_expr)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn an_instance_pattern_accepts_cut_only_with_a_non_empty_target() {
        let sub = json!({ "subject": "body", "operation": "cut", "target_body": "@body_ex1" });
        check_instance_pattern(sub.as_object().unwrap(), "instance_pattern")
            .expect("a cut with a target part is accepted");
        for missing in [
            json!({ "subject": "body", "operation": "cut" }),
            json!({ "subject": "body", "operation": "cut", "target_body": "" }),
            json!({ "subject": "body", "operation": "cut", "target_body": "   " }),
        ] {
            let refused = check_instance_pattern(missing.as_object().unwrap(), "instance_pattern")
                .expect_err("a cut without a target part is refused");
            assert!(refused.field.ends_with("target_body"), "{}", refused.field);
            assert!(
                refused.message.contains("target part"),
                "{}",
                refused.message
            );
        }
    }

    #[test]
    fn the_other_pattern_kinds_refuse_cut_by_name() {
        let sub = json!({ "subject": "body", "operation": "cut" });
        for (name, check) in [
            ("linear", check_linear_pattern as DefCheck),
            ("circular", check_circular_pattern),
            ("curve", check_curve_pattern),
        ] {
            let refused = check(sub.as_object().unwrap(), name)
                .expect_err("only an instance pattern admits operation cut");
            assert!(refused.field.ends_with("operation"), "{}", refused.field);
            assert!(refused.message.contains("cut"), "{}", refused.message);
        }
    }

    #[test]
    fn an_instance_pattern_accepts_delete_original_only_as_a_boolean() {
        let sub = json!({ "subject": "body", "operation": "new", "delete_original": true });
        check_instance_pattern(sub.as_object().unwrap(), "instance_pattern")
            .expect("a boolean delete_original is accepted");
        let bad = json!({ "delete_original": "yes" });
        let refused = check_instance_pattern(bad.as_object().unwrap(), "instance_pattern")
            .expect_err("a non-boolean delete_original is refused");
        assert!(
            refused.field.ends_with("delete_original"),
            "{}",
            refused.field
        );
        assert!(refused.message.contains("boolean"), "{}", refused.message);
    }

    #[test]
    fn a_mid_plane_definition_carries_two_plane_refs() {
        let definition = json!({
            "mode": "mid_plane",
            "plane": "@builtin_plane_front",
            "plane2": "?15,4,9;@cls_yp:flatface",
            "rotation": 45,
        });
        check_plane_def(&definition, "definition").expect("mid_plane is a plane mode");
    }

    #[test]
    fn an_unknown_plane_mode_is_still_refused_by_name() {
        let refused = check_plane_def(&json!({ "mode": "midplane" }), "definition")
            .expect_err("a misspelled mode is refused");
        assert!(refused.message.contains("midplane"), "{}", refused.message);
        assert!(refused.message.contains("mid_plane"), "{}", refused.message);
    }

    #[test]
    fn plane2_must_be_a_reference_string() {
        let refused = check_plane_def(
            &json!({
                "mode": "mid_plane",
                "plane": "@builtin_plane_front",
                "plane2": 2,
            }),
            "definition",
        )
        .expect_err("plane2 must be a reference");
        assert!(
            refused.message.contains("reference string"),
            "{}",
            refused.message
        );
    }

    #[test]
    fn a_transform_accepts_its_translation_kind_and_fields() {
        let sub = json!({
            "bodies": ["@b1"],
            "kind": "direction_distance",
            "direction_query": "?4;@b1:straightedge",
            "distance": "w/2",
            "invert": true,
            "translation_from": "@builtin_origin",
            "translation_to": "@sk1/p1/xy",
        });
        let map = sub.as_object().expect("the payload is an object");
        check_transform(map, "features[0].transform").expect("the fields are valid");
    }

    #[test]
    fn an_unknown_transform_translation_kind_is_refused_by_name() {
        let sub = json!({ "bodies": ["@b1"], "kind": "sideways" });
        let map = sub.as_object().expect("the payload is an object");
        let refused = check_transform(map, "features[0].transform")
            .expect_err("a misspelled kind is refused");
        assert!(refused.message.contains("sideways"), "{}", refused.message);
        assert!(
            refused.message.contains("direction_distance"),
            "{}",
            refused.message
        );
    }

    #[test]
    fn a_negative_transform_distance_is_refused_by_field() {
        let sub = json!({
            "bodies": ["@b1"], "kind": "direction_distance",
            "direction_query": "?1", "distance": -2,
        });
        let map = sub.as_object().expect("the payload is an object");
        let refused = check_transform(map, "features[0].transform")
            .expect_err("a negative literal distance is refused");
        assert_eq!(refused.field, "features[0].transform.distance");
        assert!(refused.message.contains("-2"), "{}", refused.message);
        // An expression string is left for the solve to evaluate.
        let expression = json!({
            "bodies": ["@b1"], "kind": "direction_distance",
            "direction_query": "?1", "distance": "span - 2",
        });
        check_transform(
            expression.as_object().expect("the payload is an object"),
            "features[0].transform",
        )
        .expect("an expression distance is valid");
    }
}
