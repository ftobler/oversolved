//! The angular dimension's stored value.
//!
//! An angle edit types the number the label shows for the wedge it already
//! sits in. The two crossing lines carve the plane into four wedges: two
//! subtend theta (the stored constraint value) and two subtend its supplement.
//! A label in a supplement quadrant must display, and edit against,
//! `180 - value`. This is the applier half of `dimensionNaturalValue.ts`,
//! narrowed to the geometry an angle row names (two lines or arcs).

use serde_json::{Map, Value};

const RAD: f64 = std::f64::consts::PI / 180.0;
const PARALLEL_CROSS_EPS: f64 = 1e-6;

/// One segment's endpoints, in the order the renderer reads them.
type Segment = ([f64; 2], [f64; 2]);

/// The stored theta an angle edit lands on, or None when the render has no
/// angle wedge (a missing operand, or parallel lines, which render as a
/// perpendicular distance). The caller then stores the typed value unchanged.
pub(crate) fn stored_theta(
    constraint: &Map<String, Value>,
    value: f64,
    initial: Option<&Map<String, Value>>,
    entities: Option<&Vec<Value>>,
) -> Option<f64> {
    if constraint.get("kind").and_then(Value::as_str) != Some("angle") {
        return None;
    }
    let a = entity_ref(constraint.get("a")?)?;
    let b = entity_ref(constraint.get("b")?)?;
    let ea = segment_of(&a, initial, entities)?;
    let eb = segment_of(&b, initial, entities)?;
    if segments_are_parallel(ea, eb) {
        return None;
    }
    let pos = constraint
        .get("pos")
        .and_then(Value::as_array)
        .and_then(|pair| {
            let x = pair.first()?.as_f64()?;
            let y = pair.get(1)?.as_f64()?;
            (x.is_finite() && y.is_finite()).then_some([x, y])
        });
    let is_supplement = compute_angle_dimension(ea, eb, pos).is_supplement;
    Some(if is_supplement { 180.0 - value } else { value })
}

/// A stored constraint operand as the entity id it names: `$eid`, or the
/// feature-qualified `entity:<sketch>:<eid>` spelling.
fn entity_ref(reference: &Value) -> Option<String> {
    let text = reference.as_str()?;
    if let Some(rest) = text.strip_prefix('$') {
        return Some(rest.to_string());
    }
    let parts: Vec<&str> = text.split(':').collect();
    if parts.first() == Some(&"entity") && parts.len() >= 3 && !parts[2].is_empty() {
        return Some(parts[2].to_string());
    }
    None
}

/// An entity's stored geometry as a start/end segment. Only the kinds an angle
/// row can name (line, arc) resolve; a circle or spline has no pair of rays.
fn segment_of(
    entity_id: &str,
    initial: Option<&Map<String, Value>>,
    entities: Option<&Vec<Value>>,
) -> Option<Segment> {
    let kind = entities?
        .iter()
        .filter_map(Value::as_object)
        .find(|row| row.get("id").and_then(Value::as_str) == Some(entity_id))?
        .get("kind")
        .and_then(Value::as_str)?;
    let params: Vec<f64> = initial
        .and_then(|map| map.get(entity_id))
        .and_then(Value::as_array)
        .map(|values| values.iter().filter_map(Value::as_f64).collect())
        .unwrap_or_default();
    let at = |index: usize| params.get(index).copied().unwrap_or(0.0);
    match kind {
        "line" => Some(([at(0), at(1)], [at(2), at(3)])),
        "arc" => {
            let (cx, cy, r) = (at(0), at(1), at(2));
            let point = |angle: f64| [cx + r * (angle * RAD).cos(), cy + r * (angle * RAD).sin()];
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
    let na = ax.hypot(ay);
    let nb = bx.hypot(by);
    if na == 0.0 || nb == 0.0 {
        return false;
    }
    (ax * by - ay * bx).abs() / (na * nb) <= PARALLEL_CROSS_EPS
}

struct AngleGeometry {
    is_supplement: bool,
}

fn shorter_span(a0: f64, a1: f64) -> f64 {
    let mut span = ((a1 - a0) % 360.0 + 360.0) % 360.0;
    if span > 180.0 {
        span -= 360.0;
    }
    span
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

fn compute_angle_dimension(a: Segment, b: Segment, pos: Option<[f64; 2]>) -> AngleGeometry {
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

    let is_supplement = match pos {
        Some([px, py]) => {
            let label_angle = py.atan2(px) / RAD;
            let (_, _, supplement) = choose_wedge(dir_a, dir_b, label_angle);
            supplement
        }
        None => {
            let target = geo_ray_a + shorter_span(geo_ray_a, geo_ray_b) / 2.0;
            let (_, _, supplement) = choose_wedge(dir_a, dir_b, target);
            supplement
        }
    };
    AngleGeometry { is_supplement }
}
