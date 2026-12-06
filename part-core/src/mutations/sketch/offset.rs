//! `apply_offset`: clone each source at a distance and tie the copy to it with
//! only a geometric relation (`parallel` for a line, `concentric` for a circle
//! or arc), then rebuild the selection's corners on the copies.
//!
//! A port of `applyAddOffset` in `utils/yamlMutations/sketchSugar.ts` and of
//! the corner half of `utils/geometry/offsetProfile.ts` (which stays for its
//! own unit tests). The side rule, `offsetSidePlan` in
//! `utils/geometry/offsetSide.ts`, needs the even-odd profile probe the
//! viewport shares, so the TypeScript adapter computes it and the payload
//! carries its per-source factors; a native caller without them gets the
//! per-entity seed rule.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{Map, Value};

use doc_core::refusal::Refusal;

use crate::load::tables::resolve_vertex_ref;
use crate::mutations::defs::{rounded, truthy};
use crate::mutations::round_stored;

use super::add_constraint::{add_constraint, warn, AddEnv, ConstraintAdd};
use super::copy_math::{js_hypot, js_max, params_of};
use super::ids::mint_entity_id;
use super::inferred_points::{constraint_list, entity_list};
use super::{find_sketch, find_sketch_mut, materialize};

type Point = [f64; 2];

/// `TOL_TOPOLOGY_MERGE`: the area builder's endpoint weld distance.
const TOL_TOPOLOGY_MERGE: f64 = 1e-5;
/// `TOL_MOVE_FACE_TANGENT`: the G1 test the 3D tangent chain uses.
const TOL_MOVE_FACE_TANGENT: f64 = 1e-3;
/// A miter may extend an arc past an authored end by at most a quarter turn.
const MAX_ARC_MITER_EXTENSION_DEG: f64 = 90.0;

/// One stored slot, NaN past the end (an `undefined` read in the applier).
fn at(params: &[f64], index: usize) -> f64 {
    params.get(index).copied().unwrap_or(f64::NAN)
}

/// `offsetSeed`: the source moved by `distance`. A positive distance moves a
/// line along the left normal of its start -> end direction and grows a
/// circle or arc; a spline or ellipse is copied at source. None for a
/// zero-length line, which has no normal.
fn offset_seed(kind: Option<&str>, p: &[f64], distance: f64) -> Option<Vec<f64>> {
    match kind {
        Some("line") => {
            let dx = at(p, 2) - at(p, 0);
            let dy = at(p, 3) - at(p, 1);
            let length = js_hypot(dx, dy);
            if length < 1e-9 {
                return None;
            }
            let nx = -dy / length;
            let ny = dx / length;
            Some(vec![
                at(p, 0) + distance * nx,
                at(p, 1) + distance * ny,
                at(p, 2) + distance * nx,
                at(p, 3) + distance * ny,
            ])
        }
        Some("circle") => Some(vec![
            at(p, 0),
            at(p, 1),
            js_max(&[1e-6, at(p, 2) + distance]),
        ]),
        Some("arc") => Some(vec![
            at(p, 0),
            at(p, 1),
            js_max(&[1e-6, at(p, 2) + distance]),
            at(p, 3),
            at(p, 4),
        ]),
        _ => Some(p.to_vec()),
    }
}

// ─── corner discovery ───

#[derive(Clone, Debug, PartialEq)]
struct VertexRef {
    entity_id: String,
    vertex_key: String,
}

#[derive(Clone, Debug, PartialEq)]
struct Corner {
    a: VertexRef,
    b: VertexRef,
}

/// `parseVertexRef`: a vertex (never a whole curve) of a known entity.
fn parse_vertex_ref(reference: &Value, known: &BTreeSet<String>) -> Option<VertexRef> {
    let resolved = resolve_vertex_ref(known, reference)?;
    Some(VertexRef {
        entity_id: resolved.entity,
        vertex_key: resolved.point?,
    })
}

/// `offsetCorners`: the `coincident` rows joining vertices of two distinct
/// selected entities.
fn offset_corners(known: &BTreeSet<String>, constraints: &[Value]) -> Vec<Corner> {
    let mut corners = Vec::new();
    for c in constraints {
        if c.get("kind").and_then(Value::as_str) != Some("coincident") {
            continue;
        }
        let side = |key: &str| parse_vertex_ref(c.get(key).unwrap_or(&Value::Null), known);
        let (Some(a), Some(b)) = (side("a"), side("b")) else {
            continue;
        };
        if a.entity_id == b.entity_id {
            continue;
        }
        corners.push(Corner { a, b });
    }
    corners
}

/// `endpointVertices`: the curve ends of a line, cubic spline or arc. A
/// circle has none, and an ellipse's keys are axis ends, not curve ends.
fn endpoint_vertices(kind: Option<&str>, params: &[f64]) -> Vec<(&'static str, Point)> {
    match kind {
        Some("line") => vec![
            ("start", [at(params, 0), at(params, 1)]),
            ("end", [at(params, 2), at(params, 3)]),
        ],
        Some("spline") => vec![
            ("start", [at(params, 0), at(params, 1)]),
            ("end", [at(params, 6), at(params, 7)]),
        ],
        Some("arc") => {
            let (cx, cy, r) = (at(params, 0), at(params, 1), at(params, 2));
            let start = (at(params, 3) * std::f64::consts::PI) / 180.0;
            let end = (at(params, 4) * std::f64::consts::PI) / 180.0;
            vec![
                ("start", [cx + r * start.cos(), cy + r * start.sin()]),
                ("end", [cx + r * end.cos(), cy + r * end.sin()]),
            ]
        }
        _ => Vec::new(),
    }
}

/// `vertexPoint`.
fn vertex_point(kind: Option<&str>, params: &[f64], vertex_key: &str) -> Option<Point> {
    endpoint_vertices(kind, params)
        .into_iter()
        .find(|(key, _)| *key == vertex_key)
        .map(|(_, point)| point)
}

/// `coordinateCorners`: endpoints of two distinct selected entities within
/// the weld tolerance, in entity row order.
fn coordinate_corners(
    entities: &[Value],
    initial: Option<&Map<String, Value>>,
    known: &BTreeSet<String>,
) -> Vec<Corner> {
    let mut vertices: Vec<(String, &'static str, Point)> = Vec::new();
    for entity in entities {
        let Some(id) = entity.get("id").and_then(Value::as_str) else {
            continue;
        };
        if !known.contains(id) {
            continue;
        }
        let Some(stored) = initial.and_then(|map| map.get(id)).filter(|v| truthy(v)) else {
            continue;
        };
        let kind = entity.get("kind").and_then(Value::as_str);
        for (key, point) in endpoint_vertices(kind, &params_of(Some(stored))) {
            // A NaN coordinate would compare as "within tolerance".
            if !point[0].is_finite() || !point[1].is_finite() {
                continue;
            }
            vertices.push((id.to_string(), key, point));
        }
    }
    let mut corners = Vec::new();
    for (i, a) in vertices.iter().enumerate() {
        for b in &vertices[i + 1..] {
            if a.0 == b.0 {
                continue;
            }
            if js_hypot(a.2[0] - b.2[0], a.2[1] - b.2[1]) > TOL_TOPOLOGY_MERGE {
                continue;
            }
            corners.push(Corner {
                a: VertexRef {
                    entity_id: a.0.clone(),
                    vertex_key: a.1.to_string(),
                },
                b: VertexRef {
                    entity_id: b.0.clone(),
                    vertex_key: b.1.to_string(),
                },
            });
        }
    }
    corners
}

/// `uniqueCorners`: drop a second corner naming the same vertex pair, keyed as
/// the applier keyed it (the two `entity:key` words sorted by UTF-16 units).
fn unique_corners(corners: Vec<Corner>) -> Vec<Corner> {
    let mut seen = BTreeSet::new();
    let mut unique = Vec::new();
    for corner in corners {
        let mut pair = [
            format!("{}:{}", corner.a.entity_id, corner.a.vertex_key),
            format!("{}:{}", corner.b.entity_id, corner.b.vertex_key),
        ];
        pair.sort_by(|x, y| x.encode_utf16().cmp(y.encode_utf16()));
        if seen.insert(format!("{}|{}", pair[0], pair[1])) {
            unique.push(corner);
        }
    }
    unique
}

// ─── joint math ───

/// `lineIntersect`: the meeting point of two infinite lines, None when they
/// are near-parallel (judged on the angle, not the raw cross product).
fn line_intersect(a: &[f64], b: &[f64]) -> Option<Point> {
    let (ux, uy) = (at(a, 2) - at(a, 0), at(a, 3) - at(a, 1));
    let (vx, vy) = (at(b, 2) - at(b, 0), at(b, 3) - at(b, 1));
    let lu = js_hypot(ux, uy);
    let lv = js_hypot(vx, vy);
    if lu < 1e-9 || lv < 1e-9 {
        return None;
    }
    let denom = ux * vy - uy * vx;
    if denom.abs() / (lu * lv) < 1e-6 {
        return None;
    }
    let (wx, wy) = (at(b, 0) - at(a, 0), at(b, 1) - at(a, 1));
    let t = (wx * vy - wy * vx) / denom;
    Some([at(a, 0) + t * ux, at(a, 1) + t * uy])
}

/// `lineVertexIndices`.
fn line_vertex_indices(vertex_key: &str) -> Option<(usize, usize)> {
    match vertex_key {
        "start" => Some((0, 1)),
        "end" => Some((2, 3)),
        _ => None,
    }
}

/// `endpointTangent`: the unit tangent line at a line or arc end.
fn endpoint_tangent(kind: Option<&str>, params: &[f64], vertex_key: &str) -> Option<Point> {
    if vertex_key != "start" && vertex_key != "end" {
        return None;
    }
    match kind {
        Some("line") => {
            let dx = at(params, 2) - at(params, 0);
            let dy = at(params, 3) - at(params, 1);
            let length = js_hypot(dx, dy);
            if length < 1e-9 {
                return None;
            }
            Some([dx / length, dy / length])
        }
        Some("arc") => {
            let deg = at(params, if vertex_key == "start" { 3 } else { 4 });
            if !deg.is_finite() {
                return None;
            }
            let theta = (deg * std::f64::consts::PI) / 180.0;
            Some([-theta.sin(), theta.cos()])
        }
        _ => None,
    }
}

/// `tangentCorner`: the two source tangents agree as lines.
fn tangent_corner(a: (Option<&str>, &[f64], &str), b: (Option<&str>, &[f64], &str)) -> bool {
    let (Some(ua), Some(ub)) = (
        endpoint_tangent(a.0, a.1, a.2),
        endpoint_tangent(b.0, b.1, b.2),
    ) else {
        return false;
    };
    (ua[0] * ub[1] - ua[1] * ub[0]).abs() <= TOL_MOVE_FACE_TANGENT
}

/// `lineCircleIntersect`.
fn line_circle_intersect(line: &[f64], cx: f64, cy: f64, r: f64) -> Vec<Point> {
    let dx = at(line, 2) - at(line, 0);
    let dy = at(line, 3) - at(line, 1);
    let length = js_hypot(dx, dy);
    if length < 1e-9 || r.is_nan() || r <= 0.0 {
        return Vec::new();
    }
    let (ux, uy) = (dx / length, dy / length);
    let (fx, fy) = (at(line, 0) - cx, at(line, 1) - cy);
    let b = fx * ux + fy * uy;
    let c = fx * fx + fy * fy - r * r;
    let disc = b * b - c;
    if disc < 0.0 {
        return Vec::new();
    }
    let root = js_max(&[0.0, disc]).sqrt();
    let ts = if root < 1e-12 {
        vec![-b]
    } else {
        vec![-b - root, -b + root]
    };
    ts.into_iter()
        .map(|t| [at(line, 0) + t * ux, at(line, 1) + t * uy])
        .collect()
}

/// `circleCircleIntersect`.
fn circle_circle_intersect(a: [f64; 3], b: [f64; 3]) -> Vec<Point> {
    let [ax, ay, ar] = a;
    let [bx, by, br] = b;
    let (dx, dy) = (bx - ax, by - ay);
    let d = js_hypot(dx, dy);
    if d < 1e-9 || ar.is_nan() || ar <= 0.0 || br.is_nan() || br <= 0.0 {
        return Vec::new();
    }
    if d > ar + br + 1e-9 || d < (ar - br).abs() - 1e-9 {
        return Vec::new();
    }
    let a_len = (ar * ar - br * br + d * d) / (2.0 * d);
    let h = js_max(&[0.0, ar * ar - a_len * a_len]).sqrt();
    let (ux, uy) = (dx / d, dy / d);
    let (mx, my) = (ax + a_len * ux, ay + a_len * uy);
    if h < 1e-12 {
        return vec![[mx, my]];
    }
    vec![[mx - h * uy, my + h * ux], [mx + h * uy, my - h * ux]]
}

/// `nearestPoint`: the root closest to `near`, the first on a tie.
fn nearest_point(points: &[Point], near: Point) -> Option<Point> {
    let mut best = None;
    let mut best_d = f64::INFINITY;
    for p in points {
        let d = js_hypot(p[0] - near[0], p[1] - near[1]);
        if d < best_d {
            best_d = d;
            best = Some(*p);
        }
    }
    best
}

/// `ccwSpanDeg`: the CCW span from `from` to `to`, in [0, 360).
fn ccw_span_deg(from: f64, to: f64) -> f64 {
    (((to - from) % 360.0) + 360.0) % 360.0
}

/// `arcAngleKeepsSweep`: writing `deg` into one end keeps the stored CCW sweep
/// on the same side of the other end.
fn arc_angle_keeps_sweep(a0: f64, a1: f64, deg: f64, vertex_key: &str) -> bool {
    if !deg.is_finite() {
        return false;
    }
    let sweep = ccw_span_deg(a0, a1);
    if sweep == 0.0 {
        return false;
    }
    if vertex_key == "start" {
        if ccw_span_deg(deg, a1) == 0.0 {
            return false;
        }
        let inside = ccw_span_deg(a0, deg) <= sweep;
        let just_before = ccw_span_deg(deg, a0) <= MAX_ARC_MITER_EXTENSION_DEG;
        return inside || just_before;
    }
    if ccw_span_deg(a0, deg) == 0.0 {
        return false;
    }
    let inside = ccw_span_deg(deg, a1) <= sweep;
    let just_past = ccw_span_deg(a1, deg) <= MAX_ARC_MITER_EXTENSION_DEG;
    inside || just_past
}

// ─── reconnection ───

/// The live params block of one entity.
fn initial_params(feature: &Map<String, Value>, id: &str) -> Vec<f64> {
    params_of(feature.get("initial").and_then(|initial| initial.get(id)))
}

/// Write one already-rounded stored value into an entity's params block.
fn write_slot(feature: &mut Map<String, Value>, id: &str, index: usize, value: Value) {
    let Some(params) = feature
        .get_mut("initial")
        .and_then(|initial| initial.get_mut(id))
        .and_then(Value::as_array_mut)
    else {
        return;
    };
    while params.len() <= index {
        params.push(Value::Null);
    }
    params[index] = value;
}

/// `snapTangentJoint`: move the free line end onto the anchored arc end, so
/// the coincident authored next starts at the seed. Arc/arc keeps both seeds.
fn snap_tangent_joint(
    feature: &mut Map<String, Value>,
    a: (&str, Option<&str>, &str),
    b: (&str, Option<&str>, &str),
) {
    // ANCHORED_KINDS, of which only `arc` reaches an offset joint.
    let anchored =
        |kind: Option<&str>| matches!(kind, Some("arc" | "ellipse" | "ellipse_arc" | "fit_spline"));
    if anchored(a.1) && anchored(b.1) {
        return;
    }
    let (keeper, moved) = if anchored(b.1) { (b, a) } else { (a, b) };
    if moved.1 != Some("line") {
        return;
    }
    let Some(stored) = feature.get("initial") else {
        return;
    };
    if !stored.get(keeper.0).is_some_and(truthy) || !stored.get(moved.0).is_some_and(truthy) {
        return;
    }
    let keeper_params = initial_params(feature, keeper.0);
    let (Some(point), Some((ix, iy))) = (
        vertex_point(keeper.1, &keeper_params, keeper.2),
        line_vertex_indices(moved.2),
    ) else {
        return;
    };
    write_slot(feature, moved.0, ix, rounded(point[0]));
    write_slot(feature, moved.0, iy, rounded(point[1]));
}

/// The ids and kinds of one offset joint, source and clone side by side.
struct Joint<'c> {
    corner: &'c Corner,
    clone_a: &'c str,
    clone_b: &'c str,
    kind_a: Option<&'c str>,
    kind_b: Option<&'c str>,
}

fn coincident_on_clones(
    doc: &mut Value,
    feature_id: &str,
    joint: &Joint,
    env: &mut AddEnv,
) -> Result<(), Refusal> {
    let targets = vec![
        format!(
            "vertex:{feature_id}:{}:{}",
            joint.clone_a, joint.corner.a.vertex_key
        ),
        format!(
            "vertex:{feature_id}:{}:{}",
            joint.clone_b, joint.corner.b.vertex_key
        ),
    ];
    add_constraint(
        doc,
        feature_id,
        ConstraintAdd::plain("coincident", targets),
        env,
    )
    .map(|_| ())
}

/// `miterCurvedCorner`: seal a sharp line/arc or arc/arc joint at the
/// intersection of the two seeded offset curves nearest the authored joint.
/// Every write is validated first, so a miter that would cross an arc's other
/// end leaves the joint ungrafted rather than half trimmed.
fn miter_curved_corner(
    doc: &mut Value,
    feature_id: &str,
    joint: &Joint,
    seeds: &BTreeMap<String, Vec<f64>>,
    env: &mut AddEnv,
) -> Result<(), Refusal> {
    let (Some(seed_a), Some(seed_b)) = (seeds.get(joint.clone_a), seeds.get(joint.clone_b)) else {
        return Ok(());
    };
    let corner = joint.corner;
    let Some(feature) = find_sketch_mut(doc, feature_id) else {
        return Ok(());
    };
    let source_a = initial_params(feature, &corner.a.entity_id);
    let source_b = initial_params(feature, &corner.b.entity_id);
    let joint_a = vertex_point(joint.kind_a, &source_a, &corner.a.vertex_key);
    let joint_b = vertex_point(joint.kind_b, &source_b, &corner.b.vertex_key);
    let near = match (joint_a, joint_b) {
        (Some(a), Some(b)) => [(a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0],
        (Some(p), None) | (None, Some(p)) => p,
        (None, None) => return Ok(()),
    };
    let circle = |seed: &[f64]| [at(seed, 0), at(seed, 1), at(seed, 2)];
    let roots = match (joint.kind_a, joint.kind_b) {
        (Some("arc"), Some("arc")) => circle_circle_intersect(circle(seed_a), circle(seed_b)),
        (Some("line"), Some("line")) => return Ok(()),
        (Some("line"), _) => {
            line_circle_intersect(seed_a, at(seed_b, 0), at(seed_b, 1), at(seed_b, 2))
        }
        _ => line_circle_intersect(seed_b, at(seed_a, 0), at(seed_a, 1), at(seed_a, 2)),
    };
    let Some(miter) = nearest_point(&roots, near) else {
        return Ok(());
    };
    let point = [round_stored(miter[0]), round_stored(miter[1])];
    let sides = [
        (
            joint.kind_a,
            seed_a,
            joint.clone_a,
            corner.a.vertex_key.as_str(),
        ),
        (
            joint.kind_b,
            seed_b,
            joint.clone_b,
            corner.b.vertex_key.as_str(),
        ),
    ];
    let mut line_writes: Vec<(&str, usize, usize)> = Vec::new();
    let mut arc_writes: Vec<(&str, usize, f64)> = Vec::new();
    for (kind, seed, clone, key) in sides {
        if kind == Some("line") {
            let Some((ix, iy)) = line_vertex_indices(key) else {
                return Ok(());
            };
            line_writes.push((clone, ix, iy));
            continue;
        }
        if key != "start" && key != "end" {
            return Ok(());
        }
        // The other end may already be mitred for its own corner, so the sweep
        // reads the current angles while the circle comes from the seed.
        let current = initial_params(feature, clone);
        let deg =
            ((point[1] - at(seed, 1)).atan2(point[0] - at(seed, 0)) * 180.0) / std::f64::consts::PI;
        if !arc_angle_keeps_sweep(at(&current, 3), at(&current, 4), deg, key) {
            return Ok(());
        }
        arc_writes.push((clone, if key == "start" { 3 } else { 4 }, deg));
    }
    for (clone, ix, iy) in line_writes {
        write_slot(feature, clone, ix, rounded(point[0]));
        write_slot(feature, clone, iy, rounded(point[1]));
    }
    for (clone, index, deg) in arc_writes {
        write_slot(feature, clone, index, rounded(deg));
    }
    coincident_on_clones(doc, feature_id, joint, env)
}

/// `reconnectOffsetCorners`: rebuild every corner among the cloned sources on
/// their clones. Line/line is mitred on the seeded lines; a tangent line/arc
/// or arc/arc joint keeps a coincident plus a tangent; any other line/arc or
/// arc/arc joint is mitred on the offset curves. The seeds are snapshotted
/// before any trim so a shared line's second corner reads its untrimmed seed.
fn reconnect_offset_corners(
    doc: &mut Value,
    feature_id: &str,
    clone_of: &[(String, String)],
    kind_of: &[(String, Option<String>)],
    env: &mut AddEnv,
) -> Result<(), Refusal> {
    let Some(feature) = find_sketch(doc, feature_id) else {
        return Ok(());
    };
    let seeds: BTreeMap<String, Vec<f64>> = clone_of
        .iter()
        .map(|(_, clone)| (clone.clone(), initial_params(feature, clone)))
        .collect();
    let known: BTreeSet<String> = clone_of.iter().map(|(source, _)| source.clone()).collect();
    let mut corners = offset_corners(&known, constraint_list(feature));
    corners.extend(coordinate_corners(
        entity_list(feature),
        feature.get("initial").and_then(Value::as_object),
        &known,
    ));
    let corners = unique_corners(corners);
    let clone_for = |id: &str| {
        clone_of
            .iter()
            .find(|(source, _)| source == id)
            .map(|(_, clone)| clone.as_str())
    };
    let kind_for = |id: &str| {
        kind_of
            .iter()
            .find(|(source, _)| source == id)
            .and_then(|(_, kind)| kind.as_deref())
    };
    for corner in &corners {
        let (Some(clone_a), Some(clone_b)) = (
            clone_for(&corner.a.entity_id),
            clone_for(&corner.b.entity_id),
        ) else {
            continue;
        };
        let joint = Joint {
            corner,
            clone_a,
            clone_b,
            kind_a: kind_for(&corner.a.entity_id),
            kind_b: kind_for(&corner.b.entity_id),
        };
        let line_or_arc = |kind: Option<&str>| matches!(kind, Some("line" | "arc"));
        if joint.kind_a == Some("line") && joint.kind_b == Some("line") {
            let Some(ix) = line_intersect(&seeds[clone_a], &seeds[clone_b]) else {
                continue;
            };
            let (Some(ia), Some(ib)) = (
                line_vertex_indices(&corner.a.vertex_key),
                line_vertex_indices(&corner.b.vertex_key),
            ) else {
                continue;
            };
            let Some(feature) = find_sketch_mut(doc, feature_id) else {
                return Ok(());
            };
            write_slot(feature, clone_a, ia.0, rounded(ix[0]));
            write_slot(feature, clone_a, ia.1, rounded(ix[1]));
            write_slot(feature, clone_b, ib.0, rounded(ix[0]));
            write_slot(feature, clone_b, ib.1, rounded(ix[1]));
            coincident_on_clones(doc, feature_id, &joint, env)?;
        } else if line_or_arc(joint.kind_a) && line_or_arc(joint.kind_b) {
            // The SOURCE joint's tangents decide; a `tangent` at a sharp joint
            // would drag the sources.
            let Some(feature) = find_sketch_mut(doc, feature_id) else {
                return Ok(());
            };
            let stored = feature.get("initial");
            let has = |id: &str| stored.and_then(|map| map.get(id)).is_some_and(truthy);
            let tangent = has(&corner.a.entity_id)
                && has(&corner.b.entity_id)
                && tangent_corner(
                    (
                        joint.kind_a,
                        &initial_params(feature, &corner.a.entity_id),
                        &corner.a.vertex_key,
                    ),
                    (
                        joint.kind_b,
                        &initial_params(feature, &corner.b.entity_id),
                        &corner.b.vertex_key,
                    ),
                );
            if tangent {
                // Pin the clone ends together after snapping the free line
                // end onto the arc, the pair the fillet path writes.
                snap_tangent_joint(
                    feature,
                    (clone_a, joint.kind_a, &corner.a.vertex_key),
                    (clone_b, joint.kind_b, &corner.b.vertex_key),
                );
                coincident_on_clones(doc, feature_id, &joint, env)?;
                add_constraint(
                    doc,
                    feature_id,
                    ConstraintAdd::plain(
                        "tangent",
                        vec![
                            format!("entity:{feature_id}:{clone_a}"),
                            format!("entity:{feature_id}:{clone_b}"),
                        ],
                    ),
                    env,
                )?;
            } else {
                miter_curved_corner(doc, feature_id, &joint, &seeds, env)?;
            }
        }
        // A circle has no endpoint, and spline/ellipse corners stay ungrafted.
    }
    Ok(())
}

/// `applyAddOffset`. `side_factors` is the TypeScript `offsetSidePlan`
/// answer: the factor each source's seed distance takes (absent: 1).
pub(crate) fn apply_offset(
    doc: &mut Value,
    feature_id: &str,
    source_ids: &[String],
    distance: f64,
    side_factors: Option<&BTreeMap<String, f64>>,
    env: &mut AddEnv,
) -> Result<(), Refusal> {
    let Some(feature) = find_sketch_mut(doc, feature_id) else {
        return Ok(());
    };
    materialize(feature, &["entities", "initial", "constraints"]);
    if !distance.is_finite() {
        warn(
            env.warnings,
            "applyAddOffset: ignoring non-finite distance",
            serde_json::json!({
                "featureId": feature_id,
                "sourceIds": source_ids,
                "distance": distance,
            }),
        );
        return Ok(());
    }

    // A JavaScript `Map`: a repeated source keeps its first position and takes
    // the latest clone.
    let mut clone_of: Vec<(String, String)> = Vec::new();
    let mut kind_of: Vec<(String, Option<String>)> = Vec::new();
    for src_id in source_ids {
        let (clone_id, kind) = {
            let Some(feature) = find_sketch_mut(doc, feature_id) else {
                return Ok(());
            };
            let Some(src) = entity_list(feature)
                .iter()
                .find(|e| e.get("id").and_then(Value::as_str) == Some(src_id))
                .cloned()
            else {
                continue;
            };
            let stored = feature
                .get("initial")
                .and_then(|initial| initial.get(src_id))
                .filter(|v| truthy(v))
                .cloned();
            let Some(stored) = stored else {
                continue;
            };
            let kind = src.get("kind").and_then(Value::as_str).map(str::to_string);
            let factor = side_factors
                .and_then(|factors| factors.get(src_id))
                .copied()
                .unwrap_or(1.0);
            let Some(seed) = offset_seed(
                kind.as_deref(),
                &params_of(Some(&stored)),
                distance * factor,
            ) else {
                continue;
            };
            let dst = mint_entity_id(entity_list(feature), None, env.mint);
            // A fit spline's handles are part of its layout, so the at-source
            // copy carries them.
            let mut row = Map::new();
            row.insert("id".to_string(), Value::from(dst.clone()));
            if let Some(kind) = src.get("kind") {
                row.insert("kind".to_string(), kind.clone());
            }
            if let Some(handles) = src.get("handles").filter(|h| truthy(h)) {
                row.insert("handles".to_string(), handles.clone());
            }
            if let Some(entities) = feature.get_mut("entities").and_then(Value::as_array_mut) {
                entities.push(Value::Object(row));
            }
            let stored: Vec<Value> = seed.iter().map(|value| rounded(*value)).collect();
            if let Some(initial) = feature.get_mut("initial").and_then(Value::as_object_mut) {
                initial.insert(dst.clone(), Value::Array(stored));
            }
            (dst, kind)
        };
        match clone_of.iter_mut().find(|(source, _)| source == src_id) {
            Some(entry) => entry.1 = clone_id.clone(),
            None => clone_of.push((src_id.clone(), clone_id.clone())),
        }
        match kind_of.iter_mut().find(|(source, _)| source == src_id) {
            Some(entry) => entry.1 = kind.clone(),
            None => kind_of.push((src_id.clone(), kind.clone())),
        }
        let relation = match kind.as_deref() {
            Some("line") => "parallel",
            Some("circle" | "arc") => "concentric",
            _ => continue,
        };
        add_constraint(
            doc,
            feature_id,
            ConstraintAdd::plain(
                relation,
                vec![
                    format!("entity:{feature_id}:{src_id}"),
                    format!("entity:{feature_id}:{clone_id}"),
                ],
            ),
            env,
        )?;
    }

    reconnect_offset_corners(doc, feature_id, &clone_of, &kind_of, env)
}
