//! `extend_entity`: grow one open end of a line or an arc along its own
//! carrier to a boundary and tie it there.
//!
//! A port of `utils/yamlMutations/sketchExtend.ts`. The boundary is a solve
//! fact: the extend tool or the drive's bare `{entityId, end}` sugar runs the
//! WASM extension query at pick time and stores `to` and `by` on the mutation,
//! so this reducer only checks the stored point back against the entity's
//! carrier continuation and against the boundary curve it names.

use serde_json::{json, Value};

use doc_core::refusal::Refusal;
use geom_core::fit_spline::FitSpline;

use super::add_constraint::{add_constraint, warn, AddEnv, ConstraintAdd, Outcome};
use super::copy_math::js_hypot;
use super::pieces::{
    arc_sweep, constraint_id, entity_point_xy, fmt6, js_max, kind_is, kind_text, point_on_entity,
    Point, SketchView, TieTarget, PIECE_PICK_TOL, PIECE_PICK_TOL_TEXT, TOL_TOPOLOGY_MERGE,
};
use super::trim::{cutter_tie, entity_refs, ownership_problem, projection_member_ids};
use super::{find_sketch, find_sketch_mut, materialize};

const DEG: f64 = std::f64::consts::PI / 180.0;

/// `extendKindProblem`: a line and an arc continue along their own carrier;
/// nothing else does. A full-turn arc has no ends.
pub(crate) fn extend_kind_problem(kind: &str, kind_text: &str, params: &[f64]) -> Option<String> {
    let reason = match kind {
        "line" => return None,
        "arc" => {
            if params.len() >= 5 {
                let sweep = arc_sweep(params[3], params[4]);
                if sweep == 0.0 || sweep >= 360.0 {
                    return Some("a full-turn arc has no ends".to_string());
                }
            }
            return None;
        }
        "circle" => "a circle has no end to extend",
        "ellipse" => "an ellipse has no end to extend",
        "spline" => "a spline cannot be extended: its continuation is not defined by the curve",
        "fit_spline" => {
            "a fit spline cannot be extended: its continuation is not defined by the curve"
        }
        "point" => "a point is not a curve to extend",
        _ => return Some(format!("a {kind_text} cannot be extended")),
    };
    Some(reason.to_string())
}

/// `((deg % 360) + 360) % 360`, the extend module's own spelling.
fn mod360(deg: f64) -> f64 {
    ((deg % 360.0) + 360.0) % 360.0
}

/// The angular slack of an arc boundary: the vertex merge as a chord angle.
fn angular_slack(r: f64) -> f64 {
    js_max(TOL_TOPOLOGY_MERGE / js_max(r, 1e-9) / DEG, 1e-9)
}

/// `ellipseDistance`: a sampled bracket and a ternary refinement of the
/// eccentric angle. A staleness guard, not a projection.
fn ellipse_distance(params: &[f64], p: Point) -> Option<f64> {
    let slot = |i: usize| params.get(i).copied().unwrap_or(f64::NAN);
    let (cx, cy, a, b, theta) = (slot(0), slot(1), slot(2), slot(3), slot(4));
    if ![cx, cy, a, b, theta].iter().all(|v| v.is_finite()) || a <= 0.0 || b <= 0.0 {
        return None;
    }
    let ct = (theta * DEG).cos();
    let st = (theta * DEG).sin();
    let at = |t: f64| {
        let ex = a * t.cos();
        let ey = b * t.sin();
        js_hypot(cx + ex * ct - ey * st - p[0], cy + ex * st + ey * ct - p[1])
    };
    let steps = 72.0;
    let pi = std::f64::consts::PI;
    let mut best = 0.0;
    let mut best_distance = f64::INFINITY;
    for i in 0..72 {
        let i = f64::from(i);
        let d = at((i / steps) * 2.0 * pi);
        if d < best_distance {
            best_distance = d;
            best = i;
        }
    }
    let mut lo = ((best - 1.0) / steps) * 2.0 * pi;
    let mut hi = ((best + 1.0) / steps) * 2.0 * pi;
    for _ in 0..60 {
        let m1 = lo + (hi - lo) / 3.0;
        let m2 = hi - (hi - lo) / 3.0;
        if at(m1) < at(m2) {
            hi = m2;
        } else {
            lo = m1;
        }
    }
    Some(at((lo + hi) / 2.0))
}

/// `fitSplineFromParams(params, handles).closest(p).distance`, None where the
/// TypeScript decode threw.
fn fit_spline_distance(params: &[f64], handles: Option<&str>, p: Point) -> Option<f64> {
    let handle_count = match handles {
        Some("both") => 2,
        Some("start" | "end") => 1,
        _ => 0,
    };
    let remaining = params.len().checked_sub(2 * handle_count)?;
    if remaining < 4 || remaining % 2 != 0 {
        return None;
    }
    let n = remaining / 2;
    let points: Vec<Point> = (0..n).map(|i| [params[2 * i], params[2 * i + 1]]).collect();
    let mut next = 2 * n;
    let handle_start = matches!(handles, Some("start" | "both")).then(|| {
        let h = [params[next], params[next + 1]];
        next += 2;
        h
    });
    let handle_end =
        matches!(handles, Some("end" | "both")).then(|| [params[next], params[next + 1]]);
    let curve = FitSpline::new(&points, handle_start, handle_end).ok()?;
    Some(curve.closest(p).distance)
}

/// `boundaryFoot`: the distance from `p` to a boundary entity and whether the
/// foot lies on the finite curve.
fn boundary_foot(
    kind: &str,
    params: &[f64],
    p: Point,
    handles: Option<&str>,
) -> Option<(f64, bool)> {
    if kind == "point" {
        let at = entity_point_xy("point", params, "xy")?;
        return Some((js_hypot(at[0] - p[0], at[1] - p[1]), true));
    }
    if let Some(foot) = point_on_entity(kind, params, p) {
        return Some((foot.distance, foot.in_span));
    }
    match kind {
        "ellipse" => ellipse_distance(params, p).map(|d| (d, true)),
        "fit_spline" => fit_spline_distance(params, handles, p).map(|d| (d, true)),
        _ => None,
    }
}

/// `movedParams`: the block with `end` moved to `to`, or why `to` is not on
/// the end's continuation.
fn moved_params(
    entity_id: &str,
    kind: &str,
    params: &[f64],
    end: &str,
    to: Point,
) -> Result<Vec<(usize, f64)>, String> {
    let at = format!("({}, {})", fmt6(to[0]), fmt6(to[1]));
    let unusable = || format!("\"{entity_id}\" has no usable geometry to extend");
    let round = crate::mutations::round_stored;
    if kind == "line" {
        if params.len() < 4 {
            return Err(unusable());
        }
        let Some(foot) = point_on_entity("line", params, to) else {
            return Err(unusable());
        };
        if foot.distance > PIECE_PICK_TOL {
            return Err(format!(
                "{at} does not lie on the line through \"{entity_id}\" ({} away, beyond the pick tolerance {PIECE_PICK_TOL_TEXT})",
                fmt6(foot.distance)
            ));
        }
        let len = js_hypot(params[2] - params[0], params[3] - params[1]);
        let beyond = if end == "end" {
            (foot.param - 1.0) * len
        } else {
            -foot.param * len
        };
        if beyond <= TOL_TOPOLOGY_MERGE {
            return Err(format!(
                "{at} lies at or behind the {end} of \"{entity_id}\"; extend moves the end outward"
            ));
        }
        let (ix, iy) = if end == "end" { (2, 3) } else { (0, 1) };
        return Ok(vec![(ix, round(to[0])), (iy, round(to[1]))]);
    }

    if params.len() < 5 {
        return Err(unusable());
    }
    let (r, a0, a1) = (params[2], params[3], params[4]);
    let Some(foot) = point_on_entity("arc", params, to) else {
        return Err(unusable());
    };
    if foot.distance > PIECE_PICK_TOL {
        return Err(format!(
            "{at} does not lie on the circle of \"{entity_id}\" ({} away, beyond the pick tolerance {PIECE_PICK_TOL_TEXT})",
            fmt6(foot.distance)
        ));
    }
    let slack = angular_slack(r);
    let sweep = arc_sweep(a0, a1);
    if end == "end" {
        let rel = mod360(foot.param - a0);
        // The gap runs CCW from the end round to the arc's own start; the start
        // is the sweep's other end, so an extension never wraps onto it.
        if !(rel > sweep + slack && rel < 360.0 - slack) {
            return Err(format!(
                "{at} lies behind the end of \"{entity_id}\"; extend moves the end outward"
            ));
        }
        return Ok(vec![(4, round(a0 + rel))]);
    }
    let back = mod360(a0 - foot.param);
    if !(back > slack && back < 360.0 - sweep - slack) {
        return Err(format!(
            "{at} lies inside the arc of \"{entity_id}\"; extend moves the start outward"
        ));
    }
    Ok(vec![(3, round(a0 - back))])
}

fn is_dimension_kind(kind: &str) -> bool {
    matches!(
        kind,
        "length"
            | "radius"
            | "diameter"
            | "point_distance"
            | "point_distance_x"
            | "point_distance_y"
            | "line_distance"
            | "angle"
            | "radius_difference"
    )
}

/// `ExtendPlan`'s write arm: the slots that move, the tie and the rows that go.
pub(crate) struct ExtendPlan {
    pub moved: Vec<(usize, f64)>,
    pub tie: Option<super::pieces::PlannedConstraint>,
    pub remove_constraint_ids: Vec<String>,
}

/// `planExtendEntity`: every check runs before anything is written.
pub(crate) fn plan_extend_entity(
    view: &SketchView,
    entity_id: &str,
    end: &str,
    to: Point,
    by: &str,
) -> Result<ExtendPlan, String> {
    let Some(entity) = view.entity(entity_id) else {
        return Err(format!(
            "entity \"{entity_id}\" names no entity in sketch \"{}\"",
            view.id_text()
        ));
    };
    if end != "start" && end != "end" {
        return Err(format!(
            "end must be \"start\" or \"end\", got {}",
            crate::load::checks::js_json(&Value::from(end))
        ));
    }
    let params = view.params(entity_id);
    let kind = entity.get("kind").and_then(Value::as_str).unwrap_or("");
    if let Some(problem) = extend_kind_problem(kind, &kind_text(entity), &params) {
        return Err(problem);
    }
    if let Some(owned) = ownership_problem(view, entity_id) {
        return Err(owned);
    }
    if !to[0].is_finite() || !to[1].is_finite() {
        return Err(format!(
            "the boundary ({}, {}) is not a finite point",
            fmt6(to[0]),
            fmt6(to[1])
        ));
    }
    if by.is_empty() {
        return Err("the boundary must name a boundary entity id".to_string());
    }
    if by == entity_id {
        return Err(format!("\"{entity_id}\" cannot bound its own extension"));
    }

    let moved = moved_params(entity_id, kind, &params, end, to)?;

    // The boundary curve itself, checked after the continuation so a point
    // behind the end reads as that, not as off a boundary it never reaches.
    let members = projection_member_ids(view);
    let cutter = view.entity(by);
    if cutter.is_none() && !members.contains(by) {
        return Err(format!(
            "the boundary names \"{by}\", which is no entity in sketch \"{}\"",
            view.id_text()
        ));
    }
    // A projection member has no row; its geometry is the solve's.
    if let Some(cutter) = cutter {
        let cutter_kind = cutter.get("kind").and_then(Value::as_str).unwrap_or("");
        let handles = cutter.get("handles").and_then(Value::as_str);
        let Some((distance, in_span)) = boundary_foot(cutter_kind, &view.params(by), to, handles)
        else {
            return Err(format!(
                "\"{by}\" has no usable geometry to hold the boundary"
            ));
        };
        let point = format!("({}, {})", fmt6(to[0]), fmt6(to[1]));
        if distance > PIECE_PICK_TOL {
            return Err(format!(
                "{point} does not lie on \"{by}\" ({} away, beyond the pick tolerance {PIECE_PICK_TOL_TEXT})",
                fmt6(distance)
            ));
        }
        if !in_span {
            return Err(format!(
                "{point} lies beyond the end of \"{by}\"; the boundary is a finite curve"
            ));
        }
    }

    // Any statement that names the moved vertex pins where the end is, so the
    // step is refused by id instead of silently dropping the user's intent. A
    // driven dimension only measures and follows.
    for c in view.constraint_rows() {
        if !entity_refs(c, entity_id).iter().any(|(_, key)| key == end) {
            continue;
        }
        let id = constraint_id(c);
        if kind_is(c, "coincident") {
            return Err(format!(
                "constraint \"{id}\" joins the {end} of \"{entity_id}\"; remove it first"
            ));
        }
        if kind_is(c, "fixed") {
            return Err(format!(
                "constraint \"{id}\" fixes the {end} of \"{entity_id}\"; remove it first"
            ));
        }
        if c.get("kind")
            .and_then(Value::as_str)
            .is_some_and(is_dimension_kind)
        {
            if c.get("driven") == Some(&Value::Bool(true)) {
                continue;
            }
            return Err(format!(
                "constraint \"{id}\" is a dimension on the {end} of \"{entity_id}\"; remove or re-anchor it first"
            ));
        }
        return Err(format!(
            "constraint \"{id}\" names the {end} of \"{entity_id}\"; remove or re-anchor it first"
        ));
    }

    // A driving length, or a line equal_length, stated the old span, so it goes
    // with the extension.
    let mut remove_constraint_ids: Vec<String> = if kind == "line" {
        view.constraint_rows()
            .filter(|c| {
                (kind_is(c, "length") || kind_is(c, "equal_length"))
                    && c.get("driven") != Some(&Value::Bool(true))
                    && entity_refs(c, entity_id)
                        .iter()
                        .any(|(_, key)| key.is_empty())
            })
            .map(constraint_id)
            .collect()
    } else {
        Vec::new()
    };
    let tie = cutter_tie(
        view,
        entity_id,
        TieTarget::Text(format!("${entity_id}{end}")),
        to,
        Some(by),
        &members,
    )?;
    remove_constraint_ids.extend(tie.supersedes);
    Ok(ExtendPlan {
        moved,
        tie: tie.add,
        remove_constraint_ids,
    })
}

/// `applyExtendEntity`: one mutation, one undo entry. Returns the planner's
/// refusal, if any, for the report.
pub(crate) fn extend_entity(
    doc: &mut Value,
    feature_id: &str,
    entity_id: &str,
    end: &str,
    to: Point,
    by: &str,
    env: &mut AddEnv,
) -> Result<Option<String>, Refusal> {
    let Some(feature) = find_sketch(doc, feature_id) else {
        warn(
            env.warnings,
            "extend_entity: feature id names no sketch",
            json!({ "featureId": feature_id }),
        );
        return Ok(None);
    };
    let plan = match plan_extend_entity(&SketchView::of(feature), entity_id, end, to, by) {
        Ok(plan) => plan,
        Err(reason) => {
            warn(
                env.warnings,
                "extend_entity: refused, document left untouched",
                json!({ "featureId": feature_id, "entityId": entity_id, "reason": reason }),
            );
            return Ok(Some(reason));
        }
    };
    if let Some(feature) = find_sketch_mut(doc, feature_id) {
        materialize(feature, &["initial", "constraints"]);
    }
    if !plan.remove_constraint_ids.is_empty() {
        let targets: Vec<String> = plan
            .remove_constraint_ids
            .iter()
            .map(|id| format!("constraint:{feature_id}:{id}"))
            .collect();
        super::delete::delete(doc, &targets, None);
    }
    if let Some(tie) = &plan.tie {
        // `cutter_tie` is handed the moved end as a local ref, so every
        // operand is a target string.
        let targets = tie
            .targets
            .iter()
            .map(|target| match target {
                TieTarget::Text(text) => Ok(text.clone()),
                TieTarget::Piece(_) => Err(Refusal::refused(
                    "extend_entity: the boundary tie names a piece, not a vertex",
                )),
            })
            .collect::<Result<Vec<_>, _>>()?;
        let mut row = ConstraintAdd::plain(tie.kind, targets);
        row.value = tie.value.map(crate::mutations::ConstraintValue::Number);
        row.sign = tie.sign;
        let outcome = add_constraint(doc, feature_id, row, env)?;
        // The plan only authors a tie the moved end satisfies by construction.
        if outcome != Outcome::Added {
            return Err(Refusal::refused(format!(
                "extend_entity: the tie to the boundary was {}; the step was not applied",
                outcome.word()
            )));
        }
    }
    let Some(feature) = find_sketch_mut(doc, feature_id) else {
        return Ok(None);
    };
    if let Some(initial) = feature.get_mut("initial").and_then(Value::as_object_mut) {
        // The moved slots only: every other number keeps its stored spelling.
        let mut block = initial
            .get(entity_id)
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        for (slot, value) in &plan.moved {
            if let Some(cell) = block.get_mut(*slot) {
                *cell = super::pattern::number_array(&[*value])[0].clone();
            }
        }
        initial.insert(entity_id.to_string(), Value::Array(block));
    }
    Ok(None)
}
