//! The part mutation catalog: one runnable example per `PartMutation` variant.
//!
//! The catalog is generated from the same `schemars` schema the drive reads:
//! each row's description is the variant's Rust doc comment and its schema is
//! the variant's payload, so the served contract cannot drift from the reducer.
//! The examples run in order on one base document, which is why a later example
//! may name a feature an earlier one created; `types.rs` writes the file and
//! `the_catalog_covers_every_variant_and_every_example_executes` runs the whole
//! list through a real `Session<PartDocument, PartMutation>`.
//!
//! A feature definition the example names is a document-level row: the
//! reducers edit the authored document and the kernel solves later, so a query
//! string or a body id is stored exactly as the drive stores it.

use serde_json::{json, Value};

/// The base document every example runs on. It is deliberately rich: each
/// feature the mutation vocabulary can edit exists once, so an example reads as
/// the one field it writes instead of a build-up of unrelated setup.
pub fn base_doc() -> Value {
    serde_json::from_str(BASE_DOC).expect("the catalog base document is valid JSON")
}

const BASE_DOC: &str = r#"{
  "version": 10,
  "kind": "part",
  "length_unit": "mm",
  "features": [
    {"id": "pl1", "kind": "plane", "label": "Offset plane", "definition": {"mode": "offset", "plane": "@builtin_plane_top", "offset": 10}},
    {"id": "sk1", "kind": "sketch", "label": "Plate", "plane": "@builtin_plane_front",
     "entities": [
       {"id": "bottom", "kind": "line"}, {"id": "right", "kind": "line"},
       {"id": "top", "kind": "line"}, {"id": "left", "kind": "line"}
     ],
     "initial": {
       "bottom": [0, 0, 40, 0], "right": [40, 0, 40, 30],
       "top": [40, 30, 0, 30], "left": [0, 30, 0, 0]
     },
     "constraints": [
       {"id": "c1", "kind": "coincident", "a": {"entity": "bottom", "point": "end"}, "b": {"entity": "right", "point": "start"}},
       {"id": "c2", "kind": "coincident", "a": {"entity": "right", "point": "end"}, "b": {"entity": "top", "point": "start"}},
       {"id": "c3", "kind": "coincident", "a": {"entity": "top", "point": "end"}, "b": {"entity": "left", "point": "start"}},
       {"id": "c4", "kind": "coincident", "a": {"entity": "left", "point": "end"}, "b": {"entity": "bottom", "point": "start"}},
       {"id": "c5", "kind": "horizontal", "target": {"entity": "bottom"}},
       {"id": "c6", "kind": "horizontal", "target": {"entity": "top"}},
       {"id": "c7", "kind": "vertical", "target": {"entity": "right"}},
       {"id": "c8", "kind": "vertical", "target": {"entity": "left"}},
       {"id": "c9", "kind": "length", "target": {"entity": "bottom"}, "value": 40},
       {"id": "c10", "kind": "length", "target": {"entity": "left"}, "value": 30},
       {"id": "c11", "kind": "point_distance_x", "a": {"entity": "bottom", "point": "start"}, "b": "@builtin_origin", "value": 0, "sign": -1},
       {"id": "c12", "kind": "point_distance_y", "a": {"entity": "bottom", "point": "start"}, "b": "@builtin_origin", "value": 0, "sign": -1}
     ]},
    {"id": "sk2", "kind": "sketch", "label": "Bore", "plane": "@builtin_plane_front",
     "entities": [{"id": "circle1", "kind": "circle"}],
     "initial": {"circle1": [20, 15, 5]},
     "constraints": [
       {"id": "c1", "kind": "radius", "target": {"entity": "circle1"}, "value": 5},
       {"id": "c2", "kind": "point_distance_x", "a": {"entity": "circle1", "point": "center"}, "b": "@builtin_origin", "value": 20, "sign": 1},
       {"id": "c3", "kind": "point_distance_y", "a": {"entity": "circle1", "point": "center"}, "b": "@builtin_origin", "value": 15, "sign": 1}
     ]},
    {"id": "sk3", "kind": "sketch", "label": "Detail", "plane": "@builtin_plane_front",
     "entities": [
       {"id": "line1", "kind": "line"}, {"id": "line2", "kind": "line"},
       {"id": "extra1", "kind": "line"}, {"id": "mirrorLine", "kind": "line"},
       {"id": "spline1", "kind": "fit_spline"}, {"id": "proj1", "kind": "line"}
     ],
     "initial": {
       "line1": [0, 0, 10, 0], "line2": [0, 5, 10, 5],
       "extra1": [0, 8, 5, 8], "mirrorLine": [0, -5, 20, -5],
       "spline1": [0, 10, 5, 14, 10, 10], "proj1": [0, 30, 10, 30]
     },
     "constraints": [
       {"id": "pc1", "kind": "projection", "target": "$proj1", "source": "$sk2"}
     ]},
    {"id": "ex1", "kind": "extrude", "extrude": {"sketch": "$sk1", "distance": 10, "direction": "normal", "operation": "new"}},
    {"id": "ex2", "kind": "extrude", "extrude": {"sketch": "$sk2", "distance": 8, "direction": "normal", "operation": "new"}},
    {"id": "rv1", "kind": "revolve", "revolve": {"sketch": "$sk2", "angle": 360, "axis": "@builtin_axis_y", "direction": "normal", "operation": "new"}},
    {"id": "wr1", "kind": "wrap", "wrap": {"sketch": "$sk2", "height": 3, "operation": "new"}},
    {"id": "sw1", "kind": "sweep", "sweep": {"sketch": "$sk1", "path": "$sk3", "transition": "mitre", "operation": "new"}},
    {"id": "fi1", "kind": "fillet", "fillet": {"edges": ["?e1", "?e2"], "radius": 2}},
    {"id": "ch1", "kind": "chamfer", "chamfer": {"edges": ["?e1"], "distance": 1, "kind": "distance", "angle": 45}},
    {"id": "sh1", "kind": "shell", "shell": {"faces": ["?f1"], "thickness": 1, "direction": "inward"}},
    {"id": "mf1", "kind": "move_face", "move_face": {"faces": ["?f1"], "distance": 2}},
    {"id": "df1", "kind": "delete_face", "delete_face": {"faces": ["?f1"]}},
    {"id": "bo1", "kind": "boolean", "boolean": {"operation": "union", "target": "body_ex1", "tools": ["body_ex2"]}},
    {"id": "lp1", "kind": "linear_pattern", "linear_pattern": {"subject": "body", "source_body": "body_ex1", "count": 2, "pitch": 20, "direction": [1, 0, 0]}},
    {"id": "cp1", "kind": "circular_pattern", "circular_pattern": {"subject": "body", "source_body": "body_ex1", "count": 3, "angle": 360}},
    {"id": "cur1", "kind": "curve_pattern", "curve_pattern": {"subject": "body", "source_body": "body_ex1", "paths": ["$sk3"], "count": 3}},
    {"id": "ip1", "kind": "instance_pattern", "instance_pattern": {"subject": "body", "source_body": "body_ex1", "targets": ["?v1"]}},
    {"id": "pat1", "kind": "pattern", "pattern": {"subject": "body", "source_body": "body_ex1", "mode": "linear", "count": 2, "pitch": 10}},
    {"id": "db1", "kind": "delete_body", "delete_body": {"bodies": ["body_ex2"]}},
    {"id": "ho1", "kind": "hole", "hole": {"sketch": ["$sk2"], "diameter": 6, "depth_mode": "blind", "depth": 10, "direction": "normal"}},
    {"id": "sm1", "kind": "surface_mark", "surface_mark": {"faces": ["?f1"], "full_length": true, "mark": {"type": "thread", "nominal": 6, "pitch": 1}}},
    {"id": "tr1", "kind": "transform", "transform": {"bodies": ["body_ex1"], "operation": "translate", "translation": [10, 0, 0]}},
    {"id": "mi1", "kind": "mirror", "mirror": {"subject": "body", "body": "body_ex1", "plane": "@builtin_plane_right", "keep_original": true}},
    {"id": "sp1", "kind": "split", "split": {"bodies": ["body_ex1"], "plane": "@builtin_plane_top", "keep": "above"}},
    {"id": "var1", "kind": "variable", "label": "width", "variable": {"expression": 40, "unit": "mm"}},
    {"id": "hx1", "kind": "helix", "helix": {"radius_mode": "derived", "mode": "pitch_turns", "pitch": 2, "turns": 4, "height": 8, "hand": "right", "direction": "normal"}},
    {"id": "sms1", "kind": "sheet_metal_start", "sheet_metal_start": {"fixed_face": "?f1", "thickness": 1, "k_factor": 0.5}},
    {"id": "sef1", "kind": "sheet_edge_flange", "sheet_edge_flange": {"edges": ["?e1"], "length": 10, "angle": 90, "direction": "up"}},
    {"id": "sbd1", "kind": "sheet_bend", "sheet_bend": {"line": "@sk1/bottom", "angle": 90, "direction": "up", "fixed_side": "left", "line_position": "middle"}},
    {"id": "sme1", "kind": "sheet_metal_end", "sheet_metal_end": {"start": "sms1", "result": "bent"}},
    {"id": "st1", "kind": "import_step", "file_id": "f1"}
  ],
  "part_style": {"body_ex1": {"visible": true}, "body_ex2": {"visible": true}}
}"#;

/// The executable catalog, in declaration order. Each example names only the
/// fields the variant needs to do its own work; the base document supplies the
/// targets a later example edits.
pub fn examples() -> Vec<(&'static str, Value)> {
    EXAMPLES
        .iter()
        .map(|(kind, text)| {
            (
                *kind,
                serde_json::from_str(text)
                    .unwrap_or_else(|error| panic!("catalog example {kind} is not JSON: {error}")),
            )
        })
        .collect()
}

const EXAMPLES: &[(&str, &str)] = &[
    (
        "rename_part",
        r#"{"type":"rename_part","bodyId":"body_ex1","name":"Plate"}"#,
    ),
    (
        "set_part_color",
        r##"{"type":"set_part_color","bodyId":"body_ex1","color":"#3366cc"}"##,
    ),
    (
        "set_part_transparency",
        r#"{"type":"set_part_transparency","bodyId":"body_ex1","transparency":0.5}"#,
    ),
    (
        "set_part_metalness",
        r#"{"type":"set_part_metalness","bodyId":"body_ex1","metalness":0.4}"#,
    ),
    (
        "set_part_roughness",
        r#"{"type":"set_part_roughness","bodyId":"body_ex1","roughness":0.6}"#,
    ),
    (
        "set_part_transmission",
        r#"{"type":"set_part_transmission","bodyId":"body_ex1","transmission":0.1}"#,
    ),
    (
        "set_part_finish",
        r#"{"type":"set_part_finish","bodyId":"body_ex1","finish":{"kind":"fdm","up":"z"}}"#,
    ),
    (
        "set_body_visibility",
        r#"{"type":"set_body_visibility","bodyId":"body_ex1","visible":false}"#,
    ),
    (
        "set_feature_plane",
        r#"{"type":"set_feature_plane","featureId":"sk1","plane":"@builtin_plane_top"}"#,
    ),
    (
        "add_sketch",
        r#"{"type":"add_sketch","featureId":"sk9","label":"New sketch","plane":"@builtin_plane_front"}"#,
    ),
    (
        "delete_feature",
        r#"{"type":"delete_feature","featureId":"st1"}"#,
    ),
    (
        "set_feature_visibility",
        r#"{"type":"set_feature_visibility","featureId":"sk1","visible":false}"#,
    ),
    (
        "add_plane",
        r#"{"type":"add_plane","featureId":"pl2","label":"Second offset","definition":{"mode":"offset","plane":"@builtin_plane_top","offset":20}}"#,
    ),
    (
        "set_plane_definition_field",
        r#"{"type":"set_plane_definition_field","featureId":"pl2","field":"offset","value":30}"#,
    ),
    (
        "rename_feature",
        r#"{"type":"rename_feature","featureId":"ex1","label":"Base extrude"}"#,
    ),
    (
        "toggle_sketch_plane_visibility",
        r#"{"type":"toggle_sketch_plane_visibility"}"#,
    ),
    (
        "toggle_plane_visibility",
        r#"{"type":"toggle_plane_visibility"}"#,
    ),
    (
        "reorder_features",
        r#"{"type":"reorder_features","featureId":"ex2","toIndex":3}"#,
    ),
    (
        "reorder_pick_field",
        r#"{"type":"reorder_pick_field","featureId":"fi1","field":"edges","fromIndex":0,"toIndex":1}"#,
    ),
    (
        "clear_pick_field",
        r#"{"type":"clear_pick_field","featureId":"fi1","field":"edges"}"#,
    ),
    (
        "set_feature_suppression",
        r#"{"type":"set_feature_suppression","featureId":"cp1","suppressed":true}"#,
    ),
    (
        "set_length_unit",
        r#"{"type":"set_length_unit","unit":"inch"}"#,
    ),
    (
        "set_view_option",
        r#"{"type":"set_view_option","key":"edges","value":false}"#,
    ),
    ("set_rollback", r#"{"type":"set_rollback","position":1}"#),
    (
        "remove_dangling_content",
        r#"{"type":"remove_dangling_content","features":{"sk1":{"projections":[],"constraints":["c13"]}}}"#,
    ),
    (
        "edit_session",
        r#"{"type":"edit_session","featureId":"ex1","description":"edit Base extrude"}"#,
    ),
    (
        "preview_commit",
        r#"{"type":"preview_commit","description":"previewed colour"}"#,
    ),
    (
        "add_extrude",
        r#"{"type":"add_extrude","featureId":"ex3","label":"Boss","sketchQuery":"$sk2","distance":12,"operation":"new"}"#,
    ),
    (
        "set_extrude_field",
        r#"{"type":"set_extrude_field","featureId":"ex1","field":"distance","value":14}"#,
    ),
    (
        "add_extrude_profile",
        r#"{"type":"add_extrude_profile","featureId":"ex1","sketchQuery":"$sk2"}"#,
    ),
    (
        "remove_extrude_profile",
        r#"{"type":"remove_extrude_profile","featureId":"ex1","index":1}"#,
    ),
    (
        "add_revolve",
        r#"{"type":"add_revolve","featureId":"rv2","label":"Turned","sketchQuery":"$sk2","angle":270,"axis":"@builtin_axis_y"}"#,
    ),
    (
        "set_revolve_field",
        r#"{"type":"set_revolve_field","featureId":"rv1","field":"angle","value":180}"#,
    ),
    (
        "add_wrap",
        r#"{"type":"add_wrap","featureId":"wr2","label":"Wrapped","sketchQuery":"$sk2","target":"?f1","height":3}"#,
    ),
    (
        "set_wrap_field",
        r#"{"type":"set_wrap_field","featureId":"wr1","field":"height","value":5}"#,
    ),
    (
        "add_revolve_profile",
        r#"{"type":"add_revolve_profile","featureId":"rv1","sketchQuery":"$sk1"}"#,
    ),
    (
        "remove_revolve_profile",
        r#"{"type":"remove_revolve_profile","featureId":"rv1","index":1}"#,
    ),
    (
        "add_sweep",
        r#"{"type":"add_sweep","featureId":"sw2","label":"Rail","sketchQuery":"$sk1","pathQuery":"$sk3"}"#,
    ),
    (
        "set_sweep_field",
        r#"{"type":"set_sweep_field","featureId":"sw1","field":"transition","value":"round"}"#,
    ),
    (
        "add_sweep_profile",
        r#"{"type":"add_sweep_profile","featureId":"sw1","sketchQuery":"$sk2"}"#,
    ),
    (
        "remove_sweep_profile",
        r#"{"type":"remove_sweep_profile","featureId":"sw1","index":1}"#,
    ),
    (
        "add_sweep_path",
        r#"{"type":"add_sweep_path","featureId":"sw1","pathQuery":"$sk2"}"#,
    ),
    (
        "remove_sweep_path",
        r#"{"type":"remove_sweep_path","featureId":"sw1","index":1}"#,
    ),
    (
        "add_import_step",
        r#"{"type":"add_import_step","featureId":"st2","label":"Imported","fileId":"f1","scale":1}"#,
    ),
    (
        "add_fillet",
        r#"{"type":"add_fillet","featureId":"fi2","label":"Round","edges":["?e1"],"radius":2}"#,
    ),
    (
        "add_chamfer",
        r#"{"type":"add_chamfer","featureId":"ch2","label":"Bevel","distance":2,"kind":"distance"}"#,
    ),
    (
        "set_fillet_field",
        r#"{"type":"set_fillet_field","featureId":"fi1","field":"radius","value":3}"#,
    ),
    (
        "set_chamfer_field",
        r#"{"type":"set_chamfer_field","featureId":"ch1","field":"distance","value":2}"#,
    ),
    (
        "add_fillet_edge",
        r#"{"type":"add_fillet_edge","featureId":"fi1","edgeQuery":"?e3"}"#,
    ),
    (
        "remove_fillet_edge",
        r#"{"type":"remove_fillet_edge","featureId":"fi1","index":0}"#,
    ),
    (
        "add_chamfer_edge",
        r#"{"type":"add_chamfer_edge","featureId":"ch1","edgeQuery":"?e2"}"#,
    ),
    (
        "remove_chamfer_edge",
        r#"{"type":"remove_chamfer_edge","featureId":"ch1","index":0}"#,
    ),
    (
        "add_shell",
        r#"{"type":"add_shell","featureId":"sh2","label":"Hollow","faces":["?f1"],"thickness":2}"#,
    ),
    (
        "set_shell_field",
        r#"{"type":"set_shell_field","featureId":"sh1","field":"thickness","value":1.5}"#,
    ),
    (
        "add_shell_face",
        r#"{"type":"add_shell_face","featureId":"sh1","faceQuery":"?f2"}"#,
    ),
    (
        "remove_shell_face",
        r#"{"type":"remove_shell_face","featureId":"sh1","index":0}"#,
    ),
    (
        "add_move_face",
        r#"{"type":"add_move_face","featureId":"mf2","label":"Push","faces":["?f1"],"distance":2}"#,
    ),
    (
        "set_move_face_field",
        r#"{"type":"set_move_face_field","featureId":"mf1","field":"distance","value":3}"#,
    ),
    (
        "add_move_face_ref",
        r#"{"type":"add_move_face_ref","featureId":"mf1","faceQuery":"?f2"}"#,
    ),
    (
        "remove_move_face_ref",
        r#"{"type":"remove_move_face_ref","featureId":"mf1","index":0}"#,
    ),
    (
        "add_delete_face",
        r#"{"type":"add_delete_face","featureId":"df2","label":"Open","faces":["?f1"]}"#,
    ),
    (
        "add_delete_face_ref",
        r#"{"type":"add_delete_face_ref","featureId":"df1","faceQuery":"?f2"}"#,
    ),
    (
        "remove_delete_face_ref",
        r#"{"type":"remove_delete_face_ref","featureId":"df1","index":0}"#,
    ),
    (
        "add_boolean",
        r#"{"type":"add_boolean","featureId":"bo2","label":"Join","operation":"union","target":"body_ex1","tools":["body_ex2"]}"#,
    ),
    (
        "set_boolean_field",
        r#"{"type":"set_boolean_field","featureId":"bo1","field":"keep_tools","value":true}"#,
    ),
    (
        "add_boolean_tool",
        r#"{"type":"add_boolean_tool","featureId":"bo1","tool":"body_ex3"}"#,
    ),
    (
        "remove_boolean_tool",
        r#"{"type":"remove_boolean_tool","featureId":"bo1","tool":"body_ex3"}"#,
    ),
    (
        "add_linear_pattern",
        r#"{"type":"add_linear_pattern","featureId":"lp2","label":"Rows","subject":"body","source_body":"body_ex1","count":3,"pitch":20,"direction":[1,0,0]}"#,
    ),
    (
        "set_linear_pattern_field",
        r#"{"type":"set_linear_pattern_field","featureId":"lp1","field":"count","value":4}"#,
    ),
    (
        "add_circular_pattern",
        r#"{"type":"add_circular_pattern","featureId":"cp2","label":"Ring","subject":"body","source_body":"body_ex1","count":4,"angle":360}"#,
    ),
    (
        "set_circular_pattern_field",
        r#"{"type":"set_circular_pattern_field","featureId":"cp1","field":"count","value":5}"#,
    ),
    (
        "add_curve_pattern",
        r#"{"type":"add_curve_pattern","featureId":"cur2","label":"Along path","subject":"body","source_body":"body_ex1","pathQuery":"$sk3","count":3}"#,
    ),
    (
        "set_curve_pattern_field",
        r#"{"type":"set_curve_pattern_field","featureId":"cur1","field":"count","value":4}"#,
    ),
    (
        "add_curve_pattern_path",
        r#"{"type":"add_curve_pattern_path","featureId":"cur1","pathQuery":"$sk2"}"#,
    ),
    (
        "remove_curve_pattern_path",
        r#"{"type":"remove_curve_pattern_path","featureId":"cur1","index":1}"#,
    ),
    (
        "add_instance_pattern",
        r#"{"type":"add_instance_pattern","featureId":"ip2","label":"Points","subject":"body","source_body":"body_ex1","targets":["?v1"]}"#,
    ),
    (
        "set_instance_pattern_field",
        r#"{"type":"set_instance_pattern_field","featureId":"ip1","field":"orientation","value":"normal"}"#,
    ),
    (
        "add_instance_pattern_target",
        r#"{"type":"add_instance_pattern_target","featureId":"ip1","targetQuery":"?v2"}"#,
    ),
    (
        "remove_instance_pattern_target",
        r#"{"type":"remove_instance_pattern_target","featureId":"ip1","index":0}"#,
    ),
    // The catalog example for the derive cutter.
    (
        "add_derive_part",
        r#"{"type":"add_derive_part","featureId":"dv1","label":"Cutter","source":"cutter-part","targets":["@sk1"],"operation":"subtract","target_body":"@body_ex1"}"#,
    ),
    (
        "set_derive_part_field",
        r#"{"type":"set_derive_part_field","featureId":"dv1","field":"rotation","value":90}"#,
    ),
    (
        "add_derive_part_target",
        r#"{"type":"add_derive_part_target","featureId":"dv1","targetQuery":"?v1"}"#,
    ),
    (
        "remove_derive_part_target",
        r#"{"type":"remove_derive_part_target","featureId":"dv1","index":0}"#,
    ),
    (
        "set_derive_source",
        r#"{"type":"set_derive_source","featureId":"dv1","source":"plate-part"}"#,
    ),
    (
        "add_pattern",
        r#"{"type":"add_pattern","featureId":"pat2","label":"Legacy rows","subject":"body","source_body":"body_ex1","mode":"linear","count":2,"pitch":10}"#,
    ),
    (
        "add_pattern_source",
        r#"{"type":"add_pattern_source","featureId":"lp1","sourceFeature":"ex1"}"#,
    ),
    (
        "remove_pattern_source",
        r#"{"type":"remove_pattern_source","featureId":"lp1","index":0}"#,
    ),
    (
        "add_delete_body",
        r#"{"type":"add_delete_body","featureId":"db2","label":"Remove","bodies":["body_ex2"]}"#,
    ),
    (
        "add_delete_body_ref",
        r#"{"type":"add_delete_body_ref","featureId":"db1","bodyQuery":"body_ex3"}"#,
    ),
    (
        "remove_delete_body_ref",
        r#"{"type":"remove_delete_body_ref","featureId":"db1","index":0}"#,
    ),
    (
        "add_hole",
        r#"{"type":"add_hole","featureId":"ho2","label":"Bore","sketch":["vertex:sk1:bottom:start","vertex:sk1:right:start","vertex:sk1:top:start"],"diameter":8,"depth_mode":"blind","depth":12}"#,
    ),
    (
        "set_hole_field",
        r#"{"type":"set_hole_field","featureId":"ho1","field":"diameter","value":7}"#,
    ),
    (
        "add_hole_location",
        r#"{"type":"add_hole_location","featureId":"ho2","locationQuery":"vertex:sk1:left:start"}"#,
    ),
    (
        "remove_hole_location",
        r#"{"type":"remove_hole_location","featureId":"ho2","index":3}"#,
    ),
    (
        "add_surface_mark",
        r#"{"type":"add_surface_mark","featureId":"sm2","label":"Thread","faces":["?f1"],"full_length":true,"mark":{"type":"thread","nominal":8,"pitch":1.25}}"#,
    ),
    (
        "set_surface_mark_field",
        r#"{"type":"set_surface_mark_field","featureId":"sm1","field":"length","value":8}"#,
    ),
    (
        "add_surface_mark_face",
        r#"{"type":"add_surface_mark_face","featureId":"sm1","faceQuery":"?f2"}"#,
    ),
    (
        "remove_surface_mark_face",
        r#"{"type":"remove_surface_mark_face","featureId":"sm1","index":0}"#,
    ),
    (
        "add_transform",
        r#"{"type":"add_transform","featureId":"tr2","label":"Shift","bodies":["body_ex1"],"operation":"new","translation":[10,0,0]}"#,
    ),
    (
        "set_transform_field",
        r#"{"type":"set_transform_field","featureId":"tr1","field":"translation","value":[15,0,0]}"#,
    ),
    (
        "add_transform_body",
        r#"{"type":"add_transform_body","featureId":"tr1","bodyQuery":"body_ex2"}"#,
    ),
    (
        "remove_transform_body",
        r#"{"type":"remove_transform_body","featureId":"tr1","index":0}"#,
    ),
    (
        "add_mirror",
        r#"{"type":"add_mirror","featureId":"mi2","label":"Mirror","subject":"body","body":"body_ex1","plane":"@builtin_plane_right"}"#,
    ),
    (
        "set_mirror_field",
        r#"{"type":"set_mirror_field","featureId":"mi1","field":"keep_original","value":false}"#,
    ),
    (
        "add_mirror_source",
        r#"{"type":"add_mirror_source","featureId":"mi1","sourceFeature":"ex1"}"#,
    ),
    (
        "remove_mirror_source",
        r#"{"type":"remove_mirror_source","featureId":"mi1","index":0}"#,
    ),
    (
        "add_split",
        r#"{"type":"add_split","featureId":"sp2","label":"Cut","bodies":["body_ex1"],"plane":"@builtin_plane_top","keep":"above"}"#,
    ),
    (
        "set_split_field",
        r#"{"type":"set_split_field","featureId":"sp1","field":"keep","value":"both"}"#,
    ),
    (
        "add_split_body",
        r#"{"type":"add_split_body","featureId":"sp1","bodyQuery":"body_ex2"}"#,
    ),
    (
        "remove_split_body",
        r#"{"type":"remove_split_body","featureId":"sp1","index":0}"#,
    ),
    (
        "add_sheet_edge_flange",
        r#"{"type":"add_sheet_edge_flange","featureId":"sef2","label":"Lip","edges":["?e1"],"length":12,"angle":90,"direction":"up"}"#,
    ),
    (
        "set_sheet_edge_flange_field",
        r#"{"type":"set_sheet_edge_flange_field","featureId":"sef1","field":"length","value":15}"#,
    ),
    (
        "add_sheet_edge_flange_edge",
        r#"{"type":"add_sheet_edge_flange_edge","featureId":"sef1","edgeQuery":"?e2"}"#,
    ),
    (
        "remove_sheet_edge_flange_edge",
        r#"{"type":"remove_sheet_edge_flange_edge","featureId":"sef1","index":0}"#,
    ),
    (
        "add_sheet_bend",
        r#"{"type":"add_sheet_bend","featureId":"sbd2","label":"Bend","line":"@sk1/bottom","angle":90,"direction":"up","fixed_side":"left","line_position":"middle"}"#,
    ),
    (
        "set_sheet_bend_field",
        r#"{"type":"set_sheet_bend_field","featureId":"sbd1","field":"angle","value":45}"#,
    ),
    (
        "add_sheet_metal_start",
        r#"{"type":"add_sheet_metal_start","featureId":"sms2","label":"Convert","fixed_face":"?f1","thickness":1}"#,
    ),
    (
        "set_sheet_metal_start_field",
        r#"{"type":"set_sheet_metal_start_field","featureId":"sms1","field":"thickness","value":1.5}"#,
    ),
    (
        "set_sheet_view",
        r#"{"type":"set_sheet_view","featureId":"sms1","view":"flat"}"#,
    ),
    (
        "add_sheet_metal_end",
        r#"{"type":"add_sheet_metal_end","featureId":"sme2","label":"End","start":"sms1"}"#,
    ),
    (
        "set_sheet_metal_end_field",
        r#"{"type":"set_sheet_metal_end_field","featureId":"sme1","field":"result","value":"flat"}"#,
    ),
    (
        "add_variable",
        r#"{"type":"add_variable","featureId":"var2","label":"height","expression":"20","unit":"mm"}"#,
    ),
    (
        "set_variable_field",
        r#"{"type":"set_variable_field","featureId":"var1","field":"expression","value":"60"}"#,
    ),
    (
        "add_helix",
        r#"{"type":"add_helix","featureId":"hx2","label":"Spring","radius":5,"pitch":2,"turns":3}"#,
    ),
    (
        "set_helix_field",
        r#"{"type":"set_helix_field","featureId":"hx1","field":"pitch","value":4}"#,
    ),
    (
        "toggle_construction",
        r#"{"type":"toggle_construction","targets":["entity:sk3:line2"]}"#,
    ),
    (
        "set_constraint_pos",
        r#"{"type":"set_constraint_pos","featureId":"sk1","constraintId":"c9","pos":[1,2]}"#,
    ),
    (
        "set_constraint_sign",
        r#"{"type":"set_constraint_sign","featureId":"sk1","constraintId":"c11","sign":-1}"#,
    ),
    (
        "set_constraint_value",
        r#"{"type":"set_constraint_value","featureId":"sk1","constraintId":"c9","value":"width/2"}"#,
    ),
    (
        "set_constraint_driven",
        r#"{"type":"set_constraint_driven","featureId":"sk1","constraintId":"c9","driven":true}"#,
    ),
    (
        "set_constraint_name",
        r#"{"type":"set_constraint_name","featureId":"sk1","constraintId":"c9","name":"plate_len"}"#,
    ),
    (
        "move_vertex",
        r#"{"type":"move_vertex","featureId":"sk3","entityId":"line1","vertexKey":"start","to":[0,1]}"#,
    ),
    (
        "move_entity",
        r#"{"type":"move_entity","featureId":"sk3","entityId":"line1","delta":[0,1]}"#,
    ),
    (
        "move_sketch_group",
        r#"{"type":"move_sketch_group","featureId":"sk3","members":[{"entityId":"line1","vertexKey":"edge"}],"delta":[0,1]}"#,
    ),
    (
        "resize_circle",
        r#"{"type":"resize_circle","featureId":"sk2","entityId":"circle1","radius":6}"#,
    ),
    (
        "add_entity",
        r#"{"type":"add_entity","featureId":"sk3","kind":"line","params":[0,20,10,20],"entityId":"line9"}"#,
    ),
    (
        "insert_fit_point",
        r#"{"type":"insert_fit_point","featureId":"sk3","entityId":"spline1","index":1,"point":[5,20]}"#,
    ),
    (
        "set_fit_spline_handle",
        r#"{"type":"set_fit_spline_handle","featureId":"sk3","entityId":"spline1","end":"start","handle":[1,1]}"#,
    ),
    (
        "delete",
        r#"{"type":"delete","targets":["entity:sk3:extra1"]}"#,
    ),
    (
        "add_projected_entity",
        r#"{"type":"add_projected_entity","featureId":"sk3","kind":"line","source":"$sk2","entityId":"pe2","constraintId":"pc2"}"#,
    ),
    (
        "freeze_projection",
        r#"{"type":"freeze_projection","featureId":"sk3","target":"pc1"}"#,
    ),
    (
        "add_constraint",
        r#"{"type":"add_constraint","featureId":"sk3","kind":"horizontal","targets":["entity:sk3:line1"],"id":"c9"}"#,
    ),
    (
        "add_entity_with_constraint",
        r#"{"type":"add_entity_with_constraint","featureId":"sk3","kind":"line","params":[0,0,5,5],"vertexKey":"start","constraintKind":"coincident","snapVertexId":"@builtin_origin","entityId":"line10"}"#,
    ),
    (
        "move_vertex_with_constraint",
        r#"{"type":"move_vertex_with_constraint","featureId":"sk3","entityId":"line1","vertexKey":"start","to":[0,0],"constraintKind":"coincident","snapVertexId":"@builtin_origin"}"#,
    ),
    (
        "mirror_entities",
        r#"{"type":"mirror_entities","featureId":"sk3","sourceIds":["line2"],"line":"mirrorLine"}"#,
    ),
    (
        "pattern_entities",
        r#"{"type":"pattern_entities","featureId":"sk3","sourceIds":["line1"],"mode":"linear","count":2,"pitch":10,"direction":[1,0]}"#,
    ),
    (
        "paste_sketch_entities",
        r#"{"type":"paste_sketch_entities","featureId":"sk3","clip":{"oversolved":1,"kind":"sketch-entities","length_unit":"mm","entities":[{"id":"pe1","kind":"line"}],"initial":{"pe1":[0,0,5,0]},"constraints":[]},"offset":[0,2]}"#,
    ),
    (
        "import_dxf",
        r#"{"type":"import_dxf","featureId":"sk3","content":"0\nSECTION\n2\nENTITIES\n0\nLINE\n10\n0\n20\n0\n11\n5\n21\n0\n0\nENDSEC\n0\nEOF\n"}"#,
    ),
    (
        "add_text",
        r#"{"type":"add_text","featureId":"sk3","text":"H7","origin":[0,30],"size":5}"#,
    ),
    (
        "fillet_corners",
        r#"{"type":"fillet_corners","featureId":"sk1","radius":2,"corners":[{"a":"bottom","aVertex":"end","b":"right","bVertex":"start"}]}"#,
    ),
    (
        "split_entity",
        r#"{"type":"split_entity","featureId":"sk3","entityId":"line1","at":[[5,0]]}"#,
    ),
    (
        "trim_entity",
        r#"{"type":"trim_entity","featureId":"sk3","entityId":"line2","from":{"at":[2,5],"by":null},"to":{"at":[8,5],"by":null}}"#,
    ),
    (
        "extend_entity",
        r#"{"type":"extend_entity","featureId":"sk3","entityId":"line1","end":"end","to":[12,0],"by":"x"}"#,
    ),
    (
        "add_rect",
        r#"{"type":"add_rect","featureId":"sk3","p0":[20,0],"p1":[30,10]}"#,
    ),
    (
        "add_center_rect",
        r#"{"type":"add_center_rect","featureId":"sk3","center":[40,20],"corner":[45,25]}"#,
    ),
    (
        "add_ngon",
        r#"{"type":"add_ngon","featureId":"sk3","center":[50,50],"corner":[55,50],"sides":6}"#,
    ),
    (
        "add_three_point_arc",
        r#"{"type":"add_three_point_arc","featureId":"sk3","start":[0,40],"through":[5,45],"end":[10,40]}"#,
    ),
    (
        "apply_offset",
        r#"{"type":"apply_offset","featureId":"sk3","sourceIds":["line1"],"distance":2}"#,
    ),
];

/// The catalog text `just doc-types` writes: the mutation schema rows that
/// every example names, each with its doc comment, payload schema and example.
pub fn catalog() -> String {
    let schema = mutation_schema();
    let variants = schema
        .get("oneOf")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let rows: Vec<Value> = examples()
        .into_iter()
        .map(|(kind, example)| {
            let variant = variants
                .iter()
                .find(|variant| {
                    variant
                        .pointer("/properties/type/const")
                        .and_then(Value::as_str)
                        == Some(kind)
                })
                .unwrap_or_else(|| panic!("no schema row for mutation {kind}"));
            let description = variant
                .get("description")
                .and_then(Value::as_str)
                .unwrap_or_else(|| panic!("mutation {kind} has no doc comment"));
            json!({
                "type": kind,
                "description": description,
                "schema": payload_schema(variant),
                "example": example,
            })
        })
        .collect();
    let mut catalog = json!({
        "format": 1,
        "note": "The examples are one ordered sequence on a single base document, not standalone scripts: an example may name a feature an earlier one created. Run them in catalog order.",
        "mutations": rows,
    });
    // The row schemas reference the mutation schema's shared definitions, so
    // the catalog carries them at its own root and each row stays a resolvable
    // schema on its own (the drawing catalog's shape).
    if let Some(defs) = schema.get("$defs") {
        catalog["$defs"] = defs.clone();
    }
    serde_json::to_string_pretty(&catalog).expect("the catalog serialises") + "\n"
}

/// The mutation schema with the same normalisations the document schemas
/// apply. The helpers live in `schema.rs` so a row's embedded schema and the
/// standalone published schema cannot diverge.
fn mutation_schema() -> Value {
    crate::schema::mutation_schema()
}

fn payload_schema(variant: &Value) -> Value {
    let mut schema = variant.clone();
    if let Some(object) = schema.as_object_mut() {
        object.shift_remove("description");
        if let Some(Value::Object(properties)) = object.get_mut("properties") {
            properties.shift_remove("type");
        }
        if let Some(Value::Array(required)) = object.get_mut("required") {
            required.retain(|entry| entry.as_str() != Some("type"));
        }
    }
    schema
}

#[cfg(test)]
mod tests {
    use doc_core::session::Session;
    use serde_json::Value;

    use crate::mutations::{PartContext, PartMutation};
    use crate::session::PartDocument;

    type PartSession = Session<PartDocument, PartMutation>;

    fn session() -> PartSession {
        Session::new(
            PartDocument::new(super::base_doc()),
            PartContext::default(),
            7,
        )
    }

    fn variant_types() -> Vec<String> {
        let schema = serde_json::to_value(schemars::schema_for!(PartMutation))
            .expect("the mutation schema serialises");
        schema["oneOf"]
            .as_array()
            .expect("the mutation schema is a union")
            .iter()
            .filter_map(|variant| {
                variant
                    .pointer("/properties/type/const")
                    .and_then(Value::as_str)
                    .map(str::to_string)
            })
            .collect()
    }

    #[test]
    fn the_catalog_covers_every_variant_and_its_example_executes() {
        // Both sides come from the code: the schema lists every variant and the
        // example list must name each one. A new mutation without a row fails
        // here by type name rather than shipping undocumented.
        let variants = variant_types();
        let examples = super::examples();
        assert_eq!(variants.len(), examples.len(), "one example per variant");
        let names: Vec<&str> = examples.iter().map(|(kind, _)| *kind).collect();
        for kind in &variants {
            assert!(
                names.contains(&kind.as_str()),
                "no catalog example for {kind}"
            );
        }

        // The examples run in order on one base document, so a later example
        // may name what an earlier one created. The catalog order is the
        // execution order; a reordered list would change what the snippets mean.
        let rows = super::catalog();
        let catalog: Value = serde_json::from_str(&rows).expect("the catalog parses");
        let row_types: Vec<&str> = catalog["mutations"]
            .as_array()
            .expect("rows are a list")
            .iter()
            .filter_map(|row| row["type"].as_str())
            .collect();
        assert_eq!(
            row_types, names,
            "the catalog rows are not in example order"
        );

        let mut session = session();
        for (kind, example) in examples {
            let mutation: PartMutation = serde_json::from_value(example.clone())
                .unwrap_or_else(|error| panic!("{kind}: {error}"));
            session
                .execute(&mutation)
                .unwrap_or_else(|refusal| panic!("{kind}: {}", refusal.message));
        }
    }

    #[test]
    fn the_catalog_finish_schema_refuses_extra_fields() {
        let catalog: Value = serde_json::from_str(&super::catalog()).expect("the catalog parses");
        let branches = catalog["$defs"]["PartFinish"]["oneOf"]
            .as_array()
            .expect("the finish schema is a union");
        assert_eq!(branches.len(), 2);
        for branch in branches {
            assert_eq!(
                branch["additionalProperties"],
                Value::Bool(false),
                "the catalog finish branch accepts extra properties: {branch}"
            );
        }
    }
}
