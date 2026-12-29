//! A freeform outline edge as a spline through its sampled points. One fitted
//! spline takes a limited number of points, so a longer list is thinned, and
//! where thinning loses the shape the edge becomes a chain of splines.

use crate::model::*;
use geom_core::fit_spline::{FitSpline, MAX_FIT_POINTS};

/// How far a left out point may lie off the curve. The sampling itself is
/// allowed ten times as much, so thinning costs nothing that was there.
const THINNING_TOL: f64 = 1e-6;
/// Points closer than this are one point; a fit needs a step between them.
const SAME_POINT: f64 = 1e-9;

/// The Bezier poles and the knots of a curve through `points`, start and end
/// kept exactly. None when the points are all one.
pub fn fit_chain(points: &[P2]) -> Option<(Vec<P2>, Vec<f64>)> {
    let points = distinct(points);
    if points.len() < 2 {
        return None;
    }
    let mut poles = vec![points[0]];
    let mut knots = vec![0.0];
    append(&points, &mut poles, &mut knots);
    Some((poles, knots))
}

/// The points without repeats. The last one stays, since the next edge of the
/// outline starts there.
fn distinct(points: &[P2]) -> Vec<P2> {
    let mut out: Vec<P2> = Vec::with_capacity(points.len());
    for p in points {
        if out.last().is_none_or(|q| dist(*q, *p) > SAME_POINT) {
            out.push(*p);
        }
    }
    if let Some(last) = points.last() {
        if out.len() > 1 {
            *out.last_mut().expect("a point") = *last;
        }
    }
    out
}

fn append(points: &[P2], poles: &mut Vec<P2>, knots: &mut Vec<f64>) {
    let from = *knots.last().expect("a knot");
    if let Some(spline) = fit(points) {
        poles.extend(&spline.poles()[1..]);
        knots.extend(spline.knots()[1..].iter().map(|k| from + k));
    } else if points.len() > MAX_FIT_POINTS {
        let middle = points.len() / 2;
        append(&points[..=middle], poles, knots);
        append(&points[middle..], poles, knots);
    } else {
        // No fit exists. Straight pieces still go through every point.
        let mut at = from;
        for w in points.windows(2) {
            let third = |i: usize| (w[1][i] - w[0][i]) / 3.0;
            poles.push([w[0][0] + third(0), w[0][1] + third(1)]);
            poles.push([w[1][0] - third(0), w[1][1] - third(1)]);
            poles.push(w[1]);
            at += dist(w[0], w[1]);
            knots.push(at);
        }
    }
}

/// One spline through the points, or through as many of them as it takes when
/// the others lie on it as well.
fn fit(points: &[P2]) -> Option<FitSpline> {
    if points.len() <= MAX_FIT_POINTS {
        return FitSpline::new(points, None, None).ok();
    }
    let last = MAX_FIT_POINTS - 1;
    let kept: Vec<usize> = (0..=last).map(|i| i * (points.len() - 1) / last).collect();
    let through: Vec<P2> = kept.iter().map(|i| points[*i]).collect();
    let spline = FitSpline::new(&through, None, None).ok()?;
    let follows = kept.windows(2).enumerate().all(|(i, w)| {
        let piece = spline.piece(i);
        points[w[0] + 1..w[1]]
            .iter()
            .all(|p| off_piece(&piece, *p) <= THINNING_TOL)
    });
    follows.then_some(spline)
}

/// The distance from `p` to a short Bezier piece, found by narrowing the
/// parameter from both sides.
fn off_piece(piece: &[P2; 4], p: P2) -> f64 {
    let off = |t: f64| dist(bezier_at(piece, t), p);
    let (mut lo, mut hi) = (0.0, 1.0);
    for _ in 0..60 {
        let third = (hi - lo) / 3.0;
        if off(lo + third) <= off(hi - third) {
            hi -= third;
        } else {
            lo += third;
        }
    }
    off((lo + hi) / 2.0)
}

fn dist(a: P2, b: P2) -> f64 {
    (b[0] - a[0]).hypot(b[1] - a[1])
}
