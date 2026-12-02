//! Step 10: clearance. The distance between non-adjacent flat curves is the
//! minimum web; an intersection refuses outright. Lines and arcs use closed
//! forms; only a fitted spline is sampled.

use crate::model::{FlatCurve, FlatLoop, FlatPattern};
use crate::refusal::*;

fn point_seg(a: [f64; 2], b: [f64; 2], p: [f64; 2]) -> f64 {
    let ab = [b[0] - a[0], b[1] - a[1]];
    let ap = [p[0] - a[0], p[1] - a[1]];
    let d = ab[0] * ab[0] + ab[1] * ab[1];
    let t = if d > 0.0 {
        ((ap[0] * ab[0] + ap[1] * ab[1]) / d).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let q = [a[0] + ab[0] * t, a[1] + ab[1] * t];
    ((p[0] - q[0]).powi(2) + (p[1] - q[1]).powi(2)).sqrt()
}

fn seg_seg(a: [f64; 2], b: [f64; 2], c: [f64; 2], d: [f64; 2]) -> f64 {
    let o = |p: [f64; 2], q: [f64; 2], r: [f64; 2]| {
        (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
    };
    let d1 = o(a, b, c);
    let d2 = o(a, b, d);
    let d3 = o(c, d, a);
    let d4 = o(c, d, b);
    if ((d1 > 0.0 && d2 < 0.0) || (d1 < 0.0 && d2 > 0.0))
        && ((d3 > 0.0 && d4 < 0.0) || (d3 < 0.0 && d4 > 0.0))
    {
        return 0.0;
    }
    point_seg(a, b, c)
        .min(point_seg(a, b, d))
        .min(point_seg(c, d, a))
        .min(point_seg(c, d, b))
}

fn norm_angle(a: f64) -> f64 {
    let mut x = a % std::f64::consts::TAU;
    if x < 0.0 {
        x += std::f64::consts::TAU;
    }
    x
}

fn angle_in(angle: f64, start: f64, end: f64, ccw: bool) -> bool {
    let a = norm_angle(angle);
    let s = norm_angle(start);
    let e = norm_angle(end);
    let tol = 1e-9;
    if ccw {
        let span = norm_angle(e - s);
        norm_angle(a - s) <= span + tol
    } else {
        let span = norm_angle(s - e);
        norm_angle(s - a) <= span + tol
    }
}

fn arc_radius(r: f64) -> f64 {
    r.abs()
}

fn point_arc(c: [f64; 2], r: f64, start: f64, end: f64, ccw: bool, p: [f64; 2]) -> f64 {
    let d = ((p[0] - c[0]).powi(2) + (p[1] - c[1]).powi(2)).sqrt();
    let a = (p[1] - c[1]).atan2(p[0] - c[0]);
    if angle_in(a, start, end, ccw) {
        (d - arc_radius(r)).abs()
    } else {
        let s = [c[0] + r * start.cos(), c[1] + r * start.sin()];
        let e = [c[0] + r * end.cos(), c[1] + r * end.sin()];
        let ds = ((p[0] - s[0]).powi(2) + (p[1] - s[1]).powi(2)).sqrt();
        let de = ((p[0] - e[0]).powi(2) + (p[1] - e[1]).powi(2)).sqrt();
        ds.min(de)
    }
}

fn seg_arc(a: [f64; 2], b: [f64; 2], c: [f64; 2], r: f64, start: f64, end: f64, ccw: bool) -> f64 {
    // The foot of the centre on the segment and the segment endpoints cover the
    // closest approach of a segment and a circular arc.
    let ab = [b[0] - a[0], b[1] - a[1]];
    let denom = ab[0] * ab[0] + ab[1] * ab[1];
    let mut best = point_arc(c, r, start, end, ccw, a).min(point_arc(c, r, start, end, ccw, b));
    if denom > 0.0 {
        let t = (((c[0] - a[0]) * ab[0] + (c[1] - a[1]) * ab[1]) / denom).clamp(0.0, 1.0);
        let q = [a[0] + ab[0] * t, a[1] + ab[1] * t];
        let aq = (q[1] - c[1]).atan2(q[0] - c[0]);
        best = best.min(point_arc(c, r, start, end, ccw, q));
        let _ = aq;
    }
    best
}

#[allow(clippy::too_many_arguments)]
fn arc_arc(
    c1: [f64; 2],
    r1: f64,
    s1: f64,
    e1: f64,
    ccw1: bool,
    c2: [f64; 2],
    r2: f64,
    s2: f64,
    e2: f64,
    ccw2: bool,
) -> f64 {
    let d = ((c2[0] - c1[0]).powi(2) + (c2[1] - c1[1]).powi(2)).sqrt();
    let mut best = f64::INFINITY;
    let ends1 = [
        [c1[0] + r1 * s1.cos(), c1[1] + r1 * s1.sin()],
        [c1[0] + r1 * e1.cos(), c1[1] + r1 * e1.sin()],
    ];
    let ends2 = [
        [c2[0] + r2 * s2.cos(), c2[1] + r2 * s2.sin()],
        [c2[0] + r2 * e2.cos(), c2[1] + r2 * e2.sin()],
    ];
    for p in ends1 {
        best = best.min(point_arc(c2, r2, s2, e2, ccw2, p));
    }
    for p in ends2 {
        best = best.min(point_arc(c1, r1, s1, e1, ccw1, p));
    }
    if d > 1e-15 {
        // The closest points of two circles lie on the centre line.
        let u = [(c2[0] - c1[0]) / d, (c2[1] - c1[1]) / d];
        for (r, c, sg) in [(r1, c1, 1.0), (r1, c1, -1.0)] {
            let p = [c[0] + u[0] * r * sg, c[1] + u[1] * r * sg];
            let a = (p[1] - c[1]).atan2(p[0] - c[0]);
            if angle_in(a, s1, e1, ccw1) {
                best = best.min(point_arc(c2, r2, s2, e2, ccw2, p));
            }
        }
        for sg in [1.0, -1.0] {
            let p = [c2[0] - u[0] * r2 * sg, c2[1] - u[1] * r2 * sg];
            let a = (p[1] - c2[1]).atan2(p[0] - c2[0]);
            if angle_in(a, s2, e2, ccw2) {
                best = best.min(point_arc(c1, r1, s1, e1, ccw1, p));
            }
        }
    }
    best
}

fn polyline(c: &FlatCurve, n: usize) -> Vec<[f64; 2]> {
    match c {
        FlatCurve::Line { a, b, .. } => vec![*a, *b],
        FlatCurve::Arc {
            centre,
            radius,
            start_angle,
            end_angle,
            ccw,
            ..
        } => {
            let mut span = *end_angle - *start_angle;
            if *ccw && span < 0.0 {
                span += std::f64::consts::TAU;
            }
            if !*ccw && span > 0.0 {
                span -= std::f64::consts::TAU;
            }
            (0..=n)
                .map(|i| {
                    let t = *start_angle + span * i as f64 / n as f64;
                    [centre[0] + radius * t.cos(), centre[1] + radius * t.sin()]
                })
                .collect()
        }
        FlatCurve::Spline { poles, .. } => poles.iter().step_by(3).copied().collect(),
    }
}

fn sampled(a: &FlatCurve, b: &FlatCurve) -> f64 {
    let pa = polyline(a, 32);
    let pb = polyline(b, 32);
    let mut best = f64::INFINITY;
    for i in 0..pa.len() - 1 {
        for j in 0..pb.len() - 1 {
            best = best.min(seg_seg(pa[i], pa[i + 1], pb[j], pb[j + 1]));
        }
    }
    best
}

fn curve_distance(a: &FlatCurve, b: &FlatCurve) -> f64 {
    match (a, b) {
        (FlatCurve::Line { a: a0, b: a1, .. }, FlatCurve::Line { a: b0, b: b1, .. }) => {
            seg_seg(*a0, *a1, *b0, *b1)
        }
        (
            FlatCurve::Line { a: a0, b: a1, .. },
            FlatCurve::Arc {
                centre,
                radius,
                start_angle,
                end_angle,
                ccw,
                ..
            },
        ) => seg_arc(
            *a0,
            *a1,
            *centre,
            arc_radius(*radius),
            *start_angle,
            *end_angle,
            *ccw,
        ),
        (
            FlatCurve::Arc {
                centre,
                radius,
                start_angle,
                end_angle,
                ccw,
                ..
            },
            FlatCurve::Line { a: a0, b: a1, .. },
        ) => seg_arc(
            *a0,
            *a1,
            *centre,
            arc_radius(*radius),
            *start_angle,
            *end_angle,
            *ccw,
        ),
        (
            FlatCurve::Arc {
                centre: c1,
                radius: r1,
                start_angle: s1,
                end_angle: e1,
                ccw: ccw1,
                ..
            },
            FlatCurve::Arc {
                centre: c2,
                radius: r2,
                start_angle: s2,
                end_angle: e2,
                ccw: ccw2,
                ..
            },
        ) => arc_arc(
            *c1,
            arc_radius(*r1),
            *s1,
            *e1,
            *ccw1,
            *c2,
            arc_radius(*r2),
            *s2,
            *e2,
            *ccw2,
        ),
        _ => sampled(a, b),
    }
}

fn shares_endpoint(a: &FlatCurve, b: &FlatCurve, tol: f64) -> bool {
    let near =
        |p: [f64; 2], q: [f64; 2]| ((p[0] - q[0]).powi(2) + (p[1] - q[1]).powi(2)).sqrt() <= tol;
    near(a.start(), b.start())
        || near(a.start(), b.end())
        || near(a.end(), b.start())
        || near(a.end(), b.end())
}

/// The minimum clearance between curves that do not share an endpoint.
pub fn min_web(outer: &[FlatCurve], holes: &[FlatLoop], tol: f64) -> f64 {
    let mut all: Vec<&FlatCurve> = outer.iter().collect();
    for lp in holes {
        all.extend(lp.iter());
    }
    let tol = tol.max(1e-9);
    let mut best = f64::INFINITY;
    for i in 0..all.len() {
        for j in (i + 1)..all.len() {
            if shares_endpoint(all[i], all[j], tol * 10.0) {
                continue;
            }
            best = best.min(curve_distance(all[i], all[j]));
        }
    }
    if best.is_finite() {
        best
    } else {
        f64::INFINITY
    }
}

/// Refuse a flat whose non-adjacent curves touch or cross. The refusal names
/// the two source edges and the measured web, so the corner that overlaps is
/// identifiable and the relief size has something to meet.
pub fn check_web(rec: &super::Recognition<'_>, flat: &FlatPattern) -> SheetResult<()> {
    let mut all: Vec<&FlatCurve> = flat.outer.iter().collect();
    for lp in &flat.holes {
        all.extend(lp.iter());
    }
    let tol = rec.tol.linear.max(1e-9) * 0.5;
    for i in 0..all.len() {
        for j in (i + 1)..all.len() {
            if shares_endpoint(all[i], all[j], tol * 20.0) {
                continue;
            }
            let distance = curve_distance(all[i], all[j]);
            if distance <= tol {
                let mut refusal = SheetRefusal::new(RefusalCode::FlatOverlap)
                    .with_numbers(distance, rec.thickness);
                for curve in [all[i], all[j]] {
                    if let Some(edge) = curve.source_edge() {
                        refusal = refusal.edge(edge);
                    }
                }
                return Err(refusal);
            }
        }
    }
    Ok(())
}
