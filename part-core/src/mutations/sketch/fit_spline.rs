//! Fit-spline editors: the variable-size entity's own reducers
//! (`utils/yamlMutations/fitSpline.ts`).
//!
//! A fit spline's params are positional (`2 N + 2 h`) and so are its `fit<k>`
//! vertex keys, so inserting or deleting a point renumbers every later `fit<j>`
//! constraint ref in the same reducer. Keeping the writers together is what
//! makes that atomic: no caller edits the params without also fixing the refs.

use serde_json::{Map, Value};

use crate::mutations::round_stored;
use crate::mutations::IdMint;

use super::geometry::{fit_point_index, CONSTRAINT_REF_FIELDS, MAX_FIT_POINT_KEY};
use super::ids::mint_entity_id;
use super::{find_sketch_mut, materialize};

pub(crate) type Point = [f64; 2];

/// The curve's own ceiling: the interior keys plus `start` and `end`.
pub(crate) const MAX_FIT_POINTS: usize = MAX_FIT_POINT_KEY as usize + 2;

/// One decoded fit spline: its points and the optional absolute end handles.
pub(crate) struct FitSplineBlock {
    pub points: Vec<Point>,
    pub handle_start: Option<Point>,
    pub handle_end: Option<Point>,
}

fn handle_count(handles: Option<&str>) -> usize {
    match handles {
        Some("both") => 2,
        Some("start" | "end") => 1,
        _ => 0,
    }
}

fn entity_row<'a>(feature: &'a Map<String, Value>, eid: &str) -> Option<&'a Map<String, Value>> {
    feature
        .get("entities")?
        .as_array()?
        .iter()
        .filter_map(Value::as_object)
        .find(|row| row.get("id").and_then(Value::as_str) == Some(eid))
}

fn entity_row_mut<'a>(
    feature: &'a mut Map<String, Value>,
    eid: &str,
) -> Option<&'a mut Map<String, Value>> {
    feature
        .get_mut("entities")?
        .as_array_mut()?
        .iter_mut()
        .filter_map(Value::as_object_mut)
        .find(|row| row.get("id").and_then(Value::as_str) == Some(eid))
}

/// `readFitSpline`: the entity's points and handles, or None when it is absent,
/// not a fit spline, or its block does not have the `2 N + 2 h` shape.
pub(crate) fn read_fit_spline(feature: &Map<String, Value>, eid: &str) -> Option<FitSplineBlock> {
    let def = entity_row(feature, eid)?;
    if def.get("kind").and_then(Value::as_str) != Some("fit_spline") {
        return None;
    }
    let params = feature.get("initial")?.get(eid)?.as_array()?;
    let values: Vec<f64> = params
        .iter()
        .map(|value| value.as_f64().unwrap_or(f64::NAN))
        .collect();
    let handles = def.get("handles").and_then(Value::as_str);
    let remaining = values.len().checked_sub(2 * handle_count(handles))?;
    if remaining < 4 || remaining % 2 != 0 {
        return None;
    }
    let n = remaining / 2;
    let points = (0..n).map(|i| [values[2 * i], values[2 * i + 1]]).collect();
    let mut next = 2 * n;
    let mut handle_start = None;
    let mut handle_end = None;
    if matches!(handles, Some("start" | "both")) {
        handle_start = Some([values[next], values[next + 1]]);
        next += 2;
    }
    if matches!(handles, Some("end" | "both")) {
        handle_end = Some([values[next], values[next + 1]]);
    }
    Some(FitSplineBlock {
        points,
        handle_start,
        handle_end,
    })
}

/// `writeFitSpline`: persist the points and handles into the params block and
/// the entity row's `handles` field (removed when the spline has none).
pub(crate) fn write_fit_spline(
    feature: &mut Map<String, Value>,
    eid: &str,
    points: &[Point],
    handle_start: Option<Point>,
    handle_end: Option<Point>,
) {
    write_fit_block(feature, eid, points, handle_start, handle_end);
    if let Some(def) = entity_row_mut(feature, eid) {
        set_handles_word(def, handle_start, handle_end);
    }
}

/// The row's `handles` field for the given ends, removed when there are none.
fn set_handles_word(def: &mut Map<String, Value>, start: Option<Point>, end: Option<Point>) {
    let handles = match (start.is_some(), end.is_some()) {
        (true, true) => Some("both"),
        (true, false) => Some("start"),
        (false, true) => Some("end"),
        (false, false) => None,
    };
    match handles {
        Some(handles) => {
            def.insert("handles".to_string(), Value::from(handles));
        }
        None => {
            def.shift_remove("handles");
        }
    }
}

/// The rounded params block alone, keyed by `eid` in `initial`.
fn write_fit_block(
    feature: &mut Map<String, Value>,
    eid: &str,
    points: &[Point],
    handle_start: Option<Point>,
    handle_end: Option<Point>,
) {
    let mut block: Vec<Value> = Vec::with_capacity(2 * points.len() + 4);
    let chain = points
        .iter()
        .chain(handle_start.iter())
        .chain(handle_end.iter());
    for point in chain {
        block.push(crate::mutations::defs::num(round_stored(point[0])));
        block.push(crate::mutations::defs::num(round_stored(point[1])));
    }
    let initial = feature
        .entry("initial")
        .or_insert_with(|| Value::Object(Map::new()));
    if !initial.is_object() {
        *initial = Value::Object(Map::new());
    }
    if let Some(initial) = initial.as_object_mut() {
        initial.insert(eid.to_string(), Value::Array(block));
    }
}

/// `fitPointsProblem`: 2..64 finite points with no zero-length span.
pub(crate) fn fit_points_problem(points: &[Point]) -> Option<String> {
    if points.len() < 2 {
        return Some(format!("needs at least 2 fit points, got {}", points.len()));
    }
    if points.len() > MAX_FIT_POINTS {
        return Some(format!(
            "has {} fit points, the limit is {MAX_FIT_POINTS}",
            points.len()
        ));
    }
    if points
        .iter()
        .any(|p| !p[0].is_finite() || !p[1].is_finite())
    {
        return Some("has a non-finite fit point".to_string());
    }
    for i in 1..points.len() {
        if points[i - 1] == points[i] {
            return Some(format!(
                "has coincident consecutive fit points {},{i}",
                i - 1
            ));
        }
    }
    None
}

// ─── authored tangents to handles ───

/// Cumulative chord length, the parameter OCP's interpolate builds.
fn chord_params(points: &[Point]) -> Vec<f64> {
    let mut us = vec![0.0];
    for i in 1..points.len() {
        let span = (points[i][0] - points[i - 1][0]).hypot(points[i][1] - points[i - 1][1]);
        us.push(us[i - 1] + span);
    }
    us
}

/// The derivative at `x` of the polynomial interpolating `(us, ps)`. `x` may sit
/// outside the window (the two-end authoring form evaluates the end tangent
/// against the FIRST window), so the general form is kept beside the nodal one.
fn lagrange_derivative(us: &[f64], ps: &[Point], x: f64) -> Point {
    let node = us
        .iter()
        .position(|u| (u - x).abs() <= 1e-12 * x.abs().max(1.0));
    let mut out = [0.0, 0.0];
    for j in 0..ps.len() {
        let weight = match node {
            Some(k) if j == k => {
                let mut sum = 0.0;
                for a in 0..us.len() {
                    if a == k {
                        continue;
                    }
                    let mut product = 1.0;
                    for (m, u) in us.iter().enumerate() {
                        if m != k && m != a {
                            product *= us[k] - u;
                        }
                    }
                    sum += product;
                }
                let mut denominator = 1.0;
                for (m, u) in us.iter().enumerate() {
                    if m != k {
                        denominator *= us[k] - u;
                    }
                }
                sum / denominator
            }
            Some(k) => {
                // x IS a node, so the general form would divide by zero; the
                // derivative of L_j there is the product over the other nodes.
                let mut numerator = 1.0;
                for (m, u) in us.iter().enumerate() {
                    if m != j && m != k {
                        numerator *= us[k] - u;
                    }
                }
                let mut denominator = 1.0;
                for (m, u) in us.iter().enumerate() {
                    if m != j {
                        denominator *= us[j] - u;
                    }
                }
                numerator / denominator
            }
            None => {
                let mut numerator = 1.0;
                let mut denominator = 1.0;
                let mut slope = 0.0;
                for (m, u) in us.iter().enumerate() {
                    if m != j {
                        numerator *= x - u;
                        denominator *= us[j] - u;
                        slope += 1.0 / (x - u);
                    }
                }
                (numerator * slope) / denominator
            }
        };
        out[0] += weight * ps[j][0];
        out[1] += weight * ps[j][1];
    }
    out
}

/// OCCT's `ScaleTangents` over a per-point tangent list. The Lagrange window
/// advances only on a flagged tangent after the first, so the authoring
/// two-end form evaluates both ends against the FIRST `degree + 1` points.
fn scale_tangents(points: &[Point], tangents: &[Option<Point>]) -> Vec<Option<Point>> {
    let n = points.len();
    let mut out = tangents.to_vec();
    if n < 2 {
        return out;
    }
    let degree = if n == 2 { 1 } else { 2 };
    let us = chord_params(points);
    let mut index = 0usize;
    let mut first = true;
    for i in 0..n {
        let Some(tangent) = out[i] else { continue };
        let end = (index + degree + 1).min(n);
        let derivative = lagrange_derivative(&us[index..end], &points[index..end], us[i]);
        let tangent_mag = tangent[0].abs() + tangent[1].abs();
        let derivative_mag = derivative[0].abs() + derivative[1].abs();
        if tangent_mag <= 0.0 {
            continue;
        }
        let ratio = derivative_mag / tangent_mag;
        out[i] = Some([tangent[0] * ratio, tangent[1] * ratio]);
        if !first {
            index += 1;
        }
        first = false;
        index = index.min(n - 1 - degree);
    }
    out
}

/// `handlesFromTangents` for the authoring pair `[start, end]`: the absolute
/// handle points (D2) the document stores for those end derivatives.
pub(crate) fn handles_from_tangents(
    points: &[Point],
    tangents: [Option<Point>; 2],
    scale: bool,
) -> (Option<Point>, Option<Point>) {
    let n = points.len();
    if n < 2 {
        return (None, None);
    }
    let mut per_point = vec![None; n];
    per_point[0] = tangents[0];
    per_point[n - 1] = tangents[1];
    let effective = if scale {
        scale_tangents(points, &per_point)
    } else {
        per_point
    };
    let us = chord_params(points);
    let start = effective[0].map(|t| {
        let span = us[1] - us[0];
        [
            points[0][0] + (span * t[0]) / 3.0,
            points[0][1] + (span * t[1]) / 3.0,
        ]
    });
    // The end handle is the last piece's THIRD control point, so its sign is
    // the opposite of the start handle's (D2: D = 3 (P - c2) / h).
    let end = effective[n - 1].map(|t| {
        let span = us[n - 1] - us[n - 2];
        [
            points[n - 1][0] - (span * t[0]) / 3.0,
            points[n - 1][1] - (span * t[1]) / 3.0,
        ]
    });
    (start, end)
}

// ─── positional ref rewriting ───

/// The fit-point index a `$<eid>fit<k>` ref names.
fn parse_fit_point_ref(text: &str, eid: &str) -> Option<usize> {
    fit_point_index(text.strip_prefix('$')?.strip_prefix(eid)?)
}

/// `rewriteRef`: one stored ref's `fit<k>` key through `map`. None drops the
/// ref (it named a deleted point); any other shape passes through unchanged.
fn rewrite_ref(
    reference: &Value,
    eid: &str,
    map: &dyn Fn(usize) -> Option<usize>,
) -> Option<Value> {
    match reference {
        Value::String(text) => match parse_fit_point_ref(text, eid) {
            None => Some(reference.clone()),
            Some(k) => map(k).map(|next| Value::from(format!("${eid}fit{next}"))),
        },
        Value::Object(row) => {
            if row.contains_key("role") && row.contains_key("ref") {
                let inner = rewrite_ref(&row["ref"], eid, map)?;
                let mut next = row.clone();
                next.insert("ref".to_string(), inner);
                return Some(Value::Object(next));
            }
            let point = row.get("point").and_then(Value::as_str);
            if row.get("entity").and_then(Value::as_str) == Some(eid) {
                if let Some(k) = point.and_then(fit_point_index) {
                    let next = map(k)?;
                    let mut out = row.clone();
                    out.insert("point".to_string(), Value::from(format!("fit{next}")));
                    return Some(Value::Object(out));
                }
            }
            Some(reference.clone())
        }
        _ => Some(reference.clone()),
    }
}

/// `rewriteConstraintRefs`: apply a fit-point index map to every constraint
/// ref naming `eid`; a ref that maps to nothing drops its whole constraint.
fn rewrite_constraint_refs(
    feature: &mut Map<String, Value>,
    eid: &str,
    map: &dyn Fn(usize) -> Option<usize>,
) {
    let Some(constraints) = feature.get_mut("constraints").and_then(Value::as_array_mut) else {
        return;
    };
    let mut kept = Vec::with_capacity(constraints.len());
    'rows: for row in constraints.drain(..) {
        let Value::Object(mut constraint) = row else {
            kept.push(row);
            continue;
        };
        for field in CONSTRAINT_REF_FIELDS {
            let Some(value) = constraint.get(field) else {
                continue;
            };
            match rewrite_ref(value, eid, map) {
                Some(rewritten) => {
                    constraint.insert(field.to_string(), rewritten);
                }
                None => continue 'rows,
            }
        }
        kept.push(Value::Object(constraint));
    }
    *constraints = kept;
}

// ─── reducers ───

/// `applyInsertFitPoint`: insert a fit point at `index` (clamped to 0..N) and
/// renumber the refs at and after it.
pub(crate) fn insert_fit_point(
    doc: &mut Value,
    feature_id: &str,
    entity_id: &str,
    index: f64,
    point: Point,
) {
    let Some(feature) = find_sketch_mut(doc, feature_id) else {
        return;
    };
    let Some(entity) = read_fit_spline(feature, entity_id) else {
        return;
    };
    if !point[0].is_finite() || !point[1].is_finite() {
        return;
    }
    // `splice` reads a NaN start as 0; the bridge refuses one before Rust.
    let len = entity.points.len();
    let at = if index.is_nan() {
        0
    } else {
        index.trunc().clamp(0.0, len as f64) as usize
    };
    let mut points = entity.points;
    points.insert(at, point);
    if fit_points_problem(&points).is_some() {
        return;
    }
    write_fit_spline(
        feature,
        entity_id,
        &points,
        entity.handle_start,
        entity.handle_end,
    );
    // The old point `at` moves to `at + 1`, so a ref on `fit<at>` and every
    // later one shifts up; the new point starts unconstrained. `start`/`end`
    // keep their names (they now name the new endpoints).
    rewrite_constraint_refs(feature, entity_id, &|k| {
        Some(if k >= at { k + 1 } else { k })
    });
}

fn refs_fit_key(constraint: &Map<String, Value>, eid: &str, key: &str) -> bool {
    let local = format!("${eid}{key}");
    CONSTRAINT_REF_FIELDS
        .iter()
        .filter_map(|field| constraint.get(*field))
        .any(|reference| match reference {
            Value::String(text) => *text == local,
            Value::Object(row) => {
                row.get("entity").and_then(Value::as_str) == Some(eid)
                    && row.get("point").and_then(Value::as_str) == Some(key)
            }
            _ => false,
        })
}

/// `applySetFitSplineHandle`: set or remove one end handle. Removing it drops
/// every constraint that named the handle point (`c1` or `c2`).
pub(crate) fn set_fit_spline_handle(
    doc: &mut Value,
    feature_id: &str,
    entity_id: &str,
    end: &str,
    handle: Option<Point>,
) {
    let Some(feature) = find_sketch_mut(doc, feature_id) else {
        return;
    };
    let Some(entity) = read_fit_spline(feature, entity_id) else {
        return;
    };
    if handle.is_some_and(|h| !h[0].is_finite() || !h[1].is_finite()) {
        return;
    }
    let start = end == "start";
    let handle_start = if start { handle } else { entity.handle_start };
    let handle_end = if end == "end" {
        handle
    } else {
        entity.handle_end
    };
    write_fit_spline(feature, entity_id, &entity.points, handle_start, handle_end);
    if handle.is_none() {
        let key = if start { "c1" } else { "c2" };
        if let Some(constraints) = feature.get_mut("constraints").and_then(Value::as_array_mut) {
            constraints.retain(|row| {
                row.as_object()
                    .is_none_or(|constraint| !refs_fit_key(constraint, entity_id, key))
            });
        }
    }
}

/// `applyDeleteFitPoint`: delete interior fit point `k` (1..N-2); the point's
/// own constraints go and every later ref shifts down one.
pub(crate) fn delete_fit_point(doc: &mut Value, feature_id: &str, entity_id: &str, k: usize) {
    let Some(feature) = find_sketch_mut(doc, feature_id) else {
        return;
    };
    let Some(entity) = read_fit_spline(feature, entity_id) else {
        return;
    };
    if k < 1 || k + 2 > entity.points.len() {
        return;
    }
    let points: Vec<Point> = entity
        .points
        .iter()
        .enumerate()
        .filter(|(i, _)| *i != k)
        .map(|(_, p)| *p)
        .collect();
    if fit_points_problem(&points).is_some() {
        return;
    }
    write_fit_spline(
        feature,
        entity_id,
        &points,
        entity.handle_start,
        entity.handle_end,
    );
    rewrite_constraint_refs(feature, entity_id, &|point| match point {
        p if p == k => None,
        p if p > k => Some(p - 1),
        p => Some(p),
    });
}

/// `applyAddFitSpline`: author a fit spline from a flat point list. Authored
/// end tangents become absolute handles here (D2 plus OCCT's `ScaleTangents`),
/// so the document stores the same handle points the UI would. Returns the
/// new entity id, or None for a refused input.
#[allow(clippy::too_many_arguments)]
pub(crate) fn add_fit_spline(
    doc: &mut Value,
    feature_id: &str,
    params: &[f64],
    entity_id: Option<&str>,
    construction: bool,
    tangents: Option<[Option<Point>; 2]>,
    tangent_scale: Option<bool>,
    mint: &mut IdMint,
) -> Option<String> {
    let feature = find_sketch_mut(doc, feature_id)?;
    // The containers are materialized before the payload is judged, exactly as
    // the TypeScript writer did; a refusal still leaves them behind.
    materialize(feature, &["entities", "initial"]);
    if params.len() % 2 != 0 {
        return None;
    }
    let points: Vec<Point> = params.chunks_exact(2).map(|p| [p[0], p[1]]).collect();
    if fit_points_problem(&points).is_some() {
        return None;
    }
    let (mut handle_start, mut handle_end) = (None, None);
    if let Some([t0, t1]) = tangents {
        let zero = |t: Option<Point>| t.is_some_and(|t| t[0] == 0.0 && t[1] == 0.0);
        if zero(t0) || zero(t1) {
            return None;
        }
        (handle_start, handle_end) =
            handles_from_tangents(&points, [t0, t1], tangent_scale.unwrap_or(true));
    }
    let entities = feature.get("entities").and_then(Value::as_array);
    let eid = mint_entity_id(entities.map_or(&[][..], Vec::as_slice), entity_id, mint);
    let mut def = Map::new();
    def.insert("id".to_string(), Value::from(eid.clone()));
    def.insert("kind".to_string(), Value::from("fit_spline"));
    if construction {
        def.insert("construction".to_string(), Value::Bool(true));
    }
    // The handles word goes on the new row itself: a caller-given id that is
    // already taken must not rewrite the older row of that id.
    set_handles_word(&mut def, handle_start, handle_end);
    if let Some(entities) = feature.get_mut("entities").and_then(Value::as_array_mut) {
        entities.push(Value::Object(def));
    }
    write_fit_block(feature, &eid, &points, handle_start, handle_end);
    Some(eid)
}
