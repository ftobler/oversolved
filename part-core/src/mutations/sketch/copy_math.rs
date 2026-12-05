//! The reflection and rigid-copy math the sketch copy reducers share
//! (`mirror_entities`, `pattern_entities`, `paste_sketch_entities`).
//!
//! A port of `utils/geometry/mirrorSketch.ts` and
//! `utils/geometry/sketchPattern.ts`. The TypeScript modules stay for the
//! drive's boundary checks, so both sides must agree number for number: every
//! formula keeps the TypeScript operand order, `Math.hypot` and `Math.max` have
//! JavaScript spellings below, and a non-number params slot reads NaN so the
//! finiteness gates refuse it where the TypeScript ones did.

use serde_json::Value;

use super::geometry::{fit_spline_point_count, fit_spline_vertices, Handles};
use crate::mutations::{js_round, round_stored};

const DEG: f64 = std::f64::consts::PI / 180.0;
const TOL_LOOP_CLOSURE: f64 = 1e-6;

/// The sketch solver's entity capacity (`MAX_ENTITIES` in
/// `sketch-solver/src/topology/codec.rs`); a copy that would pass it is refused.
pub(crate) const MAX_SKETCH_ENTITIES: usize = 4096;
/// Total instances (source included) one pattern step may produce.
const MAX_PATTERN_INSTANCES: f64 = 200.0;

pub(crate) fn norm_deg(d: f64) -> f64 {
    ((d % 360.0) + 360.0) % 360.0
}

/// V8's `Math.hypot`: scaled by the larger magnitude and Kahan-summed. The libm
/// `hypot` can differ by one ulp, which a tolerance edge or a stored-value
/// rounding midpoint turns into a different answer.
pub(crate) fn js_hypot(a: f64, b: f64) -> f64 {
    let values = [a.abs(), b.abs()];
    let mut max: f64 = 0.0;
    let mut one_nan = false;
    for value in values {
        if value.is_nan() {
            one_nan = true;
        } else if value > max {
            max = value;
        }
    }
    if max == f64::INFINITY {
        return f64::INFINITY;
    }
    if one_nan {
        return f64::NAN;
    }
    if max == 0.0 {
        return 0.0;
    }
    let mut sum = 0.0;
    let mut compensation = 0.0;
    for value in values {
        let n = value / max;
        let summand = n * n - compensation;
        let preliminary = sum + summand;
        compensation = (preliminary - sum) - summand;
        sum = preliminary;
    }
    sum.sqrt() * max
}

/// `Math.max`: a NaN anywhere is the answer, where `f64::max` would drop it.
pub(crate) fn js_max(values: &[f64]) -> f64 {
    let mut out = f64::NEG_INFINITY;
    for value in values {
        if value.is_nan() {
            return f64::NAN;
        }
        if *value > out {
            out = *value;
        }
    }
    out
}

pub(crate) fn all_finite(values: &[f64]) -> bool {
    values.iter().all(|value| value.is_finite())
}

/// One stored params block (`initial[id] ?? []`) as numbers.
pub(crate) fn params_of(value: Option<&Value>) -> Vec<f64> {
    value
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .map(|item| item.as_f64().unwrap_or(f64::NAN))
                .collect()
        })
        .unwrap_or_default()
}

fn rounded(values: Vec<f64>) -> Vec<f64> {
    values.into_iter().map(round_stored).collect()
}

/// The CCW sweep of an authored (a0, a1) pair in (0, 360]; a full-circle arc
/// keeps its 360 instead of collapsing to a zero arc.
pub(crate) fn arc_span_deg(a0: f64, a1: f64) -> f64 {
    let raw = a1 - a0;
    let span = norm_deg(raw);
    if span == 0.0 && raw != 0.0 {
        360.0
    } else {
        span
    }
}

type Point = [f64; 2];

/// The canonical vertex positions of one entity instance, in the order the
/// TypeScript object listed them (a match takes the first hit): the named
/// vertices plus the derived arc ends and ellipse axis ends. None for a
/// malformed block or an unknown kind.
pub(crate) fn canonical_vertex_positions(
    kind: &str,
    params: &[f64],
    handles: Option<Handles>,
) -> Option<Vec<(String, Point)>> {
    let named = |pairs: &[(&str, Point)]| -> Vec<(String, Point)> {
        pairs
            .iter()
            .map(|(key, at)| ((*key).to_string(), *at))
            .collect()
    };
    let p = params;
    match kind {
        "line" if p.len() == 4 => Some(named(&[("start", [p[0], p[1]]), ("end", [p[2], p[3]])])),
        "point" if p.len() == 2 => Some(named(&[("xy", [p[0], p[1]])])),
        "circle" if p.len() == 3 => Some(named(&[("center", [p[0], p[1]])])),
        "arc" if p.len() == 5 => {
            let (cx, cy, r, a0, a1) = (p[0], p[1], p[2], p[3], p[4]);
            Some(named(&[
                ("center", [cx, cy]),
                (
                    "start",
                    [cx + r * (a0 * DEG).cos(), cy + r * (a0 * DEG).sin()],
                ),
                (
                    "end",
                    [cx + r * (a1 * DEG).cos(), cy + r * (a1 * DEG).sin()],
                ),
            ]))
        }
        "ellipse" if p.len() == 5 => {
            let (cx, cy, a, b) = (p[0], p[1], p[2], p[3]);
            let th = p[4] * DEG;
            let (ct, st) = (th.cos(), th.sin());
            Some(named(&[
                ("center", [cx, cy]),
                ("major1", [cx + a * ct, cy + a * st]),
                ("major2", [cx - a * ct, cy - a * st]),
                ("minor1", [cx - b * st, cy + b * ct]),
                ("minor2", [cx + b * st, cy - b * ct]),
            ]))
        }
        "spline" if p.len() == 8 => Some(named(&[
            ("start", [p[0], p[1]]),
            ("c1", [p[2], p[3]]),
            ("c2", [p[4], p[5]]),
            ("end", [p[6], p[7]]),
        ])),
        "fit_spline" => {
            let n = fit_spline_point_count(p.len(), handles)?;
            let (vertices, _) = fit_spline_vertices(n, handles);
            Some(
                vertices
                    .into_iter()
                    .map(|(key, (i, j))| (key, [p[i], p[j]]))
                    .collect(),
            )
        }
        _ => None,
    }
}

// ─── reflection ───

/// The mirror axis as a line segment (any two points on the infinite line).
#[derive(Clone, Copy, Debug)]
pub(crate) struct MirrorAxis {
    pub(crate) x1: f64,
    pub(crate) y1: f64,
    pub(crate) x2: f64,
    pub(crate) y2: f64,
}

impl MirrorAxis {
    /// The axis direction and its squared length.
    fn vector(&self) -> (f64, f64, f64) {
        let ux = self.x2 - self.x1;
        let uy = self.y2 - self.y1;
        (ux, uy, ux * ux + uy * uy)
    }

    fn valid(&self) -> bool {
        all_finite(&[self.x1, self.y1, self.x2, self.y2]) && self.vector().2 > 1e-18
    }
}

/// The axis a line's params carry, or None for a non-finite or degenerate one.
pub(crate) fn mirror_axis_from_line_params(params: &[f64]) -> Option<MirrorAxis> {
    if params.len() != 4 || !all_finite(params) {
        return None;
    }
    let axis = MirrorAxis {
        x1: params[0],
        y1: params[1],
        x2: params[2],
        y2: params[3],
    };
    let dx = axis.x2 - axis.x1;
    let dy = axis.y2 - axis.y1;
    (dx * dx + dy * dy > 1e-18).then_some(axis)
}

/// The axis angle in degrees, on the atan2 branch.
pub(crate) fn mirror_axis_angle_deg(axis: &MirrorAxis) -> f64 {
    (axis.y2 - axis.y1).atan2(axis.x2 - axis.x1) / DEG
}

pub(crate) fn mirror_point(p: Point, axis: &MirrorAxis) -> Point {
    let (ux, uy, len2) = axis.vector();
    let px = p[0] - axis.x1;
    let py = p[1] - axis.y1;
    let t = (px * ux + py * uy) / len2;
    [axis.x1 + 2.0 * t * ux - px, axis.y1 + 2.0 * t * uy - py]
}

/// The linear part of the reflection, for an offset with no anchor.
pub(crate) fn mirror_vector(v: Point, axis: &MirrorAxis) -> Point {
    let (ux, uy, len2) = axis.vector();
    let t = (v[0] * ux + v[1] * uy) / len2;
    [2.0 * t * ux - v[0], 2.0 * t * uy - v[1]]
}

fn mirror_angle_deg(angle: f64, axis_angle: f64) -> f64 {
    2.0 * axis_angle - angle
}

/// The mirrored flat params of one entity, rounded, or None when the kind or
/// the block is not mirrorable. An arc's image runs from the image of its old
/// end, so the sweep stays CCW.
pub(crate) fn mirror_entity_params(
    kind: &str,
    params: &[f64],
    axis: &MirrorAxis,
    handles: Option<Handles>,
) -> Option<Vec<f64>> {
    if !axis.valid() || !all_finite(params) {
        return None;
    }
    let alpha = mirror_axis_angle_deg(axis);
    let pair = |i: usize| -> Point { [params[i], params[i + 1]] };
    let out = match kind {
        "line" if params.len() == 4 => {
            let a = mirror_point(pair(0), axis);
            let b = mirror_point(pair(2), axis);
            vec![a[0], a[1], b[0], b[1]]
        }
        "point" if params.len() == 2 => mirror_point(pair(0), axis).to_vec(),
        "circle" if params.len() == 3 => {
            let c = mirror_point(pair(0), axis);
            vec![c[0], c[1], params[2]]
        }
        "arc" if params.len() == 5 => {
            let c = mirror_point(pair(0), axis);
            let span = arc_span_deg(params[3], params[4]);
            let start = norm_deg(mirror_angle_deg(params[4], alpha));
            vec![c[0], c[1], params[2], start, start + span]
        }
        "ellipse" if params.len() == 5 => {
            let c = mirror_point(pair(0), axis);
            vec![
                c[0],
                c[1],
                params[2],
                params[3],
                mirror_angle_deg(params[4], alpha),
            ]
        }
        "spline" if params.len() == 8 => (0..8)
            .step_by(2)
            .flat_map(|i| mirror_point(pair(i), axis))
            .collect(),
        "fit_spline" => {
            fit_spline_point_count(params.len(), handles)?;
            (0..params.len())
                .step_by(2)
                .flat_map(|i| mirror_point(pair(i), axis))
                .collect()
        }
        _ => return None,
    };
    Some(rounded(out))
}

/// Which vertex key of the image names the mirror image of `key`, or None when
/// the image matches no canonical vertex. `image` is the block to look the
/// image up on; a source that mirrors to itself passes its own block.
pub(crate) fn mirror_vertex_key(
    kind: &str,
    key: &str,
    params: &[f64],
    axis: &MirrorAxis,
    handles: Option<Handles>,
    image: Option<&[f64]>,
) -> Option<String> {
    let source = canonical_vertex_positions(kind, params, handles)?
        .into_iter()
        .find(|(held, _)| held == key)?
        .1;
    let mirrored = match image {
        Some(block) => block.to_vec(),
        None => mirror_entity_params(kind, params, axis, handles)?,
    };
    let targets = canonical_vertex_positions(kind, &mirrored, handles)?;
    let wanted = mirror_point(source, axis);
    let near = |a: Point, b: Point| {
        js_hypot(a[0] - b[0], a[1] - b[1]) <= 1e-4 * js_max(&[1.0, a[0].abs(), a[1].abs()])
    };
    targets
        .into_iter()
        .find(|(_, at)| near(*at, wanted))
        .map(|(candidate, _)| candidate)
}

fn same_scale(values: &[f64]) -> f64 {
    let mut all = vec![1.0];
    all.extend(values.iter().map(|value| value.abs()));
    TOL_LOOP_CLOSURE * js_max(&all)
}

fn same_point(a: Point, b: Point) -> bool {
    js_hypot(a[0] - b[0], a[1] - b[1]) <= same_scale(&[a[0], a[1]])
}

fn points_of(params: &[f64]) -> Vec<Point> {
    let mut out = Vec::new();
    let mut i = 0;
    while i + 1 < params.len() {
        out.push([params[i], params[i + 1]]);
        i += 2;
    }
    out
}

fn same_sequence(a: &[Point], b: &[Point]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(p, q)| same_point(*p, *q))
}

fn reversed(points: &[Point]) -> Vec<Point> {
    points.iter().rev().copied().collect()
}

fn arc_point_at(params: &[f64], deg: f64) -> Point {
    let (cx, cy, r) = (params[0], params[1], params[2]);
    [cx + r * (deg * DEG).cos(), cy + r * (deg * DEG).sin()]
}

fn vertex(positions: &[(String, Point)], key: &str) -> Point {
    positions
        .iter()
        .find(|(held, _)| held == key)
        .map_or([f64::NAN, f64::NAN], |(_, at)| *at)
}

/// True when the entity's mirror image is the entity itself (the same curve,
/// not merely the same numbers). `handles_given` is whether the row carries a
/// `handles` key at all: a handled fit spline is never compared reversed.
pub(crate) fn mirrors_to_itself(
    kind: &str,
    params: &[f64],
    axis: &MirrorAxis,
    handles: Option<Handles>,
    handles_given: bool,
) -> bool {
    let Some(image) = mirror_entity_params(kind, params, axis, handles) else {
        return false;
    };
    match kind {
        "point" | "circle" => {
            same_sequence(&points_of(params), &points_of(&image))
                && (kind == "point" || (params[2] - image[2]).abs() <= same_scale(&[params[2]]))
        }
        "line" | "spline" => {
            let pts = points_of(params);
            let img = points_of(&image);
            same_sequence(&pts, &img) || same_sequence(&pts, &reversed(&img))
        }
        "fit_spline" => {
            let pts = points_of(params);
            let img = points_of(&image);
            same_sequence(&pts, &img) || (!handles_given && same_sequence(&pts, &reversed(&img)))
        }
        "arc" => {
            let span = arc_span_deg(params[3], params[4]);
            let image_span = arc_span_deg(image[3], image[4]);
            let same_circle = same_point([params[0], params[1]], [image[0], image[1]])
                && (params[2] - image[2]).abs() <= same_scale(&[params[2]]);
            if same_circle && span == 360.0 && image_span == 360.0 {
                return true;
            }
            same_circle
                && (span - image_span).abs() * DEG * params[2] <= same_scale(&[params[2]])
                && same_point(
                    arc_point_at(params, params[3]),
                    arc_point_at(&image, image[3]),
                )
                && same_point(
                    arc_point_at(params, params[3] + span / 2.0),
                    arc_point_at(&image, image[3] + image_span / 2.0),
                )
        }
        "ellipse" => {
            let (Some(own), Some(img)) = (
                canonical_vertex_positions(kind, params, handles),
                canonical_vertex_positions(kind, &image, handles),
            ) else {
                return false;
            };
            if !same_point(vertex(&own, "center"), vertex(&img, "center")) {
                return false;
            }
            if (params[2] - params[3]).abs() <= same_scale(&[params[2]]) {
                return true;
            }
            let same_pair = |p: Point, q: Point, r: Point, s: Point| {
                (same_point(p, r) && same_point(q, s)) || (same_point(p, s) && same_point(q, r))
            };
            same_pair(
                vertex(&own, "major1"),
                vertex(&own, "major2"),
                vertex(&img, "major1"),
                vertex(&img, "major2"),
            ) && same_pair(
                vertex(&own, "minor1"),
                vertex(&own, "minor2"),
                vertex(&img, "minor1"),
                vertex(&img, "minor2"),
            )
        }
        _ => false,
    }
}

// ─── rigid copies ───

/// One rigid instance transform: rotate by `angle_deg` about (cx, cy), then
/// translate by (tx, ty).
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Transform {
    pub(crate) angle_deg: f64,
    pub(crate) cx: f64,
    pub(crate) cy: f64,
    pub(crate) tx: f64,
    pub(crate) ty: f64,
}

const IDENTITY: Transform = Transform {
    angle_deg: 0.0,
    cx: 0.0,
    cy: 0.0,
    tx: 0.0,
    ty: 0.0,
};

/// A translation by (tx, ty).
pub(crate) fn translation(tx: f64, ty: f64) -> Transform {
    Transform { tx, ty, ..IDENTITY }
}

/// cos/sin, exact at the quarter turns so a 90 deg copy of an axis-aligned line
/// stays axis-aligned.
fn cos_sin(angle_deg: f64) -> (f64, f64) {
    let n = norm_deg(angle_deg);
    if n == 0.0 {
        (1.0, 0.0)
    } else if n == 90.0 {
        (0.0, 1.0)
    } else if n == 180.0 {
        (-1.0, 0.0)
    } else if n == 270.0 {
        (0.0, -1.0)
    } else {
        ((n * DEG).cos(), (n * DEG).sin())
    }
}

pub(crate) fn transform_point(p: Point, t: &Transform) -> Point {
    let (c, s) = cos_sin(t.angle_deg);
    let dx = p[0] - t.cx;
    let dy = p[1] - t.cy;
    [t.cx + c * dx - s * dy + t.tx, t.cy + s * dx + c * dy + t.ty]
}

pub(crate) fn transform_vector(v: Point, t: &Transform) -> Point {
    let (c, s) = cos_sin(t.angle_deg);
    [c * v[0] - s * v[1], s * v[0] + c * v[1]]
}

fn affine_of(t: &Transform) -> [f64; 4] {
    let (c, s) = cos_sin(t.angle_deg);
    let e = transform_point([0.0, 0.0], t);
    [c, s, e[0], e[1]]
}

/// True when two transforms place every point at the same spot.
fn same_transform(a: &Transform, b: &Transform) -> bool {
    let fa = affine_of(a);
    let fb = affine_of(b);
    let scale = js_max(&[1.0, fa[2].abs(), fa[3].abs()]);
    (fa[0] - fb[0]).abs() <= 1e-6
        && (fa[1] - fb[1]).abs() <= 1e-6
        && (fa[2] - fb[2]).abs() <= 1e-6 * scale
        && (fa[3] - fb[3]).abs() <= 1e-6 * scale
}

/// The authored fields of one pattern step, as the mutation carries them.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct PatternFields<'a> {
    pub(crate) mode: &'a str,
    pub(crate) count: Option<f64>,
    pub(crate) count2: Option<f64>,
    pub(crate) pitch: Option<f64>,
    pub(crate) pitch2: Option<f64>,
    pub(crate) direction: Option<Point>,
    pub(crate) direction2: Option<Point>,
    pub(crate) angle_deg: Option<f64>,
    pub(crate) center: Option<Point>,
    pub(crate) translate: Option<Point>,
}

impl PatternFields<'_> {
    /// Every mode-owned field and whether the step carries it.
    fn present(&self) -> [(&'static str, bool); 9] {
        [
            ("count", self.count.is_some()),
            ("count2", self.count2.is_some()),
            ("pitch", self.pitch.is_some()),
            ("pitch2", self.pitch2.is_some()),
            ("direction", self.direction.is_some()),
            ("direction2", self.direction2.is_some()),
            ("angle_deg", self.angle_deg.is_some()),
            ("center", self.center.is_some()),
            ("translate", self.translate.is_some()),
        ]
    }
}

fn mode_fields(mode: &str) -> Option<&'static [&'static str]> {
    match mode {
        "linear" => Some(&["count", "pitch", "direction"]),
        "grid" => Some(&[
            "count",
            "count2",
            "pitch",
            "pitch2",
            "direction",
            "direction2",
        ]),
        "rotate" => Some(&["count", "angle_deg", "center"]),
        "copy" => Some(&["angle_deg", "center", "translate"]),
        _ => None,
    }
}

/// A count: a whole number from 1 up.
fn whole_count(value: Option<f64>) -> Option<f64> {
    value.filter(|v| v.is_finite() && v.trunc() == *v && *v >= 1.0)
}

fn non_zero(value: Option<f64>) -> Option<f64> {
    value.filter(|v| v.is_finite() && *v != 0.0)
}

/// A unit direction: absent is the default, a zero or non-finite vector None.
fn unit_direction(value: Option<Point>, fallback: Point) -> Option<Point> {
    let Some(v) = value else {
        return Some(fallback);
    };
    if !all_finite(&v) {
        return None;
    }
    let len = js_hypot(v[0], v[1]);
    if len <= 1e-12 {
        return None;
    }
    Some([v[0] / len, v[1] / len])
}

/// `instanceTransforms`: every copy's transform in instance order, or None for
/// any step the TypeScript planner refuses (its reasons are the drive's; the
/// reducer only needs the verdict). `cross_sketch` admits the identity copy.
pub(crate) fn instance_transforms(
    fields: &PatternFields,
    cross_sketch: bool,
) -> Option<Vec<Transform>> {
    if let Some(reads) = mode_fields(fields.mode) {
        let stray = fields
            .present()
            .iter()
            .any(|(name, given)| *given && !reads.contains(name));
        if stray {
            return None;
        }
    }
    let requested = match fields.mode {
        "linear" | "rotate" => Some(fields.count.unwrap_or(0.0)),
        "grid" => Some(fields.count.unwrap_or(0.0) * fields.count2.unwrap_or(0.0)),
        "copy" => Some(2.0),
        _ => None,
    };
    if requested.is_some_and(|n| n.is_finite() && n > MAX_PATTERN_INSTANCES) {
        return None;
    }
    let mut transforms = Vec::new();
    match fields.mode {
        "linear" => {
            let count = whole_count(fields.count)?;
            let pitch = non_zero(fields.pitch)?;
            let dir = unit_direction(fields.direction, [1.0, 0.0])?;
            if count < 2.0 {
                return None;
            }
            for i in 1..count as usize {
                let step = i as f64;
                transforms.push(translation(dir[0] * pitch * step, dir[1] * pitch * step));
            }
        }
        "grid" => {
            let count = whole_count(fields.count)?;
            let count2 = whole_count(fields.count2)?;
            let pitch = non_zero(fields.pitch)?;
            let pitch2 = non_zero(fields.pitch2)?;
            let dir = unit_direction(fields.direction, [1.0, 0.0])?;
            let dir2 = unit_direction(fields.direction2, [0.0, 1.0])?;
            if (dir[0] * dir2[1] - dir[1] * dir2[0]).abs() < 1e-9 {
                return None;
            }
            if count * count2 < 2.0 {
                return None;
            }
            for j in 0..count2 as usize {
                for i in 0..count as usize {
                    if i == 0 && j == 0 {
                        continue;
                    }
                    let (fi, fj) = (i as f64, j as f64);
                    transforms.push(translation(
                        dir[0] * pitch * fi + dir2[0] * pitch2 * fj,
                        dir[1] * pitch * fi + dir2[1] * pitch2 * fj,
                    ));
                }
            }
        }
        "rotate" => {
            let count = whole_count(fields.count)?;
            let angle = non_zero(fields.angle_deg)?;
            if fields.center.is_some_and(|c| !all_finite(&c)) {
                return None;
            }
            if count < 2.0 {
                return None;
            }
            let [cx, cy] = fields.center.unwrap_or([0.0, 0.0]);
            for i in 1..count as usize {
                transforms.push(Transform {
                    angle_deg: angle * i as f64,
                    cx,
                    cy,
                    tx: 0.0,
                    ty: 0.0,
                });
            }
        }
        "copy" => {
            if fields.angle_deg.is_some_and(|a| !a.is_finite())
                || fields.center.is_some_and(|c| !all_finite(&c))
                || fields.translate.is_some_and(|t| !all_finite(&t))
            {
                return None;
            }
            let [cx, cy] = fields.center.unwrap_or([0.0, 0.0]);
            let [tx, ty] = fields.translate.unwrap_or([0.0, 0.0]);
            let t = Transform {
                angle_deg: fields.angle_deg.unwrap_or(0.0),
                cx,
                cy,
                tx,
                ty,
            };
            if !cross_sketch && same_transform(&t, &IDENTITY) {
                return None;
            }
            transforms.push(t);
        }
        _ => return None,
    }
    // A stacked copy would be a second coincident profile.
    let mut placed: Vec<Transform> = if cross_sketch {
        Vec::new()
    } else {
        vec![IDENTITY]
    };
    for t in &transforms {
        if !all_finite(&[t.angle_deg, t.cx, t.cy, t.tx, t.ty]) {
            return None;
        }
        if placed.iter().any(|p| same_transform(p, t)) {
            return None;
        }
        placed.push(*t);
    }
    Some(transforms)
}

/// One entity's params moved by a transform, rounded, or None for a block that
/// cannot be copied. An arc keeps its CCW sweep with a0 normalized.
pub(crate) fn transform_entity_params(
    kind: &str,
    params: &[f64],
    t: &Transform,
    handles: Option<Handles>,
) -> Option<Vec<f64>> {
    if !all_finite(params) || canonical_vertex_positions(kind, params, handles).is_none() {
        return None;
    }
    let pt = |i: usize| transform_point([params[i], params[i + 1]], t);
    let out = match kind {
        "line" => {
            let a = pt(0);
            let b = pt(2);
            vec![a[0], a[1], b[0], b[1]]
        }
        "point" => pt(0).to_vec(),
        "circle" => {
            let c = pt(0);
            vec![c[0], c[1], params[2]]
        }
        "arc" => {
            let c = pt(0);
            let span = arc_span_deg(params[3], params[4]);
            let a0 = norm_deg(params[3] + t.angle_deg);
            vec![c[0], c[1], params[2], a0, a0 + span]
        }
        "ellipse" => {
            let c = pt(0);
            vec![
                c[0],
                c[1],
                params[2],
                params[3],
                (params[4] + t.angle_deg) % 360.0,
            ]
        }
        "spline" | "fit_spline" => (0..params.len()).step_by(2).flat_map(pt).collect(),
        _ => return None,
    };
    Some(rounded(out))
}

/// One entity's params converted to another document unit: lengths scale,
/// angles stay.
pub(crate) fn scale_entity_params(
    kind: &str,
    params: &[f64],
    factor: f64,
    handles: Option<Handles>,
) -> Option<Vec<f64>> {
    if !factor.is_finite() || factor <= 0.0 {
        return None;
    }
    if !all_finite(params) || canonical_vertex_positions(kind, params, handles).is_none() {
        return None;
    }
    let s = |v: f64| v * factor;
    let p = params;
    let out = match kind {
        "line" => vec![s(p[0]), s(p[1]), s(p[2]), s(p[3])],
        "point" => vec![s(p[0]), s(p[1])],
        "circle" => vec![s(p[0]), s(p[1]), s(p[2])],
        "arc" => vec![s(p[0]), s(p[1]), s(p[2]), p[3], p[4]],
        "ellipse" => vec![s(p[0]), s(p[1]), s(p[2]), s(p[3]), p[4]],
        "spline" | "fit_spline" => p.iter().map(|v| s(*v)).collect(),
        _ => return None,
    };
    Some(rounded(out))
}

/// The rotation folded to a quarter-turn index, or None off the quarter turns.
fn quarter_turns(angle_deg: f64) -> Option<i64> {
    let n = norm_deg(angle_deg);
    let k = js_round(n / 90.0);
    if (n - k * 90.0).abs() > 1e-9 {
        return None;
    }
    Some((k as i64) % 4)
}

/// horizontal/vertical under a rotation, None off the quarter turns.
pub(crate) fn rotated_axis_kind(kind: &str, angle_deg: f64) -> Option<&'static str> {
    let q = quarter_turns(angle_deg)?;
    let horizontal = kind == "horizontal";
    Some(if (q % 2 == 0) == horizontal {
        "horizontal"
    } else {
        "vertical"
    })
}

/// A signed axis distance under a rotation: the kind swaps at a quarter turn
/// and the sign follows the coordinate it lands on. An absent sign stays absent.
pub(crate) fn rotated_axis_distance(
    kind: &str,
    sign: Option<f64>,
    angle_deg: f64,
) -> Option<(&'static str, Option<f64>)> {
    let q = quarter_turns(angle_deg)?;
    let is_x = kind == "point_distance_x";
    let factor = match q {
        0 => 1.0,
        2 => -1.0,
        1 if is_x => 1.0,
        1 => -1.0,
        _ if is_x => -1.0,
        _ => 1.0,
    };
    let out_kind = if (q % 2 == 0) == is_x {
        "point_distance_x"
    } else {
        "point_distance_y"
    };
    Some((out_kind, sign.map(|s| s * factor)))
}

/// What a carried one-axis restriction (`midpoint` axis) becomes under a
/// rotation.
pub(crate) enum AxisImage {
    /// Not an x/y axis: rotation-invariant, written back unchanged.
    Keep,
    Set(&'static str),
    /// Off the quarter turns, where the restriction has no image.
    Drop,
}

pub(crate) fn rotated_constraint_axis(axis: &Value, angle_deg: f64) -> AxisImage {
    let is_x = match axis.as_str() {
        Some("x") => true,
        Some("y") => false,
        // A stored null came back as the TypeScript "no image" null.
        _ if axis.is_null() => return AxisImage::Drop,
        _ => return AxisImage::Keep,
    };
    match quarter_turns(angle_deg) {
        None => AxisImage::Drop,
        Some(q) if (q % 2 == 0) == is_x => AxisImage::Set("x"),
        Some(_) => AxisImage::Set("y"),
    }
}

/// A `fixed` override under a transform: both coordinates move as a point, a
/// one-coordinate pin survives only the quarter turns. None when the pin has no
/// image; otherwise the new (x, y), each rounded, an absent one None.
pub(crate) fn transform_fixed_override(
    x: Option<f64>,
    y: Option<f64>,
    t: &Transform,
) -> Option<(Option<f64>, Option<f64>)> {
    match (x, y) {
        (None, None) => Some((None, None)),
        (Some(x), Some(y)) => {
            let [nx, ny] = transform_point([x, y], t);
            Some((Some(round_stored(nx)), Some(round_stored(ny))))
        }
        _ => {
            let q = quarter_turns(t.angle_deg)?;
            let [nx, ny] = transform_point([x.unwrap_or(0.0), y.unwrap_or(0.0)], t);
            let pins_x = x.is_some() == (q % 2 == 0);
            Some(if pins_x {
                (Some(round_stored(nx)), None)
            } else {
                (None, Some(round_stored(ny)))
            })
        }
    }
}
