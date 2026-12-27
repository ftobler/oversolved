//! The constraint shapes a sketch cannot author, ported from
//! `utils/constraintProblems.ts` (with `constraintOperands.ts` and
//! `constraintApplicability.ts`) for the `add_constraint` reducer.
//!
//! The TypeScript module stays: the drive's value rule judges a step with it
//! before dispatch. This copy is the reducer's half, and it keeps the same
//! sentences so the warning a refused pick prints is the one the drive names.
//! A parity vitest runs both over one pick table.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{Map, Value};

use crate::load::checks::js_json;
use crate::load::tables::{entity_point_keys, resolve_vertex_ref};
use crate::mutations::names::{constraint_display_name, entity_display_name, feature_display_name};
use crate::mutations::{round_stored, ConstraintValue};

use super::registry::{constraint_def, constraint_operand_problem, entity_kind_groups};

/// `COLINEAR_SHAPE_REASON`.
pub(crate) const COLINEAR_SHAPE_REASON: &str = "colinear needs two lines or a point and a line";

const ENTITY_SIZE_FLOOR: f64 = 1e-5;
const MIN_SIZE_TEXT: &str = "TOL_TOPOLOGY_MERGE (0.00001)";

/// JavaScript's `String(number)`, including the non-finite spellings.
pub(crate) fn js_num_text(value: f64) -> String {
    if value.is_nan() {
        "NaN".to_string()
    } else if value == f64::INFINITY {
        "Infinity".to_string()
    } else if value == f64::NEG_INFINITY {
        "-Infinity".to_string()
    } else {
        crate::load::checks::js_number(value)
    }
}

/// `pointDistanceZeroProblem`: a `point_distance` of 0 is a coincident, or a
/// tangent where both operands are measured at a rim.
pub(crate) fn point_distance_zero_message(
    facts: &SketchFacts,
    kind: &str,
    targets: &[String],
    value: Option<f64>,
) -> Option<String> {
    let value = value?;
    if kind != "point_distance" || !value.is_finite() || round_stored(value) != 0.0 {
        return None;
    }
    let operands = targets.iter().take(2);
    let rims = operands.filter(|t| facts.side(t) == Side::Rim).count();
    let (constraint, between) = match rims {
        0 => ("coincident", "the two points"),
        1 => ("coincident", "the point and the circle or arc"),
        _ => ("tangent", "the two circles or arcs"),
    };
    Some(format!(
        "point_distance value 0 is a {constraint}, not a dimension; use the {constraint} constraint between {between}"
    ))
}

/// `dimensionSizeProblem`: a radius or diameter at or below the size floor.
/// A NaN is refused too: the TypeScript `!(v > floor)` reads it as no size.
fn dimension_size_message(kind: &str, value: f64) -> Option<String> {
    match kind {
        "radius" => (value.is_nan() || value <= ENTITY_SIZE_FLOOR).then(|| {
            format!(
                "radius {} is not greater than {MIN_SIZE_TEXT}, so the curve encloses no area",
                js_num_text(value)
            )
        }),
        "diameter" => {
            let radius = value / 2.0;
            (radius.is_nan() || radius <= ENTITY_SIZE_FLOOR).then(|| {
                format!(
                    "diameter {} drives a radius of {}, which is not greater than {MIN_SIZE_TEXT}, so the circle encloses no area",
                    js_num_text(value),
                    js_num_text(radius)
                )
            })
        }
        _ => None,
    }
}

/// `positionWord`: `first` .. `tenth`, then `11th`, `21st`, ...
pub(crate) fn position_word(index: usize) -> String {
    const WORDS: [&str; 10] = [
        "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth",
        "tenth",
    ];
    if let Some(word) = WORDS.get(index) {
        return (*word).to_string();
    }
    let number = index + 1;
    let mod100 = number % 100;
    if (11..=13).contains(&mod100) {
        return format!("{number}th");
    }
    let suffix = match number % 10 {
        1 => "st",
        2 => "nd",
        3 => "rd",
        _ => "th",
    };
    format!("{number}{suffix}")
}

/// What one target spelling names (`ConstraintOperandSide`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Side {
    Line,
    Point,
    // A whole circle or arc, which a distance measures at its rim.
    Rim,
    Curve,
    Unresolved,
}

/// The read-only facts of the sketch a pick is judged against.
pub(crate) struct SketchFacts<'a> {
    pub feature: &'a Map<String, Value>,
    pub feature_id: String,
    pub ids: BTreeSet<String>,
    // The last row of an id decides its kind, as the TypeScript `Map` did.
    pub kind_by_id: BTreeMap<String, Option<String>>,
}

impl<'a> SketchFacts<'a> {
    pub(crate) fn new(feature: &'a Map<String, Value>) -> Self {
        let mut ids = BTreeSet::new();
        let mut kind_by_id = BTreeMap::new();
        for row in entity_rows(feature) {
            if let Some(id) = row.get("id").and_then(Value::as_str) {
                ids.insert(id.to_string());
                kind_by_id.insert(
                    id.to_string(),
                    row.get("kind").and_then(Value::as_str).map(str::to_string),
                );
            }
        }
        Self {
            feature,
            feature_id: feature
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            ids,
            kind_by_id,
        }
    }

    pub(crate) fn kind_of(&self, id: &str) -> Option<&str> {
        self.kind_by_id.get(id).and_then(|kind| kind.as_deref())
    }

    /// The sketch as the naming helpers read it.
    fn sketch_value(&self) -> Value {
        Value::Object(self.feature.clone())
    }

    /// `constraintOperandSide` over a stored `$` ref or an `{entity}` id.
    fn operand_side(&self, resolved: Option<crate::load::tables::Resolved>) -> Side {
        let Some(resolved) = resolved else {
            return Side::Unresolved;
        };
        if resolved.point.is_some() {
            return Side::Point;
        }
        match self.kind_of(&resolved.entity) {
            Some("line") => Side::Line,
            Some("point") => Side::Point,
            Some("circle" | "arc") => Side::Rim,
            _ => Side::Curve,
        }
    }

    /// `constraintTargetSide`.
    pub(crate) fn side(&self, target: &str) -> Side {
        if target == "@builtin_origin" {
            return Side::Point;
        }
        if target.starts_with('$') {
            return self.operand_side(resolve_vertex_ref(&self.ids, &Value::from(target)));
        }
        let parts: Vec<&str> = target.split(':').collect();
        if parts[0] == "entity" && parts.get(1) == Some(&self.feature_id.as_str()) {
            let resolved = parts.get(2).filter(|id| self.ids.contains(**id)).map(|id| {
                crate::load::tables::Resolved {
                    entity: (*id).to_string(),
                    point: None,
                }
            });
            return self.operand_side(resolved);
        }
        if parts[0] == "vertex" && parts.get(1) == Some(&self.feature_id.as_str()) {
            return Side::Point;
        }
        Side::Unresolved
    }
}

pub(crate) fn entity_rows(
    feature: &Map<String, Value>,
) -> impl Iterator<Item = &Map<String, Value>> {
    feature
        .get("entities")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_object)
}

fn constraint_rows(feature: &Map<String, Value>) -> impl Iterator<Item = &Map<String, Value>> {
    feature
        .get("constraints")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_object)
}

/// `foreignConstraintTarget`: a feature-qualified ref naming another sketch.
pub(crate) fn foreign_constraint_target(target: &str, feature_id: &str) -> bool {
    if feature_id.is_empty() || target == "@builtin_origin" {
        return false;
    }
    let parts: Vec<&str> = target.split(':').collect();
    if parts[0] != "entity" && parts[0] != "vertex" {
        return false;
    }
    parts
        .get(1)
        .is_some_and(|sketch| !sketch.is_empty() && *sketch != feature_id)
}

/// `isConstraintOperandRef`. The `?` query classification is the host's
/// (`classifyBrepOperand` needs the query parser); it arrives as the set of
/// targets it accepted.
fn is_constraint_operand_ref(target: &str, brep_operands: &[String]) -> bool {
    if target == "@builtin_origin"
        || target.starts_with('$')
        || target.starts_with("dock:")
        || target.starts_with("isect:")
    {
        return true;
    }
    let head = target.split(':').next().unwrap_or("");
    if head == "entity" || head == "vertex" {
        return true;
    }
    target.starts_with('?') && brep_operands.iter().any(|held| held == target)
}

fn operand_ref_noun(target: &str) -> &'static str {
    if target.starts_with("@builtin_plane_") {
        return "a plane";
    }
    if target.starts_with('?')
        || target.starts_with("face:")
        || target.starts_with("edge:")
        || target.contains("/face/")
        || target.contains("/edge/")
    {
        return "a face or edge query";
    }
    "not sketch geometry"
}

/// `constraintOperandRefProblem`.
fn constraint_operand_ref_problem(kind: &str, target: &str, brep: &[String]) -> Option<String> {
    if is_constraint_operand_ref(target, brep) {
        return None;
    }
    let label = constraint_def(kind).map_or(kind, |def| def.label);
    Some(format!(
        "{label} takes sketch geometry; the picked target is {}",
        operand_ref_noun(target)
    ))
}

fn is_legacy_query_wrapper(target: &str) -> bool {
    target.starts_with("face:") || target.starts_with("edge:")
}

/// The keys a midpoint stores (`MidpointOperands`), as target indices.
pub(crate) enum Midpoint {
    LinePoint { line: usize, point: usize },
    ThreePoints,
}

/// `midpointOperands`.
pub(crate) fn midpoint_operands(targets: &[String], facts: &SketchFacts) -> Option<Midpoint> {
    if targets.len() == 2 {
        let a = facts.side(&targets[0]);
        let b = facts.side(&targets[1]);
        if a == Side::Line && b == Side::Point {
            return Some(Midpoint::LinePoint { line: 0, point: 1 });
        }
        if a == Side::Point && b == Side::Line {
            return Some(Midpoint::LinePoint { line: 1, point: 0 });
        }
        return None;
    }
    if targets.len() == 3
        && targets
            .iter()
            .all(|target| facts.side(target) == Side::Point)
    {
        return Some(Midpoint::ThreePoints);
    }
    None
}

/// `midpointShapeReason`.
pub(crate) fn midpoint_shape_reason(targets: &[String]) -> String {
    let list = Value::from(targets.to_vec());
    format!(
        "midpoint needs a line and a point, or three points; got {}",
        js_json(&list)
    )
}

fn entity_name(facts: &SketchFacts, id: &str) -> String {
    entity_display_name(&facts.sketch_value(), id).unwrap_or_else(|| "that entity".to_string())
}

/// `groupProblem`.
fn group_problem(facts: &SketchFacts, targets: &[String], has_value: bool) -> Option<String> {
    if targets.is_empty() {
        return Some("group needs at least one target".to_string());
    }
    if has_value {
        return Some(
            "group takes no value; delete the Group constraint to edit the entities freely"
                .to_string(),
        );
    }
    let feature = facts.feature;
    let feature_id = facts.feature_id.as_str();
    let projected: BTreeSet<String> = constraint_rows(feature)
        .filter(|c| c.get("kind").and_then(Value::as_str) == Some("projection"))
        .filter_map(|c| c.get("target").and_then(Value::as_str))
        .map(|target| target.strip_prefix('$').unwrap_or(target).to_string())
        .collect();
    let projected_members: BTreeSet<String> = constraint_rows(feature)
        .filter(|c| c.get("kind").and_then(Value::as_str) == Some("projection"))
        .filter_map(|c| c.get("members").and_then(Value::as_object))
        .flat_map(|members| {
            members
                .values()
                .filter_map(Value::as_str)
                .map(str::to_string)
        })
        .collect();
    // The last row of an id is the one a TypeScript `Map` kept.
    let mut info: BTreeMap<&str, (&Map<String, Value>, Option<usize>)> = BTreeMap::new();
    for row in entity_rows(feature) {
        if let Some(id) = row.get("id").and_then(Value::as_str) {
            let n_params = feature
                .get("initial")
                .and_then(|initial| initial.get(id))
                .and_then(Value::as_array)
                .map(Vec::len);
            info.insert(id, (row, n_params));
        }
    }
    let mut whole: Vec<String> = Vec::new();
    let mut points: Vec<(String, Vec<String>)> = Vec::new();
    for target in targets {
        if target == "@builtin_origin" {
            return Some("group holds entities and points; the origin is not one".to_string());
        }
        if target.starts_with("dock:") || target.starts_with("isect:") {
            continue;
        }
        let (id, point): (Option<String>, Option<String>) = if target.starts_with("vertex:") {
            let parts: Vec<&str> = target.split(':').collect();
            let (sketch, eid, key) = (parts.get(1), parts.get(2), parts.get(3));
            match (eid, key) {
                (Some(eid), Some(key))
                    if sketch == Some(&feature_id) && !eid.is_empty() && !key.is_empty() =>
                {
                    (Some((*eid).to_string()), Some((*key).to_string()))
                }
                _ => continue,
            }
        } else if target.starts_with("entity:") {
            let parts: Vec<&str> = target.split(':').collect();
            match parts.get(2) {
                Some(eid) if parts.get(1) == Some(&feature_id) && !eid.is_empty() => {
                    (Some((*eid).to_string()), None)
                }
                _ => (None, None),
            }
        } else {
            match resolve_vertex_ref(&facts.ids, &Value::from(target.as_str())) {
                Some(resolved) => (Some(resolved.entity), resolved.point),
                None => (None, None),
            }
        };
        let Some(id) = id else {
            continue;
        };
        if projected_members.contains(&id) {
            return Some(format!(
                "group cannot include {}; delete its projection first",
                entity_name(facts, &id)
            ));
        }
        if !facts.ids.contains(&id) {
            continue;
        }
        if projected.contains(&id) {
            return Some(format!(
                "group cannot include {}; delete its projection first",
                entity_name(facts, &id)
            ));
        }
        match point {
            Some(point) => {
                let row = info.get(id.as_str());
                let keys = row.and_then(|(row, n_params)| {
                    entity_point_keys(
                        row.get("kind").and_then(Value::as_str)?,
                        *n_params,
                        row.get("handles").and_then(Value::as_str),
                    )
                });
                if row.is_some() && keys.as_ref().is_some_and(|keys| !keys.contains(&point)) {
                    return Some(format!(
                        "group cannot hold the {point} point of {}; it has no such point",
                        entity_name(facts, &id)
                    ));
                }
                let is_point_kind = row.is_some_and(|(row, _)| {
                    row.get("kind").and_then(Value::as_str) == Some("point")
                });
                if is_point_kind && point == "xy" {
                    if !whole.contains(&id) {
                        whole.push(id);
                    }
                    continue;
                }
                match points.iter_mut().find(|(held, _)| *held == id) {
                    Some((_, list)) => list.push(point),
                    None => points.push((id, vec![point])),
                }
            }
            None => {
                if !whole.contains(&id) {
                    whole.push(id);
                }
            }
        }
    }
    for id in &whole {
        if points.iter().any(|(held, _)| held == id) {
            return Some(format!(
                "group names {} both whole and by point; drop the duplicate",
                entity_name(facts, id)
            ));
        }
    }
    let point_count: usize = points.iter().map(|(_, list)| list.len()).sum();
    if whole.is_empty() && point_count == 1 {
        return Some("group needs at least two points, or one whole entity".to_string());
    }
    None
}

/// `ConstraintOperandRole`: the field a pick is stored in.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Role {
    Target,
    Pair,
}

fn pick_role(count: usize) -> Role {
    if count == 1 {
        Role::Target
    } else {
        Role::Pair
    }
}

/// `wholeEntityOperands`: the kind of every target naming a whole entity.
fn whole_entity_operands(facts: &SketchFacts, targets: &[String]) -> Vec<(Role, String)> {
    let mut operands = Vec::new();
    for target in targets {
        if target == "@builtin_origin"
            || target.starts_with("vertex:")
            || target.starts_with("dock:")
            || target.starts_with("isect:")
        {
            continue;
        }
        let entity = if target.starts_with('$') {
            resolve_vertex_ref(&facts.ids, &Value::from(target.as_str()))
                .filter(|resolved| resolved.point.is_none())
                .map(|resolved| resolved.entity)
        } else {
            let parts: Vec<&str> = target.split(':').collect();
            (parts[0] == "entity" && parts.get(1) == Some(&facts.feature_id.as_str()))
                .then(|| parts.get(2).map(|id| (*id).to_string()))
                .flatten()
        };
        if let Some(kind) = entity.as_deref().and_then(|id| facts.kind_of(id)) {
            operands.push((pick_role(targets.len()), kind.to_string()));
        }
    }
    operands
}

const TANGENT_KIND_PAIRS: [(&str, &str); 15] = [
    ("line", "circle"),
    ("line", "arc"),
    ("line", "ellipse"),
    ("line", "spline"),
    ("line", "fit_spline"),
    ("circle", "arc"),
    ("circle", "circle"),
    ("arc", "arc"),
    ("circle", "spline"),
    ("circle", "fit_spline"),
    ("arc", "spline"),
    ("arc", "fit_spline"),
    ("spline", "spline"),
    ("spline", "fit_spline"),
    ("fit_spline", "fit_spline"),
];

/// Unique entries in first-seen order, joined with ` and `.
fn unique_and(kinds: &[String]) -> String {
    let mut seen: Vec<&str> = Vec::new();
    for kind in kinds {
        if !seen.contains(&kind.as_str()) {
            seen.push(kind);
        }
    }
    seen.join(" and ")
}

/// `tangentKindProblem`.
fn tangent_kind_problem(kinds: &[String]) -> Option<String> {
    if kinds.len() != 2 {
        return None;
    }
    let (a, b) = (kinds[0].as_str(), kinds[1].as_str());
    let admitted = TANGENT_KIND_PAIRS
        .iter()
        .any(|(x, y)| (*x == a && *y == b) || (*x == b && *y == a));
    (!admitted).then(|| format!("tangent does not apply to {}", unique_and(kinds)))
}

/// `constraintEntityKindProblem`.
fn constraint_entity_kind_problem(kind: &str, operands: &[(Role, String)]) -> Option<String> {
    if kind == "tangent" {
        let kinds: Vec<String> = operands.iter().map(|(_, kind)| kind.clone()).collect();
        return tangent_kind_problem(&kinds);
    }
    let groups = entity_kind_groups(kind)?;
    if operands.is_empty() {
        return None;
    }
    let verdict = |judged: Vec<&String>, against: &[&[&str]]| -> Option<String> {
        if judged.is_empty() {
            return None;
        }
        if against
            .iter()
            .any(|group| judged.iter().all(|kind| group.contains(&kind.as_str())))
        {
            return None;
        }
        let kinds: Vec<String> = judged.into_iter().cloned().collect();
        Some(format!("{kind} does not apply to {}", unique_and(&kinds)))
    };
    if kind == "horizontal" || kind == "vertical" {
        let target: Vec<&String> = operands
            .iter()
            .filter(|(role, _)| *role == Role::Target)
            .map(|(_, kind)| kind)
            .collect();
        if let Some(problem) = verdict(target, groups) {
            return Some(problem);
        }
        let pair: Vec<&String> = operands
            .iter()
            .filter(|(role, _)| *role != Role::Target)
            .map(|(_, kind)| kind)
            .collect();
        return verdict(pair, &[&["point"]]);
    }
    verdict(operands.iter().map(|(_, kind)| kind).collect(), groups)
}

/// The tangent pick's own kinds (`constraintShapeProblem`'s tangent block):
/// None when an operand is unresolved or names an entity of no kind.
fn tangent_pick_kinds(facts: &SketchFacts, targets: &[String]) -> Option<Vec<String>> {
    let mut kinds = Vec::new();
    for target in targets {
        if target == "@builtin_origin" || target.starts_with("vertex:") {
            kinds.push("point".to_string());
            continue;
        }
        if target.starts_with("dock:") || target.starts_with("isect:") {
            return None;
        }
        if target.starts_with('$') {
            let resolved = resolve_vertex_ref(&facts.ids, &Value::from(target.as_str()))?;
            kinds.push(if resolved.point.is_some() {
                "point".to_string()
            } else {
                facts.kind_of(&resolved.entity).unwrap_or("").to_string()
            });
            continue;
        }
        let parts: Vec<&str> = target.split(':').collect();
        if parts[0] == "entity" && parts.get(1) == Some(&facts.feature_id.as_str()) {
            if let Some(id) = parts.get(2) {
                kinds.push(facts.kind_of(id).unwrap_or("").to_string());
                continue;
            }
        }
        return None;
    }
    (!kinds.iter().any(String::is_empty)).then_some(kinds)
}

/// `colinearShapeProblem` for two present operands.
fn colinear_shape_problem(facts: &SketchFacts, a: &str, b: &str) -> Option<String> {
    let (side_a, side_b) = (facts.side(a), facts.side(b));
    if side_a == Side::Unresolved || side_b == Side::Unresolved {
        return None;
    }
    if [side_a, side_b]
        .iter()
        .any(|side| matches!(side, Side::Curve | Side::Rim))
        || (side_a == Side::Point && side_b == Side::Point)
    {
        return Some(COLINEAR_SHAPE_REASON.to_string());
    }
    None
}

const LINE_DISTANCE_SHAPE_REASON: &str =
    "line distance needs a whole line; use a point distance instead";

const CURVE_DISTANCE_REASON: &str =
    "a distance cannot be measured to a whole ellipse or spline; use one of its points";
const AXIS_DISTANCE_REASON: &str =
    "a horizontal or vertical distance needs two points; use the center of a circle or arc";

/// `distanceShapeProblem`: which operands a pair distance can measure. An
/// operand this sketch does not hold is the stale-ref path's concern.
fn distance_shape_problem(
    facts: &SketchFacts,
    kind: &str,
    targets: &[String],
) -> Option<&'static str> {
    let axis = matches!(kind, "point_distance_x" | "point_distance_y");
    if !axis && !matches!(kind, "point_distance" | "line_distance") {
        return None;
    }
    let sides = [facts.side(targets.first()?), facts.side(targets.get(1)?)];
    if sides.contains(&Side::Unresolved) {
        return None;
    }
    if kind == "line_distance" && !sides.contains(&Side::Line) {
        return Some(LINE_DISTANCE_SHAPE_REASON);
    }
    if sides.contains(&Side::Curve) {
        return Some(CURVE_DISTANCE_REASON);
    }
    (axis && sides.contains(&Side::Rim)).then_some(AXIS_DISTANCE_REASON)
}

/// `operandSubject`: one operand as a sentence subject, never the raw ref.
fn operand_subject(target: &str, facts: &SketchFacts) -> String {
    if target == "@builtin_origin" {
        return "the origin".to_string();
    }
    let sketch = facts.sketch_value();
    let entity = |id: &str| {
        entity_display_name(&sketch, id).unwrap_or_else(|| "a picked operand".to_string())
    };
    if target.starts_with('$') {
        return match resolve_vertex_ref(&facts.ids, &Value::from(target)) {
            None => "a stale operand".to_string(),
            Some(resolved) => match resolved.point {
                None => entity(&resolved.entity),
                Some(point) => format!("{} {point}", entity(&resolved.entity)),
            },
        };
    }
    let parts: Vec<&str> = target.split(':').collect();
    match parts[0] {
        "entity" => entity(parts.get(2).copied().unwrap_or("")),
        "vertex" => {
            let name = entity(parts.get(2).copied().unwrap_or(""));
            match parts.get(3) {
                None => name,
                Some(point) => format!("{name} {point}"),
            }
        }
        _ => "a picked operand".to_string(),
    }
}

/// `constraintShapeProblem`: the pick's own shape and applicability.
pub(crate) fn constraint_shape_problem(
    facts: &SketchFacts,
    kind: &str,
    targets: &[String],
    value: Option<&ConstraintValue>,
    features: &[Value],
    brep: &[String],
) -> Option<String> {
    let numeric = value.and_then(ConstraintValue::evaluated);
    if let Some(zero) = point_distance_zero_message(facts, kind, targets, numeric) {
        return Some(zero);
    }
    if let Some(size) = numeric.and_then(|value| dimension_size_message(kind, value)) {
        return Some(size);
    }
    if let Some(value) = numeric {
        if kind == "length" && value < 0.0 {
            return Some("length must be greater than 0".to_string());
        }
    }
    if let Some(at) = targets
        .iter()
        .position(|target| foreign_constraint_target(target, &facts.feature_id))
    {
        let sketch = facts.sketch_value();
        return Some(format!(
            "the {} target must be in {}; project {} first (add_projected_entity)",
            position_word(at),
            feature_display_name(Some(&sketch), features),
            operand_subject(&targets[at], facts)
        ));
    }
    for target in targets {
        if is_legacy_query_wrapper(target) {
            continue;
        }
        if let Some(problem) = constraint_operand_ref_problem(kind, target, brep) {
            return Some(problem);
        }
    }
    if kind == "midpoint" {
        if midpoint_operands(targets, facts).is_some() {
            return None;
        }
        let unmaterialized = targets
            .iter()
            .any(|target| facts.side(target) == Side::Unresolved);
        return if unmaterialized && targets.len() <= 3 {
            None
        } else {
            Some(midpoint_shape_reason(targets))
        };
    }
    if kind == "horizontal" || kind == "vertical" {
        if targets.is_empty() {
            return Some(format!("{kind} needs a target"));
        }
        if targets.len() > 2 {
            return Some(format!(
                "{kind} needs one line or two points, got {}",
                js_json(&Value::from(targets.to_vec()))
            ));
        }
    }
    if kind == "colinear" {
        if targets.len() != 2 {
            return Some(COLINEAR_SHAPE_REASON.to_string());
        }
        return colinear_shape_problem(facts, &targets[0], &targets[1]);
    }
    if kind == "group" {
        return group_problem(facts, targets, value.is_some());
    }
    if let Some(problem) = constraint_operand_problem(kind, targets.len()) {
        return Some(problem);
    }
    if let Some(problem) = distance_shape_problem(facts, kind, targets) {
        return Some(problem.to_string());
    }
    if kind == "tangent" {
        if let Some(kinds) = tangent_pick_kinds(facts, targets) {
            if let Some(problem) = tangent_kind_problem(&kinds) {
                return Some(problem);
            }
        }
    }
    constraint_entity_kind_problem(kind, &whole_entity_operands(facts, targets))
}

// ─── duplicates ───

const SYMMETRIC_CONSTRAINT_KINDS: [&str; 11] = [
    "coincident",
    "concentric",
    "equal_length",
    "parallel",
    "normal",
    "tangent",
    "colinear",
    "horizontal",
    "vertical",
    "point_distance",
    "radius_difference",
];

/// `storedRef`: a stored operand in the `$`/`@` wire spelling.
fn stored_ref(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => Some(text.clone()),
        Value::Object(map) => {
            let entity = map.get("entity")?.as_str()?;
            let point = map.get("point").and_then(Value::as_str).unwrap_or("");
            Some(format!("${entity}{point}"))
        }
        _ => None,
    }
}

/// `storedOperands`: the refs a stored row holds, in the order written.
fn stored_operands(c: &Map<String, Value>) -> Vec<String> {
    let refs = |keys: &[&str]| -> Vec<String> {
        keys.iter()
            .filter_map(|key| c.get(*key))
            .filter_map(stored_ref)
            .collect()
    };
    if let Some(target) = c.get("target") {
        return stored_ref(target).into_iter().collect();
    }
    if c.contains_key("a") || c.contains_key("b") {
        return refs(&["a", "b"]);
    }
    if c.contains_key("line") {
        return refs(&["line", "point"]);
    }
    if c.contains_key("point_a") || c.contains_key("point_b") {
        return refs(&["point_a", "point_b", "point"]);
    }
    if let Some(Value::Array(list)) = c.get("refs") {
        return list.iter().filter_map(stored_ref).collect();
    }
    Vec::new()
}

/// `storedTarget`: a pick in the stored wire form.
fn stored_target(target: &str, feature_id: &str) -> String {
    if target.starts_with('$') || target.starts_with('@') {
        return target.to_string();
    }
    let parts: Vec<&str> = target.split(':').collect();
    if parts[0] == "vertex" && parts.get(1) == Some(&feature_id) {
        if let (Some(eid), Some(key)) = (parts.get(2), parts.get(3)) {
            return format!("${eid}{key}");
        }
    }
    if parts[0] == "entity" && parts.get(1) == Some(&feature_id) {
        if let Some(eid) = parts.get(2) {
            return format!("${eid}");
        }
    }
    if target.starts_with("dock:") || target.starts_with("isect:") {
        target.to_string()
    } else {
        format!("${target}")
    }
}

/// `storedSign`: any negative is -1, an absent or non-number sign is absent.
fn stored_sign(sign: Option<&Value>) -> Option<i8> {
    let sign = sign?.as_f64()?;
    Some(if sign < 0.0 { -1 } else { 1 })
}

/// JavaScript's default `sort` order: UTF-16 code units.
fn js_sort(list: &mut [String]) {
    list.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
}

/// `duplicateConstraintOf`: the stored row this pick would copy exactly.
fn duplicate_constraint_of<'a>(
    facts: &'a SketchFacts,
    kind: &str,
    targets: &[String],
    value: Option<&ConstraintValue>,
    sign: Option<f64>,
    supplement: Option<bool>,
    wanted_driven: bool,
) -> Option<&'a Map<String, Value>> {
    if targets.is_empty() {
        return None;
    }
    let wanted: Vec<String> = targets
        .iter()
        .map(|target| stored_target(target, &facts.feature_id))
        .collect();
    let unordered = SYMMETRIC_CONSTRAINT_KINDS.contains(&kind) || kind == "group";
    let mut wanted_key = wanted.clone();
    if unordered {
        js_sort(&mut wanted_key);
    }
    let wanted_sign = sign
        .filter(|sign| sign.is_finite())
        .map(|sign| if sign < 0.0 { -1 } else { 1 });
    for c in constraint_rows(facts.feature) {
        if c.get("kind").and_then(Value::as_str) != Some(kind) {
            continue;
        }
        // A driven row is not sent to the solver, so a driving row over it
        // adds the constraint rather than duplicating it.
        if !wanted_driven && c.get("driven") == Some(&Value::Bool(true)) {
            continue;
        }
        let held_value = c.get("value");
        if value.is_some() || held_value.is_some() {
            let same = match (held_value, value) {
                (Some(held), Some(wanted)) => match supplement {
                    Some(flag) => angle_value_matches(
                        held,
                        c.get("supplement") == Some(&Value::Bool(true)),
                        wanted,
                        flag,
                    ),
                    None => stored_value_matches(held, wanted),
                },
                _ => false,
            };
            if !same {
                continue;
            }
        }
        if stored_sign(c.get("sign")) != wanted_sign {
            continue;
        }
        let mut held = stored_operands(c);
        if held.len() != wanted.len() {
            continue;
        }
        if unordered {
            js_sort(&mut held);
        }
        if held == wanted_key {
            return Some(c);
        }
    }
    None
}

/// Whether a stored value is the same authored dimension. A number compares on
/// the document grid; an expression compares as the text the row stores, so an
/// identical string is the exact copy and a different one is a new row.
fn stored_value_matches(held: &Value, wanted: &ConstraintValue) -> bool {
    match wanted {
        ConstraintValue::Number(number) if number.is_finite() => {
            held.as_f64() == Some(round_stored(*number))
        }
        ConstraintValue::Expr(text) => held.as_str() == Some(text.trim()),
        ConstraintValue::Number(_) => false,
    }
}

/// Whether two angle rows pin the same theta. The value is what each label
/// shows and the flag names its wedge, so 45 flagged and 135 unflagged are the
/// same constraint while 45 flagged and 45 unflagged conflict. An expression
/// cannot be compared numerically: the same text in the same wedge only.
fn angle_value_matches(
    held: &Value,
    held_supplement: bool,
    wanted: &ConstraintValue,
    wanted_supplement: bool,
) -> bool {
    let theta = |value: f64, flagged: bool| {
        if flagged {
            round_stored(180.0 - value)
        } else {
            value
        }
    };
    match wanted {
        ConstraintValue::Number(number) if number.is_finite() => {
            held.as_f64().is_some_and(|held| {
                theta(held, held_supplement) == theta(round_stored(*number), wanted_supplement)
            })
        }
        ConstraintValue::Expr(_) => {
            held_supplement == wanted_supplement && stored_value_matches(held, wanted)
        }
        ConstraintValue::Number(_) => false,
    }
}

/// `duplicateConstraintProblem`. `supplement` is a new angle row's authored
/// wedge, so its value compares as theta; None for every other kind.
pub(crate) fn duplicate_constraint_problem(
    facts: &SketchFacts,
    kind: &str,
    targets: &[String],
    value: Option<&ConstraintValue>,
    sign: Option<f64>,
    supplement: Option<bool>,
    wanted_driven: bool,
) -> Option<String> {
    let duplicate =
        duplicate_constraint_of(facts, kind, targets, value, sign, supplement, wanted_driven)?;
    let id = duplicate.get("id").and_then(Value::as_str).unwrap_or("");
    let name = constraint_display_name(&facts.sketch_value(), id)
        .unwrap_or_else(|| "the same constraint".to_string());
    let subjects: Vec<String> = targets
        .iter()
        .map(|target| operand_subject(target, facts))
        .collect();
    Some(format!(
        "{} on {} is already {name}; a duplicate adds nothing",
        kind.replace('_', " "),
        subjects.join(", ")
    ))
}
