//! `fillet_corners`: round sketch corners by trimming both straight sides to
//! their tangent points and joining them with one authored arc per corner.
//!
//! A port of `utils/yamlMutations/sketchFillet.ts`; the corner math is
//! `fillet_geometry.rs`. Every corner is validated before the first write, and
//! the constraint policy is the TypeScript one: the joint coincidents go, a
//! side `length` becomes the overall size or the remaining straight run, an
//! `equal_length` between differently trimmed sides becomes a `parallel` (or
//! goes), and a corner whose angle the shared vertex carried gets an axis or
//! `angle` constraint back. Every new arc carries a `radius`.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{json, Map, Value};

use doc_core::refusal::Refusal;

use super::add_constraint::{add_constraint, warn, AddEnv, ConstraintAdd};
use super::angle::label_is_supplement;
use super::copy_math::js_hypot;
use super::fillet_geometry::{
    corner_sides, plan_fillet_geometry, FilletCornerPick, FilletGeometry,
};
use super::geometry::ref_matches_entity;
use super::geometry::CONSTRAINT_REF_FIELDS;
use super::ids::mint_entity_id;
use super::inferred_points::entity_list;
use super::pattern::number_array;
use super::pieces::{
    constraint_id, js_max, js_min, kind_is, Point, SketchView, TOL_TOPOLOGY_MERGE,
};
use super::{find_sketch, find_sketch_mut, materialize};
use crate::mutations::round_stored;

const AXIS_ANGLE_TOL: f64 = 1e-6;
const PARALLEL_TOL: f64 = 1e-6;
const OVERALL_TOL_REL: f64 = 1e-4;
const OVERALL_TOL_ABS: f64 = 1e-4;

/// `PlannedFilletConstraint`: one row the step authors after the trims.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct FilletConstraint {
    pub kind: &'static str,
    pub targets: Vec<String>,
    pub value: Option<f64>,
    pub pos: Option<Point>,
    pub sign: Option<f64>,
}

impl FilletConstraint {
    fn new(kind: &'static str, targets: Vec<String>) -> Self {
        Self {
            kind,
            targets,
            value: None,
            pos: None,
            sign: None,
        }
    }
}

/// `PlannedFilletCorner`: the geometry plus its joint coincidents.
pub(crate) struct PlannedCorner {
    pub geometry: FilletGeometry,
    pub remove_constraint_ids: Vec<String>,
}

/// `FilletSketchPlan`'s accepted arm.
pub(crate) struct FilletPlan {
    pub corners: Vec<PlannedCorner>,
    pub remove_constraint_ids: Vec<String>,
    pub add_constraints: Vec<FilletConstraint>,
}

/// Every ref string a constraint carries (`constraintRefs`), with the `refs`
/// list kept whole: a non-string element simply never matches.
fn constraint_refs(c: &Map<String, Value>) -> Vec<&Value> {
    let mut refs: Vec<&Value> = CONSTRAINT_REF_FIELDS
        .iter()
        .filter_map(|field| c.get(*field).filter(|value| value.is_string()))
        .collect();
    if let Some(list) = c.get("refs").and_then(Value::as_array) {
        refs.extend(list.iter());
    }
    if let Some(circle) = c.get("circle").filter(|value| value.is_string()) {
        refs.push(circle);
    }
    refs
}

fn touches_entity(c: &Map<String, Value>, entity_id: &str) -> bool {
    constraint_refs(c)
        .into_iter()
        .any(|r| ref_matches_entity(Some(r), entity_id))
}

fn is_vertex_key_ref(reference: &Value, entity_id: &str, key: &str) -> bool {
    reference.as_str() == Some(format!("${entity_id}{key}").as_str())
}

fn touches_vertex(c: &Map<String, Value>, entity_id: &str, key: &str) -> bool {
    constraint_refs(c)
        .into_iter()
        .any(|r| is_vertex_key_ref(r, entity_id, key))
}

fn is_joint(c: &Map<String, Value>, corner: &FilletCornerPick) -> bool {
    if !kind_is(c, "coincident") {
        return false;
    }
    let (Some(a), Some(b)) = (
        c.get("a").filter(|v| v.is_string()),
        c.get("b").filter(|v| v.is_string()),
    ) else {
        return false;
    };
    let forward = is_vertex_key_ref(a, &corner.a, &corner.a_vertex)
        && is_vertex_key_ref(b, &corner.b, &corner.b_vertex);
    let backward = is_vertex_key_ref(a, &corner.b, &corner.b_vertex)
        && is_vertex_key_ref(b, &corner.a, &corner.a_vertex);
    forward || backward
}

/// `LineInfo`.
#[derive(Clone)]
struct LineInfo {
    id: String,
    params: Vec<f64>,
    start: Point,
    dir: Point,
    length: f64,
    construction: bool,
}

fn line_info(row: &Map<String, Value>, params: Vec<f64>) -> Option<LineInfo> {
    if !kind_is(row, "line") || params.len() < 4 {
        return None;
    }
    let (x0, y0, x1, y1) = (params[0], params[1], params[2], params[3]);
    if ![x0, y0, x1, y1].iter().all(|v| v.is_finite()) {
        return None;
    }
    let (dx, dy) = (x1 - x0, y1 - y0);
    let length = js_hypot(dx, dy);
    if length.is_nan() || length <= 0.0 {
        return None;
    }
    Some(LineInfo {
        id: row
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        params,
        start: [x0, y0],
        dir: [dx / length, dy / length],
        length,
        construction: row.get("construction") == Some(&Value::Bool(true)),
    })
}

fn axis_of(line: &LineInfo) -> Option<&'static str> {
    if line.dir[1].abs() <= AXIS_ANGLE_TOL {
        return Some("horizontal");
    }
    if line.dir[0].abs() <= AXIS_ANGLE_TOL {
        return Some("vertical");
    }
    None
}

fn cross(a: Point, b: Point) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}

fn dot(a: Point, b: Point) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}

fn sub(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1]]
}

fn pair_key(a: &str, b: &str) -> String {
    let mut pair = [a, b];
    pair.sort_unstable();
    pair.join("|")
}

/// `overallPair`: the unambiguous pair of parallel sides perpendicular to the
/// dimensioned side whose separation is the typed value.
fn overall_pair<'a>(
    side: &LineInfo,
    value: f64,
    lines: &'a [LineInfo],
    neighbour_ids: &BTreeSet<String>,
    used_pairs: &BTreeSet<String>,
) -> Option<(&'a LineInfo, &'a LineInfo, f64)> {
    let tol = js_max(OVERALL_TOL_ABS, value.abs() * OVERALL_TOL_REL);
    let mut candidates: Vec<(&LineInfo, &LineInfo, String, bool)> = Vec::new();
    for line in lines {
        if line.id == side.id || line.construction != side.construction {
            continue;
        }
        if dot(line.dir, side.dir).abs() > PARALLEL_TOL {
            continue;
        }
        for point in lines {
            if point.id == side.id || point.id == line.id {
                continue;
            }
            if point.construction != side.construction {
                continue;
            }
            if cross(line.dir, point.dir).abs() > PARALLEL_TOL {
                continue;
            }
            let separation = cross(line.dir, sub(point.start, line.start)).abs();
            if (separation - value).abs() > tol {
                continue;
            }
            let from_line = cross(line.dir, sub(side.start, line.start));
            let from_point = cross(line.dir, sub(side.start, point.start));
            if from_line * from_point > 0.0 {
                continue;
            }
            let key = pair_key(&line.id, &point.id);
            if used_pairs.contains(&key) {
                continue;
            }
            let neighbour = neighbour_ids.contains(&line.id) || neighbour_ids.contains(&point.id);
            candidates.push((line, point, key, neighbour));
        }
    }
    if candidates.is_empty() {
        return None;
    }
    let preferred: Vec<_> = candidates.iter().filter(|c| c.3).cloned().collect();
    let pool = if preferred.is_empty() {
        candidates
    } else {
        preferred
    };
    let keys: BTreeSet<&String> = pool.iter().map(|c| &c.2).collect();
    if keys.len() > 1 {
        return None;
    }
    let (line, point, _, _) = pool[0].clone();
    let signed = cross(line.dir, sub(point.start, line.start));
    Some((line, point, if signed >= 0.0 { 1.0 } else { -1.0 }))
}

fn trim_total(side_id: &str, corners: &[PlannedCorner]) -> f64 {
    let mut total = 0.0;
    for corner in corners {
        if corner.geometry.a == side_id || corner.geometry.b == side_id {
            total += corner.geometry.tangent_distance;
        }
    }
    total
}

const DIRECTION_KINDS: [&str; 6] = [
    "horizontal",
    "vertical",
    "angle",
    "parallel",
    "normal",
    "colinear",
];

fn has_direction_constraint(view: &SketchView, entity_id: &str) -> bool {
    view.constraint_rows().any(|c| {
        c.get("kind")
            .and_then(Value::as_str)
            .is_some_and(|kind| DIRECTION_KINDS.contains(&kind))
            && touches_entity(c, entity_id)
    })
}

fn axis_constraint_kind(
    view: &SketchView,
    added_axis: &BTreeMap<String, &'static str>,
    entity_id: &str,
) -> Option<&'static str> {
    if let Some(added) = added_axis.get(entity_id) {
        return Some(added);
    }
    for c in view.constraint_rows() {
        for axis in ["horizontal", "vertical"] {
            if kind_is(c, axis) && touches_entity(c, entity_id) {
                return Some(axis);
            }
        }
    }
    None
}

/// `directionAngle`: the solver's unsigned angle between the stored
/// directions, in degrees, or None for a (near) straight pair.
fn direction_angle(a: &LineInfo, b: &LineInfo) -> Option<f64> {
    let cosine = js_max(-1.0, js_min(1.0, dot(a.dir, b.dir)));
    let theta = cosine.acos() * (180.0 / std::f64::consts::PI);
    if !theta.is_finite() || theta < 1e-6 || 180.0 - theta < 1e-6 {
        return None;
    }
    Some(round_stored(theta))
}

/// `angleLabelPos`: a vertex-relative label offset on the interior bisector.
fn angle_label_pos(corner: &FilletGeometry) -> Option<Point> {
    let bx = corner.center[0] - corner.corner[0];
    let by = corner.center[1] - corner.corner[1];
    let length = js_hypot(bx, by);
    if length.is_nan() || length <= 1e-12 {
        return None;
    }
    let radius = js_max(js_max(corner.radius * 2.0, corner.tangent_distance), 1e-3);
    Some([
        round_stored((bx / length) * radius),
        round_stored((by / length) * radius),
    ])
}

/// `displayedCornerAngle`: the number the label at `pos` shows.
fn displayed_corner_angle(a: &LineInfo, b: &LineInfo, theta: f64, pos: Point) -> f64 {
    let supplement = label_is_supplement(
        ([a.params[0], a.params[1]], [a.params[2], a.params[3]]),
        ([b.params[0], b.params[1]], [b.params[2], b.params[3]]),
        pos,
    );
    round_stored(if supplement { 180.0 - theta } else { theta })
}

/// A stored `pos` pair, when the row carries one.
fn stored_pos(c: &Map<String, Value>) -> Option<Point> {
    let pos = c.get("pos")?.as_array()?;
    let slot = |i: usize| pos.get(i).and_then(Value::as_f64).unwrap_or(f64::NAN);
    Some([slot(0), slot(1)])
}

/// `planFilletCorners`: the geometry plus the constraints to delete and author.
pub(crate) fn plan_fillet_corners(
    view: &SketchView,
    radius: f64,
    corners: &[FilletCornerPick],
) -> Result<FilletPlan, String> {
    let has_entity = |id: &str| {
        view.entities
            .iter()
            .any(|row| row.get("id").and_then(Value::as_str) == Some(id))
    };
    for (index, corner) in corners.iter().enumerate() {
        for (id, key) in [(&corner.a, "a"), (&corner.b, "b")] {
            if !has_entity(id) {
                return Err(format!(
                    "corner {index}: side \"{id}\" ({key}) names no entity in the sketch"
                ));
            }
        }
    }

    let held_by_projection: BTreeSet<String> = view
        .constraint_rows()
        .filter(|c| kind_is(c, "projection"))
        .filter_map(|c| c.get("target").and_then(Value::as_str))
        .map(|target| target.strip_prefix('$').unwrap_or(target).to_string())
        .collect();
    let sides = corner_sides(view.entities, view.initial, &held_by_projection);
    let geometry = plan_fillet_geometry(&sides, corners, radius)?;
    let fid = view.id_text();

    let mut planned = Vec::new();
    for (index, (corner, geo)) in corners.iter().zip(geometry).enumerate() {
        let place = format!("corner {index}");
        let joint_ids: Vec<String> = view
            .constraint_rows()
            .filter(|c| is_joint(c, corner))
            .map(constraint_id)
            .collect();

        // A tangent between the two sides says the corner is already a blend.
        if let Some(tangent) = view.constraint_rows().find(|c| {
            kind_is(c, "tangent") && touches_entity(c, &corner.a) && touches_entity(c, &corner.b)
        }) {
            return Err(format!(
                "{place}: sides \"{}\" and \"{}\" already meet tangentially (constraint \"{}\"); there is no corner to fillet",
                corner.a,
                corner.b,
                constraint_id(tangent)
            ));
        }

        for (side, key) in [(&corner.a, &corner.a_vertex), (&corner.b, &corner.b_vertex)] {
            if let Some(second) = view.constraint_rows().find(|c| {
                kind_is(c, "coincident")
                    && !joint_ids.contains(&constraint_id(c))
                    && touches_vertex(c, side, key)
            }) {
                return Err(format!(
                    "{place}: the trimmed endpoint \"{side}:{key}\" carries a second coincident (constraint \"{}\"); a T-junction or duplicate joint is ambiguous",
                    constraint_id(second)
                ));
            }
            if let Some(fixed) = view.constraint_rows().find(|c| {
                kind_is(c, "fixed") && (touches_entity(c, side) || touches_vertex(c, side, key))
            }) {
                return Err(format!(
                    "{place}: constraint \"{}\" is a fixed on the trimmed endpoint \"{side}:{key}\"; remove or re-anchor it first",
                    constraint_id(fixed)
                ));
            }
            // A group holds the side's current form, which the trim changes.
            if let Some(group) = view
                .constraint_rows()
                .find(|c| kind_is(c, "group") && touches_entity(c, side))
            {
                return Err(format!(
                    "{place}: side \"{side}\" is held by group constraint \"{}\"; ungroup first",
                    constraint_id(group)
                ));
            }
            if let Some(dimension) = view
                .constraint_rows()
                .find(|c| c.contains_key("value") && touches_vertex(c, side, key))
            {
                return Err(format!(
                    "{place}: constraint \"{}\" dimensions the trimmed endpoint \"{side}:{key}\"; remove or re-anchor it first",
                    constraint_id(dimension)
                ));
            }
        }
        let mut remove = Vec::new();
        for id in joint_ids {
            if !remove.contains(&id) {
                remove.push(id);
            }
        }
        planned.push(PlannedCorner {
            geometry: geo,
            remove_constraint_ids: remove,
        });
    }

    let lines: Vec<LineInfo> = view
        .entities
        .iter()
        .filter_map(Value::as_object)
        .filter_map(|row| {
            let id = row.get("id").and_then(Value::as_str).unwrap_or("");
            line_info(row, view.params(id))
        })
        .collect();
    // `new Map(lines.map(...))`: a later duplicate id wins.
    let line_by_id = |id: &str| lines.iter().rev().find(|line| line.id == id);

    // The sides each corner trims, in insertion order, with their neighbours.
    let mut trimmed_sides: Vec<String> = Vec::new();
    let mut neighbours: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for corner in &planned {
        let g = &corner.geometry;
        for (id, other) in [(&g.a, &g.b), (&g.b, &g.a)] {
            if !trimmed_sides.contains(id) {
                trimmed_sides.push(id.clone());
            }
            neighbours
                .entry(id.clone())
                .or_default()
                .insert(other.clone());
        }
    }

    let mut remove_constraint_ids = Vec::new();
    let mut add_constraints = Vec::new();
    let mut used_pairs = BTreeSet::new();
    let mut planned_parallel: BTreeSet<String> = BTreeSet::new();

    // A `length` measured the side before the trim: replace it with what the
    // user meant.
    let mut sorted_sides = trimmed_sides.clone();
    sorted_sides.sort();
    let no_neighbours = BTreeSet::new();
    for id in &sorted_sides {
        for dimension in view.constraint_rows() {
            if !kind_is(dimension, "length") || !dimension.contains_key("value") {
                continue;
            }
            if !touches_entity(dimension, id) {
                continue;
            }
            let value = match dimension.get("value") {
                Some(Value::Number(number)) => number.as_f64().unwrap_or(f64::NAN),
                Some(Value::String(text)) => {
                    return Err(format!(
                        "the trimmed side \"{id}\" carries length dimension \"{}\" with the expression value \"{}\"; the fillet cannot evaluate it, so edit or delete the dimension first",
                        constraint_id(dimension),
                        text
                    ));
                }
                Some(_) => {
                    return Err(format!(
                        "the trimmed side \"{id}\" carries length dimension \"{}\" with a value that is not a number; edit or delete the dimension first",
                        constraint_id(dimension)
                    ));
                }
                None => continue,
            };
            if !value.is_finite() {
                continue;
            }
            let Some(side) = line_by_id(id) else {
                continue;
            };
            let pos = stored_pos(dimension);
            let pair = overall_pair(
                side,
                value,
                &lines,
                neighbours.get(id).unwrap_or(&no_neighbours),
                &used_pairs,
            );
            if let Some((line, point, sign)) = pair {
                used_pairs.insert(pair_key(&line.id, &point.id));
                add_constraints.push(FilletConstraint {
                    value: Some(round_stored(value.abs())),
                    sign: Some(sign),
                    pos,
                    ..FilletConstraint::new(
                        "line_distance",
                        vec![
                            format!("entity:{fid}:{}", line.id),
                            format!("vertex:{fid}:{}:start", point.id),
                        ],
                    )
                });
            } else {
                let straight = round_stored(value - trim_total(id, &planned));
                // The geometry plan already refuses a radius that consumes the
                // line; the guard keeps a rounding edge from a zero length.
                let value = if straight > 0.0 {
                    straight
                } else {
                    round_stored(side.length)
                };
                add_constraints.push(FilletConstraint {
                    value: Some(value),
                    pos,
                    ..FilletConstraint::new("length", vec![format!("entity:{fid}:{id}")])
                });
            }
            remove_constraint_ids.push(constraint_id(dimension));
        }
    }

    // An `equal_length` between differently trimmed sides keeps its direction
    // as a `parallel` when the pair was parallel, and is dropped either way.
    let trim_total_by_id: BTreeMap<&str, f64> = trimmed_sides
        .iter()
        .map(|id| (id.as_str(), trim_total(id, &planned)))
        .collect();
    for c in view.constraint_rows() {
        if !kind_is(c, "equal_length") {
            continue;
        }
        let (Some(a), Some(b)) = (
            c.get("a").and_then(Value::as_str),
            c.get("b").and_then(Value::as_str),
        ) else {
            continue;
        };
        let (Some(left_id), Some(right_id)) = (a.strip_prefix('$'), b.strip_prefix('$')) else {
            continue;
        };
        let left = trim_total_by_id.get(left_id).copied();
        let right = trim_total_by_id.get(right_id).copied();
        if left.is_none() && right.is_none() {
            continue;
        }
        if (left.unwrap_or(0.0) - right.unwrap_or(0.0)).abs() <= 1e-6 {
            continue;
        }
        remove_constraint_ids.push(constraint_id(c));
        let both_directed =
            has_direction_constraint(view, left_id) && has_direction_constraint(view, right_id);
        if let (false, Some(la), Some(lb)) =
            (both_directed, line_by_id(left_id), line_by_id(right_id))
        {
            if cross(la.dir, lb.dir).abs() <= PARALLEL_TOL {
                planned_parallel.insert(left_id.to_string());
                planned_parallel.insert(right_id.to_string());
                add_constraints.push(FilletConstraint::new(
                    "parallel",
                    vec![
                        format!("entity:{fid}:{left_id}"),
                        format!("entity:{fid}:{right_id}"),
                    ],
                ));
            }
        }
    }

    // Once a tangent arc stands in for the shared vertex, restate the corner's
    // relative direction with the smallest constraint that fixes it.
    let mut added_axis: BTreeMap<String, &'static str> = BTreeMap::new();
    let mut added_angles: Vec<String> = Vec::new();
    let mut handled: BTreeSet<usize> = BTreeSet::new();
    for _pass in 0..=planned.len() {
        let mut progressed = false;
        for (index, corner) in planned.iter().enumerate() {
            if handled.contains(&index) {
                continue;
            }
            let g = &corner.geometry;
            let side_has_direction =
                |id: &str, added_axis: &BTreeMap<String, &'static str>, added_angles: &[String]| {
                    planned_parallel.contains(id)
                        || added_axis.contains_key(id)
                        || added_angles
                            .iter()
                            .any(|key| key.split('|').any(|part| part == id))
                        || has_direction_constraint(view, id)
                };
            let a_dir = side_has_direction(&g.a, &added_axis, &added_angles);
            let b_dir = side_has_direction(&g.b, &added_axis, &added_angles);
            if a_dir && b_dir {
                handled.insert(index);
                progressed = true;
                continue;
            }
            let constrained = if a_dir { &g.a } else { &g.b };
            let free = if a_dir { &g.b } else { &g.a };
            let free_axis = line_by_id(free).and_then(axis_of);
            let named_axis = if a_dir || b_dir {
                axis_constraint_kind(view, &added_axis, constrained)
            } else {
                None
            };
            // A right-angle corner is made of the two different axes.
            if let (Some(free_axis), Some(named_axis)) = (free_axis, named_axis) {
                if named_axis != free_axis {
                    added_axis.insert(free.clone(), free_axis);
                    add_constraints.push(FilletConstraint::new(
                        free_axis,
                        vec![format!("entity:{fid}:{free}")],
                    ));
                    handled.insert(index);
                    progressed = true;
                    continue;
                }
            }
            let (Some(a), Some(b)) = (line_by_id(&g.a), line_by_id(&g.b)) else {
                handled.insert(index);
                continue;
            };
            if let Some(theta) = direction_angle(a, b) {
                added_angles.push(pair_key(&g.a, &g.b));
                let pos = angle_label_pos(g);
                add_constraints.push(FilletConstraint {
                    value: Some(match pos {
                        Some(pos) => displayed_corner_angle(a, b, theta, pos),
                        None => theta,
                    }),
                    pos,
                    ..FilletConstraint::new(
                        "angle",
                        vec![
                            format!("entity:{fid}:{}", g.a),
                            format!("entity:{fid}:{}", g.b),
                        ],
                    )
                });
            }
            handled.insert(index);
            progressed = true;
        }
        if !progressed {
            break;
        }
    }

    Ok(FilletPlan {
        corners: planned,
        remove_constraint_ids,
        add_constraints,
    })
}

/// `trimEndpoint`: move a side's named end onto its tangent point. An end
/// already there keeps its stored bytes.
fn trim_endpoint(block: &mut [Value], vertex_key: &str, to: Point) {
    let (ix, iy) = match vertex_key {
        "start" => (0, 1),
        "end" => (2, 3),
        _ => return,
    };
    let read = |slot: Option<&Value>| match slot {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Value::Null) => 0.0,
        _ => f64::NAN,
    };
    if js_hypot(read(block.get(ix)) - to[0], read(block.get(iy)) - to[1]) <= TOL_TOPOLOGY_MERGE {
        return;
    }
    let numbers = number_array(&to);
    if let (Some(x), Some(y)) = (numbers.get(0), numbers.get(1)) {
        if ix < block.len() {
            block[ix] = x.clone();
        }
        if iy < block.len() {
            block[iy] = y.clone();
        }
    }
}

fn add_row(
    doc: &mut Value,
    feature_id: &str,
    row: ConstraintAdd,
    env: &mut AddEnv,
) -> Result<(), Refusal> {
    add_constraint(doc, feature_id, row, env).map(|_| ())
}

/// `applyFilletCorners`: one mutation, one undo entry, whatever the corner
/// count. Returns the planner's refusal, if any, for the report.
pub(crate) fn fillet_corners(
    doc: &mut Value,
    feature_id: &str,
    radius: f64,
    corners: &[FilletCornerPick],
    env: &mut AddEnv,
) -> Result<Option<String>, Refusal> {
    let Some(feature) = find_sketch(doc, feature_id) else {
        warn(
            env.warnings,
            "fillet_corners: feature id names no sketch",
            json!({ "featureId": feature_id }),
        );
        return Ok(None);
    };
    let plan = match plan_fillet_corners(&SketchView::of(feature), radius, corners) {
        Ok(plan) => plan,
        Err(reason) => {
            warn(
                env.warnings,
                "fillet_corners: refused, document left untouched",
                json!({ "featureId": feature_id, "reason": reason }),
            );
            return Ok(Some(reason));
        }
    };
    if let Some(feature) = find_sketch_mut(doc, feature_id) {
        materialize(feature, &["entities", "initial", "constraints"]);
    }

    let remove_ids: Vec<String> = plan
        .corners
        .iter()
        .flat_map(|corner| corner.remove_constraint_ids.iter().cloned())
        .chain(plan.remove_constraint_ids.iter().cloned())
        .collect();
    if !remove_ids.is_empty() {
        let targets: Vec<String> = remove_ids
            .iter()
            .map(|id| format!("constraint:{feature_id}:{id}"))
            .collect();
        super::delete::delete(doc, &targets, None);
    }

    for corner in &plan.corners {
        let g = &corner.geometry;
        let Some(feature) = find_sketch_mut(doc, feature_id) else {
            return Ok(None);
        };
        let Some(initial) = feature.get_mut("initial").and_then(Value::as_object_mut) else {
            return Ok(None);
        };
        if !initial.contains_key(&g.a) || !initial.contains_key(&g.b) {
            continue;
        }
        for (side, vertex, to) in [(&g.a, &g.a_vertex, g.ta), (&g.b, &g.b_vertex, g.tb)] {
            if let Some(block) = initial.get_mut(side).and_then(Value::as_array_mut) {
                trim_endpoint(block, vertex, to);
            }
        }
        let arc_id = mint_entity_id(entity_list(feature), None, env.mint);
        let mut row = Map::new();
        row.insert("id".to_string(), Value::from(arc_id.clone()));
        row.insert("kind".to_string(), Value::from("arc"));
        if g.construction {
            row.insert("construction".to_string(), Value::Bool(true));
        }
        if let Some(rows) = feature.get_mut("entities").and_then(Value::as_array_mut) {
            rows.push(Value::Object(row));
        }
        if let Some(initial) = feature.get_mut("initial").and_then(Value::as_object_mut) {
            initial.insert(arc_id.clone(), number_array(&g.arc));
        }

        let vertex = |entity: &str, key: &str| format!("vertex:{feature_id}:{entity}:{key}");
        let entity = |id: &str| format!("entity:{feature_id}:{id}");
        add_row(
            doc,
            feature_id,
            ConstraintAdd::plain(
                "coincident",
                vec![vertex(&g.a, &g.a_vertex), vertex(&arc_id, g.arc_start)],
            ),
            env,
        )?;
        add_row(
            doc,
            feature_id,
            ConstraintAdd::plain(
                "coincident",
                vec![vertex(&arc_id, g.arc_end), vertex(&g.b, &g.b_vertex)],
            ),
            env,
        )?;
        add_row(
            doc,
            feature_id,
            ConstraintAdd::plain("tangent", vec![entity(&g.a), entity(&arc_id)]),
            env,
        )?;
        add_row(
            doc,
            feature_id,
            ConstraintAdd::plain("tangent", vec![entity(&arc_id), entity(&g.b)]),
            env,
        )?;
        // One radius dimension per arc keeps the radius the user asked for.
        let mut radius_row = ConstraintAdd::plain("radius", vec![entity(&arc_id)]);
        radius_row.value = Some(crate::mutations::ConstraintValue::Number(g.radius));
        add_row(doc, feature_id, radius_row, env)?;
    }

    for planned in &plan.add_constraints {
        let mut row = ConstraintAdd::plain(planned.kind, planned.targets.clone());
        row.value = planned.value.map(crate::mutations::ConstraintValue::Number);
        // A non-finite pos or sign is never stored, exactly as if absent.
        row.pos = planned
            .pos
            .filter(|pos| pos[0].is_finite() && pos[1].is_finite());
        row.sign = planned.sign;
        add_row(doc, feature_id, row, env)?;
    }
    Ok(None)
}
