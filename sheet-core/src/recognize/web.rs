//! Step 10: clearance. Two flat curves that touch or cross refuse outright; the
//! smallest distance through material is the minimum web. Lines and arcs use
//! closed forms; only a fitted spline is sampled.

use crate::model::{arc_turn, spline_points, FlatCurve, FlatLoop, FlatPattern, P2};
use crate::refusal::*;
use std::f64::consts::TAU;

/// The thinnest web of a flat and the source edges on its two sides.
#[derive(Clone, Debug, PartialEq)]
pub struct Web {
    pub width: f64,
    pub edges: Vec<u32>,
}

/// Two points of a boundary count as close along it when the way round is at
/// most this many times the straight line. A rounded square corner is 1.11, a
/// half circle 1.57; the way round a neck or a long tab is far more.
const SHORT_WAY_ROUND: f64 = 2.0;
/// How fast the material between two such points may widen, per unit of depth,
/// and still be a web: a thin tab stays thin, a rounded corner opens at once.
const MAX_OPENING: f64 = 0.5;
/// Interior points tested along a web line. An opening that slips between two
/// of them has a narrower web on either side, which counts by itself.
const WEB_SAMPLES: usize = 16;

fn minus(a: P2, b: P2) -> P2 {
    [a[0] - b[0], a[1] - b[1]]
}

/// `a` moved by `s` times `v`.
fn along(a: P2, v: P2, s: f64) -> P2 {
    [a[0] + v[0] * s, a[1] + v[1] * s]
}

fn dot2(a: P2, b: P2) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}

fn cross2(a: P2, b: P2) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}

fn dist(a: P2, b: P2) -> f64 {
    let d = minus(a, b);
    (d[0] * d[0] + d[1] * d[1]).sqrt()
}

fn gap(pair: &(P2, P2)) -> f64 {
    dist(pair.0, pair.1)
}

/// The point of segment `ab` nearest to `p`.
fn on_seg(a: P2, b: P2, p: P2) -> P2 {
    let ab = minus(b, a);
    let d = dot2(ab, ab);
    let t = if d > 0.0 {
        (dot2(minus(p, a), ab) / d).clamp(0.0, 1.0)
    } else {
        0.0
    };
    along(a, ab, t)
}

/// A flat arc as its centre, radius, start angle and signed turn.
#[derive(Clone, Copy)]
struct Arc {
    c: P2,
    r: f64,
    start: f64,
    turn: f64,
}

impl Arc {
    fn at(&self, angle: f64) -> P2 {
        along(self.c, [angle.cos(), angle.sin()], self.r)
    }

    fn ends(&self) -> [P2; 2] {
        [self.at(self.start), self.at(self.start + self.turn)]
    }

    /// The angle from the arc's start to the ray through `p`, the way the arc
    /// turns, or None when the ray misses the arc.
    fn turned_to(&self, p: P2) -> Option<f64> {
        let d = minus(p, self.c);
        let angle = (d[1].atan2(d[0]) - self.start) * self.turn.signum();
        let turned = angle.rem_euclid(TAU);
        let span = self.turn.abs();
        if turned <= span {
            Some(turned)
        } else if turned >= TAU - 1e-9 {
            Some(0.0)
        } else if turned <= span + 1e-9 {
            Some(span)
        } else {
            None
        }
    }

    /// The point of the arc nearest to `p`.
    fn nearest(&self, p: P2) -> P2 {
        let d = dist(p, self.c);
        if d > 0.0 && self.turned_to(p).is_some() {
            return along(self.c, minus(p, self.c), self.r / d);
        }
        let [s, e] = self.ends();
        if dist(p, s) <= dist(p, e) {
            s
        } else {
            e
        }
    }
}

fn arc_of(curve: &FlatCurve) -> Option<Arc> {
    match curve {
        FlatCurve::Arc {
            centre,
            radius,
            start_angle,
            end_angle,
            ccw,
            ..
        } => Some(Arc {
            c: *centre,
            r: radius.abs(),
            start: *start_angle,
            turn: arc_turn(*start_angle, *end_angle, *ccw),
        }),
        _ => None,
    }
}

fn seg_seg(a: P2, b: P2, c: P2, d: P2) -> Vec<(P2, P2)> {
    let side = |p: P2, q: P2, r: P2| cross2(minus(q, p), minus(r, p));
    let (d1, d2) = (side(a, b, c), side(a, b, d));
    let (d3, d4) = (side(c, d, a), side(c, d, b));
    if d1 * d2 < 0.0 && d3 * d4 < 0.0 {
        let x = along(a, minus(b, a), d3 / (d3 - d4));
        return vec![(x, x)];
    }
    vec![
        (on_seg(a, b, c), c),
        (on_seg(a, b, d), d),
        (a, on_seg(c, d, a)),
        (b, on_seg(c, d, b)),
    ]
}

fn seg_arc(a: P2, b: P2, arc: Arc) -> Vec<(P2, P2)> {
    // The foot of the centre on the segment and the segment endpoints cover the
    // closest approach of a segment and a circular arc.
    [a, b, on_seg(a, b, arc.c)]
        .into_iter()
        .map(|p| (p, arc.nearest(p)))
        .chain(arc.ends().into_iter().map(|p| (on_seg(a, b, p), p)))
        .collect()
}

fn arc_arc(a: Arc, b: Arc) -> Vec<(P2, P2)> {
    let mut on_a = a.ends().to_vec();
    let mut on_b = b.ends().to_vec();
    let d = dist(a.c, b.c);
    if d > 1e-15 {
        // The closest points of two circles lie on the centre line.
        let u = minus(b.c, a.c);
        for sign in [1.0, -1.0] {
            let p = along(a.c, u, sign * a.r / d);
            if a.turned_to(p).is_some() {
                on_a.push(p);
            }
            let q = along(b.c, u, sign * b.r / d);
            if b.turned_to(q).is_some() {
                on_b.push(q);
            }
        }
    }
    on_a.into_iter()
        .map(|p| (p, b.nearest(p)))
        .chain(on_b.into_iter().map(|q| (a.nearest(q), q)))
        .collect()
}

fn polyline(c: &FlatCurve, n: usize) -> Vec<P2> {
    match c {
        FlatCurve::Line { a, b, .. } => vec![*a, *b],
        FlatCurve::Arc { .. } => {
            let arc = arc_of(c).expect("an arc");
            (0..=n)
                .map(|i| arc.at(arc.start + arc.turn * i as f64 / n as f64))
                .collect()
        }
        FlatCurve::Spline { poles, .. } => spline_points(poles),
    }
}

fn sampled(a: &FlatCurve, b: &FlatCurve) -> Vec<(P2, P2)> {
    let pa = polyline(a, 32);
    let pb = polyline(b, 32);
    let mut best: Option<(P2, P2)> = None;
    for s in pa.windows(2) {
        for t in pb.windows(2) {
            for pair in seg_seg(s[0], s[1], t[0], t[1]) {
                if best.as_ref().is_none_or(|b| gap(&pair) < gap(b)) {
                    best = Some(pair);
                }
            }
        }
    }
    best.into_iter().collect()
}

/// The point pairs where two curves can come closest, one on each. The nearest
/// of them is the distance; a farther one is still a place where they face each
/// other. A sampled curve yields its nearest pair only.
fn near_pairs(a: &FlatCurve, b: &FlatCurve) -> Vec<(P2, P2)> {
    match (a, b) {
        (FlatCurve::Line { a: a0, b: a1, .. }, FlatCurve::Line { a: b0, b: b1, .. }) => {
            seg_seg(*a0, *a1, *b0, *b1)
        }
        (FlatCurve::Line { a: a0, b: a1, .. }, FlatCurve::Arc { .. }) => {
            seg_arc(*a0, *a1, arc_of(b).expect("an arc"))
        }
        (FlatCurve::Arc { .. }, FlatCurve::Line { .. }) => {
            near_pairs(b, a).into_iter().map(|(q, p)| (p, q)).collect()
        }
        (FlatCurve::Arc { .. }, FlatCurve::Arc { .. }) => {
            arc_arc(arc_of(a).expect("an arc"), arc_of(b).expect("an arc"))
        }
        _ => sampled(a, b),
    }
}

fn curve_distance(a: &FlatCurve, b: &FlatCurve) -> f64 {
    near_pairs(a, b)
        .iter()
        .map(gap)
        .fold(f64::INFINITY, f64::min)
}

/// How far along the curve `p` lies, and the curve's direction there.
fn place_on(curve: &FlatCurve, p: P2) -> (f64, P2) {
    if let Some(arc) = arc_of(curve) {
        let turned = arc.turned_to(p).unwrap_or(0.0);
        let angle = arc.start + turned * arc.turn.signum();
        let sign = arc.turn.signum();
        return (arc.r * turned, [-angle.sin() * sign, angle.cos() * sign]);
    }
    let points = polyline(curve, 1);
    let mut before = 0.0;
    let mut best = (f64::INFINITY, 0.0, [0.0, 0.0]);
    for s in points.windows(2) {
        let length = dist(s[0], s[1]);
        let q = on_seg(s[0], s[1], p);
        if length > 0.0 && dist(p, q) < best.0 {
            let direction = along([0.0, 0.0], minus(s[1], s[0]), 1.0 / length);
            best = (dist(p, q), before + dist(s[0], q), direction);
        }
        before += length;
    }
    (best.1, best.2)
}

/// Even-odd test against the exact outline: the chord polygon, corrected by the
/// circular segment between every arc and its chord.
fn in_material(edges: &[Edge<'_>], p: P2) -> bool {
    let mut inside = false;
    for edge in edges {
        for s in polyline(edge.curve, 1).windows(2) {
            let up = s[1][1] > p[1];
            if (s[0][1] > p[1]) != up {
                let side = cross2(minus(s[1], s[0]), minus(p, s[0]));
                inside ^= (side > 0.0) == up;
            }
        }
        if let Some(arc) = arc_of(edge.curve) {
            let [s, e] = arc.ends();
            let whole = arc.turn.abs() >= TAU - 1e-9;
            let beyond_chord = cross2(minus(e, s), minus(p, s)) * arc.turn < 0.0;
            inside ^= dist(p, arc.c) < arc.r && (whole || beyond_chord);
        }
    }
    inside
}

/// One curve of the outline: its loop, how far along that loop it starts, and
/// the loop's whole length.
struct Edge<'a> {
    curve: &'a FlatCurve,
    lp: usize,
    from: f64,
    loop_length: f64,
}

fn edges_of<'a>(outer: &'a [FlatCurve], holes: &'a [FlatLoop]) -> Vec<Edge<'a>> {
    let mut out = Vec::new();
    for (lp, curves) in std::iter::once(outer)
        .chain(holes.iter().map(Vec::as_slice))
        .enumerate()
    {
        let loop_length = curves.iter().map(FlatCurve::length).sum();
        let mut from = 0.0;
        for curve in curves {
            out.push(Edge {
                curve,
                lp,
                from,
                loop_length,
            });
            from += curve.length();
        }
    }
    out
}

/// For two points close along one loop, the directions that lead away from the
/// boundary between them. `a` comes before `b` in the loop.
fn away_from_between(a: &Edge<'_>, p: P2, b: &Edge<'_>, q: P2) -> Option<(P2, P2)> {
    if a.lp != b.lp {
        return None;
    }
    let (at_p, along_a) = place_on(a.curve, p);
    let (at_q, along_b) = place_on(b.curve, q);
    let ahead = b.from + at_q - a.from - at_p;
    let behind = a.loop_length - ahead;
    if ahead.min(behind) > SHORT_WAY_ROUND * dist(p, q) {
        return None;
    }
    let back = |v: P2| [-v[0], -v[1]];
    Some(if ahead <= behind {
        (back(along_a), along_b)
    } else {
        (along_a, back(along_b))
    })
}

/// True when the line from `p` to `q` is a web: it runs through material all the
/// way and does not just cut a corner.
fn is_web(edges: &[Edge<'_>], a: &Edge<'_>, p: P2, b: &Edge<'_>, q: P2) -> bool {
    let width = dist(p, q);
    let (mut from, mut to) = (p, q);
    if let Some((away_p, away_q)) = away_from_between(a, p, b, q) {
        if dot2(minus(away_q, away_p), minus(q, p)) > MAX_OPENING * width {
            return false;
        }
        // At the tip of a tab or the floor of a slot the line runs on the
        // border. A step away from there tells the material from the air.
        from = along(p, away_p, 1e-3 * width);
        to = along(q, away_q, 1e-3 * width);
    }
    (1..WEB_SAMPLES).all(|i| {
        let t = i as f64 / WEB_SAMPLES as f64;
        in_material(edges, along(from, minus(to, from), t))
    })
}

fn shares_endpoint(a: &FlatCurve, b: &FlatCurve, tol: f64) -> bool {
    let near =
        |p: [f64; 2], q: [f64; 2]| ((p[0] - q[0]).powi(2) + (p[1] - q[1]).powi(2)).sqrt() <= tol;
    near(a.start(), b.start())
        || near(a.start(), b.end())
        || near(a.end(), b.start())
        || near(a.end(), b.end())
}

/// The thinnest web: the smallest distance through material between two curves
/// that do not share an endpoint. A slot, a notch or a rounded corner is none.
pub fn min_web(outer: &[FlatCurve], holes: &[FlatLoop], tol: f64) -> Option<Web> {
    let edges = edges_of(outer, holes);
    let tol = tol.max(1e-9);
    let mut best: Option<Web> = None;
    for (i, a) in edges.iter().enumerate() {
        for b in &edges[i + 1..] {
            if shares_endpoint(a.curve, b.curve, tol * 10.0) {
                continue;
            }
            for pair in near_pairs(a.curve, b.curve) {
                let width = gap(&pair);
                if best.as_ref().is_none_or(|w| width < w.width)
                    && is_web(&edges, a, pair.0, b, pair.1)
                {
                    best = Some(Web {
                        width,
                        edges: [a, b]
                            .iter()
                            .filter_map(|e| e.curve.source_edge())
                            .collect(),
                    });
                }
            }
        }
    }
    best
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
