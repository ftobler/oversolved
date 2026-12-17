//! Creation-time `construction` on the draw-tool add mutations: every entity a
//! step writes carries the flag when true, and the key stays absent otherwise
//! (an n-gon's circumcircle is always construction, its own helper rule).

use serde_json::{json, Value};

use crate::mutations::{PartContext, PartMutation};

fn sketch_doc() -> Value {
    json!({
        "features": [{
            "id": "sk", "kind": "sketch",
            "entities": [], "initial": {}, "constraints": [],
        }],
    })
}

fn apply(doc: &mut Value, payload: Value) -> Value {
    let mutation: PartMutation = serde_json::from_value(payload).expect("the payload deserialises");
    let mut next = 0;
    let mut mint = |_: usize| {
        next += 1;
        format!("id{next}")
    };
    mutation
        .apply_with_ids(doc, &PartContext::default(), &mut mint)
        .expect("the mutation applies")
}

fn entities(doc: &Value) -> &Vec<Value> {
    doc["features"][0]["entities"].as_array().expect("entities")
}

fn has_construction(row: &Value) -> bool {
    row.get("construction") == Some(&Value::Bool(true))
}

#[test]
fn add_entity_marks_the_row_only_when_construction_is_true() {
    let mut plain = sketch_doc();
    apply(
        &mut plain,
        json!({
            "type": "add_entity", "featureId": "sk", "kind": "line",
            "params": [0, 0, 10, 0], "entityId": "l1",
        }),
    );
    assert!(!has_construction(&entities(&plain)[0]));
    assert!(entities(&plain)[0].get("construction").is_none());

    let mut flagged = sketch_doc();
    apply(
        &mut flagged,
        json!({
            "type": "add_entity", "featureId": "sk", "kind": "line",
            "params": [0, 0, 10, 0], "entityId": "l1", "construction": true,
        }),
    );
    assert!(has_construction(&entities(&flagged)[0]));

    let mut fit_plain = sketch_doc();
    apply(
        &mut fit_plain,
        json!({
            "type": "add_entity", "featureId": "sk", "kind": "fit_spline",
            "params": [0, 0, 10, 5, 20, 0], "entityId": "sp1",
        }),
    );
    assert!(entities(&fit_plain)[0].get("construction").is_none());

    let mut fit_flagged = sketch_doc();
    apply(
        &mut fit_flagged,
        json!({
            "type": "add_entity", "featureId": "sk", "kind": "fit_spline",
            "params": [0, 0, 10, 5, 20, 0], "entityId": "sp1", "construction": true,
        }),
    );
    assert!(has_construction(&entities(&fit_flagged)[0]));
}

#[test]
fn add_entity_with_constraint_marks_the_row_only_when_construction_is_true() {
    let base = |construction: Option<bool>| {
        let mut payload = json!({
            "type": "add_entity_with_constraint", "featureId": "sk", "kind": "line",
            "params": [0, 0, 10, 0], "vertexKey": "start", "constraintKind": "coincident",
            "snapVertexId": "@builtin_origin", "entityId": "l1",
        });
        if let Some(value) = construction {
            payload["construction"] = json!(value);
        }
        payload
    };

    let mut plain = sketch_doc();
    apply(&mut plain, base(None));
    assert!(entities(&plain)[0].get("construction").is_none());

    let mut flagged = sketch_doc();
    apply(&mut flagged, base(Some(true)));
    assert!(has_construction(&entities(&flagged)[0]));

    let mut fit_flagged = sketch_doc();
    apply(
        &mut fit_flagged,
        json!({
            "type": "add_entity_with_constraint", "featureId": "sk", "kind": "fit_spline",
            "params": [0, 0, 10, 5, 20, 0], "vertexKey": "start",
            "constraintKind": "coincident", "snapVertexId": "@builtin_origin",
            "entityId": "sp1", "construction": true,
        }),
    );
    assert!(has_construction(&entities(&fit_flagged)[0]));
}

#[test]
fn add_rect_marks_all_four_lines_only_when_construction_is_true() {
    let mut plain = sketch_doc();
    apply(
        &mut plain,
        json!({
            "type": "add_rect", "featureId": "sk",
            "p0": [0, 0], "p1": [10, 5],
        }),
    );
    assert_eq!(entities(&plain).len(), 4);
    assert!(entities(&plain)
        .iter()
        .all(|row| row.get("construction").is_none()));

    let mut flagged = sketch_doc();
    apply(
        &mut flagged,
        json!({
            "type": "add_rect", "featureId": "sk",
            "p0": [0, 0], "p1": [10, 5], "construction": true,
        }),
    );
    assert_eq!(entities(&flagged).len(), 4);
    assert!(entities(&flagged).iter().all(has_construction));
}

#[test]
fn add_center_rect_marks_the_lines_and_helper_point_only_when_construction_is_true() {
    let mut plain = sketch_doc();
    apply(
        &mut plain,
        json!({
            "type": "add_center_rect", "featureId": "sk",
            "center": [0, 0], "corner": [4, 2],
        }),
    );
    assert_eq!(entities(&plain).len(), 5);
    assert!(entities(&plain)
        .iter()
        .all(|row| row.get("construction").is_none()));

    let mut flagged = sketch_doc();
    apply(
        &mut flagged,
        json!({
            "type": "add_center_rect", "featureId": "sk",
            "center": [0, 0], "corner": [4, 2], "construction": true,
        }),
    );
    assert_eq!(entities(&flagged).len(), 5);
    assert!(entities(&flagged).iter().all(has_construction));
}

#[test]
fn add_ngon_marks_its_sides_and_circumcircle_when_construction_is_true() {
    let mut plain = sketch_doc();
    apply(
        &mut plain,
        json!({
            "type": "add_ngon", "featureId": "sk",
            "center": [0, 0], "corner": [5, 0], "sides": 6,
        }),
    );
    let rows = entities(&plain);
    assert_eq!(rows.len(), 7);
    assert!(rows[..6]
        .iter()
        .all(|row| row.get("construction").is_none()));
    assert!(has_construction(&rows[6]));

    let mut flagged = sketch_doc();
    apply(
        &mut flagged,
        json!({
            "type": "add_ngon", "featureId": "sk",
            "center": [0, 0], "corner": [5, 0], "sides": 6, "construction": true,
        }),
    );
    let rows = entities(&flagged);
    assert_eq!(rows.len(), 7);
    assert!(rows.iter().all(has_construction));
}

#[test]
fn add_three_point_arc_marks_the_arc_only_when_construction_is_true() {
    let mut plain = sketch_doc();
    apply(
        &mut plain,
        json!({
            "type": "add_three_point_arc", "featureId": "sk",
            "start": [0, 1], "through": [1, 1.5], "end": [2, 1],
        }),
    );
    assert!(entities(&plain)[0].get("construction").is_none());

    let mut flagged = sketch_doc();
    apply(
        &mut flagged,
        json!({
            "type": "add_three_point_arc", "featureId": "sk",
            "start": [0, 1], "through": [1, 1.5], "end": [2, 1],
            "construction": true,
        }),
    );
    assert!(has_construction(&entities(&flagged)[0]));
}
