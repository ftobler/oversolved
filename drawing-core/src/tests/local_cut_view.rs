//! What a local cut does to its view: the projections it asks for, the depth it
//! measures from the front, the line at its border, and what its tool asks
//! while pointing.

use std::path::Path;

use serde_json::{json, Value};

use crate::doc::local_cut::MAX_CORNERS;
use crate::doc::DrawingDoc;
use crate::last_good::LastGood;
use crate::layout::{plan_views, Placement};
use crate::local_cut::{
    border_dragged, border_grab, border_picture, boundary_on_sheet, BorderGrab,
};
use crate::projection::{decode, Curve2d, DepthExtent, Projection, Segment};
use crate::render::{projection_requests_recalling, Deriver, ProjectionRequest, ProjectionStore};
use crate::resolutions::ResolutionStore;
use crate::style;

const GENERATION: &str = "g1";

fn fixture(stem: &str) -> Projection {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join(format!("tests/fixtures/{stem}.dvp"));
    decode(&std::fs::read(path).expect("the fixture reads")).expect("the fixture decodes")
}

/// The front fixture with a chosen front and back along the view normal.
fn with_extent(stem: &str, near: f64, far: f64) -> Projection {
    let mut projection = fixture(stem);
    projection.depth_extent = Some(DepthExtent { near, far });
    projection
}

fn corners() -> Vec<[f64; 2]> {
    vec![[5.0, 5.0], [30.0, 5.0], [30.0, 25.0], [5.0, 25.0]]
}

fn square() -> Value {
    json!(corners())
}

fn cut(id: &str, view: &str, depth: f64, extra: Value) -> Value {
    let mut feature = json!({
        "kind": "local_cut", "id": id,
        "local_cut": {"view": view, "boundary": square(), "depth": depth}
    });
    for (key, value) in extra.as_object().expect("the extra fields are an object") {
        feature[key] = value.clone();
    }
    feature
}

fn drawing(cuts: Vec<Value>) -> DrawingDoc {
    let mut features = vec![
        super::sheet_feature("s1"),
        super::base_view_feature("v1", "@s1"),
    ];
    features.extend(cuts);
    serde_json::from_value(super::document(features)).expect("the drawing parses")
}

fn drawing_in(orientation: &str, cuts: Vec<Value>) -> DrawingDoc {
    let mut features = vec![super::sheet_feature("s1")];
    let mut view = super::base_view_feature("v1", "@s1");
    view["base_view"]["orientation"] = json!({"named": orientation});
    features.push(view);
    features.extend(cuts);
    serde_json::from_value(super::document(features)).expect("the drawing parses")
}

fn ask(
    doc: &DrawingDoc,
    store: &ProjectionStore,
    resolutions: &ResolutionStore,
) -> Vec<ProjectionRequest> {
    projection_requests_recalling(doc, store, resolutions, &LastGood::default())
}

/// Answer every open request with `projection`, as the host does.
fn answer(store: &mut ProjectionStore, requests: &[ProjectionRequest], projection: &Projection) {
    store.note_requests(requests);
    for request in requests {
        store.insert_decoded(&request.view, &request.key, GENERATION, projection.clone());
    }
}

fn settled(doc: &DrawingDoc, projection: &Projection) -> (ProjectionStore, Vec<ProjectionRequest>) {
    let empty = ResolutionStore::default();
    let mut store = ProjectionStore::default();
    let first = ask(doc, &store, &empty);
    answer(&mut store, &first, projection);
    let second = ask(doc, &store, &empty);
    answer(&mut store, &second, projection);
    let third = ask(doc, &store, &empty);
    (store, third)
}

#[test]
fn a_typed_depth_lies_behind_the_front_in_every_view() {
    let cases: Vec<(&str, &str, DrawingDoc, [f64; 3])> = vec![
        (
            "front",
            "base",
            drawing_in("front", vec![cut("c1", "@v1", 3.0, json!({}))]),
            [0.0, 0.0, 1.0],
        ),
        (
            "side",
            "base",
            drawing_in("right", vec![cut("c1", "@v1", 3.0, json!({}))]),
            [1.0, 0.0, 0.0],
        ),
        (
            "iso",
            "base",
            drawing_in("iso", vec![cut("c1", "@v1", 3.0, json!({}))]),
            {
                let r3 = 3.0_f64.sqrt();
                [1.0 / r3, 1.0 / r3, 1.0 / r3]
            },
        ),
    ];
    for (name, _, doc, normal) in cases {
        let projection = with_extent("box-hole-front", 10.0, 0.0);
        let (_, requests) = settled(&doc, &projection);
        let cut = &requests[0].cuts[0];
        assert_eq!(cut.normal, normal, "{name}: normal");
        for axis in 0..3 {
            assert!(
                (cut.depth_origin[axis] - normal[axis] * 7.0).abs() < 1e-9,
                "{name}: depth_origin {:?}",
                cut.depth_origin
            );
        }
    }

    // A projected view measures along its own normal too.
    let features = vec![
        super::sheet_feature("s1"),
        super::base_view_feature("v1", "@s1"),
        super::projected_feature("v2", "@v1", "above", 60.0),
        cut("c1", "@v2", 3.0, json!({})),
    ];
    let doc: DrawingDoc = serde_json::from_value(super::document(features)).expect("parses");
    let projection = with_extent("box-hole-front", 10.0, 0.0);
    let (_, requests) = settled(&doc, &projection);
    let projected = requests
        .iter()
        .find(|request| request.view == "v2")
        .expect("v2");
    assert_eq!(projected.cuts[0].normal, [0.0, 1.0, 0.0]);
    assert_eq!(projected.cuts[0].depth_origin, [0.0, 7.0, 0.0]);
}

#[test]
fn a_front_that_grows_moves_the_cut_with_it() {
    let doc = drawing(vec![cut("c1", "@v1", 3.0, json!({}))]);
    let (_, low) = settled(&doc, &with_extent("box-hole-front", 10.0, 0.0));
    assert_eq!(low[0].cuts[0].depth_origin, [0.0, 0.0, 7.0]);
    let (_, high) = settled(&doc, &with_extent("box-hole-front", 15.0, 0.0));
    assert_eq!(high[0].cuts[0].depth_origin, [0.0, 0.0, 12.0]);
}

#[test]
fn the_view_stays_uncut_until_the_front_is_known() {
    let doc = drawing(vec![cut("c1", "@v1", 3.0, json!({}))]);
    let empty = ResolutionStore::default();
    let mut store = ProjectionStore::default();

    // Nothing is stored yet: the plain view is asked for first, and shows uncut.
    let first = ask(&doc, &store, &empty);
    assert_eq!(first.len(), 1);
    assert!(first[0].cuts.is_empty() && !first[0].measure_only);

    // An old projection with no depth extent changes nothing.
    let old = fixture("box-hole-front");
    assert!(old.depth_extent.is_some());
    let mut without = old.clone();
    without.depth_extent = None;
    answer(&mut store, &first, &without);
    let second = ask(&doc, &store, &empty);
    assert!(second[0].cuts.is_empty(), "no cut without a front");

    // Once the extent arrives the cut is asked for, with a separate plain
    // measure-only request beside it.
    let mut store = ProjectionStore::default();
    answer(&mut store, &first, &old);
    let second = ask(&doc, &store, &empty);
    assert_eq!(second.len(), 2);
    assert_eq!(second[0].cuts.len(), 1);
    assert!(second[1].measure_only && second[1].cuts.is_empty());
    let extent = old.depth_extent.expect("the fixture has an extent");
    assert_eq!(
        second[0].cuts[0].depth_origin,
        [0.0, 0.0, extent.near - 3.0]
    );
}

#[test]
fn a_fixed_depth_cut_key_changes_and_hidden_cuts_are_not_asked_for() {
    let doc = drawing(vec![cut("c1", "@v1", 4.0, json!({}))]);
    let projection = with_extent("box-hole-front", 10.0, 0.0);
    let (_, requests) = settled(&doc, &projection);
    assert_eq!(requests[0].cuts.len(), 1);
    let plain = settled(&drawing(Vec::new()), &projection).1;
    assert_ne!(requests[0].key, plain[0].key, "the cut is part of the key");
    assert!(serde_json::to_value(&plain[0])
        .unwrap()
        .get("cuts")
        .is_none());

    let hidden = drawing(vec![cut("c1", "@v1", 4.0, json!({"visible": false}))]);
    let (_, hidden_requests) = settled(&hidden, &projection);
    assert_eq!(hidden_requests.len(), 1);
    assert!(hidden_requests[0].cuts.is_empty());
    assert_eq!(hidden_requests[0].key, plain[0].key);
}

#[test]
fn the_uncut_view_is_never_what_the_view_falls_back_to() {
    let doc = drawing(vec![cut("c1", "@v1", 4.0, json!({}))]);
    let projection = with_extent("box-hole-front", 10.0, 0.0);
    let mut store = ProjectionStore::default();
    let first = ask(&doc, &store, &Default::default());
    answer(&mut store, &first, &projection);
    let second = ask(&doc, &store, &Default::default());
    store.note_requests(&second);
    assert_eq!(second.len(), 2);
    assert_eq!(second[0].cuts.len(), 1);
    let plain_key = second
        .iter()
        .find(|request| request.measure_only)
        .expect("plain request")
        .key
        .clone();
    let cut_key = second[0].key.clone();
    // Simulate the host storing the cut view first, then the plain one.
    store.insert_decoded("v1", &cut_key, GENERATION, projection.clone());
    store.insert_decoded("v1", &plain_key, GENERATION, projection.clone());
    let shown = store
        .for_view("v1", "a key not stored yet")
        .expect("a slot")
        .clone();
    assert_eq!(shown.key, cut_key);
    assert_ne!(shown.key, plain_key);
}

#[test]
fn a_cut_that_changes_the_silhouette_moves_nothing() {
    let whole = with_extent("box-hole-front", 10.0, 0.0);
    let mut opened = whole.clone();
    opened.segments.retain(|segment| match &segment.curve {
        Curve2d::Line { p0, p1 } => p0[0].max(p1[0]) < 39.0,
        _ => true,
    });
    let doc = |cuts: Vec<Value>| -> DrawingDoc {
        let mut features = vec![
            super::sheet_feature("s1"),
            super::base_view_feature("v1", "@s1"),
            super::projected_feature("v2", "@v1", "above", 70.0),
            super::note_feature("n1", json!({"view": "@v1"})),
        ];
        features.extend(cuts);
        serde_json::from_value(super::document(features)).expect("the drawing parses")
    };
    let none = ResolutionStore::default();
    let picture = |doc: &DrawingDoc| {
        let mut store = ProjectionStore::default();
        for _ in 0..3 {
            let requests = ask(doc, &store, &none);
            store.note_requests(&requests);
            for request in &requests {
                let shows = if request.cuts.is_empty() {
                    &whole
                } else {
                    &opened
                };
                store.insert_decoded(&request.view, &request.key, GENERATION, shows.clone());
            }
        }
        let mut deriver = Deriver::new();
        deriver.update(doc, &mut store, &none);
        let places: Vec<Placement> = deriver
            .model()
            .views
            .iter()
            .map(|view| view.placement.clone())
            .collect();
        (places, deriver.model().views[0].notes.primitives.clone())
    };
    let before = picture(&doc(Vec::new()));
    let after = picture(&doc(vec![cut("c1", "@v1", 4.0, json!({}))]));
    assert_eq!(before.0.len(), 2);
    assert_eq!(after, before);
}

/// The front view with one break line through the middle of the plate.
fn broken() -> Projection {
    let mut projection = fixture("box-hole-front");
    projection.segments.push(Segment {
        class: 0x21,
        source_kind: 2,
        source: 0,
        curve: Curve2d::Line {
            p0: [3.0, 3.0],
            p1: [3.0, 27.0],
        },
    });
    projection
}

fn derived(doc: &DrawingDoc, projection: &Projection) -> Deriver {
    let mut store = ProjectionStore::default();
    let none = ResolutionStore::default();
    let requests = ask(doc, &store, &none);
    answer(&mut store, &requests, projection);
    let mut deriver = Deriver::new();
    deriver.update(doc, &mut store, &none);
    deriver
}

#[test]
fn a_break_line_is_thin_and_cannot_be_picked() {
    let doc = drawing(Vec::new());
    let deriver = derived(&doc, &broken());
    let view = &deriver.model().views[0];
    let line = view.geometry.primitives.last().expect("a line");
    assert_eq!(line.style().id, style::THIN);
    assert_eq!(line.style().pick, None);
    assert_eq!(
        derived(&doc, &fixture("box-hole-front"))
            .model()
            .picks
            .len(),
        deriver.model().picks.len()
    );
}

#[test]
fn a_break_line_reaches_every_export() {
    let doc = drawing(Vec::new());
    let counts = |projection: &Projection| {
        let deriver = derived(&doc, projection);
        let svg = deriver.export_sheet("s1").expect("the SVG exports");
        let pdf = deriver.export_pdf("CUT").expect("the PDF exports").bytes;
        let pdf = String::from_utf8(pdf).expect("the PDF is ASCII");
        let dxf = deriver.export_dxf("s1", None).expect("the DXF exports");
        let dxf = String::from_utf8(dxf).expect("the DXF is UTF-8");
        [
            svg.matches("stroke-width=\"0.25\"").count(),
            pdf.lines().filter(|line| *line == "S").count(),
            dxf.matches("AcDbEntity\n8\nTHIN\n").count(),
        ]
    };
    let (with, without) = (counts(&broken()), counts(&fixture("box-hole-front")));
    assert_eq!([0, 1, 2].map(|i| with[i] - without[i]), [1, 1, 1]);
}

#[test]
fn a_scale_change_leaves_the_border_on_the_part() {
    let projection = with_extent("box-hole-front", 10.0, 0.0);
    let at_scale = |scale: Value| {
        let mut view = super::base_view_feature("v1", "@s1");
        view["base_view"]["scale"] = scale;
        let doc: DrawingDoc = serde_json::from_value(super::document(vec![
            super::sheet_feature("s1"),
            view,
            cut("c1", "@v1", 4.0, json!({})),
        ]))
        .expect("the drawing parses");
        let map = [("v1".to_string(), &projection)].into_iter().collect();
        plan_views(&doc, &map).remove(0)
    };
    let points = corners();
    for scale in [json!([1, 1]), json!([2, 1])] {
        let placement = at_scale(scale);
        let sheet = boundary_on_sheet(&points, &placement);
        let origin = placement.model_to_sheet([0.0, 0.0]);
        let off = [5.0 * placement.scale, 5.0 * placement.scale];
        assert!((sheet[0][0] - origin[0] - off[0]).abs() < 1e-9);
        assert!((sheet[0][1] - origin[1] - off[1]).abs() < 1e-9);
        let back = border_picture(sheet, &placement, 297.0).boundary;
        for (got, want) in back.iter().flatten().zip(points.iter().flatten()) {
            assert!((got - want).abs() < 1e-9, "{got} != {want}");
        }
    }
}

// ─── The tool ───

fn placed(orientation: &str, projection: &Projection) -> Placement {
    let doc = drawing_in(orientation, Vec::new());
    let map = [("v1".to_string(), projection)].into_iter().collect();
    plan_views(&doc, &map).remove(0)
}

#[test]
fn a_border_is_reshaped_by_its_points_and_its_line() {
    let points = corners();
    assert_eq!(
        border_grab(&points, [30.4, 5.5], 1.0),
        Some(BorderGrab::Point(1))
    );
    assert_eq!(border_grab(&points, [15.0, 15.0], 1.0), None);
    let held = border_grab(&points, [20.0, 5.0], 1.0).expect("the line is held");
    assert_eq!(held, BorderGrab::Side(0));
    let added = border_dragged(&points, held, [20.0, 8.0], 1.0);
    assert_eq!(
        added,
        vec![
            [5.0, 5.0],
            [20.0, 8.0],
            [30.0, 5.0],
            [30.0, 25.0],
            [5.0, 25.0]
        ]
    );
    let moved = border_dragged(&points, BorderGrab::Point(2), [32.0, 26.0], 1.0);
    assert_eq!(moved[2], [32.0, 26.0]);
    assert_eq!(moved.len(), 4);

    // Dropping a corner on its neighbour removes it, as long as three are left.
    let dropped = border_dragged(&points, BorderGrab::Point(1), [5.2, 5.0], 1.0);
    assert_eq!(dropped, vec![[5.0, 5.0], [30.0, 25.0], [5.0, 25.0]]);
    let triangle = vec![[0.0, 0.0], [10.0, 0.0], [0.0, 10.0]];
    let kept = border_dragged(&triangle, BorderGrab::Point(1), [0.0, 0.1], 1.0);
    assert_eq!(kept.len(), 3);
    assert_eq!(kept[1], [0.0, 0.1]);
}

#[test]
fn a_border_that_crosses_itself_is_drawn_and_says_why() {
    let projection = fixture("box-hole-front");
    let placement = placed("front", &projection);
    let picture = |points: Vec<[f64; 2]>| border_picture(points, &placement, 297.0);
    let good = picture(vec![[80.0, 90.0], [110.0, 90.0], [110.0, 110.0]]);
    assert_eq!(good.problem, None);
    assert!(good.svg.contains("<polygon"), "{}", good.svg);
    let eight = picture(vec![
        [80.0, 90.0],
        [110.0, 110.0],
        [110.0, 90.0],
        [80.0, 110.0],
    ]);
    assert_eq!(eight.problem.as_deref(), Some("The border crosses itself."));
    // It is still drawn, so the user sees where it crosses.
    assert!(eight.svg.contains("<polygon"));
    let begun = picture(vec![[80.0, 90.0], [110.0, 90.0]]);
    assert!(begun.svg.contains("<polyline"), "{}", begun.svg);
}

#[test]
fn the_border_limit_matches_the_document() {
    let many: Vec<[f64; 2]> = (0..=MAX_CORNERS)
        .map(|i| [i as f64, (i % 2) as f64])
        .collect();
    assert_eq!(
        crate::doc::local_cut::border_edges(&many),
        Err(format!("The border has more than {MAX_CORNERS} points."))
    );
}
