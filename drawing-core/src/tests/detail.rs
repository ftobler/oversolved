//! A detail view against its parent: the circle keeps its place on the part,
//! the picture gets its border, and what has a size on paper keeps it.

use std::path::Path;

use doc_core::session::Session;
use export_2d::Primitive;
use serde_json::{json, Value};

use crate::context::DrawingContext;
use crate::detail_tool::{detail_spot, starting_scale};
use crate::doc::features::{CircleLabelPlace, DrawingFeature, Ratio};
use crate::doc::validate::validate;
use crate::doc::DrawingDoc;
use crate::layout::Placement;
use crate::mutations::{DetailField, DetailFieldValue, DrawingMutation};
use crate::projection::{decode, Projection, Region, RegionCurve, RegionLoop};
use crate::projection::{Curve2d, SurfaceFacts};
use crate::render::{
    projection_requests_with_store, Deriver, ProjectionStore, ViewModel, ViewStatus,
};
use crate::resolutions::ResolutionStore;
use crate::style;

/// Beside the lower left corner of every fixture's picture.
const CENTRE: [f64; 2] = [2.0, 3.0];
const RADIUS: f64 = 5.0;

fn fixture(stem: &str) -> Projection {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join(format!("tests/fixtures/{stem}.dvp"));
    decode(&std::fs::read(path).expect("the fixture reads")).expect("the fixture decodes")
}

/// A base view with a view to its right and a section, and a detail of `parent`.
fn drawing(parent: &str, base_scale: [u32; 2], detail_scale: [u32; 2]) -> Value {
    let mut base = super::base_view_feature("v1", "@s1");
    base["base_view"]["scale"] = json!(base_scale);
    super::document(vec![
        super::sheet_feature("s1"),
        base,
        super::projected_feature("v2", "@v1", "left", 90.0),
        json!({"kind": "section_view", "id": "v3", "section_view": {
            "parent": "@v1", "from": "right", "offset": 90.0, "letter": "A",
            "line": {"type": "at", "orientation": "vertical", "position": 0.0},
        }}),
        json!({"kind": "detail_view", "id": "d1", "detail_view": {
            "parent": format!("@{parent}"), "center": CENTRE, "radius": RADIUS,
            "scale": detail_scale, "sheet": "@s1", "at": [330.0, 200.0], "letter": "B",
        }}),
    ])
}

fn parsed(doc: Value) -> DrawingDoc {
    serde_json::from_value(doc).expect("the drawing parses")
}

/// The drawing with every view's picture there; `section` replaces the cut's.
fn derive_into(deriver: &mut Deriver, doc: &DrawingDoc, section: Option<&Projection>) {
    let mut store = ProjectionStore::default();
    let resolutions = ResolutionStore::default();
    // The section asks for its cut only once its parent has a picture.
    for _ in 0..2 {
        let requests = projection_requests_with_store(doc, &store, &resolutions);
        store.note_requests(&requests);
        for request in requests.iter().filter(|request| !request.waiting) {
            let projection = match request.view.as_str() {
                "v1" => fixture("box-hole-front"),
                "v2" => fixture("box-hole-right"),
                _ => section
                    .cloned()
                    .unwrap_or_else(|| fixture("box-hole-section")),
            };
            store.insert_decoded(&request.view, &request.key, "g1", projection);
        }
    }
    deriver.update(doc, &mut store, &resolutions);
}

fn derived(doc: Value) -> Deriver {
    let mut deriver = Deriver::new();
    derive_into(&mut deriver, &parsed(doc), None);
    deriver
}

fn view<'a>(deriver: &'a Deriver, id: &str) -> &'a ViewModel {
    let views = &deriver.model().views;
    views
        .iter()
        .find(|view| view.id == id)
        .expect("the view draws")
}

fn circle(primitive: &Primitive) -> Option<([f64; 2], f64)> {
    match primitive {
        Primitive::Circle { centre, radius, .. } => Some((*centre, *radius)),
        _ => None,
    }
}

fn picked<'a>(primitives: &'a [Primitive], pick: &str) -> Vec<&'a Primitive> {
    primitives
        .iter()
        .filter(|primitive| primitive.style().pick.as_deref() == Some(pick))
        .collect()
}

fn assert_near(found: [f64; 2], wanted: [f64; 2], what: &str) {
    assert!(
        (found[0] - wanted[0]).hypot(found[1] - wanted[1]) <= 1e-9,
        "{what}: {found:?}, not {wanted:?}"
    );
}

#[test]
fn the_circle_frames_the_same_spot_at_every_parent_scale() {
    for parent in ["v1", "v2", "v3"] {
        for (scale, ratio) in [([1, 1], 1.0), ([2, 1], 2.0), ([1, 2], 0.5)] {
            let deriver = derived(drawing(parent, scale, [5, 1]));
            let on = view(&deriver, parent);
            let (centre, radius) = picked(&on.notes.primitives, "dc:d1")
                .into_iter()
                .find_map(circle)
                .expect("the parent draws the circle");
            let what = format!("{parent} at {scale:?}");
            assert_near(on.placement.sheet_to_model(centre), CENTRE, &what);
            assert!((radius - RADIUS * ratio).abs() <= 1e-9, "{what}: {radius}");
            let detail = &view(&deriver, "d1").placement;
            assert_near(detail.sheet_to_model(detail.at), CENTRE, &what);
            assert!((detail.scale - 5.0).abs() <= 1e-9, "its own scale stays");
        }
    }
}

#[test]
fn the_picture_ends_in_a_thin_circle_that_picks_the_view() {
    for (scale, ratio) in [([1, 1], 1.0), ([5, 1], 5.0)] {
        let deriver = derived(drawing("v1", [2, 1], scale));
        let detail = view(&deriver, "d1");
        // The last drawn is the first hit, and every clipped line ends on the
        // border, so the border lies below them all.
        let picks: Vec<Option<&str>> = detail
            .geometry
            .primitives
            .iter()
            .map(|primitive| primitive.style().pick.as_deref())
            .collect();
        assert!(picks.len() > 1, "the detail shows lines");
        assert_eq!(picks[0], Some("v:d1"), "{picks:?}");
        let border = picked(&detail.geometry.primitives, "v:d1");
        assert_eq!(border.len(), 1, "one border");
        let (centre, radius) = circle(border[0]).expect("a circle");
        assert_near(centre, [330.0, 200.0], "the border's middle");
        assert!((radius - RADIUS * ratio).abs() <= 1e-9, "{radius}");
        assert_eq!(border[0].style().id, style::THIN);
    }
}

#[test]
fn a_new_radius_draws_a_new_picture() {
    let mut doc = drawing("v1", [1, 1], [2, 1]);
    let mut deriver = Deriver::new();
    derive_into(&mut deriver, &parsed(doc.clone()), None);
    doc["features"][4]["detail_view"]["radius"] = json!(9.0);
    derive_into(&mut deriver, &parsed(doc), None);
    let border = picked(&view(&deriver, "d1").geometry.primitives, "v:d1");
    assert_eq!(circle(border[0]).expect("a circle").1, 18.0);
}

/// Where an exported sheet writes a text: the middle of its words, y up.
fn exported_centre(deriver: &Deriver, words: &str) -> [f64; 2] {
    let svg = deriver.export_sheet("s1").expect("the sheet");
    let (head, _) = svg
        .split_once(&format!(">{words}</text>"))
        .expect("the text is exported");
    let (_, tag) = head.rsplit_once("translate(").expect("its place");
    let numbers: Vec<f64> = tag
        .split(')')
        .next()
        .expect("the place ends")
        .split([' ', ','])
        .map(|number| number.parse().expect("a number"))
        .collect();
    let width = export_2d::text::width(words, style::TEXT_LARGE_MM);
    [
        numbers[0] + width * 0.5,
        numbers[1] + style::TEXT_LARGE_MM * 0.5,
    ]
}

#[test]
fn an_export_shows_both_texts_where_they_were_moved_to() {
    let stood = derived(drawing("v1", [2, 1], [5, 1]));
    let doc = with_detail(
        drawing("v1", [2, 1], [5, 1]),
        "circle_label",
        json!({"angle": 180.0, "gap": 6.0}),
    );
    let moved = derived(with_detail(doc, "label_offset", json!([20.0, -35.0])));
    let middle = view(&moved, "v1").placement.model_to_sheet(CENTRE);
    for (words, wanted) in [
        ("B", [middle[0] - 16.0, middle[1]]),
        ("B (5:1)", [350.0, 165.0]),
    ] {
        let found = exported_centre(&moved, words);
        // The export rounds what it writes.
        let off = (found[0] - wanted[0]).hypot(found[1] - wanted[1]);
        assert!(off <= 0.01, "{words}: {found:?}, not {wanted:?}");
        let before = exported_centre(&stood, words);
        assert!((before[0] - wanted[0]).hypot(before[1] - wanted[1]) > 5.0);
    }
}

#[test]
fn a_label_place_that_is_not_finite_is_refused_and_flagged() {
    let mut session = Session::new(
        parsed(drawing("v1", [1, 1], [5, 1])),
        DrawingContext::standard(),
        7,
    );
    let detail_with = |label_offset, circle_label| {
        let mut doc = parsed(drawing("v1", [1, 1], [5, 1]));
        if let Some(DrawingFeature::DetailView { detail_view, .. }) = doc.feature_mut("d1") {
            detail_view.label_offset = label_offset;
            detail_view.circle_label = circle_label;
        }
        let findings = validate(&doc, &DrawingContext::standard());
        findings.into_iter().map(|row| row.code).collect::<Vec<_>>()
    };
    for (angle, gap) in [(f64::NAN, 1.0), (0.0, f64::INFINITY)] {
        let circle_label = CircleLabelPlace { angle, gap };
        let error = session
            .execute(&DrawingMutation::SetDetailField {
                target: "@d1".to_string(),
                field: DetailField::CircleLabel,
                value: DetailFieldValue::CircleLabel { circle_label },
            })
            .expect_err("the place is refused");
        assert_eq!(error.message, "the label position must be a finite point");
        assert_eq!(detail_with(None, Some(circle_label)), ["not-finite"]);
    }
    assert_eq!(detail_with(Some([0.0, f64::NAN]), None), ["not-finite"]);
    let place = CircleLabelPlace {
        angle: 10.0,
        gap: 1.0,
    };
    assert!(detail_with(Some([1.0, 2.0]), Some(place)).is_empty());
}

/// The hatch lines of a view, each as its two ends.
fn hatch(view: &ViewModel) -> Vec<[[f64; 2]; 2]> {
    let primitives = view.geometry.primitives.iter();
    primitives
        .filter_map(|primitive| match primitive {
            Primitive::Line { a, b, style } if style.id == style::HATCH => Some([*a, *b]),
            _ => None,
        })
        .collect()
}

#[test]
fn hatching_keeps_its_spacing_on_paper() {
    // The spot is all material: a 100 mm square around the circle.
    let mut section = fixture("box-hole-section");
    let corners = [[-50.0, -50.0], [50.0, -50.0], [50.0, 50.0], [-50.0, 50.0]];
    section.regions = vec![Region {
        body: 0,
        loops: vec![RegionLoop {
            outer: true,
            curves: (0..4)
                .map(|index| RegionCurve {
                    curve: Curve2d::Line {
                        p0: corners[index],
                        p1: corners[(index + 1) % 4],
                    },
                    face: Some(0),
                })
                .collect(),
        }],
    }];
    for scale in [1, 3, 10] {
        let mut deriver = Deriver::new();
        let doc = parsed(drawing("v3", [1, 1], [scale, 1]));
        derive_into(&mut deriver, &doc, Some(&section));
        let detail = view(&deriver, "d1");
        let mut rows: Vec<f64> = hatch(detail)
            .iter()
            .map(|[a, _]| (a[1] - a[0]) / std::f64::consts::SQRT_2)
            .collect();
        rows.sort_by(f64::total_cmp);
        assert_eq!(rows.len(), 4 * scale as usize, "{scale}:1 fills the circle");
        for pair in rows.windows(2) {
            let gap = pair[1] - pair[0];
            assert!((gap - 2.5).abs() <= 1e-9, "{scale}:1 is {gap} mm apart");
        }
        for end in hatch(detail).into_iter().flatten() {
            let away = (end[0] - 330.0).hypot(end[1] - 200.0);
            assert!(away <= RADIUS * scale as f64 + 1e-6, "{away}");
        }
    }
}

#[test]
fn the_parents_circle_and_its_label_pick_the_detail() {
    let deriver = derived(drawing("v1", [2, 1], [5, 1]));
    let parent = view(&deriver, "v1");
    let circles = picked(&parent.notes.primitives, "dc:d1");
    assert_eq!(circles.len(), 1);
    assert!(circle(circles[0]).is_some());
    let labels = picked(&parent.notes.primitives, "dl:d1");
    assert!(matches!(labels[..], [Primitive::Text { text, .. }] if text == "B"));

    let info = |pick: &str| deriver.model().pick_info(pick);
    let at = parent.placement.model_to_sheet(CENTRE);
    assert_eq!(
        info("dc:d1"),
        Some(json!({"kind": "detail_circle", "view": "d1", "at": at, "radius": 10.0}))
    );
    assert_eq!(
        info("dl:d1"),
        Some(json!({"kind": "detail_label", "view": "d1", "at": label_centre(&deriver)}))
    );
    let title = info("vl:d1").expect("the title is a pick");
    assert_eq!(title["kind"], "view_label");
    assert_eq!(title["view"], "d1");

    // The title goes by its view, so the label's box needs a name of its own.
    let on_label = deriver.model().grab_shapes("dl:d1").expect("the label");
    assert_near(on_label.text.centre, label_centre(&deriver), "its box");
    let on_title = deriver.model().grab_shapes("d1").expect("the title");
    let title_at: [f64; 2] = serde_json::from_value(title["at"].clone()).expect("a point");
    assert!((on_title.text.centre[0] - title_at[0]).abs() <= 1e-9);
    assert!(on_label.points.is_empty() && on_title.points.is_empty());
}

/// Where the middle of the label beside the circle is drawn.
fn label_centre(deriver: &Deriver) -> [f64; 2] {
    let drawn = deriver.model().views.iter();
    let labels: Vec<[f64; 2]> = drawn
        .flat_map(|view| picked(&view.notes.primitives, "dl:d1"))
        .map(|primitive| match primitive {
            Primitive::Text {
                at, height, text, ..
            } => {
                let width = export_2d::text::width(text, *height);
                [at[0] + width * 0.5, at[1] + height * 0.5]
            }
            other => panic!("the label is a text, not {other:?}"),
        })
        .collect();
    assert_eq!(labels.len(), 1, "one label");
    labels[0]
}

/// The label's middle from the circle's, as its angle in degrees and how far
/// it stands off the line.
fn label_place(deriver: &Deriver) -> [f64; 2] {
    let info = deriver.model().pick_info("dc:d1").expect("the circle");
    let at: [f64; 2] = serde_json::from_value(info["at"].clone()).expect("a point");
    let radius = info["radius"].as_f64().expect("a radius");
    let label = label_centre(deriver);
    let [dx, dy] = [label[0] - at[0], label[1] - at[1]];
    [dy.atan2(dx).to_degrees(), dx.hypot(dy) - radius]
}

fn with_detail(mut doc: Value, field: &str, value: Value) -> Value {
    doc["features"][4]["detail_view"][field] = value;
    doc
}

#[test]
fn a_label_that_was_not_moved_stands_right_of_the_circle() {
    let deriver = derived(drawing("v1", [2, 1], [5, 1]));
    let parent = view(&deriver, "v1");
    let centre = parent.placement.model_to_sheet(CENTRE);
    let labels = picked(&parent.notes.primitives, "dl:d1");
    let [Primitive::Text { at, height, .. }] = labels[..] else {
        panic!("one text");
    };
    assert_near(*at, [centre[0] + 12.0, centre[1] + 5.0], "its baseline");
    assert_eq!(*height, style::TEXT_LARGE_MM);
}

#[test]
fn a_moved_label_keeps_its_direction_and_its_gap_to_the_line() {
    let place = json!({"angle": 120.0, "gap": 7.0});
    let doc = |scale| with_detail(drawing("v1", scale, [5, 1]), "circle_label", place.clone());
    let one = doc([1, 1]);
    for (what, doc) in [
        ("as stored", one.clone()),
        ("a larger parent", doc([2, 1])),
        ("a smaller parent", doc([1, 2])),
        (
            "a larger circle",
            with_detail(one.clone(), "radius", json!(40.0)),
        ),
        (
            "a moved circle",
            with_detail(one, "center", json!([-7.0, 9.0])),
        ),
    ] {
        assert_near(label_place(&derived(doc)), [120.0, 7.0], what);
    }
}

#[test]
fn a_label_inside_stops_at_the_middle_of_a_shrunk_circle() {
    let place = json!({"angle": 0.0, "gap": -8.0});
    let doc = with_detail(drawing("v1", [2, 1], [5, 1]), "circle_label", place);
    let inside = derived(doc.clone());
    assert_near(label_place(&inside), [0.0, -8.0], "two off the middle");
    let shrunk = derived(with_detail(doc, "radius", json!(1.0)));
    let middle = view(&shrunk, "v1").placement.model_to_sheet(CENTRE);
    assert_near(label_centre(&shrunk), middle, "not past the middle");
}

#[test]
fn a_moved_label_redraws_its_parent_and_nothing_else() {
    let doc = drawing("v1", [1, 1], [2, 1]);
    let mut deriver = Deriver::new();
    derive_into(&mut deriver, &parsed(doc.clone()), None);
    let revisions = |deriver: &Deriver| {
        let views = deriver.model().views.iter();
        views.map(|view| view.notes_rev).collect::<Vec<_>>()
    };
    let before = revisions(&deriver);
    let place = json!({"angle": 270.0, "gap": 3.0});
    derive_into(
        &mut deriver,
        &parsed(with_detail(doc, "circle_label", place)),
        None,
    );
    let after = revisions(&deriver);
    assert_near(label_place(&deriver), [-90.0, 3.0], "no stale group");
    let changed: Vec<usize> = (0..after.len())
        .filter(|&index| before[index] != after[index])
        .collect();
    assert_eq!(changed, [0], "only the parent");
}

#[test]
fn the_label_field_is_set_cleared_and_undone() {
    let mut session = Session::new(
        parsed(drawing("v1", [1, 1], [5, 1])),
        DrawingContext::standard(),
        7,
    );
    let before = super::doc_value(&session);
    let set = |value: Value| json!({"type": "set_detail_field", "target": "@d1", "field": "circle_label", "value": value});
    let place = json!({"angle": 200.0, "gap": -1.5});
    super::exec_ok(&mut session, set(json!({"circle_label": place})));
    let wanted = with_detail(before.clone(), "circle_label", place);
    assert_eq!(super::doc_value(&session), wanted, "and nothing else");
    assert_eq!(
        session.undo_labels().last().map(String::as_str),
        Some("move detail label")
    );
    super::exec_ok(&mut session, set(Value::Null));
    assert_eq!(super::doc_value(&session), before);
    assert!(session.undo() && session.undo());
    assert_eq!(super::doc_value(&session), before);
}

#[test]
fn a_detail_names_its_picks_as_its_own() {
    for (parent, kind) in [("v1", "e"), ("v3", "s")] {
        let deriver = derived(drawing(parent, [1, 1], [5, 1]));
        let drawn: Vec<&str> = view(&deriver, "d1")
            .geometry
            .primitives
            .iter()
            .filter_map(|primitive| primitive.style().pick.as_deref())
            .collect();
        assert!(drawn
            .iter()
            .all(|pick| pick.split(':').nth(1) == Some("d1")));
        let prefix = format!("{kind}:d1:");
        assert!(drawn.iter().any(|pick| pick.starts_with(&prefix)));
        for pick in drawn {
            let info = deriver.model().pick_info(pick).expect("a live pick");
            assert_eq!(info["view"], "d1");
        }
    }
}

#[test]
fn an_outline_outside_the_circle_still_tells_which_side_its_twin_is() {
    // A pick on one side of a cylinder reads its extreme off the whole outline.
    let front = fixture("cylinder-front");
    assert!(front
        .faces
        .iter()
        .any(|face| matches!(face.facts, SurfaceFacts::Cylinder { .. })));
    let doc = parsed(super::document(vec![
        super::sheet_feature("s1"),
        super::base_view_feature("v1", "@s1"),
        json!({"kind": "detail_view", "id": "d1", "detail_view": {
            "parent": "@v1", "center": [1000.0, 0.0], "radius": 1.0,
            "scale": [5, 1], "sheet": "@s1", "at": [330.0, 200.0], "letter": "A",
        }}),
    ]));
    let mut store = ProjectionStore::default();
    let resolutions = ResolutionStore::default();
    let key = projection_requests_with_store(&doc, &store, &resolutions)
        .remove(0)
        .key;
    store.insert_decoded("v1", &key, "g1", front);
    let mut deriver = Deriver::new();
    deriver.update(&doc, &mut store, &resolutions);
    let outlines = |view: &str| {
        let prefix = format!("o:{view}:");
        let picks = deriver.model().picks.keys();
        picks.filter(|pick| pick.starts_with(&prefix)).count()
    };
    assert!(outlines("v1") > 0);
    assert_eq!(outlines("d1"), outlines("v1"));
    assert_eq!(
        view(&deriver, "d1").geometry.primitives.len(),
        1,
        "only the border is drawn"
    );
}

#[test]
fn a_detail_of_a_view_without_a_picture_shows_the_same_marker() {
    let doc = parsed(drawing("v1", [1, 1], [5, 1]));
    let mut deriver = Deriver::new();
    let mut store = ProjectionStore::default();
    deriver.update(&doc, &mut store, &ResolutionStore::default());
    let detail = view(&deriver, "d1");
    assert_eq!(detail.geometry.status, ViewStatus::Pending { stale: false });
    let texts = detail.geometry.primitives.iter();
    assert!(texts
        .filter_map(|primitive| match primitive {
            Primitive::Text { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .eq(["PENDING"]));
}

#[test]
fn a_new_detail_starts_at_least_twice_as_large_as_its_parent() {
    for (parent, wanted) in [
        (Ratio(1, 10), Ratio(1, 5)),
        (Ratio(1, 5), Ratio(1, 2)),
        (Ratio(1, 1), Ratio(2, 1)),
        (Ratio(2, 1), Ratio(5, 1)),
        (Ratio(10, 1), Ratio(20, 1)),
        (Ratio(20, 1), Ratio(40, 1)),
        (Ratio(50, 2), Ratio(50, 1)),
        (Ratio(25, 2), Ratio(25, 1)),
        (Ratio(u32::MAX, 1), Ratio(u32::MAX, 1)),
    ] {
        assert_eq!(starting_scale(parent), wanted, "from {parent:?}");
    }
}

#[test]
fn a_spot_is_the_model_point_under_the_pointer() {
    let doc = parsed(drawing("v1", [2, 1], [5, 1]));
    let mut deriver = Deriver::new();
    derive_into(&mut deriver, &doc, None);
    let placement: &Placement = &view(&deriver, "v1").placement;
    let spot = detail_spot(&doc, placement, placement.model_to_sheet(CENTRE));
    assert_near(spot.center, CENTRE, "the spot");
    assert_eq!(spot.mm_per_unit, 2.0);
    assert_eq!(spot.scale, Ratio(5, 1));
}
