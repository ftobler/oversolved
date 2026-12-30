//! The part session's own behaviour tests: the parts of the generic session a
//! part host relies on (placement, the rollback mirror, insert-at, derived
//! writes) and the four session-level reducers.

use serde_json::{json, Value};

use doc_core::document::Document;
use doc_core::refusal::RefusalCode;
use doc_core::session::{BeginOptions, Session, TransactionKind};

use crate::mutations::{PartContext, PartMutation};
use crate::session::PartDocument;

type PartSession = Session<PartDocument, PartMutation>;

fn doc() -> PartDocument {
    PartDocument::new(json!({
        "version": 10,
        "kind": "part",
        "features": [{
            "id": "sk1",
            "kind": "sketch",
            "entities": [{ "id": "l1", "kind": "line" }],
            "initial": { "l1": [0, 0, 10, 0] }
        }]
    }))
}

fn session() -> PartSession {
    Session::new(doc(), PartContext::default(), 7)
}

fn constraints(doc: &PartDocument) -> Vec<Value> {
    doc.as_value()
        .get("features")
        .and_then(Value::as_array)
        .and_then(|features| features.first())
        .and_then(|feature| feature.get("constraints"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

fn add_length(id: &str) -> PartMutation {
    PartMutation::AddConstraint {
        feature_id: "sk1".to_string(),
        kind: "length".to_string(),
        targets: vec!["entity:sk1:l1".to_string()],
        value: Some(crate::mutations::ConstraintValue::Number(10.0)),
        pos: None,
        sign: None,
        linear_axis: None,
        id: Some(id.to_string()),
        driven: None,
        hold: None,
        name: None,
    }
}

fn set_value(id: &str, value: f64) -> PartMutation {
    PartMutation::SetConstraintValue {
        feature_id: "sk1".to_string(),
        constraint_id: id.to_string(),
        value: crate::mutations::ConstraintValue::Number(value),
        rescale_about: None,
    }
}

fn set_value_about(feature_id: &str, id: &str, value: f64, centre: [f64; 2]) -> PartMutation {
    PartMutation::SetConstraintValue {
        feature_id: feature_id.to_string(),
        constraint_id: id.to_string(),
        value: crate::mutations::ConstraintValue::Number(value),
        rescale_about: Some(centre),
    }
}

fn set_constraint_name(feature_id: &str, id: &str, name: &str) -> PartMutation {
    PartMutation::SetConstraintName {
        feature_id: feature_id.to_string(),
        constraint_id: id.to_string(),
        name: Some(name.to_string()),
    }
}

fn rename(feature_id: &str, label: &str) -> PartMutation {
    PartMutation::RenameFeature {
        feature_id: feature_id.to_string(),
        label: label.to_string(),
    }
}

fn rectangle_doc() -> PartDocument {
    PartDocument::new(json!({
        "version": 10,
        "kind": "part",
        "features": [{
            "id": "Sketch1",
            "kind": "sketch",
            "plane": "@builtin_plane_front",
            "entities": [
                { "id": "bottom", "kind": "line" },
                { "id": "right", "kind": "line" },
                { "id": "top", "kind": "line" },
                { "id": "left", "kind": "line" },
            ],
            "initial": {
                "bottom": [0, 0, 31.7, 0],
                "right": [31.7, 0, 31.7, 20],
                "top": [31.7, 20, 0, 20],
                "left": [0, 20, 0, 0],
            },
            "constraints": [
                { "id": "c1", "kind": "coincident", "a": { "entity": "bottom", "point": "end" }, "b": { "entity": "right", "point": "start" } },
                { "id": "c2", "kind": "coincident", "a": { "entity": "right", "point": "end" }, "b": { "entity": "top", "point": "start" } },
                { "id": "c3", "kind": "coincident", "a": { "entity": "top", "point": "end" }, "b": { "entity": "left", "point": "start" } },
                { "id": "c4", "kind": "coincident", "a": { "entity": "left", "point": "end" }, "b": { "entity": "bottom", "point": "start" } },
                { "id": "c5", "kind": "horizontal", "target": { "entity": "bottom" } },
                { "id": "c6", "kind": "vertical", "target": { "entity": "right" } },
                { "id": "origin", "kind": "coincident", "a": { "entity": "bottom", "point": "start" }, "b": "@builtin_origin" },
                {
                    "id": "c9",
                    "kind": "length",
                    "target": { "entity": "bottom" },
                    "value": 31.7,
                    "pos": [2.0, 3.0],
                    "x": 5.0,
                    "y": -2.0,
                },
            ],
        }],
    }))
}

fn initial_of(doc: &PartDocument, feature_id: &str) -> Value {
    doc.as_value()
        .get("features")
        .and_then(Value::as_array)
        .and_then(|features| features.iter().find(|row| row["id"] == json!(feature_id)))
        .and_then(|feature| feature.get("initial"))
        .cloned()
        .expect("the sketch initial block")
}

fn constraint_row(doc: &PartDocument, feature_id: &str, id: &str) -> Value {
    doc.as_value()
        .get("features")
        .and_then(Value::as_array)
        .and_then(|features| features.iter().find(|row| row["id"] == json!(feature_id)))
        .and_then(|feature| feature.get("constraints"))
        .and_then(Value::as_array)
        .and_then(|rows| rows.iter().find(|row| row["id"] == json!(id)))
        .cloned()
        .expect("the constraint row")
}

#[test]
fn a_placement_banks_its_insert_and_value_edit_as_one_entry() {
    let mut session = session();
    let baseline = session.doc().clone();
    session.begin(TransactionKind::Placement).unwrap();
    session.execute(&add_length("c1")).unwrap();
    session.execute(&set_value("c1", 12.0)).unwrap();
    // Neither apply recorded: the dimension is live before the editor commits.
    assert!(session.undo_labels().is_empty());
    assert_eq!(constraints(session.doc())[0]["value"], json!(12));

    let id = session.transactions()[0].id.clone();
    assert!(session.commit(&id, None, None).unwrap());
    assert_eq!(session.undo_labels(), ["add length constraint in sk1"]);
    assert!(session.transactions().is_empty());

    assert!(session.undo());
    assert_eq!(session.doc(), &baseline);
}

#[test]
fn a_placement_cancel_rewinds_with_no_entry() {
    let mut session = session();
    let baseline = session.doc().clone();
    let id = session.begin(TransactionKind::Placement).unwrap();
    session.execute(&add_length("c1")).unwrap();
    assert!(session.cancel(&id).unwrap());
    assert!(session.undo_labels().is_empty());
    assert_eq!(session.doc(), &baseline);
}

#[test]
fn an_unrelated_edit_steals_the_open_placement() {
    let mut session = session();
    session.begin(TransactionKind::Placement).unwrap();
    session.execute(&add_length("c1")).unwrap();
    session.execute(&rename("sk1", "Renamed")).unwrap();
    assert_eq!(
        session.undo_labels(),
        ["add length constraint in sk1", "rename sk1 to Renamed"]
    );
    assert!(session.transactions().is_empty());
    assert_eq!(constraints(session.doc()).len(), 1);
}

#[test]
fn undo_cancels_an_open_placement_and_redo_commits_it() {
    let mut session = session();
    let baseline = session.doc().clone();
    session.begin(TransactionKind::Placement).unwrap();
    session.execute(&add_length("c1")).unwrap();

    // Undo is the open gesture's own undo: no entry, no history move.
    assert!(session.undo());
    assert!(session.last_move().is_none());
    assert_eq!(session.doc(), &baseline);
    assert!(session.transactions().is_empty());

    // Redo of nothing is dead after the cancel.
    assert!(!session.redo());
}

#[test]
fn a_second_click_banks_the_unresolved_insert_and_starts_a_fresh_baseline() {
    let mut session = session();
    let first = session.begin(TransactionKind::Placement).unwrap();
    session.execute(&add_length("c1")).unwrap();
    let second = session.begin(TransactionKind::Placement).unwrap();
    assert_ne!(second, first);
    assert_eq!(session.undo_labels(), ["add length constraint in sk1"]);
    session.cancel(&second).unwrap();
    // The new gesture had never applied anything, so its cancel is a no-op
    // rewind and the first gesture's insert is still there.
    assert_eq!(constraints(session.doc())[0]["id"], json!("c1"));
}

#[test]
fn a_second_begin_with_an_untouched_gesture_joins_it() {
    let mut session = session();
    let first = session.begin(TransactionKind::Placement).unwrap();
    assert_eq!(session.begin(TransactionKind::Placement).unwrap(), first);
}

fn adopt(ids: &[&str]) -> BeginOptions<PartDocument> {
    BeginOptions {
        adopt: ids.iter().map(|id| id.to_string()).collect(),
        ..Default::default()
    }
}

/// Two lines, each already dimensioned 10, the state a label edit opens on.
fn session_with_length() -> PartSession {
    Session::new(
        PartDocument::new(json!({
            "version": 10,
            "kind": "part",
            "features": [{
                "id": "sk1",
                "kind": "sketch",
                "entities": [{ "id": "l1", "kind": "line" }, { "id": "l2", "kind": "line" }],
                "initial": { "l1": [0, 0, 10, 0], "l2": [0, 5, 10, 5] },
                "constraints": [
                    { "id": "c1", "kind": "length", "target": "$l1", "value": 10 },
                    { "id": "c2", "kind": "length", "target": "$l2", "value": 10 }
                ]
            }]
        })),
        PartContext::default(),
        7,
    )
}

fn value_of(doc: &PartDocument, id: &str) -> Value {
    constraints(doc)
        .into_iter()
        .find(|row| row["id"] == json!(id))
        .map(|row| row["value"].clone())
        .unwrap_or(Value::Null)
}

#[test]
fn a_label_edit_banks_its_live_writes_as_one_value_entry() {
    let mut session = session_with_length();
    let before = session.undo_labels().len();
    let id = session
        .begin_with(TransactionKind::Placement, adopt(&["c1"]))
        .unwrap();
    for value in [1.0, 14.0, 12.0] {
        session.execute(&set_value("c1", value)).unwrap();
    }
    assert_eq!(session.undo_labels().len(), before);
    assert_eq!(value_of(session.doc(), "c1"), json!(12));
    assert!(session.commit(&id, None, None).unwrap());
    let labels = session.undo_labels();
    assert_eq!(labels.len(), before + 1);
    assert_eq!(labels.last().unwrap(), &set_value("c1", 12.0).label());
    // The entry's meta names the write, not a projection.
    let meta = session.undo_entries().last().unwrap().meta.clone();
    assert!(matches!(
        meta,
        Some(PartMutation::SetConstraintValue { .. })
    ));
    assert!(session.undo());
    assert_eq!(value_of(session.doc(), "c1"), json!(10));
}

#[test]
fn a_label_edit_cancel_rewinds_with_no_entry() {
    let mut session = session_with_length();
    let baseline = session.doc().clone();
    let before = session.undo_labels().len();
    let id = session
        .begin_with(TransactionKind::Placement, adopt(&["c1"]))
        .unwrap();
    session.execute(&set_value("c1", 14.0)).unwrap();
    assert!(session.cancel(&id).unwrap());
    assert_eq!(session.undo_labels().len(), before);
    assert_eq!(session.doc(), &baseline);
}

#[test]
fn a_label_edit_typed_back_to_its_value_pushes_nothing() {
    let mut session = session_with_length();
    let before = session.undo_labels().len();
    let id = session
        .begin_with(TransactionKind::Placement, adopt(&["c1"]))
        .unwrap();
    session.execute(&set_value("c1", 14.0)).unwrap();
    session.execute(&set_value("c1", 10.0)).unwrap();
    assert!(!session.commit(&id, None, None).unwrap());
    assert_eq!(session.undo_labels().len(), before);
}

#[test]
fn an_adopted_gesture_swallows_only_its_own_row() {
    let mut session = session_with_length();
    let before = session.undo_labels().len();
    assert_eq!(value_of(session.doc(), "c2"), json!(10));
    session
        .begin_with(TransactionKind::Placement, adopt(&["c1"]))
        .unwrap();
    session.execute(&set_value("c1", 14.0)).unwrap();
    // A write on another row is outside the gesture: it banks the gesture
    // first, then lands its own entry.
    session.execute(&set_value("c2", 7.0)).unwrap();
    assert!(session.transactions().is_empty());
    let labels = session.undo_labels();
    assert_eq!(labels.len(), before + 2);
    assert_eq!(labels[before], set_value("c1", 14.0).label());
    assert_eq!(labels[before + 1], set_value("c2", 7.0).label());
}

#[test]
fn an_adopting_begin_never_joins_an_armed_placement() {
    let mut session = session_with_length();
    let armed = session.begin(TransactionKind::Placement).unwrap();
    let adopted = session
        .begin_with(TransactionKind::Placement, adopt(&["c1"]))
        .unwrap();
    assert_ne!(adopted, armed);
    assert_eq!(session.transactions().len(), 1);
    session.execute(&set_value("c1", 14.0)).unwrap();
    assert!(session.commit(&adopted, None, None).unwrap());
}

#[test]
fn re_adopting_the_open_rows_joins_and_a_stolen_gesture_reopens() {
    let mut session = session_with_length();
    let before = session.undo_labels().len();
    let first = session
        .begin_with(TransactionKind::Placement, adopt(&["c1"]))
        .unwrap();
    session.execute(&set_value("c1", 14.0)).unwrap();
    // The editor re-begins before each write: the same rows join.
    let again = session
        .begin_with(TransactionKind::Placement, adopt(&["c1"]))
        .unwrap();
    assert_eq!(again, first);
    assert_eq!(session.undo_labels().len(), before);
    // An unrelated edit banks the gesture; the next re-begin opens a fresh one
    // so the following keystrokes still fold into one entry.
    session.execute(&set_value("c2", 7.0)).unwrap();
    assert_eq!(session.undo_labels().len(), before + 2);
    let reopened = session
        .begin_with(TransactionKind::Placement, adopt(&["c1"]))
        .unwrap();
    assert_ne!(reopened, first);
    session.execute(&set_value("c1", 13.0)).unwrap();
    session.execute(&set_value("c1", 12.0)).unwrap();
    assert!(session.commit(&reopened, None, None).unwrap());
    assert_eq!(session.undo_labels().len(), before + 3);
}

#[test]
fn successive_rescaling_writes_in_one_gesture_compose_like_one_write() {
    // The live value box writes every valid keystroke: typing "14" over 31.7
    // writes 1 then 14. The second write starts from the gesture's opening
    // snapshot, so the sketch lands exactly where one write of 14 puts it and
    // each reply reports the factor measured from the opening.
    let write = |value: f64| PartMutation::SetConstraintValue {
        feature_id: "Sketch1".to_string(),
        constraint_id: "c9".to_string(),
        value: crate::mutations::ConstraintValue::Number(value),
        rescale_about: Some([3.0, 2.0]),
    };
    let adopt = || BeginOptions {
        adopt: vec!["c9".to_string()],
        ..Default::default()
    };

    let mut live = Session::new(rectangle_doc(), PartContext::default(), 7);
    live.begin_with(TransactionKind::Placement, adopt())
        .unwrap();
    let first = live.execute(&write(1.0)).unwrap().scaled.unwrap();
    live.execute(&PartMutation::SetConstraintName {
        feature_id: "Sketch1".to_string(),
        constraint_id: "c9".to_string(),
        name: Some("renamed".to_string()),
    })
    .unwrap();
    let second = live.execute(&write(14.0)).unwrap().scaled.unwrap();
    assert!((first - 1.0 / 31.7).abs() < 1e-12);
    assert!((second - 14.0 / 31.7).abs() < 1e-12);

    let mut once = Session::new(rectangle_doc(), PartContext::default(), 7);
    once.begin_with(TransactionKind::Placement, adopt())
        .unwrap();
    let single = once.execute(&write(14.0)).unwrap().scaled.unwrap();
    assert!((single - 14.0 / 31.7).abs() < 1e-12);
    assert_eq!(
        live.doc().as_value()["features"][0]["initial"],
        once.doc().as_value()["features"][0]["initial"]
    );
    let constraint_row = |session: &Session<PartDocument, PartMutation>| {
        session
            .doc()
            .as_value()
            .get("features")
            .and_then(Value::as_array)
            .and_then(|features| features.first())
            .and_then(|feature| feature.get("constraints"))
            .and_then(Value::as_array)
            .and_then(|rows| rows.iter().find(|row| row["id"] == json!("c9")))
            .cloned()
            .expect("the dimension row")
    };
    let c9 = constraint_row(&live);
    let direct = constraint_row(&once);
    assert_eq!(c9["value"], 14);
    assert_eq!(c9["pos"], direct["pos"]);
    assert_eq!(c9["x"], direct["x"]);
    assert_eq!(c9["y"], direct["y"]);
    assert_eq!(c9["name"], json!("renamed"));
}

#[test]
fn a_grouped_rescaling_gesture_composes_from_the_opening_snapshot() {
    let write = |value: f64| set_value_about("Sketch1", "c9", value, [3.0, 2.0]);
    let mut grouped = Session::new(rectangle_doc(), PartContext::default(), 7);
    grouped
        .begin_with(TransactionKind::Placement, adopt(&["c9"]))
        .unwrap();
    let applied = grouped.execute_group(&[write(1.0), write(14.0)]).unwrap();
    let second = applied.scaled.expect("the second write scales");

    let mut separate = Session::new(rectangle_doc(), PartContext::default(), 7);
    separate
        .begin_with(TransactionKind::Placement, adopt(&["c9"]))
        .unwrap();
    let first = separate.execute(&write(1.0)).unwrap().scaled.unwrap();
    let second_separate = separate.execute(&write(14.0)).unwrap().scaled.unwrap();
    assert!((first - 1.0 / 31.7).abs() < 1e-12);
    assert!((second_separate - 14.0 / 31.7).abs() < 1e-12);
    assert!((second - second_separate).abs() < 1e-12);
    assert_eq!(grouped.doc(), separate.doc());
    assert_eq!(
        initial_of(grouped.doc(), "Sketch1"),
        initial_of(separate.doc(), "Sketch1")
    );
    assert_eq!(
        constraint_row(grouped.doc(), "Sketch1", "c9"),
        constraint_row(separate.doc(), "Sketch1", "c9")
    );
    assert_eq!(value_of(grouped.doc(), "c9"), json!(14));
}

#[test]
fn a_grouped_insert_and_value_write_lands_like_separate_executes() {
    let value_write = set_value_about("sk1", "c1", 20.0, [0.0, 0.0]);
    let mut grouped = session();
    grouped.begin(TransactionKind::Placement).unwrap();
    let applied = grouped
        .execute_group(&[add_length("c1"), value_write.clone()])
        .unwrap();
    let scaled = applied
        .scaled
        .expect("the value write scales from the inserted row");

    let mut separate = session();
    separate.begin(TransactionKind::Placement).unwrap();
    separate.execute(&add_length("c1")).unwrap();
    let separate_scaled = separate.execute(&value_write).unwrap().scaled.unwrap();
    assert_eq!(grouped.doc(), separate.doc());
    assert!((scaled - 2.0).abs() < 1e-12);
    assert!((scaled - separate_scaled).abs() < 1e-12);
    assert_eq!(
        constraint_row(grouped.doc(), "sk1", "c1")["value"],
        json!(20)
    );
    assert_eq!(initial_of(grouped.doc(), "sk1")["l1"], json!([0, 0, 20, 0]));
}

#[test]
fn a_grouped_insert_and_two_value_writes_compose_from_the_inserted_row() {
    let write = |value: f64| set_value_about("sk1", "c1", value, [0.0, 0.0]);
    let mut grouped = session();
    grouped.begin(TransactionKind::Placement).unwrap();
    let applied = grouped
        .execute_group(&[add_length("c1"), write(1.0), write(14.0)])
        .unwrap();
    let second = applied.scaled.expect("the second write scales");

    let mut separate = session();
    separate.begin(TransactionKind::Placement).unwrap();
    separate.execute(&add_length("c1")).unwrap();
    separate.execute(&write(1.0)).unwrap();
    let separate_second = separate.execute(&write(14.0)).unwrap().scaled.unwrap();
    assert_eq!(grouped.doc(), separate.doc());
    assert!((second - 14.0 / 10.0).abs() < 1e-12);
    assert!((second - separate_second).abs() < 1e-12);
    assert_eq!(
        constraint_row(grouped.doc(), "sk1", "c1")["value"],
        json!(14)
    );
    assert_eq!(initial_of(grouped.doc(), "sk1")["l1"], json!([0, 0, 14, 0]));
}

#[test]
fn a_grouped_gesture_keeps_non_value_writes_beside_its_value_rewinds() {
    let write = |value: f64| set_value_about("Sketch1", "c9", value, [3.0, 2.0]);
    let middle = [
        (
            set_constraint_name("Sketch1", "c9", "renamed"),
            "name",
            json!("renamed"),
        ),
        (
            PartMutation::SetConstraintSign {
                feature_id: "Sketch1".to_string(),
                constraint_id: "c9".to_string(),
                sign: -1.0,
            },
            "sign",
            json!(-1),
        ),
        (
            PartMutation::SetConstraintDriven {
                feature_id: "Sketch1".to_string(),
                constraint_id: "c9".to_string(),
                driven: true,
                value: None,
            },
            "driven",
            json!(true),
        ),
    ];
    for (middle, field, expected) in middle {
        let mut grouped = Session::new(rectangle_doc(), PartContext::default(), 7);
        grouped
            .begin_with(TransactionKind::Placement, adopt(&["c9"]))
            .unwrap();
        let applied = grouped
            .execute_group(&[write(1.0), middle.clone(), write(14.0)])
            .unwrap();
        let mut separate = Session::new(rectangle_doc(), PartContext::default(), 7);
        separate
            .begin_with(TransactionKind::Placement, adopt(&["c9"]))
            .unwrap();
        separate.execute(&write(1.0)).unwrap();
        separate.execute(&middle).unwrap();
        let separate_applied = separate.execute(&write(14.0)).unwrap();
        assert_eq!(grouped.doc(), separate.doc());
        assert_eq!(
            constraint_row(grouped.doc(), "Sketch1", "c9")[field],
            expected
        );
        // A driven middle write removes the rescale on the last write; a group
        // keeps the first scale report it saw, unlike the fresh single apply.
        if field != "driven" {
            assert_eq!(applied.scaled, separate_applied.scaled);
        }
    }
}

#[test]
fn a_non_value_group_does_not_capture_the_placement_opening() {
    let projection = || PartMutation::AddProjectedEntity {
        feature_id: "sk1".to_string(),
        kind: Some("line".to_string()),
        source: "@builtin_origin".to_string(),
        entity_id: Some("proj1".to_string()),
        constraint_id: None,
        members: None,
        excluded: None,
        construction: None,
    };
    let group = || vec![projection(), set_constraint_name("sk1", "c1", "named")];

    let mut grouped = session_with_length();
    grouped
        .begin_with(TransactionKind::Placement, adopt(&["c1"]))
        .unwrap();
    grouped.execute_group(&group()).unwrap();
    grouped.execute(&set_value("c1", 1.0)).unwrap();
    grouped.execute(&set_value("c1", 14.0)).unwrap();

    let mut separate = session_with_length();
    separate
        .begin_with(TransactionKind::Placement, adopt(&["c1"]))
        .unwrap();
    for mutation in group() {
        separate.execute(&mutation).unwrap();
    }
    separate.execute(&set_value("c1", 1.0)).unwrap();
    separate.execute(&set_value("c1", 14.0)).unwrap();

    assert_eq!(grouped.doc(), separate.doc());
    let row = constraint_row(grouped.doc(), "sk1", "c1");
    assert_eq!(row["value"], json!(14));
    assert_eq!(row["name"], json!("named"));
    assert!(constraints(grouped.doc())
        .iter()
        .any(|row| row["kind"] == json!("projection")));
}

#[test]
fn a_grouped_gesture_over_two_adopted_rows_banks_and_undoes_once() {
    let mut session = session_with_length();
    let baseline = session.doc().clone();
    let before = session.undo_labels().len();
    let id = session
        .begin_with(TransactionKind::Placement, adopt(&["c1", "c2"]))
        .unwrap();
    session
        .execute_group(&[
            set_value("c1", 4.0),
            set_value("c1", 7.0),
            set_value("c2", 5.0),
            set_value("c2", 8.0),
        ])
        .unwrap();
    assert_eq!(session.undo_labels().len(), before);
    assert_eq!(value_of(session.doc(), "c1"), json!(7));
    assert_eq!(value_of(session.doc(), "c2"), json!(8));

    assert!(session.commit(&id, None, None).unwrap());
    assert_eq!(session.undo_labels().len(), before + 1);
    assert!(session.undo());
    assert_eq!(session.doc(), &baseline);
}

#[test]
fn cancel_after_a_multi_mutation_placement_group_rewinds_with_no_entry() {
    let mut session = session_with_length();
    let baseline = session.doc().clone();
    let before = session.undo_labels().len();
    let id = session
        .begin_with(TransactionKind::Placement, adopt(&["c1"]))
        .unwrap();
    session
        .execute_group(&[
            set_value("c1", 4.0),
            set_constraint_name("sk1", "c1", "named"),
            set_value("c1", 7.0),
        ])
        .unwrap();
    assert!(session.cancel(&id).unwrap());
    assert_eq!(session.undo_labels().len(), before);
    assert_eq!(session.doc(), &baseline);
}

#[test]
fn an_inserted_gesture_keeps_the_insert_label_over_its_value_writes() {
    let mut session = session();
    let id = session.begin(TransactionKind::Placement).unwrap();
    session.execute(&add_length("c1")).unwrap();
    session.execute(&set_value("c1", 14.0)).unwrap();
    session.commit(&id, None, None).unwrap();
    assert_eq!(session.undo_labels(), ["add length constraint in sk1"]);
}

#[test]
fn a_projection_only_placement_labels_its_commit_like_the_projection() {
    let mut session = session();
    session.begin(TransactionKind::Placement).unwrap();
    session
        .execute(&PartMutation::AddProjectedEntity {
            feature_id: "sk1".to_string(),
            kind: Some("line".to_string()),
            source: "?b1/edge:3".to_string(),
            entity_id: Some("proj1".to_string()),
            constraint_id: None,
            members: None,
            excluded: None,
            construction: None,
        })
        .unwrap();
    let id = session.transactions()[0].id.clone();
    assert!(session.commit(&id, None, None).unwrap());
    assert_eq!(session.undo_labels(), ["add projected edge"]);
}

#[test]
fn a_collided_insert_id_is_withheld_under_the_substituted_id() {
    let mut session = Session::new(
        PartDocument::new(json!({
            "version": 10,
            "kind": "part",
            "features": [{
                "id": "sk1",
                "kind": "sketch",
                "entities": [{ "id": "l1", "kind": "line" }],
                "initial": { "l1": [0, 0, 10, 0] },
                "constraints": [{ "id": "c1", "kind": "horizontal", "target": "$l1" }]
            }]
        })),
        PartContext::default(),
        7,
    );
    session.begin(TransactionKind::Placement).unwrap();
    session.execute(&add_length("c1")).unwrap();
    let inserted = constraints(session.doc())
        .into_iter()
        .find(|constraint| constraint["kind"] == json!("length"))
        .expect("the length constraint landed");
    let actual = inserted["id"].as_str().expect("a constraint id");
    assert_ne!(actual, "c1");
    // The editor's edit on the real id stays in the gesture.
    session.execute(&set_value(actual, 20.0)).unwrap();
    assert!(session.undo_labels().is_empty());
    let id = session.transactions()[0].id.clone();
    session.commit(&id, None, None).unwrap();
    assert_eq!(session.undo_labels(), ["add length constraint in sk1"]);
}

#[test]
fn apply_derived_bumps_the_version_without_an_entry_and_refuses_a_stale_base() {
    let mut session = session();
    let before = session.version();
    let mut derived = session.doc().clone();
    derived.0["length_unit"] = json!("inch");
    session.apply_derived(derived.clone(), before).unwrap();
    assert_eq!(session.version(), before + 1);
    assert!(session.undo_labels().is_empty());
    assert_eq!(session.doc(), &derived);

    // The same content is not a change.
    session.apply_derived(derived.clone(), before + 1).unwrap();
    assert_eq!(session.version(), before + 1);

    let stale = session
        .apply_derived(derived, before)
        .expect_err("a stale derived write is refused");
    assert_eq!(stale.code, RefusalCode::StaleDerived);
}

#[test]
fn the_insert_slot_and_rollback_mirror_run_before_the_dead_step_test() {
    let mut session = Session::new(
        PartDocument::new(json!({
            "version": 10,
            "kind": "part",
            "rollback": 2,
            "features": [
                { "id": "f1", "kind": "sketch" },
                { "id": "f2", "kind": "extrude", "extrude": { "sketch": [], "distance": 1 } },
                { "id": "f3", "kind": "fillet", "fillet": { "edges": [], "radius": 1 } }
            ]
        })),
        PartContext {
            rollback_position: Some(2.0),
            ..PartContext::default()
        },
        7,
    );
    session
        .execute(&PartMutation::AddFillet {
            feature_id: "new".to_string(),
            label: Some("Fillet 2".to_string()),
            insert_at: Some(1.0),
            edges: crate::mutations::Given(None),
            radius: crate::mutations::Given(None),
        })
        .unwrap();
    let features: Vec<&str> = session
        .doc()
        .as_value()
        .get("features")
        .and_then(Value::as_array)
        .expect("features")
        .iter()
        .filter_map(|feature| feature.get("id").and_then(Value::as_str))
        .collect();
    assert_eq!(features, ["f1", "new", "f2", "f3"]);
    assert_eq!(session.doc().as_value()["rollback"], json!(2));
}

#[test]
fn the_rollback_mirror_stays_out_while_an_editor_is_open() {
    let mut session = Session::new(
        PartDocument::new(json!({
            "version": 10,
            "kind": "part",
            "rollback": 2,
            "features": [
                { "id": "f1", "kind": "sketch" },
                { "id": "f2", "kind": "extrude", "extrude": { "sketch": [], "distance": 1 } }
            ]
        })),
        PartContext {
            editing_feature_id: Some("f2".to_string()),
            rollback_position: Some(1.0),
            ..PartContext::default()
        },
        7,
    );
    session.execute(&rename("f1", "edited")).unwrap();
    assert_eq!(session.doc().as_value()["rollback"], json!(2));
}

#[test]
fn a_refused_creator_is_a_dead_step() {
    let mut session = session();
    // A second projection on the same entity is refused by the reducer and
    // leaves the document byte-identical, so the session records nothing.
    let projection = PartMutation::AddProjectedEntity {
        feature_id: "sk1".to_string(),
        kind: Some("point".to_string()),
        source: "@builtin_origin".to_string(),
        entity_id: Some("o".to_string()),
        constraint_id: None,
        members: None,
        excluded: None,
        construction: None,
    };
    session.execute(&projection).unwrap();
    let after_first = session.doc().clone();
    assert_eq!(session.undo_labels().len(), 1);
    session.execute(&projection).unwrap();
    assert_eq!(session.doc(), &after_first);
    assert_eq!(session.undo_labels().len(), 1);
}

#[test]
fn set_rollback_writes_the_bar_and_remove_dangling_content_cleans_a_sketch() {
    let mut session = Session::new(
        PartDocument::new(json!({
            "version": 10,
            "kind": "part",
            "features": [{
                "id": "sk1",
                "kind": "sketch",
                "entities": [],
                "initial": {},
                "constraints": [
                    { "id": "proj", "kind": "projection", "source": "?face", "target": "?f1", "members": {} },
                    { "id": "super", "kind": "horizontal", "target": "$l1" },
                    { "id": "kept", "kind": "fixed", "target": "$l1" }
                ]
            }]
        })),
        PartContext {
            rollback_position: Some(0.0),
            ..PartContext::default()
        },
        7,
    );
    session
        .execute(&PartMutation::SetRollback {
            position: crate::mutations::NullableNumber(Some(0.0)),
        })
        .unwrap();
    assert_eq!(session.doc().as_value()["rollback"], json!(0));

    let mut plan = std::collections::BTreeMap::new();
    plan.insert(
        "sk1".to_string(),
        crate::mutations::DanglingContent {
            projections: vec!["proj".to_string()],
            constraints: vec!["super".to_string()],
            ..Default::default()
        },
    );
    session
        .execute(&PartMutation::RemoveDanglingContent { features: plan })
        .unwrap();
    let rows = constraints(session.doc());
    let ids: Vec<&str> = rows
        .iter()
        .filter_map(|constraint| constraint.get("id").and_then(Value::as_str))
        .collect();
    assert_eq!(ids, ["kept"]);
}

#[test]
fn the_coarse_hooks_default_to_the_early_session_rules() {
    // The part document compares its authored projection for a transaction's
    // push, so a solve write-back cannot manufacture an edit.
    let mut a = doc();
    let mut b = doc();
    b.0["part_style"] = json!({ "body_1": { "color": "#ff0000" } });
    assert!(!a.differs_for_session(&b));
    b.0["length_unit"] = json!("inch");
    assert!(a.differs_for_session(&b));
    a.0["part_style"] = json!({});
    assert!(!a.differs_for_session(&PartDocument::new(a.as_value().clone())));
}

#[test]
fn a_refused_insert_does_not_move_the_bar_or_record() {
    // The reducer no-ops on an extrude with no distance and no termination. The
    // payload carried insertAt but added no row, so the parked bar must stay
    // and the dead step must record nothing.
    let mut session = Session::new(
        PartDocument::new(json!({
            "version": 10,
            "kind": "part",
            "rollback": 1,
            "features": [
                { "id": "sk1", "kind": "sketch" },
                { "id": "ex1", "kind": "extrude", "extrude": { "sketch": [], "distance": 1 } }
            ]
        })),
        PartContext::default(),
        7,
    );
    session
        .execute(&PartMutation::AddExtrude {
            feature_id: "new".to_string(),
            label: None,
            insert_at: Some(1.0),
            sketch_query: "$sk1".to_string(),
            distance: crate::mutations::Given(None),
            taper: crate::mutations::Given(None),
            twist: crate::mutations::Given(None),
            direction: crate::mutations::Given(None),
            termination: crate::mutations::Given(None),
            up_to: crate::mutations::Given(None),
            up_to_offset: crate::mutations::Given(None),
            up_to_start: crate::mutations::Given(None),
            operation: crate::mutations::Given(None),
            merge_target: crate::mutations::Given(None),
        })
        .unwrap();
    assert_eq!(session.doc().as_value()["rollback"], json!(1));
    assert_eq!(session.undo_labels(), Vec::<String>::new());
    let ids: Vec<&str> = session
        .doc()
        .as_value()
        .get("features")
        .and_then(Value::as_array)
        .expect("features")
        .iter()
        .filter_map(|feature| feature.get("id").and_then(Value::as_str))
        .collect();
    assert_eq!(ids, ["sk1", "ex1"]);
}

#[test]
fn a_suppressed_edit_commit_labels_the_edited_feature_from_the_context() {
    let mut session = Session::new(doc(), PartContext::default(), 7);
    let id = session
        .begin_with(
            TransactionKind::Edit,
            BeginOptions {
                suppressed: true,
                baseline: None,
                ..Default::default()
            },
        )
        .unwrap();
    session.set_context(PartContext {
        editing_feature_id: Some("sk1".to_string()),
        ..PartContext::default()
    });
    session.execute(&rename("sk1", "edited")).unwrap();
    session.commit(&id, None, None).unwrap();
    assert_eq!(session.undo_labels(), ["edit sk1"]);
    let entry = &session.undo_entries()[0];
    assert!(matches!(
        &entry.meta,
        Some(PartMutation::EditSession { .. })
    ));
}
