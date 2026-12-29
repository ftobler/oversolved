//! Base view names and the label each base view carries on the sheet: how a
//! name is numbered, what the label says, where it stands and what redraws it.

use std::collections::HashMap;
use std::path::Path;

use export_2d::Primitive;
use serde_json::{json, Value};

use super::{exec_ok, refusal, session, DrawingSession};
use crate::layout::{plan_views, Placement};
use crate::projection::{decode, Projection};
use crate::render::{
    projection_requests, projection_requests_with_store, Deriver, DrawingModel, ProjectionStore,
};
use crate::resolutions::ResolutionStore;
use crate::section::{view_label, ViewLabel};

fn add_view(session: &mut DrawingSession, id: &str, label: Option<&str>) {
    let mut mutation = json!({
        "type": "add_base_view", "id": id, "sheet": "@s1",
        "source": {"doc_id": "part-gearbox", "kind": "part"},
        "orientation": {"named": "front"}, "at": [100, 100]
    });
    if let Some(label) = label {
        mutation["label"] = json!(label);
    }
    exec_ok(session, mutation);
}

fn rename(session: &mut DrawingSession, target: &str, label: &str) {
    exec_ok(
        session,
        json!({"type": "rename_feature", "target": target, "label": label}),
    );
}

fn duplicate(session: &mut DrawingSession, target: &str, id: &str) {
    exec_ok(
        session,
        json!({"type": "duplicate_feature", "target": target, "id": id, "offset": [20, -20]}),
    );
}

fn rebind(session: &mut DrawingSession, target: &str, value: Value) {
    exec_ok(
        session,
        json!({"type": "set_view_field", "target": target, "field": "source", "value": value}),
    );
}

fn shaft_from(old_name: &str) -> Value {
    json!({
        "source": {"doc_id": "part-shaft", "kind": "part"},
        "old_name": old_name,
        "new_name": "Shaft"
    })
}

fn move_label(session: &mut DrawingSession, to: [f64; 2]) {
    move_label_of(session, "@v1", to);
}

fn move_label_of(session: &mut DrawingSession, target: &str, to: [f64; 2]) {
    exec_ok(
        session,
        json!({"type": "move_view_label", "target": target, "to": to}),
    );
}

/// A section `v3` and a detail `d1` of the base view `v1`.
fn add_cut_views(session: &mut DrawingSession) {
    exec_ok(
        session,
        json!({
            "type": "add_section_view", "id": "v3", "parent": "@v1",
            "line": {"type": "at", "orientation": "vertical", "position": 0},
            "from": "right", "offset": 60
        }),
    );
    exec_ok(
        session,
        json!({
            "type": "add_detail_view", "id": "d1", "parent": "@v1", "center": [0, 0],
            "radius": 10, "scale": [5, 1], "sheet": "@s1", "at": [300, 100]
        }),
    );
}

fn placement(session: &DrawingSession, id: &str) -> Placement {
    plan_views(session.doc(), &HashMap::new())
        .into_iter()
        .find(|placement| placement.id == id)
        .expect("the view is placed")
}

fn label_of(session: &DrawingSession, id: &str) -> Option<ViewLabel> {
    view_label(session.doc(), &placement(session, id))
}

fn text_of(session: &DrawingSession, id: &str) -> Option<String> {
    label_of(session, id).map(|label| label.text)
}

/// The texts one view's annotation group draws.
fn drawn(model: &DrawingModel, id: &str) -> Vec<String> {
    let view = model.views.iter().find(|view| view.id == id);
    view.map(|view| &view.notes.primitives)
        .into_iter()
        .flatten()
        .filter_map(|primitive| match primitive {
            Primitive::Text { text, .. } => Some(text.clone()),
            _ => None,
        })
        .collect()
}

fn update(deriver: &mut Deriver, session: &DrawingSession) {
    deriver.update(
        session.doc(),
        &mut ProjectionStore::default(),
        &ResolutionStore::default(),
    );
}

fn fixture(stem: &str) -> Projection {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(format!("{stem}.dvp"));
    decode(&std::fs::read(path).expect("the fixture reads")).expect("the fixture decodes")
}

/// The placement the real renderer gives one view, with the parent and section
/// projections stored so a section with ends is placed from its trimmed picture.
fn rendered_placement(session: &DrawingSession, id: &str) -> Placement {
    let doc = session.doc();
    let mut store = ProjectionStore::default();
    let base = projection_requests(doc)
        .into_iter()
        .find(|request| request.view == "v1")
        .expect("the base view asks");
    store.insert_decoded("v1", &base.key, "g1", fixture("box-hole-front"));
    let resolutions = ResolutionStore::default();
    let whole = fixture("box-hole-section");
    let has_ends = matches!(
        doc.feature("v3"),
        Some(crate::doc::features::DrawingFeature::SectionView { section_view, .. })
            if section_view.ends.is_some()
    );
    // A trimmed picture's box must differ from the whole section's, as the
    // Worker's cut with ends does, to exercise centre_shortened_sections.
    let shown = if has_ends {
        crate::layout::synthetic_projection(
            1.0,
            vec![crate::projection::Curve2d::Line {
                p0: [-100.0, -100.0],
                p1: [-80.0, -80.0],
            }],
        )
    } else {
        whole.clone()
    };
    for request in projection_requests_with_store(doc, &store, &resolutions) {
        if request.view != "v3" {
            continue;
        }
        let projection = if request.measure_only { &whole } else { &shown };
        store.insert_decoded("v3", &request.key, "g1", projection.clone());
        if let Some(whole_key) = &request.whole_key {
            store.insert_decoded("v3", whole_key, "g1", whole.clone());
        }
    }
    let mut deriver = Deriver::new();
    deriver.update(doc, &mut store, &resolutions);
    deriver
        .model()
        .views
        .iter()
        .find(|view| view.id == id)
        .expect("the view is drawn")
        .placement
        .clone()
}

fn rendered_label(session: &DrawingSession, id: &str) -> ViewLabel {
    view_label(session.doc(), &rendered_placement(session, id)).expect("the title")
}

#[test]
fn views_count_per_document_name() {
    let mut session = session();
    add_view(&mut session, "v1", Some("Gearbox"));
    add_view(&mut session, "v2", Some(" Gearbox "));
    add_view(&mut session, "v3", Some("Shaft"));
    let doc = session.doc();
    assert_eq!(doc.label_for("v1"), "Gearbox 1");
    assert_eq!(doc.label_for("v2"), "Gearbox 2");
    assert_eq!(doc.label_for("v3"), "Shaft 1");
}

#[test]
fn a_deleted_number_is_reused_and_the_others_keep_theirs() {
    let mut session = session();
    for id in ["v1", "v2", "v3"] {
        add_view(&mut session, id, Some("Gearbox"));
    }
    exec_ok(
        &mut session,
        json!({"type": "delete_feature", "target": "@v1", "cascade": false}),
    );
    assert_eq!(session.doc().label_for("v2"), "Gearbox 2");
    assert_eq!(session.doc().label_for("v3"), "Gearbox 3");
    add_view(&mut session, "v4", Some("Gearbox"));
    assert_eq!(session.doc().label_for("v4"), "Gearbox 1");
}

#[test]
fn a_number_a_typed_name_holds_is_skipped() {
    let mut session = session();
    add_view(&mut session, "v1", None);
    rename(&mut session, "@v1", "Gearbox 1");
    add_view(&mut session, "v2", Some("Gearbox"));
    assert_eq!(session.doc().label_for("v2"), "Gearbox 2");
}

#[test]
fn a_view_without_a_document_name_keeps_the_default_one() {
    let mut session = session();
    add_view(&mut session, "v1", None);
    assert_eq!(session.doc().feature("v1").unwrap().label(), None);
    assert_eq!(session.doc().label_for("v1"), "base view 1");
    assert_eq!(
        text_of(&session, "v1").as_deref(),
        Some("Base view 1 (1:1)")
    );
    duplicate(&mut session, "@v1", "v2");
    assert_eq!(session.doc().label_for("v2"), "base view 2");
    assert_eq!(
        refusal(
            &mut session,
            json!({
                "type": "add_base_view", "sheet": "@s1", "label": " ",
                "source": {"doc_id": "part-gearbox", "kind": "part"},
                "orientation": {"named": "front"}, "at": [100, 100]
            })
        ),
        "a label cannot be empty"
    );
}

#[test]
fn a_copy_counts_on_from_the_originals_name() {
    let mut session = session();
    add_view(&mut session, "v1", Some("Gearbox"));
    duplicate(&mut session, "@v1", "v2");
    assert_eq!(session.doc().label_for("v2"), "Gearbox 2");
    rename(&mut session, "@v1", "Front");
    duplicate(&mut session, "@v1", "v3");
    assert_eq!(session.doc().label_for("v3"), "Front 2");
    rename(&mut session, "@v1", "Plan 2024");
    duplicate(&mut session, "@v1", "v6");
    assert_eq!(session.doc().label_for("v6"), "Plan 2025");
    // A document whose own name ends in a number is not mistaken for a count.
    add_view(&mut session, "v4", Some("Bracket 2"));
    duplicate(&mut session, "@v4", "v5");
    assert_eq!(session.doc().label_for("v5"), "Bracket 2 2");
}

#[test]
fn a_rebound_view_takes_the_new_name_only_while_its_own_is_generated() {
    let mut session = session();
    add_view(&mut session, "v1", Some("Gearbox"));
    rebind(&mut session, "@v1", shaft_from("Gearbox"));
    assert_eq!(session.doc().label_for("v1"), "Shaft 1");

    for typed in ["Front", "Gearbox", "Gearbox 01", "Old Gearbox 1"] {
        rename(&mut session, "@v1", typed);
        rebind(&mut session, "@v1", shaft_from("Gearbox"));
        assert_eq!(session.doc().label_for("v1"), typed);
    }

    // Without the names there is nothing to compare, so the name stays.
    rename(&mut session, "@v1", "Gearbox 1");
    rebind(
        &mut session,
        "@v1",
        json!({"doc_id": "part-shaft", "kind": "part"}),
    );
    assert_eq!(session.doc().label_for("v1"), "Gearbox 1");
}

#[test]
fn a_rebind_to_a_document_of_the_same_name_keeps_the_number() {
    let mut session = session();
    add_view(&mut session, "v1", None);
    rename(&mut session, "@v1", "Shaft 4");
    rebind(&mut session, "@v1", shaft_from("Shaft"));
    assert_eq!(session.doc().label_for("v1"), "Shaft 4");
}

#[test]
fn the_label_says_the_name_and_the_effective_scale() {
    let mut session = session();
    add_view(&mut session, "v1", Some("Gearbox"));
    assert_eq!(text_of(&session, "v1").as_deref(), Some("Gearbox 1 (1:1)"));
    exec_ok(
        &mut session,
        json!({"type": "set_sheet_field", "target": "@s1", "field": "scale", "value": [1, 5]}),
    );
    assert_eq!(text_of(&session, "v1").as_deref(), Some("Gearbox 1 (1:5)"));
    exec_ok(
        &mut session,
        json!({"type": "set_view_field", "target": "@v1", "field": "scale", "value": [1, 2]}),
    );
    rename(&mut session, "@v1", "Front");
    assert_eq!(text_of(&session, "v1").as_deref(), Some("Front (1:2)"));
}

#[test]
fn only_a_projected_view_has_no_label() {
    let mut session = session();
    add_view(&mut session, "v1", Some("Gearbox"));
    exec_ok(
        &mut session,
        json!({"type": "add_projected_view", "id": "v2", "parent": "@v1", "from": "above", "offset": 60}),
    );
    exec_ok(
        &mut session,
        json!({
            "type": "add_section_view", "id": "v3", "parent": "@v1",
            "line": {"type": "at", "orientation": "vertical", "position": 0},
            "from": "right", "offset": 60
        }),
    );
    exec_ok(
        &mut session,
        json!({
            "type": "add_detail_view", "id": "v4", "parent": "@v1", "center": [0, 0],
            "radius": 10, "scale": [5, 1], "sheet": "@s1", "at": [300, 100]
        }),
    );
    assert_eq!(text_of(&session, "v2"), None);
    assert_eq!(text_of(&session, "v3").as_deref(), Some("A-A'"));
    assert_eq!(text_of(&session, "v4").as_deref(), Some("B (5:1)"));

    // Every view with a title has its own pick; a projected view has none.
    let mut deriver = Deriver::new();
    update(&mut deriver, &session);
    let info = |pick: &str| deriver.model().pick_info(pick);
    for id in ["v1", "v3", "v4"] {
        let label = label_of(&session, id).unwrap();
        assert_eq!(
            info(&format!("vl:{id}")),
            Some(json!({"kind": "view_label", "view": id, "at": label.centre}))
        );
    }
    assert_eq!(info("vl:v2"), None);
}

#[test]
fn the_default_place_is_centred_above_the_view_and_follows_its_size() {
    let mut session = session();
    add_view(&mut session, "v1", Some("Gearbox"));
    let mut placement = placement(&session, "v1");
    placement.box_size = [40.0, 30.0];
    placement.scale = 2.0;
    let label = view_label(session.doc(), &placement).unwrap();
    // 30 mm to the picture's top, a 6 mm gap, half the 5 mm text.
    assert_eq!(label.centre, [100.0, 138.5]);
    let Primitive::Text {
        at, height, text, ..
    } = label.primitive(None)
    else {
        panic!("a label is a text");
    };
    assert_eq!((at[1], height), (136.0, 5.0));
    let width = export_2d::text::width(&text, height);
    assert!((at[0] + width * 0.5 - 100.0).abs() < 1e-9);
}

#[test]
fn a_dragged_label_keeps_its_place_relative_to_the_view() {
    let mut session = session();
    add_view(&mut session, "v1", Some("Gearbox"));
    move_label(&mut session, [130.0, 40.0]);
    assert_eq!(label_of(&session, "v1").unwrap().centre, [130.0, 40.0]);
    exec_ok(
        &mut session,
        json!({"type": "move_view", "target": "@v1", "to": [150, 90]}),
    );
    assert_eq!(label_of(&session, "v1").unwrap().centre, [180.0, 30.0]);
    exec_ok(
        &mut session,
        json!({"type": "set_view_field", "target": "@v1", "field": "scale", "value": [5, 1]}),
    );
    assert_eq!(label_of(&session, "v1").unwrap().centre, [180.0, 30.0]);
    duplicate(&mut session, "@v1", "v2");
    assert_eq!(label_of(&session, "v2").unwrap().centre, [200.0, 10.0]);
}

#[test]
fn a_dragged_detail_title_keeps_its_place_relative_to_the_detail() {
    let mut session = session();
    add_view(&mut session, "v1", Some("Gearbox"));
    add_cut_views(&mut session);
    let before = super::doc_value(&session);
    move_label_of(&mut session, "@d1", [330.0, 40.0]);
    let centre = |session: &DrawingSession| label_of(session, "d1").unwrap().centre;
    assert_eq!(centre(&session), [330.0, 40.0]);
    assert!(session.undo());
    assert_eq!(super::doc_value(&session), before);
    assert!(session.redo());
    exec_ok(
        &mut session,
        json!({"type": "move_view", "target": "@d1", "to": [250, 90]}),
    );
    assert_eq!(centre(&session), [280.0, 30.0]);
    exec_ok(
        &mut session,
        json!({"type": "set_detail_field", "target": "@d1", "field": "scale", "value": {"scale": [10, 1]}}),
    );
    assert_eq!(centre(&session), [280.0, 30.0]);
}

#[test]
fn a_label_move_is_one_undo_entry() {
    let mut session = session();
    add_view(&mut session, "v1", Some("Gearbox"));
    let before = super::doc_value(&session);
    move_label(&mut session, [130.0, 40.0]);
    assert_eq!(
        session.undo_labels().last().map(String::as_str),
        Some("move view label")
    );
    assert!(session.undo());
    assert_eq!(super::doc_value(&session), before);
}

#[test]
fn a_label_move_refuses_other_targets_and_points() {
    let mut session = session();
    add_view(&mut session, "v1", Some("Gearbox"));
    exec_ok(
        &mut session,
        json!({"type": "add_projected_view", "id": "v2", "parent": "@v1", "from": "above", "offset": 60}),
    );
    add_cut_views(&mut session);
    let move_to = |target: &str| json!({"type": "move_view_label", "target": target, "to": [1, 2]});
    assert_eq!(
        refusal(&mut session, move_to("@s1")),
        "that target is not a view"
    );
    assert_eq!(
        refusal(&mut session, move_to("@v2")),
        "a projected view has no title"
    );
    assert_eq!(
        refusal(&mut session, move_to("@nope")),
        "that view is not in the drawing"
    );
    let error = session
        .execute(&crate::mutations::DrawingMutation::MoveViewLabel {
            target: "@v1".to_string(),
            to: [f64::NAN, 0.0],
        })
        .expect_err("a NaN point is refused");
    assert_eq!(error.message, "the label position must be a finite point");

    // A section whose parent chain leads nowhere has no place to measure from,
    // whether it stands in line or has been placed freely.
    for at in [None, Some([120.0, 90.0])] {
        let mut section = json!({
            "parent": "@gone", "from": "right", "offset": 60.0, "letter": "A",
            "line": {"type": "at", "orientation": "vertical", "position": 0.0},
        });
        if let Some(at) = at {
            section["at"] = json!(at);
        }
        let orphan: crate::doc::DrawingDoc = serde_json::from_value(super::document(vec![
            super::sheet_feature("s1"),
            json!({"kind": "section_view", "id": "v2", "section_view": section}),
        ]))
        .expect("the drawing parses");
        let mut orphan = super::session_from(orphan);
        assert_eq!(
            refusal(&mut orphan, move_to("@v2")),
            "the view has no usable parent chain"
        );
    }
}

#[test]
fn a_dragged_section_title_keeps_its_place_relative_to_the_section() {
    let mut session = session();
    add_view(&mut session, "v1", Some("Gearbox"));
    add_cut_views(&mut session);
    let centre = |session: &DrawingSession| label_of(session, "v3").unwrap().centre;
    assert_eq!(centre(&session), [40.0, 108.5]);
    let before = super::doc_value(&session);
    move_label_of(&mut session, "@v3", [80.0, 40.0]);
    assert_eq!(centre(&session), [80.0, 40.0]);
    assert_eq!(
        session.undo_labels().last().map(String::as_str),
        Some("move view label")
    );
    assert!(session.undo());
    assert_eq!(super::doc_value(&session), before);
    assert!(session.redo());

    // In line with its parent, it follows both, through the real placement.
    exec_ok(
        &mut session,
        json!({"type": "move_view", "target": "@v1", "to": [110, 120]}),
    );
    assert_eq!(rendered_label(&session, "v3").centre, [90.0, 60.0]);

    // Shortened ends in line still agree with the rendered section, whose
    // picture box the ends trim.
    exec_ok(
        &mut session,
        json!({
            "type": "set_section_field", "target": "@v3", "field": "ends",
            "value": {"ends": {"start": 2, "end": 8}}
        }),
    );
    move_label_of(&mut session, "@v3", [70.0, 30.0]);
    assert_eq!(rendered_label(&session, "v3").centre, [70.0, 30.0]);
    let rendered = rendered_placement(&session, "v3");
    let place = session.doc().view_position("v3").unwrap();
    assert!(
        rendered.at != place,
        "the trimmed picture moved off the section's place: {:?} against {place:?}",
        rendered.at
    );
    assert_eq!(
        view_label(session.doc(), &rendered).unwrap().centre,
        [70.0, 30.0]
    );
    exec_ok(
        &mut session,
        json!({
            "type": "set_section_field", "target": "@v3", "field": "ends",
            "value": null
        }),
    );

    // Placed freely, it follows the section's own place and not its parent.
    exec_ok(
        &mut session,
        json!({
            "type": "set_section_field", "target": "@v3", "field": "at",
            "value": {"at": [300, 60]}
        }),
    );
    assert_eq!(rendered_label(&session, "v3").centre, [320.0, -30.0]);
    exec_ok(
        &mut session,
        json!({"type": "move_view", "target": "@v1", "to": [150, 140]}),
    );
    assert_eq!(rendered_label(&session, "v3").centre, [320.0, -30.0]);

    // With shortened ends and a free place it still agrees with the rendered
    // placement, whose box no longer matches the section's document place.
    exec_ok(
        &mut session,
        json!({
            "type": "set_section_field", "target": "@v3", "field": "ends",
            "value": {"ends": {"start": 2, "end": 8}}
        }),
    );
    move_label_of(&mut session, "@v3", [90.0, 40.0]);
    assert_eq!(rendered_label(&session, "v3").centre, [90.0, 40.0]);
    let rendered = rendered_placement(&session, "v3");
    let place = session.doc().view_position("v3").unwrap();
    assert!(
        rendered.at != place,
        "the trimmed free picture moved off the section's place: {:?} against {place:?}",
        rendered.at
    );
    assert_eq!(
        view_label(session.doc(), &rendered).unwrap().centre,
        [90.0, 40.0]
    );
}

#[test]
fn every_change_of_the_label_redraws_it() {
    let mut session = session();
    add_view(&mut session, "v1", Some("Gearbox"));
    // One deriver throughout, so a stale cached group would show.
    let mut deriver = Deriver::new();
    update(&mut deriver, &session);
    assert_eq!(drawn(deriver.model(), "v1"), ["Gearbox 1 (1:1)"]);

    let revision = deriver.model().views[0].notes_rev;
    move_label(&mut session, [130.0, 40.0]);
    update(&mut deriver, &session);
    let moved = &deriver.model().views[0];
    assert_ne!(moved.notes_rev, revision);
    assert_eq!(
        moved.notes.primitives,
        [label_of(&session, "v1")
            .unwrap()
            .primitive(Some("vl:v1".to_string()))]
    );

    rename(&mut session, "@v1", "Front");
    update(&mut deriver, &session);
    assert_eq!(drawn(deriver.model(), "v1"), ["Front (1:1)"]);

    exec_ok(
        &mut session,
        json!({"type": "set_sheet_field", "target": "@s1", "field": "scale", "value": [1, 5]}),
    );
    update(&mut deriver, &session);
    assert_eq!(drawn(deriver.model(), "v1"), ["Front (1:5)"]);

    exec_ok(
        &mut session,
        json!({"type": "set_feature_visible", "target": "@v1", "visible": false}),
    );
    update(&mut deriver, &session);
    assert!(drawn(deriver.model(), "v1").is_empty());
    assert_eq!(deriver.model().pick_info("vl:v1"), None);
}
