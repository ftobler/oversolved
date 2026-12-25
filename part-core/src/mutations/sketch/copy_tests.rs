//! The copy and import reducers (mirror, pattern, paste, DXF, text) on the
//! shapes the TypeScript appliers were tested against, plus the JavaScript
//! arithmetic the shared math must reproduce.

use serde_json::{json, Value};

use super::copy_math::{
    arc_span_deg, instance_transforms, js_hypot, js_max, mirror_axis_from_line_params,
    mirror_vertex_key, mirrors_to_itself, PatternFields,
};
use super::import::{add_text, import_dxf, SketchRow};
use super::mirror::mirror_entities;
use super::paste::paste_sketch_entities;
use super::pattern::{pattern_entities, PatternStep};

fn counter() -> impl FnMut(usize) -> String {
    let mut next = 0;
    move |_| {
        next += 1;
        format!("id{next}")
    }
}

fn sketch_doc(sketch: Value) -> Value {
    json!({ "features": [sketch] })
}

fn ids(list: &[&str]) -> Vec<String> {
    list.iter().map(|id| (*id).to_string()).collect()
}

#[test]
fn js_hypot_and_max_follow_javascript() {
    assert_eq!(js_hypot(3.0, 4.0), 5.0);
    assert_eq!(js_hypot(0.0, -0.0), 0.0);
    assert!(js_hypot(f64::NAN, 1.0).is_nan());
    // Math.hypot: an infinite argument wins over a NaN.
    assert_eq!(js_hypot(f64::NAN, f64::INFINITY), f64::INFINITY);
    // Math.max: a NaN poisons the answer, where f64::max drops it.
    assert!(js_max(&[1.0, f64::NAN]).is_nan());
    assert_eq!(arc_span_deg(-45.0, 45.0), 90.0);
    assert_eq!(arc_span_deg(0.0, 360.0), 360.0);
}

#[test]
fn a_mirrored_arc_swaps_its_ends_and_a_seam_on_the_axis_is_its_own_image() {
    let axis = mirror_axis_from_line_params(&[0.0, -1.0, 0.0, 1.0]).unwrap();
    let arc = [5.0, 0.0, 2.0, 0.0, 90.0];
    assert_eq!(
        mirror_vertex_key("arc", "start", &arc, &axis, None, None).as_deref(),
        Some("end"),
    );
    assert!(mirrors_to_itself(
        "line",
        &[0.0, 0.0, 0.0, 5.0],
        &axis,
        None,
        false
    ));
    assert!(mirrors_to_itself(
        "line",
        &[-3.0, 1.0, 3.0, 1.0],
        &axis,
        None,
        false
    ));
    assert!(!mirrors_to_itself(
        "line",
        &[1.0, 0.0, 2.0, 5.0],
        &axis,
        None,
        false
    ));
}

#[test]
fn mirror_copies_the_sources_and_carries_the_constraints_among_them() {
    let mut doc = sketch_doc(json!({
        "id": "sk", "kind": "sketch",
        "entities": [
            { "id": "ax", "kind": "line", "construction": true },
            { "id": "l1", "kind": "line" },
            { "id": "l2", "kind": "line" },
            { "id": "seam", "kind": "line" },
            { "id": "far", "kind": "line" },
        ],
        "initial": {
            "ax": [0, -10, 0, 10],
            "l1": [2, 0, 5, 0],
            "l2": [5, 0, 5, 4],
            "seam": [0, 0, 0, 4],
            "far": [9, 9, 10, 9],
        },
        "constraints": [
            { "id": "h", "kind": "horizontal", "target": "$l1" },
            { "id": "co", "kind": "coincident", "a": "$l1end", "b": "$l2start" },
            { "id": "dx", "kind": "point_distance_x", "a": "$ax", "b": "$l1start", "value": 2, "sign": 1, "pos": [1, 2] },
            { "id": "out", "kind": "parallel", "a": "$l1", "b": "$far" },
            { "id": "seamh", "kind": "coincident", "a": "$seamstart", "b": "$l1start" },
        ],
    }));
    let mut mint = counter();
    mirror_entities(
        &mut doc,
        "sk",
        &ids(&["l1", "l2", "seam", "ax"]),
        "ax",
        &mut mint,
    );
    let s = &doc["features"][0];
    // The seam lies on the axis: no copy. l1 and l2 get fresh ids, drawn first.
    assert_eq!(s["entities"].as_array().unwrap().len(), 7);
    assert_eq!(s["entities"][5], json!({ "id": "id1", "kind": "line" }));
    assert_eq!(s["initial"]["id1"], json!([-2, 0, -5, 0]));
    assert_eq!(s["initial"]["id2"], json!([-5, 0, -5, 4]));
    let constraints = s["constraints"].as_array().unwrap();
    // h, co, dx and seamh carry; `out` reaches outside the set.
    assert_eq!(constraints.len(), 9);
    assert_eq!(
        constraints[5],
        json!({ "id": "c_horizontal_id3", "kind": "horizontal", "target": "$id1" }),
    );
    assert_eq!(
        constraints[6],
        json!({ "id": "c_coincident_id4", "kind": "coincident", "a": "$id1end", "b": "$id2start" }),
    );
    assert_eq!(
        constraints[7],
        json!({
            "id": "c_point_distance_x_id5", "kind": "point_distance_x",
            "a": "$ax", "b": "$id1start", "value": 2, "sign": -1, "pos": [-1, 2],
        }),
    );
    // The seam is its own image: its start stays its start.
    assert_eq!(
        constraints[8],
        json!({ "id": "c_coincident_id6", "kind": "coincident", "a": "$seamstart", "b": "$id1start" }),
    );
}

#[test]
fn mirror_on_a_slanted_axis_drops_horizontal_and_a_bad_axis_writes_only_containers() {
    let mut doc = sketch_doc(json!({
        "id": "sk", "kind": "sketch",
        "entities": [{ "id": "ax", "kind": "line" }, { "id": "l1", "kind": "line" }],
        "initial": { "ax": [0, 0, 10, 3], "l1": [2, 5, 5, 5] },
        "constraints": [{ "id": "h", "kind": "horizontal", "target": "$l1" }],
    }));
    mirror_entities(&mut doc, "sk", &ids(&["l1"]), "ax", &mut counter());
    assert_eq!(
        doc["features"][0]["constraints"].as_array().unwrap().len(),
        1
    );
    assert_eq!(doc["features"][0]["entities"].as_array().unwrap().len(), 3);

    let mut bare = sketch_doc(json!({ "id": "sk", "kind": "sketch" }));
    mirror_entities(&mut bare, "sk", &ids(&["l1"]), "ax", &mut counter());
    assert_eq!(
        bare["features"][0],
        json!({ "id": "sk", "kind": "sketch", "entities": [], "initial": {}, "constraints": [] }),
    );
}

fn pattern_step<'a>(source_ids: &'a [String], fields: PatternFields<'a>) -> PatternStep<'a> {
    PatternStep {
        feature_id: "sk",
        source_ids,
        target_feature_id: None,
        fields,
    }
}

fn square_doc() -> Value {
    sketch_doc(json!({
        "id": "sk", "kind": "sketch",
        "entities": [{ "id": "b", "kind": "line" }, { "id": "r", "kind": "line" }],
        "initial": { "b": [0, 0, 10, 0], "r": [10, 0, 10, 10] },
        "constraints": [
            { "id": "h", "kind": "horizontal", "target": "$b" },
            { "id": "co", "kind": "coincident", "a": "$bend", "b": "$rstart" },
            { "id": "dy", "kind": "point_distance_y", "a": "$rstart", "b": "$rend", "value": 10, "sign": 1 },
            { "id": "fx", "kind": "fixed", "target": "$bstart", "x": 0, "y": 0 },
            { "id": "pin", "kind": "fixed", "target": "$b", "x": 3 },
            { "id": "anchor", "kind": "coincident", "a": "$bstart", "b": "@builtin_origin" },
        ],
    }))
}

#[test]
fn a_copy_carries_an_expression_value_verbatim() {
    let mut doc = sketch_doc(json!({
        "id": "sk", "kind": "sketch",
        "entities": [{ "id": "ax", "kind": "line", "construction": true }, { "id": "l1", "kind": "line" }],
        "initial": { "ax": [0, -10, 0, 10], "l1": [2, 0, 5, 0] },
        "constraints": [
            { "id": "len", "kind": "length", "target": "$l1", "value": "width/2" },
        ],
    }));
    let mut mint = counter();
    mirror_entities(&mut doc, "sk", &ids(&["l1"]), "ax", &mut mint);
    let mirrored = doc["features"][0]["constraints"]
        .as_array()
        .unwrap()
        .iter()
        .rfind(|row| row["kind"] == "length")
        .expect("the mirrored length");
    assert_eq!(mirrored["value"], "width/2");

    let mut doc = square_doc();
    doc["features"][0]["constraints"][2]["value"] = json!("width/2");
    let sources = ids(&["b", "r"]);
    let fields = PatternFields {
        mode: "linear",
        count: Some(2.0),
        pitch: Some(20.0),
        ..PatternFields::default()
    };
    pattern_entities(&mut doc, &pattern_step(&sources, fields), &mut counter());
    let copied = doc["features"][0]["constraints"]
        .as_array()
        .unwrap()
        .iter()
        .rfind(|row| row["kind"] == "point_distance_y")
        .expect("the patterned distance");
    assert_eq!(copied["value"], "width/2");
}

#[test]
fn a_copied_dimension_leaves_its_name_with_the_original() {
    let mut doc = sketch_doc(json!({
        "id": "sk", "kind": "sketch",
        "entities": [{ "id": "ax", "kind": "line", "construction": true }, { "id": "l1", "kind": "line" }],
        "initial": { "ax": [0, -10, 0, 10], "l1": [2, 0, 5, 0] },
        "constraints": [
            { "id": "len", "kind": "length", "target": "$l1", "value": 3, "name": "a" },
        ],
    }));
    mirror_entities(&mut doc, "sk", &ids(&["l1"]), "ax", &mut counter());
    let sources = ids(&["l1"]);
    let fields = PatternFields {
        mode: "linear",
        count: Some(2.0),
        pitch: Some(20.0),
        ..PatternFields::default()
    };
    pattern_entities(&mut doc, &pattern_step(&sources, fields), &mut counter());
    let names: Vec<Option<&str>> = doc["features"][0]["constraints"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|row| row["kind"] == "length")
        .map(|row| row["name"].as_str())
        .collect();
    assert_eq!(names, [Some("a"), None, None]);
}

#[test]
fn a_linear_pattern_mints_instance_major_and_carries_inside_constraints() {
    let mut doc = square_doc();
    let sources = ids(&["b", "r"]);
    let fields = PatternFields {
        mode: "linear",
        count: Some(3.0),
        pitch: Some(20.0),
        ..PatternFields::default()
    };
    pattern_entities(&mut doc, &pattern_step(&sources, fields), &mut counter());
    let s = &doc["features"][0];
    assert_eq!(s["initial"]["id1"], json!([20, 0, 30, 0]));
    assert_eq!(s["initial"]["id2"], json!([30, 0, 30, 10]));
    assert_eq!(s["initial"]["id3"], json!([40, 0, 50, 0]));
    let constraints = s["constraints"].as_array().unwrap();
    // Five carry per instance (the origin anchor stays on the source).
    assert_eq!(constraints.len(), 6 + 10);
    assert_eq!(
        constraints[9],
        json!({ "id": "c_fixed_id8", "kind": "fixed", "target": "$id1start", "x": 20, "y": 0 }),
    );
    assert_eq!(
        constraints[10],
        json!({ "id": "c_fixed_id9", "kind": "fixed", "target": "$id1", "x": 23 }),
    );
}

#[test]
fn a_quarter_turn_copy_swaps_orientation_and_a_slanted_one_drops_it() {
    let mut doc = square_doc();
    let sources = ids(&["b", "r"]);
    let quarter = PatternFields {
        mode: "copy",
        angle_deg: Some(90.0),
        translate: Some([40.0, 0.0]),
        ..PatternFields::default()
    };
    pattern_entities(&mut doc, &pattern_step(&sources, quarter), &mut counter());
    let s = &doc["features"][0];
    assert_eq!(s["initial"]["id1"], json!([40, 0, 40, 10]));
    let added: Vec<&Value> = s["constraints"].as_array().unwrap()[6..].iter().collect();
    assert_eq!(added[0]["kind"], json!("vertical"));
    // dy under a quarter turn is dx with the sign of the coordinate it lands on.
    assert_eq!(added[2]["kind"], json!("point_distance_x"));
    assert_eq!(added[2]["sign"], json!(-1));
    // The one-coordinate pin x = 3 turns into a pin on y.
    assert_eq!(added[4]["y"], json!(3));
    assert!(added[4].get("x").is_none());

    let mut slanted = square_doc();
    let thirty = PatternFields {
        mode: "copy",
        angle_deg: Some(30.0),
        ..PatternFields::default()
    };
    pattern_entities(
        &mut slanted,
        &pattern_step(&sources, thirty),
        &mut counter(),
    );
    let kinds: Vec<&str> = slanted["features"][0]["constraints"].as_array().unwrap()[6..]
        .iter()
        .map(|c| c["kind"].as_str().unwrap())
        .collect();
    assert_eq!(kinds, ["coincident", "fixed"]);
}

#[test]
fn a_cross_sketch_copy_refuses_a_frame_rule_mismatch() {
    let mut doc = json!({
        "features": [
            {
                "id": "sk1", "kind": "sketch", "plane": "?face",
                "entities": [{ "id": "b", "kind": "line" }],
                "initial": { "b": [0, 0, 10, 0] }
            },
            {
                "id": "sk2", "kind": "sketch", "plane": "?face",
                "frame_rule": "legacy", "entities": [], "initial": {}
            }
        ]
    });
    let before = doc.clone();
    let sources = ids(&["b"]);
    let fields = PatternFields {
        mode: "copy",
        translate: Some([10.0, 0.0]),
        ..PatternFields::default()
    };
    pattern_entities(
        &mut doc,
        &PatternStep {
            feature_id: "sk1",
            source_ids: &sources,
            target_feature_id: Some("sk2"),
            fields,
        },
        &mut counter(),
    );
    assert_eq!(doc, before);
}

#[test]
fn a_refused_pattern_writes_nothing() {
    let sources = ids(&["b"]);
    let refused = [
        PatternFields {
            mode: "linear",
            count: Some(201.0),
            pitch: Some(1.0),
            ..PatternFields::default()
        },
        PatternFields {
            mode: "linear",
            count: Some(2.5),
            pitch: Some(1.0),
            ..PatternFields::default()
        },
        PatternFields {
            mode: "linear",
            count: Some(3.0),
            pitch: Some(0.0),
            ..PatternFields::default()
        },
        PatternFields {
            mode: "spiral",
            count: Some(3.0),
            ..PatternFields::default()
        },
        PatternFields {
            mode: "linear",
            count: Some(3.0),
            pitch: Some(1.0),
            center: Some([0.0, 0.0]),
            ..PatternFields::default()
        },
        PatternFields {
            mode: "copy",
            ..PatternFields::default()
        },
        PatternFields {
            mode: "rotate",
            count: Some(5.0),
            angle_deg: Some(90.0),
            ..PatternFields::default()
        },
    ];
    for fields in refused {
        assert!(instance_transforms(&fields, false).is_none(), "{fields:?}");
        let mut doc = square_doc();
        let before = doc.clone();
        pattern_entities(&mut doc, &pattern_step(&sources, fields), &mut counter());
        assert_eq!(doc, before);
    }
}

fn clip(unit: &str) -> Value {
    json!({
        "oversolved": 1, "kind": "sketch-entities", "length_unit": unit,
        "entities": [{ "id": "a", "kind": "line" }, { "id": "c", "kind": "circle", "construction": true }],
        "initial": { "a": [0, 0, 1, 0], "c": [1, 0, 0.5] },
        "constraints": [
            { "id": "len", "kind": "length", "target": "a", "value": 1, "pos": [0.5, 0.25] },
            { "id": "co", "kind": "coincident", "a": "$aend", "b": "$ccenter" },
        ],
    })
}

#[test]
fn paste_converts_units_offsets_and_rewrites_refs() {
    let mut doc = json!({
        "features": [{ "id": "sk", "kind": "sketch", "constraints": [] }],
    });
    paste_sketch_entities(
        &mut doc,
        "sk",
        &clip("inch"),
        Some([10.0, 5.0]),
        &mut counter(),
    )
    .unwrap();
    let s = &doc["features"][0];
    assert_eq!(s["initial"]["id1"], json!([10, 5, 35.4, 5]));
    assert_eq!(s["initial"]["id2"], json!([35.4, 5, 12.7]));
    assert_eq!(
        s["entities"][1],
        json!({ "id": "id2", "kind": "circle", "construction": true })
    );
    assert_eq!(
        s["constraints"][0],
        json!({ "id": "c_length_id3", "kind": "length", "target": "id1", "value": 25.4, "pos": [12.7, 6.35] }),
    );
    assert_eq!(
        s["constraints"][1],
        json!({ "id": "c_coincident_id4", "kind": "coincident", "a": "$id1end", "b": "$id2center" }),
    );
}

#[test]
fn paste_keeps_an_expression_value_and_a_supplement_flag() {
    let mut source = clip("mm");
    source["constraints"][0]["value"] = json!("width/2");
    source["constraints"].as_array_mut().unwrap().push(json!({
        "id": "ang", "kind": "angle", "a": "$a", "b": "$a",
        "value": "width", "supplement": true,
    }));
    let mut doc = sketch_doc(json!({ "id": "sk", "kind": "sketch", "constraints": [] }));
    paste_sketch_entities(&mut doc, "sk", &source, None, &mut counter()).unwrap();
    let constraints = doc["features"][0]["constraints"].as_array().unwrap();
    let length = constraints
        .iter()
        .find(|row| row["kind"] == "length")
        .unwrap();
    assert_eq!(length["value"], "width/2");
    let angle = constraints
        .iter()
        .find(|row| row["kind"] == "angle")
        .unwrap();
    assert_eq!(angle["value"], "width");
    assert_eq!(angle["supplement"], true);
    assert_eq!(doc["features"][0]["initial"]["id1"], json!([0, 0, 1, 0]));
}

#[test]
fn paste_refuses_with_the_toast_sentences() {
    let mut doc = json!({ "features": [{ "id": "pl", "kind": "plane" }] });
    let refusal =
        paste_sketch_entities(&mut doc, "pl", &clip("mm"), None, &mut counter()).unwrap_err();
    assert_eq!(refusal.message, "Open a sketch to paste sketch geometry.");

    let full: Vec<Value> = (0..4095)
        .map(|i| json!({ "id": format!("e{i}"), "kind": "point" }))
        .collect();
    let mut doc = json!({ "features": [{ "id": "sk", "kind": "sketch", "entities": full }] });
    let refusal =
        paste_sketch_entities(&mut doc, "sk", &clip("mm"), None, &mut counter()).unwrap_err();
    assert_eq!(
        refusal.message,
        "would add 2 entities to the 4095 already in sketch 1; the sketch holds at most 4096",
    );

    let mut broken = clip("mm");
    broken["initial"]["a"] = json!([0, 0, 1]);
    let mut doc = sketch_doc(json!({ "id": "sk", "kind": "sketch" }));
    let refusal = paste_sketch_entities(&mut doc, "sk", &broken, None, &mut counter()).unwrap_err();
    assert_eq!(
        refusal.message,
        "Entity a in the clipboard is not valid: its parameters cannot be pasted.",
    );
}

fn row(kind: &str, params: &[f64]) -> SketchRow {
    SketchRow {
        kind: kind.to_string(),
        params: params.to_vec(),
    }
}

#[test]
fn a_dxf_import_rounds_its_rows_and_holds_them_in_one_group() {
    let mut doc = sketch_doc(json!({ "id": "sk", "kind": "sketch" }));
    let rows = [
        row("line", &[0.0, 0.0, 0.351_324_026, 0.0]),
        row("circle", &[1.0, 1.0, 2.0]),
    ];
    import_dxf(&mut doc, "sk", &rows, None, &mut counter());
    let s = &doc["features"][0];
    assert_eq!(s["initial"]["id1"], json!([0, 0, 0.351324, 0]));
    assert_eq!(
        s["constraints"],
        json!([{ "id": "c_group_id3", "kind": "group", "refs": ["$id1", "$id2"] }]),
    );

    let mut plain = sketch_doc(json!({ "id": "sk", "kind": "sketch" }));
    import_dxf(&mut plain, "sk", &rows, Some(false), &mut counter());
    assert!(plain["features"][0].get("constraints").is_none());
}

#[test]
fn an_import_keeps_file_order_past_a_bad_row_and_a_taken_id() {
    let mut doc = sketch_doc(json!({
        "id": "sk", "kind": "sketch",
        "entities": [{ "id": "id2", "kind": "line" }],
        "initial": { "id2": [0, 0, 1, 0] },
    }));
    let rows = [
        row("line", &[0.0, 0.0, 1.0, 0.0]),
        row("circle", &[f64::NAN, 1.0, 2.0]),
        row("circle", &[3.0, 1.0, 2.0]),
        row("line", &[4.0, 0.0, 5.0, 0.0]),
    ];
    import_dxf(&mut doc, "sk", &rows, None, &mut counter());
    let s = &doc["features"][0];
    assert_eq!(
        s["entities"],
        json!([
            { "id": "id2", "kind": "line" },
            { "id": "id1", "kind": "line" },
            { "id": "id3", "kind": "circle" },
            { "id": "id4", "kind": "line" },
        ])
    );
    assert_eq!(s["initial"]["id3"], json!([3, 1, 2]));
    assert_eq!(s["constraints"][0]["refs"], json!(["$id1", "$id3", "$id4"]));
}

#[test]
fn text_rows_land_with_one_block_of_ids_and_a_full_sketch_refuses() {
    let mut doc = sketch_doc(json!({ "id": "sk", "kind": "sketch" }));
    let rows = [
        row("line", &[0.0, 0.0, 1.0, 0.0]),
        row("spline", &[1.0, 0.0, 1.0, 1.0, 0.0, 1.0, 0.0, 0.0]),
    ];
    add_text(&mut doc, "sk", &rows, &mut counter());
    let s = &doc["features"][0];
    assert_eq!(
        s["entities"],
        json!([{ "id": "id1", "kind": "line" }, { "id": "id2", "kind": "spline" }])
    );

    let mut missing = json!({ "features": [] });
    add_text(&mut missing, "sk", &rows, &mut counter());
    assert_eq!(missing, json!({ "features": [] }));
}
