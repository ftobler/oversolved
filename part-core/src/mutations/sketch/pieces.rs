//! The piece-rewrite engine split and trim share: where a point lies on a
//! curve, the ordered pieces a cut makes, and the document plan that replaces
//! the entity by the pieces it keeps.
//!
//! A port of `utils/geometry/sketchPieces.ts`. The TypeScript module stays for
//! the tools' hover and the drive's value rules, which plan the same step
//! before it is dispatched, so both sides must agree number for number and
//! sentence for sentence: the arithmetic keeps the TypeScript operand order,
//! `Math.hypot` is the V8-exact `js_hypot`, and the refusals are the same text.
//!
//! The plan is shape preserving by construction. The first kept piece keeps the
//! entity id, so every ref to the original start vertex and every carrier-level
//! relation stays valid with no rewrite. Refs to a vertex that now belongs to
//! another piece move to it, and adjacent kept pieces are tied (coincident joint
//! plus the kind's carrier tie) with one pin per line or arc joint so the split
//! point does not slide.

use std::collections::BTreeMap;

use serde_json::{Map, Value};

use geom_core::fit_spline::{bezier_closest_t, bezier_eval};

use super::constraint_problems::js_num_text;
use super::copy_math::{js_hypot, params_of};
use super::geometry::{
    is_ellipse_axis_key, ref_matches_entity, vertex_pair, CONSTRAINT_REF_FIELDS,
};
use crate::mutations::round_stored;

/// How far a picked point may lie from the curve and still name a point on it.
pub(crate) const PIECE_PICK_TOL: f64 = 1e-3;
/// `PIECE_PICK_TOL` as JavaScript prints it in a refusal.
pub(crate) const PIECE_PICK_TOL_TEXT: &str = "0.001";
/// The world vertex merge (`TOL_TOPOLOGY_MERGE`).
pub(crate) const TOL_TOPOLOGY_MERGE: f64 = 1e-5;
/// `TOL_TOPOLOGY_MERGE` as JavaScript prints it.
pub(crate) const TOL_TOPOLOGY_MERGE_TEXT: &str = "0.00001";

const DEG: f64 = std::f64::consts::PI / 180.0;

pub(crate) type Point = [f64; 2];

// ─── JavaScript spellings ───

/// `String(Number(v.toPrecision(6)))`, the number format of every piece
/// refusal. The exact decimal expansion is rounded half up on the magnitude,
/// as `toPrecision` picks the larger of two equally near candidates.
pub(crate) fn fmt6(value: f64) -> String {
    if !value.is_finite() {
        return js_num_text(value);
    }
    if value == 0.0 {
        return "0".to_string();
    }
    let text = format!("{:.60e}", value.abs());
    let Some((mantissa, exponent)) = text.split_once('e') else {
        return js_num_text(value);
    };
    let Ok(mut exponent) = exponent.parse::<i32>() else {
        return js_num_text(value);
    };
    let digits: Vec<u8> = mantissa
        .bytes()
        .filter(u8::is_ascii_digit)
        .map(|b| b - b'0')
        .collect();
    let mut n: u64 = digits.iter().take(6).fold(0, |n, d| n * 10 + u64::from(*d));
    if digits.get(6).is_some_and(|d| *d >= 5) {
        n += 1;
    }
    if n == 1_000_000 {
        n = 100_000;
        exponent += 1;
    }
    let sign = if value < 0.0 { "-" } else { "" };
    let rounded = format!("{sign}{n}e{}", exponent - 5)
        .parse::<f64>()
        .unwrap_or(value);
    js_num_text(rounded)
}

/// A JSON value as a template literal prints it (`${c.id}`).
pub(crate) fn js_text(value: Option<&Value>) -> String {
    match value {
        None => "undefined".to_string(),
        Some(Value::String(text)) => text.clone(),
        Some(Value::Number(n)) => js_num_text(n.as_f64().unwrap_or(f64::NAN)),
        Some(Value::Bool(flag)) => flag.to_string(),
        Some(Value::Null) => "null".to_string(),
        Some(other) => crate::load::checks::js_json(other),
    }
}

/// `Math.min` / `Math.max` over two numbers: a NaN is the answer.
pub(crate) fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.min(b)
    }
}

pub(crate) fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.max(b)
    }
}

pub(crate) fn near(a: Point, b: Point) -> bool {
    js_hypot(a[0] - b[0], a[1] - b[1]) <= TOL_TOPOLOGY_MERGE
}

/// `deg % 360`, lifted into [0, 360) only when negative.
fn mod360(deg: f64) -> f64 {
    let m = deg % 360.0;
    if m < 0.0 {
        m + 360.0
    } else {
        m
    }
}

/// `arcSweep`: the CCW sweep in degrees, a nonzero full turn kept as 360.
pub(crate) fn arc_sweep(a0: f64, a1: f64) -> f64 {
    let delta = a1 - a0;
    if delta != 0.0 && delta % 360.0 == 0.0 {
        return 360.0;
    }
    mod360(delta)
}

// ─── the sketch as the planners read it ───

/// One sketch feature's containers, read the way the TypeScript planners read
/// `feature.entities ?? []` and friends. The constraint list can be swapped
/// for a filtered one, as `{ ...feature, constraints }` did.
#[derive(Clone, Copy)]
pub(crate) struct SketchView<'a> {
    pub id: &'a Value,
    pub entities: &'a [Value],
    pub initial: Option<&'a Map<String, Value>>,
    pub constraints: &'a [Value],
}

impl<'a> SketchView<'a> {
    pub(crate) fn of(feature: &'a Map<String, Value>) -> Self {
        static NONE: Value = Value::Null;
        let list = |key: &str| {
            feature
                .get(key)
                .and_then(Value::as_array)
                .map_or(&[][..], Vec::as_slice)
        };
        Self {
            id: feature.get("id").unwrap_or(&NONE),
            entities: list("entities"),
            initial: feature.get("initial").and_then(Value::as_object),
            constraints: list("constraints"),
        }
    }

    pub(crate) fn with_constraints<'b>(&self, constraints: &'b [Value]) -> SketchView<'b>
    where
        'a: 'b,
    {
        SketchView {
            id: self.id,
            entities: self.entities,
            initial: self.initial,
            constraints,
        }
    }

    /// `feature.id` in a sentence.
    pub(crate) fn id_text(&self) -> String {
        js_text(Some(self.id))
    }

    /// The first entity row with this id.
    pub(crate) fn entity(&self, id: &str) -> Option<&'a Map<String, Value>> {
        self.entities
            .iter()
            .filter_map(Value::as_object)
            .find(|row| row.get("id").and_then(Value::as_str) == Some(id))
    }

    /// `initial[id] ?? []` as numbers.
    pub(crate) fn params(&self, id: &str) -> Vec<f64> {
        params_of(self.initial.and_then(|initial| initial.get(id)))
    }

    pub(crate) fn constraint_rows(&self) -> impl Iterator<Item = &'a Map<String, Value>> {
        self.constraints.iter().filter_map(Value::as_object)
    }
}

/// An entity row's kind as a sentence prints it.
pub(crate) fn kind_text(row: &Map<String, Value>) -> String {
    js_text(row.get("kind"))
}

/// A constraint row's id, as the plan carries it.
pub(crate) fn constraint_id(c: &Map<String, Value>) -> String {
    js_text(c.get("id"))
}

pub(crate) fn kind_is(c: &Map<String, Value>, kind: &str) -> bool {
    c.get("kind").and_then(Value::as_str) == Some(kind)
}

/// The vertex key a `$<eid><key>` ref names on this entity, '' for the bare
/// entity, None when the ref names something else.
pub(crate) fn ref_key(reference: Option<&Value>, entity_id: &str) -> Option<String> {
    if !ref_matches_entity(reference, entity_id) {
        return None;
    }
    let text = reference.and_then(Value::as_str)?;
    Some(text[1 + entity_id.len()..].to_string())
}

fn ref_key_str(reference: &str, entity_id: &str) -> Option<String> {
    ref_key(Some(&Value::from(reference)), entity_id)
}

/// The single-operand ref fields that hold a string (`stringRefs`).
fn string_refs(c: &Map<String, Value>) -> Vec<(&'static str, &str)> {
    CONSTRAINT_REF_FIELDS
        .iter()
        .filter_map(|field| Some((*field, c.get(*field)?.as_str()?)))
        .collect()
}

/// `entityPointXY` without a handles hint: a named vertex of one entity.
pub(crate) fn entity_point_xy(kind: &str, params: &[f64], key: &str) -> Option<Point> {
    if kind == "arc" {
        if params.len() < 5 {
            return None;
        }
        let (cx, cy, r) = (params[0], params[1], params[2]);
        if key == "center" {
            return Some([cx, cy]);
        }
        let deg = match key {
            "start" => params[3],
            "end" => params[4],
            _ => return None,
        };
        let angle = deg * (std::f64::consts::PI / 180.0);
        return Some([cx + r * angle.cos(), cy + r * angle.sin()]);
    }
    if kind == "ellipse" {
        if params.len() < 5 {
            return None;
        }
        let (cx, cy, a, b) = (params[0], params[1], params[2], params[3]);
        if key == "center" {
            return Some([cx, cy]);
        }
        if !is_ellipse_axis_key(key) {
            return None;
        }
        let th = params[4] * (std::f64::consts::PI / 180.0);
        let (ct, st) = (th.cos(), th.sin());
        return Some(match key {
            "major1" => [cx + a * ct, cy + a * st],
            "major2" => [cx - a * ct, cy - a * st],
            "minor1" => [cx - b * st, cy + b * ct],
            _ => [cx + b * st, cy - b * ct],
        });
    }
    let (ix, iy) = vertex_pair(kind, params.len(), None, key)?;
    Some([*params.get(ix)?, *params.get(iy)?])
}

// ─── where a point lies on a curve ───

pub(crate) fn is_piece_entity_kind(kind: &str) -> bool {
    matches!(kind, "line" | "arc" | "circle" | "spline")
}

fn param_count(kind: &str) -> usize {
    match kind {
        "line" => 4,
        "arc" => 5,
        "circle" => 3,
        _ => 8,
    }
}

/// `EntityFoot`: the closest foot in the curve's native parameter (line t,
/// arc or circle degrees, Bezier t).
#[derive(Clone, Copy, Debug)]
pub(crate) struct Foot {
    pub param: f64,
    pub foot: Point,
    pub distance: f64,
    pub in_span: bool,
}

fn bezier_ctrl(params: &[f64]) -> [Point; 4] {
    [
        [params[0], params[1]],
        [params[2], params[3]],
        [params[4], params[5]],
        [params[6], params[7]],
    ]
}

/// `pointOnEntity`.
pub(crate) fn point_on_entity(kind: &str, params: &[f64], p: Point) -> Option<Foot> {
    if !params.iter().all(|value| value.is_finite()) {
        return None;
    }
    if kind == "line" && params.len() >= 4 {
        let (x0, y0, x1, y1) = (params[0], params[1], params[2], params[3]);
        let dx = x1 - x0;
        let dy = y1 - y0;
        let len2 = dx * dx + dy * dy;
        if len2.is_nan() || len2 <= 0.0 {
            return None;
        }
        let t = ((p[0] - x0) * dx + (p[1] - y0) * dy) / len2;
        let foot = [x0 + t * dx, y0 + t * dy];
        return Some(Foot {
            param: t,
            foot,
            distance: js_hypot(p[0] - foot[0], p[1] - foot[1]),
            in_span: (0.0..=1.0).contains(&t),
        });
    }
    if (kind == "arc" && params.len() >= 5) || (kind == "circle" && params.len() >= 3) {
        let (cx, cy, r) = (params[0], params[1], params[2]);
        if r.is_nan() || r <= 0.0 {
            return None;
        }
        let angle = (p[1] - cy).atan2(p[0] - cx) / DEG;
        let foot = [cx + r * (angle * DEG).cos(), cy + r * (angle * DEG).sin()];
        let distance = (js_hypot(p[0] - cx, p[1] - cy) - r).abs();
        if kind == "circle" {
            return Some(Foot {
                param: mod360(angle),
                foot,
                distance,
                in_span: true,
            });
        }
        let a0 = params[3];
        let rel = mod360(angle - a0);
        return Some(Foot {
            param: a0 + rel,
            foot,
            distance,
            in_span: rel <= arc_sweep(a0, params[4]),
        });
    }
    if kind == "spline" && params.len() >= 8 {
        let ctrl = bezier_ctrl(params);
        let t = bezier_closest_t(&ctrl, p);
        let foot = bezier_eval(&ctrl, t);
        return Some(Foot {
            param: t,
            foot,
            distance: js_hypot(p[0] - foot[0], p[1] - foot[1]),
            in_span: true,
        });
    }
    None
}

/// `splitBezier` (the piece engine's one-cut form): two cubics meeting at B(t).
fn split_bezier(ctrl: &[Point; 4], t: f64) -> ([Point; 4], [Point; 4]) {
    let lerp = |a: Point, b: Point| [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
    let [p0, p1, p2, p3] = *ctrl;
    let q0 = lerp(p0, p1);
    let q1 = lerp(p1, p2);
    let q2 = lerp(p2, p3);
    let r0 = lerp(q0, q1);
    let r1 = lerp(q1, q2);
    let s = lerp(r0, r1);
    ([p0, q0, r0, s], [s, r1, q2, p3])
}

/// One piece of a cut: its kind and params block.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct EntityPiece {
    pub kind: &'static str,
    pub params: Vec<f64>,
}

fn js_sorted(values: &[f64]) -> Vec<f64> {
    let mut sorted = values.to_vec();
    // `(a, b) => a - b`; every value is finite by the caller's check.
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    sorted
}

/// `cutEntity`: ordered piece blocks for the cuts, or None for an unsupported
/// kind or cut. The original endpoints are copied, never recomputed.
pub(crate) fn cut_entity(
    kind: &str,
    params: &[f64],
    cut_params: &[f64],
) -> Option<Vec<EntityPiece>> {
    if cut_params.is_empty() || !cut_params.iter().all(|value| value.is_finite()) {
        return None;
    }
    if !is_piece_entity_kind(kind) {
        return None;
    }
    let needed = param_count(kind);
    if params.len() < needed || !params[..needed].iter().all(|value| value.is_finite()) {
        return None;
    }
    let cuts = js_sorted(cut_params);
    let distinct = if kind == "circle" {
        js_sorted(&cuts.iter().map(|c| mod360(*c)).collect::<Vec<_>>())
    } else {
        cuts.clone()
    };
    if distinct.windows(2).any(|pair| pair[1] == pair[0]) {
        return None;
    }
    let last = cuts.len() - 1;
    match kind {
        "line" => {
            if cuts[0] <= 0.0 || cuts[last] >= 1.0 {
                return None;
            }
            let mut points = vec![[params[0], params[1]]];
            for t in &cuts {
                points.push([
                    params[0] + t * (params[2] - params[0]),
                    params[1] + t * (params[3] - params[1]),
                ]);
            }
            points.push([params[2], params[3]]);
            Some(
                points
                    .windows(2)
                    .map(|pair| EntityPiece {
                        kind: "line",
                        params: vec![pair[0][0], pair[0][1], pair[1][0], pair[1][1]],
                    })
                    .collect(),
            )
        }
        "arc" => {
            let (cx, cy, r, a0, a1) = (params[0], params[1], params[2], params[3], params[4]);
            let sweep = arc_sweep(a0, a1);
            let rel: Vec<f64> = cuts.iter().map(|c| c - a0).collect();
            if rel[0] <= 0.0 || rel[last] >= sweep {
                return None;
            }
            let mut angles = vec![a0];
            angles.extend(rel.iter().map(|s| mod360(a0 + s)));
            angles.push(a1);
            Some(
                angles
                    .windows(2)
                    .map(|pair| EntityPiece {
                        kind: "arc",
                        params: vec![cx, cy, r, pair[0], pair[1]],
                    })
                    .collect(),
            )
        }
        "circle" => {
            if cuts.len() < 2 {
                return None;
            }
            let (cx, cy, r) = (params[0], params[1], params[2]);
            let angles = js_sorted(&cuts.iter().map(|c| mod360(*c)).collect::<Vec<_>>());
            Some(
                (0..angles.len())
                    .map(|i| EntityPiece {
                        kind: "arc",
                        params: vec![cx, cy, r, angles[i], angles[(i + 1) % angles.len()]],
                    })
                    .collect(),
            )
        }
        _ => {
            if cuts[0] <= 0.0 || cuts[last] >= 1.0 {
                return None;
            }
            let mut pieces = Vec::new();
            let mut rest = bezier_ctrl(params);
            let mut consumed = 0.0;
            for t in &cuts {
                // Each cut is re-expressed on the remaining tail, [consumed, 1].
                let (head, tail) = split_bezier(&rest, (t - consumed) / (1.0 - consumed));
                pieces.push(EntityPiece {
                    kind: "spline",
                    params: head.iter().flatten().copied().collect(),
                });
                rest = tail;
                consumed = *t;
            }
            pieces.push(EntityPiece {
                kind: "spline",
                params: rest.iter().flatten().copied().collect(),
            });
            // The endpoints are the entity's own numbers, not de Casteljau's.
            pieces[0].params[0] = params[0];
            pieces[0].params[1] = params[1];
            let end = pieces.len() - 1;
            pieces[end].params[6] = params[6];
            pieces[end].params[7] = params[7];
            Some(pieces)
        }
    }
}

// ─── the document plan ───

/// The slots of a piece that `cut_entity` copied from the entity.
fn copied_slots(kind: &str, index: usize, last: usize) -> Vec<usize> {
    let mut slots = Vec::new();
    if kind == "arc" || kind == "circle" {
        slots.extend([0, 1, 2]);
    }
    if index == 0 {
        if kind == "line" || kind == "spline" {
            slots.extend([0, 1]);
        }
        if kind == "arc" {
            slots.push(3);
        }
    }
    if index == last {
        if kind == "line" {
            slots.extend([2, 3]);
        }
        if kind == "spline" {
            slots.extend([6, 7]);
        }
        if kind == "arc" {
            slots.push(4);
        }
    }
    slots
}

/// Interior numbers land on the document grid; copied ones stay the entity's.
fn on_grid(kind: &str, params: &[f64], index: usize, last: usize) -> Vec<f64> {
    let copied = copied_slots(kind, index, last);
    params
        .iter()
        .enumerate()
        .map(|(slot, value)| {
            if copied.contains(&slot) {
                *value
            } else {
                round_stored(*value)
            }
        })
        .collect()
}

/// A ref to one piece of the plan: the whole piece or one of its vertices.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct PieceRef {
    pub piece: usize,
    pub vertex: Option<&'static str>,
}

impl PieceRef {
    pub(crate) fn whole(piece: usize) -> Self {
        Self {
            piece,
            vertex: None,
        }
    }

    pub(crate) fn at(piece: usize, vertex: &'static str) -> Self {
        Self {
            piece,
            vertex: Some(vertex),
        }
    }
}

/// One operand of an authored tie: a piece, or a target string passed to
/// `add_constraint` verbatim (a cutter's `vertex:` or `entity:` id).
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum TieTarget {
    Piece(PieceRef),
    Text(String),
}

/// `PlannedPieceConstraint`.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct PlannedConstraint {
    pub kind: &'static str,
    pub targets: Vec<TieTarget>,
    pub value: Option<f64>,
    pub sign: Option<f64>,
}

impl PlannedConstraint {
    pub(crate) fn pieces(kind: &'static str, refs: &[PieceRef]) -> Self {
        Self {
            kind,
            targets: refs.iter().map(|r| TieTarget::Piece(*r)).collect(),
            value: None,
            sign: None,
        }
    }
}

/// `PlannedPiece`.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct PlannedPiece {
    pub kind: &'static str,
    pub params: Vec<f64>,
    pub kept: bool,
    pub keeps_id: bool,
}

/// `PlannedConstraintRewrite`: the named ref fields (and optionally the kind)
/// of an existing row change; its id, value and label stay.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct ConstraintRewrite {
    pub constraint_id: String,
    pub set: Vec<(&'static str, PieceRef)>,
    pub kind: Option<&'static str>,
    pub clear: Vec<&'static str>,
}

/// `PieceRewritePlan`'s accepted arm.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct PieceRewritePlan {
    pub entity_id: String,
    pub pieces: Vec<PlannedPiece>,
    pub remove_constraint_ids: Vec<String>,
    pub rewrites: Vec<ConstraintRewrite>,
    pub add_constraints: Vec<PlannedConstraint>,
}

/// The entity id and key a local ref names, the longest matching id winning.
fn parse_local_ref(reference: &str, entity_ids: &[&str]) -> Option<(String, String)> {
    let mut best: Option<(String, String)> = None;
    for id in entity_ids {
        let Some(key) = ref_key_str(reference, id) else {
            continue;
        };
        if best.as_ref().is_none_or(|(held, _)| id.len() > held.len()) {
            best = Some(((*id).to_string(), key));
        }
    }
    best
}

fn own_keys(kind: &str) -> &'static [&'static str] {
    match kind {
        "line" => &["start", "end"],
        "arc" => &["start", "end", "center"],
        "circle" => &["center"],
        _ => &["start", "end", "c1", "c2"],
    }
}

/// `blockingReason`: a constraint on the entity with no form after a cut.
fn blocking_reason(c: &Map<String, Value>, entity_id: &str, kind: &str) -> Option<String> {
    let refs = string_refs(c);
    let bare = refs
        .iter()
        .any(|(_, r)| ref_key_str(r, entity_id).as_deref() == Some(""));
    let id = constraint_id(c);
    if kind_is(c, "group") {
        return Some(format!(
            "the entity is held by group constraint \"{id}\"; ungroup first"
        ));
    }
    if kind_is(c, "projection") {
        return Some(format!(
            "the entity is projected geometry held by constraint \"{id}\"; projected geometry is derived, edit its source instead"
        ));
    }
    if kind_is(c, "fixed") && bare {
        return Some(format!(
            "constraint \"{id}\" fixes the whole entity; remove it first"
        ));
    }
    // On an arc or circle `equal_length` means equal radius, a carrier relation
    // the first piece keeps; only a line's length has no form across pieces.
    if kind_is(c, "equal_length") && bare && kind == "line" {
        return Some(format!(
            "constraint \"{id}\" is an equal_length on the entity, which has no form across its pieces; remove it first"
        ));
    }
    if kind_is(c, "midpoint")
        && c.get("line")
            .and_then(Value::as_str)
            .is_some_and(|line| ref_key_str(line, entity_id).as_deref() == Some(""))
    {
        return Some(format!(
            "constraint \"{id}\" is a midpoint on the entity, whose midpoint is no piece's midpoint; remove it first"
        ));
    }
    if kind_is(c, "ngon") {
        return Some(format!(
            "the entity belongs to n-gon constraint \"{id}\"; remove it first"
        ));
    }
    for (_, reference) in &refs {
        let Some(key) = ref_key_str(reference, entity_id) else {
            continue;
        };
        if key.is_empty() {
            continue;
        }
        if key == "c1" || key == "c2" {
            return Some(format!(
                "constraint \"{id}\" names the spline handle \"{key}\", which the cut moves; remove it first"
            ));
        }
        if !own_keys(kind).contains(&key.as_str()) {
            return Some(format!(
                "constraint \"{id}\" names the point \"{key}\", which the cut cannot carry"
            ));
        }
    }
    None
}

/// `memberHeldIds`: the projection that owns each entity id (the last one
/// written wins, as a `Map.set` overwrite did).
fn member_held_ids(view: &SketchView) -> BTreeMap<String, String> {
    let mut held = BTreeMap::new();
    for c in view.constraint_rows() {
        if !kind_is(c, "projection") {
            continue;
        }
        if let Some(target) = c.get("target").and_then(Value::as_str) {
            let bare = target.strip_prefix('$').unwrap_or(target);
            held.insert(bare.to_string(), constraint_id(c));
        }
        if let Some(members) = c.get("members").and_then(Value::as_object) {
            for member in members.values().filter_map(Value::as_str) {
                held.insert(member.to_string(), constraint_id(c));
            }
        }
    }
    held
}

/// `pieceOfParam`: the piece a native parameter falls in.
pub(crate) fn piece_of_param(kind: &str, params: &[f64], cuts: &[f64], param: f64) -> usize {
    if kind == "circle" {
        // Circle pieces start at the smallest cut and wrap through the seam.
        let angles = js_sorted(&cuts.iter().map(|c| mod360(*c)).collect::<Vec<_>>());
        let a = mod360(param);
        for i in 0..angles.len() {
            let lo = angles[i];
            let hi = if i + 1 < angles.len() {
                angles[i + 1]
            } else {
                angles[0] + 360.0
            };
            let rel = if a >= lo { a } else { a + 360.0 };
            if rel >= lo && rel < hi {
                return i;
            }
        }
        return 0;
    }
    // An arc parameter outside the sweep, a line foot past an end: the nearer
    // end piece holds it, which is the carrier either way.
    let mut value = param;
    if kind == "arc" {
        let sweep = arc_sweep(params[3], params[4]);
        let rel = param - params[3];
        if rel > sweep {
            value = if rel - sweep < 360.0 - rel {
                params[3] + sweep
            } else {
                params[3]
            };
        }
    }
    cuts.iter().filter(|cut| value > **cut).count()
}

/// Chord quality for pinning a point on a circle by its distance to another.
fn chord_quality(from_deg: f64, to_deg: f64) -> f64 {
    ((mod360(to_deg - from_deg) * DEG) / 2.0).cos().abs()
}

/// `planPieceRewrite`: the rewrite of `entity_id` cut at `cut_params`, keeping
/// the pieces whose `keep` flag is set. The refusal is the TypeScript reason.
pub(crate) fn plan_piece_rewrite(
    view: &SketchView,
    entity_id: &str,
    cut_params: &[f64],
    keep: &[bool],
) -> Result<PieceRewritePlan, String> {
    let Some(entity) = view.entity(entity_id) else {
        return Err(format!(
            "entity \"{entity_id}\" names no entity in the sketch"
        ));
    };
    let kind = entity.get("kind").and_then(Value::as_str).unwrap_or("");
    if !is_piece_entity_kind(kind) {
        return Err(format!("a {} cannot be cut into pieces", kind_text(entity)));
    }
    let params = view.params(entity_id);
    let cuts = js_sorted(cut_params);
    let Some(raw) = cut_entity(kind, &params, &cuts) else {
        return Err(format!(
            "the cut parameters do not lie strictly inside \"{entity_id}\""
        ));
    };
    if keep.len() != raw.len() {
        return Err(format!(
            "keep names {} piece(s), the cut makes {}",
            keep.len(),
            raw.len()
        ));
    }
    let Some(first) = keep.iter().position(|kept| *kept) else {
        return Err("the rewrite keeps no piece; delete the entity instead".to_string());
    };
    if let Some(held) = member_held_ids(view).get(entity_id) {
        return Err(format!(
            "the entity is projected geometry held by constraint \"{held}\"; projected geometry is derived, edit its source instead"
        ));
    }
    for c in view.constraint_rows() {
        let named = string_refs(c)
            .iter()
            .any(|(_, r)| ref_key_str(r, entity_id).is_some())
            || c.get("refs")
                .and_then(Value::as_array)
                .is_some_and(|refs| refs.iter().any(|r| ref_matches_entity(Some(r), entity_id)))
            || ref_matches_entity(c.get("circle"), entity_id);
        if !named {
            continue;
        }
        if let Some(reason) = blocking_reason(c, entity_id, kind) {
            return Err(reason);
        }
    }

    let last = raw.len() - 1;
    let pieces: Vec<PlannedPiece> = raw
        .iter()
        .enumerate()
        .map(|(index, piece)| PlannedPiece {
            kind: piece.kind,
            params: on_grid(kind, &piece.params, index, last),
            kept: keep[index],
            keeps_id: index == first,
        })
        .collect();

    let entity_ids: Vec<&str> = view
        .entities
        .iter()
        .filter_map(|row| row.get("id").and_then(Value::as_str))
        .collect();
    let mut kind_of: BTreeMap<&str, &str> = BTreeMap::new();
    for row in view.entities.iter().filter_map(Value::as_object) {
        if let Some(id) = row.get("id").and_then(Value::as_str) {
            kind_of.insert(id, row.get("kind").and_then(Value::as_str).unwrap_or(""));
        }
    }
    let point_of = |reference: &str| -> Option<Point> {
        let (id, key) = parse_local_ref(reference, &entity_ids)?;
        let other_kind = kind_of.get(id.as_str()).copied().unwrap_or("");
        // A bare point entity names its only vertex; any other bare entity is a
        // curve, not a point.
        let key = if key.is_empty() {
            if other_kind == "point" {
                "xy".to_string()
            } else {
                String::new()
            }
        } else {
            key
        };
        if key.is_empty() {
            return None;
        }
        entity_point_xy(other_kind, &view.params(&id), &key)
    };
    let mut ends: Vec<(Point, usize)> = Vec::new();
    if kind != "circle" {
        for key in ["start", "end"] {
            if let Some(at) = entity_point_xy(kind, &params, key) {
                ends.push((at, if key == "start" { 0 } else { last }));
            }
        }
    }
    // Whether another curve has an end on this point: an end-to-end joint.
    let meets_at = |other_id: &str, at: Point| -> bool {
        let other_kind = kind_of.get(other_id).copied().unwrap_or("");
        let other_params = view.params(other_id);
        ["start", "end"].iter().any(|key| {
            entity_point_xy(other_kind, &other_params, key)
                .is_some_and(|p| js_hypot(p[0] - at[0], p[1] - at[1]) <= TOL_TOPOLOGY_MERGE)
        })
    };
    // The piece that holds a coincident between this entity and `other_id`.
    let contact_piece = |other_id: &str| -> Option<usize> {
        for c in view.constraint_rows() {
            if !kind_is(c, "coincident") {
                continue;
            }
            let (Some(a), Some(b)) = (
                c.get("a").and_then(Value::as_str),
                c.get("b").and_then(Value::as_str),
            ) else {
                continue;
            };
            for (mine, theirs) in [(a, b), (b, a)] {
                let Some(key) = ref_key_str(mine, entity_id) else {
                    continue;
                };
                if parse_local_ref(theirs, &entity_ids)
                    .map(|(id, _)| id)
                    .as_deref()
                    != Some(other_id)
                {
                    continue;
                }
                if key == "start" {
                    return Some(0);
                }
                if key == "end" {
                    return Some(last);
                }
                if !key.is_empty() {
                    continue;
                }
                let foot = point_of(theirs).and_then(|at| point_on_entity(kind, &params, at));
                if let Some(foot) = foot {
                    return Some(piece_of_param(kind, &params, &cuts, foot.param));
                }
            }
        }
        None
    };

    let mut remove_constraint_ids = Vec::new();
    let mut rewrites = Vec::new();
    for c in view.constraint_rows() {
        let refs = string_refs(c);
        if !refs
            .iter()
            .any(|(_, r)| ref_key_str(r, entity_id).is_some())
        {
            continue;
        }
        if kind_is(c, "length") {
            if keep[0] && keep[last] {
                rewrites.push(ConstraintRewrite {
                    constraint_id: constraint_id(c),
                    kind: Some("point_distance"),
                    clear: vec!["target"],
                    set: vec![
                        ("a", PieceRef::at(0, "start")),
                        ("b", PieceRef::at(last, "end")),
                    ],
                });
            } else {
                remove_constraint_ids.push(constraint_id(c));
            }
            continue;
        }

        let mut set = Vec::new();
        let mut drop = false;
        for (field, reference) in &refs {
            let Some(key) = ref_key_str(reference, entity_id) else {
                continue;
            };
            let target = match key.as_str() {
                "start" => PieceRef::at(0, "start"),
                "end" => PieceRef::at(last, "end"),
                "center" => PieceRef::at(first, "center"),
                _ => {
                    // The bare entity: a carrier relation unless it is a joint
                    // or a locus.
                    let others: Vec<&(&str, &str)> =
                        refs.iter().filter(|(other, _)| other != field).collect();
                    let mut piece = first;
                    if kind_is(c, "tangent") {
                        let other_ids: Vec<String> = others
                            .iter()
                            .filter_map(|(_, r)| parse_local_ref(r, &entity_ids))
                            .filter(|(id, _)| id != entity_id)
                            .map(|(id, _)| id)
                            .collect();
                        // The solver reads a tangent's contact from the
                        // coincident between the same two curves, so the
                        // tangent follows that coincident to its piece; only
                        // without one does an end the partner touches decide.
                        let contact = if other_ids.len() == 1 {
                            contact_piece(&other_ids[0])
                        } else {
                            None
                        };
                        if let Some(contact) = contact {
                            piece = contact;
                        } else {
                            let joint: Vec<&(Point, usize)> = ends
                                .iter()
                                .filter(|(at, _)| other_ids.iter().any(|id| meets_at(id, *at)))
                                .collect();
                            if joint.len() == 1 {
                                piece = joint[0].1;
                            }
                        }
                    } else if kind_is(c, "coincident") && others.len() == 1 {
                        let foot =
                            point_of(others[0].1).and_then(|at| point_on_entity(kind, &params, at));
                        if let Some(foot) = foot {
                            piece = piece_of_param(kind, &params, &cuts, foot.param);
                        }
                        // A line or arc carrier still holds the point when its
                        // piece is gone.
                        if !keep[piece] && kind != "spline" {
                            piece = first;
                        }
                    }
                    PieceRef::whole(piece)
                }
            };
            if !keep[target.piece] {
                drop = true;
                break;
            }
            let unchanged = target.piece == first
                && match target.vertex {
                    None => key.is_empty(),
                    Some(vertex) => vertex == key,
                };
            if !unchanged {
                set.push((*field, target));
            }
        }
        if drop {
            remove_constraint_ids.push(constraint_id(c));
        } else if !set.is_empty() {
            rewrites.push(ConstraintRewrite {
                constraint_id: constraint_id(c),
                set,
                kind: None,
                clear: Vec::new(),
            });
        }
    }

    let mut add_constraints = Vec::new();
    let mut joints: Vec<(usize, usize)> = (0..last)
        .filter(|i| keep[*i] && keep[i + 1])
        .map(|i| (i, i + 1))
        .collect();
    if kind == "circle" && keep[last] && keep[0] {
        joints.push((last, 0));
    }
    for (a, b) in &joints {
        add_constraints.push(PlannedConstraint::pieces(
            "coincident",
            &[PieceRef::at(*a, "end"), PieceRef::at(*b, "start")],
        ));
        let pair = [PieceRef::whole(*a), PieceRef::whole(*b)];
        if kind == "line" {
            add_constraints.push(PlannedConstraint::pieces("colinear", &pair));
        } else if kind == "spline" {
            add_constraints.push(PlannedConstraint::pieces("tangent", &pair));
        } else if *b != 0 {
            add_constraints.push(PlannedConstraint::pieces(
                "concentric",
                &[PieceRef::whole(first), PieceRef::whole(*b)],
            ));
        }
    }
    add_constraints.extend(joint_pins(kind, &params, &pieces, &joints));

    Ok(PieceRewritePlan {
        entity_id: entity_id.to_string(),
        pieces,
        remove_constraint_ids,
        rewrites,
        add_constraints,
    })
}

/// `jointPins`: one dimension per joint, so the split point does not slide.
fn joint_pins(
    kind: &str,
    params: &[f64],
    pieces: &[PlannedPiece],
    joints: &[(usize, usize)],
) -> Vec<PlannedConstraint> {
    let mut out = Vec::new();
    if kind == "line" {
        for (a, _) in joints {
            let p = &pieces[*a].params;
            out.push(PlannedConstraint {
                value: Some(round_stored(js_hypot(p[2] - p[0], p[3] - p[1]))),
                ..PlannedConstraint::pieces("length", &[PieceRef::whole(*a)])
            });
        }
        return out;
    }
    let last = pieces.len() - 1;
    if kind == "arc" {
        for (a, b) in joints {
            // Pin against points already held: the arc's own ends and the
            // previous joint, which this loop pinned one step earlier.
            let mut candidates = Vec::new();
            if pieces[0].kept {
                candidates.push((PieceRef::at(0, "start"), params[3]));
            }
            if pieces[last].kept {
                candidates.push((PieceRef::at(last, "end"), params[4]));
            }
            if *a > 0 {
                candidates.push((PieceRef::at(*a, "start"), pieces[*a].params[3]));
            }
            if !candidates.is_empty() {
                out.push(chord_pin(
                    params[2],
                    PieceRef::at(*b, "start"),
                    pieces[*b].params[3],
                    &candidates,
                ));
            }
        }
        return out;
    }
    if kind == "circle" && !joints.is_empty() && pieces[0].kept {
        let r = params[2];
        let seam = pieces[0].params[3];
        // A closed curve has no end to measure from, so the first cut is held
        // by its offset from the centre along the axis that moves fastest with
        // the angle there.
        let use_x = (seam * DEG).sin().abs() >= (seam * DEG).cos().abs();
        let offset = round_stored(
            r * if use_x {
                (seam * DEG).cos()
            } else {
                (seam * DEG).sin()
            },
        );
        out.push(PlannedConstraint {
            value: Some(offset.abs()),
            sign: Some(if offset >= 0.0 { 1.0 } else { -1.0 }),
            ..PlannedConstraint::pieces(
                if use_x {
                    "point_distance_x"
                } else {
                    "point_distance_y"
                },
                &[PieceRef::at(0, "center"), PieceRef::at(0, "start")],
            )
        });
        for (_, b) in joints {
            if *b == 0 {
                continue;
            }
            let candidates = [
                (PieceRef::at(0, "start"), seam),
                (PieceRef::at(b - 1, "start"), pieces[b - 1].params[3]),
            ];
            out.push(chord_pin(
                r,
                PieceRef::at(*b, "start"),
                pieces[*b].params[3],
                &candidates,
            ));
        }
    }
    out
}

fn chord_pin(
    r: f64,
    point: PieceRef,
    at_deg: f64,
    candidates: &[(PieceRef, f64)],
) -> PlannedConstraint {
    let mut best = candidates[0];
    for candidate in candidates {
        if chord_quality(at_deg, candidate.1) > chord_quality(at_deg, best.1) {
            best = *candidate;
        }
    }
    let chord = 2.0 * r * ((mod360(at_deg - best.1) * DEG) / 2.0).sin().abs();
    PlannedConstraint {
        value: Some(round_stored(chord)),
        ..PlannedConstraint::pieces("point_distance", &[best.0, point])
    }
}
