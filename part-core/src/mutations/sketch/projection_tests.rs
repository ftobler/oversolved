//! `add_projected_entity` and `freeze_projection`, on the shapes the
//! TypeScript appliers were tested against.

use std::collections::BTreeMap;

use serde_json::{json, Value};

use crate::load::tables::derive_member_ids;

use super::delete::MaterializedMember;
use super::freeze::{freeze_projection, FreezeMode};
use super::projection::{add_projected_entity, ProjectionAdd};

const FACE: &str = "?9;@body_ex1:flatface";

fn empty_add() -> ProjectionAdd<'static> {
    ProjectionAdd {
        entity_id: None,
        constraint_id: None,
        members: None,
        excluded: None,
        construction: None,
    }
}

fn sketch_doc(sketch: Value) -> Value {
    json!({ "features": [sketch] })
}

fn counter() -> impl FnMut(usize) -> String {
    let mut next = 0;
    move |_| {
        next += 1;
        format!("id{next}")
    }
}

#[test]
fn an_edge_projection_mints_a_held_row_and_suffixes_a_taken_name() {
    let mut doc = sketch_doc(json!({
        "id": "s1", "kind": "sketch",
        "constraints": [{ "id": "proj_id1", "kind": "fixed", "target": "$x" }],
    }));
    let mut mint = counter();
    let add = ProjectionAdd {
        construction: Some(true),
        ..empty_add()
    };
    add_projected_entity(&mut doc, "s1", "line", "@e|edge", &add, &mut mint);
    let s = &doc["features"][0];
    assert_eq!(
        s["entities"],
        json!([{ "id": "id1", "kind": "line", "construction": true }])
    );
    assert_eq!(
        s["constraints"][1],
        json!({ "id": "proj_id1_2", "kind": "projection", "target": "$id1", "source": "@e|edge" }),
    );
    // The same entity id again is a duplicate: nothing more is written.
    let again = ProjectionAdd {
        entity_id: Some("id1"),
        ..empty_add()
    };
    add_projected_entity(&mut doc, "s1", "line", "@e|edge", &again, &mut mint);
    assert_eq!(
        doc["features"][0]["constraints"].as_array().unwrap().len(),
        2
    );
}

#[test]
fn a_face_projection_stores_only_a_derived_member_map() {
    let tokens = vec!["u|aaaa1111".to_string(), "u|bbbb2222".to_string()];
    let members: BTreeMap<String, String> = derive_member_ids("proj_0123abcd", &tokens);
    let mut doc = sketch_doc(json!({ "id": "s1", "kind": "sketch" }));
    let mut mint = |_: usize| -> String { panic!("a face add mints nothing") };
    let excluded = vec![
        "u|bbbb2222".to_string(),
        String::new(),
        "u|bbbb2222".to_string(),
    ];
    let add = ProjectionAdd {
        constraint_id: Some("proj_0123abcd"),
        members: Some(&members),
        excluded: Some(&excluded),
        ..empty_add()
    };
    let report = add_projected_entity(&mut doc, "s1", "", FACE, &add, &mut mint);
    assert_eq!(report["constraintId"], json!("proj_0123abcd"));
    let row = &doc["features"][0]["constraints"][0];
    assert_eq!(row["excluded"], json!(["u|bbbb2222"]));
    assert!(row.get("target").is_none());
    assert_eq!(doc["features"][0]["entities"], json!([]));

    // A forged map under another id is refused, and so is a second pick.
    let mut forged = members.clone();
    forged.insert("u|aaaa1111".to_string(), "other".to_string());
    let bad = ProjectionAdd {
        constraint_id: Some("proj_x"),
        members: Some(&forged),
        ..empty_add()
    };
    assert_eq!(
        add_projected_entity(&mut doc, "s1", "", FACE, &bad, &mut mint),
        Value::Null
    );
    assert_eq!(
        add_projected_entity(&mut doc, "s1", "", FACE, &add, &mut mint),
        Value::Null
    );
    assert_eq!(
        doc["features"][0]["constraints"].as_array().unwrap().len(),
        1
    );
}

#[test]
fn freezing_an_entity_projection_pins_it_and_a_blank_one_is_refused() {
    let held = |initial: Value| {
        sketch_doc(json!({
            "id": "s1", "kind": "sketch",
            "entities": [{ "id": "e1", "kind": "line" }],
            "initial": initial,
            "constraints": [{ "id": "proj_e1", "kind": "projection", "target": "$e1", "source": "@x" }],
        }))
    };
    let mut doc = held(json!({ "e1": [0, 0, 10, 0] }));
    let mut mint = counter();
    freeze_projection(&mut doc, "s1", "e1", FreezeMode::Fixed, None, &mut mint).expect("freezes");
    assert_eq!(
        doc["features"][0]["constraints"],
        json!([{ "id": "c_fixed_id1", "kind": "fixed", "target": "$e1" }]),
    );

    let mut blank = held(json!({ "e1": [0, 0, 0, 0] }));
    let before = blank.clone();
    let refusal = freeze_projection(
        &mut blank,
        "s1",
        "proj_e1",
        FreezeMode::Fixed,
        None,
        &mut mint,
    )
    .expect_err("a default block has no position");
    assert!(
        refusal
            .message
            .contains("projection 1 holds line 1, which has no position"),
        "{}",
        refusal.message
    );
    assert_eq!(blank, before);
}

#[test]
fn freezing_a_face_writes_its_live_rows_and_pins_each() {
    let mut doc = sketch_doc(json!({
        "id": "s1", "kind": "sketch",
        "constraints": [{
            "id": "proj_f", "kind": "projection", "source": FACE,
            "members": { "u|a": "m1", "u|b": "m2" }, "excluded": ["u|b"],
        }],
    }));
    let rows = vec![
        MaterializedMember {
            id: "m1".into(),
            kind: "line".into(),
            params: vec![0.0, 0.0, 1.0, 0.0],
        },
        MaterializedMember {
            id: "m2".into(),
            kind: "line".into(),
            params: vec![0.0; 4],
        },
    ];
    let mut mint = counter();
    freeze_projection(
        &mut doc,
        "s1",
        "m1",
        FreezeMode::Fixed,
        Some(&rows),
        &mut mint,
    )
    .expect("freezes");
    let s = &doc["features"][0];
    assert_eq!(s["entities"], json!([{ "id": "m1", "kind": "line" }]));
    assert_eq!(
        s["constraints"],
        json!([{ "id": "c_fixed_id1", "kind": "fixed", "target": "$m1" }])
    );

    let mut empty = sketch_doc(json!({
        "id": "s1", "kind": "sketch",
        "constraints": [{ "id": "proj_f", "kind": "projection", "source": FACE, "members": { "u|a": "m1" } }],
    }));
    let refusal = freeze_projection(
        &mut empty,
        "s1",
        "proj_f",
        FreezeMode::Free,
        None,
        &mut mint,
    )
    .expect_err("no rows to freeze");
    assert!(
        refusal.message.contains("has no solved member rows"),
        "{}",
        refusal.message
    );
}
