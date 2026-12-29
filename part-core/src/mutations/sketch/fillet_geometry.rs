//! The corner math of the sketch fillet: two tangent points and the arc that
//! joins them, per corner, plus the even-odd material probe that says whether
//! a corner is convex or concave.
//!
//! A port of `utils/geometry/filletCorner.ts` (`planFilletGeometry`) and the
//! segment soup of `utils/geometry/profileProbe.ts`. The TypeScript modules
//! stay for the command gate and the drive's value rule, so the refusals here
//! are the same sentences.

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use geom_core::fit_spline::FitSpline;

use super::constraint_problems::js_num_text;
use super::copy_math::js_hypot;
use super::pieces::{js_max, js_min, Point, TOL_TOPOLOGY_MERGE, TOL_TOPOLOGY_MERGE_TEXT};
use crate::mutations::round_stored;

/// One requested corner (`FilletCorner`). The vertex keys stay loose strings,
/// as the TypeScript planner read them: anything but `start` is the line end.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase")]
pub struct FilletCornerPick {
    pub a: String,
    pub a_vertex: String,
    pub b: String,
    pub b_vertex: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub side: Option<String>,
}

/// One sketch entity as the corner math reads it (`FilletCornerSide`).
pub(crate) struct CornerSide<'a> {
    pub id: &'a str,
    pub kind: &'a str,
    pub kind_text: String,
    pub params: Vec<f64>,
    pub construction: bool,
    pub held_by_projection: bool,
}

/// `FilletGeometry`: every number on the document grid.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct FilletGeometry {
    pub a: String,
    pub a_vertex: String,
    pub b: String,
    pub b_vertex: String,
    pub corner: Point,
    pub center: Point,
    pub radius: f64,
    pub ta: Point,
    pub tb: Point,
    pub tangent_distance: f64,
    pub arc: [f64; 5],
    pub arc_start: &'static str,
    pub arc_end: &'static str,
    pub construction: bool,
}

// ─── the material probe (profileProbe.ts) ───

type Segment = (Point, Point);

const ARC_PIECES: u32 = 64;
const SPLINE_PIECES: u32 = 32;
const FIT_SPLINE_PIECES_PER_SPAN: u32 = 8;

fn arc_sweep_deg(a0: f64, a1: f64) -> f64 {
    let sweep = (((a1 - a0) % 360.0) + 360.0) % 360.0;
    if sweep == 0.0 {
        360.0
    } else {
        sweep
    }
}

fn arc_point(cx: f64, cy: f64, r: f64, deg: f64) -> Point {
    let t = (deg * std::f64::consts::PI) / 180.0;
    [cx + r * t.cos(), cy + r * t.sin()]
}

fn polyline_segments(points: &[Point]) -> Vec<Segment> {
    points
        .windows(2)
        .filter(|pair| pair[0].iter().chain(pair[1].iter()).all(|v| v.is_finite()))
        .map(|pair| (pair[0], pair[1]))
        .collect()
}

fn finite_prefix(p: &[f64], count: usize) -> bool {
    p.len() >= count && p[..count].iter().all(|v| v.is_finite())
}

/// `segmentsOf`: the profile segments one entity contributes, or None when its
/// block cannot be sampled (a refusal, not an empty shape).
fn segments_of(kind: &str, p: &[f64]) -> Option<Vec<Segment>> {
    match kind {
        "point" => Some(Vec::new()),
        "line" => finite_prefix(p, 4).then(|| vec![([p[0], p[1]], [p[2], p[3]])]),
        "circle" | "arc" => {
            let needed = if kind == "arc" { 5 } else { 3 };
            if !finite_prefix(p, needed) {
                return None;
            }
            let (cx, cy, r) = (p[0], p[1], p[2]);
            if r <= 0.0 {
                return None;
            }
            let a0 = if kind == "arc" { p[3] } else { 0.0 };
            let sweep = if kind == "arc" {
                arc_sweep_deg(p[3], p[4])
            } else {
                360.0
            };
            let pieces = f64::from(ARC_PIECES);
            Some(
                (0..ARC_PIECES)
                    .map(|i| {
                        let i = f64::from(i);
                        (
                            arc_point(cx, cy, r, a0 + (sweep * i) / pieces),
                            arc_point(cx, cy, r, a0 + (sweep * (i + 1.0)) / pieces),
                        )
                    })
                    .collect(),
            )
        }
        "ellipse" => {
            if !finite_prefix(p, 5) || p[2] <= 0.0 || p[3] <= 0.0 {
                return None;
            }
            let (cx, cy, a, b) = (p[0], p[1], p[2], p[3]);
            let th = p[4] * (std::f64::consts::PI / 180.0);
            let (ct, st) = (th.cos(), th.sin());
            let steps = 64.0;
            let points: Vec<Point> = (0..=64)
                .map(|i| {
                    let t = (f64::from(i) / steps) * 2.0 * std::f64::consts::PI;
                    let ex = a * t.cos();
                    let ey = b * t.sin();
                    [cx + ex * ct - ey * st, cy + ex * st + ey * ct]
                })
                .collect();
            Some(polyline_segments(&points))
        }
        "spline" => {
            if !finite_prefix(p, 8) {
                return None;
            }
            let steps = f64::from(SPLINE_PIECES);
            let points: Vec<Point> = (0..=SPLINE_PIECES)
                .map(|i| {
                    let t = f64::from(i) / steps;
                    let mt = 1.0 - t;
                    let a = mt * mt * mt;
                    let b = 3.0 * mt * mt * t;
                    let c = 3.0 * mt * t * t;
                    let d = t * t * t;
                    [
                        a * p[0] + b * p[2] + c * p[4] + d * p[6],
                        a * p[1] + b * p[3] + c * p[5] + d * p[7],
                    ]
                })
                .collect();
            Some(polyline_segments(&points))
        }
        "fit_spline" => fit_spline_segments(p),
        _ => None,
    }
}

/// The fit spline's polyline, decoded with no handles (the sides the planner
/// builds carry none).
fn fit_spline_segments(p: &[f64]) -> Option<Vec<Segment>> {
    if p.len() < 4 || p.len() % 2 != 0 {
        return None;
    }
    let points: Vec<Point> = p.chunks(2).map(|pair| [pair[0], pair[1]]).collect();
    let curve = FitSpline::new(&points, None, None).ok()?;
    let knots = curve.knots();
    let per = f64::from(FIT_SPLINE_PIECES_PER_SPAN);
    let mut segments = Vec::new();
    for span in 0..knots.len().saturating_sub(1) {
        let mut previous = curve.eval(knots[span]);
        for step in 1..=FIT_SPLINE_PIECES_PER_SPAN {
            let u = knots[span] + ((knots[span + 1] - knots[span]) * f64::from(step)) / per;
            let point = curve.eval(u);
            segments.push((previous, point));
            previous = point;
        }
    }
    Some(segments)
}

/// `inside`: even-odd against the segment soup, a +x ray.
fn inside(point: Point, segments: &[Segment]) -> bool {
    let mut crossings = 0;
    for (a, b) in segments {
        // Half-open in y, so a ray through a shared vertex counts it once.
        if (a[1] > point[1]) == (b[1] > point[1]) {
            continue;
        }
        let x = a[0] + ((point[1] - a[1]) / (b[1] - a[1])) * (b[0] - a[0]);
        if x > point[0] {
            crossings += 1;
        }
    }
    crossings % 2 == 1
}

/// `probeExtent`: the soup's bounding-box diagonal, at least 1.
fn probe_extent(segments: &[Segment]) -> f64 {
    let (mut min_x, mut min_y) = (f64::INFINITY, f64::INFINITY);
    let (mut max_x, mut max_y) = (f64::NEG_INFINITY, f64::NEG_INFINITY);
    for (a, b) in segments {
        for q in [a, b] {
            min_x = js_min(min_x, q[0]);
            max_x = js_max(max_x, q[0]);
            min_y = js_min(min_y, q[1]);
            max_y = js_max(max_y, q[1]);
        }
    }
    if !min_x.is_finite() || !min_y.is_finite() {
        return 1.0;
    }
    js_max(1.0, js_hypot(max_x - min_x, max_y - min_y))
}

// ─── the corner math (filletCorner.ts) ───

fn norm(v: Point) -> Option<Point> {
    let len = js_hypot(v[0], v[1]);
    (len > 1e-12).then(|| [v[0] / len, v[1] / len])
}

fn sub(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1]]
}

fn add(a: Point, b: Point) -> Point {
    [a[0] + b[0], a[1] + b[1]]
}

fn mul(v: Point, s: f64) -> Point {
    [v[0] * s, v[1] * s]
}

fn endpoint(params: &[f64], key: &str) -> Point {
    if key == "start" {
        [params[0], params[1]]
    } else {
        [params[2], params[3]]
    }
}

fn other_endpoint_key(key: &str) -> &'static str {
    if key == "start" {
        "end"
    } else {
        "start"
    }
}

pub(crate) fn line_length(params: &[f64]) -> f64 {
    js_hypot(params[2] - params[0], params[3] - params[1])
}

fn line_intersection(a: &[f64], b: &[f64]) -> Option<Point> {
    let (ux, uy) = (a[2] - a[0], a[3] - a[1]);
    let (vx, vy) = (b[2] - b[0], b[3] - b[1]);
    let (lu, lv) = (js_hypot(ux, uy), js_hypot(vx, vy));
    if lu < 1e-9 || lv < 1e-9 {
        return None;
    }
    let denom = ux * vy - uy * vx;
    if denom.abs() <= 1e-12 * lu * lv {
        return None;
    }
    let t = ((b[0] - a[0]) * vy - (b[1] - a[1]) * vx) / denom;
    Some([a[0] + t * ux, a[1] + t * uy])
}

enum Material {
    Open,
    Ambiguous,
    Normal(Point),
}

fn material_normal(params: &[f64], segments: &[Segment], eps: f64) -> Material {
    let (dx, dy) = (params[2] - params[0], params[3] - params[1]);
    let len = js_hypot(dx, dy);
    if len < 1e-9 {
        return Material::Open;
    }
    let mid = [(params[0] + params[2]) / 2.0, (params[1] + params[3]) / 2.0];
    let left = [-dy / len, dx / len];
    let left_filled = inside(add(mid, mul(left, eps)), segments);
    let right_filled = inside(add(mid, mul(left, -eps)), segments);
    match (left_filled, right_filled) {
        (true, true) => Material::Ambiguous,
        (true, false) => Material::Normal(left),
        (false, true) => Material::Normal([-left[0], -left[1]]),
        (false, false) => Material::Open,
    }
}

/// `round(v)` as a sentence prints it.
fn rounded_text(value: f64) -> String {
    js_num_text(round_stored(value))
}

/// `planFilletGeometry`: plan every corner before anything is written; any
/// refusal refuses the whole step.
pub(crate) fn plan_fillet_geometry(
    sides: &[CornerSide],
    corners: &[FilletCornerPick],
    radius: f64,
) -> Result<Vec<FilletGeometry>, String> {
    if !radius.is_finite() || radius <= 0.0 {
        return Err(format!(
            "radius must be a finite number greater than zero, got {}",
            js_num_text(radius)
        ));
    }
    if corners.is_empty() {
        return Err("corners must name at least one corner".to_string());
    }
    // `new Map(entities.map(...))`: a later duplicate id wins.
    let by_id = |id: &str| sides.iter().rev().find(|side| side.id == id);

    // The probe soup is every non-construction profile entity.
    let mut segments = Vec::new();
    for side in sides {
        if side.construction {
            continue;
        }
        let Some(sampled) = segments_of(side.kind, &side.params) else {
            return Err(format!(
                "material side is unknown: entity \"{}\" ({}) cannot be sampled",
                side.id, side.kind_text
            ));
        };
        segments.extend(sampled);
    }
    let eps = 1e-6 * probe_extent(&segments);

    let mut seen = BTreeSet::new();
    let mut planned: Vec<(FilletGeometry, f64)> = Vec::new();
    for (index, request) in corners.iter().enumerate() {
        let place = format!("corner {index}");
        if request.a == request.b {
            return Err(format!(
                "{place}: a corner needs two different lines, got \"{}\" twice",
                request.a
            ));
        }
        for id in [&request.a, &request.b] {
            let Some(side) = by_id(id) else {
                return Err(format!(
                    "{place}: side \"{id}\" names no entity in the sketch"
                ));
            };
            if side.held_by_projection {
                return Err(format!(
                    "{place}: side \"{id}\" is held by projection constraint; delete the constraint to fillet it"
                ));
            }
            if side.kind != "line" {
                let already = if side.kind == "arc" || side.kind == "circle" {
                    format!("; the corner already meets an arc ({id}), so it is already rounded")
                } else {
                    format!(
                        "; a fillet needs two straight line sides, not a {} ({id})",
                        side.kind_text
                    )
                };
                return Err(format!(
                    "{place}: side \"{id}\" is a {}{already}",
                    side.kind_text
                ));
            }
            if !finite_prefix(&side.params, 4) || line_length(&side.params) < 1e-9 {
                return Err(format!(
                    "{place}: side \"{id}\" is degenerate or has a non-finite block"
                ));
            }
        }
        let a = by_id(&request.a).expect("checked above");
        let b = by_id(&request.b).expect("checked above");

        let mut pair = [
            format!("{}:{}", request.a, request.a_vertex),
            format!("{}:{}", request.b, request.b_vertex),
        ];
        pair.sort();
        let pair_key = pair.join("|");
        if !seen.insert(pair_key) {
            return Err(format!(
                "{place}: duplicates an earlier corner ({}:{} and {}:{})",
                request.a, request.a_vertex, request.b, request.b_vertex
            ));
        }

        let named_a = endpoint(&a.params, &request.a_vertex);
        let named_b = endpoint(&b.params, &request.b_vertex);
        let gap = js_hypot(named_a[0] - named_b[0], named_a[1] - named_b[1]);
        if gap > TOL_TOPOLOGY_MERGE {
            return Err(format!(
                "{place}: the endpoints of \"{}\" and \"{}\" do not meet at this corner (distance {} > {TOL_TOPOLOGY_MERGE_TEXT})",
                request.a,
                request.b,
                rounded_text(gap)
            ));
        }

        let Some(corner_point) = line_intersection(&a.params, &b.params) else {
            return Err(format!(
                "{place}: sides \"{}\" and \"{}\" are parallel; there is no corner",
                request.a, request.b
            ));
        };

        let other_a = endpoint(&a.params, other_endpoint_key(&request.a_vertex));
        let other_b = endpoint(&b.params, other_endpoint_key(&request.b_vertex));
        let (Some(u_a), Some(u_b)) = (
            norm(sub(other_a, corner_point)),
            norm(sub(other_b, corner_point)),
        ) else {
            return Err(format!(
                "{place}: sides \"{}\" and \"{}\" are degenerate at the corner",
                request.a, request.b
            ));
        };

        let cos_theta = js_max(-1.0, js_min(1.0, u_a[0] * u_b[0] + u_a[1] * u_b[1]));
        let theta = cos_theta.acos();
        if theta < 1e-6 {
            return Err(format!(
                "{place}: sides \"{}\" and \"{}\" are collinear; there is no corner",
                request.a, request.b
            ));
        }
        if std::f64::consts::PI - theta < 1e-6 {
            return Err(format!(
                "{place}: sides \"{}\" and \"{}\" are already tangent; there is no corner",
                request.a, request.b
            ));
        }
        if a.construction != b.construction {
            return Err(format!(
                "{place}: a mixed construction corner is refused; \"{}\" and \"{}\" must both be construction or both be profile geometry",
                request.a, request.b
            ));
        }

        let tan_half = (theta / 2.0).tan();
        let sin_half = (theta / 2.0).sin();
        let tangent_distance = radius / tan_half;
        let (len_a, len_b) = (line_length(&a.params), line_length(&b.params));
        // Using a side up exactly is allowed within the topology merge
        // tolerance; the side is deleted, not left with a zero-length run.
        if tangent_distance > len_a + TOL_TOPOLOGY_MERGE
            || tangent_distance > len_b + TOL_TOPOLOGY_MERGE
        {
            let shorter = if len_a <= len_b { a } else { b };
            let max_radius = line_length(&shorter.params) * tan_half;
            return Err(format!(
                "{place}: radius {} is too large for line \"{}\"; the greatest radius is {}",
                rounded_text(radius),
                shorter.id,
                rounded_text(max_radius)
            ));
        }

        // The material probe decides whether the corner is convex or concave,
        // and refuses a line that is not a boundary at all. The applier does
        // not store the side, so only the refusals matter here.
        if request.side.is_none() {
            let n_a = material_normal(&a.params, &segments, eps);
            let n_b = material_normal(&b.params, &segments, eps);
            if matches!(n_a, Material::Ambiguous) || matches!(n_b, Material::Ambiguous) {
                let bad = if matches!(n_a, Material::Ambiguous) {
                    a
                } else {
                    b
                };
                return Err(format!(
                    "{place}: line \"{}\" has material on both sides, so its material side is ambiguous",
                    bad.id
                ));
            }
            if let (Material::Normal(n_a), Material::Normal(n_b)) = (n_a, n_b) {
                let dot = n_a[0] * n_b[0] + n_a[1] * n_b[1];
                if dot <= -1.0 + 1e-9 {
                    return Err(format!(
                        "{place}: sides \"{}\" and \"{}\" are straight; there is no corner",
                        request.a, request.b
                    ));
                }
            }
        }

        let ta = add(corner_point, mul(u_a, tangent_distance));
        let tb = add(corner_point, mul(u_b, tangent_distance));
        let Some(bisector) = norm(add(u_a, u_b)) else {
            return Err(format!(
                "{place}: the corner has no bisector; the sides are straight"
            ));
        };
        let center_distance = radius / sin_half;
        let center = add(corner_point, mul(bisector, center_distance));

        let deg = 180.0 / std::f64::consts::PI;
        let angle_ta = (ta[1] - center[1]).atan2(ta[0] - center[0]) * deg;
        let angle_tb = (tb[1] - center[1]).atan2(tb[0] - center[0]) * deg;
        let a_ta = ((angle_ta % 360.0) + 360.0) % 360.0;
        let a_tb = ((angle_tb % 360.0) + 360.0) % 360.0;
        let span_ab = ((a_tb - a_ta) + 360.0) % 360.0;
        let sweep_deg = 180.0 - theta * deg;
        let start_is_ta = if (span_ab - sweep_deg).abs() <= 1e-6 {
            true
        } else if ((360.0 - span_ab) - sweep_deg).abs() <= 1e-6 {
            false
        } else {
            return Err(format!(
                "{place}: the tangent points do not admit the expected {} degree sweep",
                rounded_text(sweep_deg)
            ));
        };
        let start_angle = if start_is_ta { a_ta } else { a_tb };
        let a0 = ((start_angle % 360.0) + 360.0) % 360.0;
        let a1 = a0 + sweep_deg;
        let r = round_stored;
        planned.push((
            FilletGeometry {
                a: request.a.clone(),
                a_vertex: request.a_vertex.clone(),
                b: request.b.clone(),
                b_vertex: request.b_vertex.clone(),
                corner: [r(corner_point[0]), r(corner_point[1])],
                center: [r(center[0]), r(center[1])],
                radius: r(radius),
                ta: [r(ta[0]), r(ta[1])],
                tb: [r(tb[0]), r(tb[1])],
                tangent_distance: r(tangent_distance),
                arc: [r(center[0]), r(center[1]), r(radius), r(a0), r(a1)],
                arc_start: if start_is_ta { "start" } else { "end" },
                arc_end: if start_is_ta { "end" } else { "start" },
                construction: a.construction && b.construction,
            },
            1.0 / tan_half,
        ));
    }

    // Two corners may trim the two ends of one line; the pair must still leave
    // a segment. Insertion order, as the TypeScript `Map` iterated.
    let mut per_line: Vec<(String, f64, usize)> = Vec::new();
    for (index, (geometry, cot)) in planned.iter().enumerate() {
        for id in [&geometry.a, &geometry.b] {
            match per_line.iter_mut().find(|(held, _, _)| held == id) {
                Some(record) => {
                    record.1 += cot;
                    record.2 = index;
                }
                None => per_line.push((id.clone(), 0.0 + cot, index)),
            }
        }
    }
    for (id, sum_cotangent, index) in &per_line {
        let Some(side) = by_id(id) else {
            continue;
        };
        let length = line_length(&side.params);
        if radius * sum_cotangent > length + TOL_TOPOLOGY_MERGE {
            let max_radius = length / sum_cotangent;
            return Err(format!(
                "corner {index}: radius {} is too large for line \"{id}\"; the two fillets on it would leave no segment, and the greatest radius is {}",
                rounded_text(radius),
                rounded_text(max_radius)
            ));
        }
    }
    Ok(planned.into_iter().map(|(geometry, _)| geometry).collect())
}

/// The sides the planner reads: every entity row, with its projection hold.
pub(crate) fn corner_sides<'a>(
    entities: &'a [Value],
    initial: Option<&Map<String, Value>>,
    held_by_projection: &BTreeSet<String>,
) -> Vec<CornerSide<'a>> {
    entities
        .iter()
        .filter_map(Value::as_object)
        .map(|row| {
            let id = row.get("id").and_then(Value::as_str).unwrap_or("");
            CornerSide {
                id,
                kind: row.get("kind").and_then(Value::as_str).unwrap_or(""),
                kind_text: super::pieces::kind_text(row),
                params: super::copy_math::params_of(initial.and_then(|initial| initial.get(id))),
                construction: row.get("construction") == Some(&Value::Bool(true)),
                held_by_projection: held_by_projection.contains(id),
            }
        })
        .collect()
}
