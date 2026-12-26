//! The sketch family: the entity and constraint reducers on a sketch feature.
//!
//! A sketch's authored geometry lives in three lazily-created containers
//! (`entities`, `initial`, `constraints`). Every reducer here treats a missing
//! container as empty, the way the TypeScript appliers did, and writes only the
//! keys the mutation names.

use serde_json::{Map, Value};

use doc_core::refusal::Refusal;

use crate::load::tables::{is_dimension_constraint_kind, is_drivable_constraint_kind};
use crate::mutations::names::{
    driving_sibling_references_name, name_problem, rewrite_expression_name, NameOwner,
};
use crate::mutations::{round_stored, ConstraintValue};

pub(crate) mod add_constraint;
#[cfg(test)]
mod add_constraint_tests;
mod angle;
#[cfg(test)]
mod angle_tests;
mod constraint_problems;
// ─── copies and imports (mirror, pattern, paste, DXF, text) ───
#[cfg(test)]
mod construction_tests;
pub(crate) mod copy_math;
#[cfg(test)]
mod copy_tests;
pub(crate) mod dangling;
pub(crate) mod delete;
#[cfg(test)]
mod delete_tests;
mod dependencies;
pub(crate) mod fit_spline;
pub(crate) mod freeze;
pub(crate) mod geometry;
pub(crate) mod ids;
pub(crate) mod import;
mod inferred_points;
pub(crate) mod mirror;
pub(crate) mod paste;
pub(crate) mod pattern;
pub(crate) mod projection;
#[cfg(test)]
mod projection_tests;
pub(crate) mod registry;
#[cfg(test)]
mod ts_parity_tests;
// ─── sketch: sugar (rectangles, n-gon, three-point arc, offset) ───
pub(crate) mod offset;
pub(crate) mod sugar;
#[cfg(test)]
mod sugar_tests;
// ─── sketch: piece rewrites (split, trim, extend, fillet) ───
pub(crate) mod extend;
pub(crate) mod fillet;
pub(crate) mod fillet_geometry;
#[cfg(test)]
mod piece_tests;
pub(crate) mod pieces;
pub(crate) mod split;
pub(crate) mod trim;
use geometry::{
    entity_param_count, entity_size_problem, param, scale_entity_params, write_param, Handles,
};

use crate::mutations::IdMint;

/// Create exactly the named lazily-created containers (`entities`, `initial`,
/// `constraints`) a reducer is about to write; an unrequested empty one would
/// show up in the serialized document. A falsy stored value is replaced, as the
/// JavaScript `if (!feature.x)` guard did.
pub(crate) fn materialize(feature: &mut Map<String, Value>, lists: &[&str]) {
    for list in lists {
        let falsy = match feature.get(*list) {
            None | Some(Value::Null) | Some(Value::Bool(false)) => true,
            Some(Value::Number(n)) => n.as_f64() == Some(0.0),
            Some(Value::String(text)) => text.is_empty(),
            _ => false,
        };
        if falsy {
            let empty = if *list == "initial" {
                Value::Object(Map::new())
            } else {
                Value::Array(Vec::new())
            };
            feature.insert((*list).to_string(), empty);
        }
    }
}

/// `applyAddEntity` for every kind but `fit_spline`: a seed row and its
/// rounded params. Returns the entity id, or None for a refused seed (a
/// non-finite or degenerate one is refused before any container is created).
/// The single-entity size dimension (`dimensions: true`) is authored by the
/// caller through `add_constraint` with the returned id.
pub(crate) fn add_entity(
    doc: &mut Value,
    feature_id: &str,
    kind: &str,
    params: &[f64],
    entity_id: Option<&str>,
    construction: bool,
    mint: &mut IdMint,
) -> Option<String> {
    if params.iter().any(|value| !value.is_finite()) {
        return None;
    }
    if entity_size_problem(kind, params).is_some() {
        return None;
    }
    let feature = find_sketch_mut(doc, feature_id)?;
    materialize(feature, &["entities", "initial"]);
    let entities = feature.get("entities").and_then(Value::as_array);
    let eid = ids::mint_entity_id(entities.map_or(&[][..], Vec::as_slice), entity_id, mint);
    let mut row = Map::new();
    row.insert("id".to_string(), Value::from(eid.clone()));
    row.insert("kind".to_string(), Value::from(kind));
    if construction {
        row.insert("construction".to_string(), Value::Bool(true));
    }
    if let Some(entities) = feature.get_mut("entities").and_then(Value::as_array_mut) {
        entities.push(Value::Object(row));
    }
    let stored: Vec<Value> = params
        .iter()
        .map(|value| crate::mutations::defs::num(round_stored(*value)))
        .collect();
    if let Some(initial) = feature.get_mut("initial").and_then(Value::as_object_mut) {
        initial.insert(eid.clone(), Value::Array(stored));
    }
    Some(eid)
}

/// One sketch feature by id, requiring the row to be a sketch: a stale id that
/// names another feature must behave like a missing one. The first id match
/// decides, as `findSketchFeature` did, so a later sketch under a duplicated id
/// is never reached.
pub(crate) fn find_sketch<'a>(doc: &'a Value, feature_id: &str) -> Option<&'a Map<String, Value>> {
    doc.get("features")?
        .as_array()?
        .iter()
        .filter_map(Value::as_object)
        .find(|feature| feature.get("id").and_then(Value::as_str) == Some(feature_id))
        .filter(|feature| feature.get("kind").and_then(Value::as_str) == Some("sketch"))
}

/// The mutable spelling of `find_sketch`.
pub(crate) fn find_sketch_mut<'a>(
    doc: &'a mut Value,
    feature_id: &str,
) -> Option<&'a mut Map<String, Value>> {
    doc.get_mut("features")?
        .as_array_mut()?
        .iter_mut()
        .filter_map(Value::as_object_mut)
        .find(|feature| feature.get("id").and_then(Value::as_str) == Some(feature_id))
        .filter(|feature| feature.get("kind").and_then(Value::as_str) == Some("sketch"))
}

/// The authored constraint list, when the feature already carries one.
pub(crate) fn constraints_of(feature: &Map<String, Value>) -> Option<&Vec<Value>> {
    feature.get("constraints").and_then(Value::as_array)
}

/// Flip a boolean flag the way the TypeScript applier spelled it: an absent or
/// falsy flag becomes `true`, a present truthful flag is deleted (never stored
/// as `false`).
fn flip_flag(row: &mut Map<String, Value>, key: &str) {
    // JavaScript truthiness: a hand-edited `1` or `"yes"` counts as on.
    let on = match row.get(key) {
        None | Some(Value::Null) => false,
        Some(Value::Bool(flag)) => *flag,
        Some(Value::Number(n)) => n.as_f64().is_some_and(|n| n != 0.0 && !n.is_nan()),
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Array(_) | Value::Object(_)) => true,
    };
    if on {
        row.shift_remove(key);
    } else {
        row.insert(key.to_string(), Value::Bool(true));
    }
}

/// `applyToggleConstruction`: whole entities and face-projection wires.
///
/// A face projection has no member rows and its flag lives on the constraint,
/// whole wire: a target naming any one member (or the constraint id) flips the
/// projection once, so two members of one wire in a step cannot cancel.
pub(crate) fn toggle_construction(doc: &mut Value, targets: &[String]) {
    // Preserve the target order of first appearance, as the JS object did.
    let mut by_feature: Vec<(String, Vec<String>)> = Vec::new();
    for target in targets {
        let parts: Vec<&str> = target.split(':').collect();
        if parts.first() != Some(&"entity") || parts.len() < 3 {
            continue;
        }
        let feature_id = parts[1];
        let entity_id = parts[2];
        match by_feature.iter_mut().find(|(held, _)| held == feature_id) {
            Some((_, ids)) => ids.push(entity_id.to_string()),
            None => by_feature.push((feature_id.to_string(), vec![entity_id.to_string()])),
        }
    }
    for (feature_id, ids) in by_feature {
        let Some(feature) = find_sketch_mut(doc, &feature_id) else {
            continue;
        };
        if let Some(constraints) = feature.get_mut("constraints").and_then(Value::as_array_mut) {
            for constraint in constraints.iter_mut().filter_map(Value::as_object_mut) {
                if constraint.get("kind").and_then(Value::as_str) != Some("projection")
                    || constraint.contains_key("target")
                {
                    continue;
                }
                let names_it = constraint
                    .get("id")
                    .and_then(Value::as_str)
                    .is_some_and(|id| ids.iter().any(|target| target == id))
                    || constraint
                        .get("members")
                        .and_then(Value::as_object)
                        .is_some_and(|members| {
                            members
                                .values()
                                .filter_map(Value::as_str)
                                .any(|id| ids.iter().any(|target| target == id))
                        });
                if names_it {
                    flip_flag(constraint, "construction");
                }
            }
        }
        if let Some(entities) = feature.get_mut("entities").and_then(Value::as_array_mut) {
            for entity in entities.iter_mut().filter_map(Value::as_object_mut) {
                let named = entity
                    .get("id")
                    .and_then(Value::as_str)
                    .is_some_and(|id| ids.iter().any(|target| target == id));
                if named {
                    flip_flag(entity, "construction");
                }
            }
        }
    }
}

/// `applySetConstraintPos`: both coordinates are stored on the document grid.
/// An angle label dropped in the other wedge pair also flips its `supplement`
/// flag and restates its value, so theta and the geometry stay put.
pub(crate) fn set_constraint_pos(
    doc: &mut Value,
    feature_id: &str,
    constraint_id: &str,
    pos: [f64; 2],
) {
    if !pos[0].is_finite() || !pos[1].is_finite() {
        return;
    }
    // Dropping an angle label in the other wedge pair is the one moment the
    // geometry decides the wedge: the user points at it on screen.
    let flip = find_sketch(doc, feature_id).and_then(|feature| {
        let constraint = constraint_row(feature, constraint_id)?;
        angle::label_drop_flip(constraint, feature, pos)
    });
    let Some(feature) = find_sketch_mut(doc, feature_id) else {
        return;
    };
    let Some(constraint) = constraint_row_mut(feature, constraint_id) else {
        return;
    };
    if let Some(flip) = flip {
        if let Some(value) = flip.value {
            constraint.insert("value".to_string(), value);
        }
        if flip.supplement {
            constraint.insert("supplement".to_string(), Value::Bool(true));
        } else {
            constraint.shift_remove("supplement");
        }
    }
    constraint.insert(
        "pos".to_string(),
        Value::Array(vec![
            crate::mutations::defs::num(round_stored(pos[0])),
            crate::mutations::defs::num(round_stored(pos[1])),
        ]),
    );
}

/// `applySetConstraintSign`: normalized to +1/-1 so a stray magnitude can never
/// leak into the residual scaling.
pub(crate) fn set_constraint_sign(
    doc: &mut Value,
    feature_id: &str,
    constraint_id: &str,
    sign: f64,
) {
    let Some(feature) = find_sketch_mut(doc, feature_id) else {
        return;
    };
    let Some(constraints) = feature.get_mut("constraints").and_then(Value::as_array_mut) else {
        return;
    };
    let Some(constraint) = constraints
        .iter_mut()
        .filter_map(Value::as_object_mut)
        .find(|row| row.get("id").and_then(Value::as_str) == Some(constraint_id))
    else {
        return;
    };
    constraint.insert(
        "sign".to_string(),
        Value::from(if sign < 0.0 { -1 } else { 1 }),
    );
}

/// The dimension value floor: a radius (or a diameter's radius) at or below
/// `TOL_TOPOLOGY_MERGE` encloses no area. The drive refuses the same value
/// through the same rule, so a UI edit and an authored step agree.
const ENTITY_SIZE_FLOOR: f64 = 1e-5;

fn point_distance_zero_problem(kind: &str, value: f64) -> bool {
    kind == "point_distance" && round_stored(value) == 0.0
}

fn dimension_size_problem(kind: &str, value: f64) -> bool {
    match kind {
        "radius" => value <= ENTITY_SIZE_FLOOR,
        "diameter" => value / 2.0 <= ENTITY_SIZE_FLOOR,
        _ => false,
    }
}

/// A length is an unsigned size: the editor's value rule already refuses a
/// negative one, and the reducer no-ops it so a script cannot author the same
/// impossible row.
fn length_negative_problem(kind: &str, value: f64) -> bool {
    kind == "length" && value < 0.0
}

/// The write-time rules a constant value can fail. A non-constant expression
/// (`evaluated()` is None) is left to the solve.
fn constraint_value_problem(kind: &str, value: &ConstraintValue) -> bool {
    let Some(evaluated) = value.evaluated() else {
        return false;
    };
    point_distance_zero_problem(kind, evaluated)
        || dimension_size_problem(kind, evaluated)
        || length_negative_problem(kind, evaluated)
}

fn constraint_row<'a>(
    feature: &'a Map<String, Value>,
    constraint_id: &str,
) -> Option<&'a Map<String, Value>> {
    constraints_of(feature)?
        .iter()
        .filter_map(Value::as_object)
        .find(|row| row.get("id").and_then(Value::as_str) == Some(constraint_id))
}

fn constraint_row_mut<'a>(
    feature: &'a mut Map<String, Value>,
    constraint_id: &str,
) -> Option<&'a mut Map<String, Value>> {
    feature
        .get_mut("constraints")?
        .as_array_mut()?
        .iter_mut()
        .filter_map(Value::as_object_mut)
        .find(|row| row.get("id").and_then(Value::as_str) == Some(constraint_id))
}

/// `applySetConstraintValue`: a number is stored on the document grid; an
/// expression string is stored as typed. An angle stores the number its label
/// shows and keeps its `supplement` flag, so a live edit types into the same
/// wedge however far the geometry has moved since. A constant string the write
/// rules refuse is a no-op, exactly as its number would be; a variable string
/// is left to the solve.
///
/// `rescale_about` is the placement value box's one extra fact: the sketch-local
/// centre a first length dimension may scale the whole sketch about before the
/// value is written. The reducer answers the factor it applied (None for a
/// plain write), so the editor's camera can follow without recomputing the
/// eligibility. Absent (MCP, a label edit, every script) the write is exactly
/// the old one.
pub(crate) fn set_constraint_value(
    doc: &mut Value,
    feature_id: &str,
    constraint_id: &str,
    value: &ConstraintValue,
    rescale_about: Option<[f64; 2]>,
) -> Result<Option<f64>, Refusal> {
    let Some(feature) = find_sketch(doc, feature_id) else {
        return Ok(None);
    };
    let Some(constraint) = constraint_row(feature, constraint_id) else {
        return Ok(None);
    };
    let kind = constraint.get("kind").and_then(Value::as_str).unwrap_or("");
    if constraint_value_problem(kind, value) {
        return Ok(None);
    }
    // An angle stores the number its label shows; its authored `supplement`
    // flag, never the geometry, says which wedge that is, so it stays as is.
    let Some(stored) = value.stored_json() else {
        return Ok(None);
    };
    let scaled = match rescale_about {
        Some(centre) => first_dimension_factor(doc, feature_id, constraint_id, kind, value)
            .filter(|factor| scale_sketch_about(doc, feature_id, constraint_id, centre, *factor)),
        None => None,
    };
    let Some(feature) = find_sketch_mut(doc, feature_id) else {
        return Ok(None);
    };
    if let Some(constraint) = constraint_row_mut(feature, constraint_id) {
        constraint.insert("value".to_string(), stored);
    }
    Ok(scaled)
}

/// The dimensions whose value is a length. An angle carries no size, so it
/// never scales and never counts as "the sketch is dimensioned".
const FIRST_DIMENSION_KINDS: [&str; 8] = [
    "length",
    "radius",
    "diameter",
    "point_distance",
    "point_distance_x",
    "point_distance_y",
    "line_distance",
    "radius_difference",
];

/// The feature kinds an otherwise unreferenced document may hold: reference
/// geometry and variables, none of which has a size the sketch could borrow.
fn is_reference_feature_kind(kind: &str) -> bool {
    matches!(kind, "origin" | "plane" | "variable")
}

/// A stored dimension value as a number, evaluating a constant expression the
/// same way the write-time rules do. None for a missing value or a variable.
fn stored_value_number(row: &Map<String, Value>) -> Option<f64> {
    match row.get("value")? {
        Value::Number(number) => number.as_f64(),
        Value::String(text) => {
            let evaluated = crate::load::eval::eval_expr(text);
            evaluated.is_finite().then_some(evaluated)
        }
        _ => None,
    }
}

/// The factor a `rescale_about` write would apply, or None when the sketch does
/// not qualify. All four conditions must hold: this is the sketch's only driving
/// length dimension, the sketch holds no external size (a projection) and no
/// deliberate freeze, every other document feature is reference geometry or a
/// variable, and the factor is a usable non-1 number.
fn first_dimension_factor(
    doc: &Value,
    feature_id: &str,
    constraint_id: &str,
    kind: &str,
    value: &ConstraintValue,
) -> Option<f64> {
    if !FIRST_DIMENSION_KINDS.contains(&kind) {
        return None;
    }
    let feature = find_sketch(doc, feature_id)?;
    let constraints = constraints_of(feature)?;
    let target = constraints
        .iter()
        .filter_map(Value::as_object)
        .find(|row| row.get("id").and_then(Value::as_str) == Some(constraint_id))?;
    if target.get("driven").and_then(Value::as_bool) == Some(true) {
        return None;
    }
    for row in constraints.iter().filter_map(Value::as_object) {
        let row_kind = row.get("kind").and_then(Value::as_str).unwrap_or("");
        if row_kind == "projection" || row_kind == "fixed" {
            return None;
        }
        let is_target = row.get("id").and_then(Value::as_str) == Some(constraint_id);
        let driving = row.get("driven").and_then(Value::as_bool) != Some(true);
        if !is_target && driving && FIRST_DIMENSION_KINDS.contains(&row_kind) {
            return None;
        }
    }
    for feature in doc.get("features").and_then(Value::as_array)? {
        let Some(id) = feature.get("id").and_then(Value::as_str) else {
            continue;
        };
        if id == feature_id {
            continue;
        }
        let other_kind = feature.get("kind").and_then(Value::as_str).unwrap_or("");
        if !is_reference_feature_kind(other_kind) {
            return None;
        }
    }
    let previous = stored_value_number(target)?;
    let next = value.evaluated()?;
    if previous <= 0.0 || next <= 0.0 {
        return None;
    }
    let factor = next / previous;
    (factor.is_finite() && factor > 0.0 && factor != 1.0).then_some(factor)
}

/// Scale every entity and the just-placed row's length fields by `factor` about
/// the sketch-local `centre`. False leaves the sketch untouched: an entity kind
/// without a layout is a caller-visible refusal to scale, never a partial one.
fn scale_sketch_about(
    doc: &mut Value,
    feature_id: &str,
    constraint_id: &str,
    centre: [f64; 2],
    factor: f64,
) -> bool {
    let Some(feature) = find_sketch(doc, feature_id) else {
        return false;
    };
    let entities = feature
        .get("entities")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let initial = feature
        .get("initial")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let mut scaled_entities: Vec<(String, Vec<Value>)> = Vec::new();
    for row in &entities {
        let Some(row) = row.as_object() else {
            continue;
        };
        let (Some(id), Some(kind)) = (
            row.get("id").and_then(Value::as_str),
            row.get("kind").and_then(Value::as_str),
        ) else {
            continue;
        };
        // A missing block is seeded the way the lowering seeds it: zeros in the
        // kind's fixed layout. A fit spline's block is its authored point list,
        // so a missing one cannot be reconstructed and the write stays plain.
        let numbers = match initial.get(id).and_then(Value::as_array) {
            Some(params) => match params
                .iter()
                .map(Value::as_f64)
                .collect::<Option<Vec<f64>>>()
            {
                Some(numbers) => numbers,
                None => return false,
            },
            None => match entity_param_count(kind) {
                Some(count) => vec![0.0; count],
                None => return false,
            },
        };
        let handles = Handles::from_str(row.get("handles").and_then(Value::as_str));
        let Some(scaled) =
            scale_entity_params(kind, numbers.len(), handles, &numbers, centre, factor)
        else {
            return false;
        };
        // One non-finite coordinate is an all-or-nothing failure: writing a
        // null into `initial` would corrupt the sketch rather than skip a scale.
        if scaled.iter().any(|value| !value.is_finite()) {
            return false;
        }
        let stored = scaled
            .iter()
            .map(|value| crate::mutations::defs::num(round_stored(*value)))
            .collect();
        scaled_entities.push((id.to_string(), stored));
    }
    // The just-placed row's length fields are computed before any write so the
    // whole scale is all-or-nothing: `pos` is anchor-relative (so it scales
    // without the centre and keeps the label where it was drawn relative to the
    // geometry), while `x`/`y` are sketch-local coordinates and move about it.
    let target = constraint_row(feature, constraint_id);
    let new_pos = target
        .and_then(|row| row.get("pos").and_then(Value::as_array))
        .filter(|pos| pos.len() == 2)
        .and_then(|pos| {
            let x = pos[0].as_f64()?;
            let y = pos[1].as_f64()?;
            Some([factor * x, factor * y])
        });
    let new_x = target
        .and_then(|row| row.get("x").and_then(Value::as_f64))
        .map(|value| centre[0] + factor * (value - centre[0]));
    let new_y = target
        .and_then(|row| row.get("y").and_then(Value::as_f64))
        .map(|value| centre[1] + factor * (value - centre[1]));
    let finite = new_pos
        .iter()
        .flatten()
        .chain(new_x.iter())
        .chain(new_y.iter())
        .all(|value| value.is_finite());
    if !finite {
        return false;
    }
    let Some(feature) = find_sketch_mut(doc, feature_id) else {
        return false;
    };
    if let Some(initial) = feature.get_mut("initial").and_then(Value::as_object_mut) {
        for (id, params) in scaled_entities {
            initial.insert(id, Value::Array(params));
        }
    }
    if let Some(constraint) = constraint_row_mut(feature, constraint_id) {
        if let Some(pos) = new_pos {
            constraint.insert(
                "pos".to_string(),
                Value::Array(
                    pos.iter()
                        .map(|value| crate::mutations::defs::num(round_stored(*value)))
                        .collect(),
                ),
            );
        }
        for (field, value) in [("x", new_x), ("y", new_y)] {
            if let Some(value) = value {
                constraint.insert(
                    field.to_string(),
                    crate::mutations::defs::num(round_stored(value)),
                );
            }
        }
    }
    true
}

/// `applySetConstraintDriven`: flip a dimension between a driver and a
/// reference measurement. Every refusal happens before a write, so a caller
/// never sees a half step.
pub(crate) fn set_constraint_driven(
    doc: &mut Value,
    feature_id: &str,
    constraint_id: &str,
    driven: bool,
    value: Option<f64>,
) -> Result<(), Refusal> {
    let Some(feature) = find_sketch(doc, feature_id) else {
        return Ok(());
    };
    let Some(constraint) = constraint_row(feature, constraint_id) else {
        return Ok(());
    };
    let kind = constraint.get("kind").and_then(Value::as_str).unwrap_or("");
    if !is_drivable_constraint_kind(kind) {
        return Err(Refusal::refused(format!(
            "set_constraint_driven: {kind} cannot be driven; only dimension constraints can measure without constraining"
        )));
    }
    if driven {
        // A driven value exists only after the solve, so a dimension of this
        // sketch that reads the name would lose its own value. Later features
        // read the measurement and do not hold the row.
        let name = constraint
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        if !name.is_empty() && driving_sibling_references_name(feature, constraint_id, name) {
            return Err(Refusal::refused(format!(
                "\"{name}\" is used by another dimension in this sketch; remove that reference before making it driven"
            )));
        }
        let Some(feature) = find_sketch_mut(doc, feature_id) else {
            return Ok(());
        };
        if let Some(constraint) = constraint_row_mut(feature, constraint_id) {
            constraint.insert("driven".to_string(), Value::Bool(true));
            if let Some(value) = value.filter(|value| value.is_finite()) {
                constraint.insert(
                    "value".to_string(),
                    crate::mutations::defs::num(round_stored(value)),
                );
            }
        }
        return Ok(());
    }
    let Some(value) = value else {
        let Some(feature) = find_sketch_mut(doc, feature_id) else {
            return Ok(());
        };
        if let Some(constraint) = constraint_row_mut(feature, constraint_id) {
            constraint.shift_remove("driven");
        }
        return Ok(());
    };
    if !value.is_finite() {
        return Ok(());
    }
    // The value is the measurement the label shows in its flagged wedge, so it
    // is stored as is and the flag stays.
    let Some(feature) = find_sketch_mut(doc, feature_id) else {
        return Ok(());
    };
    if let Some(constraint) = constraint_row_mut(feature, constraint_id) {
        constraint.shift_remove("driven");
        constraint.insert(
            "value".to_string(),
            crate::mutations::defs::num(round_stored(value)),
        );
    }
    Ok(())
}

/// `set_constraint_name`: give a dimension an optional expression name, or
/// clear it with null/empty. Renaming rewrites every expression that names the
/// old name in the same mutation; clearing a still-referenced name is refused
/// by the shared name rule. Refusals happen before any write.
pub(crate) fn set_constraint_name(
    doc: &mut Value,
    feature_id: &str,
    constraint_id: &str,
    name: Option<&str>,
) -> Result<(), Refusal> {
    let Some(feature) = find_sketch(doc, feature_id) else {
        return Ok(());
    };
    let Some(constraint) = constraint_row(feature, constraint_id) else {
        return Ok(());
    };
    let kind = constraint.get("kind").and_then(Value::as_str).unwrap_or("");
    if !is_dimension_constraint_kind(kind) {
        return Err(Refusal::refused(format!(
            "set_constraint_name: {kind} cannot be named; only dimension constraints can carry a name"
        )));
    }
    let old_name = constraint
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|old| !old.is_empty())
        .map(str::to_string);
    let trimmed = name.map(str::trim).unwrap_or("");
    if let Some(problem) = name_problem(
        doc,
        NameOwner::Dimension {
            feature_id,
            constraint_id,
        },
        trimmed,
    ) {
        return Err(Refusal::refused(problem));
    }
    let Some(feature) = find_sketch_mut(doc, feature_id) else {
        return Ok(());
    };
    if let Some(constraint) = constraint_row_mut(feature, constraint_id) {
        if trimmed.is_empty() {
            constraint.shift_remove("name");
        } else {
            constraint.insert("name".to_string(), Value::String(trimmed.to_string()));
        }
    }
    if let Some(old) = old_name {
        if !trimmed.is_empty() && old != trimmed {
            rewrite_expression_name(doc, &old, trimmed);
        }
    }
    Ok(())
}

/// One moved element of a group drag: the whole entity (`vertexKey: 'edge'`)
/// or a single point of it.
#[derive(Clone, Debug, PartialEq, serde::Deserialize, serde::Serialize)]
#[cfg_attr(test, derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DragMember {
    pub entity_id: String,
    pub vertex_key: String,
}

/// The authored geometry and row of one entity, looked up before the params
/// block is borrowed mutably.
struct EntityShape {
    kind: String,
    handles: Option<geometry::Handles>,
}

fn entity_shape(feature: &Map<String, Value>, entity_id: &str) -> Option<EntityShape> {
    let entity = feature
        .get("entities")?
        .as_array()?
        .iter()
        .filter_map(Value::as_object)
        .find(|row| row.get("id").and_then(Value::as_str) == Some(entity_id))?;
    Some(EntityShape {
        kind: entity.get("kind").and_then(Value::as_str)?.to_string(),
        handles: geometry::Handles::from_str(entity.get("handles").and_then(Value::as_str)),
    })
}

fn finite_point(point: [f64; 2]) -> bool {
    point[0].is_finite() && point[1].is_finite()
}

fn params_f64(params: &[Value]) -> Vec<f64> {
    params
        .iter()
        .map(|value| value.as_f64().unwrap_or(0.0))
        .collect()
}

/// `applyMoveVertex`: one point dropped onto a position. The frame is baked
/// first, then the named point is teleported onto the drop.
pub(crate) fn move_vertex(
    doc: &mut Value,
    feature_id: &str,
    entity_id: &str,
    vertex_key: &str,
    to: [f64; 2],
    solved: Option<&Map<String, Value>>,
) {
    let Some(feature) = find_sketch_mut(doc, feature_id) else {
        return;
    };
    if !feature.get("initial").is_some_and(Value::is_object) {
        return;
    }
    // Broken pointer math upstream; round(NaN) would persist the poison.
    if !finite_point(to) {
        return;
    }
    // The frame is adopted even when the named row is gone, as TypeScript did.
    geometry::adopt_solved_frame(feature, solved);
    let Some(shape) = entity_shape(feature, entity_id) else {
        return;
    };
    let Some(params) = feature
        .get_mut("initial")
        .and_then(Value::as_object_mut)
        .and_then(|initial| initial.get_mut(entity_id))
        .and_then(Value::as_array_mut)
    else {
        return;
    };
    if let Some((xi, yi)) =
        geometry::vertex_pair(&shape.kind, params.len(), shape.handles, vertex_key)
    {
        write_param(params, xi, to[0]);
        write_param(params, yi, to[1]);
        return;
    }
    if shape.kind == "ellipse" && geometry::is_ellipse_axis_key(vertex_key) {
        let current = params_f64(params);
        // A short block reads NaN in TypeScript and the size check refuses it;
        // here it must not slice out of bounds.
        if current.len() < 5 {
            return;
        }
        let Some((a, b, theta)) = geometry::ellipse_axis_drag(&current[..5], vertex_key, to) else {
            return;
        };
        let candidate = [
            current[0],
            current[1],
            round_stored(a),
            round_stored(b),
            round_stored(theta),
        ];
        if entity_size_problem("ellipse", &candidate).is_some() {
            return;
        }
        write_param(params, 2, candidate[2]);
        write_param(params, 3, candidate[3]);
        write_param(params, 4, candidate[4]);
        return;
    }
    if shape.kind == "arc" {
        let current = params_f64(params);
        if current.len() < 5 {
            return;
        }
        let Some((ai, radius, angle)) = geometry::arc_endpoint_drag(&current[..5], vertex_key, to)
        else {
            return;
        };
        let mut candidate = current.clone();
        candidate[2] = round_stored(radius);
        candidate[ai] = round_stored(angle);
        if entity_size_problem("arc", &candidate).is_some() {
            return;
        }
        write_param(params, 2, candidate[2]);
        write_param(params, ai, candidate[ai]);
    }
}

/// `applyMoveEntity`: translate every coordinate pair of one entity.
pub(crate) fn move_entity(
    doc: &mut Value,
    feature_id: &str,
    entity_id: &str,
    delta: [f64; 2],
    solved: Option<&Map<String, Value>>,
) {
    let Some(feature) = find_sketch_mut(doc, feature_id) else {
        return;
    };
    if !feature.get("initial").is_some_and(Value::is_object) {
        return;
    }
    if geometry::held_entity_ids(feature).contains(entity_id) {
        return;
    }
    if !finite_point(delta) {
        return;
    }
    // An adopted frame already carries the translate, so it returns before the
    // entity is even looked up.
    if geometry::adopt_solved_frame(feature, solved) {
        return;
    }
    if delta[0] == 0.0 && delta[1] == 0.0 {
        return;
    }
    let Some(shape) = entity_shape(feature, entity_id) else {
        // A face member has no entity row, so its whole-entity move only has
        // the projection cast to persist through.
        translate_cast_member(feature, entity_id, delta);
        return;
    };
    let Some(params) = feature
        .get_mut("initial")
        .and_then(Value::as_object_mut)
        .and_then(|initial| initial.get_mut(entity_id))
        .and_then(Value::as_array_mut)
    else {
        return;
    };
    let Some(pairs) = geometry::coord_pairs(&shape.kind, params.len(), shape.handles) else {
        return;
    };
    for (xi, yi) in pairs {
        let x = param(params, xi) + delta[0];
        let y = param(params, yi) + delta[1];
        write_param(params, xi, x);
        write_param(params, yi, y);
    }
}

/// Translate a face projection's cast member by `delta`. The member has no
/// entity row, so this is the headless whole-entity move's only storage.
fn translate_cast_member(feature: &mut Map<String, Value>, entity_id: &str, delta: [f64; 2]) {
    let Some(constraints) = feature.get_mut("constraints").and_then(Value::as_array_mut) else {
        return;
    };
    for constraint in constraints.iter_mut().filter_map(Value::as_object_mut) {
        if constraint.get("kind").and_then(Value::as_str) != Some("projection") {
            continue;
        }
        let Some(token) = constraint
            .get("members")
            .and_then(Value::as_object)
            .and_then(|members| {
                members
                    .iter()
                    .find(|(_, member)| member.as_str() == Some(entity_id))
                    .map(|(token, _)| token.clone())
            })
        else {
            continue;
        };
        let Some(row) = constraint
            .get_mut("cast")
            .and_then(Value::as_object_mut)
            .and_then(|cast| cast.get_mut(&token))
            .and_then(Value::as_object_mut)
        else {
            continue;
        };
        let Some(kind) = row.get("kind").and_then(Value::as_str).map(str::to_string) else {
            continue;
        };
        let Some(params) = row.get_mut("params").and_then(Value::as_array_mut) else {
            continue;
        };
        let Some(pairs) = geometry::coord_pairs(&kind, params.len(), None) else {
            continue;
        };
        for (xi, yi) in pairs {
            let x = param(params, xi) + delta[0];
            let y = param(params, yi) + delta[1];
            write_param(params, xi, x);
            write_param(params, yi, y);
        }
        return;
    }
}

/// One resolved group member: the entity it edits and, for a point member, the
/// pair its own params block carries.
struct ResolvedMember {
    entity_id: String,
    vertex_key: String,
    point: Option<(usize, usize)>,
}

fn resolve_group_member(
    feature: &Map<String, Value>,
    member: &DragMember,
) -> Result<ResolvedMember, Refusal> {
    let shape = entity_shape(feature, &member.entity_id).filter(|_| {
        feature
            .get("initial")
            .and_then(Value::as_object)
            .is_some_and(|initial| {
                initial
                    .get(&member.entity_id)
                    .and_then(Value::as_array)
                    .is_some()
            })
    });
    let Some(shape) = shape else {
        return Err(Refusal::refused(format!(
            "move_sketch_group names no entity '{}' in this sketch",
            member.entity_id
        )));
    };
    let params_len = feature["initial"][&member.entity_id]
        .as_array()
        .map(Vec::len)
        .unwrap_or(0);
    let Some(_) = geometry::coord_pairs(&shape.kind, params_len, shape.handles) else {
        return Err(Refusal::refused(format!(
            "move_sketch_group cannot translate '{}': its kind has no coordinate pairs",
            member.entity_id
        )));
    };
    let point = if member.vertex_key == "edge" {
        None
    } else {
        geometry::vertex_pair(&shape.kind, params_len, shape.handles, &member.vertex_key)
    };
    Ok(ResolvedMember {
        entity_id: member.entity_id.clone(),
        vertex_key: member.vertex_key.clone(),
        point,
    })
}

/// `applyMoveSketchGroup`: every member translated in one mutation. Projected
/// and fixed members never move, and an unknown member refuses before any
/// write, so a release and a headless step agree.
pub(crate) fn move_sketch_group(
    doc: &mut Value,
    feature_id: &str,
    members: &[DragMember],
    delta: [f64; 2],
    solved: Option<&Map<String, Value>>,
) -> Result<(), Refusal> {
    let Some(feature) = find_sketch_mut(doc, feature_id) else {
        return Ok(());
    };
    if !feature.get("initial").is_some_and(Value::is_object) {
        return Ok(());
    }
    if !finite_point(delta) {
        return Ok(());
    }
    let held = geometry::held_entity_ids(feature);
    let mut resolved = Vec::new();
    for member in members {
        if held.contains(&member.entity_id) {
            continue;
        }
        resolved.push(resolve_group_member(feature, member)?);
    }
    if geometry::adopt_solved_frame(feature, solved) {
        return Ok(());
    }
    if delta[0] == 0.0 && delta[1] == 0.0 {
        return Ok(());
    }
    // A whole-entity effect applies once per entity however many of its points
    // were selected; a point member is skipped when its entity already moves
    // whole, and duplicate point members collapse by (entity, key).
    let mut whole: Vec<&str> = resolved
        .iter()
        .filter(|member| member.point.is_none())
        .map(|member| member.entity_id.as_str())
        .collect();
    whole.sort_unstable();
    whole.dedup();
    let mut moved_whole: Vec<&str> = Vec::new();
    let mut moved_points: Vec<(String, String)> = Vec::new();
    for member in &resolved {
        let is_whole = whole.contains(&member.entity_id.as_str());
        if is_whole {
            if moved_whole.contains(&member.entity_id.as_str()) {
                continue;
            }
            moved_whole.push(member.entity_id.as_str());
            let Some(shape) = entity_shape(feature, &member.entity_id) else {
                continue;
            };
            let Some(initial) = feature.get_mut("initial").and_then(Value::as_object_mut) else {
                return Ok(());
            };
            let Some(params) = initial
                .get_mut(&member.entity_id)
                .and_then(Value::as_array_mut)
            else {
                continue;
            };
            let Some(pairs) = geometry::coord_pairs(&shape.kind, params.len(), shape.handles)
            else {
                continue;
            };
            for (xi, yi) in pairs {
                let x = param(params, xi) + delta[0];
                let y = param(params, yi) + delta[1];
                write_param(params, xi, x);
                write_param(params, yi, y);
            }
            continue;
        }
        let key = (member.entity_id.clone(), member.vertex_key.clone());
        if moved_points.contains(&key) {
            continue;
        }
        moved_points.push(key);
        let Some((xi, yi)) = member.point else {
            continue;
        };
        let Some(initial) = feature.get_mut("initial").and_then(Value::as_object_mut) else {
            return Ok(());
        };
        let Some(params) = initial
            .get_mut(&member.entity_id)
            .and_then(Value::as_array_mut)
        else {
            continue;
        };
        let x = param(params, xi) + delta[0];
        let y = param(params, yi) + delta[1];
        write_param(params, xi, x);
        write_param(params, yi, y);
    }
    Ok(())
}

/// `applyResizeCircle`: a rim drag on a pinned centre changes the radius.
pub(crate) fn resize_circle(
    doc: &mut Value,
    feature_id: &str,
    entity_id: &str,
    radius: f64,
    solved: Option<&Map<String, Value>>,
) {
    let Some(feature) = find_sketch_mut(doc, feature_id) else {
        return;
    };
    if !feature.get("initial").is_some_and(Value::is_object) {
        return;
    }
    if !radius.is_finite() {
        return;
    }
    if entity_size_problem("circle", &[0.0, 0.0, radius]).is_some() {
        return;
    }
    // The frame is adopted even when the named row is gone: the other entities
    // still reflect the on-screen solve.
    geometry::adopt_solved_frame(feature, solved);
    let Some(shape) = entity_shape(feature, entity_id) else {
        return;
    };
    let Some(params) = feature
        .get_mut("initial")
        .and_then(Value::as_object_mut)
        .and_then(|initial| initial.get_mut(entity_id))
        .and_then(Value::as_array_mut)
    else {
        return;
    };
    if shape.kind == "circle" {
        write_param(params, 2, radius);
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::*;

    fn doc_with(constraints: Value, initial: Value, entities: Value) -> Value {
        json!({
            "features": [{
                "id": "Sketch1",
                "kind": "sketch",
                "initial": initial,
                "entities": entities,
                "constraints": constraints,
            }],
        })
    }

    fn constraint<'a>(doc: &'a Value, id: &str) -> &'a Value {
        doc["features"][0]["constraints"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["id"] == id)
            .unwrap()
    }

    #[test]
    fn toggle_flips_entity_and_face_projection_wire_once() {
        let mut doc = json!({
            "features": [{
                "id": "Sketch1",
                "kind": "sketch",
                "entities": [{ "id": "l1", "kind": "line" }],
                "constraints": [{
                    "id": "proj1",
                    "kind": "projection",
                    "members": { "0": "m1", "1": "m2" },
                }],
            }],
        });
        toggle_construction(
            &mut doc,
            &[
                "entity:Sketch1:l1".to_string(),
                "entity:Sketch1:m1".to_string(),
                "entity:Sketch1:m2".to_string(),
            ],
        );
        assert_eq!(doc["features"][0]["entities"][0]["construction"], true);
        assert_eq!(doc["features"][0]["constraints"][0]["construction"], true);
        toggle_construction(&mut doc, &["entity:Sketch1:l1".to_string()]);
        assert!(doc["features"][0]["entities"][0]
            .get("construction")
            .is_none());
    }

    #[test]
    fn toggle_leaves_an_edge_projection_alone() {
        let mut doc = json!({
            "features": [{
                "id": "Sketch1",
                "kind": "sketch",
                "constraints": [{
                    "id": "proj1",
                    "kind": "projection",
                    "target": "edge:1",
                    "construction": true,
                }],
            }],
        });
        toggle_construction(&mut doc, &["entity:Sketch1:proj1".to_string()]);
        assert_eq!(doc["features"][0]["constraints"][0]["construction"], true);
    }

    #[test]
    fn set_value_rounds_and_refuses_a_zero_distance() {
        let mut doc = doc_with(
            json!([{ "id": "c1", "kind": "point_distance", "value": 5 }]),
            json!({}),
            json!([]),
        );
        set_constraint_value(
            &mut doc,
            "Sketch1",
            "c1",
            &ConstraintValue::Number(0.000_000_4),
            None,
        )
        .unwrap();
        assert_eq!(constraint(&doc, "c1")["value"], 5);
        set_constraint_value(
            &mut doc,
            "Sketch1",
            "c1",
            &ConstraintValue::Number(2.123_456_789),
            None,
        )
        .unwrap();
        assert_eq!(constraint(&doc, "c1")["value"], 2.123_457);
    }

    #[test]
    fn set_value_stores_an_expression_as_typed_and_rounds_a_number() {
        let mut doc = doc_with(
            json!([{ "id": "c1", "kind": "length", "value": 10 }]),
            json!({ "l1": [0, 0, 10, 0] }),
            json!([{ "id": "l1", "kind": "line" }]),
        );
        set_constraint_value(
            &mut doc,
            "Sketch1",
            "c1",
            &ConstraintValue::Expr(" width/2 ".into()),
            None,
        )
        .unwrap();
        assert_eq!(constraint(&doc, "c1")["value"], "width/2");
        set_constraint_value(
            &mut doc,
            "Sketch1",
            "c1",
            &ConstraintValue::Number(42.50000001),
            None,
        )
        .unwrap();
        assert_eq!(constraint(&doc, "c1")["value"], 42.5);
        set_constraint_value(
            &mut doc,
            "Sketch1",
            "c1",
            &ConstraintValue::Expr("25.4*3".into()),
            None,
        )
        .unwrap();
        assert_eq!(constraint(&doc, "c1")["value"], "25.4*3");
        set_constraint_value(
            &mut doc,
            "Sketch1",
            "c1",
            &ConstraintValue::Expr("42".into()),
            None,
        )
        .unwrap();
        assert_eq!(constraint(&doc, "c1")["value"], 42);
        set_constraint_value(
            &mut doc,
            "Sketch1",
            "c1",
            &ConstraintValue::Expr("+5".into()),
            None,
        )
        .unwrap();
        assert_eq!(constraint(&doc, "c1")["value"], 5);
        set_constraint_value(
            &mut doc,
            "Sketch1",
            "c1",
            &ConstraintValue::Expr("1e3".into()),
            None,
        )
        .unwrap();
        assert_eq!(constraint(&doc, "c1")["value"], 1000);
    }

    #[test]
    fn set_value_refuses_a_constant_that_fails_the_size_rule_and_defers_a_variable() {
        let mut doc = doc_with(
            json!([
                { "id": "d", "kind": "point_distance", "value": 5 },
                { "id": "l", "kind": "length", "value": 10 },
            ]),
            json!({ "l1": [0, 0, 10, 0] }),
            json!([{ "id": "l1", "kind": "line" }]),
        );
        set_constraint_value(
            &mut doc,
            "Sketch1",
            "d",
            &ConstraintValue::Expr("0".into()),
            None,
        )
        .unwrap();
        assert_eq!(constraint(&doc, "d")["value"], 5);
        set_constraint_value(
            &mut doc,
            "Sketch1",
            "l",
            &ConstraintValue::Expr("-5".into()),
            None,
        )
        .unwrap();
        assert_eq!(constraint(&doc, "l")["value"], 10);
        set_constraint_value(
            &mut doc,
            "Sketch1",
            "l",
            &ConstraintValue::Number(-5.0),
            None,
        )
        .unwrap();
        assert_eq!(constraint(&doc, "l")["value"], 10);
        set_constraint_value(
            &mut doc,
            "Sketch1",
            "l",
            &ConstraintValue::Expr("width".into()),
            None,
        )
        .unwrap();
        assert_eq!(constraint(&doc, "l")["value"], "width");
    }

    // ─── the first dimension scales an unreferenced sketch ───

    fn rectangle_doc() -> Value {
        json!({
            "features": [{
                "id": "Sketch1",
                "kind": "sketch",
                "plane": "@builtin_plane_front",
                "entities": [
                    { "id": "bottom", "kind": "line" },
                    { "id": "right", "kind": "line" },
                    { "id": "top", "kind": "line" },
                    { "id": "left", "kind": "line" },
                ],
                "initial": {
                    "bottom": [0, 0, 31.7, 0],
                    "right": [31.7, 0, 31.7, 20],
                    "top": [31.7, 20, 0, 20],
                    "left": [0, 20, 0, 0],
                },
                "constraints": [
                    { "id": "c1", "kind": "coincident", "a": { "entity": "bottom", "point": "end" }, "b": { "entity": "right", "point": "start" } },
                    { "id": "c2", "kind": "coincident", "a": { "entity": "right", "point": "end" }, "b": { "entity": "top", "point": "start" } },
                    { "id": "c3", "kind": "coincident", "a": { "entity": "top", "point": "end" }, "b": { "entity": "left", "point": "start" } },
                    { "id": "c4", "kind": "coincident", "a": { "entity": "left", "point": "end" }, "b": { "entity": "bottom", "point": "start" } },
                    { "id": "c5", "kind": "horizontal", "target": { "entity": "bottom" } },
                    { "id": "c6", "kind": "vertical", "target": { "entity": "right" } },
                    { "id": "origin", "kind": "coincident", "a": { "entity": "bottom", "point": "start" }, "b": "@builtin_origin" },
                    { "id": "c9", "kind": "length", "target": { "entity": "bottom" }, "value": 31.7 },
                ],
            }],
        })
    }

    fn entity_params(doc: &Value, id: &str) -> Vec<f64> {
        doc["features"][0]["initial"][id]
            .as_array()
            .unwrap()
            .iter()
            .map(|value| value.as_f64().unwrap())
            .collect()
    }

    fn assert_close(actual: &[f64], expected: &[f64]) {
        assert_eq!(
            actual.len(),
            expected.len(),
            "length mismatch: {actual:?} vs {expected:?}"
        );
        for (index, (a, b)) in actual.iter().zip(expected).enumerate() {
            assert!(
                (a - b).abs() <= 1e-5,
                "param {index}: {a} is not {b} ({actual:?} vs {expected:?})"
            );
        }
    }

    #[test]
    fn the_first_length_dimension_scales_the_whole_rectangle_about_the_origin() {
        let mut doc = rectangle_doc();
        let factor = 300.0 / 31.7;
        let scaled = set_constraint_value(
            &mut doc,
            "Sketch1",
            "c9",
            &ConstraintValue::Number(300.0),
            Some([0.0, 0.0]),
        )
        .unwrap();
        assert!(scaled.is_some_and(|value| (value - factor).abs() < 1e-9));
        assert_close(&entity_params(&doc, "bottom"), &[0.0, 0.0, 300.0, 0.0]);
        assert_close(
            &entity_params(&doc, "right"),
            &[300.0, 0.0, 300.0, 20.0 * factor],
        );
        assert_close(
            &entity_params(&doc, "top"),
            &[300.0, 20.0 * factor, 0.0, 20.0 * factor],
        );
        assert_close(
            &entity_params(&doc, "left"),
            &[0.0, 20.0 * factor, 0.0, 0.0],
        );
        assert_eq!(constraint(&doc, "c9")["value"], 300);
    }

    #[test]
    fn a_first_radius_difference_scales_both_radii_and_its_value() {
        let mut doc = doc_with(
            json!([{ "id": "rd", "kind": "radius_difference", "value": 3, "a": "$c1", "b": "$c2" }]),
            json!({ "c1": [0, 0, 5], "c2": [10, 0, 2] }),
            json!([{ "id": "c1", "kind": "circle" }, { "id": "c2", "kind": "circle" }]),
        );
        let scaled = set_constraint_value(
            &mut doc,
            "Sketch1",
            "rd",
            &ConstraintValue::Number(6.0),
            Some([0.0, 0.0]),
        )
        .unwrap();
        assert_eq!(scaled, Some(2.0));
        assert_close(&entity_params(&doc, "c1"), &[0.0, 0.0, 10.0]);
        assert_close(&entity_params(&doc, "c2"), &[20.0, 0.0, 4.0]);
        assert_eq!(constraint(&doc, "rd")["value"], 6);
    }

    #[test]
    fn a_missing_initial_block_is_seeded_with_zeros_and_scaled() {
        let mut doc = doc_with(
            json!([{ "id": "c1", "kind": "length", "value": 10 }]),
            json!({}),
            json!([{ "id": "l1", "kind": "line" }]),
        );
        let scaled = set_constraint_value(
            &mut doc,
            "Sketch1",
            "c1",
            &ConstraintValue::Number(20.0),
            Some([5.0, 5.0]),
        )
        .unwrap();
        assert_eq!(scaled, Some(2.0));
        // All four zeros move about the non-origin centre: 5 + 2 * (0 - 5).
        assert_close(&entity_params(&doc, "l1"), &[-5.0, -5.0, -5.0, -5.0]);
        assert_eq!(
            doc["features"][0]["initial"]["l1"]
                .as_array()
                .unwrap()
                .len(),
            4
        );
    }

    #[test]
    fn a_scaled_coordinate_that_overflows_leaves_the_write_plain() {
        let mut doc = doc_with(
            json!([{ "id": "c1", "kind": "length", "value": 1 }]),
            json!({ "l1": [0, 0, 10, 0] }),
            json!([{ "id": "l1", "kind": "line" }]),
        );
        let scaled = set_constraint_value(
            &mut doc,
            "Sketch1",
            "c1",
            &ConstraintValue::Number(1e308),
            Some([0.0, 0.0]),
        )
        .unwrap();
        assert_eq!(scaled, None);
        assert_close(&entity_params(&doc, "l1"), &[0.0, 0.0, 10.0, 0.0]);
        assert_eq!(constraint(&doc, "c1")["value"], 1e308);
    }

    #[test]
    fn scale_entity_params_covers_every_entity_kind_the_registry_knows() {
        // The shared `ENTITY_KINDS` is the registry mirror; a kind added there
        // without a scale layout must fail here, not silently never scale.
        for kind in geometry::ENTITY_KINDS {
            let (n_params, handles, params, expected) = match kind {
                "line" => (
                    4,
                    None,
                    vec![10.0, 20.0, 30.0, 40.0],
                    vec![20.0, 40.0, 60.0, 80.0],
                ),
                "circle" => (3, None, vec![10.0, 20.0, 5.0], vec![20.0, 40.0, 10.0]),
                "arc" => (
                    5,
                    None,
                    vec![10.0, 20.0, 5.0, 30.0, 120.0],
                    vec![20.0, 40.0, 10.0, 30.0, 120.0],
                ),
                "ellipse" => (
                    5,
                    None,
                    vec![10.0, 20.0, 6.0, 3.0, 45.0],
                    vec![20.0, 40.0, 12.0, 6.0, 45.0],
                ),
                "spline" => (
                    8,
                    None,
                    vec![1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0],
                    vec![2.0, 4.0, 6.0, 8.0, 10.0, 12.0, 14.0, 16.0],
                ),
                "fit_spline" => (
                    10,
                    Some(Handles::Both),
                    vec![0.0, 0.0, 10.0, 0.0, 20.0, 0.0, 1.0, 1.0, -1.0, -1.0],
                    vec![0.0, 0.0, 20.0, 0.0, 40.0, 0.0, 2.0, 2.0, -2.0, -2.0],
                ),
                "point" => (2, None, vec![7.0, 8.0], vec![14.0, 16.0]),
                other => panic!("{other} is in ENTITY_KINDS but has no scale case"),
            };
            let Some(scaled) =
                scale_entity_params(kind, n_params, handles, &params, [0.0, 0.0], 2.0)
            else {
                panic!("{kind} has no scale layout");
            };
            assert_close(&scaled, &expected);
            if kind != "fit_spline" {
                assert_eq!(
                    entity_param_count(kind),
                    Some(n_params),
                    "{kind}'s fixed block length must match its scale block"
                );
            }
        }
        assert!(scale_entity_params("unknown", 2, None, &[1.0, 2.0], [0.0, 0.0], 2.0).is_none());
    }

    #[test]
    fn the_placed_rows_label_pos_and_xy_scale_with_the_sketch() {
        let mut doc = rectangle_doc();
        doc["features"][0]["constraints"][7]["pos"] = json!([2.0, 3.0]);
        doc["features"][0]["constraints"][7]["x"] = json!(5.0);
        doc["features"][0]["constraints"][7]["y"] = json!(-2.0);
        let factor = 300.0 / 31.7;
        set_constraint_value(
            &mut doc,
            "Sketch1",
            "c9",
            &ConstraintValue::Number(300.0),
            Some([0.0, 0.0]),
        )
        .unwrap();
        let row = constraint(&doc, "c9");
        assert_close(
            &[
                row["pos"][0].as_f64().unwrap(),
                row["pos"][1].as_f64().unwrap(),
            ],
            &[2.0 * factor, 3.0 * factor],
        );
        assert!((row["x"].as_f64().unwrap() - 5.0 * factor).abs() < 1e-5);
        assert!((row["y"].as_f64().unwrap() + 2.0 * factor).abs() < 1e-5);
        // An angle label on another row is not touched: only the just-placed
        // row carries a fresh label.
        assert_eq!(constraint(&doc, "c5").get("pos"), None);
    }

    #[test]
    fn a_constant_expression_is_the_new_size_and_still_scales() {
        let mut doc = rectangle_doc();
        let scaled = set_constraint_value(
            &mut doc,
            "Sketch1",
            "c9",
            &ConstraintValue::Expr("100*3".into()),
            Some([0.0, 0.0]),
        )
        .unwrap();
        assert!(scaled.is_some_and(|value| (value - 300.0 / 31.7).abs() < 1e-9));
        // The text is stored as typed; only the evaluator's answer drove the
        // factor.
        assert_eq!(constraint(&doc, "c9")["value"], "100*3");
        assert_close(&entity_params(&doc, "bottom"), &[0.0, 0.0, 300.0, 0.0]);
    }

    #[test]
    fn a_non_origin_centre_scales_about_that_point() {
        let mut doc = doc_with(
            json!([{ "id": "c1", "kind": "length", "value": 10, "target": "$p1" }]),
            json!({ "p1": [12.0, 7.0] }),
            json!([{ "id": "p1", "kind": "point" }]),
        );
        let scaled = set_constraint_value(
            &mut doc,
            "Sketch1",
            "c1",
            &ConstraintValue::Number(20.0),
            Some([5.0, 5.0]),
        )
        .unwrap();
        assert_eq!(scaled, Some(2.0));
        assert_close(&entity_params(&doc, "p1"), &[19.0, 9.0]);
    }

    #[test]
    fn a_second_size_or_an_external_reference_makes_the_write_plain() {
        let write = |doc: &mut Value, value: f64| {
            set_constraint_value(
                doc,
                "Sketch1",
                "c9",
                &ConstraintValue::Number(value),
                Some([0.0, 0.0]),
            )
            .unwrap()
        };
        // A second driving length dimension.
        let mut doc = rectangle_doc();
        doc["features"][0]["constraints"]
            .as_array_mut()
            .unwrap()
            .push(json!({ "id": "c10", "kind": "length", "target": { "entity": "left" }, "value": 20 }));
        assert_eq!(write(&mut doc, 300.0), None);
        assert_close(&entity_params(&doc, "bottom"), &[0.0, 0.0, 31.7, 0.0]);
        // A driving radius_difference is a size too.
        let mut doc = rectangle_doc();
        doc["features"][0]["constraints"]
            .as_array_mut()
            .unwrap()
            .push(json!({ "id": "rd", "kind": "radius_difference", "a": "$top", "b": "$left", "value": 3 }));
        assert_eq!(write(&mut doc, 300.0), None);
        // A projection.
        let mut doc = rectangle_doc();
        doc["features"][0]["constraints"]
            .as_array_mut()
            .unwrap()
            .push(
                json!({ "id": "p", "kind": "projection", "target": "$bottom", "source": "$other" }),
            );
        assert_eq!(write(&mut doc, 300.0), None);
        // A fixed constraint.
        let mut doc = rectangle_doc();
        doc["features"][0]["constraints"]
            .as_array_mut()
            .unwrap()
            .push(json!({ "id": "f", "kind": "fixed", "target": "$bottom" }));
        assert_eq!(write(&mut doc, 300.0), None);
        // Another sketch.
        let mut doc = rectangle_doc();
        doc["features"]
            .as_array_mut()
            .unwrap()
            .push(json!({ "id": "sk2", "kind": "sketch", "plane": "@builtin_plane_front" }));
        assert_eq!(write(&mut doc, 300.0), None);
        // A body-producing feature.
        let mut doc = rectangle_doc();
        doc["features"]
            .as_array_mut()
            .unwrap()
            .push(json!({ "id": "ex1", "kind": "extrude" }));
        assert_eq!(write(&mut doc, 300.0), None);
        // An angle never scales, and never counts as a size either.
        let mut doc = rectangle_doc();
        doc["features"][0]["constraints"][7]["kind"] = json!("angle");
        doc["features"][0]["constraints"][7]["value"] = json!(30);
        assert_eq!(write(&mut doc, 60.0), None);
        // No rescale field.
        let mut doc = rectangle_doc();
        assert_eq!(
            set_constraint_value(
                &mut doc,
                "Sketch1",
                "c9",
                &ConstraintValue::Number(300.0),
                None
            )
            .unwrap(),
            None
        );
        // A zero or missing previous value.
        let mut doc = rectangle_doc();
        doc["features"][0]["constraints"][7]["value"] = json!(0);
        assert_eq!(write(&mut doc, 300.0), None);
        let mut doc = rectangle_doc();
        doc["features"][0]["constraints"][7]
            .as_object_mut()
            .unwrap()
            .shift_remove("value");
        assert_eq!(write(&mut doc, 300.0), None);
        // A factor of exactly 1 is a plain write.
        let mut doc = rectangle_doc();
        assert_eq!(write(&mut doc, 31.7), None);
        // A variable expression has no number to take a factor from.
        let mut doc = rectangle_doc();
        assert_eq!(
            set_constraint_value(
                &mut doc,
                "Sketch1",
                "c9",
                &ConstraintValue::Expr("width".into()),
                Some([0.0, 0.0]),
            )
            .unwrap(),
            None
        );
        assert_eq!(constraint(&doc, "c9")["value"], "width");
    }

    #[test]
    fn an_angle_a_driven_length_a_plane_and_a_variable_still_scale() {
        let write = |doc: &mut Value, value: f64| {
            set_constraint_value(
                doc,
                "Sketch1",
                "c9",
                &ConstraintValue::Number(value),
                Some([0.0, 0.0]),
            )
            .unwrap()
        };
        // An existing angle dimension is not a size.
        let mut doc = rectangle_doc();
        doc["features"][0]["constraints"]
            .as_array_mut()
            .unwrap()
            .push(json!({ "id": "a", "kind": "angle", "a": "$bottom", "b": "$left", "value": 90 }));
        assert!(write(&mut doc, 300.0).is_some());
        // A driven length measures without driving, so it is not a size either.
        let mut doc = rectangle_doc();
        doc["features"][0]["constraints"]
            .as_array_mut()
            .unwrap()
            .push(json!({ "id": "d", "kind": "length", "target": { "entity": "left" }, "value": 20, "driven": true }));
        assert!(write(&mut doc, 300.0).is_some());
        // Reference geometry and a variable elsewhere are allowed.
        let mut doc = rectangle_doc();
        doc["features"]
            .as_array_mut()
            .unwrap()
            .extend([
                json!({ "id": "Origin", "kind": "origin" }),
                json!({ "id": "pl1", "kind": "plane", "definition": { "mode": "offset", "plane": "@builtin_plane_front", "offset": 10 } }),
                json!({ "id": "var1", "kind": "variable", "variable": { "expression": 40, "unit": "mm" } }),
            ]);
        assert!(write(&mut doc, 300.0).is_some());
    }

    #[test]
    fn the_part_apply_report_carries_the_scale_only_when_it_scaled() {
        use crate::mutations::{PartContext, PartMutation};

        let mutation = PartMutation::SetConstraintValue {
            feature_id: "Sketch1".into(),
            constraint_id: "c9".into(),
            value: ConstraintValue::Number(300.0),
            rescale_about: Some([0.0, 0.0]),
        };
        let mut doc = rectangle_doc();
        let mut mint = |_bytes: usize| "id".to_string();
        let report = mutation
            .apply_with_ids(&mut doc, &PartContext::default(), &mut mint)
            .unwrap();
        let factor = report["scaled"].as_f64().unwrap();
        assert!((factor - 300.0 / 31.7).abs() < 1e-9);

        let plain = PartMutation::SetConstraintValue {
            feature_id: "Sketch1".into(),
            constraint_id: "c9".into(),
            value: ConstraintValue::Number(100.0),
            rescale_about: None,
        };
        let mut doc = rectangle_doc();
        let mut mint = |_bytes: usize| "id".to_string();
        let report = plain
            .apply_with_ids(&mut doc, &PartContext::default(), &mut mint)
            .unwrap();
        assert_eq!(report, Value::Null);
        assert_close(&entity_params(&doc, "bottom"), &[0.0, 0.0, 31.7, 0.0]);
        assert_eq!(constraint(&doc, "c9")["value"], 100);
    }

    #[test]
    fn successive_rescaling_writes_compose_like_one_write() {
        // The live value box writes every valid keystroke: typing "14" over
        // 31.7 writes 1 then 14, and the sketch must land where one write of
        // 14 puts it. The factors compose exactly; the coordinates only up to
        // the stored 1e-6 rounding of the intermediate sketch, magnified by the
        // second factor (here 14), so the bound is that and not float noise.
        let write = |doc: &mut Value, value: f64| {
            set_constraint_value(
                doc,
                "Sketch1",
                "c9",
                &ConstraintValue::Number(value),
                Some([3.0, 2.0]),
            )
            .unwrap()
        };
        let mut live = rectangle_doc();
        let first = write(&mut live, 1.0).expect("the first keystroke scales");
        let second = write(&mut live, 14.0).expect("the second keystroke scales");
        let mut once = rectangle_doc();
        let single = write(&mut once, 14.0).expect("one write scales");
        assert!((first * second - single).abs() < 1e-9);
        for id in ["bottom", "right", "top", "left"] {
            let composed = entity_params(&live, id);
            let direct = entity_params(&once, id);
            for (a, b) in composed.iter().zip(&direct) {
                assert!((a - b).abs() < 1e-5, "{id}: {composed:?} vs {direct:?}");
            }
        }
        assert_eq!(constraint(&live, "c9")["value"], 14);
    }

    #[test]
    fn driven_flips_and_refuses_a_geometric_kind() {
        let mut doc = doc_with(
            json!([
                { "id": "d1", "kind": "length", "value": 4 },
                { "id": "h1", "kind": "horizontal" },
            ]),
            json!({}),
            json!([]),
        );
        set_constraint_driven(&mut doc, "Sketch1", "d1", true, Some(9.0)).unwrap();
        assert_eq!(constraint(&doc, "d1")["driven"], true);
        assert_eq!(constraint(&doc, "d1")["value"], 9.0);
        set_constraint_driven(&mut doc, "Sketch1", "d1", false, None).unwrap();
        assert!(constraint(&doc, "d1").get("driven").is_none());
        let error = set_constraint_driven(&mut doc, "Sketch1", "h1", true, None).unwrap_err();
        assert!(error.message.contains("cannot be driven"));
    }

    fn params(doc: &Value, id: &str) -> Vec<f64> {
        doc["features"][0]["initial"][id]
            .as_array()
            .unwrap()
            .iter()
            .map(|value| value.as_f64().unwrap())
            .collect()
    }

    #[test]
    fn move_vertex_writes_the_named_pair_and_bakes_the_frame() {
        let mut doc = json!({
            "features": [{
                "id": "Sketch1",
                "kind": "sketch",
                "initial": { "l1": [0, 0, 10, 0], "l2": [20, 0, 30, 0] },
                "entities": [{ "id": "l1", "kind": "line" }, { "id": "l2", "kind": "line" }],
            }],
        });
        let solved = json!({ "l2": [21, 1, 31, 1] });
        move_vertex(
            &mut doc,
            "Sketch1",
            "l1",
            "end",
            [5.0000004, 2.0],
            solved.as_object(),
        );
        assert_eq!(params(&doc, "l1"), vec![0.0, 0.0, 5.0, 2.0]);
        assert_eq!(params(&doc, "l2"), vec![21.0, 1.0, 31.0, 1.0]);
    }

    #[test]
    fn move_vertex_on_an_arc_end_lands_on_the_drop() {
        let mut doc = json!({
            "features": [{
                "id": "Sketch1",
                "kind": "sketch",
                "initial": { "a1": [0, 0, 2, 0, 90] },
                "entities": [{ "id": "a1", "kind": "arc" }],
            }],
        });
        move_vertex(&mut doc, "Sketch1", "a1", "start", [3.0, 4.0], None);
        let p = params(&doc, "a1");
        assert_eq!(p[2], 5.0);
        assert!((p[3] - 53.130102).abs() < 1e-5);
    }

    #[test]
    fn move_entity_translates_a_fixed_entity_not_at_all() {
        let mut doc = json!({
            "features": [{
                "id": "Sketch1",
                "kind": "sketch",
                "initial": { "l1": [0, 0, 10, 0] },
                "entities": [{ "id": "l1", "kind": "line" }],
                "constraints": [{ "id": "f1", "kind": "fixed", "target": "$l1" }],
            }],
        });
        move_entity(&mut doc, "Sketch1", "l1", [5.0, 0.0], None);
        assert_eq!(params(&doc, "l1"), vec![0.0, 0.0, 10.0, 0.0]);
    }

    #[test]
    fn move_group_moves_a_whole_entity_once_and_a_point_once() {
        let mut doc = json!({
            "features": [{
                "id": "Sketch1",
                "kind": "sketch",
                "initial": { "l1": [0, 0, 10, 0] },
                "entities": [{ "id": "l1", "kind": "line" }],
            }],
        });
        let members = vec![
            DragMember {
                entity_id: "l1".into(),
                vertex_key: "edge".into(),
            },
            DragMember {
                entity_id: "l1".into(),
                vertex_key: "start".into(),
            },
        ];
        move_sketch_group(&mut doc, "Sketch1", &members, [1.0, 2.0], None).unwrap();
        assert_eq!(params(&doc, "l1"), vec![1.0, 2.0, 11.0, 2.0]);
    }

    #[test]
    fn move_group_refuses_an_unknown_member_before_writing() {
        let mut doc = json!({
            "features": [{
                "id": "Sketch1",
                "kind": "sketch",
                "initial": { "l1": [0, 0, 10, 0] },
                "entities": [{ "id": "l1", "kind": "line" }],
            }],
        });
        let members = vec![
            DragMember {
                entity_id: "l1".into(),
                vertex_key: "edge".into(),
            },
            DragMember {
                entity_id: "ghost".into(),
                vertex_key: "edge".into(),
            },
        ];
        let error = move_sketch_group(&mut doc, "Sketch1", &members, [1.0, 0.0], None).unwrap_err();
        assert!(error.message.contains("names no entity 'ghost'"));
        assert_eq!(params(&doc, "l1"), vec![0.0, 0.0, 10.0, 0.0]);
    }

    #[test]
    fn a_dormant_legacy_source_entity_is_not_held() {
        let live = json!({
            "features": [{
                "id": "Sketch1",
                "kind": "sketch",
                "entities": [{ "id": "e1", "kind": "line", "source": "?edge" }],
                "constraints": [],
            }],
        });
        let feature = live["features"][0].as_object().unwrap();
        assert!(geometry::held_entity_ids(feature).contains("e1"));

        let dormant = json!({
            "features": [{
                "id": "Sketch1",
                "kind": "sketch",
                "entities": [{ "id": "e1", "kind": "line", "source": "?edge" }],
                "constraints": [{
                    "id": "p_e1", "kind": "projection", "target": "$e1", "dormant": true,
                }],
            }],
        });
        let feature = dormant["features"][0].as_object().unwrap();
        assert!(geometry::held_entity_ids(feature).is_empty());
    }

    #[test]
    fn resize_circle_writes_the_radius_and_refuses_a_degenerate_one() {
        let mut doc = json!({
            "features": [{
                "id": "Sketch1",
                "kind": "sketch",
                "initial": { "c1": [1, 2, 3] },
                "entities": [{ "id": "c1", "kind": "circle" }],
            }],
        });
        resize_circle(&mut doc, "Sketch1", "c1", 0.0, None);
        assert_eq!(params(&doc, "c1"), vec![1.0, 2.0, 3.0]);
        resize_circle(&mut doc, "Sketch1", "c1", 4.25, None);
        assert_eq!(params(&doc, "c1"), vec![1.0, 2.0, 4.25]);
    }

    #[test]
    fn move_entity_moves_a_dormant_target_and_refuses_a_live_one() {
        let mut dormant = json!({
            "features": [{
                "id": "Sketch1",
                "kind": "sketch",
                "initial": { "p1": [1, 2] },
                "entities": [{ "id": "p1", "kind": "point" }],
                "constraints": [{
                    "id": "proj_p1", "kind": "projection", "target": "$p1", "source": "?edge",
                    "dormant": true,
                }],
            }],
        });
        move_entity(&mut dormant, "Sketch1", "p1", [3.0, 0.0], None);
        assert_eq!(params(&dormant, "p1"), vec![4.0, 2.0]);

        let mut live = dormant.clone();
        live["features"][0]["constraints"][0]
            .as_object_mut()
            .unwrap()
            .shift_remove("dormant");
        move_entity(&mut live, "Sketch1", "p1", [3.0, 0.0], None);
        // The live target is pinned, so the move is a no-op.
        assert_eq!(params(&live, "p1"), vec![4.0, 2.0]);
    }

    #[test]
    fn move_entity_persists_a_cast_member_through_the_cast() {
        let mut doc = json!({
            "features": [{
                "id": "Sketch1",
                "kind": "sketch",
                "initial": {},
                "entities": [],
                "constraints": [{
                    "id": "proj_face", "kind": "projection", "source": "?face",
                    "members": { "u|e_abc": "m1" },
                    "cast": { "u|e_abc": { "kind": "line", "params": [0, 0, 10, 0] } },
                    "dormant": true,
                }],
            }],
        });
        let solved = json!({ "m1": [5, 5, 15, 5] });
        move_entity(&mut doc, "Sketch1", "m1", [1.0, 0.0], solved.as_object());
        assert_eq!(
            doc["features"][0]["constraints"][0]["cast"]["u|e_abc"]["params"],
            json!([5, 5, 15, 5])
        );

        move_entity(&mut doc, "Sketch1", "m1", [1.0, 2.0], None);
        assert_eq!(
            doc["features"][0]["constraints"][0]["cast"]["u|e_abc"]["params"],
            json!([6, 7, 16, 7])
        );
    }

    #[test]
    fn a_live_face_projection_member_still_refuses_a_move() {
        let mut doc = json!({
            "features": [{
                "id": "Sketch1",
                "kind": "sketch",
                "initial": {},
                "entities": [],
                "constraints": [{
                    "id": "proj_face", "kind": "projection", "source": "?face",
                    "members": { "u|e_abc": "m1" },
                    "cast": { "u|e_abc": { "kind": "line", "params": [0, 0, 10, 0] } },
                }],
            }],
        });
        move_entity(&mut doc, "Sketch1", "m1", [1.0, 2.0], None);
        assert_eq!(
            doc["features"][0]["constraints"][0]["cast"]["u|e_abc"]["params"],
            json!([0, 0, 10, 0])
        );
    }

    #[test]
    fn resize_circle_adopts_a_cast_circle_radius_from_the_frame() {
        let mut doc = json!({
            "features": [{
                "id": "Sketch1",
                "kind": "sketch",
                "initial": {},
                "entities": [],
                "constraints": [{
                    "id": "proj_face", "kind": "projection", "source": "?face",
                    "members": { "u|e_abc": "m1" },
                    "cast": { "u|e_abc": { "kind": "circle", "params": [1, 2, 3] } },
                    "dormant": true,
                }],
            }],
        });
        let solved = json!({ "m1": [1, 2, 4.25] });
        resize_circle(&mut doc, "Sketch1", "m1", 4.25, solved.as_object());
        assert_eq!(
            doc["features"][0]["constraints"][0]["cast"]["u|e_abc"]["params"],
            json!([1, 2, 4.25])
        );
    }

    #[test]
    fn set_constraint_name_sets_renames_rewrites_and_clears() {
        let mut doc = json!({
            "features": [
                {
                    "id": "Sketch1",
                    "kind": "sketch",
                    "constraints": [
                        { "id": "d1", "kind": "length", "value": "7" },
                        { "id": "d2", "kind": "radius", "value": 3 },
                        { "id": "h1", "kind": "horizontal" },
                    ],
                },
                { "id": "var1", "kind": "variable", "label": "width", "variable": { "expression": 40 } },
                { "id": "ex1", "kind": "extrude", "label": "side", "extrude": { "distance": "slot_len / 2" } },
            ],
        });
        set_constraint_name(&mut doc, "Sketch1", "d1", Some("slot_len")).unwrap();
        assert_eq!(doc["features"][0]["constraints"][0]["name"], "slot_len");
        set_constraint_name(&mut doc, "Sketch1", "d1", Some("slot")).unwrap();
        assert_eq!(doc["features"][0]["constraints"][0]["name"], "slot");
        assert_eq!(doc["features"][2]["extrude"]["distance"], "slot / 2");
        // Clearing a name still referenced by an expression is refused with
        // the referencing feature named and leaves the row untouched.
        let error = set_constraint_name(&mut doc, "Sketch1", "d1", None).unwrap_err();
        assert!(
            error.message.contains("extrude 'side'"),
            "{}",
            error.message
        );
        assert_eq!(doc["features"][0]["constraints"][0]["name"], "slot");
        // Clearing an unreferenced dimension removes the key.
        set_constraint_name(&mut doc, "Sketch1", "d2", Some("radius")).unwrap();
        set_constraint_name(&mut doc, "Sketch1", "d2", None).unwrap();
        assert!(doc["features"][0]["constraints"][1].get("name").is_none());

        // Refusals: non-dimension row, invalid identifier, reserved name,
        // another entry's name (expression or dimension).
        let non_dimension = set_constraint_name(&mut doc, "Sketch1", "h1", Some("ok")).unwrap_err();
        assert!(non_dimension.message.contains("cannot be named"));
        let invalid = set_constraint_name(&mut doc, "Sketch1", "d1", Some("my-name")).unwrap_err();
        assert!(invalid.message.contains("is not a valid name"));
        let reserved = set_constraint_name(&mut doc, "Sketch1", "d1", Some("pi")).unwrap_err();
        assert!(reserved.message.contains("built-in constant"));
        let taken_by_expression =
            set_constraint_name(&mut doc, "Sketch1", "d1", Some("width")).unwrap_err();
        assert_eq!(
            taken_by_expression.message,
            "An expression named \"width\" already exists."
        );
        set_constraint_name(&mut doc, "Sketch1", "d2", Some("other")).unwrap();
        let taken_by_dimension =
            set_constraint_name(&mut doc, "Sketch1", "d1", Some("other")).unwrap_err();
        assert_eq!(
            taken_by_dimension.message,
            "A dimension named \"other\" already exists."
        );
    }

    #[test]
    fn a_dimension_name_is_a_reference_inside_its_own_sketch() {
        let mut doc = json!({
            "features": [
                {
                    "id": "Sketch1",
                    "kind": "sketch",
                    "constraints": [
                        { "id": "d1", "kind": "length", "value": 10, "name": "a" },
                        { "id": "d2", "kind": "length", "value": "a * 2" },
                    ],
                },
            ],
        });
        let before = doc.clone();
        // Clearing the name or measuring with the row would leave the second
        // dimension without a value, so both are refused with nothing written.
        let cleared = set_constraint_name(&mut doc, "Sketch1", "d1", None).unwrap_err();
        assert!(cleared.message.contains("remove that reference"));
        let driven = set_constraint_driven(&mut doc, "Sketch1", "d1", true, Some(4.0)).unwrap_err();
        assert_eq!(
            driven.message,
            "\"a\" is used by another dimension in this sketch; remove that reference before making it driven"
        );
        assert_eq!(doc, before);

        set_constraint_name(&mut doc, "Sketch1", "d1", Some("w")).unwrap();
        assert_eq!(doc["features"][0]["constraints"][1]["value"], "w * 2");
    }

    #[test]
    fn only_a_driving_row_of_the_same_sketch_keeps_a_dimension_driving() {
        let mut doc = json!({
            "features": [
                {
                    "id": "Sketch1",
                    "kind": "sketch",
                    "constraints": [
                        { "id": "d1", "kind": "length", "value": 10, "name": "a" },
                        { "id": "d2", "kind": "length", "value": "a * 2", "driven": true },
                    ],
                },
                { "id": "ex1", "kind": "extrude", "extrude": { "distance": "a / 2" } },
                {
                    "id": "Sketch2",
                    "kind": "sketch",
                    "constraints": [{ "id": "d3", "kind": "length", "value": "a" }],
                },
            ],
        });
        // Later features read the measurement of a driven dimension, and a
        // driven row measures whatever its stored text says.
        set_constraint_driven(&mut doc, "Sketch1", "d1", true, Some(4.0)).unwrap();
        assert_eq!(doc["features"][0]["constraints"][0]["driven"], true);
        // Back to driving is never blocked by a reference.
        set_constraint_driven(&mut doc, "Sketch1", "d1", false, Some(4.0)).unwrap();
        assert!(doc["features"][0]["constraints"][0].get("driven").is_none());
    }
}
