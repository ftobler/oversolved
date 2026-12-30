//! `fillet_corners`: round sketch corners by trimming both straight sides to
//! their tangent points and joining them with an arc per corner (or with one
//! circle when the arcs close a full turn).
//!
//! A port of `utils/yamlMutations/sketchFillet.ts`; the corner math is
//! `fillet_geometry.rs`. Every corner is validated before the first write, and
//! this reducer owns the direction and deleted-side policy while the TypeScript
//! planner stays for validation and the drive value rule.
//!
//! A side whose two trims use it up is deleted. Arcs of this step that bulge
//! the same way merge their sweeps, and one that closes 360 degrees becomes a
//! circle; an arc merged into an earlier fillet arc keeps that arc's id. A
//! deleted side's direction rows, ties, equal lengths, joints and tangents go;
//! its driving `length` becomes the overall size between surviving parallel
//! sides or a distance to the arc centre, or disappears when the radius already
//! fixes that size. A value-less row naming a trimmed endpoint is kept when it
//! still holds, a centre rectangle's midpoint is moved to the other diagonal,
//! replaced by two side distances or collapsed onto an arc centre, and a row
//! that cannot be rewritten is refused by name. Driving `dock`, `concentric`
//! and other rows on a deleted side are refused unless the `ngon` case carries
//! its circle placement as a `concentric` tie; driven rows just go.
//!
//! The direction policy restores the corner relations the tangents hide: a
//! differently trimmed `equal_length` becomes a `parallel` when the pair was
//! parallel and the remaining constraints do not already fix their directions
//! (or goes), a surviving tangent pair on one circle is tied when geometry
//! would otherwise lose its direction, and a corner whose remaining constraints
//! do not hold its relative direction gets an axis or `angle` constraint back.
//! Each new arc carries a `radius`, except a second disjoint arc on the same
//! circle whose equal opposite sides already force the shared radius.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{json, Map, Value};

use doc_core::refusal::Refusal;

use super::add_constraint::{add_constraint, warn, AddEnv, ConstraintAdd};
use super::angle::label_is_supplement;
use super::copy_math::js_hypot;
use super::fillet_geometry::{
    corner_sides, plan_fillet_geometry, FilletCornerPick, FilletGeometry,
};
use super::geometry::{is_vertex_point_key, ref_matches_entity, CONSTRAINT_REF_FIELDS};
use super::ids::mint_entity_id;
use super::inferred_points::entity_list;
use super::pattern::number_array;
use super::pieces::{
    arc_sweep, constraint_id, entity_point_xy, js_max, js_min, kind_is, near, point_on_entity,
    Point, SketchView, TOL_TOPOLOGY_MERGE,
};
use super::{find_sketch, find_sketch_mut, materialize};
use crate::load::tables::{resolve_vertex_ref, Resolved};
use crate::mutations::round_stored;

const AXIS_ANGLE_TOL: f64 = 1e-6;
const PARALLEL_TOL: f64 = 1e-6;
const OVERALL_TOL_REL: f64 = 1e-4;
const OVERALL_TOL_ABS: f64 = 1e-4;

/// One operand of a planned constraint. A merged arc's id is minted only when
/// the step writes, so the plan names it by its final-arc index until then.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum FilletTarget {
    Entity(String),
    Vertex(String, String),
    FinalArc(usize),
    FinalArcVertex(usize, &'static str),
    Raw(String),
}

/// `PlannedFilletConstraint`: one row the step authors after the trims.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct FilletConstraint {
    pub kind: &'static str,
    pub targets: Vec<FilletTarget>,
    pub value: Option<f64>,
    pub pos: Option<Point>,
    pub sign: Option<f64>,
    pub id: Option<String>,
}

impl FilletConstraint {
    fn new(kind: &'static str, targets: Vec<FilletTarget>) -> Self {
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

/// One arc or circle the step leaves: a new one, or an earlier arc extended or
/// merged with the step's arcs. A merged chain that closes 360 degrees is a
/// circle entity.
pub(crate) struct FinalArcPlan {
    pub existing_id: Option<String>,
    pub is_circle: bool,
    pub center: Point,
    pub radius: f64,
    pub a0: f64,
    pub sweep: f64,
    pub construction: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum NodeMember {
    NewArc { corner: usize, side: u8 },
    ExistingArc { id: String, key: &'static str },
    Line { id: String, key: String },
}

struct ArcPiece {
    center: Point,
    radius: f64,
    a0: f64,
    sweep: f64,
    construction: bool,
    existing_order: Option<usize>,
    existing_id: Option<String>,
    corner: Option<usize>,
    start_point: Point,
    end_point: Point,
    start_member: Option<NodeMember>,
    end_member: Option<NodeMember>,
    start_node: Option<usize>,
    end_node: Option<usize>,
    start_side: Option<u8>,
    end_side: Option<u8>,
}

struct JoinNode {
    point: Point,
    members: Vec<NodeMember>,
}

/// `FilletSketchPlan`'s accepted arm.
pub(crate) struct FilletPlan {
    pub corners: Vec<PlannedCorner>,
    pub delete_entities: Vec<String>,
    pub remove_constraint_ids: Vec<String>,
    pub rewritten_constraints: Vec<Value>,
    pub add_constraints: Vec<FilletConstraint>,
    pub final_arcs: Vec<FinalArcPlan>,
    pub corner_arcs: Vec<usize>,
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

fn point_distance(a: Point, b: Point) -> f64 {
    js_hypot(a[0] - b[0], a[1] - b[1])
}

fn point_on_circle(center: Point, radius: f64, deg: f64) -> Point {
    let rad = deg.to_radians();
    [
        center[0] + radius * rad.cos(),
        center[1] + radius * rad.sin(),
    ]
}

fn normalize_deg(deg: f64) -> f64 {
    ((deg % 360.0) + 360.0) % 360.0
}

fn static_endpoint_key(key: &str) -> &'static str {
    if key == "start" {
        "start"
    } else {
        "end"
    }
}

fn parse_entity_ref_str(text: &str, ids: &BTreeSet<String>) -> Option<(String, Option<String>)> {
    let bare = text.strip_prefix('$')?;
    if ids.contains(bare) {
        return Some((bare.to_string(), None));
    }
    for id in ids {
        if let Some(suffix) = bare.strip_prefix(id.as_str()) {
            if is_vertex_point_key(suffix) {
                return Some((id.clone(), Some(suffix.to_string())));
            }
        }
    }
    None
}

fn nearest_arc_endpoint_key(arc: &ArcPiece, point: Point) -> &'static str {
    if point_distance(arc.start_point, point) <= point_distance(arc.end_point, point) {
        "start"
    } else {
        "end"
    }
}

fn constraint_names_any_deleted(c: &Map<String, Value>, deleted_sides: &BTreeSet<String>) -> bool {
    constraint_refs(c).into_iter().any(|reference| {
        deleted_sides
            .iter()
            .any(|id| ref_matches_entity(Some(reference), id))
    })
}

fn equal_length_ids(c: &Map<String, Value>) -> Option<(String, String)> {
    let a = c.get("a").and_then(Value::as_str)?.strip_prefix('$')?;
    let b = c.get("b").and_then(Value::as_str)?.strip_prefix('$')?;
    Some((a.to_string(), b.to_string()))
}

fn constraint_has_any_arc_ref(c: &Map<String, Value>, arc_ids: &BTreeSet<String>) -> bool {
    constraint_refs(c)
        .into_iter()
        .filter_map(Value::as_str)
        .any(|text| parse_entity_ref_str(text, arc_ids).is_some())
}

fn same_circle(a: &ArcPiece, b: &ArcPiece) -> bool {
    point_distance(a.center, b.center) <= TOL_TOPOLOGY_MERGE
        && (a.radius - b.radius).abs() <= TOL_TOPOLOGY_MERGE
}

fn uf_find(parent: &mut [usize], x: usize) -> usize {
    let mut root = x;
    while parent[root] != root {
        root = parent[root];
    }
    let mut cur = x;
    while parent[cur] != root {
        let next = parent[cur];
        parent[cur] = root;
        cur = next;
    }
    root
}

fn refuse_deleted_side(kind: &str, id: &str, side: &str) -> String {
    format!(
        "the fillet deletes side \"{side}\", which constraint \"{id}\" ({kind}) names; remove or re-anchor it first"
    )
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

/// A `line_distance` whose operands are one whole line and one point (a point
/// entity or a line endpoint). The fillet writes this form for an overall size
/// or a carried midpoint placement; a line-to-line dimension stays a user row.
fn line_distance_parts(
    view: &SketchView,
    known: &BTreeSet<String>,
    c: &Map<String, Value>,
) -> Option<(String, Resolved, Option<String>)> {
    if !kind_is(c, "line_distance") {
        return None;
    }
    let a = resolve_field(known, c, "a")?;
    let b = resolve_field(known, c, "b")?;
    let whole_line = |resolved: &Resolved| {
        resolved.point.is_none()
            && entity_info(view, &resolved.entity).is_some_and(|(kind, _)| kind == "line")
    };
    let point_on_line = |resolved: &Resolved| {
        resolved.point.is_some().then(|| {
            entity_info(view, &resolved.entity)
                .filter(|(kind, _)| kind == "line")
                .map(|_| resolved.entity.clone())
        })?
    };
    if whole_line(&a) && b.point.is_some() {
        let on_line = point_on_line(&b);
        return Some((a.entity.clone(), b, on_line));
    }
    if whole_line(&b) && a.point.is_some() {
        let on_line = point_on_line(&a);
        return Some((b.entity.clone(), a, on_line));
    }
    None
}

/// Whether a stored `line_distance` still measures the same value after one
/// endpoint is trimmed. The overall-size rows reference a point on the opposite
/// parallel side, so a trim along that side keeps the perpendicular distance.
fn line_distance_holds_after_trim(
    view: &SketchView,
    known: &BTreeSet<String>,
    c: &Map<String, Value>,
    corner: &FilletCornerPick,
    geometry: &FilletGeometry,
) -> bool {
    if !kind_is(c, "line_distance") || c.get("sign").is_none() {
        return false;
    }
    let Some(value) = c.get("value").and_then(Value::as_f64) else {
        return false;
    };
    let Some((line_id, point, _)) = line_distance_parts(view, known, c) else {
        return false;
    };
    let Some((kind, params)) = entity_info(view, &line_id) else {
        return false;
    };
    if kind != "line" || params.len() < 4 {
        return false;
    }
    let dx = params[2] - params[0];
    let dy = params[3] - params[1];
    let length = js_hypot(dx, dy);
    if length <= 0.0 {
        return false;
    }
    let dir = [dx / length, dy / length];
    let point_key = point.point.as_deref();
    let point_xy = if point.entity == corner.a && point_key == Some(corner.a_vertex.as_str()) {
        Some(geometry.ta)
    } else if point.entity == corner.b && point_key == Some(corner.b_vertex.as_str()) {
        Some(geometry.tb)
    } else {
        original_ref_point(view, &point)
    };
    let Some(point_xy) = point_xy else {
        return false;
    };
    let signed = cross(dir, sub(point_xy, [params[0], params[1]]));
    (signed.abs() - value.abs()).abs() <= 1e-4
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

fn ref_target(resolved: &Resolved) -> FilletTarget {
    match &resolved.point {
        Some(key) => FilletTarget::Vertex(resolved.entity.clone(), key.clone()),
        None => FilletTarget::Entity(resolved.entity.clone()),
    }
}

fn line_distance_constraint(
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
            vec![FilletTarget::Entity(line.id.clone()), ref_target(point_ref)],
        )
    }
}

fn side_line_at<'a>(
    lines: &'a [LineInfo],
    line_a: &LineInfo,
    line_b: &LineInfo,
    corner: Point,
) -> Option<&'a LineInfo> {
    let perpendicular = |line: &&LineInfo| {
        line.id != line_a.id
            && line.id != line_b.id
            && cross(line_a.dir, line.dir).abs() > PARALLEL_TOL
    };
    lines
        .iter()
        .find(|line| {
            if !perpendicular(line) {
                return false;
            }
            let end = [line.params[2], line.params[3]];
            near(line.start, corner) || near(end, corner)
        })
        .or_else(|| lines.iter().find(perpendicular))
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
                            vec![ref_target(&other_a), ref_target(&other_b), ref_target(&pt)],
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
                                line_a,
                                point,
                                &pt,
                                Some(old_id),
                                pos,
                            ));
                            rewrites
                                .add
                                .push(line_distance_constraint(side, point, &pt, None, None));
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
    planned: &[PlannedCorner],
    lines: &[LineInfo],
    deleted_sides: &BTreeSet<String>,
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
    let surviving_lines: Vec<LineInfo> = lines
        .iter()
        .filter(|line| !deleted_sides.contains(&line.id))
        .cloned()
        .collect();
    let mut rewrites = RowRewrites { remove_ids, add };
    for c in view.constraint_rows() {
        let cid = constraint_id(c);
        if joint_removed.contains(&cid)
            || c.contains_key("value")
            || c.get("driven") == Some(&Value::Bool(true))
            || constraint_names_any_deleted(c, deleted_sides)
        {
            continue;
        }
        let Some(kind) = c.get("kind").and_then(Value::as_str) else {
            continue;
        };
        if kind == "midpoint"
            && ["point", "point_a", "point_b"].iter().any(|field| {
                resolve_field(&known, c, field)
                    .is_some_and(|resolved| deleted_sides.contains(&resolved.entity))
            })
        {
            continue;
        }
        match kind {
            "midpoint" => {
                audit_midpoint_row(view, &known, c, &moves, &surviving_lines, &mut rewrites)?
            }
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
    let entity_ids: BTreeSet<String> = view
        .entities
        .iter()
        .filter_map(Value::as_object)
        .filter_map(|row| row.get("id").and_then(Value::as_str))
        .map(str::to_string)
        .collect();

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
            if let Some(dimension) = view.constraint_rows().find(|c| {
                c.contains_key("value")
                    && touches_vertex(c, side, key)
                    && !line_distance_holds_after_trim(view, &entity_ids, c, corner, &geo)
            }) {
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

    // A side whose two trims use it up is deleted; the tangent points at both
    // ends are the same point within the topology merge tolerance.
    let mut deleted_sides = BTreeSet::new();
    let mut slender_sides = BTreeSet::new();
    for id in &trimmed_sides {
        if let Some(line) = line_by_id(id) {
            let remaining = line.length - trim_total(id, &planned);
            if remaining <= TOL_TOPOLOGY_MERGE {
                deleted_sides.insert(id.clone());
            } else if remaining <= radius * 0.01 {
                // A straight run this short leaves equal_length rows numerically
                // dependent on the side directions; restating the axes keeps the
                // sketch full rank without changing the four surviving sides.
                slender_sides.insert(id.clone());
            }
        }
    }
    let line_ids: BTreeSet<String> = view
        .entities
        .iter()
        .filter_map(Value::as_object)
        .filter(|row| kind_is(row, "line"))
        .filter_map(|row| row.get("id").and_then(Value::as_str).map(str::to_string))
        .collect();
    let surviving_line_ids: BTreeSet<String> = line_ids
        .iter()
        .filter(|id| !deleted_sides.contains(*id))
        .cloned()
        .collect();
    let surviving_lines: Vec<LineInfo> = lines
        .iter()
        .filter(|line| !deleted_sides.contains(&line.id))
        .cloned()
        .collect();
    let arc_ids: BTreeSet<String> = view
        .entities
        .iter()
        .filter_map(Value::as_object)
        .filter(|row| kind_is(row, "arc"))
        .filter_map(|row| row.get("id").and_then(Value::as_str).map(str::to_string))
        .collect();
    // ─── Layout: merge or extend arcs across used-up sides ───
    let mut existing_arcs: BTreeMap<String, ArcPiece> = BTreeMap::new();
    for (order, row) in view
        .entities
        .iter()
        .filter_map(Value::as_object)
        .enumerate()
    {
        if !kind_is(row, "arc") {
            continue;
        }
        let Some(id) = row.get("id").and_then(Value::as_str) else {
            continue;
        };
        let params = view.params(id);
        if params.len() < 5 || !params[..5].iter().all(|v| v.is_finite()) || params[2] <= 0.0 {
            continue;
        }
        let sweep = arc_sweep(params[3], params[4]);
        if !sweep.is_finite() || sweep <= 0.0 {
            continue;
        }
        let center = [params[0], params[1]];
        let radius = params[2];
        existing_arcs.insert(
            id.to_string(),
            ArcPiece {
                center,
                radius,
                a0: normalize_deg(params[3]),
                sweep,
                construction: row.get("construction") == Some(&Value::Bool(true)),
                existing_order: Some(order),
                existing_id: Some(id.to_string()),
                corner: None,
                start_point: point_on_circle(center, radius, params[3]),
                end_point: point_on_circle(center, radius, params[4]),
                start_member: Some(NodeMember::ExistingArc {
                    id: id.to_string(),
                    key: "start",
                }),
                end_member: Some(NodeMember::ExistingArc {
                    id: id.to_string(),
                    key: "end",
                }),
                start_node: None,
                end_node: None,
                start_side: None,
                end_side: None,
            },
        );
    }

    let mut attachments: Vec<(Point, NodeMember)> = Vec::new();
    let mut used_existing: BTreeSet<String> = BTreeSet::new();
    let covered: BTreeSet<(String, String)> = corners
        .iter()
        .flat_map(|corner| {
            [
                (corner.a.clone(), corner.a_vertex.clone()),
                (corner.b.clone(), corner.b_vertex.clone()),
            ]
        })
        .collect();
    for side in &deleted_sides {
        let params = view.params(side);
        if params.len() < 4 {
            continue;
        }
        let endpoints = [
            ("start", [params[0], params[1]]),
            ("end", [params[2], params[3]]),
        ];
        for (key, endpoint_point) in endpoints {
            let quiet = covered.contains(&(side.clone(), key.to_string()));
            let sref = format!("${side}{key}");
            for c in view.constraint_rows() {
                let Some(kind) = c.get("kind").and_then(Value::as_str) else {
                    continue;
                };
                let refs: Vec<&str> = constraint_refs(c)
                    .into_iter()
                    .filter_map(Value::as_str)
                    .collect();
                if kind == "coincident" {
                    if !refs.contains(&sref.as_str()) {
                        continue;
                    }
                    for other in refs {
                        if other == sref.as_str() {
                            continue;
                        }
                        let Some((eid, ekey)) = parse_entity_ref_str(other, &entity_ids) else {
                            continue;
                        };
                        if let Some(arc) = existing_arcs.get(&eid) {
                            let key_static = match ekey.as_deref() {
                                Some(k) => static_endpoint_key(k),
                                None => nearest_arc_endpoint_key(arc, endpoint_point),
                            };
                            attachments.push((
                                endpoint_point,
                                NodeMember::ExistingArc {
                                    id: eid.clone(),
                                    key: key_static,
                                },
                            ));
                            used_existing.insert(eid);
                        } else if !quiet && surviving_line_ids.contains(&eid) && eid != *side {
                            if let Some(key_text) = ekey {
                                attachments.push((
                                    endpoint_point,
                                    NodeMember::Line {
                                        id: eid,
                                        key: key_text,
                                    },
                                ));
                            }
                        }
                    }
                } else if kind == "tangent" {
                    let whole_side = format!("${side}");
                    if !refs.iter().any(|r| *r == whole_side) {
                        continue;
                    }
                    for other in refs {
                        if other == whole_side {
                            continue;
                        }
                        let Some((eid, ekey)) = parse_entity_ref_str(other, &entity_ids) else {
                            continue;
                        };
                        if let Some(arc) = existing_arcs.get(&eid) {
                            let key_static = match ekey.as_deref() {
                                Some(k) => static_endpoint_key(k),
                                None => nearest_arc_endpoint_key(arc, endpoint_point),
                            };
                            let arc_point = if key_static == "start" {
                                arc.start_point
                            } else {
                                arc.end_point
                            };
                            if point_distance(arc_point, endpoint_point) <= TOL_TOPOLOGY_MERGE {
                                attachments.push((
                                    endpoint_point,
                                    NodeMember::ExistingArc {
                                        id: eid.clone(),
                                        key: key_static,
                                    },
                                ));
                                used_existing.insert(eid);
                            }
                        }
                    }
                }
            }
            if !quiet {
                for id in &surviving_line_ids {
                    if id == side {
                        continue;
                    }
                    let p = view.params(id);
                    if p.len() < 4 {
                        continue;
                    }
                    if point_distance([p[0], p[1]], endpoint_point) <= TOL_TOPOLOGY_MERGE {
                        attachments.push((
                            endpoint_point,
                            NodeMember::Line {
                                id: id.clone(),
                                key: "start".to_string(),
                            },
                        ));
                    }
                    if point_distance([p[2], p[3]], endpoint_point) <= TOL_TOPOLOGY_MERGE {
                        attachments.push((
                            endpoint_point,
                            NodeMember::Line {
                                id: id.clone(),
                                key: "end".to_string(),
                            },
                        ));
                    }
                }
            }
        }
    }

    let mut pieces: Vec<ArcPiece> = Vec::new();
    let mut member_piece: BTreeMap<NodeMember, (usize, bool)> = BTreeMap::new();
    for (index, corner) in corners.iter().enumerate() {
        let geom = &planned[index].geometry;
        let a0 = normalize_deg(geom.arc[3]);
        let sweep = geom.arc[4] - geom.arc[3];
        let start_side: u8 = if geom.arc_start == "start" { 0 } else { 1 };
        let end_side = 1 - start_side;
        let start_point = if start_side == 0 { geom.ta } else { geom.tb };
        let end_point = if end_side == 0 { geom.ta } else { geom.tb };
        let start_member = NodeMember::NewArc {
            corner: index,
            side: start_side,
        };
        let end_member = NodeMember::NewArc {
            corner: index,
            side: end_side,
        };
        let piece_index = pieces.len();
        member_piece.insert(start_member.clone(), (piece_index, true));
        member_piece.insert(end_member.clone(), (piece_index, false));
        pieces.push(ArcPiece {
            center: geom.center,
            radius: geom.radius,
            a0,
            sweep,
            construction: geom.construction,
            existing_order: None,
            existing_id: None,
            corner: Some(index),
            start_point,
            end_point,
            start_member: Some(start_member),
            end_member: Some(end_member),
            start_node: None,
            end_node: None,
            start_side: Some(start_side),
            end_side: Some(end_side),
        });
        if deleted_sides.contains(&corner.a) {
            attachments.push((
                geom.ta,
                NodeMember::NewArc {
                    corner: index,
                    side: 0,
                },
            ));
        }
        if deleted_sides.contains(&corner.b) {
            attachments.push((
                geom.tb,
                NodeMember::NewArc {
                    corner: index,
                    side: 1,
                },
            ));
        }
    }
    let mut used_order: Vec<String> = used_existing.into_iter().collect();
    used_order.sort_by_key(|id| {
        existing_arcs
            .get(id)
            .and_then(|arc| arc.existing_order)
            .unwrap_or(usize::MAX)
    });
    for id in used_order {
        if let Some(piece) = existing_arcs.get(&id) {
            let piece = ArcPiece {
                center: piece.center,
                radius: piece.radius,
                a0: piece.a0,
                sweep: piece.sweep,
                construction: piece.construction,
                existing_order: piece.existing_order,
                existing_id: piece.existing_id.clone(),
                corner: None,
                start_point: piece.start_point,
                end_point: piece.end_point,
                start_member: piece.start_member.clone(),
                end_member: piece.end_member.clone(),
                start_node: None,
                end_node: None,
                start_side: None,
                end_side: None,
            };
            let piece_index = pieces.len();
            member_piece.insert(
                NodeMember::ExistingArc {
                    id: id.clone(),
                    key: "start",
                },
                (piece_index, true),
            );
            member_piece.insert(
                NodeMember::ExistingArc {
                    id: id.clone(),
                    key: "end",
                },
                (piece_index, false),
            );
            pieces.push(piece);
        }
    }

    let mut nodes: Vec<JoinNode> = Vec::new();
    let mut member_node: BTreeMap<NodeMember, usize> = BTreeMap::new();
    for (point, member) in attachments {
        if member_node.contains_key(&member) {
            continue;
        }
        let found = nodes
            .iter()
            .position(|node| point_distance(node.point, point) <= TOL_TOPOLOGY_MERGE);
        let node_index = match found {
            Some(index) => index,
            None => {
                nodes.push(JoinNode {
                    point,
                    members: Vec::new(),
                });
                nodes.len() - 1
            }
        };
        if !nodes[node_index].members.contains(&member) {
            nodes[node_index].members.push(member.clone());
        }
        member_node.insert(member, node_index);
    }
    for piece in &mut pieces {
        piece.start_node = piece
            .start_member
            .as_ref()
            .and_then(|member| member_node.get(member).copied());
        piece.end_node = piece
            .end_member
            .as_ref()
            .and_then(|member| member_node.get(member).copied());
    }

    let mut parent: Vec<usize> = (0..pieces.len()).collect();
    for node in &nodes {
        let mut arcs: Vec<usize> = Vec::new();
        for member in &node.members {
            if let Some((piece_index, _)) = member_piece.get(member) {
                if !arcs.contains(piece_index) {
                    arcs.push(*piece_index);
                }
            }
        }
        for i in 0..arcs.len() {
            for j in (i + 1)..arcs.len() {
                let (a, b) = (arcs[i], arcs[j]);
                if a != b
                    && same_circle(&pieces[a], &pieces[b])
                    && pieces[a].construction == pieces[b].construction
                {
                    let ra = uf_find(&mut parent, a);
                    let rb = uf_find(&mut parent, b);
                    if ra != rb {
                        parent[rb] = ra;
                    }
                }
            }
        }
    }
    let mut components: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
    for index in 0..pieces.len() {
        let root = uf_find(&mut parent, index);
        components.entry(root).or_default().push(index);
    }
    let mut comp_list: Vec<Vec<usize>> = components.into_values().collect();
    comp_list.sort_by_key(|comp| comp.iter().min().copied().unwrap_or(usize::MAX));

    let mut final_arcs: Vec<FinalArcPlan> = Vec::new();
    let mut corner_final_arc: Vec<usize> = vec![usize::MAX; corners.len()];
    let mut corner_endpoint_final: BTreeMap<(usize, u8), Option<&'static str>> = BTreeMap::new();
    let mut old_arc_survivor: BTreeMap<String, String> = BTreeMap::new();
    let mut old_endpoint_final: BTreeMap<(String, &'static str), Option<&'static str>> =
        BTreeMap::new();
    let mut existing_final_index: BTreeMap<String, usize> = BTreeMap::new();
    let mut consumed_existing: Vec<String> = Vec::new();

    for comp in comp_list {
        let final_index = final_arcs.len();
        let survivor_piece = comp
            .iter()
            .copied()
            .filter(|&piece_index| pieces[piece_index].existing_id.is_some())
            .min_by_key(|&piece_index| pieces[piece_index].existing_order.unwrap_or(usize::MAX));
        let survivor_id =
            survivor_piece.and_then(|piece_index| pieces[piece_index].existing_id.clone());
        let (chosen_center, chosen_radius) = match survivor_piece {
            Some(piece_index) => (pieces[piece_index].center, pieces[piece_index].radius),
            None => {
                let count = comp.len() as f64;
                let cx = comp
                    .iter()
                    .map(|&piece_index| pieces[piece_index].center[0])
                    .sum::<f64>()
                    / count;
                let cy = comp
                    .iter()
                    .map(|&piece_index| pieces[piece_index].center[1])
                    .sum::<f64>()
                    / count;
                let radius = comp
                    .iter()
                    .map(|&piece_index| pieces[piece_index].radius)
                    .sum::<f64>()
                    / count;
                ([cx, cy], radius)
            }
        };
        let construction = pieces[comp[0]].construction;
        let total_sweep: f64 = comp
            .iter()
            .map(|&piece_index| pieces[piece_index].sweep)
            .sum();
        let is_circle = (total_sweep - 360.0).abs() <= 1e-3;
        if is_circle {
            final_arcs.push(FinalArcPlan {
                existing_id: survivor_id.clone(),
                is_circle: true,
                center: chosen_center,
                radius: chosen_radius,
                a0: 0.0,
                sweep: 360.0,
                construction,
            });
            for &piece_index in &comp {
                if let Some(old_id) = &pieces[piece_index].existing_id {
                    let sid = survivor_id.clone().expect("an existing arc has a survivor");
                    old_arc_survivor.insert(old_id.clone(), sid.clone());
                    if old_id != &sid {
                        consumed_existing.push(old_id.clone());
                    }
                    old_endpoint_final.insert((old_id.clone(), "start"), None);
                    old_endpoint_final.insert((old_id.clone(), "end"), None);
                    existing_final_index.insert(old_id.clone(), final_index);
                }
                if let Some(corner) = pieces[piece_index].corner {
                    corner_final_arc[corner] = final_index;
                    corner_endpoint_final
                        .insert((corner, pieces[piece_index].start_side.unwrap_or(0)), None);
                    corner_endpoint_final
                        .insert((corner, pieces[piece_index].end_side.unwrap_or(1)), None);
                }
            }
            continue;
        }
        let mut succ: BTreeMap<usize, usize> = BTreeMap::new();
        for &piece_index in &comp {
            if let Some(node_id) = pieces[piece_index].end_node {
                let candidates: Vec<usize> = comp
                    .iter()
                    .copied()
                    .filter(|&other| {
                        other != piece_index && pieces[other].start_node == Some(node_id)
                    })
                    .collect();
                if candidates.len() == 1 {
                    succ.insert(piece_index, candidates[0]);
                }
            }
        }
        let head = comp
            .iter()
            .copied()
            .find(|piece_index| !succ.values().any(|next| next == piece_index))
            .unwrap_or(comp[0]);
        let mut order: Vec<usize> = Vec::new();
        let mut seen: BTreeSet<usize> = BTreeSet::new();
        let mut cur = head;
        loop {
            if !seen.insert(cur) {
                break;
            }
            order.push(cur);
            match succ.get(&cur) {
                Some(&next) if comp.contains(&next) => cur = next,
                _ => break,
            }
        }
        if order.len() < comp.len() {
            for &piece_index in &comp {
                if !seen.contains(&piece_index) {
                    order.push(piece_index);
                }
            }
        }
        let first = *order.first().expect("a component has a piece");
        let ordered_sweep: f64 = order
            .iter()
            .map(|&piece_index| pieces[piece_index].sweep)
            .sum();
        let a0 = if let Some(survivor) = survivor_piece {
            let mut before = 0.0;
            for &piece_index in &order {
                if piece_index == survivor {
                    break;
                }
                before += pieces[piece_index].sweep;
            }
            normalize_deg(pieces[survivor].a0 - before)
        } else {
            let head_piece = &pieces[first];
            normalize_deg(
                (head_piece.start_point[1] - chosen_center[1])
                    .atan2(head_piece.start_point[0] - chosen_center[0])
                    .to_degrees(),
            )
        };
        final_arcs.push(FinalArcPlan {
            existing_id: survivor_id.clone(),
            is_circle: false,
            center: chosen_center,
            radius: chosen_radius,
            a0,
            sweep: ordered_sweep,
            construction,
        });
        for (position, &piece_index) in order.iter().enumerate() {
            let is_head = position == 0;
            let is_tail = position == order.len() - 1;
            let start_final = if is_head { Some("start") } else { None };
            let end_final = if is_tail { Some("end") } else { None };
            if let Some(old_id) = &pieces[piece_index].existing_id {
                let sid = survivor_id.clone().expect("an existing arc has a survivor");
                old_arc_survivor.insert(old_id.clone(), sid.clone());
                if old_id != &sid {
                    consumed_existing.push(old_id.clone());
                }
                old_endpoint_final.insert((old_id.clone(), "start"), start_final);
                old_endpoint_final.insert((old_id.clone(), "end"), end_final);
                existing_final_index.insert(old_id.clone(), final_index);
            }
            if let Some(corner) = pieces[piece_index].corner {
                corner_final_arc[corner] = final_index;
                corner_endpoint_final.insert(
                    (corner, pieces[piece_index].start_side.unwrap_or(0)),
                    start_final,
                );
                corner_endpoint_final.insert(
                    (corner, pieces[piece_index].end_side.unwrap_or(1)),
                    end_final,
                );
            }
        }
    }

    // ─── Constraints ───
    let mut remove_constraint_ids: Vec<String> = Vec::new();
    let mut removed_set: BTreeSet<String> = BTreeSet::new();
    let push_remove = |id: String, ids: &mut Vec<String>, set: &mut BTreeSet<String>| {
        if set.insert(id.clone()) {
            ids.push(id);
        }
    };
    for corner in &planned {
        for id in &corner.remove_constraint_ids {
            push_remove(id.clone(), &mut remove_constraint_ids, &mut removed_set);
        }
    }
    let mut rewritten_constraints: Vec<Value> = Vec::new();
    let mut support_constraints: Vec<FilletConstraint> = Vec::new();
    let mut used_pairs = BTreeSet::new();
    let no_neighbours = BTreeSet::new();

    // A driving `length` measured the side before the trim. A surviving side
    // gets the overall size between two surviving perpendicular sides or its
    // remaining straight run; a deleted side's size is radius-fixed (slot
    // height) or carried by two surviving sides, else goes with the side.
    let mut sorted_sides = trimmed_sides.clone();
    sorted_sides.sort();
    let mut handled_length_ids: BTreeSet<String> = BTreeSet::new();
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
            let cid = constraint_id(dimension);
            if handled_length_ids.contains(&cid) {
                continue;
            }
            handled_length_ids.insert(cid.clone());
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
                &surviving_lines,
                neighbours.get(id).unwrap_or(&no_neighbours),
                &used_pairs,
            );
            if deleted_sides.contains(id) {
                if let Some((line, point, sign)) = pair {
                    let radius_fixed = (value.abs() - 2.0 * radius).abs() <= TOL_TOPOLOGY_MERGE;
                    if !radius_fixed {
                        used_pairs.insert(pair_key(&line.id, &point.id));
                        support_constraints.push(FilletConstraint {
                            value: Some(round_stored(value.abs())),
                            sign: Some(sign),
                            pos,
                            ..FilletConstraint::new(
                                "line_distance",
                                vec![
                                    FilletTarget::Entity(line.id.clone()),
                                    FilletTarget::Vertex(point.id.clone(), "start".into()),
                                ],
                            )
                        });
                    }
                }
                push_remove(cid, &mut remove_constraint_ids, &mut removed_set);
                continue;
            }
            let pair_redundant_with_arc = (value.abs() - 2.0 * radius).abs() <= TOL_TOPOLOGY_MERGE
                && pair.as_ref().is_some_and(|(line, point, _)| {
                    arc_ids.iter().any(|arc_id| {
                        let tangent_to = |side_id: &str| {
                            view.constraint_rows().any(|c| {
                                kind_is(c, "tangent")
                                    && touches_entity(c, arc_id)
                                    && touches_entity(c, side_id)
                            })
                        };
                        tangent_to(&line.id) && tangent_to(&point.id)
                    })
                });
            if pair_redundant_with_arc {
                push_remove(cid, &mut remove_constraint_ids, &mut removed_set);
                continue;
            }
            if let Some((line, point, sign)) = pair {
                used_pairs.insert(pair_key(&line.id, &point.id));
                support_constraints.push(FilletConstraint {
                    value: Some(round_stored(value.abs())),
                    sign: Some(sign),
                    pos,
                    ..FilletConstraint::new(
                        "line_distance",
                        vec![
                            FilletTarget::Entity(line.id.clone()),
                            FilletTarget::Vertex(point.id.clone(), "start".into()),
                        ],
                    )
                });
            } else {
                let straight = round_stored(value - trim_total(id, &planned));
                let value = if straight > 0.0 {
                    straight
                } else {
                    round_stored(side.length)
                };
                support_constraints.push(FilletConstraint {
                    value: Some(value),
                    pos,
                    ..FilletConstraint::new("length", vec![FilletTarget::Entity(id.clone())])
                });
            }
            push_remove(cid, &mut remove_constraint_ids, &mut removed_set);
        }
    }

    let trim_total_by_id: BTreeMap<&str, f64> = trimmed_sides
        .iter()
        .map(|id| (id.as_str(), trim_total(id, &planned)))
        .collect();
    // Two surviving sides tangent to the same final arc of this step have
    // equal lengths already: the equal_length row would only restate it.
    let mut line_arc_tangents: BTreeMap<String, BTreeSet<usize>> = BTreeMap::new();
    for (index, corner) in corners.iter().enumerate() {
        let final_index = corner_final_arc[index];
        for side_id in [&corner.a, &corner.b] {
            if !deleted_sides.contains(side_id) {
                line_arc_tangents
                    .entry(side_id.clone())
                    .or_default()
                    .insert(final_index);
            }
        }
    }
    let has_perpendicular_length = |pair_dir: Point| -> bool {
        surviving_line_ids.iter().any(|side_id| {
            let Some(side) = line_by_id(side_id) else {
                return false;
            };
            dot(side.dir, pair_dir).abs() <= PARALLEL_TOL
                && view.constraint_rows().any(|row| {
                    kind_is(row, "length")
                        && row.contains_key("value")
                        && row.get("driven") != Some(&Value::Bool(true))
                        && touches_entity(row, side_id)
                })
        })
    };
    let mut broken_equal_ids = BTreeSet::new();
    let mut redundant_equal_ids = BTreeSet::new();
    let mut redundant_parallel_pairs: BTreeSet<(String, String)> = BTreeSet::new();
    for c in view.constraint_rows() {
        if !kind_is(c, "equal_length") || c.get("driven") == Some(&Value::Bool(true)) {
            continue;
        }
        if constraint_names_any_deleted(c, &deleted_sides) {
            continue;
        }
        let Some((left_id, right_id)) = equal_length_ids(c) else {
            continue;
        };
        let left = trim_total_by_id.get(left_id.as_str()).copied();
        let right = trim_total_by_id.get(right_id.as_str()).copied();
        if left.is_none() && right.is_none() {
            continue;
        }
        if (left.unwrap_or(0.0) - right.unwrap_or(0.0)).abs() > 1e-6 {
            broken_equal_ids.insert(constraint_id(c));
            continue;
        }
        let parallel_sides = line_by_id(&left_id)
            .zip(line_by_id(&right_id))
            .is_some_and(|(left, right)| cross(left.dir, right.dir).abs() <= PARALLEL_TOL);
        let shared_tangent_count = if parallel_sides {
            line_arc_tangents
                .get(&left_id)
                .zip(line_arc_tangents.get(&right_id))
                .map(|(left_arcs, right_arcs)| {
                    left_arcs
                        .iter()
                        .filter(|arc| right_arcs.contains(arc))
                        .count()
                })
                .unwrap_or(0)
        } else {
            0
        };
        let shared_tangent = shared_tangent_count > 0;
        let slender_pair =
            parallel_sides && slender_sides.contains(&left_id) && slender_sides.contains(&right_id);
        if shared_tangent || slender_pair {
            redundant_equal_ids.insert(constraint_id(c));
            if shared_tangent_count == 1 {
                let perpendicular_length =
                    line_by_id(&left_id).is_some_and(|line| has_perpendicular_length(line.dir));
                if !perpendicular_length {
                    redundant_parallel_pairs.insert(pair_key_tuple(&left_id, &right_id));
                }
            }
        }
    }
    let mut removed_graph_ids = broken_equal_ids.clone();
    removed_graph_ids.extend(redundant_equal_ids.iter().cloned());
    for c in view.constraint_rows() {
        if constraint_names_any_deleted(c, &deleted_sides) {
            removed_graph_ids.insert(constraint_id(c));
        }
    }
    // A surviving line only loses a direction tie when a removed row names it;
    // unrelated axis-aligned geometry keeps whatever freedom it already had.
    let mut lost_direction_lines: BTreeSet<String> = BTreeSet::new();
    for c in view.constraint_rows() {
        if !removed_graph_ids.contains(&constraint_id(c)) {
            continue;
        }
        for id in &surviving_line_ids {
            if touches_entity(c, id) {
                lost_direction_lines.insert(id.clone());
            }
        }
    }
    for id in &redundant_equal_ids {
        push_remove(id.clone(), &mut remove_constraint_ids, &mut removed_set);
    }
    let mut graph = direction_graph(view, &surviving_line_ids, &removed_graph_ids);
    for c in view.constraint_rows() {
        if !kind_is(c, "equal_length") || !broken_equal_ids.contains(&constraint_id(c)) {
            continue;
        }
        let Some((left_id, right_id)) = equal_length_ids(c) else {
            continue;
        };
        push_remove(
            constraint_id(c),
            &mut remove_constraint_ids,
            &mut removed_set,
        );
        let (Some(la), Some(lb)) = (line_by_id(&left_id), line_by_id(&right_id)) else {
            continue;
        };
        if cross(la.dir, lb.dir).abs() <= PARALLEL_TOL && !graph.related(&left_id, &right_id) {
            support_constraints.push(FilletConstraint::new(
                "parallel",
                vec![
                    FilletTarget::Entity(left_id.clone()),
                    FilletTarget::Entity(right_id.clone()),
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
    let adjacency = line_corner_adjacency(
        view,
        &surviving_line_ids,
        &arc_ids,
        &topology_removed,
        &planned,
    );
    let surviving_equal_pairs: BTreeSet<(String, String)> = view
        .constraint_rows()
        .filter(|c| {
            kind_is(c, "equal_length")
                && c.get("driven") != Some(&Value::Bool(true))
                && !broken_equal_ids.contains(&constraint_id(c))
                && !redundant_equal_ids.contains(&constraint_id(c))
                && !constraint_names_any_deleted(c, &deleted_sides)
        })
        .filter_map(|c| {
            let (a, b) = equal_length_ids(c)?;
            (surviving_line_ids.contains(&a) && surviving_line_ids.contains(&b))
                .then(|| pair_key_tuple(&a, &b))
        })
        .collect();
    let line_dirs: BTreeMap<String, Point> = lines
        .iter()
        .map(|line| (line.id.clone(), line.dir))
        .collect();
    infer_equal_length_directions(&mut graph, &surviving_equal_pairs, &adjacency, &line_dirs);
    let mut shared_tangent_pairs: BTreeSet<(String, String)> = BTreeSet::new();
    for (left_id, left_arcs) in &line_arc_tangents {
        for (right_id, right_arcs) in &line_arc_tangents {
            if left_id >= right_id {
                continue;
            }
            let shared = left_arcs
                .iter()
                .filter(|arc| right_arcs.contains(arc))
                .count();
            if shared == 1
                && line_by_id(left_id)
                    .zip(line_by_id(right_id))
                    .is_some_and(|(left, right)| cross(left.dir, right.dir).abs() <= PARALLEL_TOL)
                && !has_perpendicular_length(line_by_id(left_id).expect("checked").dir)
            {
                shared_tangent_pairs.insert(pair_key_tuple(left_id, right_id));
            }
        }
    }
    for (left_id, right_id) in redundant_parallel_pairs
        .iter()
        .chain(shared_tangent_pairs.iter())
    {
        if graph.related(left_id, right_id) {
            continue;
        }
        support_constraints.push(FilletConstraint::new(
            "parallel",
            vec![
                FilletTarget::Entity(left_id.clone()),
                FilletTarget::Entity(right_id.clone()),
            ],
        ));
        graph.connect(left_id, right_id, true, true);
    }

    // Once a tangent arc stands in for the shared vertex, restate the corner's
    // relative direction with the smallest constraint that fixes it.
    for corner in &planned {
        let g = &corner.geometry;
        if g.a == g.b
            || deleted_sides.contains(&g.a)
            || deleted_sides.contains(&g.b)
            || graph.related(&g.a, &g.b)
        {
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
                support_constraints.push(FilletConstraint::new(
                    free_axis,
                    vec![FilletTarget::Entity(free.clone())],
                ));
                continue;
            }
        }
        let (Some(a), Some(b)) = (line_by_id(&g.a), line_by_id(&g.b)) else {
            continue;
        };
        if let Some(theta) = direction_angle(a, b) {
            let pos = angle_label_pos(g);
            support_constraints.push(FilletConstraint {
                value: Some(match pos {
                    Some(pos) => displayed_corner_angle(a, b, theta, pos),
                    None => theta,
                }),
                pos,
                ..FilletConstraint::new(
                    "angle",
                    vec![
                        FilletTarget::Entity(g.a.clone()),
                        FilletTarget::Entity(g.b.clone()),
                    ],
                )
            });
            graph.connect(&g.a, &g.b, true, false);
        }
    }
    if !deleted_sides.is_empty() {
        let corner_surviving_sides: BTreeSet<String> = planned
            .iter()
            .flat_map(|corner| [&corner.geometry.a, &corner.geometry.b])
            .filter(|id| !deleted_sides.contains(*id))
            .cloned()
            .collect();
        for line in &lines {
            let id = &line.id;
            if deleted_sides.contains(id)
                || graph.is_directed(id)
                || !lost_direction_lines.contains(id)
            {
                continue;
            }
            let tangent_to_arc = corner_surviving_sides.contains(id)
                || view.constraint_rows().any(|c| {
                    kind_is(c, "tangent")
                        && touches_entity(c, id)
                        && constraint_refs(c).into_iter().any(|reference| {
                            reference
                                .as_str()
                                .and_then(|text| text.strip_prefix('$'))
                                .is_some_and(|bare| arc_ids.contains(bare))
                        })
                });
            if tangent_to_arc {
                continue;
            }
            if let Some(axis) = axis_of(line) {
                graph.anchor(id, Some(axis));
                support_constraints.push(FilletConstraint::new(
                    axis,
                    vec![FilletTarget::Entity(id.clone())],
                ));
            }
        }
    }

    // A deleted side's endpoint in a midpoint row is replaced by the centre of
    // the arc that took it in; two ends at one centre become a coincident of
    // the centre and the point. Keep the rewrite only when it holds on the new
    // geometry.
    let deleted_vertex_center = |text: &str| -> Option<FilletTarget> {
        let (eid, key) = parse_entity_ref_str(text, &entity_ids)?;
        let key = key?;
        let mut final_index = None;
        // The referenced vertex is a corner of a used-up side when the fillet
        // corner at it deletes at least one of its two sides.
        for (index, corner) in corners.iter().enumerate() {
            let at_corner = (corner.a == eid && corner.a_vertex == key)
                || (corner.b == eid && corner.b_vertex == key);
            if at_corner && (deleted_sides.contains(&corner.a) || deleted_sides.contains(&corner.b))
            {
                final_index = Some(corner_final_arc[index]);
                break;
            }
        }
        // The other end of a deleted side: the arc at that end, nearest the
        // referenced endpoint when two corners trim the same side.
        if final_index.is_none() && deleted_sides.contains(&eid) {
            let params = view.params(&eid);
            let endpoint = match (key.as_str(), params.as_slice()) {
                ("start", [x0, y0, ..]) => Some([*x0, *y0]),
                ("end", [_, _, x1, y1, ..]) => Some([*x1, *y1]),
                _ => None,
            };
            let mut best: Option<(f64, usize)> = None;
            for (index, corner) in corners.iter().enumerate() {
                if corner.a != eid && corner.b != eid {
                    continue;
                }
                let geom = &planned[index].geometry;
                let tangent = if corner.a == eid { geom.ta } else { geom.tb };
                let distance = endpoint
                    .map(|point| point_distance(point, tangent))
                    .unwrap_or(0.0);
                if best.is_none_or(|(held, _)| distance < held) {
                    best = Some((distance, index));
                }
            }
            final_index = best.map(|(_, index)| corner_final_arc[index]);
        }
        final_index.map(|index| FilletTarget::FinalArcVertex(index, "center"))
    };
    let target_from_ref = |text: &str| -> FilletTarget {
        if let Some((eid, key)) = parse_entity_ref_str(text, &entity_ids) {
            if let Some(key) = key {
                return FilletTarget::Vertex(eid, key);
            }
            let kind = view
                .entity(&eid)
                .and_then(|row| row.get("kind"))
                .and_then(Value::as_str)
                .unwrap_or("");
            if kind == "point" {
                return FilletTarget::Vertex(eid, "xy".to_string());
            }
            return FilletTarget::Entity(eid);
        }
        FilletTarget::Raw(text.to_string())
    };
    let eval_line_midpoint = |line_id: &str| -> Option<Point> {
        let params = view.params(line_id);
        if params.len() < 4 {
            return None;
        }
        let mut start = [params[0], params[1]];
        let mut end = [params[2], params[3]];
        for (index, corner) in corners.iter().enumerate() {
            let geom = &planned[index].geometry;
            if corner.a == line_id {
                if corner.a_vertex == "start" {
                    start = geom.ta;
                } else {
                    end = geom.ta;
                }
            }
            if corner.b == line_id {
                if corner.b_vertex == "start" {
                    start = geom.tb;
                } else {
                    end = geom.tb;
                }
            }
        }
        Some([(start[0] + end[0]) / 2.0, (start[1] + end[1]) / 2.0])
    };
    let eval_target_point = |target: &FilletTarget| -> Option<Point> {
        match target {
            FilletTarget::FinalArcVertex(index, key) if *key == "center" => {
                Some(final_arcs[*index].center)
            }
            FilletTarget::FinalArcVertex(index, key) => {
                let arc = &final_arcs[*index];
                let deg = if *key == "start" {
                    arc.a0
                } else {
                    arc.a0 + arc.sweep
                };
                Some(point_on_circle(arc.center, arc.radius, deg))
            }
            FilletTarget::FinalArc(index) => Some(final_arcs[*index].center),
            FilletTarget::Vertex(eid, key) => {
                let row = view.entity(eid)?;
                let kind = row.get("kind").and_then(Value::as_str).unwrap_or("");
                if kind == "line" {
                    let params = view.params(eid);
                    if params.len() < 4 {
                        return None;
                    }
                    let mut point = if key == "start" {
                        [params[0], params[1]]
                    } else if key == "end" {
                        [params[2], params[3]]
                    } else {
                        return None;
                    };
                    for (index, corner) in corners.iter().enumerate() {
                        let geom = &planned[index].geometry;
                        if corner.a == *eid && corner.a_vertex == *key {
                            point = geom.ta;
                        }
                        if corner.b == *eid && corner.b_vertex == *key {
                            point = geom.tb;
                        }
                    }
                    Some(point)
                } else {
                    let params = view.params(eid);
                    entity_point_xy(kind, &params, key)
                }
            }
            FilletTarget::Entity(eid) => {
                let kind = view
                    .entity(eid)
                    .and_then(|row| row.get("kind"))
                    .and_then(Value::as_str)?;
                let params = view.params(eid);
                entity_point_xy(kind, &params, "xy")
                    .or_else(|| (params.len() >= 2).then(|| [params[0], params[1]]))
            }
            FilletTarget::Raw(text) => {
                if text == "@builtin_origin" {
                    Some([0.0, 0.0])
                } else {
                    None
                }
            }
        }
    };
    let hold_tol = 1e-4;
    let check_rewritten_midpoint = |kind: &str,
                                    left: &FilletTarget,
                                    right: Option<&FilletTarget>,
                                    point: &FilletTarget,
                                    cid: &str|
     -> Result<(), String> {
        let failure = || {
            format!(
                    "constraint \"{cid}\" is a midpoint on a side the fillet deletes, and its rewrite does not hold on the new geometry; remove or re-anchor it first"
                )
        };
        let Some(pt) = eval_target_point(point) else {
            return Err(failure());
        };
        if kind == "coincident" {
            let Some(left_pt) = eval_target_point(left) else {
                return Err(failure());
            };
            if point_distance(left_pt, pt) <= hold_tol {
                Ok(())
            } else {
                Err(failure())
            }
        } else {
            let Some(right) = right else {
                return Err(failure());
            };
            let (Some(pa), Some(pb)) = (eval_target_point(left), eval_target_point(right)) else {
                return Err(failure());
            };
            let mid = [(pa[0] + pb[0]) / 2.0, (pa[1] + pb[1]) / 2.0];
            if point_distance(mid, pt) <= hold_tol {
                Ok(())
            } else {
                Err(failure())
            }
        }
    };

    let before_audit = remove_constraint_ids.len();
    // Rows that named a surviving trimmed endpoint now name its tangent point:
    // keep the ones that still hold, rewrite a rectangle's midpoint, refuse the
    // rest. Rows touching a deleted side are handled below.
    audit_trimmed_rows(
        view,
        &planned,
        &lines,
        &deleted_sides,
        &mut remove_constraint_ids,
        &mut support_constraints,
    )?;
    for id in remove_constraint_ids[before_audit..].iter().cloned() {
        removed_set.insert(id);
    }

    for c in view.constraint_rows() {
        let cid = constraint_id(c);
        if removed_set.contains(&cid)
            || handled_length_ids.contains(&cid)
            || broken_equal_ids.contains(&cid)
            || redundant_equal_ids.contains(&cid)
        {
            continue;
        }
        let kind = c.get("kind").and_then(Value::as_str).unwrap_or("");
        let midpoint_touches_deleted = kind == "midpoint"
            && ["point", "point_a", "point_b"].iter().any(|field| {
                c.get(*field)
                    .and_then(Value::as_str)
                    .is_some_and(|text| deleted_vertex_center(text).is_some())
            });
        if constraint_names_any_deleted(c, &deleted_sides) || midpoint_touches_deleted {
            match kind {
                "coincident" | "tangent" | "horizontal" | "vertical" | "parallel" | "normal"
                | "angle" | "colinear" => {
                    push_remove(cid, &mut remove_constraint_ids, &mut removed_set);
                }
                "equal_length" => {
                    push_remove(cid, &mut remove_constraint_ids, &mut removed_set);
                }
                "ngon" => {
                    if c.get("driven") == Some(&Value::Bool(true)) {
                        push_remove(cid, &mut remove_constraint_ids, &mut removed_set);
                        continue;
                    }
                    let resolve_ref = |value: &Value| -> Option<String> {
                        if let Some(text) = value.as_str() {
                            parse_entity_ref_str(text, &entity_ids).map(|(id, _)| id)
                        } else {
                            resolve_vertex_ref(&entity_ids, value).map(|resolved| resolved.entity)
                        }
                    };
                    let refs = c.get("refs").and_then(Value::as_array);
                    let member_sides: Vec<String> =
                        refs.into_iter().flatten().filter_map(resolve_ref).collect();
                    let all_deleted = refs.is_some_and(|refs| {
                        !refs.is_empty()
                            && member_sides.len() == refs.len()
                            && member_sides.iter().all(|id| deleted_sides.contains(id))
                    });
                    let refuse_ngon = |cid: &str| {
                        let side = deleted_sides
                            .iter()
                            .find(|side| touches_entity(c, side))
                            .cloned()
                            .unwrap_or_default();
                        refuse_deleted_side("ngon", cid, &side)
                    };
                    if !all_deleted {
                        return Err(refuse_ngon(&cid));
                    }
                    let Some(circle_id) = c
                        .get("circle")
                        .and_then(Value::as_str)
                        .and_then(|text| parse_entity_ref_str(text, &entity_ids))
                        .map(|(id, _)| id)
                        .filter(|id| {
                            !deleted_sides.contains(id)
                                && !consumed_existing.iter().any(|used| used == id)
                                && entity_info(view, id)
                                    .is_some_and(|(kind, _)| kind == "circle" || kind == "arc")
                        })
                    else {
                        return Err(refuse_ngon(&cid));
                    };
                    let members: BTreeSet<&str> = member_sides.iter().map(String::as_str).collect();
                    let mut final_indices = BTreeSet::new();
                    for (index, corner) in corners.iter().enumerate() {
                        if members.contains(corner.a.as_str())
                            || members.contains(corner.b.as_str())
                        {
                            final_indices.insert(corner_final_arc[index]);
                        }
                    }
                    if final_indices.is_empty() {
                        return Err(refuse_ngon(&cid));
                    }
                    for final_index in final_indices {
                        support_constraints.push(FilletConstraint::new(
                            "concentric",
                            vec![
                                FilletTarget::FinalArc(final_index),
                                FilletTarget::Entity(circle_id.clone()),
                            ],
                        ));
                    }
                    push_remove(cid, &mut remove_constraint_ids, &mut removed_set);
                }
                "midpoint" => {
                    if c.get("driven") == Some(&Value::Bool(true)) {
                        push_remove(cid, &mut remove_constraint_ids, &mut removed_set);
                        continue;
                    }
                    let raw =
                        |field: &str| c.get(field).and_then(Value::as_str).map(str::to_string);
                    let point_raw = raw("point");
                    let Some(point_raw) = point_raw else {
                        push_remove(cid, &mut remove_constraint_ids, &mut removed_set);
                        continue;
                    };
                    let all_refs_survive =
                        ["point", "point_a", "point_b", "line"].iter().all(|field| {
                            c.get(*field)
                                .and_then(Value::as_str)
                                .and_then(|text| parse_entity_ref_str(text, &entity_ids))
                                .is_none_or(|(eid, _)| !deleted_sides.contains(&eid))
                        });
                    let map_point_ref = |text: &str| -> FilletTarget {
                        deleted_vertex_center(text).unwrap_or_else(|| target_from_ref(text))
                    };
                    let point_target = map_point_ref(&point_raw);
                    if let Some(line_raw) = raw("line") {
                        let line_id = line_raw.strip_prefix('$').unwrap_or(&line_raw);
                        if deleted_sides.contains(line_id) {
                            let start_ref = format!("${line_id}start");
                            let end_ref = format!("${line_id}end");
                            let target_a = deleted_vertex_center(&start_ref)
                                .unwrap_or_else(|| target_from_ref(&start_ref));
                            let target_b = deleted_vertex_center(&end_ref)
                                .unwrap_or_else(|| target_from_ref(&end_ref));
                            let same = target_a == target_b;
                            if same {
                                if check_rewritten_midpoint(
                                    "coincident",
                                    &target_a,
                                    None,
                                    &point_target,
                                    &cid,
                                )
                                .is_err()
                                    && all_refs_survive
                                {
                                    continue;
                                }
                                check_rewritten_midpoint(
                                    "coincident",
                                    &target_a,
                                    None,
                                    &point_target,
                                    &cid,
                                )?;
                                support_constraints.push(FilletConstraint::new(
                                    "coincident",
                                    vec![target_a, point_target],
                                ));
                            } else {
                                if check_rewritten_midpoint(
                                    "midpoint",
                                    &target_a,
                                    Some(&target_b),
                                    &point_target,
                                    &cid,
                                )
                                .is_err()
                                    && all_refs_survive
                                {
                                    continue;
                                }
                                check_rewritten_midpoint(
                                    "midpoint",
                                    &target_a,
                                    Some(&target_b),
                                    &point_target,
                                    &cid,
                                )?;
                                support_constraints.push(FilletConstraint::new(
                                    "midpoint",
                                    vec![target_a, target_b, point_target],
                                ));
                            }
                        } else {
                            let failure = || {
                                format!(
                                    "constraint \"{cid}\" is a midpoint on a side the fillet deletes, and its rewrite does not hold on the new geometry; remove or re-anchor it first"
                                )
                            };
                            let (Some(line_mid), Some(point_pt)) = (
                                eval_line_midpoint(line_id),
                                eval_target_point(&point_target),
                            ) else {
                                return Err(failure());
                            };
                            if point_distance(line_mid, point_pt) > hold_tol {
                                if all_refs_survive {
                                    continue;
                                }
                                return Err(failure());
                            }
                            support_constraints.push(FilletConstraint::new(
                                "midpoint",
                                vec![FilletTarget::Entity(line_id.to_string()), point_target],
                            ));
                        }
                        push_remove(cid, &mut remove_constraint_ids, &mut removed_set);
                        continue;
                    }
                    let Some(pa_raw) = raw("point_a") else {
                        push_remove(cid, &mut remove_constraint_ids, &mut removed_set);
                        continue;
                    };
                    let Some(pb_raw) = raw("point_b") else {
                        push_remove(cid, &mut remove_constraint_ids, &mut removed_set);
                        continue;
                    };
                    let pa_target = map_point_ref(&pa_raw);
                    let pb_target = map_point_ref(&pb_raw);
                    if pa_target == pb_target {
                        if check_rewritten_midpoint(
                            "coincident",
                            &pa_target,
                            None,
                            &point_target,
                            &cid,
                        )
                        .is_err()
                            && all_refs_survive
                        {
                            continue;
                        }
                        check_rewritten_midpoint(
                            "coincident",
                            &pa_target,
                            None,
                            &point_target,
                            &cid,
                        )?;
                        support_constraints.push(FilletConstraint::new(
                            "coincident",
                            vec![pa_target, point_target],
                        ));
                    } else {
                        if check_rewritten_midpoint(
                            "midpoint",
                            &pa_target,
                            Some(&pb_target),
                            &point_target,
                            &cid,
                        )
                        .is_err()
                            && all_refs_survive
                        {
                            continue;
                        }
                        check_rewritten_midpoint(
                            "midpoint",
                            &pa_target,
                            Some(&pb_target),
                            &point_target,
                            &cid,
                        )?;
                        support_constraints.push(FilletConstraint::new(
                            "midpoint",
                            vec![pa_target, pb_target, point_target],
                        ));
                    }
                    push_remove(cid, &mut remove_constraint_ids, &mut removed_set);
                }
                "length" => {
                    push_remove(cid, &mut remove_constraint_ids, &mut removed_set);
                }
                "line_distance" => {
                    if c.get("driven") == Some(&Value::Bool(true)) {
                        push_remove(cid, &mut remove_constraint_ids, &mut removed_set);
                        continue;
                    }
                    let handled = (|| -> Option<()> {
                        let _ = c.get("sign")?;
                        let value = c.get("value")?.as_f64()?;
                        let (line_id, point_res, point_on_line) =
                            line_distance_parts(view, &entity_ids, c)?;
                        let line_deleted = deleted_sides.contains(&line_id);
                        let point_deleted = deleted_sides.contains(&point_res.entity);
                        if !line_deleted && !point_deleted {
                            return None;
                        }
                        let ref_line = line_by_id(&line_id)
                            .or_else(|| point_on_line.as_deref().and_then(line_by_id))?;
                        let overall = point_on_line.as_deref().is_some_and(|side| {
                            line_by_id(side).is_some_and(|side_line| {
                                cross(side_line.dir, ref_line.dir).abs() <= PARALLEL_TOL
                            })
                        });
                        if overall {
                            let deleted_side = if line_deleted {
                                line_id.clone()
                            } else {
                                point_on_line.clone()?
                            };
                            let surviving_side = if line_deleted {
                                point_on_line.clone()?
                            } else {
                                line_id.clone()
                            };
                            if deleted_sides.contains(&surviving_side) {
                                let arc_at = |side: &str| {
                                    corners
                                        .iter()
                                        .position(|corner| corner.a == side || corner.b == side)
                                        .map(|index| corner_final_arc[index])
                                };
                                let first = arc_at(&deleted_side)?;
                                let second = arc_at(&surviving_side)?;
                                let (distance_kind, axis) = if ref_line.dir[0].abs() <= PARALLEL_TOL
                                {
                                    ("point_distance_x", 0)
                                } else if ref_line.dir[1].abs() <= PARALLEL_TOL {
                                    ("point_distance_y", 1)
                                } else {
                                    return None;
                                };
                                let delta = final_arcs[second].center[axis]
                                    - final_arcs[first].center[axis];
                                let expected = 2.0 * radius + delta.abs();
                                if (value.abs() - expected).abs() > 1e-3 {
                                    return None;
                                }
                                if delta.abs() <= TOL_TOPOLOGY_MERGE || first == second {
                                    push_remove(
                                        cid.clone(),
                                        &mut remove_constraint_ids,
                                        &mut removed_set,
                                    );
                                    return Some(());
                                }
                                support_constraints.push(FilletConstraint {
                                    value: Some(round_stored(delta.abs())),
                                    pos: stored_pos(c),
                                    sign: Some(if delta < 0.0 { -1.0 } else { 1.0 }),
                                    ..FilletConstraint::new(
                                        distance_kind,
                                        vec![
                                            FilletTarget::FinalArcVertex(first, "center"),
                                            FilletTarget::FinalArcVertex(second, "center"),
                                        ],
                                    )
                                });
                                push_remove(
                                    cid.clone(),
                                    &mut remove_constraint_ids,
                                    &mut removed_set,
                                );
                                return Some(());
                            }
                            let surviving_line = line_by_id(&surviving_side)?;
                            let corner_index = corners.iter().position(|corner| {
                                corner.a == deleted_side || corner.b == deleted_side
                            })?;
                            let final_index = corner_final_arc[corner_index];
                            let center = final_arcs[final_index].center;
                            // A circle already tangent to the surviving side
                            // states this distance; the overall row adds nothing.
                            let tangent_holds = final_arcs[final_index]
                                .existing_id
                                .as_deref()
                                .is_some_and(|arc_id| {
                                    view.constraint_rows().any(|row| {
                                        kind_is(row, "tangent")
                                            && touches_entity(row, &surviving_side)
                                            && touches_entity(row, arc_id)
                                    })
                                });
                            if tangent_holds
                                && (value.abs() - 2.0 * radius).abs() <= TOL_TOPOLOGY_MERGE
                            {
                                push_remove(
                                    cid.clone(),
                                    &mut remove_constraint_ids,
                                    &mut removed_set,
                                );
                                return Some(());
                            }
                            let signed =
                                cross(surviving_line.dir, sub(center, surviving_line.start));
                            support_constraints.push(FilletConstraint {
                                value: Some(round_stored(signed.abs())),
                                pos: stored_pos(c),
                                sign: Some(if signed >= 0.0 { 1.0 } else { -1.0 }),
                                ..FilletConstraint::new(
                                    "line_distance",
                                    vec![
                                        FilletTarget::Entity(surviving_side),
                                        FilletTarget::FinalArcVertex(final_index, "center"),
                                    ],
                                )
                            });
                            push_remove(cid.clone(), &mut remove_constraint_ids, &mut removed_set);
                            return Some(());
                        }
                        if !line_deleted || point_deleted {
                            return None;
                        }
                        let corner_index = corners
                            .iter()
                            .position(|corner| corner.a == line_id || corner.b == line_id)?;
                        let final_index = corner_final_arc[corner_index];
                        let center = final_arcs[final_index].center;
                        let point = original_ref_point(view, &point_res)?;
                        let (distance_kind, axis) = if ref_line.dir[0].abs() <= PARALLEL_TOL {
                            ("point_distance_x", 0)
                        } else if ref_line.dir[1].abs() <= PARALLEL_TOL {
                            ("point_distance_y", 1)
                        } else {
                            return None;
                        };
                        let delta = point[axis] - center[axis];
                        if delta.abs() <= TOL_TOPOLOGY_MERGE
                            && point_res.point.as_deref() == Some("center")
                            && final_arcs[final_index].existing_id.as_deref()
                                == Some(point_res.entity.as_str())
                        {
                            push_remove(cid.clone(), &mut remove_constraint_ids, &mut removed_set);
                            return Some(());
                        }
                        let point_target = match point_res.point.as_deref() {
                            Some(key) => {
                                FilletTarget::Vertex(point_res.entity.clone(), key.to_string())
                            }
                            None if entity_info(view, &point_res.entity)
                                .is_some_and(|(kind, _)| kind == "point") =>
                            {
                                FilletTarget::Vertex(point_res.entity.clone(), "xy".to_string())
                            }
                            None => FilletTarget::Entity(point_res.entity.clone()),
                        };
                        support_constraints.push(FilletConstraint {
                            value: Some(round_stored(delta.abs())),
                            pos: stored_pos(c),
                            sign: Some(if delta < 0.0 { -1.0 } else { 1.0 }),
                            ..FilletConstraint::new(
                                distance_kind,
                                vec![
                                    FilletTarget::FinalArcVertex(final_index, "center"),
                                    point_target,
                                ],
                            )
                        });
                        push_remove(cid.clone(), &mut remove_constraint_ids, &mut removed_set);
                        Some(())
                    })();
                    if handled.is_none() {
                        let side = deleted_sides
                            .iter()
                            .find(|side| touches_entity(c, side))
                            .cloned()
                            .unwrap_or_default();
                        return Err(refuse_deleted_side(kind, &cid, &side));
                    }
                }
                "point_distance" | "point_distance_x" | "point_distance_y"
                | "radius_difference" => {
                    if c.get("driven") == Some(&Value::Bool(true)) {
                        push_remove(cid, &mut remove_constraint_ids, &mut removed_set);
                    } else {
                        let side = deleted_sides
                            .iter()
                            .find(|side| touches_entity(c, side))
                            .cloned()
                            .unwrap_or_default();
                        return Err(refuse_deleted_side(kind, &cid, &side));
                    }
                }
                _ => {
                    if c.get("driven") == Some(&Value::Bool(true)) {
                        push_remove(cid, &mut remove_constraint_ids, &mut removed_set);
                    } else {
                        let side = deleted_sides
                            .iter()
                            .find(|side| touches_entity(c, side))
                            .cloned()
                            .unwrap_or_default();
                        return Err(refuse_deleted_side(kind, &cid, &side));
                    }
                }
            }
            continue;
        }

        // A row naming an earlier arc that this step extends or merges into
        // another rewrites its refs to the surviving arc and its final
        // endpoint key; an interior endpoint carries no join.
        let old_arc_ids: BTreeSet<String> = old_arc_survivor.keys().cloned().collect();
        if !old_arc_ids.is_empty() && constraint_has_any_arc_ref(c, &old_arc_ids) {
            let mut row = c.clone();
            let mut drop = false;
            let mut changed = false;
            if kind == "radius" || kind == "diameter" {
                let target = row.get("target").and_then(Value::as_str).unwrap_or("");
                if let Some((old_id, _)) = parse_entity_ref_str(target, &old_arc_ids) {
                    let survivor = &old_arc_survivor[&old_id];
                    if old_id != *survivor {
                        push_remove(cid, &mut remove_constraint_ids, &mut removed_set);
                        continue;
                    }
                }
            }
            let rewrite_one = |text: &str| -> Option<Option<String>> {
                let (old_id, key) = parse_entity_ref_str(text, &old_arc_ids)?;
                let survivor = old_arc_survivor.get(&old_id)?;
                match key {
                    None => Some(Some(format!("${survivor}"))),
                    Some(key_text) if key_text == "center" => {
                        Some(Some(format!("${survivor}center")))
                    }
                    Some(key_text) if key_text == "start" || key_text == "end" => {
                        let stat = static_endpoint_key(&key_text);
                        match old_endpoint_final.get(&(old_id, stat)) {
                            Some(Some(final_key)) => Some(Some(format!("${survivor}{final_key}"))),
                            _ => Some(None),
                        }
                    }
                    Some(_) => Some(Some(text.to_string())),
                }
            };
            for field in CONSTRAINT_REF_FIELDS {
                if let Some(Value::String(text)) = row.get(field).cloned() {
                    if let Some(action) = rewrite_one(&text) {
                        match action {
                            Some(next) if next != text => {
                                row.insert(field.to_string(), Value::String(next));
                                changed = true;
                            }
                            Some(_) => {}
                            None => drop = true,
                        }
                    }
                }
            }
            if let Some(Value::Array(refs)) = row.get("refs").cloned() {
                let mut next_refs = Vec::new();
                for value in refs {
                    if let Value::String(text) = &value {
                        if let Some(action) = rewrite_one(text) {
                            match action {
                                Some(next) => {
                                    if next != *text {
                                        changed = true;
                                    }
                                    next_refs.push(Value::String(next));
                                }
                                None => drop = true,
                            }
                            continue;
                        }
                    }
                    next_refs.push(value);
                }
                if changed && !drop {
                    row.insert("refs".to_string(), Value::Array(next_refs));
                }
            }
            if let Some(Value::String(text)) = row.get("circle").cloned() {
                if let Some(action) = rewrite_one(&text) {
                    match action {
                        Some(next) => {
                            if next != text {
                                row.insert("circle".to_string(), Value::String(next));
                                changed = true;
                            }
                        }
                        None => drop = true,
                    }
                }
            }
            if !drop && changed {
                let collapses = matches!(
                    kind,
                    "coincident"
                        | "tangent"
                        | "equal_length"
                        | "concentric"
                        | "parallel"
                        | "normal"
                        | "angle"
                        | "colinear"
                        | "line_distance"
                        | "point_distance"
                        | "point_distance_x"
                        | "point_distance_y"
                        | "radius_difference"
                ) && matches!(
                    (
                        row.get("a").and_then(Value::as_str),
                        row.get("b").and_then(Value::as_str)
                    ),
                    (Some(left), Some(right))
                        if parse_entity_ref_str(left, &entity_ids).zip(
                            parse_entity_ref_str(right, &entity_ids)
                        ).is_some_and(|(left_ref, right_ref)| left_ref == right_ref)
                );
                if collapses {
                    drop = true;
                }
            }
            if drop {
                push_remove(cid, &mut remove_constraint_ids, &mut removed_set);
            } else if changed {
                rewritten_constraints.push(Value::Object(row));
            }
        }
    }

    // ─── Arc joins and radius rows ───
    let existing_tangent_sides = |arc_id: &str| -> BTreeSet<String> {
        view.constraint_rows()
            .filter(|c| kind_is(c, "tangent") && touches_entity(c, arc_id))
            .flat_map(|c| {
                constraint_refs(c)
                    .into_iter()
                    .filter_map(|reference| whole_entity_ref(Some(reference), &surviving_line_ids))
                    .collect::<Vec<_>>()
            })
            .collect()
    };
    let mut parallel_candidates: Vec<(usize, String, String)> = Vec::new();
    let mut skipped_tangents: BTreeSet<(usize, String)> = BTreeSet::new();
    for (index, corner) in corners.iter().enumerate() {
        let final_index = corner_final_arc[index];
        let Some(existing_id) = final_arcs[final_index].existing_id.as_deref() else {
            continue;
        };
        let existing_sides = existing_tangent_sides(existing_id);
        for (label, side_id) in [("a", &corner.a), ("b", &corner.b)] {
            if deleted_sides.contains(side_id)
                || !matches!(
                    corner_endpoint_final.get(&(index, if label == "a" { 0 } else { 1 })),
                    Some(Some(_))
                )
            {
                continue;
            }
            let side = line_by_id(side_id);
            let anchor = existing_sides.iter().find(|old| {
                side.zip(line_by_id(old))
                    .is_some_and(|(side, old)| cross(side.dir, old.dir).abs() <= PARALLEL_TOL)
            });
            let Some(anchor) = anchor else {
                continue;
            };
            let paired =
                parallel_candidates
                    .iter()
                    .any(|(other_index, other_side, other_anchor)| {
                        *other_index != final_index
                            && other_anchor != anchor
                            && side
                                .zip(line_by_id(other_side))
                                .is_some_and(|(side, other)| {
                                    cross(side.dir, other.dir).abs() <= PARALLEL_TOL
                                })
                    });
            if paired {
                skipped_tangents.insert((final_index, side_id.clone()));
            } else {
                parallel_candidates.push((final_index, side_id.clone(), anchor.clone()));
            }
        }
    }
    let mut arc_constraints: Vec<FilletConstraint> = Vec::new();
    for (index, corner) in corners.iter().enumerate() {
        let final_index = corner_final_arc[index];
        let mut side_joins: Vec<(u8, String)> = Vec::new();
        if !deleted_sides.contains(&corner.a) {
            if let Some(&Some(key)) = corner_endpoint_final.get(&(index, 0)) {
                arc_constraints.push(FilletConstraint::new(
                    "coincident",
                    vec![
                        FilletTarget::Vertex(corner.a.clone(), corner.a_vertex.clone()),
                        FilletTarget::FinalArcVertex(final_index, key),
                    ],
                ));
                side_joins.push((0, corner.a.clone()));
            }
        }
        if !deleted_sides.contains(&corner.b) {
            if let Some(&Some(key)) = corner_endpoint_final.get(&(index, 1)) {
                arc_constraints.push(FilletConstraint::new(
                    "coincident",
                    vec![
                        FilletTarget::FinalArcVertex(final_index, key),
                        FilletTarget::Vertex(corner.b.clone(), corner.b_vertex.clone()),
                    ],
                ));
                side_joins.push((1, corner.b.clone()));
            }
        }
        for (label, side_id) in side_joins {
            if skipped_tangents.contains(&(final_index, side_id.clone())) {
                continue;
            }
            if label == 0 {
                arc_constraints.push(FilletConstraint::new(
                    "tangent",
                    vec![
                        FilletTarget::Entity(side_id),
                        FilletTarget::FinalArc(final_index),
                    ],
                ));
            } else {
                arc_constraints.push(FilletConstraint::new(
                    "tangent",
                    vec![
                        FilletTarget::FinalArc(final_index),
                        FilletTarget::Entity(side_id),
                    ],
                ));
            }
        }
    }

    enum FinalEndpoint {
        Arc {
            final_index: usize,
            key: &'static str,
            target: FilletTarget,
        },
        Line {
            target: FilletTarget,
        },
    }
    let arc_tangent_matches = |a: (usize, &'static str), b: (usize, &'static str)| -> bool {
        let angle = |final_index: usize, key: &'static str| -> f64 {
            let arc = &final_arcs[final_index];
            let deg = if key == "start" {
                arc.a0
            } else {
                arc.a0 + arc.sweep
            };
            deg.to_radians()
        };
        let tangent = |deg: f64| -> Point { [-deg.sin(), deg.cos()] };
        let ta = tangent(angle(a.0, a.1));
        let tb = tangent(angle(b.0, b.1));
        cross(ta, tb).abs() <= 1e-4
    };
    for node in &nodes {
        let mut endpoints: Vec<FinalEndpoint> = Vec::new();
        let push_endpoint = |endpoints: &mut Vec<FinalEndpoint>, endpoint: FinalEndpoint| {
            let duplicate = endpoints.iter().any(|held| match (held, &endpoint) {
                (
                    FinalEndpoint::Arc { target: left, .. },
                    FinalEndpoint::Arc { target: right, .. },
                ) => left == right,
                (FinalEndpoint::Line { target: left }, FinalEndpoint::Line { target: right }) => {
                    left == right
                }
                _ => false,
            });
            if !duplicate {
                endpoints.push(endpoint);
            }
        };
        for member in &node.members {
            match member {
                NodeMember::NewArc { corner, side } => {
                    let final_index = corner_final_arc[*corner];
                    if let Some(&Some(key)) = corner_endpoint_final.get(&(*corner, *side)) {
                        if final_arcs[final_index].is_circle {
                            continue;
                        }
                        push_endpoint(
                            &mut endpoints,
                            FinalEndpoint::Arc {
                                final_index,
                                key,
                                target: FilletTarget::FinalArcVertex(final_index, key),
                            },
                        );
                    }
                }
                NodeMember::ExistingArc { id, key } => {
                    let Some(final_index) = existing_final_index.get(id).copied() else {
                        continue;
                    };
                    if final_arcs[final_index].is_circle {
                        continue;
                    }
                    if let Some(Some(final_key)) =
                        old_endpoint_final.get(&(id.clone(), *key)).copied()
                    {
                        push_endpoint(
                            &mut endpoints,
                            FinalEndpoint::Arc {
                                final_index,
                                key: final_key,
                                target: FilletTarget::FinalArcVertex(final_index, final_key),
                            },
                        );
                    }
                }
                NodeMember::Line { id, key } => {
                    push_endpoint(
                        &mut endpoints,
                        FinalEndpoint::Line {
                            target: FilletTarget::Vertex(id.clone(), key.clone()),
                        },
                    );
                }
            }
        }
        if endpoints.len() < 2 {
            continue;
        }
        let pairs: Vec<(usize, usize)> = if endpoints.len() == 2 {
            vec![(0, 1)]
        } else {
            (1..endpoints.len()).map(|index| (0, index)).collect()
        };
        let endpoint_target = |endpoint: &FinalEndpoint| -> FilletTarget {
            match endpoint {
                FinalEndpoint::Arc { target, .. } => target.clone(),
                FinalEndpoint::Line { target } => target.clone(),
            }
        };
        for (left, right) in pairs {
            let (a, b) = (&endpoints[left], &endpoints[right]);
            arc_constraints.push(FilletConstraint::new(
                "coincident",
                vec![endpoint_target(a), endpoint_target(b)],
            ));
            if let (
                FinalEndpoint::Arc {
                    final_index: ai,
                    key: ak,
                    ..
                },
                FinalEndpoint::Arc {
                    final_index: bi,
                    key: bk,
                    ..
                },
            ) = (a, b)
            {
                if ai != bi && arc_tangent_matches((*ai, ak), (*bi, bk)) {
                    arc_constraints.push(FilletConstraint::new(
                        "tangent",
                        vec![FilletTarget::FinalArc(*ai), FilletTarget::FinalArc(*bi)],
                    ));
                }
            }
        }
    }
    let mut final_arc_sides: BTreeMap<usize, BTreeSet<String>> = BTreeMap::new();
    for (corner_index, corner) in corners.iter().enumerate() {
        let final_index = corner_final_arc[corner_index];
        for side in [&corner.a, &corner.b] {
            if !deleted_sides.contains(side) {
                final_arc_sides
                    .entry(final_index)
                    .or_default()
                    .insert(side.clone());
            }
        }
    }
    let mut added_parallel_pairs: BTreeSet<(String, String)> = BTreeSet::new();
    for (index, arc) in final_arcs.iter().enumerate() {
        if arc.existing_id.is_some() {
            continue;
        }
        // An untouched arc already tangent to the same two parallel surviving
        // lines fixes their separation, so the new arc's radius follows.
        let implied_by_existing_arc = final_arc_sides.get(&index).is_some_and(|sides| {
            let sides: Vec<&String> = sides.iter().collect();
            (0..sides.len()).any(|left| {
                (left + 1..sides.len()).any(|right| {
                    let (Some(left_line), Some(right_line)) =
                        (line_by_id(sides[left]), line_by_id(sides[right]))
                    else {
                        return false;
                    };
                    if cross(left_line.dir, right_line.dir).abs() > PARALLEL_TOL {
                        return false;
                    }
                    view.entities
                        .iter()
                        .filter_map(Value::as_object)
                        .filter(|row| {
                            matches!(
                                row.get("kind").and_then(Value::as_str),
                                Some("arc" | "circle")
                            )
                        })
                        .filter_map(|row| row.get("id").and_then(Value::as_str))
                        .any(|id| {
                            !old_arc_survivor.contains_key(id)
                                && !consumed_existing.iter().any(|used| used == id)
                                && view.constraint_rows().any(|c| {
                                    (kind_is(c, "radius") || kind_is(c, "diameter"))
                                        && touches_entity(c, id)
                                })
                                && view.constraint_rows().any(|c| {
                                    kind_is(c, "tangent")
                                        && touches_entity(c, id)
                                        && touches_entity(c, sides[left])
                                })
                                && view.constraint_rows().any(|c| {
                                    kind_is(c, "tangent")
                                        && touches_entity(c, id)
                                        && touches_entity(c, sides[right])
                                })
                        })
                })
            })
        });
        if implied_by_existing_arc {
            continue;
        }
        let mut implied_parallel: Option<(String, String)> = None;
        for (earlier_index, earlier) in final_arcs.iter().enumerate().take(index) {
            if earlier.existing_id.is_some()
                || point_distance(earlier.center, arc.center) > TOL_TOPOLOGY_MERGE
                || (earlier.radius - arc.radius).abs() > TOL_TOPOLOGY_MERGE
            {
                continue;
            }
            let (Some(left_sides), Some(right_sides)) = (
                final_arc_sides.get(&earlier_index),
                final_arc_sides.get(&index),
            ) else {
                continue;
            };
            let pair = view.constraint_rows().find_map(|c| {
                if !kind_is(c, "equal_length")
                    || c.get("driven") == Some(&Value::Bool(true))
                    || broken_equal_ids.contains(&constraint_id(c))
                    || redundant_equal_ids.contains(&constraint_id(c))
                    || constraint_names_any_deleted(c, &deleted_sides)
                {
                    return None;
                }
                let (left, right) = equal_length_ids(c)?;
                let crosses = (left_sides.contains(&left) && right_sides.contains(&right))
                    || (left_sides.contains(&right) && right_sides.contains(&left));
                crosses.then_some((left, right))
            });
            if pair.is_some() {
                implied_parallel = pair;
                break;
            }
        }
        let Some((left_id, right_id)) = implied_parallel else {
            arc_constraints.push(FilletConstraint {
                value: Some(round_stored(arc.radius)),
                ..FilletConstraint::new("radius", vec![FilletTarget::FinalArc(index)])
            });
            continue;
        };
        let key = pair_key_tuple(&left_id, &right_id);
        let already_linked = view.constraint_rows().any(|c| {
            (kind_is(c, "parallel") || kind_is(c, "colinear"))
                && touches_entity(c, &left_id)
                && touches_entity(c, &right_id)
        }) || added_parallel_pairs.contains(&key);
        if !already_linked {
            added_parallel_pairs.insert(key);
            support_constraints.push(FilletConstraint::new(
                "parallel",
                vec![
                    FilletTarget::Entity(left_id),
                    FilletTarget::Entity(right_id),
                ],
            ));
        }
    }

    let mut add_constraints = arc_constraints;
    add_constraints.extend(support_constraints);
    let mut delete_entities: Vec<String> = deleted_sides.iter().cloned().collect();
    for id in consumed_existing {
        if !delete_entities.contains(&id) {
            delete_entities.push(id);
        }
    }
    Ok(FilletPlan {
        corners: planned,
        delete_entities,
        remove_constraint_ids,
        rewritten_constraints,
        add_constraints,
        final_arcs,
        corner_arcs: corner_final_arc,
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

    if !plan.remove_constraint_ids.is_empty() {
        let targets: Vec<String> = plan
            .remove_constraint_ids
            .iter()
            .map(|id| format!("constraint:{feature_id}:{id}"))
            .collect();
        super::delete::delete(doc, &targets, None);
    }
    if let Some(feature) = find_sketch_mut(doc, feature_id) {
        if let Some(constraints) = feature.get_mut("constraints").and_then(Value::as_array_mut) {
            for rewritten in &plan.rewritten_constraints {
                let Some(id) = rewritten.get("id").and_then(Value::as_str) else {
                    continue;
                };
                let Some(existing) = constraints
                    .iter_mut()
                    .find(|row| row.get("id").and_then(Value::as_str) == Some(id))
                else {
                    continue;
                };
                if let (Some(target), Some(source)) =
                    (existing.as_object_mut(), rewritten.as_object())
                {
                    for (key, value) in source {
                        target.insert(key.clone(), value.clone());
                    }
                }
            }
        }
        let deleted: BTreeSet<String> = plan.delete_entities.iter().cloned().collect();
        if let Some(rows) = feature.get_mut("entities").and_then(Value::as_array_mut) {
            rows.retain(|row| {
                !row.get("id")
                    .and_then(Value::as_str)
                    .is_some_and(|id| deleted.contains(id))
            });
        }
        if let Some(initial) = feature.get_mut("initial").and_then(Value::as_object_mut) {
            for id in &plan.delete_entities {
                initial.shift_remove(id);
            }
        }
    }

    let mut final_ids: Vec<String> = vec![String::new(); plan.final_arcs.len()];
    for (index, arc) in plan.final_arcs.iter().enumerate() {
        let params = if arc.is_circle {
            vec![arc.center[0], arc.center[1], arc.radius]
        } else {
            vec![
                arc.center[0],
                arc.center[1],
                arc.radius,
                arc.a0,
                arc.a0 + arc.sweep,
            ]
        };
        let kind = if arc.is_circle { "circle" } else { "arc" };
        if let Some(existing_id) = &arc.existing_id {
            final_ids[index] = existing_id.clone();
            if let Some(feature) = find_sketch_mut(doc, feature_id) {
                if let Some(rows) = feature.get_mut("entities").and_then(Value::as_array_mut) {
                    if let Some(row) = rows.iter_mut().find(|row| {
                        row.get("id").and_then(Value::as_str) == Some(existing_id.as_str())
                    }) {
                        if let Some(object) = row.as_object_mut() {
                            object.insert("kind".to_string(), Value::from(kind));
                        }
                    }
                }
                if let Some(initial) = feature.get_mut("initial").and_then(Value::as_object_mut) {
                    initial.insert(existing_id.clone(), number_array(&params));
                }
            }
        } else {
            let new_id = {
                let Some(feature) = find_sketch(doc, feature_id) else {
                    return Ok(None);
                };
                mint_entity_id(entity_list(feature), None, env.mint)
            };
            final_ids[index] = new_id.clone();
            if let Some(feature) = find_sketch_mut(doc, feature_id) {
                let mut row = Map::new();
                row.insert("id".to_string(), Value::from(new_id.clone()));
                row.insert("kind".to_string(), Value::from(kind));
                if arc.construction {
                    row.insert("construction".to_string(), Value::Bool(true));
                }
                if let Some(rows) = feature.get_mut("entities").and_then(Value::as_array_mut) {
                    rows.push(Value::Object(row));
                }
                if let Some(initial) = feature.get_mut("initial").and_then(Value::as_object_mut) {
                    initial.insert(new_id.clone(), number_array(&params));
                }
            }
        }
    }

    if let Some(feature) = find_sketch_mut(doc, feature_id) {
        let Some(initial) = feature.get_mut("initial").and_then(Value::as_object_mut) else {
            return Ok(None);
        };
        let deleted: BTreeSet<String> = plan.delete_entities.iter().cloned().collect();
        for corner in &plan.corners {
            let g = &corner.geometry;
            for (side, vertex, to) in [(&g.a, &g.a_vertex, g.ta), (&g.b, &g.b_vertex, g.tb)] {
                if deleted.contains(side) {
                    continue;
                }
                if let Some(block) = initial.get_mut(side).and_then(Value::as_array_mut) {
                    trim_endpoint(block, vertex, to);
                }
            }
        }
    }

    let resolve = |target: &FilletTarget| -> String {
        match target {
            FilletTarget::Entity(id) => format!("entity:{feature_id}:{id}"),
            FilletTarget::Vertex(id, key) => format!("vertex:{feature_id}:{id}:{key}"),
            FilletTarget::FinalArc(index) => {
                format!("entity:{feature_id}:{}", final_ids[*index])
            }
            FilletTarget::FinalArcVertex(index, key) => {
                format!("vertex:{feature_id}:{}:{key}", final_ids[*index])
            }
            FilletTarget::Raw(raw) => raw.clone(),
        }
    };
    for planned in &plan.add_constraints {
        let targets = planned.targets.iter().map(&resolve).collect();
        let mut row = ConstraintAdd::plain(planned.kind, targets);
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
