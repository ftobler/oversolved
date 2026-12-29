//! The user-facing label of one part mutation, a port of
//! `utils/core/describeMutation.ts`.
//!
//! The label is read from the serialised payload rather than a second match on
//! every variant's fields: the serde spelling is the journal's spelling, so the
//! undo tooltip and the recorded mutation can never disagree about a field.
//! `utils/core/mutationDescriptions.ts` stays the source the UI renders; a
//! runtime parity test pins the two tables to each other over the example
//! registry.

use serde_json::{Map, Value};

/// Render one JSON value the way a JavaScript template literal would.
fn js(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) => "null".to_string(),
        Some(Value::Bool(value)) => value.to_string(),
        Some(Value::Number(number)) => {
            if let Some(value) = number.as_i64() {
                value.to_string()
            } else if let Some(value) = number.as_u64() {
                value.to_string()
            } else {
                let value = number.as_f64().unwrap_or(0.0);
                // A JSON float that landed on a whole number reads like the
                // integer JavaScript prints, because the reducer's f64
                // serialisation is not the string the TS label saw.
                if value.fract() == 0.0 && value.abs() < 1e15 {
                    format!("{}", value as i64)
                } else {
                    value.to_string()
                }
            }
        }
        Some(Value::String(text)) => text.clone(),
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| js(Some(item)))
            .collect::<Vec<_>>()
            .join(","),
        Some(Value::Object(_)) => "[object Object]".to_string(),
    }
}

fn text<'a>(payload: &'a Map<String, Value>, key: &str) -> &'a str {
    payload.get(key).and_then(Value::as_str).unwrap_or("")
}

fn number(payload: &Map<String, Value>, key: &str) -> String {
    js(payload.get(key))
}

fn flag(payload: &Map<String, Value>, key: &str) -> bool {
    payload.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn count(payload: &Map<String, Value>, key: &str) -> usize {
    payload
        .get(key)
        .and_then(Value::as_array)
        .map(Vec::len)
        .unwrap_or(0)
}

/// The surface word in a set_part_finish label: `smooth`, `textured`, or
/// `FDM, Z up`.
fn finish_phrase(value: Option<&Value>) -> String {
    let Some(value) = value else {
        return "smooth".to_string();
    };
    if value.is_null() {
        return "smooth".to_string();
    }
    match value.get("kind").and_then(Value::as_str) {
        Some("textured") => "textured".to_string(),
        Some("fdm") => {
            let up = value
                .get("up")
                .and_then(Value::as_str)
                .unwrap_or("z")
                .to_ascii_uppercase();
            format!("FDM, {up} up")
        }
        _ => "smooth".to_string(),
    }
}

/// The add commands whose label is `add <word> <label or id>`.
fn is_add(kind: &str) -> bool {
    matches!(
        kind,
        "add_extrude"
            | "add_revolve"
            | "add_wrap"
            | "add_sweep"
            | "add_fillet"
            | "add_chamfer"
            | "add_shell"
            | "add_move_face"
            | "add_delete_face"
            | "add_boolean"
            | "add_linear_pattern"
            | "add_circular_pattern"
            | "add_curve_pattern"
            | "add_instance_pattern"
            | "add_derive_part"
            | "add_pattern"
            | "add_delete_body"
            | "add_hole"
            | "add_surface_mark"
            | "add_transform"
            | "add_mirror"
            | "add_split"
            | "add_variable"
            | "add_helix"
            | "add_sheet_metal_start"
            | "add_sheet_edge_flange"
            | "add_sheet_bend"
            | "add_sheet_metal_end"
    )
}

/// The feature word an add or setter label prints.
fn feature_word(kind: &str) -> &'static str {
    match kind {
        "add_extrude" | "set_extrude_field" => "extrude",
        "add_revolve" | "set_revolve_field" => "revolve",
        "add_wrap" | "set_wrap_field" => "wrap",
        "add_sweep" | "set_sweep_field" => "sweep",
        "add_fillet" | "set_fillet_field" => "fillet",
        "add_chamfer" | "set_chamfer_field" => "chamfer",
        "add_shell" | "set_shell_field" => "shell",
        "add_move_face" | "set_move_face_field" => "move face",
        "add_delete_face" | "set_delete_face_field" => "delete face",
        "add_boolean" | "set_boolean_field" => "boolean",
        "add_linear_pattern" | "set_linear_pattern_field" => "linear pattern",
        "add_circular_pattern" | "set_circular_pattern_field" => "circular pattern",
        "add_curve_pattern" | "set_curve_pattern_field" => "curve pattern",
        "add_instance_pattern" | "set_instance_pattern_field" => "instance pattern",
        "add_derive_part" | "set_derive_part_field" => "derive part",
        "add_pattern" => "deprecated pattern",
        "add_delete_body" => "delete part",
        "add_hole" | "set_hole_field" => "hole",
        "add_surface_mark" | "set_surface_mark_field" => "surface mark",
        "add_transform" | "set_transform_field" => "transform",
        "add_mirror" | "set_mirror_field" => "mirror",
        "add_split" | "set_split_field" => "split",
        "add_variable" | "set_variable_field" => "expression",
        "add_helix" | "set_helix_field" => "helix",
        "add_sheet_metal_start" | "set_sheet_metal_start_field" => "sheet metal start",
        "add_sheet_edge_flange" | "set_sheet_edge_flange_field" => "edge flange",
        "add_sheet_bend" | "set_sheet_bend_field" => "sheet bend",
        "add_sheet_metal_end" | "set_sheet_metal_end_field" => "sheet metal end",
        _ => "",
    }
}

/// The label of one serialised part mutation, by its `type` tag.
pub(crate) fn describe(payload: &Map<String, Value>) -> String {
    let kind = text(payload, "type");
    let feature = text(payload, "featureId");
    let entity = text(payload, "entityId");
    match kind {
        "move_vertex" => format!(
            "move vertex {} on {} in {}",
            text(payload, "vertexKey"),
            entity,
            feature
        ),
        "move_vertex_with_constraint" => format!(
            "snap vertex {} on {} with {} constraint",
            text(payload, "vertexKey"),
            entity,
            text(payload, "constraintKind")
        ),
        "move_entity" => format!("move {entity} in {feature}"),
        "move_sketch_group" => {
            format!("move {} element(s) in {feature}", count(payload, "members"))
        }
        "resize_circle" => format!("resize {entity} in {feature}"),
        "add_constraint" => format!("add {} constraint in {feature}", text(payload, "kind")),
        "set_constraint_value" => {
            format!("set {} value in {feature}", text(payload, "constraintId"))
        }
        "set_constraint_pos" => format!("set {} pos in {feature}", text(payload, "constraintId")),
        "set_constraint_sign" => {
            format!("flip {} side in {feature}", text(payload, "constraintId"))
        }
        "set_constraint_driven" => format!(
            "set {} {} in {feature}",
            text(payload, "constraintId"),
            if flag(payload, "driven") {
                "driven"
            } else {
                "driving"
            }
        ),
        "set_constraint_name" => {
            format!("set {} name in {feature}", text(payload, "constraintId"))
        }
        "delete" => format!("delete {} element(s)", count(payload, "targets")),
        "freeze_projection" => {
            format!("freeze projection {} in {feature}", text(payload, "target"))
        }
        "add_entity" => format!("add {} in {feature}", text(payload, "kind")),
        "import_dxf" => match payload.get("layers").and_then(Value::as_array) {
            Some(layers) => format!(
                "import DXF (layers {}) into {feature}",
                layers
                    .iter()
                    .map(|layer| js(Some(layer)))
                    .collect::<Vec<_>>()
                    .join(", ")
            ),
            None => format!("import DXF into {feature}"),
        },
        "add_text" => format!(
            "add text {} in {feature}",
            serde_json::to_string(payload.get("text").unwrap_or(&Value::Null))
                .unwrap_or_else(|_| "\"\"".to_string())
        ),
        "add_entity_with_constraint" => format!(
            "add {} with {} constraint in {feature}",
            text(payload, "kind"),
            text(payload, "constraintKind")
        ),
        "add_projected_entity" => format!(
            "add {} from {} in {feature}",
            text(payload, "kind"),
            text(payload, "source")
        ),
        "add_rect" => format!("add rect in {feature}"),
        "add_center_rect" => format!("add center rect in {feature}"),
        "add_ngon" => format!("add {}-gon in {feature}", number(payload, "sides")),
        "add_three_point_arc" => format!("add three-point arc in {feature}"),
        "apply_offset" => format!(
            "offset {} entity(ies) by {} in {feature}",
            count(payload, "sourceIds"),
            number(payload, "distance")
        ),
        "mirror_entities" => format!(
            "mirror {} entity(ies) about {} in {feature}",
            count(payload, "sourceIds"),
            text(payload, "line")
        ),
        "fillet_corners" => format!(
            "fillet {} corner(s) at radius {} in {feature}",
            count(payload, "corners"),
            number(payload, "radius")
        ),
        "split_entity" => format!(
            "split {entity} at {} point(s) in {feature}",
            count(payload, "at")
        ),
        "trim_entity" => {
            if payload.get("from").is_none_or(Value::is_null)
                && payload.get("to").is_none_or(Value::is_null)
            {
                format!("trim {entity} away whole in {feature}")
            } else {
                format!("trim a piece off {entity} in {feature}")
            }
        }
        "extend_entity" => format!(
            "extend the {} of {entity} to {} in {feature}",
            text(payload, "end"),
            text(payload, "by")
        ),
        "pattern_entities" => format!(
            "{} pattern of {} entity(ies) in {feature}",
            text(payload, "mode"),
            count(payload, "sourceIds")
        ),
        "paste_sketch_entities" => format!(
            "paste {} entities in {feature}",
            payload
                .get("clip")
                .and_then(|clip| clip.get("entities"))
                .and_then(Value::as_array)
                .map(Vec::len)
                .unwrap_or(0)
        ),
        "toggle_construction" => format!(
            "toggle construction on {} element(s)",
            count(payload, "targets")
        ),
        "set_feature_plane" => format!("set plane of {feature} to {}", text(payload, "plane")),
        "add_sketch" | "add_plane" => {
            let label = text(payload, "label");
            format!("add {}", if label.is_empty() { feature } else { label })
        }
        "delete_feature" => format!("delete feature {feature}"),
        "set_feature_visibility" => format!(
            "{} {feature}",
            if flag(payload, "visible") {
                "show"
            } else {
                "hide"
            }
        ),
        "set_plane_definition_field" => format!("edit plane {feature}: {}", text(payload, "field")),
        "rename_feature" => format!("rename {feature} to {}", text(payload, "label")),
        "toggle_sketch_plane_visibility" => "toggle sketch/plane visibility".to_string(),
        "toggle_plane_visibility" => "toggle plane visibility".to_string(),
        "add_import_step" => {
            let label = payload
                .get("label")
                .and_then(Value::as_str)
                .unwrap_or(feature);
            format!("import STEP {label}")
        }
        "set_sheet_view" => format!("set sheet view to {}", text(payload, "view")),
        "add_extrude_profile" => format!("add extrude profile {}", text(payload, "sketchQuery")),
        "remove_extrude_profile" => {
            format!(
                "remove extrude profile at index {}",
                number(payload, "index")
            )
        }
        "add_hole_location" => format!("add hole location {}", text(payload, "locationQuery")),
        "remove_hole_location" => {
            format!("remove hole location at index {}", number(payload, "index"))
        }
        "add_surface_mark_face" => {
            format!("add surface mark face {}", text(payload, "faceQuery"))
        }
        "remove_surface_mark_face" => {
            format!(
                "remove surface mark face at index {}",
                number(payload, "index")
            )
        }
        "add_revolve_profile" => format!("add revolve profile {}", text(payload, "sketchQuery")),
        "remove_revolve_profile" => {
            format!(
                "remove revolve profile at index {}",
                number(payload, "index")
            )
        }
        "add_sweep_profile" => format!("add sweep profile {}", text(payload, "sketchQuery")),
        "remove_sweep_profile" => {
            format!("remove sweep profile at index {}", number(payload, "index"))
        }
        "add_sweep_path" => format!("add sweep path {}", text(payload, "pathQuery")),
        "remove_sweep_path" => {
            format!("remove sweep path at index {}", number(payload, "index"))
        }
        "add_fillet_edge" => format!("add fillet edge {}", text(payload, "edgeQuery")),
        "remove_fillet_edge" => {
            format!("remove fillet edge at index {}", number(payload, "index"))
        }
        "add_chamfer_edge" => format!("add chamfer edge {}", text(payload, "edgeQuery")),
        "remove_chamfer_edge" => {
            format!("remove chamfer edge at index {}", number(payload, "index"))
        }
        "add_shell_face" => format!("add shell face {}", text(payload, "faceQuery")),
        "remove_shell_face" => {
            format!("remove shell face at index {}", number(payload, "index"))
        }
        "add_move_face_ref" => format!("add move face ref {}", text(payload, "faceQuery")),
        "remove_move_face_ref" => {
            format!("remove move face ref at index {}", number(payload, "index"))
        }
        "add_delete_face_ref" => format!("add delete face ref {}", text(payload, "faceQuery")),
        "remove_delete_face_ref" => {
            format!(
                "remove delete face ref at index {}",
                number(payload, "index")
            )
        }
        "add_boolean_tool" => format!("add boolean tool {}", text(payload, "tool")),
        "remove_boolean_tool" => format!("remove boolean tool {}", text(payload, "tool")),
        "add_curve_pattern_path" => {
            format!("add curve pattern path {}", text(payload, "pathQuery"))
        }
        "remove_curve_pattern_path" => {
            format!(
                "remove curve pattern path at index {}",
                number(payload, "index")
            )
        }
        "add_instance_pattern_target" => format!(
            "add instance pattern target {}",
            text(payload, "targetQuery")
        ),
        "remove_instance_pattern_target" => format!(
            "remove instance pattern target at index {}",
            number(payload, "index")
        ),
        "add_derive_part_target" => {
            format!("add derive target {}", text(payload, "targetQuery"))
        }
        "remove_derive_part_target" => {
            format!("remove derive target at index {}", number(payload, "index"))
        }
        "set_derive_source" => format!("relink {feature} to {}", text(payload, "source")),
        "add_pattern_source" => format!("add pattern source {}", text(payload, "sourceFeature")),
        "remove_pattern_source" => {
            format!(
                "remove pattern source at index {}",
                number(payload, "index")
            )
        }
        "add_delete_body_ref" => format!("add delete part ref {}", text(payload, "bodyQuery")),
        "remove_delete_body_ref" => {
            format!(
                "remove delete part ref at index {}",
                number(payload, "index")
            )
        }
        "add_transform_body" => format!("add transform part {}", text(payload, "bodyQuery")),
        "remove_transform_body" => {
            format!(
                "remove transform part at index {}",
                number(payload, "index")
            )
        }
        "add_mirror_source" => format!("add mirror source {}", text(payload, "sourceFeature")),
        "remove_mirror_source" => {
            format!("remove mirror source at index {}", number(payload, "index"))
        }
        "add_split_body" => format!("add split part {}", text(payload, "bodyQuery")),
        "remove_split_body" => {
            format!("remove split part at index {}", number(payload, "index"))
        }
        "add_sheet_edge_flange_edge" => {
            format!("add edge flange edge {}", text(payload, "edgeQuery"))
        }
        "remove_sheet_edge_flange_edge" => format!(
            "remove edge flange edge at index {}",
            number(payload, "index")
        ),
        "rename_part" => format!(
            "rename {} to {}",
            text(payload, "bodyId"),
            text(payload, "name")
        ),
        "set_part_color" => format!(
            "set {} color to {}",
            text(payload, "bodyId"),
            text(payload, "color")
        ),
        "set_part_transparency" => format!(
            "set {} transparency to {}",
            text(payload, "bodyId"),
            number(payload, "transparency")
        ),
        "set_part_metalness" => format!(
            "set {} metalness to {}",
            text(payload, "bodyId"),
            number(payload, "metalness")
        ),
        "set_part_roughness" => format!(
            "set {} roughness to {}",
            text(payload, "bodyId"),
            number(payload, "roughness")
        ),
        "set_part_transmission" => format!(
            "set {} transmission to {}",
            text(payload, "bodyId"),
            number(payload, "transmission")
        ),
        "set_part_finish" => format!(
            "set {} surface to {}",
            text(payload, "bodyId"),
            finish_phrase(payload.get("finish"))
        ),
        "reorder_features" => {
            if let Some(before) = payload.get("before").and_then(Value::as_str) {
                format!("reorder {feature} before {before}")
            } else if let Some(after) = payload.get("after").and_then(Value::as_str) {
                format!("reorder {feature} after {after}")
            } else {
                format!("reorder {feature} to index {}", number(payload, "toIndex"))
            }
        }
        "set_body_visibility" => format!(
            "{} part {}",
            if flag(payload, "visible") {
                "show"
            } else {
                "hide"
            },
            text(payload, "bodyId")
        ),
        "reorder_pick_field" => {
            format!("reorder pick field {} in {feature}", text(payload, "field"))
        }
        "clear_pick_field" => format!("clear pick field {} in {feature}", text(payload, "field")),
        "set_feature_suppression" => format!(
            "{} {feature}",
            if flag(payload, "suppressed") {
                "suppress"
            } else {
                "unsuppress"
            }
        ),
        "remove_dangling_content" => {
            "remove dangling projections / duplicates / superfluous constraints".to_string()
        }
        "set_rollback" => match payload.get("position") {
            None | Some(Value::Null) => "move rollback to end".to_string(),
            Some(value) => format!("move rollback to {}", js(Some(value))),
        },
        "set_length_unit" => format!("set length unit to {}", text(payload, "unit")),
        "set_view_option" => format!("set view {}", text(payload, "key")),
        "edit_session" => {
            if feature.is_empty() {
                "edit feature".to_string()
            } else {
                format!("edit {feature}")
            }
        }
        "preview_commit" => match payload.get("description").and_then(Value::as_str) {
            Some(description) => description.to_string(),
            None => "apply preview".to_string(),
        },
        "insert_fit_point" => format!("insert fit point {} on {entity}", number(payload, "index")),
        "set_fit_spline_handle" => {
            if payload
                .get("handle")
                .is_some_and(|handle| !handle.is_null())
            {
                format!("set {} handle on {entity}", text(payload, "end"))
            } else {
                format!("remove {} handle on {entity}", text(payload, "end"))
            }
        }
        other if is_add(other) => {
            let label = payload
                .get("label")
                .and_then(Value::as_str)
                .unwrap_or(feature);
            format!("add {} {label}", feature_word(other))
        }
        other if other.starts_with("set_") && other.ends_with("_field") => format!(
            "set {} {} to {}",
            feature_word(other),
            text(payload, "field"),
            js(payload.get("value"))
        ),
        _ => "unknown mutation".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_finish_label_names_the_kind_and_smooth_finish() {
        let label = |finish: Value| {
            let payload = json!({
                "type": "set_part_finish",
                "bodyId": "Part 1",
                "finish": finish
            });
            describe(payload.as_object().expect("the payload is an object"))
        };
        assert_eq!(
            label(json!({ "kind": "fdm", "up": "z" })),
            "set Part 1 surface to FDM, Z up"
        );
        assert_eq!(
            label(json!({ "kind": "textured" })),
            "set Part 1 surface to textured"
        );
        assert_eq!(label(Value::Null), "set Part 1 surface to smooth");
    }
}
