//! The inferred points a `dock:` or `isect:` handle names in an
//! `add_constraint` pick: naming one is what makes it a real point (lazy
//! inferred materialization). A dock reuses the point an earlier dock on the
//! same host made; an intersection point is pinned to every usable curve.

use std::collections::BTreeSet;

use serde_json::{json, Map, Value};

use doc_core::refusal::Refusal;

use crate::load::tables::resolve_vertex_ref;
use crate::mutations::round_stored;

use super::add_constraint::{add_constraint, warn, AddEnv, ConstraintAdd};
use super::constraint_problems::SketchFacts;
use super::copy_math::js_hypot;
use super::ids::{mint_entity_id, unique_constraint_id};
use super::{find_sketch, find_sketch_mut, materialize};

/// JavaScript's `parseFloat`: the longest numeric prefix after leading
/// whitespace, NaN when there is none.
pub(crate) fn js_parse_float(text: Option<&str>) -> f64 {
    let Some(text) = text else {
        return f64::NAN;
    };
    let text = text.trim_start_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    let bytes = text.as_bytes();
    let mut end = 0;
    if matches!(bytes.first(), Some(b'+' | b'-')) {
        end = 1;
    }
    if text[end..].starts_with("Infinity") {
        return if bytes.first() == Some(&b'-') {
            f64::NEG_INFINITY
        } else {
            f64::INFINITY
        };
    }
    let digits = |from: usize| {
        bytes[from..]
            .iter()
            .take_while(|byte| byte.is_ascii_digit())
            .count()
    };
    let int_digits = digits(end);
    end += int_digits;
    let mut frac_digits = 0;
    if bytes.get(end) == Some(&b'.') {
        frac_digits = digits(end + 1);
        if int_digits > 0 || frac_digits > 0 {
            end += 1 + frac_digits;
        }
    }
    if int_digits == 0 && frac_digits == 0 {
        return f64::NAN;
    }
    if matches!(bytes.get(end), Some(b'e' | b'E')) {
        let mut at = end + 1;
        if matches!(bytes.get(at), Some(b'+' | b'-')) {
            at += 1;
        }
        let exponent = digits(at);
        if exponent > 0 {
            end = at + exponent;
        }
    }
    text[..end].parse::<f64>().unwrap_or(f64::NAN)
}

/// One element of a stored params block read as JavaScript arithmetic reads
/// it: a number is itself, null is 0, anything else is NaN.
pub(super) fn js_param(params: &Value, index: usize) -> f64 {
    match params.as_array().and_then(|list| list.get(index)) {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Value::Null) => 0.0,
        Some(Value::Bool(flag)) => f64::from(u8::from(*flag)),
        _ => f64::NAN,
    }
}

/// JavaScript truthiness of a stored value.
fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(flag) => *flag,
        Value::Number(n) => n.as_f64().is_some_and(|n| n != 0.0 && !n.is_nan()),
        Value::String(text) => !text.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

fn project_on_line(pt: [f64; 2], line: &Value) -> [f64; 2] {
    let (ax, ay, bx, by) = (
        js_param(line, 0),
        js_param(line, 1),
        js_param(line, 2),
        js_param(line, 3),
    );
    let (dx, dy) = (bx - ax, by - ay);
    let len2 = dx * dx + dy * dy;
    if len2 < 1e-18 {
        return [ax, ay];
    }
    let t = ((pt[0] - ax) * dx + (pt[1] - ay) * dy) / len2;
    [ax + t * dx, ay + t * dy]
}

/// `tangentFoot`: the contact of a tangency from the current params.
fn tangent_foot(kind_a: &str, a: &Value, kind_b: &str, b: &Value) -> Option<[f64; 2]> {
    let center = |kind: &str, p: &Value| {
        (kind == "circle" || kind == "arc").then(|| [js_param(p, 0), js_param(p, 1)])
    };
    let (ca, cb) = (center(kind_a, a), center(kind_b, b));
    if kind_a == "line" {
        if let Some(cb) = cb {
            return Some(project_on_line(cb, a));
        }
    }
    if kind_b == "line" {
        if let Some(ca) = ca {
            return Some(project_on_line(ca, b));
        }
    }
    let (ca, cb) = (ca?, cb?);
    let (dx, dy) = (cb[0] - ca[0], cb[1] - ca[1]);
    let d = js_hypot(dx, dy);
    if d < 1e-12 {
        return Some(ca);
    }
    let ra = js_param(a, 2);
    Some([ca[0] + ra * dx / d, ca[1] + ra * dy / d])
}

/// `dockLocationOf`: the contact a tangent host names, or None.
fn dock_location_of(feature: &Map<String, Value>, host_id: &str) -> Option<[f64; 2]> {
    let constraints = feature.get("constraints").and_then(Value::as_array)?;
    let host = constraints
        .iter()
        .filter_map(Value::as_object)
        .find(|c| c.get("id").and_then(Value::as_str) == Some(host_id))?;
    if host.get("kind").and_then(Value::as_str) != Some("tangent") {
        return None;
    }
    let facts = SketchFacts::new(feature);
    let entity = |key: &str| {
        resolve_vertex_ref(&facts.ids, host.get(key).unwrap_or(&Value::Null)).map(|r| r.entity)
    };
    let (ea, eb) = (entity("a")?, entity("b")?);
    let initial = feature.get("initial");
    let pa = initial
        .and_then(|initial| initial.get(&ea))
        .filter(|p| truthy(p))?;
    let pb = initial
        .and_then(|initial| initial.get(&eb))
        .filter(|p| truthy(p))?;
    tangent_foot(
        facts.kind_of(&ea).unwrap_or(""),
        pa,
        facts.kind_of(&eb).unwrap_or(""),
        pb,
    )
}

fn point_row(eid: &str) -> Value {
    json!({ "id": eid, "kind": "point" })
}

fn push_point(feature: &mut Map<String, Value>, eid: &str, at: [f64; 2]) {
    if let Some(entities) = feature.get_mut("entities").and_then(Value::as_array_mut) {
        entities.push(point_row(eid));
    }
    if let Some(initial) = feature.get_mut("initial").and_then(Value::as_object_mut) {
        initial.insert(
            eid.to_string(),
            json!([
                crate::mutations::defs::num(round_stored(at[0])),
                crate::mutations::defs::num(round_stored(at[1]))
            ]),
        );
    }
}

pub(super) fn entity_list(feature: &Map<String, Value>) -> &[Value] {
    feature
        .get("entities")
        .and_then(Value::as_array)
        .map_or(&[][..], Vec::as_slice)
}

pub(super) fn constraint_list(feature: &Map<String, Value>) -> &[Value] {
    feature
        .get("constraints")
        .and_then(Value::as_array)
        .map_or(&[][..], Vec::as_slice)
}

/// `_dockPointId`: the point entity a stored `dock` row names, when it exists.
fn dock_point_id(dock: &Map<String, Value>, known: &BTreeSet<String>) -> Option<String> {
    match dock.get("point")? {
        Value::Object(map) => map
            .get("entity")
            .and_then(Value::as_str)
            .filter(|eid| known.contains(*eid))
            .map(str::to_string),
        Value::String(text) => text
            .strip_prefix('$')
            .and_then(|bare| bare.strip_suffix("xy"))
            .filter(|eid| known.contains(*eid))
            .map(str::to_string),
        _ => None,
    }
}

/// `applyAddDock`: materialize (or reuse) the point a tangent host implies.
pub(super) fn add_dock(
    doc: &mut Value,
    feature_id: &str,
    at: [f64; 2],
    host_id: &str,
    env: &mut AddEnv,
) -> Option<String> {
    let feature = find_sketch_mut(doc, feature_id)?;
    materialize(feature, &["entities", "initial", "constraints"]);
    let constraints = constraint_list(feature);
    constraints
        .iter()
        .filter_map(Value::as_object)
        .find(|c| c.get("id").and_then(Value::as_str) == Some(host_id))?;
    let existing = constraints.iter().filter_map(Value::as_object).find(|c| {
        c.get("kind").and_then(Value::as_str) == Some("dock")
            && c.get("host").and_then(Value::as_str) == Some(host_id)
    });
    if let Some(existing) = existing {
        let known: BTreeSet<String> = entity_list(feature)
            .iter()
            .filter_map(|row| row.get("id").and_then(Value::as_str))
            .map(str::to_string)
            .collect();
        return dock_point_id(existing, &known);
    }
    if !at[0].is_finite() || !at[1].is_finite() {
        warn(
            env.warnings,
            "applyAddDock: ignoring non-finite contact location",
            json!({ "featureId": feature_id, "hostConstraintId": host_id, "at": at }),
        );
        return None;
    }
    let eid = mint_entity_id(entity_list(feature), None, env.mint);
    push_point(feature, &eid, at);
    let cid = unique_constraint_id(constraint_list(feature), "dock", env.mint);
    if let Some(constraints) = feature.get_mut("constraints").and_then(Value::as_array_mut) {
        constraints.push(json!({
            "id": cid,
            "kind": "dock",
            "point": format!("${eid}xy"),
            "host": host_id,
        }));
    }
    Some(eid)
}

/// `applyAddPointAtIntersection`: a real point at a curve-curve contact,
/// pinned to every usable curve through it.
pub(super) fn add_point_at_intersection(
    doc: &mut Value,
    feature_id: &str,
    at: [f64; 2],
    curves: &[&str],
    env: &mut AddEnv,
) -> Result<Option<String>, Refusal> {
    if !at[0].is_finite() || !at[1].is_finite() {
        warn(
            env.warnings,
            "applyAddPointAtIntersection: ignoring non-finite location",
            json!({ "featureId": feature_id, "at": at }),
        );
        return Ok(None);
    }
    let Some(feature) = find_sketch_mut(doc, feature_id) else {
        return Ok(None);
    };
    materialize(feature, &["entities", "initial"]);
    let mut seen = BTreeSet::new();
    let mut loci: Vec<String> = Vec::new();
    for curve in curves {
        if !seen.insert(*curve) {
            continue;
        }
        let def = entity_list(feature)
            .iter()
            .filter_map(Value::as_object)
            .find(|row| row.get("id").and_then(Value::as_str) == Some(*curve));
        match def {
            Some(def) if def.get("kind").and_then(Value::as_str) != Some("point") => {
                loci.push((*curve).to_string())
            }
            _ => {}
        }
    }
    let eid = mint_entity_id(entity_list(feature), None, env.mint);
    push_point(feature, &eid, at);
    if loci.len() < 2 {
        return Ok(Some(eid));
    }
    for curve in loci {
        add_constraint(
            doc,
            feature_id,
            ConstraintAdd::plain(
                "coincident",
                vec![
                    format!("vertex:{feature_id}:{eid}:xy"),
                    format!("entity:{feature_id}:{curve}"),
                ],
            ),
            env,
        )?;
    }
    Ok(Some(eid))
}

/// `_resolveInferredTargets`: every `dock:`/`isect:` handle replaced by the
/// vertex ref of the point it materializes. None drops the pick: a dock
/// handle whose host can no longer give a point.
pub(super) fn resolve_inferred_targets(
    doc: &mut Value,
    feature_id: &str,
    targets: &[String],
    env: &mut AddEnv,
) -> Result<Option<Vec<String>>, Refusal> {
    if !targets
        .iter()
        .any(|t| t.starts_with("dock:") || t.starts_with("isect:"))
    {
        return Ok(Some(targets.to_vec()));
    }
    if find_sketch(doc, feature_id).is_none() {
        return Ok(Some(targets.to_vec()));
    }
    let mut resolved = Vec::with_capacity(targets.len());
    for target in targets {
        let parts: Vec<&str> = target.split(':').collect();
        if target.starts_with("dock:") {
            let fid = parts[1];
            let host = parts[2..].join(":");
            let at = find_sketch(doc, feature_id)
                .and_then(|feature| dock_location_of(feature, &host))
                .unwrap_or([0.0, 0.0]);
            let Some(pid) = add_dock(doc, fid, at, &host, env) else {
                return Ok(None);
            };
            resolved.push(format!("vertex:{fid}:{pid}:xy"));
            continue;
        }
        if target.starts_with("isect:") {
            let fid = parts[1];
            let at = [
                js_parse_float(parts.get(2).copied()),
                js_parse_float(parts.get(3).copied()),
            ];
            let curves = parts.get(4..).unwrap_or(&[]);
            match add_point_at_intersection(doc, fid, at, curves, env)? {
                Some(pid) => resolved.push(format!("vertex:{fid}:{pid}:xy")),
                None => resolved.push(target.clone()),
            }
            continue;
        }
        resolved.push(target.clone());
    }
    Ok(Some(resolved))
}
