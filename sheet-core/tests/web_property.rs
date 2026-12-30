//! Property tests for the minimum-web heuristic: analytic families 1 to 3,
//! spline sampling in family 4 against an independent dense-polygon oracle,
//! scale and orientation invariance, large sheets, a wrong-arc pair and a
//! far-away hole. The oracle never calls anything in `recognize/web.rs`.
//!
//! Measured once during development in a debug build (the gate has no timing
//! assertion): the whole file ran in about 14.7 s single-threaded and 11.5 s
//! parallel; the 120-hole grid test, including the `min_web` call and its
//! validation, took about 0.03 s.

use sheet_core::model::*;
use sheet_core::recognize::web::{min_web, Web};
use std::f64::consts::{PI, SQRT_2, TAU};

#[path = "common/plate.rs"]
#[allow(dead_code)]
mod plate;
use plate::{plate_of, with_hole};

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> f64 {
        let mut x = self.0;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.0 = x;
        (x.wrapping_mul(0x2545_F491_4F6C_DD1D) >> 11) as f64 / (1u64 << 53) as f64
    }

    fn range(&mut self, lo: f64, hi: f64) -> f64 {
        lo + (hi - lo) * self.next()
    }
}

fn rng_for(seed: u64) -> Rng {
    Rng(seed
        .wrapping_mul(0x9E37_79B9_7F4A_7C15)
        .wrapping_add(0xD1B5_4A32_D192_ED03))
}

fn pins() -> Vec<u64> {
    let text = std::fs::read_to_string("tests/fixtures/web_property.seeds").expect("pinned seeds");
    text.lines()
        .filter(|l| !l.trim().is_empty() && !l.trim_start().starts_with('#'))
        .map(|l| l.trim().parse::<u64>().expect("seed"))
        .collect()
}

fn sub(a: P2, b: P2) -> P2 {
    [a[0] - b[0], a[1] - b[1]]
}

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
    let d = sub(a, b);
    d[0].hypot(d[1])
}

fn on_seg(a: P2, b: P2, p: P2) -> P2 {
    let ab = sub(b, a);
    let d = dot2(ab, ab);
    let t = if d > 0.0 {
        (dot2(sub(p, a), ab) / d).clamp(0.0, 1.0)
    } else {
        0.0
    };
    along(a, ab, t)
}

fn sorted_edges(edges: &[u32]) -> Vec<u32> {
    let mut out = edges.to_vec();
    out.sort_unstable();
    out
}

fn sorted_pair(a: u32, b: u32) -> [u32; 2] {
    if a <= b {
        [a, b]
    } else {
        [b, a]
    }
}

fn assert_clear(value: f64, tol: f64, what: &str) {
    assert!(value > 10.0 * tol, "{what}: {value} is not above 10 * tol");
    assert!(
        value > 0.1,
        "{what}: {value} is too narrow to sample safely"
    );
}

fn line(a: P2, b: P2, edge: u32) -> FlatCurve {
    FlatCurve::Line {
        a,
        b,
        source_edge: Some(edge),
    }
}

fn arc_curve(c: P2, r: f64, start: f64, end: f64, ccw: bool, edge: u32) -> FlatCurve {
    FlatCurve::Arc {
        centre: c,
        radius: r,
        start_angle: start,
        end_angle: end,
        ccw,
        source_edge: Some(edge),
    }
}

fn circle_loop(x: f64, y: f64, r: f64, edge: u32) -> FlatLoop {
    vec![arc_curve([x, y], r, 0.0, TAU, true, edge)]
}

enum Part {
    Line(P2, P2),
    Arc {
        c: P2,
        r: f64,
        start: f64,
        end: f64,
        ccw: bool,
    },
    Spline(Vec<P2>),
}

fn make_loop(parts: &[Part], first: u32) -> FlatLoop {
    parts
        .iter()
        .enumerate()
        .map(|(i, part)| {
            let edge = first + i as u32;
            match part {
                Part::Line(a, b) => line(*a, *b, edge),
                Part::Arc {
                    c,
                    r,
                    start,
                    end,
                    ccw,
                } => arc_curve(*c, *r, *start, *end, *ccw, edge),
                Part::Spline(poles) => FlatCurve::Spline {
                    poles: poles.clone(),
                    knots: (0..poles.len()).map(|k| k as f64).collect(),
                    source_edge: Some(edge),
                },
            }
        })
        .collect()
}

fn rectangle_loop(w: f64, h: f64) -> FlatLoop {
    make_loop(
        &[
            Part::Line([0.0, 0.0], [w, 0.0]),
            Part::Line([w, 0.0], [w, h]),
            Part::Line([w, h], [0.0, h]),
            Part::Line([0.0, h], [0.0, 0.0]),
        ],
        0,
    )
}

fn reverse_loop(lp: &FlatLoop) -> FlatLoop {
    lp.iter().rev().map(FlatCurve::reversed).collect()
}

fn spline_circle_poles(c: P2, r: f64) -> Vec<P2> {
    let k = 0.552_284_749_830_793_6 * r;
    vec![
        [c[0] + r, c[1]],
        [c[0] + r, c[1] + k],
        [c[0] + k, c[1] + r],
        [c[0], c[1] + r],
        [c[0] - k, c[1] + r],
        [c[0] - r, c[1] + k],
        [c[0] - r, c[1]],
        [c[0] - r, c[1] - k],
        [c[0] - k, c[1] - r],
        [c[0], c[1] - r],
        [c[0] + k, c[1] - r],
        [c[0] + r, c[1] - k],
        [c[0] + r, c[1]],
    ]
}

fn spline_circle_loop(c: P2, r: f64, edge: u32) -> FlatLoop {
    vec![FlatCurve::Spline {
        poles: spline_circle_poles(c, r),
        knots: (0..13).map(|k| k as f64).collect(),
        source_edge: Some(edge),
    }]
}

fn cap_poles(x0: f64, y: f64, width: f64) -> Vec<P2> {
    let lift = 4.0 / 3.0 * (width / 2.0);
    vec![
        [x0 + width / 2.0, y],
        [x0 + width / 2.0, y + lift],
        [x0 - width / 2.0, y + lift],
        [x0 - width / 2.0, y],
    ]
}

// ─── independent dense-polygon oracle ───

struct DenseCurve {
    pts: Vec<P2>,
    bbox: [f64; 4],
    source: Option<u32>,
    sagitta: f64,
    /// The chord error production pays when `sampled` polygonalizes an arc at
    /// 32 segments, zero for a line.
    arc32: f64,
    spline: bool,
}

struct DenseSet {
    curves: Vec<DenseCurve>,
    loop_of: Vec<usize>,
    loop_bbox: Vec<[f64; 4]>,
    segs: Vec<(P2, P2)>,
}

fn dense_points(curve: &FlatCurve) -> (Vec<P2>, f64, f64, bool) {
    match curve {
        FlatCurve::Line { a, b, .. } => (vec![*a, *b], 0.0, 0.0, false),
        FlatCurve::Arc {
            centre,
            radius,
            start_angle,
            end_angle,
            ccw,
            ..
        } => {
            let r = radius.abs();
            let turn = arc_turn(*start_angle, *end_angle, *ccw);
            let n = 512usize;
            let pts = (0..=n)
                .map(|i| {
                    let angle = *start_angle + turn * i as f64 / n as f64;
                    [centre[0] + r * angle.cos(), centre[1] + r * angle.sin()]
                })
                .collect();
            let sagitta = r * (1.0 - (PI / n as f64).cos());
            let arc32 = r * (1.0 - (PI / 32.0).cos());
            (pts, sagitta, arc32, false)
        }
        FlatCurve::Spline { poles, .. } => {
            let mut pts = Vec::new();
            for (pieces, piece) in spline_pieces(poles).enumerate() {
                if pieces == 0 {
                    pts.push(piece[0]);
                }
                for i in 1..=256 {
                    pts.push(bezier_at(&piece, i as f64 / 256.0));
                }
            }
            if pts.is_empty() {
                pts.extend_from_slice(poles);
            }
            (pts, 0.0, 0.0, true)
        }
    }
}

fn dense_set(outer: &[FlatCurve], holes: &[FlatLoop]) -> DenseSet {
    let mut curves = Vec::new();
    let mut loop_of = Vec::new();
    let mut loop_bbox = Vec::new();
    let mut segs = Vec::new();
    for (lp, curves_in_loop) in std::iter::once(outer)
        .chain(holes.iter().map(Vec::as_slice))
        .enumerate()
    {
        let mut lx0 = f64::INFINITY;
        let mut ly0 = f64::INFINITY;
        let mut lx1 = f64::NEG_INFINITY;
        let mut ly1 = f64::NEG_INFINITY;
        for curve in curves_in_loop {
            let (pts, sagitta, arc32, spline) = dense_points(curve);
            let mut xmin = f64::INFINITY;
            let mut ymin = f64::INFINITY;
            let mut xmax = f64::NEG_INFINITY;
            let mut ymax = f64::NEG_INFINITY;
            for p in &pts {
                xmin = xmin.min(p[0]);
                ymin = ymin.min(p[1]);
                xmax = xmax.max(p[0]);
                ymax = ymax.max(p[1]);
            }
            lx0 = lx0.min(xmin);
            ly0 = ly0.min(ymin);
            lx1 = lx1.max(xmax);
            ly1 = ly1.max(ymax);
            for w in pts.windows(2) {
                segs.push((w[0], w[1]));
            }
            curves.push(DenseCurve {
                pts,
                bbox: [xmin, ymin, xmax, ymax],
                source: curve.source_edge(),
                sagitta,
                arc32,
                spline,
            });
            loop_of.push(lp);
        }
        loop_bbox.push([lx0, ly0, lx1, ly1]);
    }
    DenseSet {
        curves,
        loop_of,
        loop_bbox,
        segs,
    }
}

fn bbox_gap(a: [f64; 4], b: [f64; 4]) -> f64 {
    let dx = (a[0] - b[2]).max(b[0] - a[2]).max(0.0);
    let dy = (a[1] - b[3]).max(b[1] - a[3]).max(0.0);
    dx.hypot(dy)
}

fn seg_closest(a: P2, b: P2, c: P2, d: P2) -> (P2, P2, f64) {
    let ab = sub(b, a);
    let cd = sub(d, c);
    let denom = cross2(ab, cd);
    if denom.abs() > 1e-18 {
        let ac = sub(c, a);
        let t = cross2(ac, cd) / denom;
        let u = cross2(ac, ab) / denom;
        if (0.0..=1.0).contains(&t) && (0.0..=1.0).contains(&u) {
            let p = along(a, ab, t);
            return (p, p, 0.0);
        }
    }
    let candidates = [
        (on_seg(a, b, c), c),
        (on_seg(a, b, d), d),
        (a, on_seg(c, d, a)),
        (b, on_seg(c, d, b)),
    ];
    let mut best = (candidates[0].0, candidates[0].1, f64::INFINITY);
    for &(p, q) in &candidates {
        let d2 = (p[0] - q[0]).powi(2) + (p[1] - q[1]).powi(2);
        if d2 < best.2 {
            best = (p, q, d2);
        }
    }
    (best.0, best.1, best.2.sqrt())
}

fn dense_curve_min(ca: &DenseCurve, cb: &DenseCurve) -> (P2, P2, f64) {
    let mut best: Option<(P2, P2, f64)> = None;
    for sa in ca.pts.windows(2) {
        for sb in cb.pts.windows(2) {
            let (p, q, d) = seg_closest(sa[0], sa[1], sb[0], sb[1]);
            if best.as_ref().is_none_or(|b| d < b.2) {
                best = Some((p, q, d));
            }
        }
    }
    best.expect("a dense curve has segments")
}

fn in_material_dense(segs: &[(P2, P2)], p: P2) -> bool {
    let mut inside = false;
    for &(a, b) in segs {
        if (a[1] > p[1]) != (b[1] > p[1]) {
            let x = a[0] + (p[1] - a[1]) * (b[0] - a[0]) / (b[1] - a[1]);
            if p[0] < x {
                inside = !inside;
            }
        }
    }
    inside
}

fn chord_in_material(segs: &[(P2, P2)], p: P2, q: P2) -> bool {
    (1..=33).all(|i| {
        let t = i as f64 / 34.0;
        in_material_dense(segs, along(p, sub(q, p), t))
    })
}

/// A flat tab tip makes the neck chord run on the border itself, so validation
/// accepts the closure of the material: inside or on a dense polygon edge.
fn chord_in_material_closure(segs: &[(P2, P2)], p: P2, q: P2, eps: f64) -> bool {
    (1..=33).all(|i| {
        let t = i as f64 / 34.0;
        let pt = along(p, sub(q, p), t);
        if in_material_dense(segs, pt) {
            return true;
        }
        segs.iter().any(|&(a, b)| dist(pt, on_seg(a, b, pt)) <= eps)
    })
}

struct OracleBest {
    width: f64,
    sagitta: f64,
    arc32: f64,
}

fn oracle_cross(outer: &[FlatCurve], holes: &[FlatLoop]) -> OracleBest {
    let set = dense_set(outer, holes);
    let mut best: Option<OracleBest> = None;
    for i in 0..set.curves.len() {
        for j in (i + 1)..set.curves.len() {
            if set.loop_of[i] == set.loop_of[j] {
                continue;
            }
            if let Some(b) = &best {
                let li = set.loop_of[i];
                let lj = set.loop_of[j];
                if bbox_gap(set.loop_bbox[li], set.loop_bbox[lj]) > b.width + 1e-12 {
                    continue;
                }
                if bbox_gap(set.curves[i].bbox, set.curves[j].bbox) > b.width + 1e-12 {
                    continue;
                }
            }
            let (p, q, d) = dense_curve_min(&set.curves[i], &set.curves[j]);
            if best.as_ref().is_some_and(|b| d >= b.width) {
                continue;
            }
            if !chord_in_material(&set.segs, p, q) {
                continue;
            }
            best = Some(OracleBest {
                width: d,
                sagitta: set.curves[i].sagitta + set.curves[j].sagitta,
                arc32: set.curves[i].arc32 + set.curves[j].arc32,
            });
        }
    }
    best.expect("a cross-loop web")
}

enum PairBound {
    Sagitta,
    Spline,
}

/// A spline pair is sampled in production by `spline_points`, whose 1e-4
/// chord tolerance is clamped at 64 steps per Bezier piece. For the generated
/// radii up to 9 that cap leaves about 6.8e-4 chord error on one curve, or
/// about 1.4e-3 on two. The oracle resamples splines at 256 steps per piece,
/// about 4e-5 at radius 9. The absolute 2e-3 budget covers the clamped
/// production error on both curves plus the oracle resampling; the relative
/// 1e-3 carries the generated gaps kept above 1 mm. An arc in the pair also
/// pays the sagitta of production's 32-segment `sampled` polyline.
fn spline_bound(width: f64, arc32: f64) -> f64 {
    1e-3 * width + 2e-3 + arc32
}

fn validate_returned(
    outer: &[FlatCurve],
    holes: &[FlatLoop],
    web: &Web,
    bound_kind: PairBound,
    eps: f64,
) {
    assert_eq!(web.edges.len(), 2, "web must name two edges");
    let set = dense_set(outer, holes);
    let find = |edge: u32| {
        set.curves
            .iter()
            .position(|c| c.source == Some(edge))
            .unwrap_or_else(|| panic!("source edge {edge} is not in the outline"))
    };
    let ia = find(web.edges[0]);
    let ib = find(web.edges[1]);
    assert_ne!(ia, ib, "web edges must be two different curves");
    let (p, q, d) = dense_curve_min(&set.curves[ia], &set.curves[ib]);
    let spline = set.curves[ia].spline || set.curves[ib].spline;
    let bound = match bound_kind {
        PairBound::Sagitta => set.curves[ia].sagitta + set.curves[ib].sagitta + eps,
        PairBound::Spline => {
            assert!(spline, "spline budget used on a pair without a spline");
            let arc32 = set.curves[ia].arc32 + set.curves[ib].arc32;
            spline_bound(web.width.max(d), arc32) + eps
        }
    };
    assert!(
        (web.width - d).abs() <= bound,
        "returned width {} vs independent distance {d} bound {bound} (spline {spline})",
        web.width
    );
    assert!(
        chord_in_material_closure(&set.segs, p, q, 1e-7),
        "returned chord leaves material"
    );
}

// ─── family 1: circular holes in a rectangle ───

#[derive(Clone)]
struct HoleShape {
    w: f64,
    h: f64,
    holes: Vec<(f64, f64, f64)>,
}

fn family1_shape(seed: u64) -> HoleShape {
    let mut rng = rng_for(seed);
    let w = rng.range(100.0, 180.0);
    let h = rng.range(80.0, 140.0);
    let n = 1 + (rng.next() * 4.0) as usize;
    let mut holes: Vec<(f64, f64, f64)> = Vec::new();
    for _ in 0..n {
        let mut placed = false;
        for _ in 0..500 {
            let r = rng.range(2.0, 6.0);
            let margin = r + 1.5;
            let x = rng.range(margin, w - margin);
            let y = rng.range(margin, h - margin);
            let clear = holes.iter().all(|&(ox, oy, or)| {
                let gap = dist([x, y], [ox, oy]) - r - or;
                gap >= 1.2
            });
            if clear {
                holes.push((x, y, r));
                placed = true;
                break;
            }
        }
        assert!(placed, "seed {seed}: could not place a hole");
    }
    HoleShape { w, h, holes }
}

fn scaled_hole_shape(s: &HoleShape, k: f64) -> HoleShape {
    HoleShape {
        w: s.w * k,
        h: s.h * k,
        holes: s
            .holes
            .iter()
            .map(|&(x, y, r)| (x * k, y * k, r * k))
            .collect(),
    }
}

fn hole_shape_loops(s: &HoleShape) -> (FlatLoop, Vec<FlatLoop>) {
    let outer = rectangle_loop(s.w, s.h);
    let holes = s
        .holes
        .iter()
        .enumerate()
        .map(|(i, &(x, y, r))| circle_loop(x, y, r, 4 + i as u32))
        .collect();
    (outer, holes)
}

fn family1_gaps(s: &HoleShape) -> Vec<(f64, [u32; 2])> {
    let mut gaps = vec![(s.h, sorted_pair(0, 2)), (s.w, sorted_pair(1, 3))];
    for (i, &(x, y, r)) in s.holes.iter().enumerate() {
        let id = 4 + i as u32;
        gaps.push((y - r, sorted_pair(0, id)));
        gaps.push((s.w - x - r, sorted_pair(1, id)));
        gaps.push((s.h - y - r, sorted_pair(2, id)));
        gaps.push((x - r, sorted_pair(3, id)));
    }
    for i in 0..s.holes.len() {
        for j in (i + 1)..s.holes.len() {
            let (x1, y1, r1) = s.holes[i];
            let (x2, y2, r2) = s.holes[j];
            let gap = dist([x1, y1], [x2, y2]) - r1 - r2;
            gaps.push((gap, [4 + i as u32, 4 + j as u32]));
        }
    }
    gaps
}

fn unique_min(gaps: &[(f64, [u32; 2])]) -> (f64, bool, [u32; 2]) {
    let mut min_gap = f64::INFINITY;
    let mut expected = [0u32; 2];
    for &(gap, edges) in gaps {
        if gap < min_gap {
            min_gap = gap;
            expected = edges;
        }
    }
    let ties = gaps
        .iter()
        .filter(|(gap, _)| (gap - min_gap).abs() <= 1e-9)
        .count();
    (min_gap, ties == 1, expected)
}

fn check_family1(seed: u64) {
    let shape = family1_shape(seed);
    let (outer, holes) = hole_shape_loops(&shape);
    let gaps = family1_gaps(&shape);
    let (want, unique, expected) = unique_min(&gaps);
    let tol = 1e-9;
    assert_clear(want, tol, "family 1 gap");
    assert!(
        want < shape.w.min(shape.h) - 0.5,
        "seed {seed}: cross web {want} does not beat the plate dimension"
    );
    for &(gap, edges) in &gaps {
        if edges.iter().any(|e| *e >= 4) {
            assert!(gap > 1.0, "seed {seed}: tight hole gap {gap}");
        }
    }
    let web = min_web(&outer, &holes, tol).unwrap_or_else(|| panic!("seed {seed}: a web"));
    assert!(
        (web.width - want).abs() <= 1e-9,
        "seed {seed}: width {} vs {want}",
        web.width
    );
    if unique {
        assert_eq!(
            sorted_edges(&web.edges),
            expected.to_vec(),
            "seed {seed}: unique edges"
        );
    }
    validate_returned(&outer, &holes, &web, PairBound::Sagitta, 1e-7);
    let oracle = oracle_cross(&outer, &holes);
    assert!(
        (web.width - oracle.width).abs() <= oracle.sagitta + 1e-7,
        "seed {seed}: oracle {} vs {} bound {}",
        web.width,
        oracle.width,
        oracle.sagitta
    );
}

#[test]
fn family_1_circular_holes_in_a_rectangle() {
    let pins = pins();
    assert_eq!(pins.len(), 200, "the pinned seed list is the ratchet");
    assert!(pins.contains(&0), "seed 0 must stay pinned");
    assert_eq!(pins.iter().filter(|s| **s % 4 == 0).count(), 50);
    for seed in pins.into_iter().filter(|s| s % 4 == 0) {
        check_family1(seed);
    }
}

// ─── family 2: tabs and slots ───

fn check_family2(seed: u64) {
    let mut rng = rng_for(seed);
    let k = seed / 4;
    let variant = (k % 4) as usize;
    let tol = 1e-9;
    if variant == 3 {
        let w = rng.range(80.0, 140.0);
        let h = rng.range(60.0, 100.0);
        let s = rng.range(1.0, 4.0);
        let web_want = rng.range(1.0, 6.0);
        let round = ((k / 4) % 2) == 1;
        let y_floor = if round { web_want + s / 2.0 } else { web_want };
        let x0 = rng.range(w * 0.35, w * 0.65);
        let floor = if round {
            Part::Arc {
                c: [x0, y_floor],
                r: s / 2.0,
                start: 0.0,
                end: -PI,
                ccw: false,
            }
        } else {
            Part::Line([x0 + s / 2.0, y_floor], [x0 - s / 2.0, y_floor])
        };
        let outer = make_loop(
            &[
                Part::Line([0.0, 0.0], [w, 0.0]),
                Part::Line([w, 0.0], [w, h]),
                Part::Line([w, h], [x0 + s / 2.0, h]),
                Part::Line([x0 + s / 2.0, h], [x0 + s / 2.0, y_floor]),
                floor,
                Part::Line([x0 - s / 2.0, y_floor], [x0 - s / 2.0, h]),
                Part::Line([x0 - s / 2.0, h], [0.0, h]),
                Part::Line([0.0, h], [0.0, 0.0]),
            ],
            0,
        );
        assert_clear(web_want, tol, "slot web");
        assert_clear(s, tol, "slot width");
        assert!(
            web_want < w.min(h) - 0.5,
            "seed {seed}: slot web does not beat the plate dimension"
        );
        assert!(h > y_floor + web_want, "seed {seed}: slot floor too deep");
        let web = min_web(&outer, &[], tol).unwrap_or_else(|| panic!("seed {seed}: a web"));
        assert!(
            (web.width - web_want).abs() <= 1e-9,
            "seed {seed}: slot width {} vs {web_want}",
            web.width
        );
        if round {
            assert_eq!(
                sorted_edges(&web.edges),
                vec![0, 4],
                "seed {seed}: round slot floor web"
            );
        }
        validate_returned(&outer, &[], &web, PairBound::Sagitta, 1e-7);
        return;
    }

    let tip = variant;
    let w = rng.range(80.0, 140.0);
    let h = rng.range(60.0, 100.0);
    let wt = rng.range(0.8, 4.0);
    let rectangular = ((k / 4) % 3) == 0;
    let wb = if rectangular {
        wt
    } else {
        wt + rng.range(0.5, 3.0)
    };
    let ht = rng.range(10.0, 20.0);
    let x0 = rng.range(w * 0.35, w * 0.65);
    let top = h + ht;
    let tip_part = match tip {
        0 => Part::Line([x0 + wt / 2.0, top], [x0 - wt / 2.0, top]),
        1 => Part::Arc {
            c: [x0, top],
            r: wt / 2.0,
            start: 0.0,
            end: PI,
            ccw: true,
        },
        _ => Part::Spline(cap_poles(x0, top, wt)),
    };
    let outer = make_loop(
        &[
            Part::Line([0.0, 0.0], [w, 0.0]),
            Part::Line([w, 0.0], [w, h]),
            Part::Line([w, h], [x0 + wb / 2.0, h]),
            Part::Line([x0 + wb / 2.0, h], [x0 + wt / 2.0, top]),
            tip_part,
            Part::Line([x0 - wt / 2.0, top], [x0 - wb / 2.0, h]),
            Part::Line([x0 - wb / 2.0, h], [0.0, h]),
            Part::Line([0.0, h], [0.0, 0.0]),
        ],
        0,
    );
    assert_clear(wt, tol, "tab neck");
    assert!(
        wt < w.min(h) - 0.5,
        "seed {seed}: tab neck does not beat the plate dimension"
    );
    assert!(
        x0 - wb / 2.0 > 1.0 && x0 + wb / 2.0 < w - 1.0,
        "seed {seed}: tab base is not clear of the plate sides"
    );
    assert!(h > 2.0 * wt, "seed {seed}: plate is too short for the tab");
    assert!(wb >= wt, "seed {seed}: tab base is narrower than the tip");
    if !rectangular {
        assert_clear(wb - wt, tol, "tab taper");
    }
    let web = min_web(&outer, &[], tol).unwrap_or_else(|| panic!("seed {seed}: a web"));
    assert!(
        (web.width - wt).abs() <= 1e-9,
        "seed {seed}: tab neck {} vs {wt}",
        web.width
    );
    if !rectangular {
        assert_eq!(
            sorted_edges(&web.edges),
            vec![3, 5],
            "seed {seed}: tapered tab sides"
        );
    }
    validate_returned(&outer, &[], &web, PairBound::Sagitta, 1e-7);
}

#[test]
fn family_2_tabs_and_slots() {
    for seed in pins().into_iter().filter(|s| s % 4 == 1) {
        check_family2(seed);
    }
}

// ─── family 3: arcs ───

fn rounded_rect_loop(w: f64, h: f64, r: f64) -> FlatLoop {
    make_loop(
        &[
            Part::Line([r, 0.0], [w - r, 0.0]),
            Part::Arc {
                c: [w - r, r],
                r,
                start: -PI / 2.0,
                end: 0.0,
                ccw: true,
            },
            Part::Line([w, r], [w, h - r]),
            Part::Arc {
                c: [w - r, h - r],
                r,
                start: 0.0,
                end: PI / 2.0,
                ccw: true,
            },
            Part::Line([w - r, h], [r, h]),
            Part::Arc {
                c: [r, h - r],
                r,
                start: PI / 2.0,
                end: PI,
                ccw: true,
            },
            Part::Line([0.0, h - r], [0.0, r]),
            Part::Arc {
                c: [r, r],
                r,
                start: PI,
                end: 3.0 * PI / 2.0,
                ccw: true,
            },
        ],
        0,
    )
}

fn check_family3(seed: u64) {
    let mut rng = rng_for(seed);
    let k = seed / 4;
    let variant = (k % 4) as usize;
    let tol = 1e-9;
    match variant {
        0 => {
            let w = rng.range(120.0, 180.0);
            let h = rng.range(100.0, 150.0);
            let rc = rng.range(0.1, 5.0);
            let g = rc * SQRT_2 + rng.range(0.8, 5.0);
            let r1 = rng.range(1.0, 3.5);
            let r2 = rng.range(1.0, 3.5);
            let d = r1 + r2 + g;
            let angle = rng.range(0.0, TAU);
            let dir = [angle.cos(), angle.sin()];
            let c0 = [
                w / 2.0 + rng.range(-4.0, 4.0),
                h / 2.0 + rng.range(-4.0, 4.0),
            ];
            let p1 = along(c0, dir, -d / 2.0);
            let p2 = along(c0, dir, d / 2.0);
            let outer = rounded_rect_loop(w, h, rc);
            let holes = vec![
                circle_loop(p1[0], p1[1], r1, 8),
                circle_loop(p2[0], p2[1], r2, 9),
            ];
            assert!(
                g > rc * SQRT_2 + 0.5,
                "seed {seed}: corner chord is not shorter than the second web"
            );
            assert_clear(g, tol, "family 3 hole gap");
            assert!(
                g < w.min(h) - 1.0,
                "seed {seed}: hole gap does not beat the plate dimension"
            );
            for (p, r) in [(p1, r1), (p2, r2)] {
                let edge_gap = (p[0] - r).min(w - p[0] - r).min(p[1] - r).min(h - p[1] - r);
                assert!(
                    edge_gap > g + 0.5,
                    "seed {seed}: hole edge gap {edge_gap} vs g {g}"
                );
            }
            let web = min_web(&outer, &holes, tol).unwrap_or_else(|| panic!("seed {seed}: a web"));
            assert!(
                (web.width - g).abs() <= 1e-9,
                "seed {seed}: width {} vs {g}",
                web.width
            );
            assert_eq!(
                sorted_edges(&web.edges),
                vec![8, 9],
                "seed {seed}: hole gap edges"
            );
            validate_returned(&outer, &holes, &web, PairBound::Sagitta, 1e-7);
        }
        1 => {
            let w = rng.range(120.0, 180.0);
            let h = rng.range(100.0, 150.0);
            let rc = rng.range(0.1, 5.0);
            let g = rc * SQRT_2 + rng.range(0.8, 5.0);
            let rh = rng.range(1.0, 3.5);
            let side = (rng.next() * 4.0) as usize;
            let x = if side == 1 || side == 3 {
                if side == 1 {
                    w - (rh + g)
                } else {
                    rh + g
                }
            } else {
                w * rng.range(0.35, 0.65)
            };
            let y = if side == 0 || side == 2 {
                if side == 0 {
                    rh + g
                } else {
                    h - (rh + g)
                }
            } else {
                h * rng.range(0.35, 0.65)
            };
            let outer = rounded_rect_loop(w, h, rc);
            let holes = vec![circle_loop(x, y, rh, 8)];
            let sides = [y - rh, w - x - rh, h - y - rh, x - rh];
            for (i, gap) in sides.iter().enumerate() {
                if i == side {
                    assert!((gap - g).abs() <= 1e-9, "seed {seed}: chosen edge gap");
                } else {
                    assert!(gap > &(g + 1.0), "seed {seed}: side {i} gap {gap} vs g {g}");
                }
            }
            assert!(
                g > rc * SQRT_2 + 0.5,
                "seed {seed}: corner chord beats the web"
            );
            assert_clear(g, tol, "family 3 arc-line gap");
            assert!(
                g < w.min(h) - 1.0,
                "seed {seed}: arc-line gap does not beat the plate dimension"
            );
            let side_edge = match side {
                0 => 0,
                1 => 2,
                2 => 4,
                _ => 6,
            };
            let web = min_web(&outer, &holes, tol).unwrap_or_else(|| panic!("seed {seed}: a web"));
            assert!(
                (web.width - g).abs() <= 1e-9,
                "seed {seed}: width {} vs {g}",
                web.width
            );
            assert_eq!(
                sorted_edges(&web.edges),
                sorted_pair(side_edge, 8).to_vec(),
                "seed {seed}: arc-line edges"
            );
            validate_returned(&outer, &holes, &web, PairBound::Sagitta, 1e-7);
        }
        2 => {
            let r_out = rng.range(40.0, 80.0);
            let g = rng.range(1.0, r_out * 0.5);
            let outer = vec![arc_curve([0.0, 0.0], r_out, 0.0, TAU, true, 0)];
            let holes = vec![vec![arc_curve([0.0, 0.0], r_out - g, 0.0, TAU, true, 1)]];
            assert_clear(g, tol, "family 3 concentric gap");
            let web = min_web(&outer, &holes, tol).unwrap_or_else(|| panic!("seed {seed}: a web"));
            assert!(
                (web.width - g).abs() <= 1e-9,
                "seed {seed}: width {} vs {g}",
                web.width
            );
            assert_eq!(
                sorted_edges(&web.edges),
                vec![0, 1],
                "seed {seed}: concentric arc edges"
            );
            validate_returned(&outer, &holes, &web, PairBound::Sagitta, 1e-7);
        }
        _ => {
            let w = rng.range(100.0, 150.0);
            let h = rng.range(70.0, 110.0);
            let rc = rng.range(0.1, 5.0);
            let wt = rc * SQRT_2 + rng.range(0.8, 4.0);
            let wb = wt + rng.range(0.8, 2.5);
            let ht = rng.range(10.0, 18.0);
            let x0 = rng.range(w * 0.35, w * 0.65);
            let top = h + ht;
            let outer = make_loop(
                &[
                    Part::Line([0.0, h], [0.0, rc]),
                    Part::Arc {
                        c: [rc, rc],
                        r: rc,
                        start: PI,
                        end: 3.0 * PI / 2.0,
                        ccw: true,
                    },
                    Part::Line([rc, 0.0], [w, 0.0]),
                    Part::Line([w, 0.0], [w, h]),
                    Part::Line([w, h], [x0 + wb / 2.0, h]),
                    Part::Line([x0 + wb / 2.0, h], [x0 + wt / 2.0, top]),
                    Part::Line([x0 + wt / 2.0, top], [x0 - wt / 2.0, top]),
                    Part::Line([x0 - wt / 2.0, top], [x0 - wb / 2.0, h]),
                    Part::Line([x0 - wb / 2.0, h], [0.0, h]),
                ],
                0,
            );
            assert!(
                wt > rc * SQRT_2 + 0.5,
                "seed {seed}: corner chord beats the neck"
            );
            assert_clear(wt, tol, "family 3 tab neck");
            assert_clear(wb - wt, tol, "family 3 tab taper");
            assert!(
                wt < w.min(h) - 0.5,
                "seed {seed}: tab neck does not beat the plate dimension"
            );
            assert!(
                x0 - wb / 2.0 > 1.0 && x0 + wb / 2.0 < w - 1.0,
                "seed {seed}: tab base is not clear of the plate sides"
            );
            let web = min_web(&outer, &[], tol).unwrap_or_else(|| panic!("seed {seed}: a web"));
            assert!(
                (web.width - wt).abs() <= 1e-9,
                "seed {seed}: tab neck {} vs {wt}",
                web.width
            );
            assert_eq!(
                sorted_edges(&web.edges),
                vec![5, 7],
                "seed {seed}: tab neck edges"
            );
            validate_returned(&outer, &[], &web, PairBound::Sagitta, 1e-7);
        }
    }
}

#[test]
fn family_3_arcs() {
    for seed in pins().into_iter().filter(|s| s % 4 == 2) {
        check_family3(seed);
    }
}

#[test]
fn eccentric_partial_arcs_form_the_second_web() {
    // Two D-shaped holes face each other with partial arcs on eccentric
    // centres. Their right and left arc points are the analytic gap g, while
    // the rounded corner chord rc * sqrt(2) is shorter and must still lose.
    let rc = 2.0;
    let g = 6.0;
    let outer = rounded_rect_loop(100.0, 120.0, rc);
    let y0 = 60.0;
    let r1 = 5.0;
    let r2 = 7.0;
    let x1 = 35.0;
    let x2 = x1 + r1 + r2 + g;
    let left = make_loop(
        &[
            Part::Arc {
                c: [x1, y0],
                r: r1,
                start: -PI / 2.0,
                end: PI / 2.0,
                ccw: true,
            },
            Part::Line([x1, y0 + r1], [x1, y0 - r1]),
        ],
        8,
    );
    let right = make_loop(
        &[
            Part::Arc {
                c: [x2, y0],
                r: r2,
                start: PI / 2.0,
                end: 3.0 * PI / 2.0,
                ccw: true,
            },
            Part::Line([x2, y0 - r2], [x2, y0 + r2]),
        ],
        10,
    );
    assert!(g > rc * SQRT_2 + 0.5, "corner chord beats the second web");
    assert!(g < 100.0f64.min(120.0) - 1.0);
    let holes = vec![left, right];
    let web = min_web(&outer, &holes, 1e-9).expect("a partial-arc web");
    assert!(
        (web.width - g).abs() <= 1e-9,
        "partial-arc width {}",
        web.width
    );
    assert_eq!(sorted_edges(&web.edges), vec![8, 10], "partial-arc edges");
    validate_returned(&outer, &holes, &web, PairBound::Sagitta, 1e-7);
}

// ─── family 4: splines ───

fn check_family4(seed: u64) {
    let mut rng = rng_for(seed);
    let k = seed / 4;
    let variant = (k % 4) as usize;
    let tol = 1e-9;
    match variant {
        0 => {
            let w = rng.range(120.0, 170.0);
            let h = rng.range(100.0, 140.0);
            let r = rng.range(4.0, 9.0);
            let g = rng.range(2.0, 8.0);
            let side = (rng.next() * 4.0) as usize;
            let x = if side == 1 || side == 3 {
                if side == 1 {
                    w - (r + g)
                } else {
                    r + g
                }
            } else {
                w * rng.range(0.35, 0.65)
            };
            let y = if side == 0 || side == 2 {
                if side == 0 {
                    r + g
                } else {
                    h - (r + g)
                }
            } else {
                h * rng.range(0.35, 0.65)
            };
            let outer = rectangle_loop(w, h);
            let holes = vec![spline_circle_loop([x, y], r, 4)];
            let sides = [y - r, w - x - r, h - y - r, x - r];
            for (i, gap) in sides.iter().enumerate() {
                if i == side {
                    assert!(
                        (gap - g).abs() <= 1e-9,
                        "seed {seed}: chosen spline edge gap"
                    );
                } else {
                    assert!(
                        gap > &(g + 1.0),
                        "seed {seed}: spline side {i} gap {gap} vs g {g}"
                    );
                }
            }
            let side_edge = match side {
                0 => 0,
                1 => 1,
                2 => 2,
                _ => 3,
            };
            assert_clear(g, tol, "family 4 spline gap");
            let web = min_web(&outer, &holes, tol).unwrap_or_else(|| panic!("seed {seed}: a web"));
            assert_eq!(
                sorted_edges(&web.edges),
                sorted_pair(side_edge, 4).to_vec(),
                "seed {seed}: spline hole edge"
            );
            let oracle = oracle_cross(&outer, &holes);
            let bound = spline_bound(oracle.width, oracle.arc32);
            assert!(
                (web.width - oracle.width).abs() <= bound,
                "seed {seed}: spline oracle {} vs {} bound {bound}",
                web.width,
                oracle.width
            );
            validate_returned(&outer, &holes, &web, PairBound::Spline, 1e-7);
        }
        1 => {
            let w = rng.range(120.0, 180.0);
            let h = rng.range(100.0, 150.0);
            let r1 = rng.range(4.0, 8.0);
            let r2 = rng.range(4.0, 8.0);
            let g = rng.range(2.0, 7.0);
            let d = r1 + r2 + g;
            let angle = rng.range(0.0, TAU);
            let dir = [angle.cos(), angle.sin()];
            let c0 = [
                w / 2.0 + rng.range(-4.0, 4.0),
                h / 2.0 + rng.range(-4.0, 4.0),
            ];
            let p1 = along(c0, dir, -d / 2.0);
            let p2 = along(c0, dir, d / 2.0);
            let outer = rectangle_loop(w, h);
            let holes = vec![spline_circle_loop(p1, r1, 4), spline_circle_loop(p2, r2, 5)];
            assert_clear(g, tol, "family 4 spline hole gap");
            for (p, r) in [(p1, r1), (p2, r2)] {
                let edge_gap = (p[0] - r).min(w - p[0] - r).min(p[1] - r).min(h - p[1] - r);
                assert!(
                    edge_gap > g + 1.0,
                    "seed {seed}: spline edge gap {edge_gap}"
                );
            }
            let web = min_web(&outer, &holes, tol).unwrap_or_else(|| panic!("seed {seed}: a web"));
            assert_eq!(
                sorted_edges(&web.edges),
                vec![4, 5],
                "seed {seed}: spline hole-hole edges"
            );
            let oracle = oracle_cross(&outer, &holes);
            let bound = spline_bound(oracle.width, oracle.arc32);
            assert!(
                (web.width - oracle.width).abs() <= bound,
                "seed {seed}: spline oracle {} vs {} bound {bound}",
                web.width,
                oracle.width
            );
            validate_returned(&outer, &holes, &web, PairBound::Spline, 1e-7);
        }
        2 => {
            let w = rng.range(100.0, 150.0);
            let h = rng.range(70.0, 110.0);
            let wt = rng.range(1.5, 4.0);
            let wb = wt + rng.range(0.8, 2.5);
            let ht = rng.range(10.0, 18.0);
            let x0 = rng.range(w * 0.35, w * 0.65);
            let top = h + ht;
            let outer = make_loop(
                &[
                    Part::Line([0.0, 0.0], [w, 0.0]),
                    Part::Line([w, 0.0], [w, h]),
                    Part::Line([w, h], [x0 + wb / 2.0, h]),
                    Part::Line([x0 + wb / 2.0, h], [x0 + wt / 2.0, top]),
                    Part::Spline(cap_poles(x0, top, wt)),
                    Part::Line([x0 - wt / 2.0, top], [x0 - wb / 2.0, h]),
                    Part::Line([x0 - wb / 2.0, h], [0.0, h]),
                    Part::Line([0.0, h], [0.0, 0.0]),
                ],
                0,
            );
            assert_clear(wt, tol, "family 4 spline tab neck");
            assert_clear(wb - wt, tol, "family 4 spline tab taper");
            assert!(
                wt < w.min(h) - 0.5,
                "seed {seed}: spline tab neck does not beat the plate dimension"
            );
            assert!(
                x0 - wb / 2.0 > 1.0 && x0 + wb / 2.0 < w - 1.0,
                "seed {seed}: spline tab base is not clear of the plate sides"
            );
            let web = min_web(&outer, &[], tol).unwrap_or_else(|| panic!("seed {seed}: a web"));
            assert!(
                (web.width - wt).abs() <= 1e-9,
                "seed {seed}: spline tab neck {} vs {wt}",
                web.width
            );
            assert_eq!(
                sorted_edges(&web.edges),
                vec![3, 5],
                "seed {seed}: spline tab sides"
            );
            validate_returned(&outer, &[], &web, PairBound::Sagitta, 1e-7);
        }
        _ => {
            let w = rng.range(120.0, 180.0);
            let h = rng.range(100.0, 150.0);
            let rs = rng.range(4.0, 8.0);
            let ra = rng.range(2.0, 5.0);
            let g = rng.range(2.0, 7.0);
            let d = rs + ra + g;
            let angle = rng.range(0.0, TAU);
            let dir = [angle.cos(), angle.sin()];
            let c0 = [
                w / 2.0 + rng.range(-4.0, 4.0),
                h / 2.0 + rng.range(-4.0, 4.0),
            ];
            let ps = along(c0, dir, -d / 2.0);
            let pa = along(c0, dir, d / 2.0);
            let outer = rectangle_loop(w, h);
            let holes = vec![
                spline_circle_loop(ps, rs, 4),
                circle_loop(pa[0], pa[1], ra, 5),
            ];
            assert_clear(g, tol, "family 4 arc-spline gap");
            for (p, r) in [(ps, rs), (pa, ra)] {
                let edge_gap = (p[0] - r).min(w - p[0] - r).min(p[1] - r).min(h - p[1] - r);
                assert!(
                    edge_gap > g + 1.0,
                    "seed {seed}: arc-spline edge gap {edge_gap}"
                );
            }
            let web = min_web(&outer, &holes, tol).unwrap_or_else(|| panic!("seed {seed}: a web"));
            assert_eq!(
                sorted_edges(&web.edges),
                vec![4, 5],
                "seed {seed}: arc-spline edges"
            );
            let oracle = oracle_cross(&outer, &holes);
            let bound = spline_bound(oracle.width, oracle.arc32);
            assert!(
                (web.width - oracle.width).abs() <= bound,
                "seed {seed}: arc-spline oracle {} vs {} bound {bound}",
                web.width,
                oracle.width
            );
            validate_returned(&outer, &holes, &web, PairBound::Spline, 1e-7);
        }
    }
}

#[test]
fn family_4_splines() {
    for seed in pins().into_iter().filter(|s| s % 4 == 3) {
        check_family4(seed);
    }
}

// ─── family 5: scale and orientation ───

#[test]
fn scale_and_orientation_leave_the_web_alone() {
    let shape = family1_shape(0);
    let gaps = family1_gaps(&shape);
    let (want, unique, expected) = unique_min(&gaps);
    assert!(unique, "seed 0 must have a unique thinnest web");
    let (outer, holes) = hole_shape_loops(&shape);
    let base = min_web(&outer, &holes, 1e-9).expect("a base web");
    assert!((base.width - want).abs() <= 1e-9);
    assert_eq!(sorted_edges(&base.edges), expected.to_vec());
    let base_edges = sorted_edges(&base.edges);

    for k in [10.0, 1000.0] {
        let scaled = scaled_hole_shape(&shape, k);
        let (so, sh) = hole_shape_loops(&scaled);
        let web = min_web(&so, &sh, 1e-9 * k).expect("a scaled web");
        assert!(
            (web.width - base.width * k).abs() <= 1e-9 * base.width * k,
            "scale {k}: width {} vs {}",
            web.width,
            base.width * k
        );
        assert_eq!(sorted_edges(&web.edges), base_edges, "scale {k}: edges");
    }

    let reversed_outer = reverse_loop(&outer);
    let web = min_web(&reversed_outer, &holes, 1e-9).expect("a reversed outer web");
    assert!(
        (web.width - base.width).abs() <= 1e-9,
        "reversed outer width"
    );
    assert_eq!(sorted_edges(&web.edges), base_edges, "reversed outer edges");

    let reversed_holes: Vec<FlatLoop> = holes.iter().map(reverse_loop).collect();
    let web = min_web(&outer, &reversed_holes, 1e-9).expect("a reversed hole web");
    assert!(
        (web.width - base.width).abs() <= 1e-9,
        "reversed hole width"
    );
    assert_eq!(sorted_edges(&web.edges), base_edges, "reversed hole edges");

    let all_holes: Vec<FlatLoop> = reversed_holes.clone();
    let web = min_web(&reversed_outer, &all_holes, 1e-9).expect("a fully reversed web");
    assert!(
        (web.width - base.width).abs() <= 1e-9,
        "fully reversed width"
    );
    assert_eq!(sorted_edges(&web.edges), base_edges, "fully reversed edges");
}

#[test]
fn a_far_away_hole_leaves_the_web_alone() {
    let shape = family1_shape(0);
    let (outer, holes) = hole_shape_loops(&shape);
    let base = min_web(&outer, &holes, 1e-9).expect("a base web");
    let base_edges = sorted_edges(&base.edges);
    let r_new = 2.0;
    let mut placed: Option<(f64, f64)> = None;
    let mut y = 2.0;
    while y <= shape.h - 2.0 && placed.is_none() {
        let mut x = 2.0;
        while x <= shape.w - 2.0 {
            let edge_gap = (x - r_new)
                .min(shape.w - x - r_new)
                .min(y - r_new)
                .min(shape.h - y - r_new);
            if edge_gap > base.width + 1.0 {
                let clear = shape
                    .holes
                    .iter()
                    .all(|&(ox, oy, or)| dist([x, y], [ox, oy]) - r_new - or > base.width + 1.0);
                if clear {
                    placed = Some((x, y));
                    break;
                }
            }
            x += 1.5;
        }
        y += 1.5;
    }
    let (x, y) = placed.expect("a far-away spot for an extra hole");
    let mut more = shape.clone();
    more.holes.push((x, y, r_new));
    let (more_outer, more_holes) = hole_shape_loops(&more);
    let web = min_web(&more_outer, &more_holes, 1e-9).expect("a web with the extra hole");
    assert!(
        (web.width - base.width).abs() <= 1e-9,
        "far hole changed width {} vs {}",
        web.width,
        base.width
    );
    assert_eq!(
        sorted_edges(&web.edges),
        base_edges,
        "far hole changed edges"
    );
}

// ─── wrong arc at two scales ───

fn d_hole_plate(k: f64, flipped: bool) -> (FlatLoop, Vec<FlatLoop>) {
    let w = 40.0 * k;
    let h = 30.0 * k;
    let r = 5.0 * k;
    let x0 = 20.0 * k;
    let y0 = 10.0 * k;
    let outer = rectangle_loop(w, h);
    let hole = vec![
        line([x0 - r, y0], [x0 + r, y0], 10),
        arc_curve([x0, y0], r, 0.0, PI, !flipped, 11),
    ];
    (outer, vec![hole])
}

#[test]
fn a_wrong_arc_reports_its_actual_geometry_at_both_scales() {
    let mut rel_errors = Vec::new();
    for k in [1.0, 100.0] {
        let (outer, holes) = d_hole_plate(k, true);
        let tol = 1e-9 * k;
        let web = min_web(&outer, &holes, tol).expect("a wrong-arc web");
        assert!(
            (web.width - 5.0 * k).abs() <= 1e-9 * 5.0 * k,
            "scale {k}: wrong arc width {} vs {}",
            web.width,
            5.0 * k
        );
        assert_eq!(
            sorted_edges(&web.edges),
            vec![0, 11],
            "scale {k}: wrong arc edges"
        );
        validate_returned(&outer, &holes, &web, PairBound::Sagitta, 1e-7 * k);
        let oracle = oracle_cross(&outer, &holes);
        assert!(
            (web.width - oracle.width).abs() <= oracle.sagitta + 1e-7 * k,
            "scale {k}: oracle {} vs {} bound {}",
            web.width,
            oracle.width,
            oracle.sagitta
        );
        rel_errors.push((web.width - oracle.width).abs() / oracle.width);

        let (correct_outer, correct_holes) = d_hole_plate(k, false);
        let correct = min_web(&correct_outer, &correct_holes, tol).expect("a correct-arc web");
        assert!(
            (correct.width - 10.0 * k).abs() <= 1e-9 * 10.0 * k,
            "scale {k}: correct arc width {} vs {}",
            correct.width,
            10.0 * k
        );
        assert_eq!(
            sorted_edges(&correct.edges),
            vec![0, 10],
            "scale {k}: correct arc edges"
        );
    }
    assert!(
        (rel_errors[0] - rel_errors[1]).abs() < 1e-6,
        "relative arc accuracy differs by scale: {rel_errors:?}"
    );
}

// ─── family 6: large sheets ───

fn grid_120() -> (FlatLoop, Vec<FlatLoop>, Vec<(f64, f64, f64)>) {
    let outer = rectangle_loop(2000.0, 1000.0);
    let mut holes = Vec::new();
    let mut centers = Vec::new();
    for col in 0..12 {
        for row in 0..10 {
            let x = 100.0 + 160.0 * col as f64;
            let y = 100.0 + 90.0 * row as f64;
            let edge = 4 + holes.len() as u32;
            holes.push(circle_loop(x, y, 5.0, edge));
            centers.push((x, y, 5.0));
        }
    }
    (outer, holes, centers)
}

#[test]
fn the_large_grid_reports_a_tied_vertical_gap() {
    let (outer, holes, centers) = grid_120();
    let web = min_web(&outer, &holes, 1e-9 * 2000.0).expect("a grid web");
    assert!((web.width - 80.0).abs() <= 1e-9, "grid width {}", web.width);
    assert_eq!(web.edges.len(), 2);
    let mut pair = Vec::new();
    for &edge in &web.edges {
        assert!(edge >= 4, "grid web edge {edge} is on the outer loop");
        pair.push(centers[(edge - 4) as usize]);
    }
    let (c0, c1) = (pair[0], pair[1]);
    let (x0, y0, r0) = c0;
    let (x1, y1, r1) = c1;
    assert!((x0 - x1).abs() <= 1e-9, "grid pair is not vertical");
    assert!(((y0 - y1).abs() - 90.0).abs() <= 1e-9, "grid pair y gap");
    let gap = (x0 - x1).hypot(y0 - y1) - r0 - r1;
    assert!((gap - 80.0).abs() <= 1e-9, "grid pair distance {gap}");
    let (low, high) = if y0 < y1 { (c0, c1) } else { (c1, c0) };
    let p = [low.0, low.1 + low.2];
    let q = [high.0, high.1 - high.2];
    for i in 1..=33 {
        let t = i as f64 / 34.0;
        let pt = along(p, sub(q, p), t);
        assert!(pt[0] > 0.0 && pt[0] < 2000.0);
        assert!(pt[1] > 0.0 && pt[1] < 1000.0);
        assert!(
            centers.iter().all(|&(x, y, r)| dist(pt, [x, y]) > r + 1e-9),
            "grid chord point {pt:?} is not in material"
        );
    }
}

#[test]
fn the_twenty_hole_layout_reports_the_left_edge_web() {
    let outer = rectangle_loop(2000.0, 1000.0);
    let mut holes = Vec::new();
    for i in 0..20 {
        let x = 60.0 + 90.0 * i as f64;
        holes.push(circle_loop(x, 500.0, 2.5, 10 + i as u32));
    }
    let web = min_web(&outer, &holes, 1e-9 * 2000.0).expect("a 20-hole web");
    assert!(
        (web.width - 57.5).abs() <= 1e-9,
        "20-hole width {}",
        web.width
    );
    assert_eq!(
        sorted_edges(&web.edges),
        vec![3, 10],
        "20-hole web must be the left edge and the leftmost hole"
    );
    for i in 1..=33 {
        let t = i as f64 / 34.0;
        let x = 57.5 * t;
        assert!(
            holes.iter().enumerate().all(|(idx, _)| {
                let hx = 60.0 + 90.0 * idx as f64;
                dist([x, 500.0], [hx, 500.0]) > 2.5 + 1e-9
            }),
            "20-hole chord point {x} is not in material"
        );
    }

    let mut facts = plate_of(2000.0, 1000.0, 1.0);
    for i in 0..20 {
        with_hole(&mut facts, 60.0 + 90.0 * i as f64, 500.0, 2.5);
    }
    let (out, _) = sheet_core::recognize(&facts).expect("the large plate recognizes");
    assert_eq!(out.flat.holes.len(), 20);
    assert!(
        (out.flat.min_web - 57.5).abs() <= 1e-9,
        "recognized min web {} vs 57.5",
        out.flat.min_web
    );
}

// ─── None cases ───

#[test]
fn a_loop_without_a_second_curve_has_no_web() {
    let circle = vec![arc_curve([0.0, 0.0], 5.0, 0.0, TAU, true, 0)];
    assert!(min_web(&circle, &[], 1e-9).is_none());
    let d_shape = vec![
        line([-5.0, 0.0], [5.0, 0.0], 0),
        arc_curve([0.0, 0.0], 5.0, 0.0, PI, true, 1),
    ];
    assert!(min_web(&d_shape, &[], 1e-9).is_none());
}
