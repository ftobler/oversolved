//! The cleanup (`remove_dangling_content`) case by case: what holds geometry
//! stays (a broken projection with a position, a dormant face with a usable
//! cast row), what never had any goes with every constraint naming it.

use std::collections::BTreeMap;

use serde_json::{json, Value};

use super::sketch::dangling::remove_dangling_content;
use super::DanglingContent;

fn plan(
    feature: &str,
    projections: &[&str],
    constraints: &[&str],
) -> BTreeMap<String, DanglingContent> {
    let mut plans = BTreeMap::new();
    plans.insert(
        feature.to_string(),
        DanglingContent {
            projections: projections.iter().map(|id| (*id).to_string()).collect(),
            constraints: constraints.iter().map(|id| (*id).to_string()).collect(),
        },
    );
    plans
}

fn sketch_doc(constraints: Value) -> Value {
    json!({
        "version": 10,
        "kind": "part",
        "features": [{
            "id": "sk1",
            "kind": "sketch",
            "entities": [{ "id": "l1", "kind": "line" }],
            "initial": { "l1": [0, 0, 10, 0] },
            "constraints": constraints,
        }],
    })
}

fn constraint_ids(doc: &Value) -> Vec<String> {
    doc["features"][0]["constraints"]
        .as_array()
        .expect("a constraint list")
        .iter()
        .filter_map(|row| row.get("id").and_then(Value::as_str))
        .map(str::to_string)
        .collect()
}

fn constrained(id: &str, kind: &str) -> Value {
    json!({ "id": id, "kind": kind, "a": "$l1", "b": "$l1" })
}

#[test]
fn a_dormant_face_with_nothing_cast_is_removed() {
    let mut doc = sketch_doc(json!([{
        "id": "proj_face",
        "kind": "projection",
        "source": "?face",
        "members": { "u|e_aaaa": "proj_face.aaaaaaaa" },
        "dormant": true
    }]));
    remove_dangling_content(&mut doc, &plan("sk1", &["proj_face"], &[]));
    assert!(constraint_ids(&doc).is_empty());
}

#[test]
fn a_dormant_face_with_a_usable_cast_row_stays() {
    let mut doc = sketch_doc(json!([{
        "id": "proj_face",
        "kind": "projection",
        "source": "?face",
        "members": { "u|e_aaaa": "proj_face.aaaaaaaa" },
        "cast": { "u|e_aaaa": { "kind": "line", "params": [0, 0, 4, 0] } },
        "dormant": true
    }]));
    let before = doc.clone();
    remove_dangling_content(&mut doc, &plan("sk1", &["proj_face"], &[]));
    assert_eq!(doc, before);
}

#[test]
fn a_cast_row_for_an_excluded_member_is_not_usable() {
    // The lowering draws no row for an excluded member, so its cast row alone
    // cannot keep a dormant face alive.
    let mut doc = sketch_doc(json!([{
        "id": "proj_face",
        "kind": "projection",
        "source": "?face",
        "members": {
            "u|e_aaaa": "proj_face.aaaaaaaa",
            "u|e_bbbb": "proj_face.bbbbbbbb",
        },
        "excluded": ["u|e_bbbb"],
        "cast": { "u|e_bbbb": { "kind": "line", "params": [0, 0, 4, 0] } },
        "dormant": true
    }]));
    remove_dangling_content(&mut doc, &plan("sk1", &["proj_face"], &[]));
    assert!(constraint_ids(&doc).is_empty());
}

#[test]
fn a_live_targetless_projection_stays_even_with_an_empty_map() {
    // The schema reserves the targetless form for a face: a live one is the
    // user's wire, and only the explicit delete freezes it.
    let mut doc = sketch_doc(json!([
        { "id": "proj_face", "kind": "projection", "source": "?face", "members": {} },
    ]));
    let before = doc.clone();
    remove_dangling_content(&mut doc, &plan("sk1", &["proj_face"], &[]));
    assert_eq!(doc, before);
}

/// Every row a single projected line can carry, on `l1`.
fn rows_on_l1() -> Vec<Value> {
    vec![
        json!({ "id": "c_join", "kind": "coincident", "a": "$l1end", "b": "$p1xy" }),
        json!({ "id": "c_driven", "kind": "length", "target": "$l1", "value": 10, "driven": true }),
        json!({ "id": "c_hold", "kind": "parallel", "a": "$l1", "b": "$l2", "hold": true }),
        json!({ "id": "c_spare", "kind": "horizontal", "target": "$l2" }),
    ]
}

fn projection(id: &str, target: &str) -> Value {
    json!({ "id": id, "kind": "projection", "target": target, "source": "?edge", "dormant": true })
}

#[test]
fn a_broken_projection_with_geometry_stays_with_its_constraints() {
    let mut rows = vec![projection("proj_l1", "$l1")];
    rows.extend(rows_on_l1());
    let mut doc = sketch_doc(json!(rows));
    let before = doc.clone();
    remove_dangling_content(&mut doc, &plan("sk1", &["proj_l1"], &[]));
    assert_eq!(doc, before);
}

#[test]
fn a_second_projection_on_an_element_goes_alone() {
    let mut rows = vec![projection("proj_l1", "$l1")];
    rows.extend(rows_on_l1());
    let expected = sketch_doc(json!(rows));
    rows.push(projection("proj_again", "$l1"));
    // The first may be broken as well; it still has geometry and stays.
    for flagged in [&["proj_again"][..], &["proj_l1", "proj_again"][..]] {
        let mut doc = sketch_doc(json!(rows));
        remove_dangling_content(&mut doc, &plan("sk1", flagged, &[]));
        assert_eq!(doc, expected);
    }
}

#[test]
fn a_projection_without_geometry_goes_with_its_element_and_constraints() {
    // No stored block, and the default block the old fallback baked, are the
    // two spellings of "never had a position".
    for stored in [None, Some(json!([0, 0, 0, 0]))] {
        let mut rows = vec![projection("proj_l1", "$l1")];
        rows.extend(rows_on_l1());
        rows.push(json!({ "id": "g", "kind": "group", "refs": ["$l2", "$l1", "$l3"] }));
        let mut doc = sketch_doc(json!(rows));
        let sketch = &mut doc["features"][0];
        sketch["entities"] = json!([
            { "id": "l1", "kind": "line" },
            { "id": "l2", "kind": "line" },
            { "id": "l3", "kind": "line" },
            { "id": "p1", "kind": "point" },
        ]);
        sketch["initial"] = json!({ "l2": [0, 1, 5, 1], "l3": [0, 2, 5, 3], "p1": [0, 0] });
        let mut expected = doc.clone();
        if let Some(block) = stored {
            doc["features"][0]["initial"]["l1"] = block;
        }
        remove_dangling_content(&mut doc, &plan("sk1", &["proj_l1"], &[]));
        expected["features"][0]["entities"]
            .as_array_mut()
            .expect("entities")
            .remove(0);
        // The group keeps holding the members that are left.
        expected["features"][0]["constraints"] = json!([
            { "id": "c_spare", "kind": "horizontal", "target": "$l2" },
            { "id": "g", "kind": "group", "refs": ["$l2", "$l3"] },
        ]);
        assert_eq!(doc, expected);
    }
}

#[test]
fn an_unflagged_projection_without_geometry_stays() {
    // One just added has no position before its first solve.
    let mut doc = sketch_doc(json!([projection("proj_new", "$l9")]));
    let before = doc.clone();
    remove_dangling_content(&mut doc, &plan("sk1", &[], &[]));
    assert_eq!(doc, before);
}

#[test]
fn a_dead_face_takes_the_constraints_on_its_member_ids() {
    let mut doc = sketch_doc(json!([
        {
            "id": "proj_face",
            "kind": "projection",
            "source": "?face",
            "members": {
                "u|e_aaaa": "proj_face.aaaaaaaa",
                "u|e_bbbb": "proj_face.bbbbbbbb"
            },
            "dormant": true
        },
        { "id": "c_member", "kind": "coincident", "a": "$l1start", "b": "$proj_face.aaaaaaaa" },
        { "id": "c_member_point", "kind": "coincident", "a": "$l1end", "b": "$proj_face.bbbbbbbbstart" },
        {
            "id": "c_member_driven",
            "kind": "line_distance",
            "a": "$proj_face.aaaaaaaa",
            "b": "$l1",
            "value": 3,
            "driven": true
        },
        {
            "id": "c_member_held",
            "kind": "horizontal",
            "a": "$proj_face.bbbbbbbb",
            "b": "$l1",
            "hold": true
        },
        { "id": "c_keep", "kind": "vertical", "target": "$l1" },
    ]));
    remove_dangling_content(&mut doc, &plan("sk1", &["proj_face"], &[]));
    assert_eq!(constraint_ids(&doc), ["c_keep"]);
}

#[test]
fn a_superfluous_row_still_goes_and_a_held_or_driven_one_stays() {
    let mut doc = sketch_doc(json!([
        constrained("c_super", "horizontal"),
        {
            "id": "c_held",
            "kind": "parallel",
            "a": "$l1",
            "b": "$l1",
            "hold": true
        },
        json!({ "id": "c_driven", "kind": "length", "target": "$l1", "value": 4, "driven": true }),
        constrained("c_keep", "vertical"),
    ]));
    remove_dangling_content(
        &mut doc,
        &plan("sk1", &[], &["c_super", "c_held", "c_driven"]),
    );
    assert_eq!(constraint_ids(&doc), ["c_held", "c_driven", "c_keep"]);
}

#[test]
fn a_nary_refs_array_is_swept_too() {
    let mut doc = sketch_doc(json!([
        {
            "id": "proj_face",
            "kind": "projection",
            "source": "?face",
            "members": { "u|e_aaaa": "proj_face.aaaaaaaa" },
            "dormant": true
        },
        {
            "id": "c_ngon",
            "kind": "equal_length",
            "refs": ["$proj_face.aaaaaaaa", "$l1"]
        },
        { "id": "c_keep", "kind": "vertical", "target": "$l1" },
    ]));
    remove_dangling_content(&mut doc, &plan("sk1", &["proj_face"], &[]));
    assert_eq!(constraint_ids(&doc), ["c_keep"]);
}
