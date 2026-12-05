//! The delete and fit-spline reducers, pinned on the document shapes the
//! TypeScript appliers were tested against.

use serde_json::{json, Value};

use super::delete::{delete, MaterializedMember};
use super::fit_spline::{delete_fit_point, insert_fit_point, set_fit_spline_handle};

fn sketch(doc: &Value) -> &Value {
    &doc["features"][0]
}

fn targets(list: &[&str]) -> Vec<String> {
    list.iter().map(|t| (*t).to_string()).collect()
}

#[test]
fn deleting_an_entity_collects_the_constraints_that_name_it() {
    let mut doc = json!({ "features": [{
        "id": "s1", "kind": "sketch",
        "entities": [{ "id": "l1", "kind": "line" }, { "id": "l10", "kind": "line" }],
        "initial": { "l1": [0, 0, 1, 0], "l10": [0, 1, 1, 1] },
        "constraints": [
            { "id": "c1", "kind": "horizontal", "target": "$l1" },
            { "id": "c2", "kind": "coincident", "a": "$l10start", "b": "$l1end" },
            { "id": "c3", "kind": "horizontal", "target": "$l10" },
        ],
    }]});
    delete(&mut doc, &targets(&["entity:s1:l1"]), None);
    let s = sketch(&doc);
    assert_eq!(s["entities"], json!([{ "id": "l10", "kind": "line" }]));
    assert!(s["initial"].get("l1").is_none());
    // `$l10` is not a vertex of `l1`: the prefix match must not catch it.
    assert_eq!(
        s["constraints"],
        json!([{ "id": "c3", "kind": "horizontal", "target": "$l10" }])
    );
}

#[test]
fn a_group_shrinks_and_a_lone_point_removes_it() {
    let mut doc = json!({ "features": [{
        "id": "s1", "kind": "sketch",
        "entities": [
            { "id": "a", "kind": "line" }, { "id": "b", "kind": "line" }, { "id": "c", "kind": "line" },
        ],
        "initial": {},
        "constraints": [
            { "id": "g1", "kind": "group", "refs": ["$a", "$b", "$c"] },
            { "id": "g2", "kind": "group", "refs": ["$a", "$bstart"] },
        ],
    }]});
    delete(&mut doc, &targets(&["entity:s1:a"]), None);
    let s = sketch(&doc);
    assert_eq!(
        s["constraints"],
        json!([{ "id": "g1", "kind": "group", "refs": ["$b", "$c"] }])
    );
}

#[test]
fn an_ngon_keeps_its_shape_when_its_circle_goes() {
    let mut doc = json!({ "features": [{
        "id": "s1", "kind": "sketch",
        "entities": [{ "id": "circ", "kind": "circle" }],
        "initial": {},
        "constraints": [{ "id": "n1", "kind": "ngon", "refs": ["$x"], "circle": "$circ" }],
    }]});
    delete(&mut doc, &targets(&["entity:s1:circ"]), None);
    assert_eq!(
        sketch(&doc)["constraints"],
        json!([{ "id": "n1", "kind": "ngon", "refs": ["$x"] }]),
    );
}

#[test]
fn a_derived_member_is_excluded_and_a_frozen_projection_writes_its_rows() {
    let mut doc = json!({ "features": [{
        "id": "s1", "kind": "sketch",
        "constraints": [{
            "id": "p1", "kind": "projection", "source": "face:x", "construction": true,
            "members": { "u|e1": "m1", "u|e2": "m2" },
        }],
    }]});
    let rows = vec![
        MaterializedMember {
            id: "m1".into(),
            kind: "line".into(),
            params: vec![0.0, 0.0, 1.0, 0.0],
        },
        MaterializedMember {
            id: "m2".into(),
            kind: "line".into(),
            params: vec![1.0, 0.0, 1.0, 1.0000004],
        },
        MaterializedMember {
            id: "stray".into(),
            kind: "line".into(),
            params: vec![0.0; 4],
        },
    ];
    delete(
        &mut doc,
        &targets(&["entity:s1:m1", "constraint:s1:p1"]),
        Some(&rows),
    );
    let s = sketch(&doc);
    // m1 was excluded by the same press, so only m2 freezes; the stray row is
    // not a member and is never written.
    assert_eq!(
        s["entities"],
        json!([{ "id": "m2", "kind": "line", "construction": true }])
    );
    assert_eq!(s["initial"], json!({ "m2": [1.0, 0.0, 1.0, 1.0] }));
    assert_eq!(s["constraints"], json!([]));
}

#[test]
fn deleting_a_member_alone_records_its_token() {
    let mut doc = json!({ "features": [{
        "id": "s1", "kind": "sketch",
        "constraints": [{ "id": "p1", "kind": "projection", "members": { "u|e1": "m1" } }],
    }]});
    delete(&mut doc, &targets(&["entity:s1:m1"]), None);
    delete(&mut doc, &targets(&["entity:s1:m1"]), None);
    assert_eq!(sketch(&doc)["constraints"][0]["excluded"], json!(["u|e1"]));
}

fn spline_doc(constraints: Value) -> Value {
    json!({ "features": [{
        "id": "s1", "kind": "sketch",
        "entities": [{ "id": "sp", "kind": "fit_spline" }],
        "initial": { "sp": [0, 0, 1, 2, 2, 0, 3, 2, 4, 0] },
        "constraints": constraints,
    }]})
}

#[test]
fn fit_point_deletes_apply_high_to_low_and_renumber() {
    let mut doc = spline_doc(json!([
        { "id": "on1", "kind": "fixed", "target": "$spfit1" },
        { "id": "on3", "kind": "fixed", "target": { "entity": "sp", "point": "fit3" } },
        { "id": "on2", "kind": "fixed", "target": { "role": "x", "ref": "$spfit2" } },
    ]));
    delete(
        &mut doc,
        &targets(&["vertex:s1:sp:fit1", "vertex:s1:sp:fit2"]),
        None,
    );
    let s = sketch(&doc);
    assert_eq!(s["initial"]["sp"], json!([0.0, 0.0, 3.0, 2.0, 4.0, 0.0]));
    assert_eq!(
        s["constraints"],
        json!([{ "id": "on3", "kind": "fixed", "target": { "entity": "sp", "point": "fit1" } }]),
    );
}

#[test]
fn inserting_a_point_shifts_the_refs_at_and_after_it() {
    let mut doc = spline_doc(json!([
        { "id": "a", "kind": "fixed", "target": "$spfit1" },
        { "id": "b", "kind": "fixed", "target": "$spfit2" },
    ]));
    insert_fit_point(&mut doc, "s1", "sp", 2.0, [1.5, 1.0]);
    let s = sketch(&doc);
    assert_eq!(s["initial"]["sp"].as_array().unwrap().len(), 12);
    assert_eq!(s["constraints"][0]["target"], json!("$spfit1"));
    assert_eq!(s["constraints"][1]["target"], json!("$spfit3"));
}

#[test]
fn removing_a_handle_drops_its_constraints() {
    let mut doc = spline_doc(json!([
        { "id": "h", "kind": "fixed", "target": "$spc1" },
        { "id": "k", "kind": "fixed", "target": "$spstart" },
    ]));
    set_fit_spline_handle(&mut doc, "s1", "sp", "start", Some([0.5, 1.0]));
    assert_eq!(sketch(&doc)["entities"][0]["handles"], json!("start"));
    set_fit_spline_handle(&mut doc, "s1", "sp", "start", None);
    let s = sketch(&doc);
    assert!(s["entities"][0].get("handles").is_none());
    assert_eq!(
        s["constraints"],
        json!([{ "id": "k", "kind": "fixed", "target": "$spstart" }])
    );
}

#[test]
fn an_end_point_is_not_a_deletable_fit_point() {
    let mut doc = spline_doc(json!([]));
    let before = doc.clone();
    delete_fit_point(&mut doc, "s1", "sp", 0);
    delete_fit_point(&mut doc, "s1", "sp", 4);
    assert_eq!(doc, before);
}
