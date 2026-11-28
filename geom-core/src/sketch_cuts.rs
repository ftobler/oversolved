//! The trim cut query: where the other curves of a sketch cut one entity.
//!
//! Trim removes the piece of a curve between the two boundaries nearest the
//! cursor. The boundaries are every other curve of the sketch (construction and
//! projected geometry included: the caller decides what it passes, the query
//! sees every curve it is given), the curve's own crossing, and points lying on
//! it. The area builder's topology is not usable for this, since construction
//! entities and points never enter it, so this is its own query; but it asks
//! the same closed forms (`closed_form`), the same numeric intersector
//! (`intersect_curves`) and the same arc sweep rule (`arc_span`), so a cut it
//! reports is a crossing the area builder agrees exists.
//!
//! Parameter conventions of `Cut::param`, the target's native parameter:
//!   line      t in [0, 1]
//!   arc       radians, increasing from the start: in [a0, a0 + sweep]
//!   circle    radians in [0, 2pi)
//!   ellipse   eccentric angle in [0, 2pi)
//!   bezier    t in [0, 1]
//!   fit spline the chord parameter `u` of `FitSpline::eval`

use crate::arc_span::{angle_in_arc, arc_is_full_turn, norm_arc_param, within_arc_span};
use crate::curve_intersect::closed_form::{cc, lc, ll};
use crate::curve_intersect::{bezier_self_crossing, closest_hit, intersect_curves, Curve};
use crate::curve_split::{bezier_point, ellipse_point_at};
use crate::fit_spline::{bezier_closest_t, FitSpline};
use crate::{pymod, radians, Vec2, TOL_TOPOLOGY_EPS as EPS, TOL_TOPOLOGY_MERGE as MERGE, TWO_PI};

/// One sketch curve as the cut query reads it. Angles are the document's
/// degrees (an arc runs CCW from `a0` to `a1`; `theta` is the ellipse's major
/// axis rotation).
#[derive(Clone, Debug)]
pub enum CutCurve {
    Line {
        p0: Vec2,
        p1: Vec2,
    },
    Arc {
        c: Vec2,
        r: f64,
        a0: f64,
        a1: f64,
    },
    Circle {
        c: Vec2,
        r: f64,
    },
    Ellipse {
        c: Vec2,
        a: f64,
        b: f64,
        theta: f64,
    },
    Bezier {
        p0: Vec2,
        c1: Vec2,
        c2: Vec2,
        p3: Vec2,
    },
    FitSpline(FitSpline),
    Point {
        p: Vec2,
    },
}

/// One boundary on the target: its parameter, the world point on the target,
/// and the index of the curve that cuts there (the target's own index for a
/// self-crossing).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Cut {
    pub param: f64,
    pub point: Vec2,
    pub by: usize,
}

/// Every cut on `curves[target]`, sorted by the target's parameter.
///
/// Cuts closer than `TOL_TOPOLOGY_MERGE` (the area builder's vertex merge)
/// along the curve are one cut, kept with the lowest cutter index, so two
/// cutters through one point give one boundary. A cut at an open curve's own
/// end cuts nothing off and is dropped. A point target, or an index out of
/// range, has no cuts.
pub fn entity_cuts(curves: &[CutCurve], target: usize) -> Vec<Cut> {
    let Some(entity) = curves.get(target) else {
        return vec![];
    };
    if matches!(entity, CutCurve::Point { .. }) {
        return vec![];
    }
    let target_pieces = carriers(entity);
    let mut raw: Vec<Cut> = Vec::new();
    for (by, other) in curves.iter().enumerate() {
        if by == target {
            continue;
        }
        let other_pieces = carriers(other);
        for (ti, tc) in target_pieces.iter().enumerate() {
            for (oi, oc) in other_pieces.iter().enumerate() {
                for (ta, tb, point) in crossings(tc, oc) {
                    if piece_param(other, oi, tb).is_none() {
                        continue;
                    }
                    if let Some(param) = piece_param(entity, ti, ta) {
                        raw.push(Cut { param, point, by });
                    }
                }
            }
        }
        // A point on the target, or a cutter's end lying on it (a T), cuts even
        // where no crossing formula reports it: an end a hair short of the
        // target crosses nothing, but the area builder merges it onto the line.
        for p in touch_points(other) {
            if let Some((param, point)) = foot_on(entity, p) {
                raw.push(Cut { param, point, by });
            }
        }
    }
    self_cuts(entity, &target_pieces, target, &mut raw);
    finish(entity, raw)
}

/// The carrier curves the intersectors scan: an arc is its circle (the hits
/// are filtered by the sweep afterwards), a fit spline its Bezier pieces, a
/// point nothing.
fn carriers(e: &CutCurve) -> Vec<Curve> {
    match *e {
        CutCurve::Line { p0, p1 } => vec![Curve::Line { p0, p1 }],
        CutCurve::Arc { c, r, .. } | CutCurve::Circle { c, r } => vec![Curve::Circle { c, r }],
        CutCurve::Ellipse { c, a, b, theta } => vec![Curve::Ellipse { c, a, b, theta }],
        CutCurve::Bezier { p0, c1, c2, p3 } => vec![Curve::Bezier { p0, c1, c2, p3 }],
        CutCurve::FitSpline(ref curve) => (0..curve.piece_count())
            .map(|i| {
                let [p0, c1, c2, p3] = curve.piece(i);
                Curve::Bezier { p0, c1, c2, p3 }
            })
            .collect(),
        CutCurve::Point { .. } => vec![],
    }
}

/// Crossings of two carriers as `(param_a, param_b, point)`. The line/circle
/// pairs take the closed forms the area builder uses, everything else the
/// numeric intersector, so both read a near-tangency by the same budget.
fn crossings(a: &Curve, b: &Curve) -> Vec<(f64, f64, Vec2)> {
    match (*a, *b) {
        (Curve::Line { p0, p1 }, Curve::Line { p0: q0, p1: q1 }) => {
            ll(p0, p1, q0, q1).into_iter().collect()
        }
        (Curve::Line { p0, p1 }, Curve::Circle { c, r }) => lc(p0, p1, c[0], c[1], r),
        (Curve::Circle { c, r }, Curve::Line { p0, p1 }) => lc(p0, p1, c[0], c[1], r)
            .into_iter()
            .map(|(t, ang, pt)| (ang, t, pt))
            .collect(),
        (Curve::Circle { c: ca, r: ra }, Curve::Circle { c: cb, r: rb }) => {
            cc(ca[0], ca[1], ra, cb[0], cb[1], rb)
        }
        _ => intersect_curves(a, b)
            .into_iter()
            .map(|h| (h.t_a, h.t_b, h.point))
            .collect(),
    }
}

/// A carrier parameter read as the entity's own parameter, or `None` when the
/// hit is off the entity (outside an arc's sweep, past a segment's end).
fn piece_param(e: &CutCurve, piece: usize, raw: f64) -> Option<f64> {
    match *e {
        CutCurve::Line { p0, p1 } => unit_param(raw, (p1[0] - p0[0]).hypot(p1[1] - p0[1])),
        CutCurve::Bezier { p0, c1, c2, p3 } => unit_param(raw, bezier_scale(&[p0, c1, c2, p3])),
        CutCurve::Circle { .. } | CutCurve::Ellipse { .. } => Some(pymod(raw, TWO_PI)),
        CutCurve::Arc { r, a0, a1, .. } => {
            if !angle_in_arc(raw, r, a0, a1) {
                return None;
            }
            let start = radians(a0);
            let p = norm_arc_param(raw, start);
            within_arc_span(r, a0, a1, p, start).then_some(p)
        }
        CutCurve::FitSpline(ref curve) => {
            let ctrl = curve.piece(piece);
            let t = unit_param(raw, bezier_scale(&ctrl))?;
            let knots = curve.knots();
            Some(knots[piece] + t * (knots[piece + 1] - knots[piece]))
        }
        CutCurve::Point { .. } => None,
    }
}

/// A `[0, 1]` parameter with a world-sized slack at both ends, clamped. The
/// intersectors already bound their segment and Bezier params; this only
/// guards an arm that reports a hit a hair past the end.
fn unit_param(t: f64, length: f64) -> Option<f64> {
    let slack = if length > 0.0 { MERGE / length } else { 0.0 };
    (-slack..=1.0 + slack)
        .contains(&t)
        .then(|| t.clamp(0.0, 1.0))
}

/// The control polygon length, an upper bound of the curve's arc length: what
/// a world slack converts against on a Bezier parameter.
fn bezier_scale(c: &[Vec2; 4]) -> f64 {
    (0..3)
        .map(|i| (c[i + 1][0] - c[i][0]).hypot(c[i + 1][1] - c[i][1]))
        .sum()
}

fn arc_point(c: Vec2, r: f64, rad: f64) -> Vec2 {
    [c[0] + r * rad.cos(), c[1] + r * rad.sin()]
}

/// The open ends of a curve: where it stops, and so where it can cut another
/// curve it touches. An authored point is its own touch point. A closed curve
/// (circle, ellipse, a full-turn arc) has none.
fn touch_points(e: &CutCurve) -> Vec<Vec2> {
    match *e {
        CutCurve::Line { p0, p1 } => vec![p0, p1],
        CutCurve::Arc { c, r, a0, a1 } => {
            if arc_is_full_turn(a0, a1) {
                vec![]
            } else {
                vec![arc_point(c, r, radians(a0)), arc_point(c, r, radians(a1))]
            }
        }
        CutCurve::Bezier { p0, p3, .. } => vec![p0, p3],
        CutCurve::FitSpline(ref curve) => {
            let knots = curve.knots();
            vec![curve.eval(knots[0]), curve.eval(knots[knots.len() - 1])]
        }
        CutCurve::Point { p } => vec![p],
        CutCurve::Circle { .. } | CutCurve::Ellipse { .. } => vec![],
    }
}

/// The point at the target's own parameter `param`.
fn eval(e: &CutCurve, param: f64) -> Vec2 {
    match *e {
        CutCurve::Line { p0, p1 } => [
            p0[0] + param * (p1[0] - p0[0]),
            p0[1] + param * (p1[1] - p0[1]),
        ],
        CutCurve::Arc { c, r, .. } | CutCurve::Circle { c, r } => arc_point(c, r, param),
        CutCurve::Ellipse { c, a, b, theta } => {
            let (sr, cr) = radians(theta).sin_cos();
            ellipse_point_at(c, a, b, cr, sr, param)
        }
        CutCurve::Bezier { p0, c1, c2, p3 } => bezier_point(p0, c1, c2, p3, param),
        CutCurve::FitSpline(ref curve) => curve.eval(param),
        CutCurve::Point { p } => p,
    }
}

/// The foot of `p` on the target, as `(param, foot)`, when `p` lies within
/// `TOL_TOPOLOGY_MERGE` of it: the area builder's vertex merge, the distance at
/// which a point and the curve are one vertex.
fn foot_on(e: &CutCurve, p: Vec2) -> Option<(f64, Vec2)> {
    let near = |foot: Vec2| (foot[0] - p[0]).hypot(foot[1] - p[1]) <= MERGE;
    match *e {
        CutCurve::Line { p0, p1 } => {
            let d = [p1[0] - p0[0], p1[1] - p0[1]];
            let len2 = d[0] * d[0] + d[1] * d[1];
            let t = if len2 > 0.0 {
                (((p[0] - p0[0]) * d[0] + (p[1] - p0[1]) * d[1]) / len2).clamp(0.0, 1.0)
            } else {
                0.0
            };
            let foot = eval(e, t);
            near(foot).then_some((t, foot))
        }
        CutCurve::Circle { c, r } | CutCurve::Arc { c, r, .. } => {
            let raw = (p[1] - c[1]).atan2(p[0] - c[0]);
            let foot = arc_point(c, r, raw);
            if !near(foot) {
                return None;
            }
            let param = piece_param(e, 0, raw)?;
            Some((param, foot))
        }
        CutCurve::Ellipse { c, a, b, theta } => {
            let ellipse = Curve::Ellipse { c, a, b, theta };
            let (hit, _) = closest_hit(&ellipse, &Curve::Line { p0: p, p1: p })?;
            let param = pymod(hit.t_a, TWO_PI);
            let foot = eval(e, param);
            near(foot).then_some((param, foot))
        }
        CutCurve::Bezier { p0, c1, c2, p3 } => {
            let t = bezier_closest_t(&[p0, c1, c2, p3], p);
            let foot = bezier_point(p0, c1, c2, p3, t);
            near(foot).then_some((t, foot))
        }
        CutCurve::FitSpline(ref curve) => {
            let closest = curve.closest(p);
            (closest.distance <= MERGE).then_some((closest.u, closest.point))
        }
        CutCurve::Point { .. } => None,
    }
}

/// A spline's crossings with itself: a figure-eight's lobes are pieces too.
/// A fit spline is read as the area builder reads it: each piece against
/// itself and every piece pair, the shared joint of two adjacent pieces
/// excluded by world distance (it is where the chain continues, not a
/// crossing).
fn self_cuts(e: &CutCurve, pieces: &[Curve], target: usize, raw: &mut Vec<Cut>) {
    let crossing_of = |c: &Curve| match *c {
        Curve::Bezier { p0, c1, c2, p3 } => bezier_self_crossing(&[p0, c1, c2, p3]),
        _ => None,
    };
    match e {
        CutCurve::Bezier { .. } => {
            if let Some(x) = pieces.first().and_then(crossing_of) {
                for param in [x.t_lo, x.t_hi] {
                    raw.push(Cut {
                        param,
                        point: x.point,
                        by: target,
                    });
                }
            }
        }
        CutCurve::FitSpline(_) => {
            for (i, piece) in pieces.iter().enumerate() {
                if let Some(x) = crossing_of(piece) {
                    for t in [x.t_lo, x.t_hi] {
                        if let Some(param) = piece_param(e, i, t) {
                            raw.push(Cut {
                                param,
                                point: x.point,
                                by: target,
                            });
                        }
                    }
                }
                let joint = match *piece {
                    Curve::Bezier { p3, .. } => p3,
                    _ => continue,
                };
                for (k, other) in pieces.iter().enumerate().skip(i + 1) {
                    for (ta, tb, point) in crossings(piece, other) {
                        let at_joint = (point[0] - joint[0]).hypot(point[1] - joint[1]) <= MERGE;
                        if k == i + 1 && at_joint {
                            continue;
                        }
                        for param in [piece_param(e, i, ta), piece_param(e, k, tb)]
                            .into_iter()
                            .flatten()
                        {
                            raw.push(Cut {
                                param,
                                point,
                                by: target,
                            });
                        }
                    }
                }
            }
        }
        _ => {}
    }
}

/// True when two cuts are one boundary: the points merge AND the curve
/// between them stays inside the merge, so the two parameters of a
/// self-crossing (one point, a whole lobe apart) stay two cuts.
fn same_cut(e: &CutCurve, a: &Cut, b: &Cut, mid_param: f64) -> bool {
    let close = |p: Vec2, q: Vec2| (p[0] - q[0]).hypot(p[1] - q[1]) <= MERGE;
    close(a.point, b.point) && close(a.point, eval(e, mid_param))
}

/// Drop own-end cuts, sort along the target, and merge coincident cuts.
fn finish(e: &CutCurve, raw: Vec<Cut>) -> Vec<Cut> {
    let ends = match e {
        CutCurve::Circle { .. } | CutCurve::Ellipse { .. } => vec![],
        _ => touch_points(e),
    };
    let mut cuts: Vec<Cut> = raw
        .into_iter()
        .filter(|cut| {
            !ends
                .iter()
                .any(|end| (end[0] - cut.point[0]).hypot(end[1] - cut.point[1]) <= MERGE)
        })
        .collect();
    cuts.sort_by(|a, b| a.param.total_cmp(&b.param).then(a.by.cmp(&b.by)));
    let mut out: Vec<Cut> = Vec::with_capacity(cuts.len());
    for cut in cuts {
        match out.last_mut() {
            Some(last) if same_cut(e, last, &cut, 0.5 * (last.param + cut.param)) => {
                last.by = last.by.min(cut.by);
            }
            _ => out.push(cut),
        }
    }
    // A closed curve's seam is not a boundary: a cut a hair either side of
    // angle 0 is one cut, sorted to both ends of the list.
    if matches!(e, CutCurve::Circle { .. } | CutCurve::Ellipse { .. }) && out.len() > 1 {
        let (first, last) = (out[0], out[out.len() - 1]);
        let mid = pymod(0.5 * (first.param + TWO_PI + last.param), TWO_PI);
        if same_cut(e, &first, &last, mid) {
            out[0].by = first.by.min(last.by);
            out.pop();
        }
    }
    out
}

/// Which open end of a curve an extension grows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum End {
    Start,
    End,
}

/// Where a curve's own continuation first meets another curve.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ExtendHit {
    pub point: Vec2,
    pub by: usize,
    /// The target's native parameter at the hit, in the same units as
    /// `Cut::param` and unwrapped beyond the end it grew from (a line's t runs
    /// past 1 or below 0; an arc's radians run continuous from its start).
    pub param: f64,
}

/// The first boundary on `curves[target]`'s continuation from `end`: the line
/// ray beyond the end, or the rest of an arc's carrier circle in its sweep
/// direction. Every other curve is a boundary, with the same cutter-span rule
/// as `entity_cuts`; a contact at the end itself is the joint, not a target.
///
/// Only a line and an arc continue by themselves. A circle and an ellipse
/// have no ends, and a spline's polynomial extrapolation is not the curve a
/// user drew, so those have no extension.
pub fn extension_hit(curves: &[CutCurve], target: usize, end: End) -> Option<ExtendHit> {
    match *curves.get(target)? {
        CutCurve::Line { p0, p1 } => line_extension_hit(curves, target, p0, p1, end),
        CutCurve::Arc { c, r, a0, a1 } => arc_extension_hit(curves, target, c, r, a0, a1, end),
        _ => None,
    }
}

/// The outward point and direction of a line end.
fn outward(p0: Vec2, p1: Vec2, end: End) -> Option<(Vec2, Vec2, f64)> {
    let len = (p1[0] - p0[0]).hypot(p1[1] - p0[1]);
    if !len.is_finite() || len <= 0.0 {
        return None;
    }
    let (origin, inward) = match end {
        End::End => (p1, p0),
        End::Start => (p0, p1),
    };
    let dir = [(origin[0] - inward[0]) / len, (origin[1] - inward[1]) / len];
    Some((origin, dir, len))
}

fn line_extension_hit(
    curves: &[CutCurve],
    target: usize,
    p0: Vec2,
    p1: Vec2,
    end: End,
) -> Option<ExtendHit> {
    let (origin, dir, len) = outward(p0, p1, end)?;
    // Finite on purpose: `intersect_curves` and the closed forms stay on
    // bounded geometry, and twice the sketch's diagonal reaches every curve in
    // it from any end.
    let reach = 2.0 * bounds_diagonal(curves) + len;
    let far = [origin[0] + dir[0] * reach, origin[1] + dir[1] * reach];
    // Read the target as the outward ray so the cut query's own cutter spans,
    // point touches and near-tangent budget apply unchanged. A cut at the ray's
    // start is the end itself and is dropped by `finish`.
    let mut probe: Vec<CutCurve> = curves.to_vec();
    probe[target] = CutCurve::Line {
        p0: origin,
        p1: far,
    };
    let cut = entity_cuts(&probe, target)
        .into_iter()
        .filter(|cut| cut.param * reach > MERGE)
        .min_by(|a, b| a.param.total_cmp(&b.param))?;
    let param = match end {
        End::End => 1.0 + cut.param * reach / len,
        End::Start => -cut.param * reach / len,
    };
    Some(ExtendHit {
        point: cut.point,
        by: cut.by,
        param,
    })
}

/// The angular slack of a boundary on an arc: the world merge read as a chord
/// angle, floored at the parameter epsilon.
fn arc_slack(r: f64) -> f64 {
    (MERGE / r.max(EPS)).max(EPS)
}

fn arc_extension_hit(
    curves: &[CutCurve],
    target: usize,
    c: Vec2,
    r: f64,
    a0_deg: f64,
    a1_deg: f64,
    end: End,
) -> Option<ExtendHit> {
    if !r.is_finite() || r <= 0.0 || arc_is_full_turn(a0_deg, a1_deg) {
        return None;
    }
    let a0 = radians(a0_deg);
    let sweep = norm_arc_param(radians(a1_deg), a0) - a0;
    if !sweep.is_finite() || sweep <= 0.0 {
        return None;
    }
    let slack = arc_slack(r);
    let carrier = Curve::Circle { c, r };
    let mut best: Option<(f64, ExtendHit)> = None;
    let mut consider = |raw: f64, by: usize| {
        let (beyond, param) = match end {
            // The gap runs CCW from the end round to the arc's own start; the
            // start is the sweep's other end, never crossed.
            End::End => {
                let delta = pymod(raw - a0, TWO_PI);
                if delta <= sweep + slack || delta >= TWO_PI - slack {
                    return;
                }
                (delta - sweep, a0 + delta)
            }
            End::Start => {
                let back = pymod(a0 - raw, TWO_PI);
                if back <= slack || back >= TWO_PI - sweep - slack {
                    return;
                }
                (back, a0 - back)
            }
        };
        if best.is_none_or(|(nearest, _)| beyond < nearest) {
            best = Some((
                beyond,
                ExtendHit {
                    point: arc_point(c, r, raw),
                    by,
                    param,
                },
            ));
        }
    };
    for (by, other) in curves.iter().enumerate() {
        if by == target {
            continue;
        }
        for (oi, carrier_of_other) in carriers(other).iter().enumerate() {
            for (angle, tb, _) in crossings(&carrier, carrier_of_other) {
                if piece_param(other, oi, tb).is_none() {
                    continue;
                }
                consider(angle, by);
            }
        }
        for p in touch_points(other) {
            let raw = (p[1] - c[1]).atan2(p[0] - c[0]);
            let foot = arc_point(c, r, raw);
            if (foot[0] - p[0]).hypot(foot[1] - p[1]) <= MERGE {
                consider(raw, by);
            }
        }
    }
    best.map(|(_, hit)| hit)
}

/// The extreme points of one curve, for the sketch-wide reach bound. A conic's
/// four axis corners bound it; a spline's control points bound its curve.
fn extent_points(e: &CutCurve) -> Vec<Vec2> {
    match *e {
        CutCurve::Line { p0, p1 } => vec![p0, p1],
        CutCurve::Arc { c, r, .. } | CutCurve::Circle { c, r } => vec![
            [c[0] - r, c[1] - r],
            [c[0] - r, c[1] + r],
            [c[0] + r, c[1] - r],
            [c[0] + r, c[1] + r],
        ],
        CutCurve::Ellipse { c, a, b, .. } => {
            let m = a.abs().max(b.abs());
            vec![
                [c[0] - m, c[1] - m],
                [c[0] - m, c[1] + m],
                [c[0] + m, c[1] - m],
                [c[0] + m, c[1] + m],
            ]
        }
        CutCurve::Bezier { p0, c1, c2, p3 } => vec![p0, c1, c2, p3],
        CutCurve::FitSpline(ref curve) => {
            let mut out: Vec<Vec2> = (0..curve.piece_count())
                .flat_map(|i| {
                    let [p0, c1, c2, p3] = curve.piece(i);
                    [p0, c1, c2, p3]
                })
                .collect();
            let knots = curve.knots();
            out.push(curve.eval(knots[0]));
            out.push(curve.eval(knots[knots.len() - 1]));
            out
        }
        CutCurve::Point { p } => vec![p],
    }
}

/// The sketch bounding box's diagonal, zero when there is nothing to bound.
fn bounds_diagonal(curves: &[CutCurve]) -> f64 {
    let mut lo = [f64::INFINITY; 2];
    let mut hi = [f64::NEG_INFINITY; 2];
    for e in curves {
        for p in extent_points(e) {
            if !p[0].is_finite() || !p[1].is_finite() {
                continue;
            }
            lo[0] = lo[0].min(p[0]);
            lo[1] = lo[1].min(p[1]);
            hi[0] = hi[0].max(p[0]);
            hi[1] = hi[1].max(p[1]);
        }
    }
    if !(lo[0].is_finite() && hi[0].is_finite()) {
        return 0.0;
    }
    (hi[0] - lo[0]).hypot(hi[1] - lo[1])
}

#[cfg(test)]
mod tests;
