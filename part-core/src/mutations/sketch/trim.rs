//! `trim_entity`: remove the piece of one sketch curve between two cuts.
//!
//! A port of `utils/yamlMutations/sketchTrim.ts`. The cuts are solve facts: the
//! trim tool or the drive's `{entityId, at}` sugar runs the WASM cut query at
//! pick time and stores the points on the mutation, so this reducer only
//! projects each stored point back onto the entity. The rewrite is the split's
//! piece engine with the removed piece dropped, plus what a trim adds: every
//! new end lands on its cutter, a middle trim ties the new piece to the
//! id-keeping piece's carrier, and a `midpoint` or line `equal_length` goes
//! with the length it measured. The cutter tie and the ownership rule are
//! shared with extend.

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use doc_core::refusal::Refusal;

use super::add_constraint::{warn, AddEnv};
use super::copy_math::js_hypot;
use super::find_sketch;
use super::geometry::CONSTRAINT_REF_FIELDS;
use super::pieces::{
    arc_sweep, constraint_id, entity_point_xy, fmt6, is_piece_entity_kind, kind_is, kind_text,
    near, piece_of_param, plan_piece_rewrite, point_on_entity, ref_key, PieceRef, PieceRewritePlan,
    PlannedConstraint, Point, SketchView, TieTarget, PIECE_PICK_TOL, PIECE_PICK_TOL_TEXT,
};
use super::split::apply_piece_rewrite;

/// One bound of a `trim_entity` piece (`TrimCut`): the sketch-plane point and
/// the cutter there, null at the entity's own crossing.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(schemars::JsonSchema))]
pub struct TrimCut {
    pub at: [f64; 2],
    #[serde(deserialize_with = "Option::deserialize")]
    #[cfg_attr(test, schemars(required))]
    pub by: Option<String>,
}

/// `trimKindProblem`: why this kind cannot be trimmed at a cut. A
/// whole-entity delete (no cuts) is open to every curve.
pub(crate) fn trim_kind_problem(kind: &str, kind_text: &str, has_cut: bool) -> Option<String> {
    if kind == "point" {
        return Some("a point is not a curve to trim; delete it instead".to_string());
    }
    if !has_cut {
        return None;
    }
    match kind {
        "ellipse" => Some(
            "an ellipse cannot be trimmed at a cut: there is no elliptical-arc entity kind for the piece that remains"
                .to_string(),
        ),
        "fit_spline" => Some(
            "a fit spline cannot be trimmed at a cut: a piece of it is not the interpolant of its own fit points"
                .to_string(),
        ),
        _ if !is_piece_entity_kind(kind) => Some(format!("a {kind_text} cannot be trimmed")),
        _ => None,
    }
}

/// `entityRefs`: every (field, key) a constraint names on the entity.
pub(crate) fn entity_refs(c: &Map<String, Value>, entity_id: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for field in CONSTRAINT_REF_FIELDS {
        if let Some(key) = ref_key(c.get(field), entity_id) {
            out.push((field.to_string(), key));
        }
    }
    if let Some(refs) = c.get("refs").and_then(Value::as_array) {
        for reference in refs {
            if let Some(key) = ref_key(Some(reference), entity_id) {
                out.push(("refs".to_string(), key));
            }
        }
    }
    if let Some(key) = ref_key(c.get("circle"), entity_id) {
        out.push(("circle".to_string(), key));
    }
    out
}

/// `projectionMemberIds`: geometry the solve derives, which may cut or bound
/// but has no row in `entities`.
pub(crate) fn projection_member_ids(view: &SketchView) -> BTreeSet<String> {
    let mut ids = BTreeSet::new();
    for c in view.constraint_rows() {
        if !kind_is(c, "projection") {
            continue;
        }
        if let Some(members) = c.get("members").and_then(Value::as_object) {
            ids.extend(
                members
                    .values()
                    .filter_map(Value::as_str)
                    .map(str::to_string),
            );
        }
    }
    ids
}

/// `ownershipProblem`: geometry a group, a projection or a whole-entity fixed
/// owns may not be edited at all.
pub(crate) fn ownership_problem(view: &SketchView, entity_id: &str) -> Option<String> {
    for c in view.constraint_rows() {
        let refs = entity_refs(c, entity_id);
        let member = c
            .get("members")
            .and_then(Value::as_object)
            .is_some_and(|members| members.values().any(|m| m.as_str() == Some(entity_id)));
        let id = constraint_id(c);
        if kind_is(c, "projection") && (!refs.is_empty() || member) {
            return Some(format!(
                "the entity is projected geometry held by constraint \"{id}\"; edit its source instead"
            ));
        }
        if refs.is_empty() {
            continue;
        }
        if kind_is(c, "group") {
            return Some(format!(
                "the entity is held by group constraint \"{id}\"; ungroup first"
            ));
        }
        if kind_is(c, "fixed") && refs.iter().any(|(_, key)| key.is_empty()) {
            return Some(format!(
                "constraint \"{id}\" fixes the whole entity; remove it first"
            ));
        }
    }
    None
}

/// `cutterTie`: the constraint that puts a moved end on its boundary, and the
/// point-on-curve coincidents it supersedes. Shared with extend.
pub(crate) struct CutterTie {
    pub add: Option<PlannedConstraint>,
    pub supersedes: Vec<String>,
}

pub(crate) fn cutter_tie(
    view: &SketchView,
    entity_id: &str,
    end: TieTarget,
    at: Point,
    by: Option<&str>,
    members: &BTreeSet<String>,
) -> Result<CutterTie, String> {
    let none = CutterTie {
        add: None,
        supersedes: Vec::new(),
    };
    let Some(by) = by.filter(|by| *by != entity_id) else {
        return Ok(none);
    };
    let cutter = view.entity(by);
    if cutter.is_none() && !members.contains(by) {
        return Err(format!(
            "the boundary at ({}, {}) names \"{by}\", which is no entity in sketch \"{}\"",
            fmt6(at[0]),
            fmt6(at[1]),
            view.id_text()
        ));
    }
    let feature_id = view.id_text();
    let mut vertex_key: Option<&str> = None;
    if let Some(cutter) = cutter {
        let params = view.params(by);
        let kind = cutter.get("kind").and_then(Value::as_str).unwrap_or("");
        if kind == "point" {
            vertex_key = Some("xy");
        } else {
            for key in ["start", "end"] {
                if entity_point_xy(kind, &params, key).is_some_and(|p| near(p, at)) {
                    vertex_key = Some(key);
                }
            }
        }
    }
    let Some(vertex_key) = vertex_key else {
        return Ok(CutterTie {
            add: Some(PlannedConstraint {
                kind: "coincident",
                targets: vec![end, TieTarget::Text(format!("entity:{feature_id}:{by}"))],
                value: None,
                sign: None,
            }),
            supersedes: Vec::new(),
        });
    };
    // The cutter's vertex already held on this curve by a point-on-curve
    // coincident: the new end's vertex coincident replaces it.
    let mut vertex_refs = vec![format!("${by}{vertex_key}")];
    if vertex_key == "xy" {
        vertex_refs.push(format!("${by}"));
    }
    let names_vertex = |value: Option<&Value>| {
        value
            .and_then(Value::as_str)
            .is_some_and(|r| vertex_refs.iter().any(|v| v == r))
    };
    let supersedes = view
        .constraint_rows()
        .filter(|c| {
            kind_is(c, "coincident")
                && ((ref_key(c.get("a"), entity_id).as_deref() == Some("")
                    && names_vertex(c.get("b")))
                    || (ref_key(c.get("b"), entity_id).as_deref() == Some("")
                        && names_vertex(c.get("a"))))
        })
        .map(constraint_id)
        .collect();
    Ok(CutterTie {
        add: Some(PlannedConstraint {
            kind: "coincident",
            targets: vec![
                end,
                TieTarget::Text(format!("vertex:{feature_id}:{by}:{vertex_key}")),
            ],
            value: None,
            sign: None,
        }),
        supersedes,
    })
}

/// `TrimPlan`'s accepted arms.
pub(crate) enum TrimPlan {
    Delete,
    Pieces(PieceRewritePlan),
}

struct ResolvedCut<'a> {
    cut: &'a TrimCut,
    param: f64,
    foot: Point,
}

/// `planTrimEntity`.
pub(crate) fn plan_trim_entity(
    view: &SketchView,
    entity_id: &str,
    from: Option<&TrimCut>,
    to: Option<&TrimCut>,
) -> Result<TrimPlan, String> {
    let Some(entity) = view.entity(entity_id) else {
        return Err(format!(
            "entity \"{entity_id}\" names no entity in sketch \"{}\"",
            view.id_text()
        ));
    };
    let kind = entity.get("kind").and_then(Value::as_str).unwrap_or("");
    if let Some(problem) =
        trim_kind_problem(kind, &kind_text(entity), from.is_some() || to.is_some())
    {
        return Err(problem);
    }
    if let Some(owned) = ownership_problem(view, entity_id) {
        return Err(owned);
    }
    if from.is_none() && to.is_none() {
        return Ok(TrimPlan::Delete);
    }
    if kind == "circle" && (from.is_none() || to.is_none()) {
        return Err(
            "a circle trim needs both cuts: a closed curve has no end to trim to".to_string(),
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
    let mut cuts: Vec<ResolvedCut> = Vec::new();
    for (cut, name) in [(from, "from"), (to, "to")] {
        let Some(cut) = cut else {
            continue;
        };
        let place = format!("the {name} cut ({}, {})", fmt6(cut.at[0]), fmt6(cut.at[1]));
        let Some(foot) = point_on_entity(kind, &params, cut.at) else {
            return Err(format!("\"{entity_id}\" has no usable geometry to trim"));
        };
        if foot.distance > PIECE_PICK_TOL {
            return Err(format!(
                "{place} no longer lies on \"{entity_id}\" ({} away, beyond the pick tolerance {PIECE_PICK_TOL_TEXT})",
                fmt6(foot.distance)
            ));
        }
        if !foot.in_span {
            return Err(format!("{place} lies past the end of \"{entity_id}\""));
        }
        if ends.iter().any(|end| near(*end, foot.foot)) {
            return Err(format!(
                "{place} lies on an end of \"{entity_id}\"; trim to that end with a null {name}"
            ));
        }
        cuts.push(ResolvedCut {
            cut,
            param: foot.param,
            foot: foot.foot,
        });
    }
    if cuts.len() == 2 && near(cuts[0].foot, cuts[1].foot) {
        return Err(
            "the from and to cuts are the same point; there is no piece between them".to_string(),
        );
    }
    if cuts.len() == 2 && kind != "circle" && cuts[0].param >= cuts[1].param {
        return Err(format!(
            "the from cut must come before the to cut along \"{entity_id}\""
        ));
    }

    // The removed piece, by index in the engine's piece order.
    let cut_params: Vec<f64> = cuts.iter().map(|c| c.param).collect();
    let piece_count = if kind == "circle" { 2 } else { cuts.len() + 1 };
    let removed = if kind == "circle" {
        let (a, b) = (cut_params[0], cut_params[1]);
        piece_of_param(kind, &params, &cut_params, a + arc_sweep(a, b) / 2.0)
    } else if from.is_none() {
        0
    } else {
        1
    };
    let keep: Vec<bool> = (0..piece_count).map(|i| i != removed).collect();

    // The rows a split refuses and a trim removes: the length they measured is
    // gone with the piece.
    let consumed: Vec<String> = view
        .constraint_rows()
        .filter(|c| {
            if kind_is(c, "midpoint") {
                return ref_key(c.get("line"), entity_id).as_deref() == Some("");
            }
            kind_is(c, "equal_length")
                && kind == "line"
                && entity_refs(c, entity_id)
                    .iter()
                    .any(|(_, key)| key.is_empty())
        })
        .map(constraint_id)
        .collect();

    // Each new end and the cut it sits on. A piece end is new unless it is the
    // entity's own start or end (a circle has neither).
    let last = piece_count - 1;
    let probe = plan_piece_rewrite(&view.with_constraints(&[]), entity_id, &cut_params, &keep)?;
    let mut new_ends: Vec<(PieceRef, Point)> = Vec::new();
    for (index, piece) in probe.pieces.iter().enumerate() {
        if !piece.kept {
            continue;
        }
        for vertex in ["start", "end"] {
            let original = kind != "circle"
                && ((vertex == "start" && index == 0) || (vertex == "end" && index == last));
            if original {
                continue;
            }
            if let Some(at) = entity_point_xy(piece.kind, &piece.params, vertex) {
                new_ends.push((PieceRef::at(index, vertex), at));
            }
        }
    }
    let members = projection_member_ids(view);
    let mut ties = Vec::new();
    let mut superseded = Vec::new();
    for (end, at) in &new_ends {
        let distance = |c: &ResolvedCut| js_hypot(c.foot[0] - at[0], c.foot[1] - at[1]);
        let mut cut = &cuts[0];
        for candidate in &cuts[1..] {
            if distance(candidate) < distance(cut) {
                cut = candidate;
            }
        }
        let tie = cutter_tie(
            view,
            entity_id,
            TieTarget::Piece(*end),
            cut.foot,
            cut.cut.by.as_deref(),
            &members,
        )?;
        if let Some(add) = tie.add {
            ties.push(add);
        }
        superseded.extend(tie.supersedes);
    }

    let mut dropped: Vec<String> = Vec::new();
    for id in consumed.into_iter().chain(superseded) {
        if !dropped.contains(&id) {
            dropped.push(id);
        }
    }
    let kept_rows: Vec<Value> = view
        .constraints
        .iter()
        .filter(|row| {
            row.as_object()
                .is_none_or(|c| !dropped.contains(&constraint_id(c)))
        })
        .cloned()
        .collect();
    let mut rewrite = plan_piece_rewrite(
        &view.with_constraints(&kept_rows),
        entity_id,
        &cut_params,
        &keep,
    )?;
    rewrite.remove_constraint_ids.extend(dropped);
    rewrite.add_constraints.extend(ties);

    // A middle trim mints a piece the engine gives no tie (the pieces no longer
    // meet). It still lies on the carrier the id-keeping piece keeps every
    // relation of, so it is tied to that carrier and to nothing else.
    let first_kept = keep.iter().position(|kept| *kept).unwrap_or(0);
    let extra: Vec<PlannedConstraint> = rewrite
        .pieces
        .iter()
        .enumerate()
        .filter(|(index, piece)| piece.kept && *index != first_kept)
        .flat_map(|(index, piece)| {
            let pair = [PieceRef::whole(first_kept), PieceRef::whole(index)];
            match piece.kind {
                "line" => vec![PlannedConstraint::pieces("colinear", &pair)],
                "arc" => vec![
                    PlannedConstraint::pieces("concentric", &pair),
                    PlannedConstraint::pieces("equal_length", &pair),
                ],
                _ => Vec::new(),
            }
        })
        .collect();
    rewrite.add_constraints.extend(extra);
    Ok(TrimPlan::Pieces(rewrite))
}

/// `applyTrimEntity`: one mutation, one undo entry. Returns the planner's
/// refusal, if any, for the report.
pub(crate) fn trim_entity(
    doc: &mut Value,
    feature_id: &str,
    entity_id: &str,
    from: Option<&TrimCut>,
    to: Option<&TrimCut>,
    env: &mut AddEnv,
) -> Result<Option<String>, Refusal> {
    let Some(feature) = find_sketch(doc, feature_id) else {
        warn(
            env.warnings,
            "trim_entity: feature id names no sketch",
            json!({ "featureId": feature_id }),
        );
        return Ok(None);
    };
    match plan_trim_entity(&SketchView::of(feature), entity_id, from, to) {
        Err(reason) => {
            warn(
                env.warnings,
                "trim_entity: refused, document left untouched",
                json!({ "featureId": feature_id, "entityId": entity_id, "reason": reason }),
            );
            Ok(Some(reason))
        }
        Ok(TrimPlan::Delete) => {
            super::delete::delete(doc, &[format!("entity:{feature_id}:{entity_id}")], None);
            Ok(None)
        }
        Ok(TrimPlan::Pieces(plan)) => {
            apply_piece_rewrite(doc, feature_id, &plan, "trim_entity", env)?;
            Ok(None)
        }
    }
}
