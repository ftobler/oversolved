//! The shared geometry tables the sketch reducers read: an entity kind's
//! vertex pairs and coordinate pairs, the fit-spline block shape, the size
//! floor, and the held set a projection or a fixed constraint pins.
//!
//! These mirror `registry/entityRegistry.ts` and `entitySizeProblems.ts`, the
//! two tables the TypeScript appliers and the drag layer read. Keeping the
//! mirror here rather than in the loader is deliberate: the loader validates a
//! stored document, while a reducer writes a candidate the boundary already
//! accepted, so a permissive table is correct on this side.

use std::collections::BTreeSet;

use serde_json::{Map, Value};

use crate::mutations::{js_round, round_stored};

/// The world-space vertex merge. Two points closer than this are one, so a
/// curve inside it has no separable endpoints and can never bound a region.
pub(crate) const ENTITY_SIZE_FLOOR: f64 = 1e-5;
const DEGENERATE_ARC_SPAN_DEG: f64 = 1e-6;
pub(crate) const MAX_FIT_POINT_KEY: i32 = 62;

/// The end handles a fit-spline block carries.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Handles {
    Start,
    End,
    Both,
}

impl Handles {
    pub(crate) fn from_str(text: Option<&str>) -> Option<Self> {
        match text {
            Some("start") => Some(Self::Start),
            Some("end") => Some(Self::End),
            Some("both") => Some(Self::Both),
            _ => None,
        }
    }

    fn count(self) -> usize {
        match self {
            Self::Both => 2,
            Self::Start | Self::End => 1,
        }
    }
}

/// A fit spline's point count from its block length, or None when the block
/// cannot be one (`2 N + 2 h` with `N >= 2`).
pub(crate) fn fit_spline_point_count(n_params: usize, handles: Option<Handles>) -> Option<usize> {
    let handle_count = handles.map(Handles::count).unwrap_or(0);
    let remaining = n_params.checked_sub(2 * handle_count)?;
    if remaining < 4 || remaining % 2 != 0 {
        return None;
    }
    Some(remaining / 2)
}

/// One param index pair `(x, y)` in an entity's block.
type Pair = (usize, usize);

/// A fit spline's named points and coordinate pairs, in block order.
pub(crate) fn fit_spline_vertices(
    n_points: usize,
    handles: Option<Handles>,
) -> (Vec<(String, Pair)>, Vec<Pair>) {
    let mut vertices = Vec::new();
    let mut pairs = Vec::new();
    let mut push = |key: String, index: usize| {
        vertices.push((key, (2 * index, 2 * index + 1)));
        pairs.push((2 * index, 2 * index + 1));
    };
    push("start".to_string(), 0);
    for k in 1..n_points.saturating_sub(1) {
        push(format!("fit{k}"), k);
    }
    push("end".to_string(), n_points - 1);
    let mut next = 2 * n_points;
    if matches!(handles, Some(Handles::Start | Handles::Both)) {
        push("c1".to_string(), next / 2);
        next += 2;
    }
    if matches!(handles, Some(Handles::End | Handles::Both)) {
        push("c2".to_string(), next / 2);
    }
    (vertices, pairs)
}

/// The static vertex table: kind -> (key, [x, y]).
fn static_vertex_pair(kind: &str, key: &str) -> Option<(usize, usize)> {
    let pairs: &[(&str, (usize, usize))] = match kind {
        "line" => &[("start", (0, 1)), ("end", (2, 3))],
        "circle" => &[("center", (0, 1))],
        "arc" => &[("center", (0, 1))],
        "ellipse" => &[("center", (0, 1))],
        "spline" => &[
            ("start", (0, 1)),
            ("c1", (2, 3)),
            ("c2", (4, 5)),
            ("end", (6, 7)),
        ],
        "point" => &[("xy", (0, 1))],
        _ => &[],
    };
    pairs
        .iter()
        .find(|(held, _)| *held == key)
        .map(|(_, indices)| *indices)
}

/// The vertex-key -> [x, y] pair of one entity instance.
pub(crate) fn vertex_pair(
    kind: &str,
    n_params: usize,
    handles: Option<Handles>,
    key: &str,
) -> Option<(usize, usize)> {
    if kind == "fit_spline" {
        let n = fit_spline_point_count(n_params, handles)?;
        let (vertices, _) = fit_spline_vertices(n, handles);
        return vertices
            .into_iter()
            .find(|(held, _)| held == key)
            .map(|(_, indices)| indices);
    }
    static_vertex_pair(kind, key)
}

/// The coordinate pairs to translate for one entity instance.
pub(crate) fn coord_pairs(
    kind: &str,
    n_params: usize,
    handles: Option<Handles>,
) -> Option<Vec<(usize, usize)>> {
    if kind == "fit_spline" {
        let n = fit_spline_point_count(n_params, handles)?;
        return Some(fit_spline_vertices(n, handles).1);
    }
    let pairs: Vec<(usize, usize)> = match kind {
        "line" => vec![(0, 1), (2, 3)],
        "circle" | "arc" | "ellipse" => vec![(0, 1)],
        "spline" => vec![(0, 1), (2, 3), (4, 5), (6, 7)],
        "point" => vec![(0, 1)],
        _ => return None,
    };
    Some(pairs)
}

/// The entity kinds the document can hold, mirrored from the TypeScript
/// registry's `ENTITY_PARAM_LAYOUT` and the solver's `Kind`. The scale reads it
/// (and its coverage test enumerates it), so a kind added here without a scale
/// layout fails that test instead of silently never scaling.
pub(crate) const ENTITY_KINDS: [&str; 7] = [
    "line",
    "circle",
    "arc",
    "ellipse",
    "spline",
    "fit_spline",
    "point",
];

/// The scalar block length of a fixed-size entity kind, for seeding a missing
/// `initial` block with zeros the way the lowering does. None for a fit spline
/// (its block is the authored point list) and an unknown kind.
pub(crate) fn entity_param_count(kind: &str) -> Option<usize> {
    Some(match kind {
        "line" => 4,
        "circle" => 3,
        "arc" => 5,
        "ellipse" => 5,
        "spline" => 8,
        "point" => 2,
        _ => return None,
    })
}

/// Scale one entity's stored params by `factor` about the sketch-local `centre`.
/// Every coordinate pair moves; a circle or arc radius and an ellipse's two
/// semi-axes grow by the factor, while arc angles and the ellipse rotation are
/// left alone. None when the kind's block is not in the table, so a caller
/// writes the value without a scale instead of half-scaling the sketch.
pub(crate) fn scale_entity_params(
    kind: &str,
    n_params: usize,
    handles: Option<Handles>,
    params: &[f64],
    centre: [f64; 2],
    factor: f64,
) -> Option<Vec<f64>> {
    if !ENTITY_KINDS.contains(&kind) {
        return None;
    }
    let pairs = coord_pairs(kind, n_params, handles)?;
    let mut scaled = params.to_vec();
    for (x, y) in pairs {
        if x >= scaled.len() || y >= scaled.len() {
            return None;
        }
        scaled[x] = centre[0] + factor * (params[x] - centre[0]);
        scaled[y] = centre[1] + factor * (params[y] - centre[1]);
    }
    let sizes: &[usize] = match kind {
        "circle" | "arc" => &[2],
        "ellipse" => &[2, 3],
        _ => &[],
    };
    for &index in sizes {
        if index >= scaled.len() {
            return None;
        }
        scaled[index] = factor * params[index];
    }
    Some(scaled)
}

fn circle_radius_problem(radius: f64, label: &str) -> Option<String> {
    if radius > ENTITY_SIZE_FLOOR {
        return None;
    }
    Some(format!(
        "{label} {radius} is not greater than TOL_TOPOLOGY_MERGE ({ENTITY_SIZE_FLOOR}), so the curve encloses no area"
    ))
}

fn arc_span_problem(start: f64, end: f64) -> Option<String> {
    let span = (end - start).abs();
    if span > DEGENERATE_ARC_SPAN_DEG {
        return None;
    }
    let looks_radian =
        start.abs() <= 2.0 * std::f64::consts::PI && end.abs() <= 2.0 * std::f64::consts::PI;
    let hint = if looks_radian {
        "; the pair looks like radians, but arc angles are degrees (a quarter turn is 90, a full turn 360)"
    } else {
        ""
    };
    Some(format!(
        "arc angles are degrees, and {start} to {end} spans {span} degrees, so the arc has no extent{hint}"
    ))
}

fn line_size_problem(x0: f64, y0: f64, x1: f64, y1: f64) -> Option<String> {
    let span = (x1 - x0).hypot(y1 - y0);
    if span > ENTITY_SIZE_FLOOR {
        return None;
    }
    Some(format!(
        "line start ({x0}, {y0}) and end ({x1}, {y1}) are {span} apart, inside TOL_TOPOLOGY_MERGE ({ENTITY_SIZE_FLOOR}), so it has no length"
    ))
}

fn ellipse_size_problem(a: f64, b: f64) -> Option<String> {
    if let Some(problem) = circle_radius_problem(a, "ellipse a (major)") {
        return Some(problem);
    }
    if let Some(problem) = circle_radius_problem(b, "ellipse b (minor)") {
        return Some(problem);
    }
    if a >= b {
        return None;
    }
    Some(format!(
        "ellipse a (major) {a} is less than b (minor) {b}; the same ellipse is [cx, cy, b, a, theta + 90]"
    ))
}

fn spline_size_problem(params: &[f64]) -> Option<String> {
    let (x, y) = (params[0], params[1]);
    for index in (2..8).step_by(2) {
        if params[index] != x || params[index + 1] != y {
            return None;
        }
    }
    Some(format!(
        "spline control points are all coincident at ({x}, {y}), so it has no extent"
    ))
}

/// The size reason an entity's flat params carry, or None when the curve clears
/// the floor. A block of unexpected length is left to the arity rule.
pub(crate) fn entity_size_problem(kind: &str, params: &[f64]) -> Option<String> {
    match kind {
        "line" if params.len() >= 4 => {
            line_size_problem(params[0], params[1], params[2], params[3])
        }
        "circle" if params.len() >= 3 => circle_radius_problem(params[2], "circle radius"),
        "arc" if params.len() >= 5 => circle_radius_problem(params[2], "arc radius")
            .or_else(|| arc_span_problem(params[3], params[4])),
        "ellipse" if params.len() >= 4 => ellipse_size_problem(params[2], params[3]),
        "spline" if params.len() >= 8 => spline_size_problem(params),
        _ => None,
    }
}

pub(crate) fn is_ellipse_axis_key(key: &str) -> bool {
    matches!(key, "major1" | "major2" | "minor1" | "minor2")
}

/// A cursor drop mapped back onto an ellipse's (a, b, theta) params, or None
/// when the cursor sits on the center and a major handle has no direction.
pub(crate) fn ellipse_axis_drag(
    params: &[f64],
    key: &str,
    to: [f64; 2],
) -> Option<(f64, f64, f64)> {
    let (cx, cy, a, b, theta) = (params[0], params[1], params[2], params[3], params[4]);
    let dx = to[0] - cx;
    let dy = to[1] - cy;
    if key == "major1" || key == "major2" {
        let r = dx.hypot(dy);
        if r < ENTITY_SIZE_FLOOR {
            return None;
        }
        let sign = if key == "major1" { 1.0 } else { -1.0 };
        let mut ang = js_degrees((sign * dy).atan2(sign * dx));
        // Keep theta on the warm-start branch so crossing the atan2 seam does
        // not spin the ellipse by a full turn.
        ang += js_round((theta - ang) / 360.0) * 360.0;
        return Some((r, b, ang));
    }
    let th = theta.to_radians();
    let projected = -dx * th.sin() + dy * th.cos();
    Some((a, projected.abs().max(ENTITY_SIZE_FLOOR), theta))
}

/// The stretch a drop writes when it lands on an arc's `start`/`end`, or None
/// for any other key.
pub(crate) fn arc_endpoint_drag(
    params: &[f64],
    key: &str,
    to: [f64; 2],
) -> Option<(usize, f64, f64)> {
    if !matches!(key, "start" | "end") {
        return None;
    }
    let dx = to[0] - params[0];
    let dy = to[1] - params[1];
    let index = if key == "start" { 3 } else { 4 };
    let mut angle = js_degrees(dy.atan2(dx));
    angle += js_round((params[index] - angle) / 360.0) * 360.0;
    Some((index, dx.hypot(dy), angle))
}

/// Radians to degrees in the TypeScript operand order, `(x * 180) / PI`.
/// `f64::to_degrees` multiplies by a folded `180 / PI` and can differ by one
/// ulp, which a stored-value rounding midpoint can turn into a visible digit.
fn js_degrees(radians: f64) -> f64 {
    (radians * 180.0) / std::f64::consts::PI
}

/// Bake the last drag frame onto an entity's authored params. Returns true when
/// a frame was present, so the caller knows the delta must not be applied on top
/// of it (that would translate twice).
pub(crate) fn adopt_solved_geometry(
    initial: &mut Map<String, Value>,
    solved: Option<&Map<String, Value>>,
) -> bool {
    let Some(solved) = solved else {
        return false;
    };
    for (entity_id, next) in solved {
        let Some(current) = initial.get(entity_id).and_then(Value::as_array) else {
            continue;
        };
        let Some(next) = next.as_array() else {
            continue;
        };
        if current.len() != next.len() {
            continue;
        }
        let rounded: Vec<Value> = next
            .iter()
            .filter_map(Value::as_f64)
            .map(|value| crate::mutations::defs::num(round_stored(value)))
            .collect();
        if rounded.len() == next.len() {
            initial.insert(entity_id.clone(), Value::Array(rounded));
        }
    }
    true
}

/// Bake the last drag frame onto the authored rows and onto every face
/// projection's `cast`. A cast member has no entity row, so its movement only
/// persists through the cast; the solve write-back writes the same rounded
/// values, so the two stay idempotent. Returns whether a frame was present.
pub(crate) fn adopt_solved_frame(
    feature: &mut Map<String, Value>,
    solved: Option<&Map<String, Value>>,
) -> bool {
    let Some(solved) = solved else {
        return false;
    };
    if let Some(initial) = feature.get_mut("initial").and_then(Value::as_object_mut) {
        adopt_solved_geometry(initial, Some(solved));
    }
    adopt_cast_solved_geometry(feature, solved);
    true
}

/// Overwrite each face projection cast row with the solve's params for its
/// member id. Only a row that already has the member's layout is written: the
/// cast carries the token's kind, and a different arity means the member
/// resolved to another kind, which the write-back owns.
fn adopt_cast_solved_geometry(feature: &mut Map<String, Value>, solved: &Map<String, Value>) {
    let Some(constraints) = feature.get_mut("constraints").and_then(Value::as_array_mut) else {
        return;
    };
    for constraint in constraints.iter_mut().filter_map(Value::as_object_mut) {
        if constraint.get("kind").and_then(Value::as_str) != Some("projection") {
            continue;
        }
        let Some(members) = constraint
            .get("members")
            .and_then(Value::as_object)
            .cloned()
        else {
            continue;
        };
        let Some(cast) = constraint.get_mut("cast").and_then(Value::as_object_mut) else {
            continue;
        };
        for (token, member) in members {
            let Some(member_id) = member.as_str() else {
                continue;
            };
            let Some(next) = solved.get(member_id).and_then(Value::as_array) else {
                continue;
            };
            let Some(params) = cast
                .get_mut(&token)
                .and_then(Value::as_object_mut)
                .and_then(|row| row.get_mut("params"))
                .and_then(Value::as_array_mut)
            else {
                continue;
            };
            if params.len() != next.len() {
                continue;
            }
            let rounded: Vec<Value> = next
                .iter()
                .filter_map(Value::as_f64)
                .map(|value| crate::mutations::defs::num(round_stored(value)))
                .collect();
            if rounded.len() == next.len() {
                *params = rounded;
            }
        }
    }
}

/// True when a stored `$` ref names the entity: the bare `$<eid>` or a vertex
/// sub-point `$<eid><key>`.
pub(crate) fn ref_matches_entity(reference: Option<&Value>, entity_id: &str) -> bool {
    let Some(text) = reference.and_then(Value::as_str) else {
        return false;
    };
    let Some(bare) = text.strip_prefix('$') else {
        return false;
    };
    if bare == entity_id {
        return true;
    }
    let Some(suffix) = bare.strip_prefix(entity_id) else {
        return false;
    };
    is_vertex_point_key(suffix)
}

pub(crate) fn is_vertex_point_key(key: &str) -> bool {
    if matches!(
        key,
        "start" | "end" | "center" | "xy" | "major1" | "major2" | "minor1" | "minor2" | "c1" | "c2"
    ) {
        return true;
    }
    fit_point_index(key).is_some()
}

/// The interior index a `fit<k>` vertex key names (`fitPointIndex`). An
/// interior key never carries a leading zero or a sign, and `fit0` belongs to
/// `start`, so only `fit1..fit62` parse.
pub(crate) fn fit_point_index(key: &str) -> Option<usize> {
    let index = key.strip_prefix("fit")?;
    if index.is_empty() || index.starts_with('0') || !index.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let value = index.parse::<i32>().ok()?;
    (1..=MAX_FIT_POINT_KEY)
        .contains(&value)
        .then_some(value as usize)
}

pub(crate) const CONSTRAINT_REF_FIELDS: [&str; 8] = [
    "target", "a", "b", "line", "arc", "point", "point_a", "point_b",
];

/// True when a constraint row names any of `ids` in a ref field, the n-ary
/// `refs` array included. The cleanup sweep's test, so a row that would dangle
/// after a removed projection goes with it.
pub(crate) fn constraint_names_any(
    constraint: &Map<String, Value>,
    ids: &BTreeSet<String>,
) -> bool {
    let names = |reference: Option<&Value>| {
        ids.iter()
            .any(|id| ref_matches_entity(reference, id.as_str()))
    };
    if CONSTRAINT_REF_FIELDS
        .iter()
        .any(|field| names(constraint.get(*field)))
    {
        return true;
    }
    constraint
        .get("refs")
        .and_then(Value::as_array)
        .is_some_and(|refs| refs.iter().any(|reference| names(Some(reference))))
}

/// The entity ids a sketch solve pins: every projection constraint's target and
/// derived face members, plus a legacy `source` entity.
pub(crate) fn pinned_projection_ids(feature: &Map<String, Value>) -> BTreeSet<String> {
    let mut pinned = BTreeSet::new();
    let mut dormant_targets = BTreeSet::new();
    if let Some(constraints) = feature.get("constraints").and_then(Value::as_array) {
        for constraint in constraints.iter().filter_map(Value::as_object) {
            if constraint.get("kind").and_then(Value::as_str) != Some("projection") {
                continue;
            }
            let target = constraint
                .get("target")
                .and_then(Value::as_str)
                .filter(|target| !target.is_empty());
            // A dormant projection's source did not resolve: its target and
            // members are ordinary free geometry, so a drag may move them.
            if constraint.get("dormant").and_then(Value::as_bool) == Some(true) {
                if let Some(target) = target {
                    dormant_targets.insert(target.strip_prefix('$').unwrap_or(target).to_string());
                }
                continue;
            }
            if let Some(target) = target {
                pinned.insert(target.strip_prefix('$').unwrap_or(target).to_string());
            }
            if let Some(members) = constraint.get("members").and_then(Value::as_object) {
                for member in members.values().filter_map(Value::as_str) {
                    pinned.insert(member.to_string());
                }
            }
        }
    }
    if let Some(entities) = feature.get("entities").and_then(Value::as_array) {
        for entity in entities.iter().filter_map(Value::as_object) {
            let sourced = entity
                .get("source")
                .and_then(Value::as_str)
                .is_some_and(|source| !source.is_empty());
            if sourced {
                if let Some(id) = entity.get("id").and_then(Value::as_str) {
                    // A legacy `source` entity whose owning projection is
                    // dormant is free, exactly like a migrated target.
                    if !dormant_targets.contains(id) {
                        pinned.insert(id.to_string());
                    }
                }
            }
        }
    }
    pinned
}

/// The entities a projection pins or a `fixed` constraint targets. A drag must
/// leave these exactly where they are.
pub(crate) fn held_entity_ids(feature: &Map<String, Value>) -> BTreeSet<String> {
    let mut held = pinned_projection_ids(feature);
    let entity_ids: Vec<&str> = feature
        .get("entities")
        .and_then(Value::as_array)
        .map(|entities| {
            entities
                .iter()
                .filter_map(Value::as_object)
                .filter_map(|entity| entity.get("id").and_then(Value::as_str))
                .collect()
        })
        .unwrap_or_default();
    if let Some(constraints) = feature.get("constraints").and_then(Value::as_array) {
        for constraint in constraints.iter().filter_map(Value::as_object) {
            if constraint.get("kind").and_then(Value::as_str) != Some("fixed") {
                continue;
            }
            for field in CONSTRAINT_REF_FIELDS {
                for id in &entity_ids {
                    if ref_matches_entity(constraint.get(field), id) {
                        held.insert((*id).to_string());
                    }
                }
            }
        }
    }
    held
}

/// A mutable scalar slot in an entity's params block, extending the block with
/// zeros only where a valid document would already have the slot.
pub(crate) fn write_param(params: &mut Vec<Value>, index: usize, value: f64) {
    while params.len() <= index {
        params.push(crate::mutations::defs::num(0.0));
    }
    params[index] = crate::mutations::defs::num(round_stored(value));
}

/// One authored scalar, 0 for a hole (`params[i] || 0` in the applier).
pub(crate) fn param(params: &[Value], index: usize) -> f64 {
    params.get(index).and_then(Value::as_f64).unwrap_or(0.0)
}
