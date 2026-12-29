//! Whether two curve ends declared ON each other's curve are one corner.
//!
//! Where two curves touch, a point can slide far along them before it leaves
//! them: by the square root of radius times error. Both rows are met to the
//! solver's width and the ends still sit thousandths apart. Read as two contacts
//! that is three vertices with two slivers between them, too thin to order the
//! half-edges by. The constraints leave one point only, so it is one corner.
//!
//! The shape decides, not a declared tangent: without that row the corner is
//! just as shut. A real overlap is told apart by the curvatures, see
//! [`slid_apart`].

use super::super::profile_loops::{EdgeGeom, Vec2};
use super::super::{TOL_TOPOLOGY_EPS as EPS, TWO_PI};
use super::build::{bend, depart, rev, whole_eg};
use super::contacts::{closest_param, endpoint_point, param_point, End};
use super::TopoEntity;
use crate::tolerance::tangent_slide;

/// Ends further apart than this share of the shorter curve are not one corner:
/// welding them would redraw the curve instead of closing it.
const MAX_SLIDE_SHARE: f64 = 0.1;

/// Points between the two ends at which the curves are compared.
const SAMPLES: usize = 8;

/// How far along the curves the two ends may have slid from their corner, or
/// `None` when they are not one corner. `width` is the gap across the curves
/// that still reads as touching.
pub(super) fn slid_apart(
    (a, end_a): (&TopoEntity, End),
    (b, end_b): (&TopoEntity, End),
    width: f64,
) -> Option<f64> {
    let (p, q) = (endpoint_point(a, end_a), endpoint_point(b, end_b));
    let chord = [q[0] - p[0], q[1] - p[1]];
    let gap = chord[0].hypot(chord[1]);
    let (from_a, from_b) = (departing(a, end_a)?, departing(b, end_b)?);
    let shorter = length(a).min(length(b));

    let (dir_a, bend_a) = (depart(&from_a), bend(&from_a));
    // Read b in a's direction; a curve walked the other way bends the other way.
    let mut turn = wrap(depart(&from_b) - dir_a);
    let mut bend_b = bend(&from_b);
    if turn.abs() > std::f64::consts::FRAC_PI_2 {
        turn = wrap(turn + std::f64::consts::PI);
        bend_b = -bend_b;
    }
    let parting = (bend_a - bend_b).abs();
    // Curves that bend alike never part, so nothing says where they touch and an
    // overlap is an overlap: two pieces of one line or of one circle.
    let reach = tangent_slide(width, parting);
    if reach > shorter || gap > reach.min(MAX_SLIDE_SHARE * shorter) {
        return None;
    }
    // The steepest crossing such a slide leaves. Anything steeper is a crossing
    // the author drew. `turn` compares the directions at two places, so a's own
    // bend between them is taken out.
    let along = chord[0] * dir_a.cos() + chord[1] * dir_a.sin();
    if wrap(turn - bend_a * along).abs() > parting * reach {
        return None;
    }
    let touching = (0..=SAMPLES).all(|k| {
        let t = k as f64 / SAMPLES as f64;
        let m = [p[0] + t * chord[0], p[1] + t * chord[1]];
        match (carrier_foot(a, m), carrier_foot(b, m)) {
            (Some(fa), Some(fb)) => (fa[0] - fb[0]).hypot(fa[1] - fb[1]) <= width,
            _ => false,
        }
    });
    touching.then_some(reach)
}

/// The split parameter at which a curve's end meets the corner `at`. A line or
/// an arc runs on past its drawn end when the corner lies there; a spline has no
/// carrier beyond its ends.
pub(super) fn end_param(e: &TopoEntity, end: End, at: Vec2) -> Option<f64> {
    match *e {
        TopoEntity::Line { start, end: to, .. } => {
            let d = [to[0] - start[0], to[1] - start[1]];
            let len2 = d[0] * d[0] + d[1] * d[1];
            (len2 > EPS * EPS)
                .then(|| ((at[0] - start[0]) * d[0] + (at[1] - start[1]) * d[1]) / len2)
        }
        TopoEntity::Arc {
            center,
            angle_start,
            angle_end,
            ..
        } => {
            let a0 = crate::radians(angle_start);
            let own = match end {
                End::Start => a0,
                End::End => super::norm_arc_param(crate::radians(angle_end), a0),
            };
            let angle = (at[1] - center[1]).atan2(at[0] - center[0]);
            Some(own + wrap(angle - own))
        }
        _ => closest_param(e, at),
    }
}

/// The curve walked away from one of its ends.
fn departing(e: &TopoEntity, end: End) -> Option<EdgeGeom> {
    let whole = whole_eg(e)?;
    Some(match end {
        End::Start => whole,
        End::End => rev(&whole),
    })
}

/// The point of the curve nearest to `p`, on the unbounded line or full circle
/// where the curve is a piece of one.
fn carrier_foot(e: &TopoEntity, p: Vec2) -> Option<Vec2> {
    match *e {
        TopoEntity::Arc { center, radius, .. } => {
            let d = [p[0] - center[0], p[1] - center[1]];
            let n = d[0].hypot(d[1]);
            (n > EPS).then(|| [center[0] + radius * d[0] / n, center[1] + radius * d[1] / n])
        }
        TopoEntity::Line { .. } => param_point(e, end_param(e, End::Start, p)?),
        _ => param_point(e, closest_param(e, p)?),
    }
}

fn length(e: &TopoEntity) -> f64 {
    let along = |pts: &[Vec2]| {
        pts.windows(2)
            .map(|w| (w[1][0] - w[0][0]).hypot(w[1][1] - w[0][1]))
            .sum()
    };
    match *e {
        TopoEntity::Line { start, end, .. } => along(&[start, end]),
        TopoEntity::Arc {
            radius,
            angle_start,
            angle_end,
            ..
        } => {
            let sweep = super::pymod(crate::radians(angle_end - angle_start), TWO_PI);
            // Angles a whole turn apart are the full circle.
            radius * if sweep > EPS { sweep } else { TWO_PI }
        }
        TopoEntity::Spline {
            start, c1, c2, end, ..
        } => along(&[start, c1, c2, end]),
        TopoEntity::FitSpline { ref curve, .. } => {
            let knots: Vec<Vec2> = curve.knots().iter().map(|&u| curve.eval(u)).collect();
            along(&knots)
        }
        TopoEntity::Circle { .. } | TopoEntity::Ellipse { .. } => 0.0,
    }
}

/// An angle as the nearest turn to zero.
fn wrap(angle: f64) -> f64 {
    angle - (angle / TWO_PI).round() * TWO_PI
}
