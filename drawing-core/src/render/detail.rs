//! Detail-view clipping: a view's primitives cut to the detail's circle.
//!
//! A detail derives its parent's projection at its own scale and place, so its
//! hatching, threads and picks are made for it like any other view's, and only
//! then loses what lies outside the circle. The clip is pure `geom-core` curve
//! intersection plus a containment test per piece.

use export_2d::{Primitive, Style};

use geom_core::curve_intersect::{closed_form, intersect_curves, Curve as GCurve, Hit};
use geom_core::Vec2;

use crate::layout::Placement;
use crate::style;

use super::{DerivedGeometry, ViewStatus};

const FULL_TURN: f64 = std::f64::consts::TAU;

fn sweep_of(start: f64, end: f64) -> f64 {
    let sweep = (end - start).rem_euclid(FULL_TURN);
    if sweep <= 1e-12 {
        FULL_TURN
    } else {
        sweep
    }
}

fn along(a: Vec2, b: Vec2, t: f64) -> Vec2 {
    [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
}

fn near(a: Vec2, b: Vec2) -> bool {
    (a[0] - b[0]).hypot(a[1] - b[1]) <= 1e-9
}

fn inside(point: Vec2, centre: Vec2, radius: f64) -> bool {
    (point[0] - centre[0]).hypot(point[1] - centre[1]) <= radius + 1e-9
}

/// Clip one circle/arc to the clip circle. Intersections of the two carriers
/// split the arc; a piece is kept when its midpoint is inside. Returns the kept
/// pieces as angle intervals.
fn clip_arc(
    centre: Vec2,
    radius: f64,
    start: f64,
    end: f64,
    clip_centre: Vec2,
    clip_radius: f64,
) -> Vec<(f64, f64)> {
    let mut angles: Vec<f64> = vec![start];
    for (_, _, point) in closed_form::cc(
        centre[0],
        centre[1],
        radius,
        clip_centre[0],
        clip_centre[1],
        clip_radius,
    ) {
        angles.push((point[1] - centre[1]).atan2(point[0] - centre[0]));
    }
    let sweep = sweep_of(start, end);
    let mut offsets: Vec<f64> = angles
        .into_iter()
        .map(|angle| (angle - start).rem_euclid(FULL_TURN))
        .filter(|offset| *offset <= sweep + 1e-9)
        .collect();
    offsets.push(0.0);
    offsets.push(sweep);
    offsets.sort_by(|a, b| a.total_cmp(b));
    offsets.dedup_by(|a, b| (*a - *b).abs() <= 1e-9);
    let mut out = Vec::new();
    for pair in offsets.windows(2) {
        let a = pair[0];
        let b = pair[1];
        if b - a <= 1e-9 {
            continue;
        }
        let middle = start + (a + b) * 0.5;
        let point = [
            centre[0] + radius * middle.cos(),
            centre[1] + radius * middle.sin(),
        ];
        if inside(point, clip_centre, clip_radius) {
            out.push((start + a, start + b));
        }
    }
    out
}

/// Clip one ellipse arc to the clip circle; `intersect_curves` gives the
/// ellipse parameter of each crossing.
#[allow(clippy::too_many_arguments)]
fn clip_ellipse(
    centre: Vec2,
    a: f64,
    b: f64,
    rotation: f64,
    t0: f64,
    t1: f64,
    clip_centre: Vec2,
    clip_radius: f64,
) -> Vec<(f64, f64)> {
    let curve = GCurve::Ellipse {
        c: centre,
        a,
        b,
        theta: rotation.to_degrees(),
    };
    let clip = GCurve::Circle {
        c: clip_centre,
        r: clip_radius,
    };
    let sweep = sweep_of(t0, t1);
    let mut offsets: Vec<f64> = intersect_curves(&curve, &clip)
        .into_iter()
        .map(|hit: Hit| {
            let t = if (hit.t_a - t0).abs() < 1e-12 {
                t0
            } else {
                hit.t_a
            };
            (t - t0).rem_euclid(FULL_TURN)
        })
        .filter(|offset| *offset <= sweep + 1e-9)
        .collect();
    offsets.push(0.0);
    offsets.push(sweep);
    offsets.sort_by(|a, b| a.total_cmp(b));
    offsets.dedup_by(|a, b| (*a - *b).abs() <= 1e-9);
    let (sin_r, cos_r) = rotation.sin_cos();
    let point_at = |t: f64| {
        let (sin_t, cos_t) = t.sin_cos();
        let ax = a * cos_t;
        let by = b * sin_t;
        [
            centre[0] + ax * cos_r - by * sin_r,
            centre[1] + ax * sin_r + by * cos_r,
        ]
    };
    let mut out = Vec::new();
    for pair in offsets.windows(2) {
        let ta = t0 + pair[0];
        let tb = t0 + pair[1];
        if tb - ta <= 1e-9 {
            continue;
        }
        if inside(point_at((ta + tb) * 0.5), clip_centre, clip_radius) {
            out.push((ta, tb));
        }
    }
    out
}

/// Clip a segment to the clip circle, keeping the parts inside. Returns the
/// kept pieces as parameter intervals.
fn clip_segment(a: Vec2, b: Vec2, clip_centre: Vec2, clip_radius: f64) -> Vec<(f64, f64)> {
    let mut cuts: Vec<f64> = vec![0.0, 1.0];
    for (t, _, _) in closed_form::lc(a, b, clip_centre[0], clip_centre[1], clip_radius) {
        cuts.push(t);
    }
    cuts.sort_by(|a, b| a.total_cmp(b));
    cuts.dedup_by(|a, b| (*a - *b).abs() <= 1e-9);
    let mut out = Vec::new();
    for pair in cuts.windows(2) {
        let t0 = pair[0];
        let t1 = pair[1];
        if t1 - t0 <= 1e-9 {
            continue;
        }
        if inside(along(a, b, (t0 + t1) * 0.5), clip_centre, clip_radius) {
            out.push((t0, t1));
        }
    }
    out
}

/// The pieces of one primitive inside the circle.
fn clip_primitive(primitive: &Primitive, clip_centre: Vec2, clip_radius: f64) -> Vec<Primitive> {
    match primitive {
        Primitive::Line { a, b, style } => clip_segment(*a, *b, clip_centre, clip_radius)
            .into_iter()
            .map(|(t0, t1)| Primitive::Line {
                a: along(*a, *b, t0),
                b: along(*a, *b, t1),
                style: style.clone(),
            })
            .collect(),
        Primitive::Arc {
            centre,
            radius,
            start_angle,
            end_angle,
            ccw,
            style,
        } => clip_arc(
            *centre,
            *radius,
            *start_angle,
            *end_angle,
            clip_centre,
            clip_radius,
        )
        .into_iter()
        .map(|(start_angle, end_angle)| Primitive::Arc {
            centre: *centre,
            radius: *radius,
            start_angle,
            end_angle,
            ccw: *ccw,
            style: style.clone(),
        })
        .collect(),
        Primitive::Circle {
            centre,
            radius,
            style,
        } => clip_arc(*centre, *radius, 0.0, FULL_TURN, clip_centre, clip_radius)
            .into_iter()
            .map(|(start_angle, end_angle)| {
                if end_angle - start_angle >= FULL_TURN - 1e-9 {
                    return primitive.clone();
                }
                Primitive::Arc {
                    centre: *centre,
                    radius: *radius,
                    start_angle,
                    end_angle,
                    ccw: true,
                    style: style.clone(),
                }
            })
            .collect(),
        Primitive::EllipseArc {
            centre,
            a,
            b,
            rotation,
            start_angle,
            end_angle,
            style,
        } => clip_ellipse(
            *centre,
            *a,
            *b,
            *rotation,
            *start_angle,
            *end_angle,
            clip_centre,
            clip_radius,
        )
        .into_iter()
        .map(|(start_angle, end_angle)| Primitive::EllipseArc {
            centre: *centre,
            a: *a,
            b: *b,
            rotation: *rotation,
            start_angle,
            end_angle,
            style: style.clone(),
        })
        .collect(),
        // The only polyline a view draws is a sampled curve, which is open. A
        // contiguous run of kept pieces stays one polyline.
        Primitive::LwPolyline { points, style, .. } => {
            let mut runs: Vec<Vec<Vec2>> = Vec::new();
            for edge in points.windows(2) {
                for (t0, t1) in clip_segment(edge[0], edge[1], clip_centre, clip_radius) {
                    let from = along(edge[0], edge[1], t0);
                    let to = along(edge[0], edge[1], t1);
                    match runs.last_mut() {
                        Some(run) if run.last().is_some_and(|end| near(*end, from)) => run.push(to),
                        _ => runs.push(vec![from, to]),
                    }
                }
            }
            runs.into_iter()
                .map(|points| Primitive::LwPolyline {
                    points,
                    closed: false,
                    style: style.clone(),
                })
                .collect()
        }
        // A projection has no curve kind for either.
        Primitive::Spline { .. } | Primitive::Text { .. } => Vec::new(),
    }
}

/// A detail's geometry cut to its circle and closed by its border; any other
/// view's as it is. A view with no picture yet keeps its marker whole.
///
/// The border comes first, so it lies below the lines: every clipped line ends on
/// it, and a click there means the line.
pub(super) fn clipped(placement: &Placement, mut geometry: DerivedGeometry) -> DerivedGeometry {
    let Some((_, radius)) = placement.detail_circle() else {
        return geometry;
    };
    if geometry.status == (ViewStatus::Pending { stale: false }) {
        return geometry;
    }
    let radius = radius * placement.scale;
    let border = Primitive::Circle {
        centre: placement.at,
        radius,
        style: Style::new(style::THIN, style::layer(style::THIN))
            .with_pick(Some(format!("v:{}", placement.id))),
    };
    let kept = geometry
        .primitives
        .iter()
        .flat_map(|primitive| clip_primitive(primitive, placement.at, radius));
    geometry.primitives = std::iter::once(border).chain(kept).collect();
    geometry
}

#[cfg(test)]
mod tests {
    use super::*;

    fn style() -> Style {
        Style::new(style::VISIBLE, "VISIBLE").with_pick(Some("e:d1:q1".to_string()))
    }

    #[test]
    fn a_line_keeps_only_its_piece_inside_the_circle_and_its_pick() {
        let line = |a, b| Primitive::Line {
            a,
            b,
            style: style(),
        };
        assert_eq!(
            clip_primitive(&line([-20.0, 0.0], [20.0, 0.0]), [0.0, 0.0], 10.0),
            [line([-10.0, 0.0], [10.0, 0.0])]
        );
        assert!(clip_primitive(&line([20.0, 20.0], [30.0, 20.0]), [0.0, 0.0], 10.0).is_empty());
    }

    #[test]
    fn a_sampled_curve_that_leaves_and_comes_back_is_two_pieces() {
        let wave = Primitive::LwPolyline {
            points: vec![
                [-6.0, 0.0],
                [-2.0, 0.0],
                [0.0, 30.0],
                [2.0, 0.0],
                [6.0, 0.0],
            ],
            closed: false,
            style: style(),
        };
        let pieces = clip_primitive(&wave, [0.0, 0.0], 10.0);
        assert_eq!(pieces.len(), 2);
        for piece in &pieces {
            let Primitive::LwPolyline { points, .. } = piece else {
                panic!("a polyline stays one: {piece:?}");
            };
            assert_eq!(points.len(), 3);
        }
    }

    #[test]
    fn an_ellipse_arc_is_cut_where_the_circle_crosses_it() {
        // From 5 to 7 radians, across the parameter's zero; the circle holds the
        // part from 6.7 on.
        let (a, b) = (10.0, 6.0);
        let at = |t: f64| [a * t.cos(), b * t.sin()];
        let clip = at(7.4);
        let radius = (at(6.7)[0] - clip[0]).hypot(at(6.7)[1] - clip[1]);
        let arc = Primitive::EllipseArc {
            centre: [0.0, 0.0],
            a,
            b,
            rotation: 0.0,
            start_angle: 5.0,
            end_angle: 7.0,
            style: style(),
        };
        let pieces = clip_primitive(&arc, clip, radius);
        let [Primitive::EllipseArc {
            start_angle,
            end_angle,
            ..
        }] = pieces.as_slice()
        else {
            panic!("one piece: {pieces:?}");
        };
        assert!((start_angle - 6.7).abs() <= 1e-6, "{start_angle}");
        assert!((end_angle - 7.0).abs() <= 1e-9, "{end_angle}");
    }
}
