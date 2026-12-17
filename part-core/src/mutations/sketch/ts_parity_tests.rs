//! Regressions where the first port of a sketch reducer parted from the
//! TypeScript applier it replaced; each test names the TypeScript behaviour.

use serde_json::{json, Map, Value};

use super::fit_spline::add_fit_spline;
use super::geometry::arc_endpoint_drag;
use super::{move_entity, move_vertex, resize_circle, toggle_construction};
use crate::mutations::PartMutation;

fn sketch(entities: Value, initial: Value) -> Value {
    json!({ "features": [{
        "id": "s1", "kind": "sketch", "entities": entities, "initial": initial,
    }] })
}

fn solved(frame: Value) -> Map<String, Value> {
    frame.as_object().cloned().expect("a frame object")
}

#[test]
fn a_short_arc_or_ellipse_block_is_a_no_op_not_a_panic() {
    // TypeScript read the missing slots as NaN and the size check refused.
    let mut arc = sketch(
        json!([{ "id": "a1", "kind": "arc" }]),
        json!({ "a1": [0, 0, 2] }),
    );
    let before = arc.clone();
    move_vertex(&mut arc, "s1", "a1", "start", [1.0, 1.0], None);
    assert_eq!(arc, before);

    let mut ellipse = sketch(
        json!([{ "id": "e1", "kind": "ellipse" }]),
        json!({ "e1": [0, 0, 3] }),
    );
    let before = ellipse.clone();
    move_vertex(&mut ellipse, "s1", "e1", "major1", [4.0, 0.0], None);
    assert_eq!(ellipse, before);
}

#[test]
fn the_solved_frame_is_adopted_even_when_the_named_row_is_gone() {
    let frame = solved(json!({ "l1": [1, 1, 11, 1] }));
    let fresh = || {
        sketch(
            json!([{ "id": "l1", "kind": "line" }]),
            json!({ "l1": [0, 0, 10, 0] }),
        )
    };

    // Adoption stores rounded floats; JSON reads `1.0` and `1` as one number.
    let l1 = |doc: &Value| -> Vec<f64> {
        doc["features"][0]["initial"]["l1"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_f64().unwrap())
            .collect()
    };
    let adopted = vec![1.0, 1.0, 11.0, 1.0];

    let mut moved = fresh();
    move_entity(&mut moved, "s1", "ghost", [1.0, 0.0], Some(&frame));
    assert_eq!(l1(&moved), adopted);

    let mut dropped = fresh();
    move_vertex(
        &mut dropped,
        "s1",
        "ghost",
        "start",
        [5.0, 5.0],
        Some(&frame),
    );
    assert_eq!(l1(&dropped), adopted);

    let mut resized = fresh();
    resize_circle(&mut resized, "s1", "ghost", 3.0, Some(&frame));
    assert_eq!(l1(&resized), adopted);
}

#[test]
fn the_first_feature_of_an_id_decides_even_when_a_later_one_is_a_sketch() {
    // `findSketchFeature` took the first id match, then required a sketch.
    let mut doc = json!({ "features": [
        { "id": "s1", "kind": "extrude" },
        { "id": "s1", "kind": "sketch", "entities": [{ "id": "l1", "kind": "line" }] },
    ] });
    let before = doc.clone();
    toggle_construction(&mut doc, &["entity:s1:l1".to_string()]);
    assert_eq!(doc, before);
}

#[test]
fn a_truthy_non_boolean_construction_flag_counts_as_on() {
    for flag in [json!(1), json!("yes"), json!([])] {
        let mut doc = sketch(
            json!([{ "id": "l1", "kind": "line", "construction": flag }]),
            json!({}),
        );
        toggle_construction(&mut doc, &["entity:s1:l1".to_string()]);
        assert!(
            doc["features"][0]["entities"][0]
                .get("construction")
                .is_none(),
            "{flag} should toggle off"
        );
    }
    let mut zero = sketch(
        json!([{ "id": "l1", "kind": "line", "construction": 0 }]),
        json!({}),
    );
    toggle_construction(&mut zero, &["entity:s1:l1".to_string()]);
    assert_eq!(zero["features"][0]["entities"][0]["construction"], true);
}

#[test]
fn a_fit_spline_added_under_a_taken_id_leaves_the_older_row_alone() {
    let mut doc = sketch(
        json!([{ "id": "sp", "kind": "fit_spline", "handles": "both" }]),
        json!({}),
    );
    let mut mint = |_: usize| -> String { panic!("a given id mints nothing") };
    let eid = add_fit_spline(
        &mut doc,
        "s1",
        &[0.0, 0.0, 5.0, 0.0],
        Some("sp"),
        false,
        None,
        None,
        &mut mint,
    );
    assert_eq!(eid.as_deref(), Some("sp"));
    let rows = doc["features"][0]["entities"].as_array().unwrap();
    assert_eq!(rows[0]["handles"], json!("both"));
    assert!(rows[1].get("handles").is_none());
}

#[test]
fn a_set_fit_spline_handle_without_its_handle_key_is_unreadable() {
    let absent = json!({
        "type": "set_fit_spline_handle", "featureId": "s1", "entityId": "sp", "end": "start",
    });
    assert!(serde_json::from_value::<PartMutation>(absent).is_err());
    let removal = json!({
        "type": "set_fit_spline_handle", "featureId": "s1", "entityId": "sp", "end": "start",
        "handle": null,
    });
    assert!(serde_json::from_value::<PartMutation>(removal).is_ok());
}

#[test]
fn an_arc_drag_on_a_negative_half_turn_rounds_like_math_round() {
    // (0 - 180) / 360 = -0.5: Math.round gives -0 and keeps 180; a Rust
    // `round` would give -1 and store -180.
    let (index, radius, angle) =
        arc_endpoint_drag(&[0.0, 0.0, 1.0, 0.0, 90.0], "start", [-1.0, 0.0])
            .expect("an endpoint key");
    assert_eq!((index, radius), (3, 1.0));
    assert_eq!(angle, 180.0);
}
