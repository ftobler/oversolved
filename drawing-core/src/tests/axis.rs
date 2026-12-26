//! Dimensions to a cylinder's or cone's centre line. The line has no length of
//! its own, but it is drawn with two ends, and extension lines start there.

use export_2d::Primitive;

use crate::annotate::{self, AnchorGeometry, DimensionStatus};
use crate::doc::features::{Anchor, AnchorRole, DimKind, NamedView};
use crate::projection::{Curve2d, EdgeGeom, EdgeRow, FaceRow, Projection, Segment, SurfaceFacts};
use crate::style::{CENTRE_LINE_OVERSHOOT_MM, EXTENSION_GAP_MM};

use super::model_space::{def, measure, named, store, value_of, wedge, GENERATION, SOURCE};

const VISIBLE_OUTLINE: u8 = 17;

/// The front view of two upright pins 20 long, `left` at x = 0 and `right` at
/// x = 30, and a slanted one, `lean`, at 45 degrees. A straight edge `edge`
/// stands at x = 50 and a face-on circle `hole` is centred on [12, 10].
fn pins() -> Projection {
    let mut projection = wedge();
    projection.strings.truncate(1);
    projection.edges.clear();
    projection.vertices.clear();
    projection.faces.clear();
    let half = std::f64::consts::FRAC_1_SQRT_2;
    let name = |projection: &mut Projection, text: &str| {
        projection.strings.push(text.to_string());
        projection.strings.len() as u32 - 1
    };
    for (index, (id, x, axis)) in [
        ("left", 0.0, [0.0, 1.0, 0.0]),
        ("right", 30.0, [0.0, 1.0, 0.0]),
        ("lean", 0.0, [half, half, 0.0]),
    ]
    .into_iter()
    .enumerate()
    {
        let query = name(&mut projection, id);
        projection.faces.push(FaceRow {
            body: 0,
            query,
            facts: SurfaceFacts::Cylinder {
                origin: [x, 0.0, 0.0],
                axis,
                radius: 4.0,
            },
        });
        for side in [-4.0, 4.0] {
            let at = |along: f64| {
                [
                    x + axis[0] * along + axis[1] * side,
                    axis[1] * along - axis[0] * side,
                ]
            };
            projection.segments.push(Segment {
                class: VISIBLE_OUTLINE,
                source_kind: 1,
                source: index as u32,
                curve: Curve2d::Line {
                    p0: at(-10.0),
                    p1: at(10.0),
                },
            });
        }
    }
    let query = name(&mut projection, "edge");
    projection.edges.push(EdgeRow {
        body: 0,
        query,
        geom: EdgeGeom::Line {
            start: [50.0, -10.0, 0.0],
            end: [50.0, 10.0, 0.0],
        },
    });
    let query = name(&mut projection, "hole");
    projection.edges.push(EdgeRow {
        body: 0,
        query,
        geom: EdgeGeom::Circle {
            center: [12.0, 10.0, 0.0],
            radius: 3.0,
            axis: [0.0, 0.0, 1.0],
            x_axis: [1.0, 0.0, 0.0],
            angle_start: 0.0,
            angle_end: std::f64::consts::TAU,
        },
    });
    projection
}

fn anchor(query: &str, role: AnchorRole) -> Anchor {
    Anchor {
        r#ref: query.to_string(),
        role,
        instance: None,
    }
}

fn axis(query: &str) -> Anchor {
    anchor(query, AnchorRole::Axis)
}

fn geometry(projection: &Projection, anchor: &Anchor) -> AnchorGeometry {
    let placement = named(projection, NamedView::Front);
    annotate::anchor::resolve(
        anchor,
        Some(projection),
        placement.frame,
        Some(GENERATION),
        SOURCE,
        &store(projection),
        placement.scale,
    )
    .geometry
    .expect("the anchor resolves")
}

fn close(got: f64, want: f64) {
    assert!((got - want).abs() <= 1e-9, "got {got}, want {want}");
}

#[test]
fn an_axis_spans_the_drawn_centre_line_and_has_no_model_length() {
    let projection = pins();
    let placement = named(&projection, NamedView::Front);
    let geometry = geometry(&projection, &axis("right"));
    let reach = 10.0 + CENTRE_LINE_OVERSHOOT_MM / placement.scale;
    let [a, b] = geometry.span.expect("the drawn centre line");
    close(a[0], 30.0);
    close(a[1], -reach);
    close(b[0], 30.0);
    close(b[1], reach);
    assert_eq!(geometry.model.span, None);
}

#[test]
fn a_centre_line_covers_its_face_from_an_origin_at_one_end_in_any_direction() {
    let half = std::f64::consts::FRAC_1_SQRT_2;
    for dir in [[0.0, 1.0], [-1.0, 0.0], [half, half], [half, -half]] {
        let mut projection = pins();
        projection.faces[0].facts = SurfaceFacts::Cylinder {
            origin: [5.0, 5.0, 0.0],
            axis: [dir[0], dir[1], 0.0],
            radius: 4.0,
        };
        projection.segments.retain(|segment| segment.source != 0);
        // The face runs from its origin to 30 along the axis.
        let on_axis = |along: f64| [5.0 + dir[0] * along, 5.0 + dir[1] * along];
        for side in [-4.0, 4.0] {
            let at = |along: f64| {
                let [x, y] = on_axis(along);
                [x - dir[1] * side, y + dir[0] * side]
            };
            projection.segments.push(Segment {
                class: VISIBLE_OUTLINE,
                source_kind: 1,
                source: 0,
                curve: Curve2d::Line {
                    p0: at(0.0),
                    p1: at(30.0),
                },
            });
        }
        let over = CENTRE_LINE_OVERSHOOT_MM / named(&projection, NamedView::Front).scale;
        let span = geometry(&projection, &axis("left"))
            .span
            .expect("the drawn centre line");
        for (got, want) in span.iter().zip([on_axis(-over), on_axis(30.0 + over)]) {
            assert!(
                (got[0] - want[0]).hypot(got[1] - want[1]) <= 1e-9,
                "along {dir:?}: got {got:?}, want {want:?}"
            );
        }
    }
}

#[test]
fn an_axis_measures_to_an_axis_an_edge_and_a_centre_point() {
    let projection = pins();
    let placement = named(&projection, NamedView::Front);
    for (b, want) in [
        (axis("right"), 30.0),
        (anchor("edge", AnchorRole::Whole), 50.0),
        (anchor("hole", AnchorRole::Center), 12.0),
        (anchor("hole", AnchorRole::Whole), 12.0),
    ] {
        for (a, b) in [(axis("left"), b.clone()), (b.clone(), axis("left"))] {
            let def = def(DimKind::Aligned, a, Some(b));
            close(value_of(&projection, &placement, &def), want);
        }
    }
}

#[test]
fn an_extension_line_starts_at_the_drawn_end_of_the_centre_line() {
    let projection = pins();
    let placement = named(&projection, NamedView::Front);
    let mut def = def(DimKind::Aligned, axis("left"), Some(axis("right")));
    // Well below both pins.
    def.text_at = [15.0, -40.0];
    let out = measure(&projection, &placement, &def);
    assert_eq!(out.status, DimensionStatus::Ok, "{:?}", out.message);
    for x in [0.0, 30.0] {
        let end = placement.model_to_sheet([x, -10.0]);
        let start = [end[0], end[1] - CENTRE_LINE_OVERSHOOT_MM - EXTENSION_GAP_MM];
        assert!(
            out.primitives.iter().any(|primitive| matches!(
                primitive,
                Primitive::Line { a, .. }
                    if (a[0] - start[0]).hypot(a[1] - start[1]) <= 1e-9
            )),
            "no extension line starts at {start:?}"
        );
    }
}

#[test]
fn two_crossing_axes_measure_their_angle() {
    let projection = pins();
    let placement = named(&projection, NamedView::Front);
    let mut def = def(DimKind::Angle, axis("left"), Some(axis("lean")));
    // Between the two upper halves.
    def.text_at = [10.0, 25.0];
    close(value_of(&projection, &placement, &def), 45.0);
}

#[test]
fn an_angle_past_the_centre_lines_starts_its_legs_at_their_drawn_ends() {
    let projection = pins();
    let placement = named(&projection, NamedView::Front);
    let half = std::f64::consts::FRAC_1_SQRT_2;
    let origin = placement.model_to_sheet([0.0, 0.0]);
    let end = 10.0 * placement.scale + CENTRE_LINE_OVERSHOOT_MM;
    let radius = end + 20.0;
    // On the bisector of the two upper halves.
    let (sin, cos) = 67.5_f64.to_radians().sin_cos();
    for [a, b] in [["left", "lean"], ["lean", "left"]] {
        let mut def = def(DimKind::Angle, axis(a), Some(axis(b)));
        def.text_at = [cos * radius, sin * radius];
        let out = measure(&projection, &placement, &def);
        assert_eq!(out.status, DimensionStatus::Ok, "{:?}", out.message);
        let legs: Vec<[f64; 2]> = out
            .primitives
            .iter()
            .filter_map(|primitive| match primitive {
                Primitive::Line { a, .. } => Some(*a),
                _ => None,
            })
            .collect();
        assert_eq!(legs.len(), 2, "{legs:?}");
        for (start, ray) in legs.iter().zip([[half, half], [0.0, 1.0]]) {
            for axis in 0..2 {
                close(
                    start[axis] - origin[axis],
                    ray[axis] * (end + EXTENSION_GAP_MM),
                );
            }
        }
    }
}

#[test]
fn a_lone_axis_has_no_length_to_measure() {
    let projection = pins();
    let placement = named(&projection, NamedView::Front);
    let out = measure(
        &projection,
        &placement,
        &def(DimKind::Aligned, axis("left"), None),
    );
    assert_eq!(out.status, DimensionStatus::Error);
    assert_eq!(
        out.message.as_deref(),
        Some("needs two anchors or one line")
    );
}
