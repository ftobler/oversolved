//! The cleanup sweep (`remove_dangling_content`) on the shapes the TypeScript
//! `applyRemoveDanglingContent` was tested against: a dormant face with nothing
//! cast is dead and goes, a dormant face with a usable cast row stays, and the
//! constraints that named a removed projection go with it.

use std::collections::BTreeMap;

use serde_json::{json, Value};

use super::{remove_dangling_content, DanglingContent};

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

#[test]
fn a_flagged_single_entity_projection_is_removed_with_its_constraints() {
    let mut doc = sketch_doc(json!([
        { "id": "proj_held", "kind": "projection", "target": "$l1", "source": "?edge" },
        { "id": "c_on_held", "kind": "coincident", "a": "$l1end", "b": "$p1start" },
        {
            "id": "c_driven",
            "kind": "length",
            "target": "$l1",
            "value": 4,
            "driven": true
        },
        {
            "id": "c_held_row",
            "kind": "parallel",
            "a": "$l1",
            "b": "$p1",
            "hold": true
        },
        { "id": "c_spare", "kind": "horizontal", "target": "$p1" },
    ]));
    remove_dangling_content(&mut doc, &plan("sk1", &["proj_held"], &[]));
    // Every row naming the removed target went, driven and held included; an
    // unrelated row on another entity is untouched.
    assert_eq!(constraint_ids(&doc), ["c_spare"]);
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
