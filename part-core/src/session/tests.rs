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

fn rename(feature_id: &str, label: &str) -> PartMutation {
    PartMutation::RenameFeature {
        feature_id: feature_id.to_string(),
        label: label.to_string(),
    }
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
