//! A dimension or centre mark that lost its reference stays drawn as it last
//! was, and what it last was survives a save.

use std::path::Path;

use export_2d::style::Colour;
use export_2d::Primitive;
use serde_json::{json, Value};

use crate::doc::DrawingDoc;
use crate::last_good::LastGood;
use crate::projection::{decode, EdgeGeom, Projection};
use crate::render::{Deriver, ProjectionStore};
use crate::resolutions::{ResolutionRow, ResolutionStatus, ResolutionStore};

/// A change to the stored drawing.
type Edit = dyn Fn(&mut Value);

const GENERATION: &str = "g1";
const SOURCE: &str = "part-demo";
const FRONT: &str = "box-hole-front";
const LEFT: usize = 5;
const RIGHT: usize = 8;
const BOTTOM: usize = 1;
const HOLE: usize = 12;

pub(super) fn fixture(name: &str) -> Projection {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join(format!("tests/fixtures/{name}.dvp"));
    let bytes =
        std::fs::read(&path).unwrap_or_else(|error| panic!("read {}: {error}", path.display()));
    decode(&bytes).unwrap_or_else(|error| panic!("{name}: {error}"))
}

pub(super) fn edge(projection: &Projection, index: usize, role: &str) -> Value {
    let query = projection
        .edge_query(&projection.edges[index])
        .expect("the edge is named");
    json!({"ref": query, "role": role})
}

pub(super) fn drawing(annotation: Value, orientation: &str) -> DrawingDoc {
    let mut view = super::base_view_feature("v1", "@s1");
    view["base_view"]["orientation"] = json!({"named": orientation});
    serde_json::from_value(super::document(vec![
        super::sheet_feature("s1"),
        view,
        annotation,
    ]))
    .expect("the drawing parses")
}

pub(super) fn dimension(def: Value) -> Value {
    let mut dimension = json!({"view": "@v1", "text_at": [12.0, -18.0]});
    for (key, value) in def.as_object().expect("the def is an object") {
        dimension[key] = value.clone();
    }
    json!({"kind": "dimension", "id": "d1", "dimension": dimension})
}

/// The width from corner to corner, on an edge that no extension line runs
/// along: the last state stores the corners and not the edge, so only then is
/// a lost dimension the live one to the last stroke.
fn width(projection: &Projection) -> Value {
    dimension(json!({
        "kind": "linear", "along": [1.0, 0.0, 0.0],
        "a": edge(projection, BOTTOM, "start"), "b": edge(projection, BOTTOM, "end"),
    }))
}

pub(super) fn edited(doc: &DrawingDoc, edit: impl FnOnce(&mut Value)) -> DrawingDoc {
    let mut value = serde_json::to_value(doc).expect("the document serialises");
    edit(&mut value);
    serde_json::from_value(value).expect("the edited document parses")
}

/// How every anchor of the source answers.
fn answers(projection: &Projection, status: ResolutionStatus) -> ResolutionStore {
    let mut store = ResolutionStore::default();
    let edges = projection
        .edges
        .iter()
        .filter_map(|edge| projection.edge_query(edge));
    let faces = projection
        .faces
        .iter()
        .filter_map(|face| projection.face_query(face));
    store.merge(
        SOURCE,
        GENERATION,
        edges.chain(faces).map(|query| ResolutionRow {
            query: query.to_string(),
            status,
            minted: (status == ResolutionStatus::Resolved).then(|| query.to_string()),
            instance: None,
            message: None,
        }),
    );
    store
}

fn derive(
    deriver: &mut Deriver,
    doc: &DrawingDoc,
    projection: Option<&Projection>,
    status: ResolutionStatus,
) {
    let resolutions = projection.map_or_else(ResolutionStore::default, |projection| {
        answers(projection, status)
    });
    derive_with(deriver, doc, projection, &resolutions);
}

fn derive_with(
    deriver: &mut Deriver,
    doc: &DrawingDoc,
    projection: Option<&Projection>,
    resolutions: &ResolutionStore,
) {
    let mut store = ProjectionStore::default();
    if let Some(projection) = projection {
        let request = crate::render::projection_requests(doc).remove(0);
        store.insert_decoded("v1", &request.key, GENERATION, projection.clone());
    }
    deriver.update(doc, &mut store, resolutions);
}

pub(super) fn good(deriver: &mut Deriver, doc: &DrawingDoc, projection: &Projection) {
    derive(deriver, doc, Some(projection), ResolutionStatus::Resolved);
}

pub(super) fn lose(deriver: &mut Deriver, doc: &DrawingDoc, projection: &Projection) {
    derive(deriver, doc, Some(projection), ResolutionStatus::Unresolved);
}

/// Lose the named elements alone; every other one still answers.
pub(super) fn lose_only(
    deriver: &mut Deriver,
    doc: &DrawingDoc,
    projection: &Projection,
    gone: &[&str],
) {
    let mut resolutions = answers(projection, ResolutionStatus::Resolved);
    resolutions.merge(
        SOURCE,
        GENERATION,
        gone.iter().map(|query| ResolutionRow {
            query: query.to_string(),
            status: ResolutionStatus::Unresolved,
            minted: None,
            instance: None,
            message: None,
        }),
    );
    derive_with(deriver, doc, Some(projection), &resolutions);
}

pub(super) fn primitives(deriver: &Deriver) -> Vec<Primitive> {
    deriver.model().views[0].dimensions.primitives.clone()
}

/// What the document draws while its references are good.
fn live(doc: &DrawingDoc, projection: &Projection) -> Vec<Primitive> {
    let mut deriver = Deriver::new();
    good(&mut deriver, doc, projection);
    let out = primitives(&deriver);
    assert!(!out.is_empty(), "the annotation draws");
    out
}

fn red(mut primitives: Vec<Primitive>) -> Vec<Primitive> {
    crate::annotate::mark_lost(&mut primitives);
    primitives
}

fn reopened(deriver: &Deriver, doc: &DrawingDoc) -> (DrawingDoc, Deriver) {
    let text = serde_json::to_string(&deriver.last_good().merged(doc)).expect("the save text");
    let mut saved: DrawingDoc = serde_json::from_str(&text).expect("the saved drawing opens");
    let last_good = LastGood::take_from(&mut saved);
    assert_eq!(&saved, doc, "opening leaves the authored document");
    (saved, Deriver::with_last_good(last_good))
}

fn close(a: &[Primitive], b: &[Primitive]) {
    // Equal up to the unit round trip's last bits, which no writer prints.
    let text = |primitives: &[Primitive]| {
        export_2d::svg::write_group(
            "g",
            297.0,
            primitives,
            &crate::style::table(),
            export_2d::svg::Mode::Export,
        )
    };
    assert_eq!(text(a), text(b));
}

#[test]
fn every_kind_stays_drawn_through_loss_save_and_reopen() {
    let front = fixture(FRONT);
    let iso = fixture("box-hole-iso");
    let inch = fixture("inch-plate-front");
    let cases = [
        ("linear", width(&front), "front", &front, "two_points"),
        (
            "point line",
            dimension(json!({
                "kind": "aligned",
                "a": edge(&front, HOLE, "center"), "b": edge(&front, RIGHT, "whole"),
            })),
            "front",
            &front,
            "point_line",
        ),
        (
            "parallel",
            dimension(json!({
                "kind": "aligned",
                "a": edge(&front, LEFT, "whole"), "b": edge(&front, RIGHT, "whole"),
            })),
            "front",
            &front,
            "parallel_lines",
        ),
        (
            "radius",
            dimension(json!({"kind": "radius", "a": edge(&front, HOLE, "whole")})),
            "front",
            &front,
            "circle",
        ),
        (
            "diameter",
            dimension(json!({"kind": "diameter", "a": edge(&front, HOLE, "whole")})),
            "front",
            &front,
            "circle",
        ),
        (
            "oblique circle",
            dimension(json!({"kind": "radius", "a": edge(&iso, HOLE, "whole")})),
            "iso",
            &iso,
            "ellipse",
        ),
        (
            "angle",
            dimension(json!({
                "kind": "angle",
                "a": edge(&front, BOTTOM, "whole"), "b": edge(&front, LEFT, "whole"),
            })),
            "front",
            &front,
            "angle",
        ),
        (
            // The text is right of the corner and below it, the wedge above.
            "held angle with its text outside",
            dimension(json!({
                "kind": "angle", "rays": [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0]],
                "a": edge(&front, BOTTOM, "whole"), "b": edge(&front, LEFT, "whole"),
            })),
            "front",
            &front,
            "angle",
        ),
        (
            "inch source",
            dimension(json!({"kind": "aligned", "a": edge(&inch, 1, "whole")})),
            "front",
            &inch,
            "two_points",
        ),
    ];
    for (name, annotation, orientation, projection, stored) in cases {
        let doc = drawing(annotation, orientation);
        let expected = red(live(&doc, projection));

        let mut deriver = Deriver::new();
        good(&mut deriver, &doc, projection);
        assert_eq!(deriver.model().dimension_reports[0].status, "ok", "{name}");
        lose(&mut deriver, &doc, projection);
        // The stored foot does not know the edge it lies on, so the extension
        // line along that edge, the first stroke, starts at the foot again.
        let compared = usize::from(stored == "point_line");
        let same = |drawn: &[Primitive]| {
            assert_eq!(drawn.len(), expected.len(), "{name}");
            close(&drawn[compared..], &expected[compared..]);
        };
        same(&primitives(&deriver));
        let report = &deriver.model().dimension_reports[0];
        assert_eq!(report.status, "error", "{name}");
        assert_eq!(report.value, None, "{name}: an old value is never current");
        assert_eq!(report.text, None, "{name}");

        let saved = serde_json::to_value(deriver.last_good().merged(&doc)).expect("the save");
        assert!(
            saved["features"][2]["dimension"]["last"]["measurement"][stored].is_object(),
            "{name}: {saved}"
        );
        let (reopened_doc, mut reopened) = reopened(&deriver, &doc);
        lose(&mut reopened, &reopened_doc, projection);
        same(&primitives(&reopened));
    }
}

#[test]
fn a_lost_dimension_follows_its_view_scale_unit_and_text() {
    let front = fixture(FRONT);
    let doc = drawing(width(&front), "front");
    let edits: [(&str, &Edit); 5] = [
        ("view move", &|doc| {
            doc["features"][1]["base_view"]["at"] = json!([170.0, 130.0]);
        }),
        ("scale", &|doc| {
            doc["features"][1]["base_view"]["scale"] = json!([2, 1]);
        }),
        ("unit", &|doc| doc["length_unit"] = json!("inch")),
        ("text move", &|doc| {
            doc["features"][2]["dimension"]["text_at"] = json!([-9.0, 31.0]);
        }),
        ("decimals and override", &|doc| {
            doc["features"][2]["dimension"]["precision"] = json!(3);
            doc["features"][2]["dimension"]["text"] = json!("2x <>");
        }),
    ];
    for (name, edit) in edits {
        let mut deriver = Deriver::new();
        good(&mut deriver, &doc, &front);
        lose(&mut deriver, &doc, &front);
        let changed = edited(&doc, edit);
        lose(&mut deriver, &changed, &front);
        assert_eq!(primitives(&deriver), red(live(&changed, &front)), "{name}");
    }
}

#[test]
fn the_last_good_state_wins_over_the_first_one() {
    let front = fixture(FRONT);
    let mut grown = front.clone();
    for row in &mut grown.edges {
        if let EdgeGeom::Line { start, end } = &mut row.geom {
            start[0] *= 1.5;
            end[0] *= 1.5;
        }
    }
    let doc = drawing(width(&front), "front");
    let mut deriver = Deriver::new();
    good(&mut deriver, &doc, &front);
    let first = deriver.model().dimension_reports[0].value.expect("a value");
    good(&mut deriver, &doc, &grown);
    let second = deriver.model().dimension_reports[0].value.expect("a value");
    assert!((second - first * 1.5).abs() < 1e-9);
    lose(&mut deriver, &doc, &grown);
    assert_eq!(primitives(&deriver), red(live(&doc, &grown)));
}

#[test]
fn a_changed_question_has_no_last_answer_until_it_is_changed_back() {
    let front = fixture(FRONT);
    let doc = drawing(
        dimension(json!({"kind": "radius", "a": edge(&front, HOLE, "whole")})),
        "front",
    );
    let mut deriver = Deriver::new();
    good(&mut deriver, &doc, &front);
    lose(&mut deriver, &doc, &front);
    let lost = primitives(&deriver);

    let reanchored = edge(&front, LEFT, "whole");
    let edits: [(&str, Box<Edit>); 4] = [
        (
            "kind",
            Box::new(|doc| doc["features"][2]["dimension"]["kind"] = json!("diameter")),
        ),
        (
            "space",
            Box::new(|doc| doc["features"][2]["dimension"]["space"] = json!("3d")),
        ),
        (
            "anchor",
            Box::new(move |doc| doc["features"][2]["dimension"]["a"] = reanchored.clone()),
        ),
        (
            "orientation",
            Box::new(|doc| {
                doc["features"][1]["base_view"]["orientation"] = json!({"named": "back"})
            }),
        ),
    ];
    for (name, edit) in edits {
        let changed = edited(&doc, edit);
        lose(&mut deriver, &changed, &front);
        let marks = primitives(&deriver);
        assert!(
            matches!(marks.as_slice(), [Primitive::Text { text, .. }] if text == "?"),
            "{name}: {marks:?}"
        );
        assert_eq!(marks[0].style().colour, Some(Colour::RED), "{name}");
        let saved = serde_json::to_value(deriver.last_good().merged(&changed)).expect("the save");
        assert!(
            saved["features"][2]["dimension"].get("last").is_none(),
            "{name}: a state that answers another question is not saved"
        );
    }
    lose(&mut deriver, &doc, &front);
    assert_eq!(primitives(&deriver), lost, "an undone edit finds it again");
    good(&mut deriver, &doc, &front);
    assert_eq!(
        primitives(&deriver),
        live(&doc, &front),
        "it measures again"
    );
}

#[test]
fn an_undone_kind_change_finds_its_answer_though_the_reference_went_in_between() {
    let front = fixture(FRONT);
    let radius = drawing(
        dimension(json!({"kind": "radius", "a": edge(&front, HOLE, "whole")})),
        "front",
    );
    let diameter = edited(&radius, |doc| {
        doc["features"][2]["dimension"]["kind"] = json!("diameter");
    });
    let mut deriver = Deriver::new();
    good(&mut deriver, &radius, &front);
    good(&mut deriver, &diameter, &front);
    lose(&mut deriver, &diameter, &front);
    lose(&mut deriver, &radius, &front);
    assert_eq!(primitives(&deriver), red(live(&radius, &front)));
}

#[test]
fn a_refused_value_is_red_but_not_lost() {
    let iso = fixture("box-hole-iso");
    let doc = drawing(
        dimension(json!({"kind": "radius", "a": edge(&iso, HOLE, "whole")})),
        "iso",
    );
    let flat = edited(&doc, |doc| {
        doc["features"][2]["dimension"]["space"] = json!("2d");
    });
    let mut deriver = Deriver::new();
    good(&mut deriver, &flat, &iso);
    let report = &deriver.model().dimension_reports[0];
    assert_eq!((report.status, report.lost), ("error", false));
    lose(&mut deriver, &flat, &iso);
    assert!(deriver.model().dimension_reports[0].lost);
}

#[test]
fn a_reopened_lost_annotation_follows_its_view_scale_and_unit() {
    // No fixture is an inch part with a circle, so the box is read as one.
    let mut inch = fixture(FRONT);
    inch.unit_to_mm = 25.4;
    let cases = [
        dimension(json!({"kind": "radius", "a": edge(&inch, HOLE, "whole")})),
        json!({
            "kind": "centre_mark", "id": "m1",
            "centre_mark": {"view": "@v1", "anchor": edge(&inch, HOLE, "center")},
        }),
    ];
    for annotation in cases {
        let doc = drawing(annotation, "front");
        let mut deriver = Deriver::new();
        good(&mut deriver, &doc, &inch);
        let (doc, mut deriver) = reopened(&deriver, &doc);
        let moved = edited(&doc, |doc| {
            doc["length_unit"] = json!("inch");
            doc["features"][1]["base_view"]["at"] = json!([170.0, 130.0]);
            doc["features"][1]["base_view"]["scale"] = json!([1, 2]);
        });
        lose(&mut deriver, &moved, &inch);
        close(&primitives(&deriver), &red(live(&moved, &inch)));
    }
}

#[test]
fn a_pending_dimension_draws_its_last_state_in_ink() {
    let front = fixture(FRONT);
    let doc = drawing(width(&front), "front");
    let mut deriver = Deriver::new();
    good(&mut deriver, &doc, &front);
    let (doc, mut deriver) = reopened(&deriver, &doc);
    derive(&mut deriver, &doc, None, ResolutionStatus::Resolved);
    assert_eq!(deriver.model().dimension_reports[0].status, "pending");
    let shown = primitives(&deriver);
    assert!(shown.len() > 1, "not a lone mark: {shown:?}");
    assert!(shown.iter().all(|shape| shape.style().colour.is_none()));
    assert_eq!(
        deriver.export_notes(None, None),
        ["Dimension 1 in Base view 1 was not measured again; it is printed as it last was."]
    );
    let svg = deriver.export_sheet("s1").expect("the sheet exports");
    assert!(svg.contains(">40<") && !svg.contains("#d00000"));
}

#[test]
fn a_group_revision_covers_the_recalled_state() {
    let front = fixture(FRONT);
    let doc = drawing(width(&front), "front");
    let revision = |quantity: f64| {
        let mut deriver = Deriver::new();
        good(&mut deriver, &doc, &front);
        let mut saved = deriver.last_good().merged(&doc);
        saved = edited(&saved, |doc| {
            doc["features"][2]["dimension"]["last"]["quantity"] = json!(quantity);
        });
        let last_good = LastGood::take_from(&mut saved);
        let mut deriver = Deriver::with_last_good(last_good);
        lose(&mut deriver, &saved, &front);
        deriver.model().views[0].dimensions_rev
    };
    assert_eq!(revision(30.0), revision(30.0));
    assert_ne!(revision(30.0), revision(40.0));
}

#[test]
fn a_lost_centre_mark_stays_drawn_and_survives_a_save() {
    let front = fixture(FRONT);
    let top = fixture("box-hole-top");
    let face = top
        .faces
        .iter()
        .position(|face| matches!(face.facts, crate::projection::SurfaceFacts::Cylinder { .. }))
        .expect("the hole face");
    let axis = json!({
        "ref": top.face_query(&top.faces[face]).expect("the face is named"), "role": "axis",
    });
    let cases = [
        ("cross", edge(&front, HOLE, "center"), "front", &front),
        ("line", axis, "top", &top),
    ];
    for (stored, anchor, orientation, projection) in cases {
        let mark = json!({
            "kind": "centre_mark", "id": "m1",
            "centre_mark": {"view": "@v1", "anchor": anchor},
        });
        let doc = drawing(mark, orientation);
        let expected = red(live(&doc, projection));
        let mut deriver = Deriver::new();
        good(&mut deriver, &doc, projection);
        lose(&mut deriver, &doc, projection);
        assert_eq!(primitives(&deriver), expected, "{stored}");
        let report = &deriver.model().centre_mark_reports[0];
        assert_eq!(report.status, "error");
        let message = report.message.clone().expect("a sentence");
        assert!(
            message.ends_with("lost its reference. Delete it and insert a new one."),
            "{message}"
        );
        let saved = serde_json::to_value(deriver.last_good().merged(&doc)).expect("the save");
        assert!(saved["features"][2]["centre_mark"]["last"][stored].is_object());
        let (doc, mut deriver) = reopened(&deriver, &doc);
        lose(&mut deriver, &doc, projection);
        assert_eq!(primitives(&deriver), expected, "{stored}");
        assert_eq!(deriver.export_notes(None, None).len(), 1);
    }
}
