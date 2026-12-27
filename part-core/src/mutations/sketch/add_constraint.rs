//! `add_constraint` and `add_entity_with_constraint`.
//!
//! The reducer judges a pick with the shape rules in `constraint_problems.rs`,
//! materializes the inferred points a `dock:`/`isect:` handle names, projects a
//! cross-sketch operand into this sketch, and then appends the row. A refused
//! pick is not an error: it reports an outcome (`added`, `duplicate`,
//! `refused`) the editor's authoring probe and the piece rewrites read, plus
//! the warnings the TypeScript applier printed, which the host prints in its
//! dev console. Only a capability refusal (a `driven` or `hold` flag on a kind
//! that cannot carry it) and a malformed selection id are errors.
//!
//! Two TypeScript behaviours are kept on purpose: an inferred point is
//! materialized before the shape rules run, so a pick refused afterwards still
//! leaves that point behind; and a cross-sketch projection is only written once
//! the constraint itself is accepted.

use serde_json::{json, Map, Value};

use doc_core::refusal::Refusal;

use crate::doc::sketch_data::LinearAxis;
use crate::load::tables::{
    is_dimension_constraint_kind, is_drivable_constraint_kind, is_holdable_constraint_kind,
    is_point_like_entity_kind, resolve_vertex_ref,
};
use crate::mutations::names::{name_problem, NameOwner};
use crate::mutations::{features_of, round_stored, ConstraintValue, IdMint};

use super::angle::placed_angle_wedge;
use super::constraint_duplicates::duplicate_constraint_problem;
use super::constraint_problems::{
    constraint_shape_problem, midpoint_operands, midpoint_shape_reason,
    point_distance_zero_message, Midpoint, SketchFacts,
};
use super::copy_math::js_hypot;
use super::ids::{fresh_entity_ids, mint_entity_id, unique_constraint_id};
use super::inferred_points::{constraint_list, entity_list, js_param, resolve_inferred_targets};
use super::registry::{constraint_def, Arity};
use super::{find_sketch, find_sketch_mut, materialize};

/// What `add_constraint` did (`AddConstraintOutcome`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Outcome {
    Added,
    Duplicate,
    Refused,
}

impl Outcome {
    pub(crate) fn word(self) -> &'static str {
        match self {
            Self::Added => "added",
            Self::Duplicate => "duplicate",
            Self::Refused => "refused",
        }
    }
}

/// The dev-console lines a reducer would have printed, as `{message, detail}`.
pub(crate) type Warnings = Vec<Value>;

pub(super) fn warn(warnings: &mut Warnings, message: impl Into<String>, detail: Value) {
    warnings.push(json!({ "message": message.into(), "detail": detail }));
}

/// The host facts a pick reads besides the document.
pub(crate) struct AddEnv<'a, 'm> {
    /// The `?` targets the host query parser classifies as a B-rep edge or
    /// vertex (`classifyBrepOperand`).
    pub brep_operands: &'a [String],
    pub mint: &'a mut IdMint<'m>,
    pub warnings: &'a mut Warnings,
}

/// One `add_constraint` payload, numbers as the TypeScript applier saw them
/// (a non-finite value is kept: it changes which rules refuse), or the
/// expression text as typed.
pub(crate) struct ConstraintAdd<'a> {
    pub kind: &'a str,
    pub targets: Vec<String>,
    pub value: Option<ConstraintValue>,
    pub pos: Option<[f64; 2]>,
    pub sign: Option<f64>,
    /// A diameter's linear drawing style; any other kind refuses it.
    pub linear_axis: Option<LinearAxis>,
    pub id: Option<&'a str>,
    pub driven: bool,
    pub hold: bool,
    /// An optional expression name; dimension kinds only.
    pub name: Option<&'a str>,
}

impl<'a> ConstraintAdd<'a> {
    /// A bare valueless pick, as the internal callers author it.
    pub(crate) fn plain(kind: &'a str, targets: Vec<String>) -> Self {
        Self {
            kind,
            targets,
            value: None,
            pos: None,
            sign: None,
            linear_axis: None,
            id: None,
            driven: false,
            hold: false,
            name: None,
        }
    }
}

// ─── target spelling ───

/// `parseTarget`: a pick in the stored wire form for `host`. A malformed
/// selection id is an error, as `parseSelectionId` threw.
pub(crate) fn parse_target(target: &str, host: &str) -> Result<String, Refusal> {
    if let Some(rest) = target.strip_prefix("entity:") {
        let Some(colon) = rest.find(':') else {
            return Err(Refusal::refused(format!(
                "Malformed entity selection ID: {target}"
            )));
        };
        return selection_query(&rest[..colon], Some(&rest[colon + 1..]), None, host);
    }
    if target.starts_with("vertex:") {
        let parts: Vec<&str> = target.split(':').collect();
        return selection_query(parts[1], parts.get(2).copied(), parts.get(3).copied(), host);
    }
    for prefix in ["face:", "edge:"] {
        if let Some(rest) = target.strip_prefix(prefix) {
            return match rest.find(':') {
                Some(colon) => Ok(rest[colon + 1..].to_string()),
                None => Err(Refusal::refused(format!(
                    "Malformed {} selection ID: {target}",
                    prefix.trim_end_matches(':')
                ))),
            };
        }
    }
    if target.starts_with('@') || target.starts_with('$') {
        return Ok(target.to_string());
    }
    Ok(format!("${target}"))
}

/// `emitWire(selectionToQuery(...))` for an entity or vertex selection.
fn selection_query(
    feature: &str,
    eid: Option<&str>,
    sub: Option<&str>,
    host: &str,
) -> Result<String, Refusal> {
    if feature == host {
        // JavaScript concatenates a missing eid as `undefined`.
        return Ok(format!(
            "${}{}",
            eid.unwrap_or("undefined"),
            sub.unwrap_or("")
        ));
    }
    if feature.is_empty() {
        return Err(Refusal::refused(
            "emitWire: absolute query without a featureId cannot be framed (the bare \"@\" form is unparseable)",
        ));
    }
    match (
        eid.filter(|eid| !eid.is_empty()),
        sub.filter(|sub| !sub.is_empty()),
    ) {
        (Some(eid), Some(sub)) => Ok(format!("@{feature}/{eid}/{sub}")),
        (Some(eid), None) => Ok(format!("@{feature}/{eid}")),
        (None, _) => Ok(format!("@{feature}")),
    }
}

// ─── cross-sketch operands ───

struct ForeignOperand<'t> {
    sketch_id: &'t str,
    entity_id: &'t str,
    vertex_key: Option<&'t str>,
}

/// `_parseForeignOperand`.
fn parse_foreign_operand<'t>(target: &'t str, feature_id: &str) -> Option<ForeignOperand<'t>> {
    let parts: Vec<&str> = target.split(':').collect();
    if parts[0] != "entity" && parts[0] != "vertex" {
        return None;
    }
    let sketch_id = parts.get(1).copied().filter(|id| !id.is_empty())?;
    let entity_id = parts.get(2).copied().filter(|id| !id.is_empty())?;
    if sketch_id == feature_id {
        return None;
    }
    if parts[0] == "entity" {
        return Some(ForeignOperand {
            sketch_id,
            entity_id,
            vertex_key: None,
        });
    }
    let vertex_key = parts.get(3).copied().filter(|key| !key.is_empty())?;
    Some(ForeignOperand {
        sketch_id,
        entity_id,
        vertex_key: Some(vertex_key),
    })
}

/// The rewritten targets plus the projections to write once the constraint
/// passes (`ForeignProjectionPlan`).
struct ForeignPlan {
    targets: Vec<String>,
    created: Vec<(String, Value, String)>,
}

fn feature_index(features: &[Value], id: &str) -> Option<usize> {
    features
        .iter()
        .position(|row| row.get("id").and_then(Value::as_str) == Some(id))
}

/// `_planForeignTargets`. None drops the whole pick (a forward reference or a
/// ref that does not resolve).
fn plan_foreign_targets(
    doc: &Value,
    feature_id: &str,
    targets: &[String],
    env: &mut AddEnv,
) -> Option<ForeignPlan> {
    let parsed: Vec<Option<ForeignOperand>> = targets
        .iter()
        .map(|target| parse_foreign_operand(target, feature_id))
        .collect();
    if parsed.iter().all(Option::is_none) {
        return Some(ForeignPlan {
            targets: targets.to_vec(),
            created: Vec::new(),
        });
    }
    let feature = find_sketch(doc, feature_id)?;
    let features = features_of(doc).map_or(&[][..], Vec::as_slice);
    let active_at = feature_index(features, feature_id);
    let entities = entity_list(feature);
    let constraints = constraint_list(feature);
    // One entity per source, in first-pick order.
    let mut by_source: Vec<(String, String)> = Vec::new();
    let mut planned: Vec<(usize, String, Value, String)> = Vec::new();
    for (index, op) in parsed.iter().enumerate() {
        let Some(op) = op else {
            continue;
        };
        let source_at = feature_index(features, op.sketch_id);
        let source_def = find_sketch(doc, op.sketch_id).and_then(|sketch| {
            entity_list(sketch)
                .iter()
                .filter_map(Value::as_object)
                .find(|row| row.get("id").and_then(Value::as_str) == Some(op.entity_id))
        });
        let (Some(source_at), Some(source_def)) = (source_at, source_def) else {
            warn(
                env.warnings,
                "applyAddConstraint: snapped element does not resolve in its sketch",
                json!({ "featureId": feature_id, "sketchId": op.sketch_id, "entityId": op.entity_id }),
            );
            return None;
        };
        if active_at.is_some_and(|active| source_at > active) {
            warn(
                env.warnings,
                "applyAddConstraint: ignoring a snap to a later sketch (forward reference)",
                json!({ "featureId": feature_id, "sketchId": op.sketch_id }),
            );
            return None;
        }
        let source = match op.vertex_key {
            Some(key) => format!("@{}/{}/{key}", op.sketch_id, op.entity_id),
            None => format!("@{}/{}", op.sketch_id, op.entity_id),
        };
        let eid = match by_source.iter().find(|(held, _)| *held == source) {
            Some((_, eid)) => eid.clone(),
            None => {
                let recorded = constraints.iter().filter_map(Value::as_object).find(|c| {
                    c.get("kind").and_then(Value::as_str) == Some("projection")
                        && c.get("source").and_then(Value::as_str) == Some(source.as_str())
                });
                let recorded_id = recorded
                    .and_then(|c| c.get("target"))
                    .and_then(Value::as_str)
                    .map(|target| target.strip_prefix('$').unwrap_or(target).to_string());
                let eid = match recorded_id {
                    Some(id)
                        if entities.iter().any(|row| {
                            row.get("id").and_then(Value::as_str) == Some(id.as_str())
                        }) =>
                    {
                        id
                    }
                    _ => fresh_entity_ids(entities, 1, env.mint).remove(0),
                };
                by_source.push((source.clone(), eid.clone()));
                eid
            }
        };
        let (kind, reference) = match op.vertex_key {
            Some(_) => (
                Value::from("point"),
                format!("vertex:{feature_id}:{eid}:xy"),
            ),
            None => (
                source_def.get("kind").cloned().unwrap_or(Value::Null),
                format!("entity:{feature_id}:{eid}"),
            ),
        };
        planned.push((index, source, kind, reference));
    }
    let mut out = targets.to_vec();
    for (index, _, _, reference) in &planned {
        out[*index] = reference.clone();
    }
    let created = by_source
        .into_iter()
        .filter(|(_, eid)| {
            !entities
                .iter()
                .any(|row| row.get("id").and_then(Value::as_str) == Some(eid.as_str()))
        })
        .map(|(source, eid)| {
            // `?.kind ?? 'point'`: a source row with no kind projects a point.
            let kind = planned
                .iter()
                .find(|(_, held, _, _)| *held == source)
                .map(|(_, _, kind, _)| kind.clone())
                .filter(|kind| !kind.is_null())
                .unwrap_or_else(|| Value::from("point"));
            (eid, kind, source)
        })
        .collect();
    Some(ForeignPlan {
        targets: out,
        created,
    })
}

/// `_materializeForeignProjections`: the held entity and its `projection` row.
fn materialize_foreign(doc: &mut Value, feature_id: &str, plan: &ForeignPlan, mint: &mut IdMint) {
    if plan.created.is_empty() {
        return;
    }
    let Some(feature) = find_sketch_mut(doc, feature_id) else {
        return;
    };
    materialize(feature, &["entities", "constraints"]);
    for (eid, kind, source) in &plan.created {
        if let Some(entities) = feature.get_mut("entities").and_then(Value::as_array_mut) {
            entities.push(json!({ "id": eid, "kind": kind }));
        }
        let cid = unique_constraint_id(constraint_list(feature), "projection", mint);
        if let Some(constraints) = feature.get_mut("constraints").and_then(Value::as_array_mut) {
            constraints.push(json!({
                "id": cid,
                "kind": "projection",
                "target": format!("${eid}"),
                "source": source,
            }));
        }
    }
}

// ─── the reducer ───

/// Which side of a `line_distance` one target names (`DistanceOperand`).
#[derive(PartialEq, Eq)]
enum Distance {
    Point,
    Line,
}

fn distance_operand(target: &str, facts: &SketchFacts) -> Option<Distance> {
    if target.starts_with("vertex:") || target == "@builtin_origin" {
        return Some(Distance::Point);
    }
    if target.starts_with("entity:") {
        let kind = target.split(':').nth(2).and_then(|id| facts.kind_of(id));
        return if kind == Some("line") {
            Some(Distance::Line)
        } else if is_point_like_entity_kind(kind) {
            Some(Distance::Point)
        } else {
            None
        };
    }
    let resolved = resolve_vertex_ref(&facts.ids, &Value::from(target))?;
    let kind = facts.kind_of(&resolved.entity);
    if resolved.point.is_some() || is_point_like_entity_kind(kind) {
        Some(Distance::Point)
    } else if kind == Some("line") {
        Some(Distance::Line)
    } else {
        None
    }
}

/// `canonicalLineDistanceTargets`: a point-first pick swaps to line-first.
fn canonical_line_distance_targets(
    kind: &str,
    targets: Vec<String>,
    facts: &SketchFacts,
) -> Vec<String> {
    if kind != "line_distance" || targets.len() < 2 {
        return targets;
    }
    if distance_operand(&targets[0], facts) != Some(Distance::Point)
        || distance_operand(&targets[1], facts) != Some(Distance::Line)
    {
        return targets;
    }
    let mut out = targets;
    out.swap(0, 1);
    out
}

/// The group member refs a `group` row stores in `refs`.
fn group_refs(
    targets: &[String],
    facts: &SketchFacts,
    feature_id: &str,
) -> Result<Vec<Value>, Refusal> {
    let mut refs: Vec<String> = Vec::new();
    for target in targets {
        let (eid, point): (Option<String>, Option<String>) =
            if target.starts_with("entity:") || target.starts_with("vertex:") {
                let parts: Vec<&str> = target.split(':').collect();
                let point = target
                    .starts_with("vertex:")
                    .then(|| parts.get(3).map(|key| (*key).to_string()))
                    .flatten();
                (parts.get(2).map(|id| (*id).to_string()), point)
            } else {
                match resolve_vertex_ref(&facts.ids, &Value::from(target.as_str())) {
                    Some(resolved) => (Some(resolved.entity), resolved.point),
                    None => (None, None),
                }
            };
        let reference = match eid {
            None => parse_target(target, feature_id)?,
            Some(eid) => {
                let whole_point =
                    point.as_deref() == Some("xy") && facts.kind_of(&eid) == Some("point");
                match point {
                    Some(point) if !whole_point => format!("${eid}{point}"),
                    _ => format!("${eid}"),
                }
            }
        };
        if !refs.contains(&reference) {
            refs.push(reference);
        }
    }
    Ok(refs.into_iter().map(Value::from).collect())
}

/// `applyAddConstraint`.
pub(crate) fn add_constraint(
    doc: &mut Value,
    feature_id: &str,
    add: ConstraintAdd,
    env: &mut AddEnv,
) -> Result<Outcome, Refusal> {
    let kind = add.kind;
    if find_sketch(doc, feature_id).is_none() {
        return Ok(Outcome::Refused);
    }
    if add.driven && !is_drivable_constraint_kind(kind) {
        return Err(Refusal::refused(format!(
            "add_constraint: {kind} cannot be driven; only dimension constraints can measure without constraining"
        )));
    }
    if add.hold && !is_holdable_constraint_kind(kind) {
        return Err(Refusal::refused(format!(
            "add_constraint: {kind} cannot be held; only valueless geometric constraints can hold a configuration"
        )));
    }
    if add.linear_axis.is_some() && kind != "diameter" {
        return Err(Refusal::refused(format!(
            "add_constraint: {kind} cannot take linear_axis; only a diameter can be drawn as a linear dimension"
        )));
    }
    let name = add.name.map(str::trim).filter(|name| !name.is_empty());
    if let Some(name) = name {
        if !is_dimension_constraint_kind(kind) {
            return Err(Refusal::refused(format!(
                "add_constraint: {kind} cannot be named; only dimension constraints can carry a name"
            )));
        }
        if let Some(problem) = name_problem(
            doc,
            NameOwner::Dimension {
                feature_id,
                constraint_id: "",
            },
            name,
        ) {
            return Err(Refusal::refused(problem));
        }
    }
    let zero = find_sketch(doc, feature_id).and_then(|feature| {
        let value = add.value.as_ref().and_then(ConstraintValue::evaluated);
        point_distance_zero_message(&SketchFacts::new(feature), kind, &add.targets, value)
    });
    if let Some(zero) = zero {
        warn(
            env.warnings,
            format!("applyAddConstraint: {zero}"),
            json!({ "featureId": feature_id, "kind": kind, "value": add.value }),
        );
        return Ok(Outcome::Refused);
    }
    let Some(targets) = resolve_inferred_targets(doc, feature_id, &add.targets, env)? else {
        warn(
            env.warnings,
            "applyAddConstraint: unresolvable inferred target, skipping",
            json!({ "featureId": feature_id, "kind": kind, "targets": add.targets }),
        );
        return Ok(Outcome::Refused);
    };
    let Some(plan) = plan_foreign_targets(doc, feature_id, &targets, env) else {
        warn(
            env.warnings,
            "applyAddConstraint: dropping a pick whose foreign operand does not resolve",
            json!({ "featureId": feature_id, "kind": kind, "targets": targets }),
        );
        return Ok(Outcome::Refused);
    };
    if kind == "group" && !plan.created.is_empty() {
        warn(
            env.warnings,
            "applyAddConstraint: a group cannot hold geometry projected from another sketch",
            json!({ "featureId": feature_id, "targets": targets }),
        );
        return Ok(Outcome::Refused);
    }
    let row = {
        let feature = find_sketch(doc, feature_id).expect("checked above");
        let facts = SketchFacts::new(feature);
        let features = features_of(doc).map_or(&[][..], Vec::as_slice);
        let targets = plan.targets.clone();
        let detail = json!({ "featureId": feature_id, "kind": kind, "targets": targets });
        // The linear drawing spans the circle's extremes; an arc may not reach
        // them, so only a whole circle takes it.
        if add.linear_axis.is_some() {
            let wire = targets
                .first()
                .and_then(|target| parse_target(target, feature_id).ok());
            let target_kind = wire
                .as_deref()
                .and_then(|target| target.strip_prefix('$'))
                .and_then(|id| facts.kind_of(id));
            if target_kind != Some("circle") {
                return Err(Refusal::refused(
                    "add_constraint: linear_axis needs a circle; an arc's diameter is drawn radially",
                ));
            }
        }
        if let Some(problem) = constraint_shape_problem(
            &facts,
            kind,
            &targets,
            add.value.as_ref(),
            features,
            env.brep_operands,
        ) {
            warn(
                env.warnings,
                format!("applyAddConstraint: {problem}"),
                detail,
            );
            return Ok(Outcome::Refused);
        }
        // A valued angle compares as theta, which needs the wedge placement
        // authors below; its duplicate check runs there instead.
        let angle_with_value = kind == "angle" && add.value.is_some();
        if let Some(problem) = (!angle_with_value)
            .then(|| {
                duplicate_constraint_problem(
                    &facts,
                    kind,
                    &targets,
                    add.value.as_ref(),
                    add.sign,
                    None,
                    add.driven,
                )
            })
            .flatten()
        {
            warn(
                env.warnings,
                format!("applyAddConstraint: {problem}"),
                detail,
            );
            return Ok(Outcome::Duplicate);
        }
        let targets = canonical_line_distance_targets(kind, targets, &facts);
        let constraints = constraint_list(feature);
        let taken = |id: &str| {
            constraints
                .iter()
                .any(|c| c.get("id").and_then(Value::as_str) == Some(id))
        };
        let cid = match add.id {
            Some(id) if !taken(id) => id.to_string(),
            _ => unique_constraint_id(constraints, kind, env.mint),
        };
        let mut c = Map::new();
        c.insert("id".to_string(), Value::from(cid));
        c.insert("kind".to_string(), Value::from(kind));
        let pt = |target: &str| parse_target(target, feature_id).map(Value::from);
        if kind == "midpoint" {
            match midpoint_operands(&targets, &facts) {
                Some(Midpoint::LinePoint { line, point }) => {
                    c.insert("line".to_string(), pt(&targets[line])?);
                    c.insert("point".to_string(), pt(&targets[point])?);
                }
                Some(Midpoint::ThreePoints) => {
                    c.insert("point_a".to_string(), pt(&targets[0])?);
                    c.insert("point_b".to_string(), pt(&targets[1])?);
                    c.insert("point".to_string(), pt(&targets[2])?);
                }
                None => {
                    warn(
                        env.warnings,
                        format!("applyAddConstraint: {}", midpoint_shape_reason(&targets)),
                        json!({ "featureId": feature_id, "targets": targets }),
                    );
                    return Ok(Outcome::Refused);
                }
            }
        } else if kind == "group" {
            c.insert(
                "refs".to_string(),
                Value::Array(group_refs(&targets, &facts, feature_id)?),
            );
        } else if kind == "horizontal" || kind == "vertical" {
            if targets.len() >= 2 {
                c.insert("a".to_string(), pt(&targets[0])?);
                c.insert("b".to_string(), pt(&targets[1])?);
            } else {
                c.insert("target".to_string(), pt(&targets[0])?);
            }
        } else if kind == "colinear"
            || constraint_def(kind).is_some_and(|def| def.operands == Arity::Pair)
        {
            c.insert("a".to_string(), pt(&targets[0])?);
            c.insert("b".to_string(), pt(&targets[1])?);
        } else if let Some(first) = targets.first() {
            c.insert("target".to_string(), pt(first)?);
        } else {
            warn(
                env.warnings,
                format!("applyAddConstraint: {kind} needs a target"),
                json!({ "featureId": feature_id, "kind": kind, "targets": targets }),
            );
            return Ok(Outcome::Refused);
        }
        // An angle stores the number (or text) its label shows, with
        // `supplement` naming a label in a supplement wedge so the solve reads
        // `180 - value`. Placement is where that wedge is authored.
        let mut stored_pos = add.pos;
        let mut supplement = false;
        let number = add
            .value
            .as_ref()
            .and_then(ConstraintValue::as_number)
            .filter(|value| value.is_finite());
        let is_expression = add
            .value
            .as_ref()
            .is_some_and(ConstraintValue::is_expression);
        if kind == "angle" && (number.is_some() || is_expression) {
            if let Some(placed) =
                placed_angle_wedge(c.get("a"), c.get("b"), number, feature, add.pos)
            {
                supplement = placed.supplement;
                if placed.pos.is_some() {
                    stored_pos = placed.pos;
                }
            }
        }
        if angle_with_value {
            if let Some(problem) = duplicate_constraint_problem(
                &facts,
                kind,
                &targets,
                add.value.as_ref(),
                add.sign,
                Some(supplement),
                add.driven,
            ) {
                warn(
                    env.warnings,
                    format!("applyAddConstraint: {problem}"),
                    json!({ "featureId": feature_id, "kind": kind, "targets": targets }),
                );
                return Ok(Outcome::Duplicate);
            }
        }
        if let Some(value) = add.value.as_ref().and_then(ConstraintValue::stored_json) {
            c.insert("value".to_string(), value);
        }
        if supplement {
            c.insert("supplement".to_string(), Value::Bool(true));
        }
        if let Some(pos) = stored_pos.filter(|pos| pos[0].is_finite() && pos[1].is_finite()) {
            c.insert(
                "pos".to_string(),
                json!([
                    crate::mutations::defs::num(round_stored(pos[0])),
                    crate::mutations::defs::num(round_stored(pos[1]))
                ]),
            );
        }
        if let Some(sign) = add.sign.filter(|sign| sign.is_finite()) {
            c.insert(
                "sign".to_string(),
                Value::from(if sign < 0.0 { -1 } else { 1 }),
            );
        }
        if let Some(axis) = add.linear_axis {
            c.insert(
                "linear_axis".to_string(),
                serde_json::to_value(axis).expect("a unit enum serializes"),
            );
        }
        if add.driven {
            c.insert("driven".to_string(), Value::Bool(true));
        }
        if add.hold {
            c.insert("hold".to_string(), Value::Bool(true));
        }
        if let Some(name) = name {
            c.insert("name".to_string(), Value::String(name.to_string()));
        }
        c
    };
    let feature = find_sketch_mut(doc, feature_id).expect("checked above");
    materialize(feature, &["constraints"]);
    if let Some(constraints) = feature.get_mut("constraints").and_then(Value::as_array_mut) {
        constraints.push(Value::Object(row));
    }
    materialize_foreign(doc, feature_id, &plan, env.mint);
    Ok(Outcome::Added)
}

/// `applyEntityDimension`: the size dimension `add_entity`'s `dimensions:
/// true` authors on a fresh line, circle or arc.
pub(crate) fn add_entity_dimension(
    doc: &mut Value,
    feature_id: &str,
    kind: &str,
    entity_id: &str,
    env: &mut AddEnv,
) -> Result<(), Refusal> {
    let Some(stored) = find_sketch(doc, feature_id)
        .and_then(|feature| feature.get("initial"))
        .and_then(|initial| initial.get(entity_id))
        .cloned()
    else {
        return Ok(());
    };
    let at = |index: usize| js_param(&stored, index);
    let reference = vec![format!("entity:{feature_id}:{entity_id}")];
    let (dimension, value) = match kind {
        "line" => (
            "length",
            round_stored(js_hypot(at(2) - at(0), at(3) - at(1))),
        ),
        "circle" | "arc" => ("radius", round_stored(at(2))),
        _ => return Ok(()),
    };
    let mut add = ConstraintAdd::plain(dimension, reference);
    add.value = Some(ConstraintValue::Number(value));
    add_constraint(doc, feature_id, add, env).map(|_| ())
}

/// The snap half of a vertex drag release (`move_vertex_with_constraint`).
pub(crate) struct VertexSnap<'a> {
    pub entity_id: &'a str,
    pub vertex_key: &'a str,
    pub snap_vertex_id: Option<&'a str>,
    pub snap_entity_ref: Option<&'a str>,
    pub constraint_kind: &'a str,
}

/// The constraint a snapped vertex drag release authors, after the drop has
/// been written by `move_vertex`. The target is `snapVertexId ?? snapEntityRef`
/// (nullish: a null or absent vertex id falls through) followed by a truthy
/// check, so an empty vertex id hides the entity ref and authors nothing, as
/// the TypeScript composite did. Note the order is the
/// reverse of `add_entity_with_constraint`'s, which the draw tool fills.
pub(crate) fn add_vertex_snap(
    doc: &mut Value,
    feature_id: &str,
    snap: &VertexSnap,
    env: &mut AddEnv,
) -> Result<(), Refusal> {
    let Some(target) = snap
        .snap_vertex_id
        .or(snap.snap_entity_ref)
        .filter(|target| !target.is_empty())
    else {
        return Ok(());
    };
    add_constraint(
        doc,
        feature_id,
        ConstraintAdd::plain(
            snap.constraint_kind,
            vec![
                format!("vertex:{feature_id}:{}:{}", snap.entity_id, snap.vertex_key),
                target.to_string(),
            ],
        ),
        env,
    )
    .map(|_| ())
}

/// One `add_entity_with_constraint` payload.
pub(crate) struct EntityWithConstraint<'a> {
    pub kind: &'a str,
    pub params: &'a [f64],
    pub vertex_key: &'a str,
    pub snap_vertex_id: Option<&'a str>,
    pub snap_entity_ref: Option<&'a str>,
    pub constraint_kind: &'a str,
    pub entity_id: Option<&'a str>,
    pub construction: bool,
    pub tangents: Option<[Option<[f64; 2]>; 2]>,
    pub tangent_scale: Option<bool>,
}

/// `applyAddEntityWithConstraint`: a new entity and the snap constraint tying
/// one of its vertices to the picked target. A refused seed (non-finite or
/// degenerate) is refused before any container is written; the host prints
/// that diagnostic, as it does for `add_entity`.
pub(crate) fn add_entity_with_constraint(
    doc: &mut Value,
    feature_id: &str,
    add: &EntityWithConstraint,
    env: &mut AddEnv,
) -> Result<(), Refusal> {
    // A snap target is the entity ref first, then the vertex id; an empty
    // string is no target, as JavaScript truthiness read it.
    let target = add
        .snap_entity_ref
        .filter(|target| !target.is_empty())
        .or(add.snap_vertex_id.filter(|target| !target.is_empty()))
        .map(str::to_string);
    let eid = if add.kind == "fit_spline" {
        let Some(eid) = super::fit_spline::add_fit_spline(
            doc,
            feature_id,
            add.params,
            add.entity_id,
            add.construction,
            add.tangents,
            add.tangent_scale,
            env.mint,
        ) else {
            return Ok(());
        };
        eid
    } else {
        if add.params.iter().any(|value| !value.is_finite()) {
            return Ok(());
        }
        if super::geometry::entity_size_problem(add.kind, add.params).is_some() {
            return Ok(());
        }
        let Some(feature) = find_sketch_mut(doc, feature_id) else {
            return Ok(());
        };
        materialize(feature, &["entities", "initial", "constraints"]);
        let eid = mint_entity_id(entity_list(feature), add.entity_id, env.mint);
        let row = if add.construction {
            json!({ "id": eid, "kind": add.kind, "construction": true })
        } else {
            json!({ "id": eid, "kind": add.kind })
        };
        if let Some(entities) = feature.get_mut("entities").and_then(Value::as_array_mut) {
            entities.push(row);
        }
        let stored: Vec<Value> = add
            .params
            .iter()
            .map(|value| crate::mutations::defs::num(round_stored(*value)))
            .collect();
        if let Some(initial) = feature.get_mut("initial").and_then(Value::as_object_mut) {
            initial.insert(eid.clone(), Value::Array(stored));
        }
        eid
    };
    let Some(target) = target else {
        return Ok(());
    };
    add_constraint(
        doc,
        feature_id,
        ConstraintAdd::plain(
            add.constraint_kind,
            vec![
                format!("vertex:{feature_id}:{eid}:{}", add.vertex_key),
                target,
            ],
        ),
        env,
    )
    .map(|_| ())
}
