//! Where a note's leader points: the rule for its tip, shared by the pick, the
//! hover and the render so they cannot disagree.
//!
//! A leader needs its element found, not dimensionable. The tip therefore sits
//! on the curves the view draws for the element, at the place nearest the
//! click, and never on an end, a middle or an extreme the user did not name.

use std::f64::consts::{FRAC_PI_2, TAU};

use crate::doc::features::{Anchor, AnchorRole};
use crate::layout::{ellipse_point, sweep_of, Placement};
use crate::projection::{Curve2d, Projection, Segment};
use crate::render::PickTarget;
use crate::resolutions::{self, ResolutionStore};
use crate::style;

use super::anchor::{self, AnchorGeometry, AnchorState};
use super::thread_anchor::thread_curve;
use super::tool::anchor_at_with_geometry;

/// What a leader dropped on an element stores, and the sheet point its tip is
/// drawn at.
#[derive(Clone, Debug)]
pub struct LeaderAt {
    pub anchor: Anchor,
    pub tip: [f64; 2],
}

/// The leader a click on `pick` makes. It finds the element as a dimension
/// does, but an edge is always meant whole and a cut edge names no side: a
/// dimension wants the end or the wall near the click, a leader wants the click.
pub fn leader_anchor_at(
    pick: &PickTarget,
    placement: &Placement,
    projection: &Projection,
    click: [f64; 2],
) -> Option<LeaderAt> {
    let (mut anchor, _) = anchor_at_with_geometry(pick, placement, projection, click)?;
    if matches!(pick, PickTarget::Edge { .. }) {
        anchor.role = AnchorRole::Whole;
    }
    let tip = tip_on(&anchor, &anchor.r#ref, placement, projection, click)?;
    Some(LeaderAt { anchor, tip })
}

/// The sheet point of a stored leader's tip, or the state that keeps it from
/// having one. `hint` is the stored tip position on the sheet.
pub(crate) fn leader_tip(
    anchor: &Anchor,
    placement: &Placement,
    projection: Option<&Projection>,
    generation: Option<&str>,
    resolutions: &ResolutionStore,
    hint: [f64; 2],
) -> Result<[f64; 2], AnchorState> {
    let state = resolutions::anchor_state(
        resolutions,
        placement.source.doc_id.as_str(),
        generation,
        &anchor.r#ref,
        anchor.instance.as_deref(),
    );
    match state {
        resolutions::AnchorState::Pending => Err(AnchorState::Pending),
        resolutions::AnchorState::Ambiguous => Err(AnchorState::Ambiguous),
        resolutions::AnchorState::Unresolved(_) => Err(AnchorState::Unresolved),
        resolutions::AnchorState::Resolved(minted) => {
            let projection = projection.ok_or(AnchorState::Pending)?;
            tip_on(anchor, &minted, placement, projection, hint).ok_or(AnchorState::Unresolved)
        }
    }
}

fn tip_on(
    anchor: &Anchor,
    minted: &str,
    placement: &Placement,
    projection: &Projection,
    hint: [f64; 2],
) -> Option<[f64; 2]> {
    let hint = placement.sheet_to_model(hint);
    // A thread or knurl representation is drawn but is no curve of the projection.
    let thread = match anchor.role {
        AnchorRole::Thread { part } => thread_curve(
            projection,
            placement.frame,
            minted,
            part,
            anchor.instance.as_deref(),
        ),
        _ => None,
    };
    let knurl = match anchor.role {
        AnchorRole::Knurl => {
            super::knurl::knurl_curves(projection, placement, minted, anchor.instance.as_deref())
        }
        _ => Vec::new(),
    };
    let curves = drawn_curves(anchor, minted, placement, projection)
        .into_iter()
        .chain(&thread)
        .chain(&knurl);
    let tip = nearest_on_curves(curves, hint).or_else(|| {
        let answer = anchor::lookup(
            projection,
            placement.frame,
            minted,
            anchor,
            placement.scale,
            Some(placement),
        )?;
        Some(analytic_tip(&anchor.role, &answer.geometry?, hint))
    })?;
    Some(placement.model_to_sheet(tip))
}

/// The curves the view has for the anchored element. A point role and an axis
/// name something that is not drawn as a curve of its own, so they have none.
fn drawn_curves<'a>(
    anchor: &Anchor,
    minted: &str,
    placement: &Placement,
    projection: &'a Projection,
) -> Vec<&'a Curve2d> {
    let on_instance =
        |body: u32| projection.body_matches_instance(body, anchor.instance.as_deref());
    let is_edge = |row: u32| {
        projection.edges.get(row as usize).is_some_and(|edge| {
            on_instance(edge.body) && projection.edge_query(edge) == Some(minted)
        })
    };
    let is_face = |row: u32| {
        projection.faces.get(row as usize).is_some_and(|face| {
            on_instance(face.body) && projection.face_query(face) == Some(minted)
        })
    };
    match anchor.role {
        AnchorRole::Whole => shown_first(projection, placement, |segment| {
            segment.source_kind == 0 && is_edge(segment.source)
        }),
        AnchorRole::Outline { .. } => shown_first(projection, placement, |segment| {
            segment.source_kind == 1 && is_face(segment.source)
        }),
        AnchorRole::SectionEdge(_) if !anchor.role.names_point() => projection
            .regions
            .iter()
            .flat_map(|region| &region.loops)
            .flat_map(|loop_| &loop_.curves)
            .filter(|cut| cut.face.is_some_and(is_face))
            .map(|cut| &cut.curve)
            .collect(),
        AnchorRole::SectionEdge(_)
        | AnchorRole::Start
        | AnchorRole::End
        | AnchorRole::Mid
        | AnchorRole::Center
        | AnchorRole::Vertex
        | AnchorRole::Axis
        | AnchorRole::Thread { .. }
        | AnchorRole::Knurl => Vec::new(),
    }
}

/// The element's pieces that the view's line options draw, so a tip never ends
/// on an invisible stretch beside a visible one. An element wholly out of sight
/// keeps its undrawn pieces: its leader still knows where it is.
fn shown_first<'a>(
    projection: &'a Projection,
    placement: &Placement,
    of_element: impl Fn(&Segment) -> bool,
) -> Vec<&'a Curve2d> {
    let (shown, unseen): (Vec<_>, Vec<_>) = projection
        .segments
        .iter()
        .filter(|segment| of_element(segment))
        .partition(|segment| style::segment_style(segment.class, placement.options).is_some());
    let pieces = if shown.is_empty() { unseen } else { shown };
    pieces.into_iter().map(|segment| &segment.curve).collect()
}

/// The tip on an element the view draws no curve for, from its analytic
/// geometry. A point role is its point; an axis runs on without ends.
fn analytic_tip(role: &AnchorRole, geometry: &AnchorGeometry, hint: [f64; 2]) -> [f64; 2] {
    if role.names_point() {
        return geometry.point;
    }
    let span = geometry.span.filter(|_| *role != AnchorRole::Axis);
    if let Some([p0, p1]) = span {
        return nearest_on_segment(p0, p1, hint);
    }
    if let Some(circle) = geometry.circle {
        let (start, end) = geometry.arc_span.unwrap_or((0.0, TAU));
        return nearest_on_arc(circle.centre, circle.radius, start, end, hint);
    }
    if let Some(line) = geometry.line {
        let along =
            (hint[0] - line.point[0]) * line.dir[0] + (hint[1] - line.point[1]) * line.dir[1];
        return [
            line.point[0] + line.dir[0] * along,
            line.point[1] + line.dir[1] * along,
        ];
    }
    geometry.point
}

fn nearest_on_curves<'a>(
    curves: impl IntoIterator<Item = &'a Curve2d>,
    hint: [f64; 2],
) -> Option<[f64; 2]> {
    nearest(
        curves
            .into_iter()
            .filter_map(|curve| nearest_on_curve(curve, hint)),
        hint,
    )
}

/// The point of one drawn curve nearest `hint`, never beyond the curve's ends.
pub(super) fn nearest_on_curve(curve: &Curve2d, hint: [f64; 2]) -> Option<[f64; 2]> {
    match curve {
        Curve2d::Line { p0, p1 } => Some(nearest_on_segment(*p0, *p1, hint)),
        Curve2d::Arc {
            center,
            radius,
            angle_start,
            angle_end,
        } => Some(nearest_on_arc(
            *center,
            *radius,
            *angle_start,
            *angle_end,
            hint,
        )),
        Curve2d::Ellipse {
            center,
            a,
            b,
            rotation,
            t0,
            t1,
        } => Some(nearest_on_ellipse(
            *center,
            |t| ellipse_point(*center, *a, *b, *rotation, t),
            *t0,
            sweep_of(*t0, *t1),
            hint,
        )),
        Curve2d::Polyline { points } => match points.as_slice() {
            [only] => Some(*only),
            points => nearest(
                points
                    .windows(2)
                    .map(|pair| nearest_on_segment(pair[0], pair[1], hint)),
                hint,
            ),
        },
    }
}

fn nearest(points: impl Iterator<Item = [f64; 2]>, hint: [f64; 2]) -> Option<[f64; 2]> {
    points.min_by(|a, b| distance2(*a, hint).total_cmp(&distance2(*b, hint)))
}

fn nearest_on_segment(a: [f64; 2], b: [f64; 2], hint: [f64; 2]) -> [f64; 2] {
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    let length_squared = dx * dx + dy * dy;
    if !length_squared.is_finite() || length_squared <= 1e-24 {
        return a;
    }
    let t = (((hint[0] - a[0]) * dx + (hint[1] - a[1]) * dy) / length_squared).clamp(0.0, 1.0);
    [a[0] + dx * t, a[1] + dy * t]
}

fn nearest_on_arc(centre: [f64; 2], radius: f64, start: f64, end: f64, hint: [f64; 2]) -> [f64; 2] {
    let at = |angle: f64| {
        [
            centre[0] + radius * angle.cos(),
            centre[1] + radius * angle.sin(),
        ]
    };
    let sweep = sweep_of(start, end);
    let angle = (hint[1] - centre[1]).atan2(hint[0] - centre[0]);
    if (angle - start).rem_euclid(TAU) <= sweep {
        return at(angle);
    }
    let (first, last) = (at(start), at(start + sweep));
    if distance2(first, hint) <= distance2(last, hint) {
        first
    } else {
        last
    }
}

/// An ellipse has no simple closed-form nearest point and up to two local
/// ones, so the distance's slope is searched for its turning points. The knots
/// include the four vertices: a whole ellipse is nearest in the hint's own
/// quadrant and the slope turns only once there, so even on an ellipse seen
/// almost edge on the search cannot slip to the other side.
fn nearest_on_ellipse(
    center: [f64; 2],
    at: impl Fn(f64) -> [f64; 2],
    start: f64,
    sweep: f64,
    hint: [f64; 2],
) -> [f64; 2] {
    const KNOT_STEP: f64 = FRAC_PI_2 / 16.0;
    const HALVINGS: usize = 48;
    // The tangent at `t` is the radius vector a quarter turn further on.
    let slope = |t: f64| {
        let point = at(t);
        let ahead = at(t + FRAC_PI_2);
        (point[0] - hint[0]) * (ahead[0] - center[0])
            + (point[1] - hint[1]) * (ahead[1] - center[1])
    };
    let end = start + sweep;
    let first = (start / KNOT_STEP).floor() as i64 + 1;
    let mut knots = vec![start];
    knots.extend(
        (first..)
            .map(|index| index as f64 * KNOT_STEP)
            .take_while(|t| *t < end),
    );
    knots.push(end);
    let turns = knots
        .windows(2)
        .filter(|pair| slope(pair[0]) < 0.0 && slope(pair[1]) > 0.0)
        .map(|pair| {
            let (mut low, mut high) = (pair[0], pair[1]);
            for _ in 0..HALVINGS {
                let middle = (low + high) * 0.5;
                if slope(middle) > 0.0 {
                    high = middle;
                } else {
                    low = middle;
                }
            }
            at((low + high) * 0.5)
        });
    nearest(knots.iter().map(|t| at(*t)).chain(turns), hint).unwrap_or_else(|| at(start))
}

fn distance2(a: [f64; 2], b: [f64; 2]) -> f64 {
    (b[0] - a[0]).powi(2) + (b[1] - a[1]).powi(2)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_near(a: [f64; 2], b: [f64; 2]) {
        assert!(distance2(a, b).sqrt() <= 1e-9, "{a:?} vs {b:?}");
    }

    #[test]
    fn a_closest_point_clamps_to_the_segment() {
        let a = [0.0, 0.0];
        let b = [10.0, 0.0];
        assert_eq!(nearest_on_segment(a, b, [4.0, 3.0]), [4.0, 0.0]);
        assert_eq!(nearest_on_segment(a, b, [-3.0, 3.0]), a);
        assert_eq!(nearest_on_segment(a, b, [13.0, -2.0]), b);
    }

    #[test]
    fn a_closest_point_on_an_arc_stays_on_its_sweep_across_the_zero_angle() {
        let quarter = std::f64::consts::FRAC_PI_4;
        let arc = |hint| nearest_on_arc([0.0, 0.0], 2.0, -quarter, quarter, hint);
        assert_near(arc([5.0, 0.0]), [2.0, 0.0]);
        let end = 2.0 * quarter.cos();
        assert_near(arc([0.0, 3.0]), [end, end]);
        assert_near(arc([-1.0, -3.0]), [end, -end]);
    }

    #[test]
    fn a_closest_point_on_an_ellipse_is_no_farther_than_any_other() {
        let whole = Curve2d::Ellipse {
            center: [3.0, -2.0],
            a: 8.0,
            b: 1.5,
            rotation: 0.6,
            t0: 1.0,
            t1: 1.0 + TAU,
        };
        let part = Curve2d::Ellipse {
            center: [3.0, -2.0],
            a: 8.0,
            b: 1.5,
            rotation: 0.6,
            t0: 5.5,
            t1: 1.0,
        };
        for (curve, start, sweep) in [
            (&whole, 1.0, TAU),
            (&part, 5.5, (1.0f64 - 5.5).rem_euclid(TAU)),
        ] {
            for hint in [
                [3.1, -1.9],
                [12.0, 3.0],
                [-6.0, 1.0],
                [3.0, 9.0],
                [9.0, 2.6],
            ] {
                let found = nearest_on_curve(curve, hint).expect("a point");
                let sampled = (0..=20_000)
                    .map(|index| start + sweep * index as f64 / 20_000.0)
                    .map(|t| distance2(ellipse_point([3.0, -2.0], 8.0, 1.5, 0.6, t), hint))
                    .fold(f64::INFINITY, f64::min);
                assert!(distance2(found, hint) <= sampled + 1e-9, "{hint:?}");
            }
        }
        // The far end of a partial ellipse is an end, not the full curve.
        let end = ellipse_point([3.0, -2.0], 8.0, 1.5, 0.6, 1.0);
        let beyond = ellipse_point([3.0, -2.0], 8.0, 1.5, 0.6, 1.3);
        assert_near(nearest_on_curve(&part, beyond).expect("a point"), end);
    }

    #[test]
    fn a_hint_on_a_nearly_edge_on_ellipse_stays_on_its_own_side() {
        for b in [0.01, 0.2, 1.0, 5.0] {
            for t0 in [0.0, 0.03, -2.5] {
                let curve = Curve2d::Ellipse {
                    center: [0.0, 0.0],
                    a: 50.0,
                    b,
                    rotation: 0.4,
                    t0,
                    t1: t0 + TAU,
                };
                for index in 0..997 {
                    let t = TAU * f64::from(index) / 997.0;
                    let hint = ellipse_point([0.0, 0.0], 50.0, b, 0.4, t);
                    let found = nearest_on_curve(&curve, hint).expect("a point");
                    assert!(
                        distance2(found, hint).sqrt() <= 1e-6,
                        "b {b}, t0 {t0}, t {t}: {found:?} vs {hint:?}"
                    );
                }
            }
        }
    }

    #[test]
    fn a_closest_point_on_a_polyline_may_be_inside_a_chord() {
        let curve = Curve2d::Polyline {
            points: vec![[0.0, 0.0], [4.0, 0.0], [4.0, 4.0]],
        };
        let near = |hint| nearest_on_curve(&curve, hint);
        assert_eq!(near([1.0, -1.0]), Some([1.0, 0.0]));
        assert_eq!(near([5.0, 3.0]), Some([4.0, 3.0]));
        let dot = Curve2d::Polyline {
            points: vec![[1.0, 2.0]],
        };
        assert_eq!(nearest_on_curve(&dot, [0.0, 0.0]), Some([1.0, 2.0]));
        assert_eq!(
            nearest_on_curve(&Curve2d::Polyline { points: vec![] }, [0.0, 0.0]),
            None
        );
    }
}
