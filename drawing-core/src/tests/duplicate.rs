//! `duplicate_feature`: a base view or a note is copied whole, shifted and kept
//! inside the frame; every other kind is refused and nothing else is copied.

use doc_core::session::Session;
use serde_json::{json, Value};

use super::{
    assert_doc, base_view_feature, doc_value, document, exec_ok, ids, note_feature,
    projected_feature, refusal, sheet_feature, DrawingSession,
};
use crate::context::DrawingContext;
use crate::doc::DrawingDoc;

/// A base view with every optional def field set, renamed and hidden, with a
/// projected child, a view note with a leader, a sheet note, a section, a
/// detail, a dimension and a centre mark on it.
fn full_view() -> Value {
    json!({
        "kind": "base_view",
        "id": "v1",
        "label": "Front",
        "visible": false,
        "base_view": {
            "sheet": "s1",
            "source": {"doc_id": "asm-demo", "kind": "assembly"},
            "orientation": {"named": "front"},
            "scale": [1, 2],
            "at": [100.0, 100.0],
            "label_offset": [30.0, -45.0],
            "hidden_lines": true,
            "tangent_edges": "thin",
            "algo": "exact",
            "bodies": ["b1", "b2"],
            "instances": ["top/arm"]
        }
    })
}

fn leader_note() -> Value {
    json!({
        "kind": "note",
        "id": "n1",
        "label": "Callout",
        "note": {
            "attach": {"view": "@v1"},
            "at": [12.0, 8.0],
            "text": "4x M6",
            "leader": {"anchor": {"ref": "q1", "role": "whole"}, "at": [3.0, -2.0]}
        }
    })
}

fn family() -> Vec<Value> {
    vec![
        sheet_feature("s1"),
        full_view(),
        projected_feature("v2", "@v1", "above", 60.0),
        json!({
            "kind": "section_view",
            "id": "v3",
            "section_view": {
                "parent": "@v1",
                "line": {"type": "at", "orientation": "vertical", "position": 0.0},
                "from": "right",
                "offset": 80.0,
                "letter": "A"
            }
        }),
        json!({
            "kind": "detail_view",
            "id": "v4",
            "detail_view": {
                "parent": "@v1",
                "center": [0.0, 0.0],
                "radius": 10.0,
                "scale": [2, 1],
                "sheet": "@s1",
                "at": [300.0, 200.0],
                "letter": "B"
            }
        }),
        leader_note(),
        note_feature("n2", json!({"sheet": "@s1"})),
        json!({
            "kind": "dimension",
            "id": "d1",
            "dimension": {
                "view": "@v1",
                "kind": "linear",
                "along": [1.0, 0.0, 0.0],
                "a": {"ref": "q1", "role": "start"},
                "b": {"ref": "q2", "role": "end"},
                "text_at": [0.0, -10.0]
            }
        }),
        json!({
            "kind": "centre_mark",
            "id": "m1",
            "centre_mark": {"view": "@v1", "anchor": {"ref": "q3", "role": "center"}}
        }),
    ]
}

fn session_with(features: Vec<Value>) -> DrawingSession {
    let doc: DrawingDoc =
        serde_json::from_value(document(features)).expect("the fixture document parses");
    Session::new(doc, DrawingContext::standard(), 7)
}

fn duplicate(target: &str, id: &str, offset: [f64; 2]) -> Value {
    json!({"type": "duplicate_feature", "target": target, "id": id, "offset": offset})
}

/// The stored copy, read back by id.
fn feature_of(session: &DrawingSession, id: &str) -> Value {
    doc_value(session)["features"]
        .as_array()
        .expect("features are a list")
        .iter()
        .find(|feature| feature["id"] == id)
        .cloned()
        .unwrap_or_else(|| panic!("{id} is in the document"))
}

#[test]
fn a_base_view_copies_every_def_field_and_nothing_else() {
    let mut session = session_with(family());
    let applied = exec_ok(&mut session, duplicate("@v1", "v9", [20.0, -20.0]));
    assert_eq!(applied.created, ["v9"]);

    let mut expected = full_view();
    expected["id"] = json!("v9");
    expected["label"] = json!("Front 2");
    expected.as_object_mut().unwrap().remove("visible");
    expected["base_view"]["at"] = json!([120.0, 80.0]);
    assert_eq!(feature_of(&session, "v9"), expected);

    // Appended as the one new feature: no child view and no annotation of the
    // original came with it.
    let mut features = family();
    features.push(expected);
    assert_doc(&session, document(features));
}

#[test]
fn a_copy_near_the_frame_edge_is_clamped_inside_it() {
    // A3 landscape ISO: 420 x 297 paper with an even 10 mm frame.
    let mut view = base_view_feature("v1", "@s1");
    view["base_view"]["at"] = json!([400.0, 15.0]);
    let mut session = session_with(vec![sheet_feature("s1"), view]);
    exec_ok(&mut session, duplicate("@v1", "v9", [20.0, -20.0]));
    assert_eq!(
        feature_of(&session, "v9")["base_view"]["at"],
        json!([410.0, 10.0])
    );
}

#[test]
fn the_clamp_follows_the_standard_and_the_orientation() {
    // A4 portrait ANSI: 210 x 297 paper with the A format's 6.35 mm margin.
    let mut sheet = sheet_feature("s1");
    sheet["sheet"]["size"] = json!("A4");
    sheet["sheet"]["orientation"] = json!("portrait");
    let mut view = base_view_feature("v1", "@s1");
    view["base_view"]["at"] = json!([200.0, 10.0]);
    let mut doc = document(vec![sheet, view]);
    doc["standard"] = json!("ansi");
    let doc: DrawingDoc = serde_json::from_value(doc).expect("the fixture document parses");
    let mut session = Session::new(doc, DrawingContext::standard(), 7);
    exec_ok(&mut session, duplicate("@v1", "v9", [20.0, -20.0]));
    assert_eq!(
        feature_of(&session, "v9")["base_view"]["at"],
        json!([210.0 - 6.35, 6.35])
    );
}

#[test]
fn a_refused_minted_copy_leaves_the_id_source_alone() {
    let mut session = session_with(family());
    let index = session.id_index();
    for target in ["@s1", "@v2", "@nope"] {
        refusal(
            &mut session,
            json!({"type": "duplicate_feature", "target": target, "offset": [20.0, -20.0]}),
        );
        assert_eq!(session.id_index(), index, "{target}");
    }
}

#[test]
fn a_view_note_copies_text_target_and_leader() {
    let mut session = session_with(family());
    exec_ok(&mut session, duplicate("@n1", "n9", [20.0, -20.0]));
    let mut expected = leader_note();
    expected["id"] = json!("n9");
    expected.as_object_mut().unwrap().remove("label");
    expected["note"]["at"] = json!([32.0, -12.0]);
    assert_eq!(feature_of(&session, "n9"), expected);
}

#[test]
fn a_view_note_is_not_clamped_to_the_frame() {
    // View-local coordinates: (-15, -15) next to its view is a fine place.
    let mut session = session_with(family());
    exec_ok(&mut session, duplicate("@n1", "n9", [-27.0, -23.0]));
    assert_eq!(
        feature_of(&session, "n9")["note"]["at"],
        json!([-15.0, -15.0])
    );
}

#[test]
fn a_sheet_note_is_clamped_to_the_frame() {
    let mut session = session_with(family());
    exec_ok(&mut session, duplicate("@n2", "n9", [20.0, -20.0]));
    assert_eq!(
        feature_of(&session, "n9")["note"]["at"],
        json!([30.0, 10.0])
    );
}

#[test]
fn a_free_tip_moves_with_its_copy_by_the_clamped_shift() {
    let mut session = session_with(family());
    // The sheet note sits on the frame's lower edge, so only x can move.
    exec_ok(&mut session, duplicate("@n2", "n9", [20.0, -20.0]));
    assert_eq!(
        feature_of(&session, "n9")["note"]["leader"],
        json!({"at": [20.0, 0.0]})
    );
}

#[test]
fn a_text_copies_and_stays_on_the_sheet() {
    let mut features = family();
    features.push(super::text_feature("t1", json!({"sheet": "@s1"})));
    let mut session = session_with(features);
    exec_ok(&mut session, duplicate("@t1", "t9", [20.0, -20.0]));
    let mut expected = super::text_feature("t9", json!({"sheet": "@s1"}));
    expected["text"]["at"] = json!([30.0, 10.0]);
    assert_eq!(feature_of(&session, "t9"), expected);
}

#[test]
fn a_minted_copy_gets_a_fresh_id() {
    let mut session = session_with(family());
    let applied = exec_ok(
        &mut session,
        json!({"type": "duplicate_feature", "target": "@v1", "offset": [20.0, -20.0]}),
    );
    assert_eq!(applied.created.len(), 1);
    assert_eq!(ids(&session).last(), Some(&applied.created[0]));
    assert_ne!(applied.created[0], "v1");
}

#[test]
fn every_other_kind_is_refused_by_name() {
    let mut session = session_with(family());
    for target in ["@s1", "@v2", "@v3", "@v4", "@d1", "@m1"] {
        assert_eq!(
            refusal(&mut session, duplicate(target, "x9", [20.0, -20.0])),
            "only a base view, a note or a text can be duplicated",
            "{target}"
        );
    }
}

#[test]
fn an_unknown_target_a_taken_id_and_a_bad_offset_are_refused() {
    let mut session = session_with(family());
    assert_eq!(
        refusal(&mut session, duplicate("@nope", "x9", [20.0, -20.0])),
        "that feature is not in the drawing"
    );
    assert_eq!(
        refusal(&mut session, duplicate("@v1", "n2", [20.0, -20.0])),
        "a feature with that id already exists"
    );
    let mutation: crate::mutations::DrawingMutation =
        crate::mutations::DrawingMutation::DuplicateFeature {
            target: "@v1".to_string(),
            id: None,
            offset: [f64::NAN, 0.0],
        };
    let before = doc_core::hash::doc_hash_of(session.doc());
    let error = session
        .execute(&mutation)
        .expect_err("a NaN offset is refused");
    assert_eq!(error.message, "the duplicate offset must be a finite point");
    assert_eq!(doc_core::hash::doc_hash_of(session.doc()), before);
}

#[test]
fn a_duplicate_is_one_undo_entry() {
    let mut session = session_with(family());
    let before = doc_core::hash::doc_hash_of(session.doc());
    exec_ok(&mut session, duplicate("@v1", "v9", [20.0, -20.0]));
    let after = doc_core::hash::doc_hash_of(session.doc());
    assert_eq!(
        session.undo_labels().last().map(String::as_str),
        Some("duplicate feature")
    );
    assert!(session.undo());
    assert_eq!(doc_core::hash::doc_hash_of(session.doc()), before);
    assert!(!session.can_undo(), "the copy was the only entry");
    assert!(session.redo());
    assert_eq!(doc_core::hash::doc_hash_of(session.doc()), after);
}
