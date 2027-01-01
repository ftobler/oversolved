//! Document-level tests: the default page, JSON stability, no written nulls,
//! the projection rule and the validator.

use serde_json::{json, Value};

use doc_core::document::Document;
use doc_core::hash::doc_hash_of;
use export_2d::Primitive;

use super::{assert_doc, default_document, exec_ok, session};
use crate::context::DrawingContext;
use crate::doc::features::{
    Anchor, AnchorRole, BaseViewDef, CentreMarkDef, DetailViewDef, DimKind, DimensionDef,
    DrawingFeature, HlrAlgo, LengthUnit, LineOrientation, NoteAttach, NoteDef, NoteLeader,
    Orientation, ProjectedSide, ProjectedViewDef, ProjectionAngle, Ratio, SectionEdgeRole,
    SectionLine, SectionViewDef, SheetDef, SheetSize, Side, SourceKind, SourceRef, TangentEdges,
    TitleBlock, Tolerance, ViewOrientation,
};
use crate::doc::refs::Ref;
use crate::doc::DrawingDoc;

fn check(doc: &DrawingDoc) -> Vec<String> {
    check_with(doc, &DrawingContext::standard())
}

fn check_with(doc: &DrawingDoc, ctx: &DrawingContext) -> Vec<String> {
    doc.validate(ctx)
        .into_iter()
        .map(|diagnostic| diagnostic.code)
        .collect()
}

fn base_view(id: &str, sheet: &str) -> DrawingFeature {
    DrawingFeature::BaseView {
        id: id.to_string(),
        label: None,
        visible: None,
        base_view: BaseViewDef {
            sheet: Ref::new(sheet),
            source: SourceRef {
                doc_id: "part-demo".to_string(),
                kind: SourceKind::Part,
            },
            orientation: ViewOrientation::Named {
                named: crate::doc::features::NamedView::Front,
            },
            scale: None,
            at: [100.0, 100.0],
            label_offset: None,
            hidden_lines: None,
            tangent_edges: None,
            algo: None,
            bodies: None,
            instances: None,
            _legacy_centre_marks: None,
        },
    }
}

fn projected(id: &str, parent: &str, from: ProjectedSide, offset: f64) -> DrawingFeature {
    DrawingFeature::ProjectedView {
        id: id.to_string(),
        label: None,
        visible: None,
        projected_view: ProjectedViewDef {
            parent: Ref::new(parent),
            from,
            offset: Some(offset),
            shift: None,
            hidden_lines: None,
            tangent_edges: None,
            _legacy_centre_marks: None,
        },
    }
}

/// A diagonal projected view: an isometric placed by a free shift.
fn isometric(id: &str, parent: &str, from: ProjectedSide, shift: [f64; 2]) -> DrawingFeature {
    let mut feature = projected(id, parent, from, 0.0);
    if let DrawingFeature::ProjectedView { projected_view, .. } = &mut feature {
        projected_view.offset = None;
        projected_view.shift = Some(shift);
    }
    feature
}

fn note(id: &str, attach: NoteAttach, text: &str) -> DrawingFeature {
    DrawingFeature::Note {
        id: id.to_string(),
        label: None,
        visible: None,
        note: NoteDef {
            attach,
            at: [10.0, 10.0],
            text: Some(text.to_string()),
            leader: NoteLeader {
                anchor: None,
                at: [0.0, 0.0],
            },
            leader_style: None,
        },
    }
}

fn full_document() -> DrawingDoc {
    let mut doc = DrawingDoc::new_default();
    doc.projection = Some(ProjectionAngle::ThirdAngle);
    doc.length_unit = Some(LengthUnit::Inch);
    doc.features[0] = DrawingFeature::Sheet {
        id: "s1".to_string(),
        label: Some("Sheet 1".to_string()),
        sheet: SheetDef {
            size: SheetSize::A4,
            orientation: Orientation::Portrait,
            scale: Ratio(1, 2),
            title_block: TitleBlock {
                title: "Bracket".to_string(),
                number: "D-001".to_string(),
                revision: "B".to_string(),
                material: "Aluminium".to_string(),
                drawn_by: "A. Person".to_string(),
                checked_by: "B. Person".to_string(),
                subtitle: "Left hand".to_string(),
                tolerances: "ISO 2768-mK".to_string(),
                surface_finish: "Ra 3.2".to_string(),
                approved_by: "C. Person".to_string(),
            },
        },
    };
    let mut view = base_view("v1", "s1");
    if let DrawingFeature::BaseView { base_view, .. } = &mut view {
        base_view.scale = Some(Ratio(1, 2));
        base_view.hidden_lines = Some(false);
        base_view.tangent_edges = Some(TangentEdges::Visible);
        base_view.algo = Some(HlrAlgo::Poly);
        base_view.bodies = Some(vec!["body-1".to_string()]);
    }
    let mut child = projected("v2", "v1", ProjectedSide::Above, 90.0);
    if let DrawingFeature::ProjectedView { projected_view, .. } = &mut child {
        projected_view.hidden_lines = Some(true);
        projected_view.tangent_edges = Some(TangentEdges::Hidden);
    }
    doc.features.push(view);
    doc.features.push(child);
    doc.features.push(note(
        "n1",
        NoteAttach::View(Ref::new("v1")),
        "All dimensions in millimetres.",
    ));
    doc
}

#[test]
fn a_new_drawing_is_one_a3_sheet() {
    let session = session();
    assert_doc(&session, default_document());
}

fn printed_texts(doc: &DrawingDoc) -> Vec<String> {
    let DrawingFeature::Sheet { sheet, .. } = &doc.features[0] else {
        panic!("the first feature is a sheet");
    };
    let ctx = DrawingContext::standard();
    let paper = crate::sheet::paper_of(sheet, &ctx).expect("the sheet has a paper size");
    let laid_out = crate::sheet::layout(paper, doc.effective_projection());
    crate::title_block::primitives(&laid_out.title_block, "s1", sheet, 1, 1)
        .into_iter()
        .filter_map(|primitive| match primitive {
            Primitive::Text { text, .. } => Some(text),
            _ => None,
        })
        .collect()
}

#[test]
fn a_new_drawing_prints_its_general_tolerance_and_surface_finish() {
    let printed = printed_texts(&DrawingDoc::new_default());
    for value in ["ISO 2768-mK", "Ra 3.2"] {
        assert!(printed.iter().any(|text| text == value), "{printed:?}");
    }
}

#[test]
fn a_cleared_title_block_default_stays_empty_after_a_reload() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({"type": "set_title_block_field", "target": "@s1", "field": "tolerances", "value": null}),
    );
    let mut expected = default_document();
    expected["features"][0]["sheet"]["title_block"]["tolerances"] = json!("");
    assert_doc(&session, expected.clone());

    let saved = serde_json::to_value(session.doc()).expect("the document serialises");
    let loaded = doc_core::load::<DrawingDoc>(saved, &DrawingContext::standard())
        .expect("the document loads");
    let reloaded = serde_json::to_value(&loaded.doc).expect("the document serialises");
    assert_eq!(reloaded, expected);
    let printed = printed_texts(&loaded.doc);
    assert!(
        !printed.iter().any(|text| text == "ISO 2768-mK"),
        "{printed:?}"
    );
}

#[test]
fn a_document_without_the_title_block_defaults_loads_with_them_empty() {
    let mut value = default_document();
    let block = value["features"][0]["sheet"]["title_block"]
        .as_object_mut()
        .expect("the title block is an object");
    block.remove("tolerances");
    block.remove("surface_finish");
    let loaded = doc_core::load::<DrawingDoc>(value, &DrawingContext::standard())
        .expect("the document loads");
    let DrawingFeature::Sheet { sheet, .. } = &loaded.doc.features[0] else {
        panic!("the first feature is a sheet");
    };
    assert_eq!(sheet.title_block.tolerances, "");
    assert_eq!(sheet.title_block.surface_finish, "");
}

#[test]
fn the_document_round_trips_through_json_byte_for_byte() {
    for doc in [DrawingDoc::new_default(), full_document()] {
        let first = serde_json::to_string(&doc).expect("the document serialises");
        let second = serde_json::to_string(&doc).expect("the document serialises again");
        assert_eq!(first, second, "serialisation is stable");

        let value: Value = serde_json::from_str(&first).expect("the document parses");
        let loaded = doc_core::load::<DrawingDoc>(value, &DrawingContext::standard())
            .expect("the document loads");
        assert!(loaded.diagnostics.is_empty(), "{:?}", loaded.diagnostics);
        assert_eq!(
            serde_json::to_string(&loaded.doc).expect("the loaded document serialises"),
            first,
            "open then save keeps the bytes"
        );
    }
}

#[test]
fn no_serialised_fixture_contains_a_written_null() {
    for doc in [DrawingDoc::new_default(), full_document()] {
        let value = serde_json::to_value(&doc).expect("the document serialises");
        doc_core::testing::assert_no_json_nulls(&value).expect("no null in a document");
        assert!(!value.to_string().contains("null"));
    }
}

#[test]
fn changing_the_projection_changes_only_that_field() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    exec_ok(
        &mut session,
        json!({"type": "add_projected_view", "id": "v2", "parent": "@v1", "from": "above", "offset": 50}),
    );
    let before = serde_json::to_value(session.doc()).expect("the document serialises");
    exec_ok(
        &mut session,
        json!({"type": "set_drawing_field", "field": "projection", "value": "third_angle"}),
    );
    let after = serde_json::to_value(session.doc()).expect("the document serialises");
    let mut expected = before.clone();
    expected["projection"] = json!("third_angle");
    assert_eq!(after, expected, "the stored document diff is the one field");
    assert_eq!(
        after["features"][2]["projected_view"]["from"],
        json!("above"),
        "the top view stays a top view"
    );
}

#[test]
fn a_document_with_a_drawing_standard_is_refused() {
    // The field drawings carried while they still had an ISO and an ANSI look.
    let mut value = default_document();
    value["standard"] = json!("iso");
    let error = serde_json::from_value::<DrawingDoc>(value).expect_err("the field refuses");
    assert!(error.to_string().contains("standard"), "{error}");
}

#[test]
fn the_projection_angle_mirrors_an_axis_view_but_not_an_isometric() {
    let mut doc = DrawingDoc::new_default();
    doc.features.push(base_view("v1", "s1"));
    doc.features
        .push(projected("v2", "v1", ProjectedSide::Above, 10.0));
    doc.features.push(isometric(
        "v3",
        "v1",
        ProjectedSide::AboveRight,
        [80.0, -10.0],
    ));
    let shift_of = |doc: &DrawingDoc, id: &str| {
        let parent = doc.view_position("v1").expect("the base view is placed");
        let at = doc.view_position(id).expect("the view is placed");
        [at[0] - parent[0], at[1] - parent[1]]
    };
    assert_eq!(doc.effective_projection(), ProjectionAngle::FirstAngle);
    assert_eq!(shift_of(&doc, "v2"), [0.0, -10.0]);
    assert_eq!(shift_of(&doc, "v3"), [80.0, -10.0]);
    doc.projection = Some(ProjectionAngle::ThirdAngle);
    assert_eq!(shift_of(&doc, "v2"), [0.0, 10.0]);
    assert_eq!(shift_of(&doc, "v3"), [80.0, -10.0]);
}

#[test]
fn validation_refuses_the_placement_of_the_other_side_kind() {
    let check_with = |feature: DrawingFeature| {
        let mut doc = DrawingDoc::new_default();
        doc.features.push(base_view("v1", "s1"));
        doc.features.push(feature);
        (check(&doc), doc.view_position("v2").is_some())
    };
    // How a diagonal was stored before the free shift: named, never converted,
    // and without a position rather than a panic.
    let (findings, placed) = check_with(projected("v2", "v1", ProjectedSide::AboveRight, 60.0));
    assert_eq!(findings, ["bad-offset"]);
    assert!(!placed);
    let (findings, placed) = check_with(isometric("v2", "v1", ProjectedSide::Above, [0.0, 60.0]));
    assert_eq!(findings, ["bad-offset"]);
    assert!(!placed);
    // An isometric may sit anywhere, on top of its parent included.
    let (findings, placed) =
        check_with(isometric("v2", "v1", ProjectedSide::AboveRight, [0.0, 0.0]));
    assert!(findings.is_empty(), "{findings:?}");
    assert!(placed);
}

#[test]
fn an_old_side_and_a_diagonal_projected_view_round_trip() {
    let value = json!({
        "oversolved": 1,
        "kind": "drawing",
        "features": [
            {
                "kind": "sheet",
                "id": "s1",
                "sheet": {
                    "size": "A3",
                    "orientation": "landscape",
                    "scale": [1, 1],
                    "title_block": {"title": "", "subtitle": "", "number": "", "revision": "", "material": "", "tolerances": "", "surface_finish": "", "drawn_by": "", "checked_by": "", "approved_by": ""}
                }
            },
            {
                "kind": "base_view",
                "id": "v1",
                "base_view": {
                    "sheet": "@s1",
                    "source": {"doc_id": "part-demo", "kind": "part"},
                    "orientation": {"named": "front"},
                    "at": [100.0, 100.0]
                }
            },
            {
                "kind": "projected_view",
                "id": "v2",
                "projected_view": {"parent": "@v1", "from": "above", "offset": 50.0}
            }
        ]
    });
    let loaded = doc_core::load::<DrawingDoc>(value.clone(), &DrawingContext::standard())
        .expect("the old side loads");
    assert!(loaded.diagnostics.is_empty(), "{:?}", loaded.diagnostics);
    assert_eq!(
        serde_json::to_value(&loaded.doc).expect("the document serialises"),
        value,
        "the old spelling round-trips unchanged"
    );

    let mut with_diagonal = loaded.doc;
    with_diagonal.features.push(isometric(
        "v3",
        "v1",
        ProjectedSide::AboveRight,
        [60.0, 45.0],
    ));
    let text = serde_json::to_string(&with_diagonal).expect("the document serialises");
    assert!(text.contains("\"from\":\"above_right\",\"shift\":[60.0,45.0]"));
    let reloaded = doc_core::load::<DrawingDoc>(
        serde_json::from_str(&text).expect("the document parses"),
        &DrawingContext::standard(),
    )
    .expect("the diagonal loads");
    assert!(
        reloaded.diagnostics.is_empty(),
        "{:?}",
        reloaded.diagnostics
    );
    assert_eq!(reloaded.doc, with_diagonal);
}

#[test]
fn validation_names_a_duplicate_diagonal_side() {
    let mut doc = DrawingDoc::new_default();
    doc.features.push(base_view("v1", "s1"));
    doc.features.push(isometric(
        "v2",
        "v1",
        ProjectedSide::AboveRight,
        [10.0, 10.0],
    ));
    doc.features.push(isometric(
        "v3",
        "v1",
        ProjectedSide::AboveRight,
        [20.0, 20.0],
    ));
    assert_eq!(check(&doc), ["duplicate-side"]);
}

#[test]
fn validation_names_an_empty_id() {
    let mut doc = DrawingDoc::new_default();
    if let DrawingFeature::Sheet { id, .. } = &mut doc.features[0] {
        id.clear();
    }
    assert_eq!(check(&doc), ["empty-id"]);
}

#[test]
fn validation_names_an_id_that_starts_with_at() {
    let mut doc = DrawingDoc::new_default();
    if let DrawingFeature::Sheet { id, .. } = &mut doc.features[0] {
        *id = "@bad".to_string();
    }
    assert_eq!(check(&doc), ["invalid-id"]);
}

#[test]
fn validation_names_a_bare_stored_reference() {
    let mut doc = DrawingDoc::new_default();
    let mut view = base_view("v1", "s1");
    if let DrawingFeature::BaseView { base_view, .. } = &mut view {
        base_view.sheet = Ref::bare("s1");
    }
    doc.features.push(view);
    let mut child = projected("v2", "v1", ProjectedSide::Above, 10.0);
    if let DrawingFeature::ProjectedView { projected_view, .. } = &mut child {
        projected_view.parent = Ref::bare("v1");
    }
    doc.features.push(child);
    doc.features
        .push(note("n1", NoteAttach::View(Ref::bare("v1")), "A note"));
    let codes = check(&doc);
    assert_eq!(
        codes.iter().filter(|code| *code == "bare-ref").count(),
        3,
        "{codes:?}"
    );
}

#[test]
fn validation_names_an_unknown_sheet_size_against_a_restricted_table() {
    let doc = DrawingDoc::new_default();
    let restricted = DrawingContext::with_sizes(vec![
        (SheetSize::A4, [210.0, 297.0]),
        (SheetSize::AnsiA, [215.9, 279.4]),
    ]);
    // The default doc's A3 sheet is not in this table, so the branch fires.
    assert_eq!(check_with(&doc, &restricted), ["unknown-sheet-size"]);
}

#[test]
fn validation_names_a_non_finite_base_view_position() {
    let mut doc = DrawingDoc::new_default();
    let mut view = base_view("v1", "s1");
    if let DrawingFeature::BaseView { base_view, .. } = &mut view {
        base_view.at = [f64::NAN, 0.0];
    }
    doc.features.push(view);
    assert_eq!(check(&doc), ["not-finite"]);
}

#[test]
fn validation_names_a_non_finite_note_position() {
    let mut doc = DrawingDoc::new_default();
    doc.features
        .push(note("n1", NoteAttach::Sheet(Ref::new("s1")), "A note"));
    if let DrawingFeature::Note { note, .. } = &mut doc.features[1] {
        note.at = [0.0, f64::INFINITY];
    }
    assert_eq!(check(&doc), ["not-finite"]);
}

#[test]
fn a_stored_bare_reference_is_a_validation_finding() {
    let mut value =
        serde_json::to_value(DrawingDoc::new_default()).expect("the document serialises");
    value["features"]
        .as_array_mut()
        .expect("the features are a list")
        .push(json!({
            "kind": "base_view",
            "id": "v1",
            "base_view": {
                "sheet": "s1",
                "source": {"doc_id": "part-demo", "kind": "part"},
                "orientation": {"named": "front"},
                "at": [100.0, 100.0]
            }
        }));
    let doc: DrawingDoc = serde_json::from_value(value.clone()).expect("the document parses");
    let DrawingFeature::BaseView { base_view, .. } = &doc.features[1] else {
        panic!("the feature is a base view");
    };
    assert_eq!(base_view.sheet.as_str(), "s1");
    assert_eq!(check(&doc), ["bare-ref"]);

    let loaded = doc_core::load::<DrawingDoc>(value, &DrawingContext::standard())
        .expect("the ladder reads the document");
    assert!(
        loaded
            .diagnostics
            .iter()
            .any(|diagnostic| diagnostic.code == "bare-ref"),
        "open names the stored bare reference"
    );
}

#[test]
fn validation_names_a_duplicate_id() {
    let mut doc = DrawingDoc::new_default();
    doc.features.push(doc.features[0].clone());
    assert_eq!(check(&doc), ["duplicate-id"]);
}

#[test]
fn validation_names_a_missing_reference() {
    let mut doc = DrawingDoc::new_default();
    doc.features = vec![base_view("v1", "missing")];
    assert_eq!(check(&doc), ["missing-ref"]);
}

#[test]
fn validation_names_a_reference_of_the_wrong_kind() {
    let mut doc = DrawingDoc::new_default();
    doc.features.push(base_view("v1", "v1"));
    assert_eq!(check(&doc), ["wrong-kind-ref"]);
}

#[test]
fn validation_names_a_projected_view_projected_from_a_projected_view() {
    let mut doc = DrawingDoc::new_default();
    doc.features.push(base_view("v1", "s1"));
    doc.features
        .push(projected("v2", "v1", ProjectedSide::Above, 10.0));
    doc.features
        .push(projected("v3", "v2", ProjectedSide::Right, 10.0));
    assert_eq!(check(&doc), ["wrong-kind-ref"]);
}

#[test]
fn validation_names_a_projected_cycle_as_a_wrong_parent_kind() {
    let mut doc = DrawingDoc::new_default();
    doc.features
        .push(projected("v1", "v2", ProjectedSide::Above, 10.0));
    doc.features
        .push(projected("v2", "v1", ProjectedSide::Below, 10.0));
    assert_eq!(check(&doc), ["wrong-kind-ref", "wrong-kind-ref"]);
}

#[test]
fn validation_names_a_projected_view_projected_from_a_sheet() {
    let mut doc = DrawingDoc::new_default();
    doc.features
        .push(projected("v1", "s1", ProjectedSide::Above, 10.0));
    assert_eq!(check(&doc), ["wrong-kind-ref"]);
}

#[test]
fn validation_names_a_bad_ratio() {
    let mut doc = DrawingDoc::new_default();
    if let DrawingFeature::Sheet { sheet, .. } = &mut doc.features[0] {
        sheet.scale = Ratio(0, 1);
    }
    assert_eq!(check(&doc), ["bad-ratio"]);
}

#[test]
fn validation_names_a_bad_offset() {
    let mut doc = DrawingDoc::new_default();
    doc.features.push(base_view("v1", "s1"));
    doc.features
        .push(projected("v2", "v1", ProjectedSide::Above, 0.0));
    assert_eq!(check(&doc), ["bad-offset"]);
}

#[test]
fn a_rewritten_base_view_source_loads_clean() {
    // A workspace id remap rewrites base_view.source.doc_id in place; the
    // rewritten drawing must still load with the new source id and no findings.
    let rewritten = r#"{
        "oversolved": 1,
        "kind": "drawing",
        "features": [
            {
                "id": "s1",
                "kind": "sheet",
                "sheet": {
                    "size": "A3",
                    "orientation": "landscape",
                    "scale": [1, 1],
                    "title_block": {
                        "title": "",
                        "subtitle": "",
                        "number": "",
                        "revision": "",
                        "material": "",
                        "tolerances": "",
                        "surface_finish": "",
                        "drawn_by": "",
                        "checked_by": "",
                        "approved_by": ""
                    }
                }
            },
            {
                "id": "v1",
                "kind": "base_view",
                "base_view": {
                    "sheet": "@s1",
                    "source": {"doc_id": "part-remapped", "kind": "part"},
                    "orientation": {"named": "front"},
                    "at": [100.0, 100.0]
                }
            }
        ]
    }"#;
    let value: Value = serde_json::from_str(rewritten).expect("the rewritten document parses");
    let loaded = doc_core::load::<DrawingDoc>(value, &DrawingContext::standard())
        .expect("the rewritten drawing loads");
    assert!(loaded.diagnostics.is_empty(), "{:?}", loaded.diagnostics);
    let DrawingFeature::BaseView { base_view, .. } = &loaded.doc.features[1] else {
        panic!("the second feature is a base view");
    };
    assert_eq!(base_view.source.doc_id, "part-remapped");
}

#[test]
fn validation_names_an_empty_source() {
    let mut doc = DrawingDoc::new_default();
    let mut view = base_view("v1", "s1");
    if let DrawingFeature::BaseView { base_view, .. } = &mut view {
        base_view.source.doc_id.clear();
    }
    doc.features.push(view);
    assert_eq!(check(&doc), ["empty-source"]);
}

#[test]
fn validation_names_a_parallel_frame() {
    let mut doc = DrawingDoc::new_default();
    let mut view = base_view("v1", "s1");
    if let DrawingFeature::BaseView { base_view, .. } = &mut view {
        base_view.orientation = ViewOrientation::Dir {
            dir: [0.0, 0.0, 1.0],
            up: [0.0, 0.0, 2.0],
        };
    }
    doc.features.push(view);
    assert_eq!(check(&doc), ["parallel-frame"]);
}

fn load_with(features: Vec<serde_json::Value>) -> Result<DrawingDoc, String> {
    let mut value = serde_json::to_value(DrawingDoc::new_default()).expect("the doc serialises");
    value["features"]
        .as_array_mut()
        .expect("the features are a list")
        .extend(features);
    doc_core::load::<DrawingDoc>(value, &DrawingContext::standard())
        .map(|loaded| loaded.doc)
        .map_err(|refusal| refusal.message)
}

fn leaderless(id: &str) -> serde_json::Value {
    json!({
        "kind": "note",
        "id": id,
        "note": {"attach": {"sheet": "@s1"}, "at": [10.0, 10.0], "text": "A note"}
    })
}

#[test]
fn a_leaderless_note_fails_to_load_and_is_named() {
    let mut readable = leaderless("n1");
    readable["note"]["leader"] = json!({"at": [1.0, 2.0]});
    assert_eq!(
        load_with(vec![readable.clone(), leaderless("n2")]).expect_err("the note is refused"),
        "document cannot be read: note 2: missing field `leader`"
    );
    let mut labelled = leaderless("n2");
    labelled["label"] = json!("Callout");
    assert_eq!(
        load_with(vec![readable, labelled]).expect_err("the note is refused"),
        "document cannot be read: Callout: missing field `leader`"
    );
}

#[test]
fn a_lenient_load_skips_an_unreadable_feature_and_names_it() {
    let mut readable = leaderless("n1");
    readable["note"]["leader"] = json!({"at": [1.0, 2.0]});
    let mut value = serde_json::to_value(DrawingDoc::new_default()).expect("the doc serialises");
    value["features"]
        .as_array_mut()
        .expect("the features are a list")
        .extend([readable.clone(), leaderless("n2")]);
    let loaded = doc_core::load::load_skipping::<DrawingDoc>(value, &DrawingContext::standard())
        .expect("the lenient load opens");
    assert!(loaded.diagnostics.is_empty(), "{:?}", loaded.diagnostics);
    assert_eq!(loaded.doc.features.len(), 2);
    assert_eq!(loaded.skipped.len(), 1);
    assert_eq!(loaded.skipped[0].name, "note 2");
    assert_eq!(loaded.skipped[0].kind.as_deref(), Some("note"));
    assert!(loaded.skipped[0].reason.contains("missing field `leader`"));
    let saved = serde_json::to_value(&loaded.doc).expect("the loaded doc serialises");
    assert_eq!(saved["features"][1], readable);
}

#[test]
fn a_text_and_a_free_tip_load_and_resave_unchanged() {
    let features = vec![
        json!({
            "kind": "note",
            "id": "n1",
            "note": {
                "attach": {"sheet": "@s1"},
                "at": [10.0, 10.0],
                "text": "A note",
                "leader": {"at": [1.0, 2.0]}
            }
        }),
        super::text_feature("t1", json!({"sheet": "@s1"})),
    ];
    let doc = load_with(features.clone()).expect("both load");
    assert!(check(&doc).is_empty());
    let saved = serde_json::to_value(&doc).expect("the doc serialises");
    assert_eq!(saved["features"].as_array().unwrap()[1..], features);
}

#[test]
fn a_text_with_a_leader_is_refused() {
    let mut text = super::text_feature("t1", json!({"sheet": "@s1"}));
    text["text"]["leader"] = json!({"at": [1.0, 2.0]});
    let message = load_with(vec![text]).expect_err("a text has no leader");
    assert!(
        message.contains("text 1: unknown field `leader`"),
        "{message}"
    );
}

#[test]
fn validation_names_an_anchored_tip_on_a_sheet_note() {
    let mut doc = DrawingDoc::new_default();
    let mut feature = note("n1", NoteAttach::Sheet(Ref::new("s1")), "A note");
    if let DrawingFeature::Note { note, .. } = &mut feature {
        note.leader.anchor = Some(Anchor {
            r#ref: "q1".to_string(),
            role: AnchorRole::Whole,
            instance: None,
        });
    }
    doc.features.push(feature);
    assert_eq!(check(&doc), ["leader-anchor-on-sheet"]);
}

#[test]
fn validation_names_an_empty_note() {
    let mut doc = DrawingDoc::new_default();
    doc.features
        .push(note("n1", NoteAttach::Sheet(Ref::new("s1")), ""));
    assert_eq!(check(&doc), ["empty-note-text"]);
}

#[test]
fn validation_names_two_views_on_the_same_side() {
    let mut doc = DrawingDoc::new_default();
    doc.features.push(base_view("v1", "s1"));
    doc.features
        .push(projected("v2", "v1", ProjectedSide::Above, 10.0));
    doc.features
        .push(projected("v3", "v1", ProjectedSide::Above, 20.0));
    assert_eq!(check(&doc), ["duplicate-side"]);
}

#[test]
fn validation_names_a_format_mismatch() {
    let mut doc = DrawingDoc::new_default();
    doc.oversolved = 2;
    assert_eq!(check(&doc), ["format"]);
}

#[test]
fn an_unknown_feature_field_is_refused_by_name() {
    let mut value =
        serde_json::to_value(DrawingDoc::new_default()).expect("the document serialises");
    value["features"][0]["bogus"] = json!(1);
    let error = doc_core::load::<DrawingDoc>(value, &DrawingContext::standard())
        .expect_err("the unknown field refuses");
    assert!(error.message.contains("bogus"), "{}", error.message);
}

#[test]
fn a_centre_mark_round_trips_through_json() {
    let mut doc = DrawingDoc::new_default();
    doc.features.push(base_view("v1", "s1"));
    doc.features.push(DrawingFeature::CentreMark {
        id: "m1".to_string(),
        label: None,
        visible: None,
        centre_mark: CentreMarkDef {
            view: Ref::new("v1"),
            anchor: Anchor {
                r#ref: "q-circle".to_string(),
                role: AnchorRole::Center,
                instance: None,
            },
            last: None,
        },
    });
    let first = serde_json::to_string(&doc).expect("the document serialises");
    let value: Value = serde_json::from_str(&first).expect("the document parses");
    let loaded = doc_core::load::<DrawingDoc>(value, &DrawingContext::standard())
        .expect("the centre mark loads");
    assert!(loaded.diagnostics.is_empty(), "{:?}", loaded.diagnostics);
    assert_eq!(
        serde_json::to_string(&loaded.doc).expect("the loaded document serialises"),
        first
    );
}

#[test]
fn an_old_base_view_centre_marks_option_loads_and_resaves_without_the_key() {
    let mut value = serde_json::to_value(DrawingDoc::new_default()).expect("the doc serialises");
    value["features"]
        .as_array_mut()
        .expect("the features are a list")
        .push(json!({
            "kind": "base_view",
            "id": "v1",
            "base_view": {
                "sheet": "@s1",
                "source": {"doc_id": "part-demo", "kind": "part"},
                "orientation": {"named": "front"},
                "at": [100.0, 100.0],
                "centre_marks": "marks"
            }
        }));
    let loaded = doc_core::load::<DrawingDoc>(value, &DrawingContext::standard())
        .expect("the old view loads");
    assert!(loaded.diagnostics.is_empty(), "{:?}", loaded.diagnostics);
    let saved = serde_json::to_value(&loaded.doc).expect("the loaded doc serialises");
    assert!(
        saved["features"][1]["base_view"]
            .get("centre_marks")
            .is_none(),
        "the retired option stays omitted: {saved}"
    );
}

#[test]
fn an_old_projected_view_centre_marks_option_loads_and_resaves_without_the_key() {
    let mut value = serde_json::to_value(DrawingDoc::new_default()).expect("the doc serialises");
    value["features"]
        .as_array_mut()
        .expect("the features are a list")
        .push(json!({
            "kind": "base_view",
            "id": "v1",
            "base_view": {
                "sheet": "@s1",
                "source": {"doc_id": "part-demo", "kind": "part"},
                "orientation": {"named": "front"},
                "at": [100.0, 100.0]
            }
        }));
    value["features"]
        .as_array_mut()
        .expect("the features are a list")
        .push(json!({
            "kind": "projected_view",
            "id": "v2",
            "projected_view": {
                "parent": "@v1",
                "from": "above",
                "offset": 40.0,
                "centre_marks": "marks_and_lines"
            }
        }));
    let loaded = doc_core::load::<DrawingDoc>(value, &DrawingContext::standard())
        .expect("the old projected view loads");
    assert!(loaded.diagnostics.is_empty(), "{:?}", loaded.diagnostics);
    let saved = serde_json::to_value(&loaded.doc).expect("the loaded doc serialises");
    assert!(
        saved["features"][2]["projected_view"]
            .get("centre_marks")
            .is_none(),
        "the retired option stays omitted: {saved}"
    );
}

#[test]
fn validation_names_a_bad_centre_mark_role() {
    let mut doc = DrawingDoc::new_default();
    doc.features.push(base_view("v1", "s1"));
    doc.features.push(DrawingFeature::CentreMark {
        id: "m1".to_string(),
        label: None,
        visible: None,
        centre_mark: CentreMarkDef {
            view: Ref::new("v1"),
            anchor: Anchor {
                r#ref: "q1".to_string(),
                role: AnchorRole::Whole,
                instance: None,
            },
            last: None,
        },
    });
    assert_eq!(check(&doc), ["bad-centre-mark-role"]);
}

#[test]
fn validation_names_a_centre_mark_that_targets_a_sheet() {
    let mut doc = DrawingDoc::new_default();
    doc.features.push(DrawingFeature::CentreMark {
        id: "m1".to_string(),
        label: None,
        visible: None,
        centre_mark: CentreMarkDef {
            view: Ref::new("s1"),
            anchor: Anchor {
                r#ref: "q1".to_string(),
                role: AnchorRole::Center,
                instance: None,
            },
            last: None,
        },
    });
    assert_eq!(check(&doc), ["wrong-kind-ref"]);
}

#[test]
fn the_full_document_is_valid() {
    assert!(check(&full_document()).is_empty());
}

#[test]
fn the_default_document_hashes_stably() {
    let session = session();
    let first = doc_hash_of(session.doc());
    let second = doc_hash_of(&DrawingDoc::new_default());
    assert_eq!(first, second);
    assert_eq!(first.len(), 64);
}

#[test]
fn validation_names_a_negative_symmetric_tolerance() {
    let mut doc = DrawingDoc::new_default();
    doc.features.push(base_view("v1", "s1"));
    doc.features.push(DrawingFeature::Dimension {
        id: "d1".to_string(),
        label: None,
        visible: None,
        dimension: DimensionDef {
            view: Ref::new("v1"),
            kind: DimKind::Linear,
            along: Some([1.0, 0.0, 0.0]),
            rays: None,
            space: None,
            a: Anchor {
                r#ref: "q1".to_string(),
                role: AnchorRole::Whole,
                instance: None,
            },
            b: Some(Anchor {
                r#ref: "q2".to_string(),
                role: AnchorRole::Whole,
                instance: None,
            }),
            text_at: [0.0, -10.0],
            text: None,
            precision: None,
            tolerance: Some(Tolerance::Symmetric { value: -0.1 }),
            last: None,
        },
    });
    assert_eq!(check(&doc), vec!["bad-tolerance".to_string()]);
    let messages: Vec<String> = doc
        .validate(&DrawingContext::standard())
        .into_iter()
        .map(|diagnostic| diagnostic.message)
        .collect();
    assert_eq!(
        messages,
        vec!["dimension 1: a symmetric tolerance cannot be negative".to_string()]
    );
}

fn ranked_anchor(reference: &str) -> Anchor {
    Anchor {
        r#ref: reference.to_string(),
        role: AnchorRole::SectionEdge(SectionEdgeRole {
            extreme: None,
            rank: Some(1),
            at: None,
        }),
        instance: None,
    }
}

fn whole_anchor(reference: &str) -> Anchor {
    Anchor {
        r#ref: reference.to_string(),
        role: AnchorRole::Whole,
        instance: None,
    }
}

fn dimension_feature(id: &str, a: Anchor, b: Anchor) -> DrawingFeature {
    DrawingFeature::Dimension {
        id: id.to_string(),
        label: None,
        visible: None,
        dimension: DimensionDef {
            view: Ref::new("v1"),
            kind: DimKind::Linear,
            along: Some([1.0, 0.0, 0.0]),
            rays: None,
            space: None,
            a,
            b: Some(b),
            text_at: [0.0, -10.0],
            text: None,
            precision: None,
            tolerance: None,
            last: None,
        },
    }
}

fn section_feature(id: &str, letter: Option<&str>, line: SectionLine) -> DrawingFeature {
    DrawingFeature::SectionView {
        id: id.to_string(),
        label: None,
        visible: None,
        section_view: SectionViewDef {
            parent: Ref::new("v1"),
            line,
            from: Side::Left,
            offset: 90.0,
            letter: letter.map(str::to_string),
            hidden_lines: None,
            uncut: None,
            ends: None,
            at: None,
            label_offset: None,
            line_labels: None,
            last: None,
        },
    }
}

fn detail_feature(id: &str, letter: Option<&str>) -> DrawingFeature {
    DrawingFeature::DetailView {
        id: id.to_string(),
        label: None,
        visible: None,
        detail_view: DetailViewDef {
            parent: Ref::new("v1"),
            center: [2.0, 3.0],
            radius: 5.0,
            scale: Ratio(1, 1),
            sheet: Ref::new("s1"),
            at: [330.0, 200.0],
            label_offset: None,
            circle_label: None,
            letter: letter.map(str::to_string),
        },
    }
}

fn messages_of(doc: &DrawingDoc) -> Vec<String> {
    doc.validate(&DrawingContext::standard())
        .into_iter()
        .map(|diagnostic| diagnostic.message)
        .collect()
}

#[test]
fn validation_names_a_dimension_anchor_ranked_without_an_extreme() {
    let mut doc = DrawingDoc::new_default();
    doc.features.push(base_view("v1", "s1"));
    doc.features.push(dimension_feature(
        "d1",
        ranked_anchor("q1"),
        whole_anchor("q2"),
    ));
    assert_eq!(check(&doc), ["rank-without-extreme"]);
    // The diagnostic names the dimension, as the mutation refusal does.
    assert_eq!(
        messages_of(&doc),
        vec!["dimension 1 has a section edge anchor with a rank but no extreme".to_string()]
    );
}

#[test]
fn validation_names_a_note_leader_anchor_ranked_without_an_extreme() {
    let mut doc = DrawingDoc::new_default();
    doc.features.push(base_view("v1", "s1"));
    let mut feature = note("n1", NoteAttach::View(Ref::new("v1")), "A note");
    if let DrawingFeature::Note { note, .. } = &mut feature {
        note.leader.anchor = Some(ranked_anchor("q1"));
    }
    doc.features.push(feature);
    assert_eq!(check(&doc), ["rank-without-extreme"]);
    assert_eq!(
        messages_of(&doc),
        vec!["note 1 has a section edge anchor with a rank but no extreme".to_string()]
    );
}

#[test]
fn validation_names_a_section_line_anchor_ranked_without_an_extreme() {
    let mut doc = DrawingDoc::new_default();
    doc.features.push(base_view("v1", "s1"));
    doc.features.push(section_feature(
        "v2",
        Some("A"),
        SectionLine::Through {
            orientation: LineOrientation::Vertical,
            anchor: ranked_anchor("q1"),
        },
    ));
    assert_eq!(check(&doc), ["rank-without-extreme"]);
}

#[test]
fn validation_accepts_a_ranked_anchor_with_an_extreme() {
    let mut doc = DrawingDoc::new_default();
    doc.features.push(base_view("v1", "s1"));
    let mut anchor = ranked_anchor("q1");
    if let AnchorRole::SectionEdge(role) = &mut anchor.role {
        role.extreme = Some(crate::doc::features::Extreme::XMin);
    }
    doc.features
        .push(dimension_feature("d1", anchor, whole_anchor("q2")));
    assert!(check(&doc).is_empty());
}

#[test]
fn validation_names_whitespace_only_section_and_detail_letters() {
    for (feature, kind) in [
        (
            section_feature(
                "v2",
                Some("   "),
                SectionLine::At {
                    orientation: LineOrientation::Vertical,
                    position: 0.0,
                },
            ),
            "section",
        ),
        (detail_feature("d1", Some(" \t")), "detail"),
    ] {
        let mut doc = DrawingDoc::new_default();
        doc.features.push(base_view("v1", "s1"));
        doc.features.push(feature);
        assert_eq!(check(&doc), ["empty-letter"], "{kind}");
    }
}

#[test]
fn validation_names_a_dimension_second_anchor_ranked_without_an_extreme() {
    let mut doc = DrawingDoc::new_default();
    doc.features.push(base_view("v1", "s1"));
    doc.features.push(dimension_feature(
        "d1",
        whole_anchor("q1"),
        ranked_anchor("q2"),
    ));
    assert_eq!(check(&doc), ["rank-without-extreme"]);
}

#[test]
fn validation_preserves_non_blank_letters_unchanged() {
    for letter in [" A", "AA", "É"] {
        let mut doc = DrawingDoc::new_default();
        doc.features.push(base_view("v1", "s1"));
        doc.features.push(detail_feature("d1", Some(letter)));
        assert!(check(&doc).is_empty(), "{letter:?}");
    }
    for letter in [" A", "AA", "É"] {
        let mut doc = DrawingDoc::new_default();
        doc.features.push(base_view("v1", "s1"));
        doc.features.push(section_feature(
            "v2",
            Some(letter),
            SectionLine::At {
                orientation: LineOrientation::Vertical,
                position: 0.0,
            },
        ));
        assert!(check(&doc).is_empty(), "{letter:?}");
    }
    // An absent letter is derived, not blank.
    let mut doc = DrawingDoc::new_default();
    doc.features.push(base_view("v1", "s1"));
    doc.features.push(detail_feature("d1", None));
    assert!(check(&doc).is_empty());
}

#[test]
fn validation_still_reports_a_duplicate_letter_once_for_the_later_view() {
    let mut doc = DrawingDoc::new_default();
    doc.features.push(base_view("v1", "s1"));
    doc.features.push(section_feature(
        "v2",
        Some("A"),
        SectionLine::At {
            orientation: LineOrientation::Vertical,
            position: 0.0,
        },
    ));
    doc.features.push(detail_feature("d1", Some("A")));
    assert_eq!(check(&doc), ["duplicate-letter"]);
}
