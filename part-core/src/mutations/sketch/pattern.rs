//! `pattern_entities`: repeat a set of sketch entities as ordinary authored
//! geometry, along a line, over a grid, around a centre, or as one transformed
//! copy (optionally into another sketch on the same plane). One step is one
//! mutation and one undo entry, however many copies it writes.
//!
//! The TypeScript `planPatternEntities` keeps the refusal reasons for the drive
//! and the command, and the applier adapter warns with them before the crossing;
//! this reducer re-plans and turns any refusal into a silent no-op.
//!
//! Carry policy (the pattern half of `sketchCarry.ts`): a constraint is cloned
//! only when every operand names a source entity (or a vertex of one), onto the
//! copy of that source in the same instance. Anything reaching outside the set
//! stays on the source alone. Values and `sign` carry unchanged under a rigid
//! motion; the orientation-bound kinds follow the instance's rotation.

use serde_json::{Map, Value};

use super::copy_math::{
    instance_transforms, params_of, rotated_axis_distance, rotated_axis_kind,
    rotated_constraint_axis, transform_entity_params, transform_fixed_override, transform_vector,
    AxisImage, PatternFields, Transform, MAX_SKETCH_ENTITIES,
};
use super::geometry::{is_vertex_point_key, Handles, CONSTRAINT_REF_FIELDS};
use super::ids::{fresh_entity_ids, unique_constraint_id};
use super::{find_sketch, find_sketch_mut, materialize};
use crate::mutations::defs::{num, truthy};
use crate::mutations::{round_stored, IdMint};

/// The constraint kinds a copy may carry with their value and operands intact
/// (`CARRY_KINDS`). Sugar, dock and projection kinds are never cloned.
pub(crate) const CARRY_KINDS: [&str; 21] = [
    "coincident",
    "concentric",
    "equal_length",
    "parallel",
    "normal",
    "tangent",
    "midpoint",
    "colinear",
    "fixed",
    "length",
    "radius",
    "diameter",
    "radius_difference",
    "point_distance",
    "point_distance_x",
    "point_distance_y",
    "line_distance",
    "angle",
    "horizontal",
    "vertical",
    "group",
];

/// JavaScript's `Number(value)` for a stored scalar: null is 0, a boolean 0 or
/// 1, a numeric string its value; anything else NaN.
pub(crate) fn js_num(value: &Value) -> f64 {
    match value {
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        Value::Null => 0.0,
        Value::Bool(flag) => f64::from(u8::from(*flag)),
        Value::String(text) => {
            let text = text.trim();
            if text.is_empty() {
                0.0
            } else {
                text.parse().unwrap_or(f64::NAN)
            }
        }
        Value::Array(_) | Value::Object(_) => f64::NAN,
    }
}

/// A stored `pos` (or any pair) read the way `v[0]`, `v[1]` read it.
pub(crate) fn pair_of(value: &Value) -> [f64; 2] {
    let at = |i: usize| value.get(i).map_or(f64::NAN, js_num);
    match value {
        Value::Array(_) => [at(0), at(1)],
        _ => [f64::NAN, f64::NAN],
    }
}

/// One operand of a carried constraint, resolved to the copied source it names.
struct Operand {
    field: &'static str,
    source_id: String,
    key: String,
    // The stored ref's own leading `$`, so a clone is spelled like its source.
    prefix: &'static str,
}

/// One constraint the copies may carry, with its operands resolved.
struct Template {
    constraint: Map<String, Value>,
    group_refs: Option<Vec<Operand>>,
    operands: Vec<Operand>,
}

/// Which source a stored operand names, with its vertex suffix, or None when it
/// names anything else. A bare id is accepted beside the `$` spelling.
fn operand_source(
    reference: &str,
    source_ids: &[String],
) -> Option<(String, String, &'static str)> {
    if reference.starts_with('@') {
        return None;
    }
    let prefix = if reference.starts_with('$') { "$" } else { "" };
    let part = &reference[prefix.len()..];
    for id in source_ids {
        if part == id {
            return Some((id.clone(), String::new(), prefix));
        }
        if let Some(rest) = part.strip_prefix(id.as_str()) {
            if is_vertex_point_key(rest) {
                return Some((id.clone(), rest.to_string(), prefix));
            }
        }
    }
    None
}

fn operand(field: &'static str, hit: (String, String, &'static str)) -> Operand {
    Operand {
        field,
        source_id: hit.0,
        key: hit.1,
        prefix: hit.2,
    }
}

/// `carryConstraints(..., 'pattern')`: the constraints the copies carry.
fn carry_constraints(constraints: &[Value], source_ids: &[String]) -> Vec<Template> {
    let mut templates = Vec::new();
    for c in constraints.iter().filter_map(Value::as_object) {
        let kind = c.get("kind").and_then(Value::as_str).unwrap_or("");
        // A projection's anchoring never travels.
        if kind == "projection" {
            continue;
        }
        let refs: &[Value] = c
            .get("refs")
            .and_then(Value::as_array)
            .map_or(&[], Vec::as_slice);
        if kind == "group" {
            let mut group_refs = Vec::new();
            let mut outside = refs.is_empty();
            for reference in refs {
                match reference
                    .as_str()
                    .and_then(|text| operand_source(text, source_ids))
                {
                    Some(hit) => group_refs.push(operand("refs", hit)),
                    None => {
                        outside = true;
                        break;
                    }
                }
            }
            if !outside {
                templates.push(Template {
                    constraint: c.clone(),
                    group_refs: Some(group_refs),
                    operands: Vec::new(),
                });
            }
            continue;
        }
        let fields: Vec<&'static str> = CONSTRAINT_REF_FIELDS
            .into_iter()
            .filter(|field| c.get(*field).is_some_and(Value::is_string))
            .collect();
        if fields.is_empty() {
            continue;
        }
        let mut operands = Vec::new();
        let mut outside = false;
        for field in fields {
            let text = c.get(field).and_then(Value::as_str).unwrap_or("");
            match operand_source(text, source_ids) {
                Some(hit) => operands.push(operand(field, hit)),
                None => {
                    outside = true;
                    break;
                }
            }
        }
        if outside || !CARRY_KINDS.contains(&kind) || !refs.is_empty() {
            continue;
        }
        templates.push(Template {
            constraint: c.clone(),
            group_refs: None,
            operands,
        });
    }
    templates
}

/// A sketch's plane ref in one spelling: `Front`, `builtin_plane_front` and
/// `@builtin_plane_front` are one plane. A face query compares as stored.
fn normalized_plane(plane: Option<&str>) -> String {
    let Some(plane) = plane.filter(|text| !text.is_empty()) else {
        return String::new();
    };
    if plane.contains('?') {
        return plane.to_string();
    }
    let bare = plane.strip_prefix('@').unwrap_or(plane);
    let resolved = match bare {
        "Top" => "builtin_plane_top",
        "Front" => "builtin_plane_front",
        "Right" => "builtin_plane_right",
        other => other,
    };
    format!("@{resolved}")
}

/// The authored step, as the variant carries it.
pub(crate) struct PatternStep<'a> {
    pub(crate) feature_id: &'a str,
    pub(crate) source_ids: &'a [String],
    pub(crate) target_feature_id: Option<&'a str>,
    pub(crate) fields: PatternFields<'a>,
}

struct Source {
    id: String,
    def: Map<String, Value>,
    // params[k] is the source's block moved by transforms[k].
    params: Vec<Vec<f64>>,
}

struct Plan {
    target_id: String,
    sources: Vec<Source>,
    transforms: Vec<Transform>,
    carried: Vec<Template>,
}

/// The entity rows by id, the last row winning a duplicated id the way
/// `new Map(entities.map(...))` resolved it.
fn entity_by_id<'a>(sketch: &'a Map<String, Value>, id: &str) -> Option<&'a Map<String, Value>> {
    sketch
        .get("entities")
        .and_then(Value::as_array)?
        .iter()
        .filter_map(Value::as_object)
        .rfind(|entity| entity.get("id").and_then(Value::as_str) == Some(id))
}

fn entity_count(sketch: &Map<String, Value>) -> usize {
    sketch
        .get("entities")
        .and_then(Value::as_array)
        .map_or(0, Vec::len)
}

fn plan(doc: &Value, step: &PatternStep) -> Option<Plan> {
    let source = find_sketch(doc, step.feature_id)?;
    let mut target = source;
    let mut target_id = step.feature_id;
    let mut cross = false;
    if let Some(other_id) = step.target_feature_id.filter(|id| *id != step.feature_id) {
        if step.fields.mode != "copy" {
            return None;
        }
        let other = find_sketch(doc, other_id)?;
        let plane = |sketch: &Map<String, Value>| {
            normalized_plane(sketch.get("plane").and_then(Value::as_str))
        };
        let is_legacy = |sketch: &Map<String, Value>| {
            sketch.get("frame_rule").and_then(Value::as_str) == Some("legacy")
        };
        if plane(source) != plane(other) || is_legacy(source) != is_legacy(other) {
            return None;
        }
        target = other;
        target_id = other_id;
        cross = true;
    }

    let transforms = instance_transforms(&step.fields, cross)?;
    if step.source_ids.is_empty() {
        return None;
    }
    let initial = source.get("initial");
    let mut seen: Vec<String> = Vec::new();
    let mut sources = Vec::new();
    for id in step.source_ids {
        if seen.contains(id) {
            continue;
        }
        seen.push(id.clone());
        let def = entity_by_id(source, id)?;
        let kind = def.get("kind").and_then(Value::as_str).unwrap_or("");
        let handles = Handles::from_str(def.get("handles").and_then(Value::as_str));
        let block = params_of(initial.and_then(|initial| initial.get(id)));
        let params = transforms
            .iter()
            .map(|t| transform_entity_params(kind, &block, t, handles))
            .collect::<Option<Vec<_>>>()?;
        sources.push(Source {
            id: id.clone(),
            def: def.clone(),
            params,
        });
    }

    let adding = transforms.len() * sources.len();
    if entity_count(target) + adding > MAX_SKETCH_ENTITIES {
        return None;
    }
    let constraints: &[Value] = source
        .get("constraints")
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice);
    let carried = carry_constraints(constraints, &seen);
    Some(Plan {
        target_id: target_id.to_string(),
        sources,
        transforms,
        carried,
    })
}

/// A copied entity row: the new id and kind, the construction flag and the
/// fit-spline handles of its source.
pub(crate) fn copied_entity_row(new_id: &str, source: &Map<String, Value>) -> Value {
    let mut row = Map::new();
    row.insert("id".to_string(), Value::from(new_id));
    if let Some(kind) = source.get("kind") {
        row.insert("kind".to_string(), kind.clone());
    }
    if source.get("construction").is_some_and(truthy) {
        row.insert("construction".to_string(), Value::Bool(true));
    }
    if let Some(handles) = source.get("handles") {
        row.insert("handles".to_string(), handles.clone());
    }
    Value::Object(row)
}

pub(crate) fn number_array(values: &[f64]) -> Value {
    Value::Array(values.iter().map(|value| num(*value)).collect())
}

fn spell(operand: &Operand, id_map: &[(String, String)]) -> String {
    let new_id = id_map
        .iter()
        .find(|(source, _)| *source == operand.source_id)
        .map_or("", |(_, new_id)| new_id.as_str());
    format!("{}{}{}", operand.prefix, new_id, operand.key)
}

/// One template written for one instance, or None when the instance's rotation
/// leaves the constraint no image (a horizontal turned by 30 deg).
fn instantiate(
    template: &Template,
    id_map: &[(String, String)],
    t: &Transform,
) -> Option<Map<String, Value>> {
    let c = &template.constraint;
    let mut cloned = c.clone();
    // A name belongs to one dimension; the copy starts unnamed.
    cloned.shift_remove("name");
    if let Some(group_refs) = &template.group_refs {
        let refs = group_refs
            .iter()
            .map(|g| Value::from(spell(g, id_map)))
            .collect();
        cloned.insert("refs".to_string(), Value::Array(refs));
    }
    for op in &template.operands {
        cloned.insert(op.field.to_string(), Value::from(spell(op, id_map)));
    }
    let kind = c.get("kind").and_then(Value::as_str).unwrap_or("");
    if kind == "horizontal" || kind == "vertical" {
        let rotated = rotated_axis_kind(kind, t.angle_deg)?;
        cloned.insert("kind".to_string(), Value::from(rotated));
    }
    if kind == "point_distance_x" || kind == "point_distance_y" {
        let sign = c.get("sign").map(js_num);
        let (rotated, sign) = rotated_axis_distance(kind, sign, t.angle_deg)?;
        cloned.insert("kind".to_string(), Value::from(rotated));
        if let Some(sign) = sign {
            cloned.insert("sign".to_string(), num(sign));
        }
    }
    if let Some(axis) = c.get("axis") {
        match rotated_constraint_axis(axis, t.angle_deg) {
            AxisImage::Keep => {}
            AxisImage::Set(next) => {
                cloned.insert("axis".to_string(), Value::from(next));
            }
            AxisImage::Drop => return None,
        }
    }
    if kind == "fixed" {
        let (x, y) = transform_fixed_override(c.get("x").map(js_num), c.get("y").map(js_num), t)?;
        cloned.shift_remove("x");
        cloned.shift_remove("y");
        if let Some(x) = x {
            cloned.insert("x".to_string(), num(x));
        }
        if let Some(y) = y {
            cloned.insert("y".to_string(), num(y));
        }
    }
    if let Some(pos) = c.get("pos") {
        let [px, py] = transform_vector(pair_of(pos), t);
        cloned.insert(
            "pos".to_string(),
            Value::Array(vec![num(round_stored(px)), num(round_stored(py))]),
        );
    }
    Some(cloned)
}

/// `applyPatternEntities`: copy the sources once per instance transform,
/// carrying the constraints among them onto each copy. Ids are minted in one
/// block, instance-major then source order; a refused step writes nothing.
pub(crate) fn pattern_entities(doc: &mut Value, step: &PatternStep, mint: &mut IdMint) {
    let Some(plan) = plan(doc, step) else {
        return;
    };
    let Some(target) = find_sketch_mut(doc, &plan.target_id) else {
        return;
    };
    materialize(target, &["entities", "initial", "constraints"]);
    let per_instance = plan.sources.len();
    let new_ids = {
        let entities = target.get("entities").and_then(Value::as_array);
        fresh_entity_ids(
            entities.map_or(&[][..], Vec::as_slice),
            plan.transforms.len() * per_instance,
            mint,
        )
    };
    for (k, t) in plan.transforms.iter().enumerate() {
        let mut id_map: Vec<(String, String)> = Vec::with_capacity(per_instance);
        for (i, source) in plan.sources.iter().enumerate() {
            let new_id = &new_ids[k * per_instance + i];
            id_map.push((source.id.clone(), new_id.clone()));
            if let Some(entities) = target.get_mut("entities").and_then(Value::as_array_mut) {
                entities.push(copied_entity_row(new_id, &source.def));
            }
            if let Some(initial) = target.get_mut("initial").and_then(Value::as_object_mut) {
                initial.insert(new_id.clone(), number_array(&source.params[k]));
            }
        }
        for template in &plan.carried {
            let Some(mut cloned) = instantiate(template, &id_map, t) else {
                continue;
            };
            let Some(constraints) = target.get_mut("constraints").and_then(Value::as_array_mut)
            else {
                continue;
            };
            let kind = cloned
                .get("kind")
                .and_then(Value::as_str)
                .unwrap_or("undefined")
                .to_string();
            let id = unique_constraint_id(constraints, &kind, mint);
            cloned.insert("id".to_string(), Value::from(id));
            constraints.push(Value::Object(cloned));
        }
    }
}
