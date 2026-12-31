//! Dimensions, centre marks and leaders on a cosmetic thread, over the real
//! `threaded-plate` fixtures: a 20 thick plate with an M6x1 hole, tapped 8 deep
//! in a 12 deep bore of 5.

use std::collections::HashMap;
use std::path::Path;

use export_2d::style::Colour;
use serde_json::{json, Value};

use crate::annotate::{self, DimensionContext, DimensionOut, DimensionStatus, Measurement};
use crate::doc::features::{
    Anchor, AnchorRole, DimensionDef, DrawingFeature, LeaderStyle, LengthUnit, NoteAttach, NoteDef,
    NoteLeader, ThreadPart,
};
use crate::doc::refs::Ref;
use crate::doc::DrawingDoc;
use crate::layout::{plan_views, Placement};
use crate::projection::{decode, EdgeGeom, Projection};
use crate::render::{Deriver, PickTarget, ProjectionStore};
use crate::resolutions::{ResolutionRow, ResolutionStatus, ResolutionStore};

const SOURCE: &str = "part-demo";
const GENERATION: &str = "g1";

const MAJOR: AnchorRole = AnchorRole::Thread {
    part: ThreadPart::Major,
};
const MAJOR_B: AnchorRole = AnchorRole::Thread {
    part: ThreadPart::MajorB,
};
const END: AnchorRole = AnchorRole::Thread {
    part: ThreadPart::End,
};

/// One view of the plate, with every element of it resolved.
struct Case {
    doc: DrawingDoc,
    projection: Projection,
    placement: Placement,
    store: ResolutionStore,
}

impl Case {
    fn new(orientation: &str) -> Self {
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join(format!("tests/fixtures/threaded-plate-{orientation}.dvp"));
        let bytes = std::fs::read(&path).expect("the fixture reads");
        Self::of(orientation, decode(&bytes).expect("the fixture decodes"))
    }

    fn of(orientation: &str, projection: Projection) -> Self {
        let mut view = super::base_view_feature("v1", "@s1");
        view["base_view"]["orientation"] = json!({"named": orientation});
        let doc: DrawingDoc =
            serde_json::from_value(super::document(vec![super::sheet_feature("s1"), view]))
                .expect("the drawing parses");
        let placement = plan_views(&doc, &HashMap::from([("v1".to_string(), &projection)]))
            .into_iter()
            .next()
            .expect("the view is placed");
        let mut store = ResolutionStore::default();
        let queries = projection
            .edges
            .iter()
            .filter_map(|edge| projection.edge_query(edge))
            .chain(
                projection
                    .faces
                    .iter()
                    .filter_map(|face| projection.face_query(face)),
            );
        store.merge(
            SOURCE,
            GENERATION,
            queries.map(|query| ResolutionRow {
                query: query.to_string(),
                status: ResolutionStatus::Resolved,
                minted: Some(query.to_string()),
                instance: None,
                message: None,
            }),
        );
        Self {
            doc,
            projection,
            placement,
            store,
        }
    }

    fn bore(&self) -> String {
        let face = &self.projection.faces[self.projection.threads[0].face as usize];
        self.projection
            .face_query(face)
            .expect("the bore is named")
            .to_string()
    }

    fn on(&self, role: AnchorRole) -> Anchor {
        Anchor {
            r#ref: self.bore(),
            role,
            instance: None,
        }
    }

    /// The bore's own circle where the thread starts.
    fn entry(&self, role: AnchorRole) -> Anchor {
        let start = self.projection.threads[0].center;
        let edge = self
            .projection
            .edges
            .iter()
            .find(|edge| {
                matches!(&edge.geom, EdgeGeom::Circle { center, .. } if (center[2] - start[2]).abs() < 1e-9)
            })
            .expect("the bore has an entry circle");
        Anchor {
            r#ref: self
                .projection
                .edge_query(edge)
                .expect("the entry is named")
                .to_string(),
            role,
            instance: None,
        }
    }

    fn pick(&self, part: ThreadPart) -> PickTarget {
        PickTarget::Thread {
            view: "v1".to_string(),
            face: self.bore(),
            part,
            instance: None,
        }
    }

    fn def(&self, kind: &str, a: Anchor, b: Option<Anchor>, extra: Value) -> DimensionDef {
        let mut def = json!({"view": "@v1", "kind": kind, "a": a, "text_at": [30.0, 30.0]});
        if let Some(b) = b {
            def["b"] = json!(b);
        }
        for (key, value) in extra.as_object().expect("the extras are an object") {
            def[key] = value.clone();
        }
        serde_json::from_value(def).expect("the dimension parses")
    }

    fn measure_in(&self, def: &DimensionDef, unit: LengthUnit) -> DimensionOut {
        annotate::dimension(&DimensionContext {
            id: "d1",
            def,
            projection: Some(&self.projection),
            generation: Some(GENERATION),
            source_doc_id: SOURCE,
            resolutions: &self.store,
            placement: &self.placement,
            cut_depth: None,
            unit,
            dimension_label: "Dimension 1".to_string(),
            view_label: "Front".to_string(),
            last: None,
        })
    }

    fn measure(&self, kind: &str, a: Anchor, b: Option<Anchor>, extra: Value) -> DimensionOut {
        self.measure_in(&self.def(kind, a, b, extra), LengthUnit::Mm)
    }
}

fn reads(out: &DimensionOut, value: f64, text: &str) {
    assert_eq!(out.status, DimensionStatus::Ok, "{:?}", out.message);
    let measured = out.value.expect("a measured value");
    assert!((measured - value).abs() < 1e-9, "{measured} for {text}");
    assert_eq!(out.text.as_deref(), Some(text));
}

#[test]
fn a_diameter_on_the_major_line_or_arc_reads_the_designation() {
    for orientation in ["front", "top", "right", "iso"] {
        let case = Case::new(orientation);
        for role in [MAJOR, MAJOR_B] {
            let out = case.measure("diameter", case.on(role), None, json!({}));
            reads(&out, 6.0, "M6x1");
        }
    }
}

#[test]
fn a_side_view_draws_the_diameter_across_both_major_lines() {
    let case = Case::new("top");
    let one = case.measure("diameter", case.on(MAJOR), None, json!({}));
    let other = case.measure("diameter", case.on(MAJOR_B), None, json!({}));
    let both = case.measure(
        "diameter",
        case.on(MAJOR),
        Some(case.on(MAJOR_B)),
        json!({}),
    );
    reads(&both, 6.0, "M6x1");
    let measurement = |out: &DimensionOut| {
        out.measured
            .as_ref()
            .expect("it was measured")
            .measurement
            .clone()
    };
    let Measurement::ParallelLines {
        first_span: Some(first),
        second_span: Some(second),
        ..
    } = measurement(&one)
    else {
        panic!("two lines expected, got {:?}", measurement(&one));
    };
    let apart = [second[0][0] - first[0][0], second[0][1] - first[0][1]];
    assert!((apart[0].hypot(apart[1]) - 6.0).abs() < 1e-9, "{apart:?}");
    assert_eq!(measurement(&other), measurement(&one));
    assert_eq!(measurement(&both), measurement(&one));
}

#[test]
fn a_diameter_across_a_major_line_and_anything_else_refuses() {
    let case = Case::new("top");
    let out = case.measure(
        "diameter",
        case.on(MAJOR),
        Some(case.entry(AnchorRole::Whole)),
        json!({}),
    );
    assert_eq!(out.status, DimensionStatus::Error);
    assert_eq!(out.text, None);
}

#[test]
fn the_text_override_carries_the_designation_and_the_decimals_do_not_touch_it() {
    let case = Case::new("front");
    let text = |extra: Value| {
        case.measure("diameter", case.on(MAJOR), None, extra)
            .text
            .expect("a text")
    };
    assert_eq!(text(json!({"text": "4x <>"})), "4x M6x1");
    assert_eq!(text(json!({"precision": 3})), "M6x1");
    assert_eq!(
        text(json!({"tolerance": {"symmetric": {"value": 0.1}}})),
        "M6x1 \u{00b1}0.10"
    );
}

#[test]
fn a_radius_of_the_major_circle_is_a_plain_number() {
    let case = Case::new("front");
    let out = case.measure("radius", case.on(MAJOR), None, json!({"precision": 2}));
    reads(&out, 3.0, "R3.00");
}

#[test]
fn an_inch_drawing_keeps_the_designation_and_measures_in_inches() {
    let case = Case::new("front");
    let def = case.def("diameter", case.on(MAJOR), None, json!({}));
    reads(&case.measure_in(&def, LengthUnit::Inch), 6.0 / 25.4, "M6x1");
}

#[test]
fn a_diameter_on_a_shaft_thread_reads_the_sizes_or_name_across_the_major_diameter() {
    for orientation in ["front", "top"] {
        let mut case = Case::new(orientation);
        {
            let row = &mut case.projection.threads[0];
            row.external = true;
            row.wall = 5.0;
            row.major = 5.0;
            row.minor = 4.25;
            row.mark = crate::projection::ThreadMark::Thread {
                nominal: 10.0,
                pitch: 1.5,
                name: None,
            };
        }
        let out = case.measure("diameter", case.on(MAJOR), None, json!({}));
        reads(&out, 10.0, "M10x1.5");

        {
            let row = &mut case.projection.threads[0];
            row.mark = crate::projection::ThreadMark::Thread {
                nominal: 10.0,
                pitch: 1.5,
                name: Some("G 1/2".to_string()),
            };
        }
        let out = case.measure("diameter", case.on(MAJOR), None, json!({}));
        reads(&out, 10.0, "G 1/2");
    }
}

#[test]
fn a_shaft_thread_end_measures_the_run() {
    for orientation in ["top", "right"] {
        let mut case = Case::new(orientation);
        {
            let row = &mut case.projection.threads[0];
            row.external = true;
            row.wall = 2.5;
            row.major = 5.0;
            row.minor = 4.25;
            row.mark = crate::projection::ThreadMark::Thread {
                nominal: 10.0,
                pitch: 1.5,
                name: None,
            };
        }
        let out = case.measure(
            "aligned",
            case.on(END),
            Some(case.entry(AnchorRole::Whole)),
            json!({"precision": 2}),
        );
        reads(&out, 8.0, "8.00");
        let out = case.measure("diameter", case.on(MAJOR), None, json!({}));
        reads(&out, 10.0, "M10x1.5");
    }
}

#[test]
fn a_thread_without_a_designation_reads_its_diameter() {
    let mut case = Case::new("front");
    case.projection.threads[0].mark = crate::projection::ThreadMark::Legacy { designation: None };
    let out = case.measure("diameter", case.on(MAJOR), None, json!({"precision": 2}));
    reads(&out, 6.0, "\u{00d8}6.00");
}

#[test]
fn the_thread_end_to_the_entry_edge_is_the_tapped_depth() {
    for orientation in ["top", "right"] {
        let case = Case::new(orientation);
        let out = case.measure(
            "aligned",
            case.on(END),
            Some(case.entry(AnchorRole::Whole)),
            json!({"precision": 2}),
        );
        reads(&out, 8.0, "8.00");
        // A major line is as long as the tapped run.
        let out = case.measure("aligned", case.on(MAJOR), None, json!({"precision": 2}));
        reads(&out, 8.0, "8.00");
    }
}

#[test]
fn the_thread_end_is_no_reference_where_it_is_not_drawn() {
    let case = Case::new("front");
    let out = case.measure(
        "aligned",
        case.on(END),
        Some(case.entry(AnchorRole::Center)),
        json!({}),
    );
    assert_eq!(out.status, DimensionStatus::Error);
    assert!(out.lost);
    assert!(
        out.message
            .as_deref()
            .is_some_and(|message| message.contains("thread end")),
        "{:?}",
        out.message
    );
}

#[test]
fn a_distance_measures_from_the_major_line_and_from_the_arc_centre() {
    let case = Case::new("top");
    let axis = Anchor {
        role: AnchorRole::Axis,
        ..case.on(MAJOR)
    };
    let out = case.measure(
        "aligned",
        case.on(MAJOR),
        Some(axis),
        json!({"precision": 2}),
    );
    reads(&out, 3.0, "3.00");

    let case = Case::new("front");
    let out = case.measure(
        "aligned",
        case.on(MAJOR),
        Some(case.entry(AnchorRole::Center)),
        json!({"precision": 2}),
    );
    reads(&out, 0.0, "0.00");
}

#[test]
fn a_click_on_a_thread_line_names_its_part_wherever_it_lands() {
    let case = Case::new("top");
    for (part, role, length) in [
        (ThreadPart::Major, MAJOR, 8.0),
        (ThreadPart::MajorB, MAJOR_B, 8.0),
        (ThreadPart::End, END, 6.0),
    ] {
        let hit = annotate::anchor_at(
            &case.pick(part),
            &case.placement,
            &case.projection,
            [0.0, 0.0],
        )
        .expect("a thread line anchors");
        assert_eq!(hit.anchor, case.on(role));
        let [a, b] = hit.span.expect("a line has its ends");
        let drawn = (b[0] - a[0]).hypot(b[1] - a[1]);
        assert!((drawn - length * case.placement.scale).abs() < 1e-9);
    }

    // The arc of a small thread runs within two millimetres of its own centre.
    let case = Case::new("front");
    let centre = annotate::anchor_at(
        &case.pick(ThreadPart::Major),
        &case.placement,
        &case.projection,
        [0.0, 0.0],
    )
    .and_then(|hit| hit.geometry)
    .map(|geometry| case.placement.model_to_sheet(geometry.point))
    .expect("the arc has a centre");
    let hit = annotate::anchor_at(
        &case.pick(ThreadPart::Major),
        &case.placement,
        &case.projection,
        centre,
    )
    .expect("the arc anchors");
    assert_eq!(hit.anchor, case.on(MAJOR));
}

#[test]
fn a_centre_mark_on_a_thread_goes_to_the_bore() {
    let front = Case::new("front");
    let mark = |case: &Case, part| {
        annotate::centre_mark_anchor_at(
            &case.pick(part),
            &case.placement,
            &case.projection,
            [0.0, 0.0],
        )
    };
    assert_eq!(
        mark(&front, ThreadPart::Major),
        Some(front.entry(AnchorRole::Center))
    );
    let top = Case::new("top");
    for part in [ThreadPart::Major, ThreadPart::MajorB, ThreadPart::End] {
        assert_eq!(mark(&top, part), Some(top.on(AnchorRole::Axis)));
    }
    assert_eq!(mark(&Case::new("iso"), ThreadPart::Major), None);
}

#[test]
fn a_leader_on_a_thread_touches_the_line_it_was_dropped_on() {
    // The arc's open quarter is the upper right, so a tip aimed there goes to
    // the nearer end of the drawn arc and never to the centre.
    let case = Case::new("front");
    let row = &case.projection.threads[0];
    let frame = case.placement.frame;
    let centre = case
        .placement
        .model_to_sheet(annotate::anchor::project(frame, row.center));
    let radius = row.major * case.placement.scale;
    let tip = |case: &Case, part, click| {
        annotate::leader_anchor_at(&case.pick(part), &case.placement, &case.projection, click)
            .expect("a leader")
            .tip
    };
    let near = |a: [f64; 2], b: [f64; 2]| {
        assert!((a[0] - b[0]).hypot(a[1] - b[1]) < 1e-9, "{a:?} vs {b:?}");
    };
    near(
        tip(&case, ThreadPart::Major, [centre[0] - 9.0, centre[1]]),
        [centre[0] - radius, centre[1]],
    );
    near(
        tip(&case, ThreadPart::Major, [centre[0] + 5.0, centre[1] + 9.0]),
        [centre[0], centre[1] + radius],
    );

    let case = Case::new("top");
    let hit = annotate::anchor_at(
        &case.pick(ThreadPart::MajorB),
        &case.placement,
        &case.projection,
        [0.0, 0.0],
    )
    .expect("the line anchors");
    let [a, b] = hit.span.expect("its ends");
    let on_line = [a[0] * 0.7 + b[0] * 0.3, a[1] * 0.7 + b[1] * 0.3];
    near(tip(&case, ThreadPart::MajorB, on_line), on_line);

    let hit = annotate::leader_anchor_at(
        &case.pick(ThreadPart::MajorB),
        &case.placement,
        &case.projection,
        on_line,
    )
    .expect("a leader");
    let note = NoteDef {
        attach: NoteAttach::Sheet(Ref::new("s1")),
        at: [0.0, 0.0],
        text: Some("thread".to_string()),
        leader: NoteLeader {
            anchor: Some(hit.anchor),
            at: on_line,
        },
        leader_style: None,
    };
    assert_eq!(note.leader_styles().leader_style, LeaderStyle::Arrow);
}

#[test]
fn a_lost_thread_dimension_keeps_its_designation_in_red() {
    let case = Case::new("front");
    let mut doc = serde_json::to_value(&case.doc).expect("the document serialises");
    doc["features"]
        .as_array_mut()
        .expect("features")
        .push(json!({
            "kind": "dimension", "id": "d1",
            "dimension": {
                "view": "@v1", "kind": "diameter", "a": case.on(MAJOR), "text_at": [30.0, 30.0],
            },
        }));
    let doc: DrawingDoc = serde_json::from_value(doc).expect("the drawing parses");
    let key = crate::render::projection_requests(&doc).remove(0).key;
    let texts = |deriver: &Deriver| -> Vec<(String, Option<Colour>)> {
        deriver.model().views[0]
            .dimensions
            .primitives
            .iter()
            .filter_map(|primitive| match primitive {
                export_2d::Primitive::Text { text, style, .. } => {
                    Some((text.clone(), style.colour))
                }
                _ => None,
            })
            .collect()
    };
    let mut deriver = Deriver::new();
    let mut store = ProjectionStore::default();
    store.insert_decoded("v1", &key, GENERATION, case.projection.clone());
    deriver.update(&doc, &mut store, &case.store);
    assert_eq!(texts(&deriver), vec![("M6x1".to_string(), None)]);

    // The hole lost its thread: the row is gone, the bore may still be there.
    let mut bare = case.projection.clone();
    bare.threads.clear();
    let mut store = ProjectionStore::default();
    store.insert_decoded("v1", &key, GENERATION, bare.clone());
    deriver.update(&doc, &mut store, &case.store);
    let red = vec![("M6x1".to_string(), Some(Colour::RED))];
    assert_eq!(texts(&deriver), red);
    assert_eq!(deriver.model().dimension_reports[0].status, "error");

    // Save and reopen: the text still comes from what it last was.
    let saved = serde_json::to_string(&deriver.last_good().merged(&doc)).expect("the save");
    let mut reopened: DrawingDoc = serde_json::from_str(&saved).expect("the save opens");
    let last = crate::last_good::LastGood::take_from(&mut reopened);
    let mut deriver = Deriver::with_last_good(last);
    let mut store = ProjectionStore::default();
    store.insert_decoded("v1", &key, GENERATION, bare);
    deriver.update(&reopened, &mut store, &case.store);
    assert_eq!(texts(&deriver), red);
}

#[test]
fn a_detail_view_picks_the_thread_as_its_own() {
    let case = Case::new("front");
    let mut doc = serde_json::to_value(&case.doc).expect("the document serialises");
    doc["features"]
        .as_array_mut()
        .expect("features")
        .push(json!({
            "kind": "detail_view", "id": "v2",
            "detail_view": {
                "parent": "@v1", "center": [20.0, 15.0], "radius": 8.0,
                "scale": [4, 1], "sheet": "@s1", "at": [250.0, 200.0],
            },
        }));
    let doc: DrawingDoc = serde_json::from_value(doc).expect("the drawing parses");
    assert!(matches!(doc.features[2], DrawingFeature::DetailView { .. }));
    let key = crate::render::projection_requests(&doc).remove(0).key;
    let mut store = ProjectionStore::default();
    store.insert_decoded("v1", &key, GENERATION, case.projection.clone());
    let mut deriver = Deriver::new();
    deriver.update(&doc, &mut store, &case.store);
    let model = deriver.model();
    for view in ["v1", "v2"] {
        let pick = format!("h:{view}:{}:major", case.bore());
        let info = model.pick_info(&pick).expect("the thread is a pick");
        assert_eq!(info["kind"], "thread");
        assert_eq!(info["view"], view);
        assert!(
            model
                .views
                .iter()
                .find(|other| other.id == view)
                .expect("the view")
                .geometry
                .primitives
                .iter()
                .any(|primitive| primitive.style().pick.as_deref() == Some(&pick)),
            "{view} draws it"
        );
    }
}
