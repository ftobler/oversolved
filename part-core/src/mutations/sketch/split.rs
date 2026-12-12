//! `split_entity`, and the piece-rewrite writer split and trim share.
//!
//! A port of `utils/yamlMutations/sketchSplit.ts`. The planner stays in
//! TypeScript too (the split tool's hover and the drive's value rule refuse a
//! step with it before dispatch), so the refusal sentences here are the same
//! ones; the TypeScript adapter prints the reducer's warnings.
//!
//! Every point is validated before the first write, so a refused split leaves
//! the document byte-identical.

use serde_json::{json, Map, Value};

use doc_core::refusal::Refusal;

use super::add_constraint::{add_constraint, warn, AddEnv, ConstraintAdd, Outcome};
use super::copy_math::js_hypot;
use super::ids::mint_entity_id;
use super::inferred_points::entity_list;
use super::pattern::number_array;
use super::pieces::{
    entity_point_xy, fmt6, is_piece_entity_kind, plan_piece_rewrite, point_on_entity,
    PieceRewritePlan, Point, SketchView, TieTarget, PIECE_PICK_TOL, PIECE_PICK_TOL_TEXT,
    TOL_TOPOLOGY_MERGE,
};
use super::{find_sketch, find_sketch_mut, materialize};

/// `splitKindProblem`: why a kind cannot be split, by name.
pub(crate) fn split_kind_problem(kind: &str, kind_text: &str) -> Option<String> {
    match kind {
        "ellipse" => Some(
            "an ellipse cannot be split: there is no elliptical-arc entity kind to cut it into"
                .to_string(),
        ),
        "fit_spline" => Some(
            "a fit spline cannot be split: a piece of it is not the interpolant of its own fit points"
                .to_string(),
        ),
        "point" => Some("a point has no length to split".to_string()),
        _ if !is_piece_entity_kind(kind) => Some(format!("a {kind_text} cannot be split")),
        _ => None,
    }
}

/// `planSplitEntity`: validate every point, then plan the rewrite keeping all
/// pieces.
pub(crate) fn plan_split_entity(
    view: &SketchView,
    entity_id: &str,
    at: &[Point],
) -> Result<PieceRewritePlan, String> {
    let Some(entity) = view.entity(entity_id) else {
        return Err(format!(
            "entity \"{entity_id}\" names no entity in sketch \"{}\"",
            view.id_text()
        ));
    };
    let kind = entity.get("kind").and_then(Value::as_str).unwrap_or("");
    if let Some(problem) = split_kind_problem(kind, &super::pieces::kind_text(entity)) {
        return Err(problem);
    }
    if at.is_empty() {
        return Err("at must name at least one point".to_string());
    }
    if kind == "circle" && at.len() < 2 {
        return Err(
            "a circle needs two split points: one cut cannot open a closed curve".to_string(),
        );
    }
    let params = view.params(entity_id);
    let ends: Vec<Point> = if kind == "circle" {
        Vec::new()
    } else {
        ["start", "end"]
            .iter()
            .filter_map(|key| entity_point_xy(kind, &params, key))
            .collect()
    };
    let mut cuts = Vec::new();
    let mut feet: Vec<Point> = Vec::new();
    for (index, point) in at.iter().enumerate() {
        let place = format!("point {index} ({}, {})", fmt6(point[0]), fmt6(point[1]));
        let Some(foot) = point_on_entity(kind, &params, *point) else {
            return Err(format!("\"{entity_id}\" has no usable geometry to split"));
        };
        if foot.distance > PIECE_PICK_TOL {
            return Err(format!(
                "{place} lies {} from \"{entity_id}\", beyond the pick tolerance {PIECE_PICK_TOL_TEXT}",
                fmt6(foot.distance)
            ));
        }
        if !foot.in_span {
            return Err(format!("{place} lies past the end of \"{entity_id}\""));
        }
        let at_end = ends.iter().any(|end| {
            js_hypot(end[0] - foot.foot[0], end[1] - foot.foot[1]) <= TOL_TOPOLOGY_MERGE
        });
        if at_end {
            return Err(format!(
                "{place} lies on an end of \"{entity_id}\"; there is nothing to split there"
            ));
        }
        let merged = feet.iter().position(|other| {
            js_hypot(other[0] - foot.foot[0], other[1] - foot.foot[1]) <= TOL_TOPOLOGY_MERGE
        });
        if let Some(merged) = merged {
            return Err(format!("{place} is the same point as point {merged}"));
        }
        feet.push(foot.foot);
        cuts.push(foot.param);
    }
    let piece_count = if kind == "circle" {
        cuts.len()
    } else {
        cuts.len() + 1
    };
    plan_piece_rewrite(view, entity_id, &cuts, &vec![true; piece_count])
}

/// `applyPieceRewrite`: the id-keeping piece takes over the entity, every other
/// kept piece is minted right after it, then the constraint removals, the
/// in-place rewrites and the authored ties. Shared with trim. A tie the shape
/// rules refuse would leave half a rewrite, so it refuses the whole step.
pub(crate) fn apply_piece_rewrite(
    doc: &mut Value,
    feature_id: &str,
    plan: &PieceRewritePlan,
    label: &str,
    env: &mut AddEnv,
) -> Result<(), Refusal> {
    let Some(feature) = find_sketch_mut(doc, feature_id) else {
        return Ok(());
    };
    materialize(feature, &["entities", "initial", "constraints"]);
    let Some(index) = entity_list(feature)
        .iter()
        .position(|row| row.get("id").and_then(Value::as_str) == Some(plan.entity_id.as_str()))
    else {
        return Ok(());
    };
    let original = entity_list(feature)[index].clone();
    let original_id = plan.entity_id.clone();
    let construction = original.get("construction") == Some(&Value::Bool(true));

    let mut ids: Vec<Option<String>> = vec![None; plan.pieces.len()];
    let mut insert_at = index + 1;
    for (i, piece) in plan.pieces.iter().enumerate() {
        if !piece.kept {
            continue;
        }
        let id = if piece.keeps_id {
            if original.get("kind").and_then(Value::as_str) != Some(piece.kind) {
                if let Some(row) = feature
                    .get_mut("entities")
                    .and_then(Value::as_array_mut)
                    .and_then(|rows| rows.get_mut(index))
                    .and_then(Value::as_object_mut)
                {
                    row.insert("kind".to_string(), Value::from(piece.kind));
                }
            }
            original_id.clone()
        } else {
            let id = mint_entity_id(entity_list(feature), None, env.mint);
            let mut row = Map::new();
            row.insert("id".to_string(), Value::from(id.clone()));
            row.insert("kind".to_string(), Value::from(piece.kind));
            if construction {
                row.insert("construction".to_string(), Value::Bool(true));
            }
            if let Some(rows) = feature.get_mut("entities").and_then(Value::as_array_mut) {
                rows.insert(insert_at, Value::Object(row));
            }
            insert_at += 1;
            id
        };
        if let Some(initial) = feature.get_mut("initial").and_then(Value::as_object_mut) {
            initial.insert(id.clone(), number_array(&piece.params));
        }
        ids[i] = Some(id);
    }

    let id_of = |piece: usize| -> Result<String, Refusal> {
        ids[piece].clone().ok_or_else(|| {
            Refusal::refused(format!("{label}: the plan names dropped piece {piece}"))
        })
    };

    if !plan.remove_constraint_ids.is_empty() {
        let targets: Vec<String> = plan
            .remove_constraint_ids
            .iter()
            .map(|id| format!("constraint:{feature_id}:{id}"))
            .collect();
        super::delete::delete(doc, &targets, None);
    }
    if !plan.rewrites.is_empty() {
        let feature = find_sketch_mut(doc, feature_id).expect("found above");
        let constraints = feature
            .get_mut("constraints")
            .and_then(Value::as_array_mut)
            .expect("materialized above");
        for rewrite in &plan.rewrites {
            let Some(row) = constraints
                .iter_mut()
                .filter_map(Value::as_object_mut)
                .find(|c| super::pieces::constraint_id(c) == rewrite.constraint_id)
            else {
                continue;
            };
            if let Some(kind) = rewrite.kind {
                row.insert("kind".to_string(), Value::from(kind));
            }
            for field in &rewrite.clear {
                row.shift_remove(*field);
            }
            for (field, target) in &rewrite.set {
                let id = id_of(target.piece)?;
                let key = target.vertex.unwrap_or("");
                row.insert((*field).to_string(), Value::from(format!("${id}{key}")));
            }
        }
    }
    for add in &plan.add_constraints {
        let mut targets = Vec::with_capacity(add.targets.len());
        for target in &add.targets {
            targets.push(match target {
                TieTarget::Text(text) => text.clone(),
                TieTarget::Piece(piece) => {
                    let id = id_of(piece.piece)?;
                    match piece.vertex {
                        None => format!("entity:{feature_id}:{id}"),
                        Some(vertex) => format!("vertex:{feature_id}:{id}:{vertex}"),
                    }
                }
            });
        }
        let mut row = ConstraintAdd::plain(add.kind, targets);
        row.value = add.value.map(crate::mutations::ConstraintValue::Number);
        row.sign = add.sign;
        let outcome = add_constraint(doc, feature_id, row, env)?;
        // The plan only authors rows the pieces satisfy by construction.
        if outcome != Outcome::Added {
            return Err(Refusal::refused(format!(
                "{label}: the {} tie between the pieces was {}; the step was not applied",
                add.kind,
                outcome.word()
            )));
        }
    }
    Ok(())
}

/// The report a piece reducer hands the host: the dev-console lines, and the
/// planner's reason when it refused the step.
pub(crate) fn piece_report(warnings: &[Value], refused: Option<&str>) -> Value {
    match refused {
        Some(reason) => json!({ "warnings": warnings, "refused": reason }),
        None => json!({ "warnings": warnings }),
    }
}

/// `applySplitEntity`: one mutation, one undo entry, whatever the point count.
/// Returns the planner's refusal, if any, for the report.
pub(crate) fn split_entity(
    doc: &mut Value,
    feature_id: &str,
    entity_id: &str,
    at: &[Point],
    env: &mut AddEnv,
) -> Result<Option<String>, Refusal> {
    let Some(feature) = find_sketch(doc, feature_id) else {
        warn(
            env.warnings,
            "split_entity: feature id names no sketch",
            json!({ "featureId": feature_id }),
        );
        return Ok(None);
    };
    let plan = match plan_split_entity(&SketchView::of(feature), entity_id, at) {
        Ok(plan) => plan,
        Err(reason) => {
            warn(
                env.warnings,
                "split_entity: refused, document left untouched",
                json!({ "featureId": feature_id, "entityId": entity_id, "reason": reason }),
            );
            return Ok(Some(reason));
        }
    };
    apply_piece_rewrite(doc, feature_id, &plan, "split_entity", env)?;
    Ok(None)
}
