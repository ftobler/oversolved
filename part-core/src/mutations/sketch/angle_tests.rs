//! The angle row's authored wedge: `value` is the number the label shows and
//! `supplement` says the solve reads `180 - value`. Geometry never re-derives
//! the wedge; only placement and a label drag decide it.

use serde_json::{json, Value};

use super::{set_constraint_driven, set_constraint_pos, set_constraint_value};
use crate::mutations::ConstraintValue;

/// Line a is the repro's top edge, line b runs from the top-left corner down
/// to the right edge at `b_end_y` (15 - 30 tan theta for theta below a).
fn repro_doc(b_end_y: f64, row: Value) -> Value {
    json!({
        "features": [{
            "id": "Sketch1",
            "kind": "sketch",
            "initial": {
                "a": [-15, 15, 15, 15],
                "b": [-15, 15, 15, b_end_y],
            },
            "entities": [{ "id": "a", "kind": "line" }, { "id": "b", "kind": "line" }],
            "constraints": [row],
        }],
    })
}

fn repro_row() -> Value {
    json!({
        "id": "c_angle", "kind": "angle", "a": "$a", "b": "$b",
        "value": 15, "sign": -1, "pos": [33.977096, -5.005867],
    })
}

fn row(doc: &Value) -> &Value {
    &doc["features"][0]["constraints"][0]
}

fn bake_b_end(doc: &mut Value, theta_deg: f64) {
    let y = 15.0 - 30.0 * theta_deg.to_radians().tan();
    doc["features"][0]["initial"]["b"] = json!([-15, 15, 15, y]);
}

fn set_value(doc: &mut Value, value: ConstraintValue) {
    set_constraint_value(doc, "Sketch1", "c_angle", &value, None).unwrap();
}

#[test]
fn typing_2_then_20_into_the_live_box_stores_20() {
    let mut doc = repro_doc(6.961524, repro_row());
    set_value(&mut doc, ConstraintValue::Number(2.0));
    assert_eq!(row(&doc)["value"], 2.0);
    // The live solve bakes line b at the 2 degree state; the label at -8.4
    // degrees now sits outside the narrow wedge, which must not matter.
    bake_b_end(&mut doc, 2.0);
    set_value(&mut doc, ConstraintValue::Number(20.0));
    assert_eq!(row(&doc)["value"], 20.0);
    assert!(row(&doc).get("supplement").is_none());
}

#[test]
fn an_expression_typed_after_the_geometry_moved_keeps_its_text_and_wedge() {
    let mut doc = repro_doc(6.961524, repro_row());
    set_value(&mut doc, ConstraintValue::Number(2.0));
    bake_b_end(&mut doc, 2.0);
    set_value(&mut doc, ConstraintValue::Expr("10*2".into()));
    assert_eq!(row(&doc)["value"], "10*2");
    assert!(row(&doc).get("supplement").is_none());
}

#[test]
fn a_value_edit_never_touches_the_flag() {
    let mut flagged = repro_row();
    flagged["supplement"] = json!(true);
    flagged["value"] = json!(165);
    let mut doc = repro_doc(6.961524, flagged);
    set_value(&mut doc, ConstraintValue::Number(150.0));
    assert_eq!(row(&doc)["value"], 150.0);
    assert_eq!(row(&doc)["supplement"], true);
    set_value(&mut doc, ConstraintValue::Expr("width".into()));
    assert_eq!(row(&doc)["value"], "width");
    assert_eq!(row(&doc)["supplement"], true);
}

#[test]
fn dragging_the_label_into_the_other_pair_flips_the_flag_and_the_number() {
    let mut doc = repro_doc(6.961524, repro_row());
    // Straight up from the vertex: between line a (0 deg) and b's back ray
    // (165 deg), a supplement wedge.
    set_constraint_pos(&mut doc, "Sketch1", "c_angle", [0.0, 10.0]);
    assert_eq!(row(&doc)["supplement"], true);
    assert_eq!(row(&doc)["value"], 165.0);
    assert_eq!(row(&doc)["pos"], json!([0, 10]));
    // Moving within the pair leaves both alone.
    set_constraint_pos(&mut doc, "Sketch1", "c_angle", [-1.0, -10.0]);
    assert_eq!(row(&doc)["supplement"], true);
    assert_eq!(row(&doc)["value"], 165.0);
    // Back into the narrow wedge.
    set_constraint_pos(&mut doc, "Sketch1", "c_angle", [30.0, -4.0]);
    assert!(row(&doc).get("supplement").is_none());
    assert_eq!(row(&doc)["value"], 15.0);
}

#[test]
fn dragging_an_expression_label_across_wraps_and_unwraps_its_text() {
    let mut expr = repro_row();
    expr["value"] = json!("width/2");
    let mut doc = repro_doc(6.961524, expr);
    set_constraint_pos(&mut doc, "Sketch1", "c_angle", [0.0, 10.0]);
    assert_eq!(row(&doc)["supplement"], true);
    assert_eq!(row(&doc)["value"], "180 - (width/2)");
    set_constraint_pos(&mut doc, "Sketch1", "c_angle", [30.0, -4.0]);
    assert!(row(&doc).get("supplement").is_none());
    assert_eq!(row(&doc)["value"], "width/2");
}

#[test]
fn a_label_drag_on_a_row_whose_lines_do_not_resolve_only_moves_it() {
    let mut doc = repro_doc(6.961524, repro_row());
    doc["features"][0]["initial"]["b"] = json!([-15, 15, 15, 15]);
    set_constraint_pos(&mut doc, "Sketch1", "c_angle", [0.0, 10.0]);
    assert!(row(&doc).get("supplement").is_none());
    assert_eq!(row(&doc)["value"], 15);
}

#[test]
fn a_driven_round_trip_keeps_the_flag_and_stores_the_shown_number() {
    let mut flagged = repro_row();
    flagged["supplement"] = json!(true);
    flagged["value"] = json!(165);
    let mut doc = repro_doc(6.961524, flagged);
    set_constraint_driven(&mut doc, "Sketch1", "c_angle", true, Some(165.0)).unwrap();
    assert_eq!(row(&doc)["supplement"], true);
    assert_eq!(row(&doc)["value"], 165.0);
    bake_b_end(&mut doc, 20.0);
    set_constraint_driven(&mut doc, "Sketch1", "c_angle", false, Some(160.0)).unwrap();
    assert_eq!(row(&doc)["supplement"], true);
    assert_eq!(row(&doc)["value"], 160.0);
    assert!(row(&doc).get("driven").is_none());
}
