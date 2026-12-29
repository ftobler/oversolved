//! `fillet_corners`: round sketch corners by trimming both straight sides to
//! their tangent points and joining them with one authored arc per corner.
//!
//! A port of `utils/yamlMutations/sketchFillet.ts`; the corner math is
//! `fillet_geometry.rs`. Every corner is validated before the first write, and
//! this reducer owns the direction policy: the TypeScript planner stays for
//! validation and the drive value rule. The joint coincidents go, a driving
//! side `length` becomes the overall size or the remaining straight run (a
//! driven length stays and measures the trimmed side), a
//! differently trimmed `equal_length` becomes a `parallel` only when the pair
//! was parallel and the remaining constraints do not already fix their
//! directions (or goes), and a corner whose remaining constraints do not hold
//! its relative direction gets an axis or `angle` constraint back. A value-less
//! row naming a trimmed endpoint is kept when it still holds, a centre
//! rectangle's midpoint is moved to the other diagonal or replaced by two side
//! distances, and a row that cannot be rewritten is refused by name. Every new
//! arc carries a `radius`.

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
    constraint_id, entity_point_xy, js_max, js_min, kind_is, near, point_on_entity, Point,
    SketchView, TOL_TOPOLOGY_MERGE,
};
use super::{find_sketch, find_sketch_mut, materialize};
use crate::load::tables::{resolve_vertex_ref, Resolved};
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
    pub id: Option<String>,
}

impl FilletConstraint {
    fn new(kind: &'static str, targets: Vec<String>) -> Self {
        Self {
            kind,
            targets,
            value: None,
            pos: None,
            sign: None,
            id: None,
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

fn whole_entity_ref(reference: Option<&Value>, entity_ids: &BTreeSet<String>) -> Option<String> {
    let id = reference?.as_str()?.strip_prefix('$')?;
    entity_ids.contains(id).then(|| id.to_string())
}

fn vertex_ref_parts(
    reference: Option<&Value>,
    entity_ids: &BTreeSet<String>,
) -> Option<(String, &'static str)> {
    let bare = reference?.as_str()?.strip_prefix('$')?;
    for key in ["start", "end"] {
        if let Some(id) = bare.strip_suffix(key) {
            if entity_ids.contains(id) {
                return Some((id.to_string(), key));
            }
        }
    }
    None
}

fn constraint_whole_lines(c: &Map<String, Value>, line_ids: &BTreeSet<String>) -> Vec<String> {
    let mut out = Vec::new();
    for reference in constraint_refs(c) {
        if let Some(id) = whole_entity_ref(Some(reference), line_ids) {
            if !out.contains(&id) {
                out.push(id);
            }
        }
    }
    out
}

fn whole_line_operand(
    c: &Map<String, Value>,
    field: &str,
    line_ids: &BTreeSet<String>,
) -> Option<String> {
    whole_entity_ref(c.get(field), line_ids)
}

/// The lines a horizontal or vertical constraint anchors. Besides the whole
/// line `target` form, the same kind can name both endpoints of one line.
fn axis_anchor_lines(c: &Map<String, Value>, line_ids: &BTreeSet<String>) -> Vec<String> {
    if let Some(id) = whole_entity_ref(c.get("target"), line_ids) {
        return vec![id];
    }
    if let (Some(a), Some(b)) = (c.get("a"), c.get("b")) {
        if let (Some((la, ka)), Some((lb, kb))) = (
            vertex_ref_parts(Some(a), line_ids),
            vertex_ref_parts(Some(b), line_ids),
        ) {
            if la == lb && ka != kb {
                return vec![la];
            }
        }
    }
    constraint_whole_lines(c, line_ids)
}

/// The direction relations that remain after a fillet step. A line is directed
/// when its component reaches a line with an absolute direction of its own (an
/// axis constraint, or a fixed line), directly or through line-to-line
/// direction ties. `equal_length` carries no direction on its own; a closed
/// four-side loop can turn its equal opposite pairs into parallel ties.
#[derive(Default)]
struct DirectionGraph {
    adjacent: BTreeMap<String, BTreeSet<String>>,
    relative_adjacent: BTreeMap<String, BTreeSet<String>>,
    parallel_adjacent: BTreeMap<String, BTreeSet<String>>,
    perpendicular_adjacent: BTreeMap<String, BTreeSet<String>>,
    anchors: BTreeMap<String, Option<&'static str>>,
}

impl DirectionGraph {
    fn connect(&mut self, a: &str, b: &str, relative: bool, parallel: bool) {
        if a == b {
            return;
        }
        self.adjacent
            .entry(a.to_string())
            .or_default()
            .insert(b.to_string());
        self.adjacent
            .entry(b.to_string())
            .or_default()
            .insert(a.to_string());
        if relative {
            self.relative_adjacent
                .entry(a.to_string())
                .or_default()
                .insert(b.to_string());
            self.relative_adjacent
                .entry(b.to_string())
                .or_default()
                .insert(a.to_string());
        }
        if parallel {
            self.parallel_adjacent
                .entry(a.to_string())
                .or_default()
                .insert(b.to_string());
            self.parallel_adjacent
                .entry(b.to_string())
                .or_default()
                .insert(a.to_string());
        }
    }

    fn connect_perpendicular(&mut self, a: &str, b: &str) {
        if a == b {
            return;
        }
        self.perpendicular_adjacent
            .entry(a.to_string())
            .or_default()
            .insert(b.to_string());
        self.perpendicular_adjacent
            .entry(b.to_string())
            .or_default()
            .insert(a.to_string());
    }

    fn anchor(&mut self, id: &str, axis: Option<&'static str>) {
        self.anchors
            .entry(id.to_string())
            .and_modify(|existing| {
                if existing.is_none() && axis.is_some() {
                    *existing = axis;
                }
            })
            .or_insert(axis);
    }

    fn component_in(
        &self,
        adjacency: &BTreeMap<String, BTreeSet<String>>,
        start: &str,
    ) -> (BTreeSet<String>, bool) {
        let mut seen = BTreeSet::new();
        let mut stack = vec![start.to_string()];
        let mut anchored = false;
        while let Some(id) = stack.pop() {
            if !seen.insert(id.clone()) {
                continue;
            }
            if self.anchors.contains_key(&id) {
                anchored = true;
            }
            if let Some(neighbours) = adjacency.get(&id) {
                for neighbour in neighbours {
                    if !seen.contains(neighbour) {
                        stack.push(neighbour.clone());
                    }
                }
            }
        }
        (seen, anchored)
    }

    fn component(&self, start: &str) -> (BTreeSet<String>, bool) {
        self.component_in(&self.adjacent, start)
    }

    fn parallel_component(&self, start: &str) -> BTreeSet<String> {
        self.component_in(&self.parallel_adjacent, start).0
    }

    /// Directed means the component reaches a line with an absolute direction
    /// of its own (`fixed` or an axis constraint).
    fn is_directed(&self, id: &str) -> bool {
        self.component(id).1
    }

    /// Whether the two sides' relative direction is already fixed: either both
    /// are directed, or a relative-direction tie joins them.
    fn related(&self, a: &str, b: &str) -> bool {
        if a == b {
            return true;
        }
        if self.is_directed(a) && self.is_directed(b) {
            return true;
        }
        self.component_in(&self.relative_adjacent, a).0.contains(b)
    }

    fn parallel_tied(&self, a: &str, b: &str) -> bool {
        if a == b {
            return true;
        }
        if self.parallel_component(a).contains(b) {
            return true;
        }
        matches!(
            (self.axis_kind(a), self.axis_kind(b)),
            (Some(left), Some(right)) if left == right
        )
    }

    fn perpendicular(&self, a: &str, b: &str) -> bool {
        if a == b {
            return false;
        }
        if let (Some(left), Some(right)) = (self.axis_kind(a), self.axis_kind(b)) {
            if left != right {
                return true;
            }
        }
        let right_parallel = self.parallel_component(b);
        for id in self.parallel_component(a) {
            if let Some(neighbours) = self.perpendicular_adjacent.get(&id) {
                if neighbours
                    .iter()
                    .any(|other| right_parallel.contains(other))
                {
                    return true;
                }
            }
        }
        false
    }

    fn axis_kind(&self, start: &str) -> Option<&'static str> {
        let mut seen = BTreeSet::new();
        let mut stack = vec![start.to_string()];
        let mut axis = None;
        while let Some(id) = stack.pop() {
            if !seen.insert(id.clone()) {
                continue;
            }
            if let Some(Some(kind)) = self.anchors.get(&id).copied() {
                match axis {
                    None => axis = Some(kind),
                    Some(existing) if existing == kind => {}
                    Some(_) => return None,
                }
            }
            if let Some(neighbours) = self.parallel_adjacent.get(&id) {
                for neighbour in neighbours {
                    if !seen.contains(neighbour) {
                        stack.push(neighbour.clone());
                    }
                }
            }
        }
        axis
    }
}

fn angle_is_right_angle(c: &Map<String, Value>) -> bool {
    c.get("value")
        .and_then(Value::as_f64)
        .is_some_and(|value| (value - 90.0).abs() <= 1e-6)
}

/// Whether a stored directional dimension has a value the solver would read.
/// A valueless `angle` or `line_distance` emits no residual row, so it holds no
/// direction relation either.
fn constraint_has_value(c: &Map<String, Value>) -> bool {
    match c.get("value") {
        Some(Value::Number(number)) => number.as_f64().is_some_and(f64::is_finite),
        Some(Value::String(_)) => true,
        _ => false,
    }
}

fn direction_graph(
    view: &SketchView,
    line_ids: &BTreeSet<String>,
    removed: &BTreeSet<String>,
) -> DirectionGraph {
    let mut graph = DirectionGraph::default();
    for c in view.constraint_rows() {
        // A driven row measures and is not sent to the solver; it drives nothing.
        if removed.contains(&constraint_id(c)) || c.get("driven") == Some(&Value::Bool(true)) {
            continue;
        }
        let Some(kind) = c.get("kind").and_then(Value::as_str) else {
            continue;
        };
        match kind {
            "horizontal" | "vertical" => {
                let axis = Some(if kind == "horizontal" {
                    "horizontal"
                } else {
                    "vertical"
                });
                for id in axis_anchor_lines(c, line_ids) {
                    graph.anchor(&id, axis);
                }
            }
            "fixed" => {
                for id in constraint_whole_lines(c, line_ids) {
                    graph.anchor(&id, None);
                }
            }
            "parallel" | "colinear" => {
                let Some(a) = whole_line_operand(c, "a", line_ids) else {
                    continue;
                };
                let Some(b) = whole_line_operand(c, "b", line_ids) else {
                    continue;
                };
                graph.connect(&a, &b, true, true);
            }
            "line_distance" if constraint_has_value(c) => {
                let Some(a) = whole_line_operand(c, "a", line_ids) else {
                    continue;
                };
                let Some(b) = whole_line_operand(c, "b", line_ids) else {
                    continue;
                };
                graph.connect(&a, &b, true, true);
            }
            "normal" => {
                let Some(a) = whole_line_operand(c, "a", line_ids) else {
                    continue;
                };
                let Some(b) = whole_line_operand(c, "b", line_ids) else {
                    continue;
                };
                graph.connect(&a, &b, true, false);
                graph.connect_perpendicular(&a, &b);
            }
            "angle" if constraint_has_value(c) => {
                let Some(a) = whole_line_operand(c, "a", line_ids) else {
                    continue;
                };
                let Some(b) = whole_line_operand(c, "b", line_ids) else {
                    continue;
                };
                graph.connect(&a, &b, true, false);
                if angle_is_right_angle(c) {
                    graph.connect_perpendicular(&a, &b);
                }
            }
            _ => {}
        }
    }
    graph
}

fn pair_key_tuple(a: &str, b: &str) -> (String, String) {
    if a <= b {
        (a.to_string(), b.to_string())
    } else {
        (b.to_string(), a.to_string())
    }
}

/// A line's corner neighbours, each paired with the endpoint of this line where
/// the two meet. Only these endpoint-keyed links prove a closed four-side loop.
type EndpointAdjacency = BTreeMap<String, BTreeSet<(String, &'static str)>>;

fn endpoint_key(key: &str) -> &'static str {
    if key == "start" {
        "start"
    } else {
        "end"
    }
}

fn link_endpoint(adjacency: &mut EndpointAdjacency, a: &str, a_end: &str, b: &str, b_end: &str) {
    if a == b {
        return;
    }
    let a_end = endpoint_key(a_end);
    let b_end = endpoint_key(b_end);
    adjacency
        .entry(a.to_string())
        .or_default()
        .insert((b.to_string(), a_end));
    adjacency
        .entry(b.to_string())
        .or_default()
        .insert((a.to_string(), b_end));
}

/// The endpoints at which a line meets its two expected cycle neighbours, when
/// the line has exactly those two neighbour links at two different endpoints.
fn cycle_endpoints<'a>(
    adjacency: &'a EndpointAdjacency,
    line: &str,
    first: &str,
    second: &str,
) -> Option<(&'a str, &'a str)> {
    let links = adjacency.get(line)?;
    if links.len() != 2 {
        return None;
    }
    let mut found: [Option<&'a str>; 2] = [None, None];
    for (neighbour, endpoint) in links {
        let slot = if neighbour.as_str() == first {
            0
        } else if neighbour.as_str() == second {
            1
        } else {
            return None;
        };
        if found[slot].is_some() {
            return None;
        }
        found[slot] = Some(*endpoint);
    }
    let (first_end, second_end) = (found[0]?, found[1]?);
    (first_end != second_end).then_some((first_end, second_end))
}

/// Whether the four lines form a simple 4-cycle `a-b-c-d-a`: each has exactly
/// its two cycle neighbours, and those attach at its two different endpoints.
fn simple_four_cycle(adjacency: &EndpointAdjacency, a: &str, b: &str, c: &str, d: &str) -> bool {
    if a == b || a == c || a == d || b == c || b == d || c == d {
        return false;
    }
    cycle_endpoints(adjacency, a, b, d).is_some()
        && cycle_endpoints(adjacency, c, b, d).is_some()
        && cycle_endpoints(adjacency, b, a, c).is_some()
        && cycle_endpoints(adjacency, d, a, c).is_some()
}

/// Which lines meet at a corner, directly or through a fillet arc, keyed by the
/// endpoint at which each side meets the neighbour. Existing line-line joints,
/// previously rounded corners (an arc joined to two distinct endpoints of two
/// lines), and the corners this step rounds all link their two sides.
fn line_corner_adjacency(
    view: &SketchView,
    line_ids: &BTreeSet<String>,
    arc_ids: &BTreeSet<String>,
    removed: &BTreeSet<String>,
    planned: &[PlannedCorner],
) -> EndpointAdjacency {
    let mut adjacency: EndpointAdjacency = BTreeMap::new();
    let mut arc_lines: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut arc_ends: BTreeMap<String, BTreeMap<String, (&'static str, &'static str)>> =
        BTreeMap::new();
    for c in view.constraint_rows() {
        if removed.contains(&constraint_id(c)) || c.get("driven") == Some(&Value::Bool(true)) {
            continue;
        }
        if kind_is(c, "coincident") {
            let (Some(a), Some(b)) = (c.get("a"), c.get("b")) else {
                continue;
            };
            let a_line = vertex_ref_parts(Some(a), line_ids);
            let b_line = vertex_ref_parts(Some(b), line_ids);
            if let (Some((left, left_end)), Some((right, right_end))) = (&a_line, &b_line) {
                link_endpoint(&mut adjacency, left, left_end, right, right_end);
                continue;
            }
            let a_arc = vertex_ref_parts(Some(a), arc_ids);
            let b_arc = vertex_ref_parts(Some(b), arc_ids);
            if let (Some((line, line_end)), Some((arc, arc_end))) = (&a_line, &b_arc) {
                arc_lines
                    .entry(arc.clone())
                    .or_default()
                    .insert(line.clone());
                arc_ends
                    .entry(arc.clone())
                    .or_default()
                    .insert(line.clone(), (*line_end, *arc_end));
            } else if let (Some((arc, arc_end)), Some((line, line_end))) = (&a_arc, &b_line) {
                arc_lines
                    .entry(arc.clone())
                    .or_default()
                    .insert(line.clone());
                arc_ends
                    .entry(arc.clone())
                    .or_default()
                    .insert(line.clone(), (*line_end, *arc_end));
            }
        } else if kind_is(c, "tangent") {
            let mut line = None;
            let mut arc = None;
            for reference in constraint_refs(c) {
                if line.is_none() {
                    if let Some(id) = whole_entity_ref(Some(reference), line_ids) {
                        line = Some(id);
                        continue;
                    }
                }
                if arc.is_none() {
                    if let Some(id) = whole_entity_ref(Some(reference), arc_ids) {
                        arc = Some(id);
                    }
                }
            }
            if let (Some(line), Some(arc)) = (line, arc) {
                arc_lines.entry(arc).or_default().insert(line);
            }
        }
    }
    for (arc, lines) in &arc_lines {
        if lines.len() != 2 {
            continue;
        }
        let mut sides = lines.iter();
        let (Some(left), Some(right)) = (sides.next(), sides.next()) else {
            continue;
        };
        let ends = arc_ends.get(arc);
        let (Some((left_end, left_arc_end)), Some((right_end, right_arc_end))) = (
            ends.and_then(|map| map.get(left)).copied(),
            ends.and_then(|map| map.get(right)).copied(),
        ) else {
            continue;
        };
        if left_arc_end != right_arc_end {
            link_endpoint(&mut adjacency, left, left_end, right, right_end);
        }
    }
    for corner in planned {
        let g = &corner.geometry;
        if line_ids.contains(&g.a) && line_ids.contains(&g.b) {
            link_endpoint(&mut adjacency, &g.a, &g.a_vertex, &g.b, &g.b_vertex);
        }
    }
    adjacency
}

fn geometry_parallel(a: &str, b: &str, line_dirs: &BTreeMap<String, Point>) -> bool {
    match (line_dirs.get(a), line_dirs.get(b)) {
        (Some(a), Some(b)) => cross(*a, *b).abs() <= PARALLEL_TOL,
        _ => false,
    }
}

/// Equal lengths give no direction by themselves. In a closed four-side loop
/// they do when the loop is a parallelogram: both opposite pairs equal length
/// on the parallelogram branch of the current geometry, or one opposite pair
/// equal length while the other is parallel and a side of each pair is known
/// perpendicular to a side of the other. Then the equal pair is a parallel tie
/// for direction inference.
fn infer_equal_length_directions(
    graph: &mut DirectionGraph,
    equal_pairs: &BTreeSet<(String, String)>,
    adjacency: &EndpointAdjacency,
    line_dirs: &BTreeMap<String, Point>,
) {
    if equal_pairs.is_empty() {
        return;
    }
    loop {
        let mut inferred: Vec<(String, String)> = Vec::new();
        let pairs: Vec<(String, String)> = equal_pairs.iter().cloned().collect();
        for (a, c) in &pairs {
            let (Some(a_next), Some(c_next)) = (adjacency.get(a), adjacency.get(c)) else {
                continue;
            };
            let a_neighbours: BTreeSet<&str> = a_next.iter().map(|(id, _)| id.as_str()).collect();
            let c_neighbours: BTreeSet<&str> = c_next.iter().map(|(id, _)| id.as_str()).collect();
            let common: Vec<&str> = a_neighbours.intersection(&c_neighbours).copied().collect();
            for i in 0..common.len() {
                for j in (i + 1)..common.len() {
                    let (b, d) = (common[i], common[j]);
                    if b == a || b == c || d == a || d == c || b == d {
                        continue;
                    }
                    if !simple_four_cycle(adjacency, a, b, c, d) {
                        continue;
                    }
                    let other = pair_key_tuple(b, d);
                    let other_equal = equal_pairs.contains(&other);
                    let other_parallel = graph.parallel_tied(b, d);
                    let this_parallel = graph.parallel_tied(a, c);
                    let perpendicular = graph.perpendicular(a, b)
                        || graph.perpendicular(a, d)
                        || graph.perpendicular(c, b)
                        || graph.perpendicular(c, d);
                    if other_equal {
                        // Equal opposite sides alone do not say which branch
                        // the loop is on; a crossed bow-tie also has equal
                        // opposite pairs. Infer only when the current geometry
                        // is already a parallelogram.
                        if geometry_parallel(a, c, line_dirs) && geometry_parallel(b, d, line_dirs)
                        {
                            if !this_parallel {
                                inferred.push(pair_key_tuple(a, c));
                            }
                            if !other_parallel {
                                inferred.push(other);
                            }
                        }
                    } else if other_parallel && perpendicular && !this_parallel {
                        inferred.push(pair_key_tuple(a, c));
                    }
                }
            }
        }
        if inferred.is_empty() {
            break;
        }
        for (left, right) in inferred {
            if !graph.parallel_tied(&left, &right) {
                graph.connect(&left, &right, true, true);
            }
        }
    }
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

/// The trimmed endpoints of the planned corners, each with its tangent point
/// and the corner index that moved it.
type TrimMoves = BTreeMap<(String, String), (Point, usize)>;

fn endpoint_move_key(vertex: &str) -> Option<&'static str> {
    match vertex {
        "start" => Some("start"),
        "end" => Some("end"),
        _ => None,
    }
}

fn entity_info(view: &SketchView, id: &str) -> Option<(String, Vec<f64>)> {
    let row = view
        .entities
        .iter()
        .rev()
        .filter_map(Value::as_object)
        .find(|row| row.get("id").and_then(Value::as_str) == Some(id))?;
    let kind = row.get("kind").and_then(Value::as_str)?.to_string();
    Some((kind, view.params(id)))
}

fn resolve_field(
    known: &BTreeSet<String>,
    c: &Map<String, Value>,
    field: &str,
) -> Option<Resolved> {
    resolve_vertex_ref(known, c.get(field)?)
}

fn point_key_for(view: &SketchView, resolved: &Resolved) -> Option<String> {
    if let Some(key) = &resolved.point {
        return Some(key.clone());
    }
    let (kind, _) = entity_info(view, &resolved.entity)?;
    (kind == "point").then(|| "xy".to_string())
}

fn original_ref_point(view: &SketchView, resolved: &Resolved) -> Option<Point> {
    let key = point_key_for(view, resolved)?;
    let (kind, params) = entity_info(view, &resolved.entity)?;
    entity_point_xy(&kind, &params, &key)
}

fn trimmed_move<'a>(moves: &'a TrimMoves, resolved: &Resolved) -> Option<&'a (Point, usize)> {
    let key = resolved.point.as_deref()?;
    if key != "start" && key != "end" {
        return None;
    }
    moves.get(&(resolved.entity.clone(), key.to_string()))
}

fn post_ref_point(view: &SketchView, moves: &TrimMoves, resolved: &Resolved) -> Option<Point> {
    if let Some((point, _)) = trimmed_move(moves, resolved) {
        return Some(*point);
    }
    original_ref_point(view, resolved)
}

fn original_line_end(view: &SketchView, id: &str, key: &str) -> Option<Point> {
    let (kind, params) = entity_info(view, id)?;
    if kind != "line" || params.len() < 4 {
        return None;
    }
    match key {
        "start" => Some([params[0], params[1]]),
        "end" => Some([params[2], params[3]]),
        _ => None,
    }
}

fn post_line_end(view: &SketchView, moves: &TrimMoves, id: &str, key: &str) -> Option<Point> {
    if let Some((point, _)) = moves.get(&(id.to_string(), key.to_string())) {
        return Some(*point);
    }
    original_line_end(view, id, key)
}

fn opposite_endpoint(key: &str) -> &'static str {
    if key == "start" {
        "end"
    } else {
        "start"
    }
}

fn ref_target(feature_id: &str, resolved: &Resolved) -> String {
    match &resolved.point {
        Some(key) => format!("vertex:{feature_id}:{}:{key}", resolved.entity),
        None => format!("entity:{feature_id}:{}", resolved.entity),
    }
}

fn line_distance_constraint(
    feature_id: &str,
    line: &LineInfo,
    point: Point,
    point_ref: &Resolved,
    id: Option<String>,
    pos: Option<Point>,
) -> FilletConstraint {
    let signed = cross(line.dir, sub(point, line.start));
    FilletConstraint {
        id,
        value: Some(round_stored(signed.abs())),
        pos,
        sign: Some(if signed >= 0.0 { 1.0 } else { -1.0 }),
        ..FilletConstraint::new(
            "line_distance",
            vec![
                format!("entity:{feature_id}:{}", line.id),
                ref_target(feature_id, point_ref),
            ],
        )
    }
}

fn side_line_at<'a>(
    lines: &'a [LineInfo],
    line_a: &LineInfo,
    line_b: &LineInfo,
    corner: Point,
) -> Option<&'a LineInfo> {
    lines.iter().find(|line| {
        if line.id == line_a.id || line.id == line_b.id {
            return false;
        }
        if cross(line_a.dir, line.dir).abs() <= PARALLEL_TOL {
            return false;
        }
        let end = [line.params[2], line.params[3]];
        near(line.start, corner) || near(end, corner)
    })
}

fn refuse_trimmed_row(cid: &str, kind: &str, trigger: &(String, String, usize)) -> String {
    format!(
        "corner {}: constraint \"{cid}\" ({kind}) names the trimmed endpoint \"{}:{}\"; the fillet cannot rewrite it, remove or re-anchor it first",
        trigger.2, trigger.0, trigger.1
    )
}

fn trimmed_ref_trigger(moves: &TrimMoves, resolved: &Resolved) -> Option<(String, String, usize)> {
    let (_, index) = trimmed_move(moves, resolved)?;
    Some((
        resolved.entity.clone(),
        resolved.point.clone().unwrap_or_default(),
        *index,
    ))
}

struct RowRewrites<'a> {
    feature_id: &'a str,
    remove_ids: &'a mut Vec<String>,
    add: &'a mut Vec<FilletConstraint>,
}

fn audit_midpoint_row(
    view: &SketchView,
    known: &BTreeSet<String>,
    c: &Map<String, Value>,
    moves: &TrimMoves,
    lines: &[LineInfo],
    rewrites: &mut RowRewrites,
) -> Result<(), String> {
    let feature_id = rewrites.feature_id;
    let cid = constraint_id(c);
    if let Some(line_ref) = resolve_field(known, c, "line") {
        let point_ref = resolve_field(known, c, "point");
        let line_trim: Option<(String, String, usize)> = moves
            .keys()
            .find(|(id, _)| id == &line_ref.entity)
            .and_then(|(id, key)| {
                moves
                    .get(&(id.clone(), key.clone()))
                    .map(|(_, index)| (id.clone(), key.clone(), *index))
            });
        let point_trim = point_ref
            .as_ref()
            .and_then(|resolved| trimmed_ref_trigger(moves, resolved));
        if line_trim.is_none() && point_trim.is_none() {
            return Ok(());
        }
        let holds = (|| -> Option<bool> {
            let mid = {
                let start = post_line_end(view, moves, &line_ref.entity, "start")?;
                let end = post_line_end(view, moves, &line_ref.entity, "end")?;
                [(start[0] + end[0]) / 2.0, (start[1] + end[1]) / 2.0]
            };
            let point = post_ref_point(view, moves, point_ref.as_ref()?)?;
            Some(near(mid, point))
        })()
        .unwrap_or(false);
        if holds {
            return Ok(());
        }
        let trigger = point_trim
            .as_ref()
            .or(line_trim.as_ref())
            .expect("checked affected above");
        return Err(refuse_trimmed_row(&cid, "midpoint", trigger));
    }
    let Some(pa) = resolve_field(known, c, "point_a") else {
        return Ok(());
    };
    let Some(pb) = resolve_field(known, c, "point_b") else {
        return Ok(());
    };
    let Some(pt) = resolve_field(known, c, "point") else {
        return Ok(());
    };
    let triggers: Vec<(String, String, usize)> = [&pa, &pb, &pt]
        .iter()
        .filter_map(|resolved| trimmed_ref_trigger(moves, resolved))
        .collect();
    if triggers.is_empty() {
        return Ok(());
    }
    let pa_post = post_ref_point(view, moves, &pa);
    let pb_post = post_ref_point(view, moves, &pb);
    let pt_post = post_ref_point(view, moves, &pt);
    let holds = match (pa_post, pb_post, pt_post) {
        (Some(a), Some(b), Some(p)) => near([(a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0], p),
        _ => false,
    };
    if holds {
        return Ok(());
    }
    let original = |resolved: &Resolved| original_ref_point(view, resolved);
    let midpoint_holds = |a: Option<Point>, b: Option<Point>, p: Option<Point>| -> bool {
        match (a, b, p) {
            (Some(a), Some(b), Some(p)) => near([(a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0], p),
            _ => false,
        }
    };
    let point_not_moved = trimmed_move(moves, &pt).is_none();
    let line_endpoint = |resolved: &Resolved| -> bool {
        matches!(resolved.point.as_deref(), Some("start" | "end"))
            && entity_info(view, &resolved.entity).is_some_and(|(kind, _)| kind == "line")
    };
    let line_of = |resolved: &Resolved| lines.iter().rev().find(|line| line.id == resolved.entity);
    let pa_key = pa.point.as_deref();
    let pb_key = pb.point.as_deref();
    if point_not_moved && pa.entity != pb.entity && line_endpoint(&pa) && line_endpoint(&pb) {
        if let (Some(pa_key), Some(pb_key), Some(line_a), Some(line_b)) =
            (pa_key, pb_key, line_of(&pa), line_of(&pb))
        {
            if cross(line_a.dir, line_b.dir).abs() <= PARALLEL_TOL {
                let other_a = Resolved {
                    entity: pa.entity.clone(),
                    point: Some(opposite_endpoint(pa_key).to_string()),
                };
                let other_b = Resolved {
                    entity: pb.entity.clone(),
                    point: Some(opposite_endpoint(pb_key).to_string()),
                };
                let orig_pa = original(&pa);
                let orig_pb = original(&pb);
                let orig_pt = original(&pt);
                let orig_other_a = original(&other_a);
                let orig_other_b = original(&other_b);
                let post_other_a = post_ref_point(view, moves, &other_a);
                let post_other_b = post_ref_point(view, moves, &other_b);
                if midpoint_holds(orig_pa, orig_pb, orig_pt)
                    && midpoint_holds(orig_other_a, orig_other_b, orig_pt)
                    && midpoint_holds(post_other_a, post_other_b, pt_post)
                {
                    let old_id = constraint_id(c);
                    rewrites.remove_ids.push(old_id.clone());
                    rewrites.add.push(FilletConstraint {
                        id: Some(old_id),
                        pos: stored_pos(c),
                        ..FilletConstraint::new(
                            "midpoint",
                            vec![
                                ref_target(feature_id, &other_a),
                                ref_target(feature_id, &other_b),
                                ref_target(feature_id, &pt),
                            ],
                        )
                    });
                    return Ok(());
                }
                if midpoint_holds(orig_pa, orig_pb, orig_pt) {
                    if let (Some(corner), Some(point)) = (orig_pa, orig_pt) {
                        if let Some(side) = side_line_at(lines, line_a, line_b, corner) {
                            let old_id = constraint_id(c);
                            let pos = stored_pos(c);
                            rewrites.remove_ids.push(old_id.clone());
                            rewrites.add.push(line_distance_constraint(
                                feature_id,
                                line_a,
                                point,
                                &pt,
                                Some(old_id),
                                pos,
                            ));
                            rewrites.add.push(line_distance_constraint(
                                feature_id, side, point, &pt, None, None,
                            ));
                            return Ok(());
                        }
                    }
                }
            }
        }
    }
    Err(refuse_trimmed_row(&cid, "midpoint", &triggers[0]))
}

fn audit_axis_pair_row(
    view: &SketchView,
    known: &BTreeSet<String>,
    c: &Map<String, Value>,
    kind: &str,
    moves: &TrimMoves,
) -> Result<(), String> {
    let (Some(a), Some(b)) = (resolve_field(known, c, "a"), resolve_field(known, c, "b")) else {
        return Ok(());
    };
    let triggers: Vec<(String, String, usize)> = [&a, &b]
        .iter()
        .filter_map(|resolved| trimmed_ref_trigger(moves, resolved))
        .collect();
    if triggers.is_empty() {
        return Ok(());
    }
    let holds = match (
        post_ref_point(view, moves, &a),
        post_ref_point(view, moves, &b),
    ) {
        (Some(pa), Some(pb)) => {
            if kind == "horizontal" {
                (pa[1] - pb[1]).abs() <= TOL_TOPOLOGY_MERGE
            } else {
                (pa[0] - pb[0]).abs() <= TOL_TOPOLOGY_MERGE
            }
        }
        _ => false,
    };
    if holds {
        return Ok(());
    }
    Err(refuse_trimmed_row(&constraint_id(c), kind, &triggers[0]))
}

fn audit_colinear_row(
    view: &SketchView,
    known: &BTreeSet<String>,
    c: &Map<String, Value>,
    moves: &TrimMoves,
) -> Result<(), String> {
    let (Some(a), Some(b)) = (resolve_field(known, c, "a"), resolve_field(known, c, "b")) else {
        return Ok(());
    };
    let triggers: Vec<(String, String, usize)> = [&a, &b]
        .iter()
        .filter_map(|resolved| trimmed_ref_trigger(moves, resolved))
        .collect();
    if triggers.is_empty() {
        return Ok(());
    }
    let mut holds = true;
    for (point_ref, line_ref) in [(&a, &b), (&b, &a)] {
        if trimmed_move(moves, point_ref).is_none() {
            continue;
        }
        let Some(point) = post_ref_point(view, moves, point_ref) else {
            holds = false;
            break;
        };
        let Some((kind, params)) = entity_info(view, &line_ref.entity) else {
            holds = false;
            break;
        };
        if line_ref.point.is_some() || kind != "line" || params.len() < 4 {
            holds = false;
            break;
        }
        let dx = params[2] - params[0];
        let dy = params[3] - params[1];
        let length = js_hypot(dx, dy);
        if length <= 0.0 {
            holds = false;
            break;
        }
        let distance = ((point[0] - params[0]) * dy - (point[1] - params[1]) * dx).abs() / length;
        if distance > TOL_TOPOLOGY_MERGE {
            holds = false;
            break;
        }
    }
    if holds {
        return Ok(());
    }
    Err(refuse_trimmed_row(
        &constraint_id(c),
        "colinear",
        &triggers[0],
    ))
}

fn audit_coincident_row(
    view: &SketchView,
    known: &BTreeSet<String>,
    c: &Map<String, Value>,
    moves: &TrimMoves,
) -> Result<(), String> {
    let (Some(a), Some(b)) = (resolve_field(known, c, "a"), resolve_field(known, c, "b")) else {
        return Ok(());
    };
    let triggers: Vec<(String, String, usize)> = [&a, &b]
        .iter()
        .filter_map(|resolved| trimmed_ref_trigger(moves, resolved))
        .collect();
    if triggers.is_empty() {
        return Ok(());
    }
    let is_point = |resolved: &Resolved| -> bool {
        resolved.point.is_some()
            || entity_info(view, &resolved.entity).is_some_and(|(kind, _)| kind == "point")
    };
    let point_a = post_ref_point(view, moves, &a);
    let point_b = post_ref_point(view, moves, &b);
    let holds = if is_point(&a) && is_point(&b) {
        match (point_a, point_b) {
            (Some(pa), Some(pb)) => near(pa, pb),
            _ => false,
        }
    } else {
        let (point_ref, curve_ref) = if is_point(&a) {
            (&a, &b)
        } else if is_point(&b) {
            (&b, &a)
        } else {
            return Ok(());
        };
        match (
            post_ref_point(view, moves, point_ref),
            entity_info(view, &curve_ref.entity),
        ) {
            (Some(point), Some((kind, params))) => point_on_entity(&kind, &params, point)
                .is_some_and(|foot| foot.distance <= TOL_TOPOLOGY_MERGE),
            _ => false,
        }
    };
    if holds {
        return Ok(());
    }
    Err(refuse_trimmed_row(
        &constraint_id(c),
        "coincident",
        &triggers[0],
    ))
}

fn audit_trimmed_rows(
    view: &SketchView,
    feature_id: &str,
    planned: &[PlannedCorner],
    lines: &[LineInfo],
    remove_ids: &mut Vec<String>,
    add: &mut Vec<FilletConstraint>,
) -> Result<(), String> {
    let mut moves: TrimMoves = BTreeMap::new();
    for (index, corner) in planned.iter().enumerate() {
        let g = &corner.geometry;
        for (side, vertex, point) in [(&g.a, &g.a_vertex, g.ta), (&g.b, &g.b_vertex, g.tb)] {
            if let Some(key) = endpoint_move_key(vertex) {
                moves.insert((side.clone(), key.to_string()), (point, index));
            }
        }
    }
    if moves.is_empty() {
        return Ok(());
    }
    let known: BTreeSet<String> = view
        .entities
        .iter()
        .filter_map(Value::as_object)
        .filter_map(|row| row.get("id").and_then(Value::as_str))
        .map(str::to_string)
        .collect();
    let joint_removed: BTreeSet<String> = planned
        .iter()
        .flat_map(|corner| corner.remove_constraint_ids.iter().cloned())
        .collect();
    let mut rewrites = RowRewrites {
        feature_id,
        remove_ids,
        add,
    };
    for c in view.constraint_rows() {
        let cid = constraint_id(c);
        if joint_removed.contains(&cid)
            || c.contains_key("value")
            || c.get("driven") == Some(&Value::Bool(true))
        {
            continue;
        }
        let Some(kind) = c.get("kind").and_then(Value::as_str) else {
            continue;
        };
        match kind {
            "midpoint" => audit_midpoint_row(view, &known, c, &moves, lines, &mut rewrites)?,
            "horizontal" | "vertical" => {
                audit_axis_pair_row(view, &known, c, kind, &moves)?;
            }
            "colinear" => {
                audit_colinear_row(view, &known, c, &moves)?;
            }
            "coincident" => {
                audit_coincident_row(view, &known, c, &moves)?;
            }
            "dock" => {
                let trigger = resolve_field(&known, c, "point")
                    .and_then(|resolved| trimmed_ref_trigger(&moves, &resolved));
                if let Some(trigger) = trigger {
                    return Err(refuse_trimmed_row(&cid, "dock", &trigger));
                }
            }
            _ => {}
        }
    }
    Ok(())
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

    // A driving `length` measured the side before the trim: replace it with
    // what the user meant. A driven row only measures, so it stays in place
    // and follows the shortened side from the solved geometry.
    let mut sorted_sides = trimmed_sides.clone();
    sorted_sides.sort();
    let no_neighbours = BTreeSet::new();
    for id in &sorted_sides {
        for dimension in view.constraint_rows() {
            if !kind_is(dimension, "length")
                || !dimension.contains_key("value")
                || dimension.get("driven") == Some(&Value::Bool(true))
            {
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

    // Rows that named a trimmed endpoint now name its tangent point: keep the
    // ones that still hold, rewrite a rectangle's midpoint, refuse the rest.
    audit_trimmed_rows(
        view,
        &fid,
        &planned,
        &lines,
        &mut remove_constraint_ids,
        &mut add_constraints,
    )?;

    // An `equal_length` between differently trimmed sides keeps its direction
    // as a `parallel` when the pair was parallel and no remaining tie already
    // fixes their directions, and is dropped either way.
    let trim_total_by_id: BTreeMap<&str, f64> = trimmed_sides
        .iter()
        .map(|id| (id.as_str(), trim_total(id, &planned)))
        .collect();
    let equal_length_lines = |c: &Map<String, Value>| -> Option<(String, String)> {
        let a = c.get("a").and_then(Value::as_str)?.strip_prefix('$')?;
        let b = c.get("b").and_then(Value::as_str)?.strip_prefix('$')?;
        Some((a.to_string(), b.to_string()))
    };
    let line_ids: BTreeSet<String> = view
        .entities
        .iter()
        .filter_map(Value::as_object)
        .filter(|row| kind_is(row, "line"))
        .filter_map(|row| row.get("id").and_then(Value::as_str).map(str::to_string))
        .collect();
    let arc_ids: BTreeSet<String> = view
        .entities
        .iter()
        .filter_map(Value::as_object)
        .filter(|row| kind_is(row, "arc"))
        .filter_map(|row| row.get("id").and_then(Value::as_str).map(str::to_string))
        .collect();
    let mut broken_equal_ids = BTreeSet::new();
    for c in view.constraint_rows() {
        if !kind_is(c, "equal_length") || c.get("driven") == Some(&Value::Bool(true)) {
            continue;
        }
        let Some((left_id, right_id)) = equal_length_lines(c) else {
            continue;
        };
        let left = trim_total_by_id.get(left_id.as_str()).copied();
        let right = trim_total_by_id.get(right_id.as_str()).copied();
        if left.is_none() && right.is_none() {
            continue;
        }
        if (left.unwrap_or(0.0) - right.unwrap_or(0.0)).abs() <= 1e-6 {
            continue;
        }
        broken_equal_ids.insert(constraint_id(c));
    }
    let mut graph = direction_graph(view, &line_ids, &broken_equal_ids);
    for c in view.constraint_rows() {
        if !kind_is(c, "equal_length") || !broken_equal_ids.contains(&constraint_id(c)) {
            continue;
        }
        let Some((left_id, right_id)) = equal_length_lines(c) else {
            continue;
        };
        remove_constraint_ids.push(constraint_id(c));
        let (Some(la), Some(lb)) = (line_by_id(&left_id), line_by_id(&right_id)) else {
            continue;
        };
        if cross(la.dir, lb.dir).abs() <= PARALLEL_TOL && !graph.related(&left_id, &right_id) {
            add_constraints.push(FilletConstraint::new(
                "parallel",
                vec![
                    format!("entity:{fid}:{left_id}"),
                    format!("entity:{fid}:{right_id}"),
                ],
            ));
            graph.connect(&left_id, &right_id, true, true);
        }
    }

    // The sides still keep a closed loop through the joint coincidents and the
    // fillet arcs; a parallelogram loop's opposite equal lengths give it the
    // parallel ties that hold its directions.
    let mut topology_removed = broken_equal_ids.clone();
    for corner in &planned {
        topology_removed.extend(corner.remove_constraint_ids.iter().cloned());
    }
    let adjacency = line_corner_adjacency(view, &line_ids, &arc_ids, &topology_removed, &planned);
    let surviving_equal_pairs: BTreeSet<(String, String)> = view
        .constraint_rows()
        .filter(|c| {
            kind_is(c, "equal_length")
                && c.get("driven") != Some(&Value::Bool(true))
                && !broken_equal_ids.contains(&constraint_id(c))
        })
        .filter_map(|c| {
            let (a, b) = equal_length_lines(c)?;
            (line_ids.contains(&a) && line_ids.contains(&b)).then(|| pair_key_tuple(&a, &b))
        })
        .collect();
    let line_dirs: BTreeMap<String, Point> = lines
        .iter()
        .map(|line| (line.id.clone(), line.dir))
        .collect();
    infer_equal_length_directions(&mut graph, &surviving_equal_pairs, &adjacency, &line_dirs);

    // Once a tangent arc stands in for the shared vertex, restate the corner's
    // relative direction with the smallest constraint that fixes it.
    for corner in &planned {
        let g = &corner.geometry;
        if g.a == g.b || graph.related(&g.a, &g.b) {
            continue;
        }
        let a_dir = graph.is_directed(&g.a);
        let constrained = if a_dir { &g.a } else { &g.b };
        let free = if a_dir { &g.b } else { &g.a };
        let free_axis = line_by_id(free).and_then(axis_of);
        let named_axis = graph.axis_kind(constrained);
        // A right-angle corner is made of the two different axes.
        if let (Some(free_axis), Some(named_axis)) = (free_axis, named_axis) {
            if named_axis != free_axis {
                graph.anchor(free, Some(free_axis));
                add_constraints.push(FilletConstraint::new(
                    free_axis,
                    vec![format!("entity:{fid}:{free}")],
                ));
                continue;
            }
        }
        let (Some(a), Some(b)) = (line_by_id(&g.a), line_by_id(&g.b)) else {
            continue;
        };
        if let Some(theta) = direction_angle(a, b) {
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
            graph.connect(&g.a, &g.b, true, false);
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
        row.id = planned.id.as_deref();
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

#[cfg(test)]
mod direction_tests {
    use super::*;

    #[test]
    fn equal_length_inference_needs_a_real_four_line_cycle() {
        // a, b and d meet at one point; c joins the far ends of b and d. The
        // equal pairs a~c and b~d share the neighbours b and d, but the graph
        // is not a simple 4-cycle: a has both neighbours at its start and b
        // and d have a third neighbour through the common point.
        let feature = json!({
            "id": "s", "kind": "sketch",
            "entities": [
                { "id": "a", "kind": "line" },
                { "id": "b", "kind": "line" },
                { "id": "c", "kind": "line" },
                { "id": "d", "kind": "line" },
            ],
            "initial": {
                "a": [0, 0, 10, 0],
                "d": [0, 0, 0, 10],
                "b": [0, 0, 6, 8],
                "c": [6, 8, 0, 10],
            },
            "constraints": [
                { "id": "k_ab", "kind": "coincident", "a": "$astart", "b": "$bstart" },
                { "id": "k_ad", "kind": "coincident", "a": "$astart", "b": "$dstart" },
                { "id": "k_bd", "kind": "coincident", "a": "$bstart", "b": "$dstart" },
                { "id": "k_bc", "kind": "coincident", "a": "$bend", "b": "$cstart" },
                { "id": "k_cd", "kind": "coincident", "a": "$cend", "b": "$dend" },
                { "id": "ha", "kind": "horizontal", "target": "$a" },
                { "id": "vd", "kind": "vertical", "target": "$d" },
                { "id": "e1", "kind": "equal_length", "a": "$a", "b": "$c" },
                { "id": "e2", "kind": "equal_length", "a": "$b", "b": "$d" },
            ],
        });
        let feature = feature.as_object().unwrap();
        let view = SketchView::of(feature);
        let line_ids: BTreeSet<String> = ["a", "b", "c", "d"]
            .into_iter()
            .map(str::to_string)
            .collect();
        let arc_ids = BTreeSet::new();
        let removed = BTreeSet::new();
        let adjacency = line_corner_adjacency(&view, &line_ids, &arc_ids, &removed, &[]);
        let mut graph = direction_graph(&view, &line_ids, &removed);
        let equal_pairs: BTreeSet<(String, String)> =
            [pair_key_tuple("a", "c"), pair_key_tuple("b", "d")]
                .into_iter()
                .collect();
        let line_dirs: BTreeMap<String, Point> = ["a", "b", "c", "d"]
            .into_iter()
            .map(|id| {
                let params = view.params(id);
                let dx = params[2] - params[0];
                let dy = params[3] - params[1];
                let len = js_hypot(dx, dy);
                (id.to_string(), [dx / len, dy / len])
            })
            .collect();
        infer_equal_length_directions(&mut graph, &equal_pairs, &adjacency, &line_dirs);
        assert!(!graph.parallel_tied("a", "c"));
        assert!(!graph.parallel_tied("b", "d"));
        assert!(!graph.is_directed("b"));
        assert!(!graph.is_directed("c"));
    }
}
