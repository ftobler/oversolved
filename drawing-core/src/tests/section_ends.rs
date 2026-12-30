//! A section that stops along its line, and one that stands out of line.

use std::path::Path;

use export_2d::Primitive;
use serde_json::{json, Value};

use crate::doc::features::SectionEnds;
use crate::doc::DrawingDoc;
use crate::last_good::LastGood;
use crate::layout::{projection_bbox, synthetic_projection, Placement};
use crate::projection::{decode, Curve2d, Projection};
use crate::render::{
    projection_requests, projection_requests_with_store, Deriver, FeatureStatus, ProjectionRequest,
    ProjectionStore,
};
use crate::resolutions::ResolutionStore;
use crate::section::DrawnLine;
use crate::section_ends::{LineEnd, ParentLine};
use crate::section_place::{section_place, SectionPlace};

const GENERATION: &str = "g1";
const LINE_PICK: &str = "cl:v2";

fn box_of(low: [f64; 2], high: [f64; 2]) -> Projection {
    let corners = [low, [high[0], low[1]], high, [low[0], high[1]], low];
    let lines = corners
        .windows(2)
        .map(|pair| Curve2d::Line {
            p0: pair[0],
            p1: pair[1],
        })
        .collect();
    synthetic_projection(1.0, lines)
}

/// The part from the front: lopsided, so that a mix-up of box middle and model
/// origin shows.
fn front() -> Projection {
    box_of([-10.0, -20.0], [50.0, 80.0])
}

fn drawing(from: &str, extra: Value) -> DrawingDoc {
    let orientation = match from {
        "left" | "right" => "vertical",
        _ => "horizontal",
    };
    let mut section = json!({
        "parent": "@v1", "from": from, "offset": 90.0, "letter": "A",
        "line": {"type": "at", "orientation": orientation, "position": 0.0},
    });
    for (key, value) in extra.as_object().expect("an object") {
        section[key] = value.clone();
    }
    serde_json::from_value(super::document(vec![
        super::sheet_feature("s1"),
        super::base_view_feature("v1", "@s1"),
        json!({"kind": "section_view", "id": "v2", "section_view": section}),
    ]))
    .expect("the drawing parses")
}

/// A drawing with what the Worker answered.
struct Case {
    store: ProjectionStore,
    deriver: Deriver,
}

impl Case {
    fn new(doc: &DrawingDoc) -> Self {
        let mut store = ProjectionStore::default();
        let key = projection_requests(doc).remove(0).key;
        store.insert_decoded("v1", &key, GENERATION, front());
        let mut case = Self {
            store,
            deriver: Deriver::new(),
        };
        case.update(doc);
        case
    }

    fn update(&mut self, doc: &DrawingDoc) {
        self.deriver
            .update(doc, &mut self.store, &ResolutionStore::default());
    }

    fn requests(&self, doc: &DrawingDoc) -> Vec<ProjectionRequest> {
        projection_requests_with_store(doc, &self.store, &ResolutionStore::default())
    }

    fn section_request(&self, doc: &DrawingDoc) -> ProjectionRequest {
        self.requests(doc)
            .into_iter()
            .find(|request| request.view == "v2" && !request.measure_only)
            .expect("the section asks")
    }

    /// Answer the section with `shown`, and its picture without ends with
    /// `whole`.
    fn answer(&mut self, doc: &DrawingDoc, shown: Projection, whole: Projection) {
        let requests = self.requests(doc);
        self.store.note_requests(&requests);
        for request in requests.iter().filter(|request| request.view == "v2") {
            let picture = if request.measure_only { &whole } else { &shown };
            self.store
                .insert_decoded("v2", &request.key, GENERATION, picture.clone());
        }
        self.update(doc);
    }

    fn placement(&self, view: &str) -> Placement {
        self.deriver
            .model()
            .views
            .iter()
            .find(|model| model.id == view)
            .expect("the view is drawn")
            .placement
            .clone()
    }

    fn place(&self, doc: &DrawingDoc) -> SectionPlace {
        section_place(
            doc,
            "v2",
            &self.store,
            &ResolutionStore::default(),
            &LastGood::default(),
        )
        .expect("the section is on the sheet")
    }

    fn line(&self) -> Vec<Primitive> {
        self.deriver.model().views[0]
            .notes
            .primitives
            .iter()
            .filter(|primitive| primitive.style().pick.as_deref() == Some(LINE_PICK))
            .cloned()
            .collect()
    }

    fn status(&self) -> FeatureStatus {
        self.deriver
            .model()
            .statuses
            .iter()
            .find(|row| row.id == "v2")
            .cloned()
            .expect("a section row")
    }
}

fn near(a: f64, b: f64) -> bool {
    (a - b).abs() < 1e-9
}

// ─── The document ───

#[test]
fn ends_and_a_free_place_round_trip_and_clear() {
    let mut session = super::session();
    super::exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    super::exec_ok(
        &mut session,
        json!({
            "type": "add_section_view", "id": "v2", "parent": "@v1",
            "line": {"type": "at", "orientation": "vertical", "position": 0},
            "from": "right", "offset": 60
        }),
    );
    let plain = serde_json::to_value(session.doc()).expect("serialises");
    let set = |field: &str, value: Value| json!({"type": "set_section_field", "target": "v2", "field": field, "value": value});
    super::exec_ok(
        &mut session,
        set("ends", json!({"ends": {"start": -4.5, "end": 12}})),
    );
    super::exec_ok(&mut session, set("at", json!({"at": [210, 60]})));
    let stored = serde_json::to_value(session.doc()).expect("serialises");
    let section = &stored["features"]
        .as_array()
        .expect("features")
        .iter()
        .find(|feature| feature["id"] == "v2")
        .expect("the section")["section_view"];
    assert_eq!(section["ends"], json!({"start": -4.5, "end": 12.0}));
    assert_eq!(section["at"], json!([210.0, 60.0]));
    let again: DrawingDoc = serde_json::from_value(stored).expect("parses");
    assert_eq!(&again, session.doc());

    super::exec_ok(&mut session, set("ends", Value::Null));
    super::exec_ok(&mut session, set("at", Value::Null));
    assert_eq!(
        serde_json::to_value(session.doc()).expect("serialises"),
        plain
    );
}

#[test]
fn crossing_ends_are_refused_in_plain_words() {
    let crossing = SectionEnds {
        start: Some(5.0),
        end: Some(5.0),
    };
    assert_eq!(
        crossing.problem(),
        Some("The two ends of the section line cross.")
    );
    let one = SectionEnds {
        start: Some(5.0),
        end: None,
    };
    assert_eq!(one.problem(), None);
}

// ─── The request ───

#[test]
fn the_key_changes_with_the_ends_and_not_with_the_place() {
    let plain = drawing("right", json!({}));
    let case = Case::new(&plain);
    let key = |extra: Value| case.section_request(&drawing("right", extra)).key;
    let whole = key(json!({}));
    assert_eq!(key(json!({"at": [300, 40]})), whole);
    let one = key(json!({"ends": {"start": 10}}));
    assert_ne!(one, whole);
    assert_ne!(key(json!({"ends": {"start": 11}})), one);
    assert_eq!(key(json!({"ends": {"start": 10}, "at": [300, 40]})), one);
    assert_eq!(
        key(json!({"ends": {"start": -20, "end": 95}})),
        whole,
        "ends off the picture take nothing away"
    );
}

#[test]
fn a_complete_section_asks_for_what_it_always_did() {
    let doc = drawing("right", json!({}));
    let request = serde_json::to_value(Case::new(&doc).section_request(&doc)).expect("JSON");
    assert!(request["section"].get("ends").is_none());
    assert!(request.get("whole_key").is_none());
}

#[test]
fn a_section_with_ends_also_asks_for_its_whole_picture_to_be_placed_by() {
    let doc = drawing("right", json!({"ends": {"end": 30}}));
    let case = Case::new(&doc);
    let whole = case.section_request(&drawing("right", json!({}))).key;
    let requests = case.requests(&doc);
    let measured: Vec<&ProjectionRequest> = requests
        .iter()
        .filter(|request| request.measure_only)
        .collect();
    assert_eq!(measured.len(), 1);
    assert_eq!(measured[0].key, whole);
    let ends = case
        .section_request(&doc)
        .section
        .and_then(|section| section.ends)
        .expect("ends");
    assert_eq!((ends.axis, ends.start, ends.end), (1, None, Some(30.0)));
}

#[test]
fn the_wave_is_a_millimetre_high_on_the_sheet_at_any_scale() {
    for (ratio, part_mm) in [([1, 1], 1.0), ([1, 5], 5.0), ([2, 1], 0.5)] {
        let mut doc = drawing("above", json!({"ends": {"start": 0}}));
        let scaled =
            json!({"type": "set_view_field", "target": "v1", "field": "scale", "value": ratio});
        let mut session = super::session_from(doc.clone());
        super::exec_ok(&mut session, scaled);
        doc = session.doc().clone();
        let ends = Case::new(&doc)
            .section_request(&doc)
            .section
            .and_then(|section| section.ends)
            .expect("ends");
        assert_eq!(ends.axis, 0);
        let out = ends.wave.iter().flatten().map(|pole| pole[1]);
        let high = out.clone().fold(f64::MIN, f64::max) - out.fold(f64::MAX, f64::min);
        assert!(near(high, part_mm), "{ratio:?}: {high}");
        // One closed period: it joins itself without a step.
        assert!(near(
            ends.wave[0][0][1],
            ends.wave[ends.wave.len() - 1][3][1]
        ));
    }
}

#[test]
fn the_wave_is_a_regular_sine_with_two_mirrored_pieces() {
    let doc = drawing("above", json!({"ends": {"start": 0}}));
    let ends = Case::new(&doc)
        .section_request(&doc)
        .section
        .and_then(|section| section.ends)
        .expect("ends");
    let wave = ends.wave;
    assert_eq!(wave.len(), 2);
    let [first, second] = [&wave[0], &wave[1]];
    let length = |piece: &[[f64; 2]; 4]| piece[3][0] - piece[0][0];
    let height = |piece: &[[f64; 2]; 4]| {
        let (low, high) = piece
            .iter()
            .map(|pole| pole[1])
            .fold((f64::MAX, f64::MIN), |(low, high), out| {
                (low.min(out), high.max(out))
            });
        high - low
    };
    assert!(near(length(first), 3.5));
    assert!(near(length(second), 3.5));
    assert!(near(height(first), 1.0));
    assert!(near(height(second), 1.0));
    for index in 0..4 {
        let [x, y] = first[index];
        let [mirrored_x, mirrored_y] = second[3 - index];
        assert!(near(mirrored_x, 7.0 - x), "mirrored along: {mirrored_x}");
        assert!(near(mirrored_y, y), "mirrored out: {mirrored_y}");
    }
    let bezier = |piece: &[[f64; 2]; 4], t: f64| -> [f64; 2] {
        let u = 1.0 - t;
        let weight = [u * u * u, 3.0 * u * u * t, 3.0 * u * t * t, t * t * t];
        [0, 1].map(|axis| (0..4).map(|index| weight[index] * piece[index][axis]).sum())
    };
    let mut furthest = 0.0_f64;
    for piece in [first, second] {
        for step in 0..=1000 {
            let [along, out] = bezier(piece, step as f64 / 1000.0);
            let sine = 0.5 * (std::f64::consts::TAU * along / 7.0).cos();
            furthest = furthest.max((out - sine).abs());
        }
    }
    assert!(furthest < 0.02, "furthest from 0.5 cos: {furthest}");
}

#[test]
fn the_request_carries_the_wave() {
    let doc = drawing("right", json!({"ends": {"start": 10}}));
    let request = serde_json::to_value(Case::new(&doc).section_request(&doc)).expect("JSON");
    let wave = &request["section"]["ends"]["wave"];
    assert_eq!(wave.as_array().map(Vec::len), Some(2));
    assert_eq!(wave[0][0], json!([0.0, 0.5]));
    assert_eq!(wave[1][3], json!([7.0, 0.5]));
}

// ─── The line in the parent ───

#[test]
fn the_line_its_arrows_and_letters_stand_between_the_ends() {
    for from in ["left", "right", "above", "below"] {
        let along = usize::from(matches!(from, "left" | "right"));
        let doc = drawing(from, json!({"ends": {"start": 5, "end": 20}}));
        let case = Case::new(&doc);
        let parent = case.placement("v1");
        let place = |end: f64| parent.model_to_sheet([end, end])[along];
        let (low, high) = (place(5.0), place(20.0));
        let line = case.line();
        let Primitive::Line { a, b, .. } = &line[0] else {
            panic!("the thin line comes first");
        };
        assert!(near(a[along], low) && near(b[along], high), "{from}");
        let mut letters = 0;
        for primitive in &line {
            if let Primitive::Line { a, b, .. } = primitive {
                for point in [a, b] {
                    assert!(point[along] >= low - 1e-9 && point[along] <= high + 1e-9);
                }
            }
        }
        let notes = &case.deriver.model().views[0].notes.primitives;
        for primitive in notes {
            if let Primitive::Text {
                at, height, text, ..
            } = primitive
            {
                if primitive
                    .style()
                    .pick
                    .as_deref()
                    .is_some_and(|pick| pick.starts_with("sl:"))
                {
                    letters += 1;
                    let centre = [
                        at[0] + export_2d::text::width(text, *height) * 0.5,
                        at[1] + height * 0.5,
                    ];
                    let gap = (centre[along] - low)
                        .abs()
                        .min((centre[along] - high).abs());
                    assert!(gap < 7.0, "{from}: a letter centre {gap} from its end");
                }
            }
        }
        assert_eq!(letters, 2, "{from}");
    }
}

#[test]
fn a_complete_side_keeps_the_full_length() {
    let whole = drawing("right", json!({}));
    let one = drawing("right", json!({"ends": {"start": 5}}));
    let ends = |doc: &DrawingDoc| match &Case::new(doc).line()[0] {
        Primitive::Line { a, b, .. } => (a[1], b[1]),
        _ => panic!("the thin line comes first"),
    };
    let (whole, one) = (ends(&whole), ends(&one));
    assert!(one.0 > whole.0);
    assert!(near(one.1, whole.1));
}

// ─── Placement ───

#[test]
fn what_an_end_leaves_does_not_move_on_the_sheet() {
    let whole = box_of([-10.0, -20.0], [30.0, 80.0]);
    let left = box_of([0.0, 40.0], [30.0, 80.0]);
    let plain = drawing("right", json!({}));
    let mut case = Case::new(&plain);
    case.answer(&plain, whole.clone(), whole.clone());
    let before = case.placement("v2").model_to_sheet([12.0, 50.0]);

    let ended = drawing("right", json!({"ends": {"start": 40}}));
    case.answer(&ended, left.clone(), whole);
    let after = case.placement("v2");
    let point = after.model_to_sheet([12.0, 50.0]);
    assert!(near(point[0], before[0]) && near(point[1], before[1]));
    // The selection box and the label go with what is there.
    assert_eq!(after.box_centre, projection_bbox(&left).centre());
    assert_eq!(after.at, after.model_to_sheet(after.box_centre));
}

#[test]
fn a_free_section_stays_when_its_parent_moves() {
    let picture = box_of([-10.0, -20.0], [30.0, 80.0]);
    let moved = |extra: Value| {
        let doc = drawing("right", extra);
        let mut case = Case::new(&doc);
        case.answer(&doc, picture.clone(), picture.clone());
        let before = case.placement("v2").at;
        let mut session = super::session_from(doc);
        super::exec_ok(
            &mut session,
            json!({"type": "move_view", "target": "v1", "to": [150, 170]}),
        );
        case.update(session.doc());
        (before, case.placement("v2").at)
    };
    let (before, after) = moved(json!({"at": [300, 60]}));
    assert_eq!(before, [300.0, 60.0]);
    assert_eq!(after, before);
    let (before, after) = moved(json!({}));
    assert_ne!(before, after, "one in line follows");
}

#[test]
fn a_section_dropped_near_its_line_snaps_back_and_elsewhere_stays() {
    let picture = box_of([-10.0, -20.0], [30.0, 60.0]);
    let doc = drawing("right", json!({}));
    let mut case = Case::new(&doc);
    case.answer(&doc, picture.clone(), picture.clone());
    let place = case.place(&doc);
    assert_eq!(place.shared_axis, 1);
    assert_eq!(place.at, case.placement("v2").at);
    assert!(near(place.at[1], place.in_line));

    let free = [place.at[0] - 10.0, place.at[1] + 3.5];
    assert_eq!(place.snapped(&doc, "v2", free), free);
    let mut session = super::session_from(doc);
    let step = place.moved(session.doc(), "v2", free);
    session.execute(&step).expect("moves");
    case.update(session.doc());
    assert_eq!(case.placement("v2").at, free);

    let place = case.place(session.doc());
    let back = [free[0], place.in_line - 2.5];
    let landed = place.snapped(session.doc(), "v2", back);
    assert!(near(landed[1], place.in_line));
    let step = place.moved(session.doc(), "v2", back);
    session.execute(&step).expect("moves");
    case.update(session.doc());
    let at = case.placement("v2").at;
    assert!(near(at[0], landed[0]) && near(at[1], landed[1]));

    // On the wrong side of the parent it could not be stored as an offset.
    let parent = case.placement("v1").at;
    let across = [2.0 * parent[0] - at[0], place.in_line];
    let step = place.moved(session.doc(), "v2", across);
    session.execute(&step).expect("moves");
    case.update(session.doc());
    assert_eq!(case.placement("v2").at, across);
}

// ─── Nothing left ───

#[test]
fn ends_that_leave_nothing_keep_the_last_picture_and_say_so() {
    let whole = box_of([-10.0, -20.0], [30.0, 80.0]);
    let left = box_of([0.0, 40.0], [30.0, 80.0]);
    let first = drawing("right", json!({"ends": {"start": 40}}));
    let mut case = Case::new(&first);
    case.answer(&first, left.clone(), whole.clone());

    let nothing = drawing("right", json!({"ends": {"start": 41, "end": 42}}));
    let empty = synthetic_projection(1.0, Vec::new());
    case.answer(&nothing, empty, whole);
    assert_eq!(
        case.placement("v2").box_size,
        projection_bbox(&left).size(),
        "the last picture is still there"
    );
    let status = case.status();
    let text = serde_json::to_string(&status).expect("JSON");
    assert!(
        text.contains("Nothing is left between the ends of the section line."),
        "{text}"
    );
    assert!(text.contains("error"), "{text}");
}

// ─── Threads ───

#[test]
fn a_thread_stops_where_the_section_stops() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/threaded-plate-top.dvp");
    let whole = decode(&std::fs::read(path).expect("reads")).expect("decodes");
    let marks = |extra: Value| {
        let mut extra = extra;
        extra["hidden_lines"] = json!(true);
        let doc = drawing("above", extra);
        let mut case = Case::new(&doc);
        case.answer(&doc, whole.clone(), whole.clone());
        let picks = &case.deriver.model().picks;
        let geometry = &case.deriver.model().views[1].geometry;
        let threads = geometry.primitives.iter().filter(|primitive| {
            primitive
                .style()
                .pick
                .as_ref()
                .and_then(|pick| picks.get(pick))
                .is_some_and(|target| matches!(target, crate::render::PickTarget::Thread { .. }))
        });
        let placement = case.placement("v2");
        let xs: Vec<[f64; 2]> = threads
            .filter_map(|primitive| match primitive {
                Primitive::Line { a, b, .. } => {
                    let x = |point: &[f64; 2]| placement.sheet_to_model(*point)[0];
                    Some([x(a).min(x(b)), x(a).max(x(b))])
                }
                _ => None,
            })
            .collect();
        xs
    };
    let all = marks(json!({}));
    assert_eq!(all.len(), 3, "two major lines and the thread end");
    let low = all.iter().map(|x| x[0]).fold(f64::MAX, f64::min);
    let high = all.iter().map(|x| x[1]).fold(f64::MIN, f64::max);
    let middle = (low + high) * 0.5;
    assert_eq!(
        marks(json!({"ends": {"end": low - 1.0}})).len(),
        0,
        "nothing beyond the end"
    );
    assert_eq!(marks(json!({"ends": {"end": high + 1.0}})), all);
    let cut = marks(json!({"ends": {"start": middle}}));
    assert_eq!(cut.len(), 2, "one major line and half the thread end");
    assert!(cut
        .iter()
        .all(|x| x[0] >= middle - 0.5 - 1e-9 && x[1] <= high + 1e-9));
}

// ─── Dragging ───

#[test]
fn a_dragged_end_snaps_lets_go_and_completes() {
    let doc = drawing("right", json!({"ends": {"start": 10}}));
    let case = Case::new(&doc);
    let parent = case.placement("v1");
    let projection = front();
    let crate::doc::features::DrawingFeature::SectionView { section_view, .. } =
        doc.feature("v2").expect("the section")
    else {
        panic!("a section");
    };
    let line = ParentLine {
        def: section_view,
        letter: "A",
        coordinate: 0.0,
        parent: &parent,
        projection: &projection,
        paper_height: 297.0,
    };
    let at = |v: f64| parent.model_to_sheet([20.0, v]);
    let free = line.end_at(LineEnd::End, at(33.0), 0.0);
    let ends = free.ends.expect("ends");
    assert_eq!(ends.start, Some(10.0));
    assert!(near(ends.end.expect("an end"), 33.0));
    assert!(near(free.grips[1][1], at(33.0)[1]));
    assert!(free.svg.contains("<g"));
    assert_eq!(free.problem, None);

    let past = line.end_at(LineEnd::Start, at(-25.0), 0.0);
    assert_eq!(past.ends, None, "complete again");
    assert_eq!(
        past.grips,
        DrawnLine {
            orientation: section_view.line.orientation(),
            coordinate: 0.0,
            ends: None
        }
        .segment(&parent)
    );

    // Past the far edge it is complete too, never a collapsed grip.
    let far = line.end_at(LineEnd::Start, at(120.0), 0.0);
    assert_eq!(far.ends, None, "a start past the top completes its side");
    assert_eq!(far.grips, past.grips);
    let below = line.end_at(LineEnd::End, at(-40.0), 0.0);
    assert_eq!(
        below.ends,
        Some(SectionEnds {
            start: Some(10.0),
            end: None
        })
    );

    let crossed = line.end_at(LineEnd::End, at(4.0), 0.0);
    assert_eq!(
        crossed.problem,
        Some("The two ends of the section line cross.")
    );
}
