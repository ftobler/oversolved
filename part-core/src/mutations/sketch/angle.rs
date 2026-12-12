//! The angular dimension's stored value (`angleStoredValue`).
//!
//! An angle edit types the number the label shows for the wedge it already
//! sits in. The two crossing lines carve the plane into four wedges: two
//! subtend theta (the stored constraint value) and two subtend its supplement.
//! A label in a supplement quadrant must display, and edit against,
//! `180 - value`. A fresh label (`add_constraint` with no `pos`) has no wedge
//! of its own: the typed number picks the one nearest the drawn corner, and the
//! answer carries the `pos` that places the label there.
//!
//! The geometry is read the way `unflattenGeometry` plus the angle branch of
//! `computeConstraintRender` read it, so the JavaScript arithmetic order is kept
//! (`/ RAD` in the dimension logic, `* DEG` in the wedge helpers).

use serde_json::{Map, Value};

use crate::load::tables::resolve_vertex_ref;

use super::copy_math::js_hypot;

const RAD: f64 = std::f64::consts::PI / 180.0;
const DEG: f64 = 180.0 / std::f64::consts::PI;
const PARALLEL_CROSS_EPS: f64 = 1e-6;

type Point = [f64; 2];

/// One segment's endpoints, in the order the renderer reads them.
type Segment = (Point, Point);

/// What the document stores for an angle value: theta, plus a label offset
/// when a fresh label lands in a supplement wedge.
pub(crate) struct AngleStored {
    pub theta: f64,
    pub pos: Option<Point>,
}

/// `set_constraint_value`'s reading: the stored theta an edit lands on for an
/// existing row, or None when the render has no angle wedge.
pub(crate) fn stored_theta(
    constraint: &Map<String, Value>,
    value: f64,
    feature: &Map<String, Value>,
) -> Option<f64> {
    let (_, placed) = constraint_geometry(constraint, feature)?;
    Some(if placed.is_supplement {
        180.0 - value
    } else {
        value
    })
}

/// Whether an existing angle row's label sits in a supplement quadrant. A text
/// value stores `180 - value` as theta through this flag instead of converting
/// at write time, which would lose what the user typed.
pub(crate) fn stored_supplement(
    constraint: &Map<String, Value>,
    feature: &Map<String, Value>,
) -> Option<bool> {
    let (_, placed) = constraint_geometry(constraint, feature)?;
    Some(placed.is_supplement)
}

/// The row's label offset and the wedge it reads, or None when the row is not
/// an angle over two drawable segments.
fn constraint_geometry(
    constraint: &Map<String, Value>,
    feature: &Map<String, Value>,
) -> Option<(Option<Point>, AngleGeometry)> {
    if constraint.get("kind").and_then(Value::as_str) != Some("angle") {
        return None;
    }
    let (p1, p2) = render_segment(feature, constraint.get("a")?)?;
    let (p3, p4) = render_segment(feature, constraint.get("b")?)?;
    if segments_are_parallel((p1, p2), (p3, p4)) {
        return None;
    }
    let pos = constraint
        .get("pos")
        .and_then(Value::as_array)
        .and_then(|pair| Some([pair.first()?.as_f64()?, pair.get(1)?.as_f64()?]));
    let label_pos = pos.filter(|pos| pos[0].is_finite() && pos[1].is_finite());
    Some((
        label_pos,
        compute_angle_dimension((p1, p2), (p3, p4), label_pos),
    ))
}

/// `angleStoredValue` over the row's `a`/`b` operands. None when they do not
/// resolve to two non-parallel lines or arcs.
pub(crate) fn angle_stored_value(
    a: Option<&Value>,
    b: Option<&Value>,
    value: f64,
    feature: &Map<String, Value>,
    pos: Option<Point>,
    new_label: bool,
) -> Option<AngleStored> {
    let (p1, p2) = render_segment(feature, a?)?;
    let (p3, p4) = render_segment(feature, b?)?;
    if segments_are_parallel((p1, p2), (p3, p4)) {
        return None;
    }
    let label_pos = pos.filter(|pos| pos[0].is_finite() && pos[1].is_finite());
    let placed = compute_angle_dimension((p1, p2), (p3, p4), label_pos);
    if !new_label || label_pos.is_some() {
        let theta = if placed.is_supplement {
            180.0 - value
        } else {
            value
        };
        return Some(AngleStored { theta, pos: None });
    }
    let theta0 = line_pair_angle(p1, p2, p3, p4);
    let supplement = 180.0 - value;
    if (supplement - theta0).abs() < (value - theta0).abs() {
        let label_angle = nearest_supplement_bisector(p1, p2, p3, p4, &placed);
        let rad = label_angle * (std::f64::consts::PI / 180.0);
        return Some(AngleStored {
            theta: supplement,
            pos: Some([placed.arc_r * rad.cos(), placed.arc_r * rad.sin()]),
        });
    }
    Some(AngleStored {
        theta: value,
        pos: None,
    })
}

/// The entity kinds `unflattenGeometry` keeps in the sketch map.
fn is_unflattened_kind(kind: &str) -> bool {
    matches!(
        kind,
        "line" | "circle" | "arc" | "ellipse" | "spline" | "fit_spline" | "point"
    )
}

/// `params[i] || 0` over a stored params block.
fn param_or_zero(params: Option<&Value>, index: usize) -> f64 {
    match params
        .and_then(Value::as_array)
        .and_then(|list| list.get(index))
    {
        Some(Value::Number(n)) => n.as_f64().filter(|n| *n != 0.0).unwrap_or(0.0),
        _ => 0.0,
    }
}

/// One operand's start/end in the unflattened sketch: a line, or an arc's
/// endpoints. Any other kind (and a missing entity) has no rays.
fn render_segment(feature: &Map<String, Value>, reference: &Value) -> Option<Segment> {
    let mut known = std::collections::BTreeSet::new();
    let mut kind_by_id = std::collections::BTreeMap::new();
    for row in super::constraint_problems::entity_rows(feature) {
        let (Some(id), Some(kind)) = (
            row.get("id").and_then(Value::as_str),
            row.get("kind").and_then(Value::as_str),
        ) else {
            continue;
        };
        if is_unflattened_kind(kind) {
            known.insert(id.to_string());
            kind_by_id.insert(id.to_string(), kind.to_string());
        }
    }
    // `normalizeRef`: a dict ref passes through as given, a string resolves.
    let entity = match reference {
        Value::String(text) => resolve_vertex_ref(&known, reference)
            .map(|resolved| resolved.entity)
            .or_else(|| (text == "@builtin_origin").then(|| text.clone()))?,
        Value::Object(map) => map.get("entity")?.as_str()?.to_string(),
        _ => return None,
    };
    let kind = kind_by_id.get(&entity)?;
    let params = feature
        .get("initial")
        .and_then(|initial| initial.get(&entity));
    // A missing block reads the registry's zero defaults.
    let at = |index: usize| param_or_zero(params.filter(|p| !p.is_null()), index);
    match kind.as_str() {
        "line" => Some(([at(0), at(1)], [at(2), at(3)])),
        "arc" => {
            let (cx, cy, r) = (at(0), at(1), at(2));
            let point = |angle: f64| {
                let rad = (angle * std::f64::consts::PI) / 180.0;
                [cx + r * rad.cos(), cy + r * rad.sin()]
            };
            Some((point(at(3)), point(at(4))))
        }
        _ => None,
    }
}

fn segments_are_parallel(a: Segment, b: Segment) -> bool {
    let ax = a.1[0] - a.0[0];
    let ay = a.1[1] - a.0[1];
    let bx = b.1[0] - b.0[0];
    let by = b.1[1] - b.0[1];
    let na = js_hypot(ax, ay);
    let nb = js_hypot(bx, by);
    if na == 0.0 || nb == 0.0 {
        return false;
    }
    (ax * by - ay * bx).abs() / (na * nb) <= PARALLEL_CROSS_EPS
}

/// `linePairAngle`: the unsigned angle between the stored directions.
fn line_pair_angle(p1: Point, p2: Point, p3: Point, p4: Point) -> f64 {
    let (d1x, d1y) = (p2[0] - p1[0], p2[1] - p1[1]);
    let (d2x, d2y) = (p4[0] - p3[0], p4[1] - p3[1]);
    let dot = d1x * d2x + d1y * d2y;
    let cross = d1x * d2y - d1y * d2x;
    cross.abs().atan2(dot) * DEG
}

/// `nearestSupplementBisector`: the supplement wedge on the drawn corner's side.
fn nearest_supplement_bisector(
    p1: Point,
    p2: Point,
    p3: Point,
    p4: Point,
    base: &AngleGeometry,
) -> f64 {
    let dir_a = (p2[1] - p1[1]).atan2(p2[0] - p1[0]) * DEG;
    let dir_b = (p4[1] - p3[1]).atan2(p4[0] - p3[0]) * DEG;
    let first = dir_a + 180.0 + shorter_span(dir_a + 180.0, dir_b) / 2.0;
    let second = first + 180.0;
    let distance = |angle: f64| shorter_span(base.label_angle_deg, angle).abs();
    if distance(first) <= distance(second) {
        first
    } else {
        second
    }
}

struct AngleGeometry {
    arc_r: f64,
    label_angle_deg: f64,
    is_supplement: bool,
}

fn shorter_span(a0: f64, a1: f64) -> f64 {
    let mut span = ((a1 - a0) % 360.0 + 360.0) % 360.0;
    if span > 180.0 {
        span -= 360.0;
    }
    span
}

/// JavaScript's `x || 1e-6` for a computed radius: zero and NaN fall back.
fn or_tiny(value: f64) -> f64 {
    if value == 0.0 || value.is_nan() {
        1e-6
    } else {
        value
    }
}

/// JavaScript's `Math.min` of two numbers: NaN wins.
fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.min(b)
    }
}

/// The wedge the label sits in, and whether it subtends the supplement.
fn choose_wedge(dir_a: f64, dir_b: f64, target: f64) -> (f64, f64, bool) {
    let normalize = |angle: f64| (angle % 360.0 + 360.0) % 360.0;
    let rays = [dir_a, dir_b, dir_a + 180.0, dir_b + 180.0];
    let t = normalize(target);
    let mut lo_index = 0;
    let mut lo_best = f64::INFINITY;
    for (index, ray) in rays.iter().enumerate() {
        let distance = normalize(t - ray);
        if distance < lo_best {
            lo_best = distance;
            lo_index = index;
        }
    }
    let mut hi_index = 0;
    let mut hi_best = f64::INFINITY;
    for (index, ray) in rays.iter().enumerate() {
        if index == lo_index {
            continue;
        }
        let distance = normalize(ray - rays[lo_index]);
        if distance < hi_best {
            hi_best = distance;
            hi_index = index;
        }
    }
    let is_a = |index: usize| index == 0 || index == 2;
    let (a0, a1) = if is_a(lo_index) {
        (rays[lo_index], rays[hi_index])
    } else {
        (rays[hi_index], rays[lo_index])
    };
    let (p0, p1) = if lo_index < hi_index {
        (lo_index, hi_index)
    } else {
        (hi_index, lo_index)
    };
    let is_theta = (p0 == 0 && p1 == 1) || (p0 == 2 && p1 == 3);
    (a0, a1, !is_theta)
}

/// Whether an angle label at `pos` shows the supplement of the line pair's
/// angle (`computeAngleDimension(...).isSupplement`), for the fillet's
/// restated corner angle.
pub(crate) fn label_is_supplement(a: Segment, b: Segment, pos: Point) -> bool {
    compute_angle_dimension(a, b, Some(pos)).is_supplement
}

/// `computeAngleDimension`, narrowed to the fields the stored value reads.
fn compute_angle_dimension(a: Segment, b: Segment, pos: Option<Point>) -> AngleGeometry {
    let ([ax1, ay1], [ax2, ay2]) = a;
    let ([bx1, by1], [bx2, by2]) = b;
    let dax = ax2 - ax1;
    let day = ay2 - ay1;
    let dbx = bx2 - bx1;
    let dby = by2 - by1;

    // The vertex is the crossing of the two infinite lines (Cramer's rule).
    let cross = dax * dby - day * dbx;
    let (vx, vy) = if cross.abs() > 1e-10 {
        let t = ((bx1 - ax1) * dby - (by1 - ay1) * dbx) / cross;
        (ax1 + t * dax, ay1 + t * day)
    } else {
        ((ax2 + bx1) / 2.0, (ay2 + by1) / 2.0)
    };

    let dir_a = day.atan2(dax) / RAD;
    let dir_b = dby.atan2(dbx) / RAD;
    let (mid_ax, mid_ay) = ((ax1 + ax2) / 2.0, (ay1 + ay2) / 2.0);
    let (mid_bx, mid_by) = ((bx1 + bx2) / 2.0, (by1 + by2) / 2.0);
    let geo_ray_a = (mid_ay - vy).atan2(mid_ax - vx) / RAD;
    let geo_ray_b = (mid_by - vy).atan2(mid_bx - vx) / RAD;

    match pos {
        Some([px, py]) => {
            let label_angle = py.atan2(px) / RAD;
            let (_, _, is_supplement) = choose_wedge(dir_a, dir_b, label_angle);
            AngleGeometry {
                arc_r: or_tiny(js_hypot(px, py)),
                label_angle_deg: label_angle,
                is_supplement,
            }
        }
        None => {
            let target = geo_ray_a + shorter_span(geo_ray_a, geo_ray_b) / 2.0;
            let (a0, a1, is_supplement) = choose_wedge(dir_a, dir_b, target);
            let d_a = js_hypot(mid_ax - vx, mid_ay - vy);
            let d_b = js_hypot(mid_bx - vx, mid_by - vy);
            AngleGeometry {
                arc_r: or_tiny(js_min(d_a, d_b)),
                label_angle_deg: a0 + shorter_span(a0, a1) / 2.0,
                is_supplement,
            }
        }
    }
}
