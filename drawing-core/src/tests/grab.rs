//! What a drag in the editor can take hold of: the box around an annotation's
//! words, and each side of a dimension under the slot it is stored in.

use serde_json::{json, Value};

use crate::annotate::{DimensionStatus, GrabPoint, GrabShapes, GrabSlot, TextBox};
use crate::doc::features::{Anchor, AnchorRole, DimKind, DimensionDef, NamedView, Tolerance};
use crate::frames::ViewFrame;
use crate::layout::Placement;
use crate::projection::Projection;
use crate::render::Deriver;
use crate::style;

use super::last_good::{
    dimension, drawing, edge, edited, fixture, good, lose, lose_only, primitives,
};
use super::model_space::{def, measure, named, wedge, whole};

const BOTTOM: usize = 1;
const LEFT: usize = 5;
const RIGHT: usize = 8;
const HOLE: usize = 12;

fn vertex(name: &str) -> Anchor {
    Anchor {
        role: AnchorRole::Vertex,
        ..whole(name)
    }
}

fn role(name: &str, role: AnchorRole) -> Anchor {
    Anchor {
        role,
        ..whole(name)
    }
}

fn grabs(projection: &Projection, placement: &Placement, def: &DimensionDef) -> GrabShapes {
    let out = measure(projection, placement, def);
    assert_eq!(out.status, DimensionStatus::Ok, "{:?}", out.message);
    out.grab.expect("a drawn dimension can be grabbed")
}

fn on_sheet(placement: &Placement, model: [f64; 3]) -> [f64; 2] {
    let ViewFrame { x, y, .. } = placement.frame;
    let dot = |axis: [f64; 3]| axis[0] * model[0] + axis[1] * model[1] + axis[2] * model[2];
    placement.model_to_sheet([dot(x), dot(y)])
}

fn near(a: [f64; 2], b: [f64; 2]) -> bool {
    (a[0] - b[0]).hypot(a[1] - b[1]) <= 1e-6
}

/// The points in stored order, whatever order the drawing measured them in.
fn assert_points(shapes: &GrabShapes, want: &[(GrabSlot, [f64; 2])]) {
    let points = &shapes.points;
    assert_eq!(points.len(), want.len(), "{points:?}");
    for (slot, at) in want {
        assert!(
            points
                .iter()
                .any(|point| point.slot == *slot && near(point.at, *at)),
            "no {slot:?} at {at:?} in {points:?}"
        );
    }
}

#[test]
fn a_side_is_grabbed_where_its_extension_line_leaves_the_element() {
    let projection = wedge();
    for view in [NamedView::Front, NamedView::Iso] {
        for scale in [1.0, 2.0] {
            let placement = Placement {
                scale,
                ..named(&projection, view)
            };
            let mut linear = def(DimKind::Linear, vertex("fbl"), Some(vertex("fbr")));
            linear.along = Some([1.0, 0.0, 0.0]);
            let aligned = def(DimKind::Aligned, vertex("fbl"), Some(vertex("fbr")));
            for def in [linear, aligned] {
                assert_points(
                    &grabs(&projection, &placement, &def),
                    &[
                        (GrabSlot::A, on_sheet(&placement, [0.0, 0.0, 10.0])),
                        (GrabSlot::B, on_sheet(&placement, [30.0, 0.0, 10.0])),
                    ],
                );
            }
        }
    }
}

#[test]
fn a_distance_to_a_line_names_the_slot_each_side_is_stored_in() {
    let projection = wedge();
    let placement = named(&projection, NamedView::Front);
    let corner = on_sheet(&placement, [30.0, 21.96 - 8.045, 10.0]);
    let point_first = def(DimKind::Aligned, vertex("ftr"), Some(whole("bottom")));
    let line_first = def(DimKind::Aligned, whole("bottom"), Some(vertex("ftr")));
    for (def, slot) in [(point_first, GrabSlot::A), (line_first, GrabSlot::B)] {
        let shapes = grabs(&projection, &placement, &def);
        assert_eq!(shapes.points.len(), 2);
        for point in &shapes.points {
            assert_eq!(near(point.at, corner), point.slot == slot, "{shapes:?}");
        }
    }
}

#[test]
fn an_angle_names_the_slot_of_the_edge_each_leg_runs_along() {
    let projection = wedge();
    let placement = named(&projection, NamedView::Front);
    let corner = on_sheet(&placement, [0.0, 0.0, 10.0]);
    // Every sector, from either pick order: the sweep starts on either line.
    for text_at in [[12.0, 12.0], [-12.0, 12.0], [-12.0, -12.0], [12.0, -12.0]] {
        for bottom_first in [true, false] {
            let (a, b) = if bottom_first {
                (whole("bottom"), whole("left"))
            } else {
                (whole("left"), whole("bottom"))
            };
            let mut angle = def(DimKind::Angle, a, Some(b));
            angle.text_at = text_at;
            let shapes = grabs(&projection, &placement, &angle);
            assert_eq!(shapes.points.len(), 2, "{text_at:?}");
            assert!(
                !near(shapes.points[0].at, shapes.points[1].at),
                "two sides on one spot cannot be told apart: {shapes:?}"
            );
            for point in &shapes.points {
                // The bottom runs along x and the left side along y.
                let across = usize::from((point.slot == GrabSlot::A) == bottom_first);
                assert!(
                    (point.at[across] - corner[across]).abs() <= 1e-6,
                    "{text_at:?} {shapes:?}"
                );
            }
        }
    }
}

#[test]
fn one_lines_length_keeps_the_end_that_is_not_dragged() {
    let projection = wedge();
    let placement = named(&projection, NamedView::Front);
    let shapes = grabs(
        &projection,
        &placement,
        &def(DimKind::Aligned, whole("slope"), None),
    );
    let ends = [
        on_sheet(&placement, [0.0, 21.96, 10.0]),
        on_sheet(&placement, [30.0, 21.96 - 8.045, 10.0]),
    ];
    assert_eq!(
        shapes.points,
        [
            GrabPoint {
                at: ends[0],
                slot: GrabSlot::A,
                keeps: Some(role("slope", AnchorRole::End)),
            },
            GrabPoint {
                at: ends[1],
                slot: GrabSlot::B,
                keeps: Some(role("slope", AnchorRole::Start)),
            },
        ]
    );
}

#[test]
fn a_kept_end_is_a_point_and_not_the_line_it_ends() {
    // The slope's upper end to the bottom's far corner, and to the bottom
    // itself. Read as the whole slope, the first would be refused as two
    // crossing lines.
    let projection = wedge();
    let placement = named(&projection, NamedView::Front);
    let kept = role("slope", AnchorRole::Start);
    let across = def(
        DimKind::Aligned,
        kept.clone(),
        Some(role("bottom", AnchorRole::End)),
    );
    let out = measure(&projection, &placement, &across);
    assert_eq!(out.status, DimensionStatus::Ok, "{:?}", out.message);
    assert!((out.value.expect("a value") - 30.0_f64.hypot(21.96)).abs() <= 1e-9);
    let down = def(DimKind::Aligned, kept, Some(whole("bottom")));
    let out = measure(&projection, &placement, &down);
    assert_eq!(out.status, DimensionStatus::Ok, "{:?}", out.message);
    assert!((out.value.expect("a value") - 21.96).abs() <= 1e-9);
}

#[test]
fn a_radius_is_grabbed_at_its_arrow_and_a_linear_diameter_on_both_sides() {
    let projection = wedge();
    let placement = named(&projection, NamedView::Front);
    let centre = on_sheet(&placement, [15.0, 7.0, 10.0]);
    let reach = 3.0 * placement.scale;
    for kind in [DimKind::Radius, DimKind::Diameter] {
        let mut radial = def(kind, whole("hole"), None);
        // Straight right of the centre, however far out the text stands.
        for out in [1.0, 40.0] {
            radial.text_at = [
                centre[0] + out - placement.origin_on_sheet[0],
                centre[1] - placement.origin_on_sheet[1],
            ];
            assert_points(
                &grabs(&projection, &placement, &radial),
                &[(GrabSlot::A, [centre[0] + reach, centre[1]])],
            );
        }
    }
    let mut across = def(DimKind::Diameter, whole("hole"), None);
    across.along = Some([1.0, 0.0, 0.0]);
    let shapes = grabs(&projection, &placement, &across);
    assert_points(
        &shapes,
        &[
            (GrabSlot::A, [centre[0] - reach, centre[1]]),
            (GrabSlot::A, [centre[0] + reach, centre[1]]),
        ],
    );
    assert!(shapes.points.iter().all(|point| point.keeps.is_none()));
}

#[test]
fn a_diameter_with_its_arrows_turned_outside_is_still_grabbed_on_the_rim() {
    let projection = wedge();
    let placement = named(&projection, NamedView::Front);
    let centre = on_sheet(&placement, [15.0, 7.0, 10.0]);
    let reach = 3.0 * placement.scale;
    let mut across = def(DimKind::Diameter, whole("hole"), None);
    across.text_at = [
        centre[0] + 40.0 - placement.origin_on_sheet[0],
        centre[1] - placement.origin_on_sheet[1],
    ];
    let out = measure(&projection, &placement, &across);
    // A turned arrow has a tail of line beyond the rim, on the far side too.
    let leftmost = out
        .primitives
        .iter()
        .filter_map(|primitive| match primitive {
            export_2d::Primitive::Line { a, b, .. } => Some(a[0].min(b[0])),
            _ => None,
        })
        .fold(f64::INFINITY, f64::min);
    assert!(leftmost < centre[0] - reach - 1.0, "{leftmost}");
    assert_points(
        &out.grab.expect("a drawn dimension can be grabbed"),
        &[(GrabSlot::A, [centre[0] + reach, centre[1]])],
    );
}

#[test]
fn the_box_holds_the_number_and_turns_with_it() {
    let projection = wedge();
    let placement = named(&projection, NamedView::Front);
    let mut upright = def(DimKind::Linear, vertex("fbl"), Some(vertex("ftl")));
    upright.along = Some([0.0, 1.0, 0.0]);
    upright.text_at = [-15.0, 10.0];
    let out = measure(&projection, &placement, &upright);
    let TextBox {
        centre,
        size,
        angle,
    } = out.grab.expect("a box").text;
    assert!((angle - std::f64::consts::FRAC_PI_2).abs() <= 1e-9);
    let width = export_2d::text::width("21.96", style::TEXT_NORMAL_MM);
    assert!((size[0] - width).abs() <= 1e-9);
    assert!((size[1] - style::TEXT_NORMAL_MM).abs() <= 1e-9);
    let baseline = out
        .primitives
        .iter()
        .find_map(|primitive| match primitive {
            export_2d::Primitive::Text { at, .. } => Some(*at),
            _ => None,
        })
        .expect("the number");
    // Read upwards: half the width above the first letter, and left of it.
    assert!((centre[1] - (baseline[1] + width * 0.5)).abs() <= 1e-9);
    assert!((centre[0] - (baseline[0] - style::TEXT_NORMAL_MM * 0.5)).abs() <= 1e-9);
}

/// One drawn text of a dimension: its baseline start, height and body.
fn drawn_texts(primitives: &[export_2d::Primitive]) -> Vec<([f64; 2], f64, String)> {
    primitives
        .iter()
        .filter_map(|primitive| match primitive {
            export_2d::Primitive::Text {
                at, height, text, ..
            } => Some((*at, *height, text.clone())),
            _ => None,
        })
        .collect()
}

/// The bottom and top of a level box.
fn sides(text: &TextBox) -> [f64; 2] {
    assert_eq!(text.angle, 0.0);
    [-0.5, 0.5].map(|half| text.centre[1] + half * text.size[1])
}

fn assert_sides(text: &TextBox, want: [f64; 2]) {
    let got = sides(text);
    assert!(
        (0..2).all(|side| (got[side] - want[side]).abs() <= 1e-9),
        "{got:?} is not {want:?}"
    );
}

/// A level length on the wedge's bottom.
fn level_def() -> DimensionDef {
    let mut level = def(DimKind::Linear, vertex("fbl"), Some(vertex("fbr")));
    level.along = Some([1.0, 0.0, 0.0]);
    level
}

#[test]
fn a_plain_number_fills_its_box_from_the_baseline_to_the_capitals() {
    let projection = wedge();
    let placement = named(&projection, NamedView::Front);
    // The angle's text is lifted off its arc, above and below the vertex.
    let angle = |text_at| DimensionDef {
        text_at,
        ..def(DimKind::Angle, whole("bottom"), Some(whole("left")))
    };
    for def in [level_def(), angle([12.0, 12.0]), angle([-12.0, -12.0])] {
        let out = measure(&projection, &placement, &def);
        let (at, height, body) = drawn_texts(&out.primitives).remove(0);
        let mut text = out.grab.expect("a box").text;
        assert!((text.size[1] - height).abs() <= 1e-9, "{body}");
        // The middle of the capitals, along the way the text is read.
        let (sin, cos) = text.angle.sin_cos();
        let half = [text.size[0] * 0.5, height * 0.5];
        text.centre[0] -= at[0] + half[0] * cos - half[1] * sin;
        text.centre[1] -= at[1] + half[0] * sin + half[1] * cos;
        assert!(near(text.centre, [0.0, 0.0]), "{body}: {text:?}");
    }
}

#[test]
fn a_descending_letter_gives_a_dimension_the_same_room_on_both_sides() {
    let projection = wedge();
    let placement = named(&projection, NamedView::Front);
    let mut typical = level_def();
    typical.text = Some("<> typ".to_string());
    let out = measure(&projection, &placement, &typical);
    let (at, height, _) = drawn_texts(&out.primitives).remove(0);
    let [bottom, top] = sides(&out.grab.expect("a box").text);
    assert!(bottom < at[1] - height * 0.2);
    assert!((at[1] - bottom - (top - at[1] - height)).abs() <= 1e-9);
}

#[test]
fn a_stacked_pair_is_boxed_by_the_capitals_of_all_its_parts() {
    let projection = wedge();
    let placement = named(&projection, NamedView::Front);
    let mut limits = level_def();
    limits.tolerance = Some(Tolerance::Limits {
        upper: 0.1,
        lower: -0.1,
    });
    for text in [None, Some("<> typ".to_string())] {
        let descends = text.is_some();
        limits.text = text;
        let out = measure(&projection, &placement, &limits);
        let texts = drawn_texts(&out.primitives);
        assert_eq!(texts.len(), 3, "{texts:?}");
        let low = texts.iter().map(|(at, ..)| at[1]).fold(f64::MAX, f64::min);
        let high = texts
            .iter()
            .map(|(at, height, _)| at[1] + height)
            .fold(f64::MIN, f64::max);
        let text = out.grab.expect("a box").text;
        if descends {
            let [bottom, top] = sides(&text);
            assert!(bottom < low);
            assert!((low - bottom - (top - high)).abs() <= 1e-9);
        } else {
            assert_sides(&text, [low, high]);
        }
    }
}

#[test]
fn the_last_line_alone_decides_about_room_for_descenders() {
    let height = style::TEXT_NORMAL_MM;
    let line = height * export_2d::text::LINE_ADVANCE;
    let box_of = |body: &str| crate::annotate::note_box([10.0, 20.0], body);
    assert_sides(
        &box_of("R10 \u{00d8}5 90\u{00b0} \u{00b1}1"),
        [20.0, 20.0 + height],
    );
    assert_sides(&box_of("Edge\nROUND"), [20.0 - line, 20.0 + height]);
    for (body, baseline) in [("Edge", 20.0), ("ROUND\nEdge", 20.0 - line)] {
        let [bottom, top] = sides(&box_of(body));
        assert!(bottom < baseline - height * 0.2, "{body}");
        assert!(
            (baseline - bottom - (top - 20.0 - height)).abs() <= 1e-9,
            "{body}"
        );
    }
    for descending in "gjpqyQ()[]{},;".chars() {
        let [bottom, _] = sides(&box_of(&descending.to_string()));
        assert!(bottom < 20.0, "{descending}");
    }
}

fn shapes(deriver: &Deriver) -> GrabShapes {
    deriver
        .model()
        .grab_shapes("d1")
        .cloned()
        .expect("the dimension can be grabbed")
}

/// Every kind with two different sides, and a line's length.
fn cases(front: &Projection) -> Vec<(&'static str, Value)> {
    vec![
        (
            "corners",
            json!({
                "kind": "linear", "along": [1.0, 0.0, 0.0],
                "a": edge(front, BOTTOM, "start"), "b": edge(front, BOTTOM, "end"),
            }),
        ),
        (
            "line first",
            json!({
                "kind": "aligned",
                "a": edge(front, BOTTOM, "whole"), "b": edge(front, HOLE, "center"),
            }),
        ),
        (
            "angle",
            json!({
                "kind": "angle",
                "a": edge(front, LEFT, "whole"), "b": edge(front, BOTTOM, "whole"),
            }),
        ),
        (
            "length",
            json!({"kind": "aligned", "a": edge(front, BOTTOM, "whole")}),
        ),
        (
            "radius",
            json!({"kind": "radius", "a": edge(front, HOLE, "whole")}),
        ),
    ]
}

#[test]
fn a_lost_dimension_keeps_its_sides_under_their_slots() {
    let front = fixture("box-hole-front");
    for (name, kind) in cases(&front) {
        let doc = drawing(dimension(kind), "front");
        let mut deriver = Deriver::new();
        good(&mut deriver, &doc, &front);
        let live = shapes(&deriver);
        lose(&mut deriver, &doc, &front);
        let lost = shapes(&deriver);
        let named = |shapes: &GrabShapes| {
            shapes
                .points
                .iter()
                .map(|point| (point.slot, point.keeps.clone()))
                .collect::<Vec<_>>()
        };
        assert_eq!(named(&lost), named(&live), "{name}");
        assert!(!lost.points.is_empty(), "{name}");
        assert_eq!(lost.text, live.text, "{name}");
    }
}

#[test]
fn a_dimension_that_never_measured_can_only_be_moved() {
    let front = fixture("box-hole-front");
    let doc = drawing(
        dimension(json!({"kind": "radius", "a": edge(&front, HOLE, "whole")})),
        "front",
    );
    let mut deriver = Deriver::new();
    lose(&mut deriver, &doc, &front);
    let grab = shapes(&deriver);
    assert!(grab.points.is_empty());
    assert!(grab.text.size[0] > 0.0);
    let message = deriver.model().dimension_reports[0].message.clone();
    assert!(message
        .expect("a sentence")
        .ends_with("lost its reference. Delete it and insert a new one."));
}

#[test]
fn a_lost_length_without_sides_does_not_ask_to_drag_one() {
    // The ends of an outline have no name to store, so nothing can be dragged.
    let pin = fixture("cylinder-front");
    let side = pin
        .faces
        .iter()
        .find_map(|face| {
            let query = pin.face_query(face)?;
            let doc = drawing(
                dimension(json!({
                    "kind": "aligned",
                    "a": {"ref": query, "role": {"outline": {"extreme": "x_min"}}},
                })),
                "front",
            );
            let mut deriver = Deriver::new();
            good(&mut deriver, &doc, &pin);
            (deriver.model().dimension_reports[0].status == "ok").then_some((doc, deriver))
        })
        .expect("the cylinder's side has a length");
    let (doc, mut deriver) = side;
    assert!(shapes(&deriver).points.is_empty());
    lose(&mut deriver, &doc, &pin);
    assert!(shapes(&deriver).points.is_empty());
    let message = deriver.model().dimension_reports[0].message.clone();
    assert!(
        message
            .as_deref()
            .expect("a sentence")
            .ends_with("lost its reference. Delete it and insert a new one."),
        "{message:?}"
    );
}

#[test]
fn a_dimension_with_two_lost_sides_is_repaired_one_side_at_a_time() {
    let front = fixture("box-hole-front");
    let doc = drawing(
        dimension(json!({
            "kind": "linear", "along": [1.0, 0.0, 0.0],
            "a": edge(&front, BOTTOM, "start"), "b": edge(&front, BOTTOM, "end"),
        })),
        "front",
    );
    let gone = [front.edge_query(&front.edges[BOTTOM]).expect("a name")];
    let mut deriver = Deriver::new();
    good(&mut deriver, &doc, &front);
    let loss = |deriver: &mut Deriver, doc: &_| lose_only(deriver, doc, &front, &gone);
    loss(&mut deriver, &doc);
    let last = primitives(&deriver);
    let message = deriver.model().dimension_reports[0].message.clone();
    assert_eq!(
        message.as_deref(),
        Some(
            "Dimension 1 in Base view 1 lost its reference. \
             Drag its lost side to a new place, or delete it."
        )
    );

    let step = |deriver: &mut Deriver, from: &_, slot: &str, to: Value| {
        let next = edited(from, |doc| doc["features"][2]["dimension"][slot] = to);
        deriver.carry_last_good(from, &next, "d1");
        loss(deriver, &next);
        next
    };
    let half = step(&mut deriver, &doc, "a", edge(&front, LEFT, "mid"));
    assert_eq!(deriver.model().dimension_reports[0].status, "error");
    assert_eq!(primitives(&deriver), last, "still as it was");
    assert_eq!(
        shapes(&deriver).points.len(),
        2,
        "the other side can be dragged"
    );
    step(&mut deriver, &half, "b", edge(&front, RIGHT, "mid"));
    assert_eq!(deriver.model().dimension_reports[0].status, "ok");
}

#[test]
fn trying_many_places_never_forgets_the_last_good_state() {
    let front = fixture("box-hole-front");
    let doc = drawing(
        dimension(json!({
            "kind": "linear", "along": [1.0, 0.0, 0.0],
            "a": edge(&front, BOTTOM, "start"), "b": edge(&front, BOTTOM, "end"),
        })),
        "front",
    );
    let mut deriver = Deriver::new();
    good(&mut deriver, &doc, &front);
    lose(&mut deriver, &doc, &front);
    let last = primitives(&deriver);
    // A drag passes one element after the other, and Escape ends it.
    for index in 0..12 {
        let next = edited(&doc, |doc| {
            doc["features"][2]["dimension"]["a"] =
                json!({"ref": format!("q{index}"), "role": "start"});
        });
        deriver.carry_last_good(&doc, &next, "d1");
    }
    lose(&mut deriver, &doc, &front);
    assert_eq!(primitives(&deriver), last);
}

#[test]
fn notes_texts_and_view_names_have_a_box() {
    let front = fixture("box-hole-front");
    let doc = drawing(
        json!({
            "kind": "note", "id": "n1",
            "note": {
                "attach": {"view": "@v1"}, "at": [30.0, 40.0], "text": "ONE\nTHREE",
                "leader": {"at": [5.0, 6.0]},
            },
        }),
        "front",
    );
    let doc = edited(&doc, |doc| {
        doc["features"]
            .as_array_mut()
            .expect("features")
            .push(json!({
                "kind": "text", "id": "t1",
                "text": {"attach": {"sheet": "@s1"}, "at": [50.0, 60.0], "text": "PLAIN"},
            }));
    });
    let mut deriver = Deriver::new();
    good(&mut deriver, &doc, &front);
    let model = deriver.model();
    let height = style::TEXT_NORMAL_MM;

    let note = model.grab_shapes("n1").expect("the note");
    let origin = model.views[0].placement.origin_on_sheet;
    assert_eq!(note.points.len(), 1);
    assert_eq!(note.points[0].slot, GrabSlot::Tip);
    assert!(near(note.points[0].at, [origin[0] + 5.0, origin[1] + 6.0]));
    let width = export_2d::text::width("THREE", height);
    assert!((note.text.size[0] - width).abs() <= 1e-9);
    let tall = height * (1.0 + export_2d::text::LINE_ADVANCE);
    assert!((note.text.size[1] - tall).abs() <= 1e-9);
    assert!((note.text.centre[0] - (origin[0] + 30.0 + width * 0.5)).abs() <= 1e-9);
    // Two lines hang below the first baseline.
    assert!(note.text.centre[1] < origin[1] + 40.0 + height * 0.5);

    let text = model.grab_shapes("t1").expect("the text");
    assert!(text.points.is_empty());
    assert!((text.text.centre[0] - 50.0 - text.text.size[0] * 0.5).abs() <= 1e-9);

    let name = model.grab_shapes("v1").expect("the view name");
    assert!(name.points.is_empty());
    let at = model.pick_info("vl:v1").expect("its pick")["at"].clone();
    let at: [f64; 2] = serde_json::from_value(at).expect("a point");
    let TextBox { centre, size, .. } = name.text;
    assert_eq!(centre[0], at[0]);
    // The letters stand on `at` by their middle, and the brackets of the scale
    // take the same room above and below them.
    assert!((centre[1] - at[1]).abs() <= 1e-9);
    assert!(size[1] > style::TEXT_LARGE_MM * 1.2);
    assert!(model.grab_shapes("s1").is_none());
}
