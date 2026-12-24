//! `mirror_entities`: clone a set of sketch entities as mirrored authored
//! geometry across a line of the same sketch, carrying the constraints among
//! them.
//!
//! Carry-over policy (settled in the sketch-mirror plan, kept from
//! `sketchMirror.ts`):
//! - A constraint is cloned only when every entity ref it names is a mirrored
//!   source or the axis line; axis refs are kept as they are.
//! - A source that mirrors to itself is its own image: no copy, and a ref to it
//!   rewrites onto its own mirrored vertex. A constraint naming no fresh copy is
//!   not cloned.
//! - Vertex keys remap by position, so arc start/end swap.
//! - Directional dimensions flip their `sign`; `fixed` mirrors its x/y; a label
//!   `pos` reflects as a vector.
//! - horizontal/vertical carry for an axis-aligned axis, swap for a 45/135 deg
//!   axis, and drop for any other.
//! - Sugar, dock and unknown kinds drop. A `group` copies only when every member
//!   is a source.

use serde_json::{Map, Value};

use super::copy_math::{
    js_hypot, js_max, mirror_axis_angle_deg, mirror_axis_from_line_params, mirror_entity_params,
    mirror_point, mirror_vector, mirror_vertex_key, mirrors_to_itself, params_of, MirrorAxis,
};
use super::geometry::{ref_matches_entity, Handles, CONSTRAINT_REF_FIELDS};
use super::ids::{fresh_entity_ids, unique_constraint_id};
use super::pattern::{copied_entity_row, js_num, number_array, pair_of, CARRY_KINDS};
use super::{find_sketch_mut, materialize};
use crate::mutations::defs::num;
use crate::mutations::{round_stored, IdMint};

/// The kinds whose side selector the mirror reverses.
const SIGN_FLIP_KINDS: [&str; 4] = [
    "point_distance_x",
    "point_distance_y",
    "line_distance",
    "angle",
];

/// horizontal/vertical under a reflection: kept at 0/90 deg, swapped at 45/135,
/// None for any other axis angle.
fn axis_aligned_kind(kind: &str, axis_angle_deg: f64) -> Option<&'static str> {
    let fold = ((axis_angle_deg % 180.0) + 180.0) % 180.0;
    let near = |d: f64| (fold - d).abs() < 1e-6;
    let swap = near(45.0) || near(135.0);
    if !swap && !near(0.0) && !near(90.0) {
        return None;
    }
    let horizontal = kind == "horizontal";
    Some(if horizontal != swap {
        "horizontal"
    } else {
        "vertical"
    })
}

/// True for a horizontal or vertical axis, the two whose reflection keeps x and
/// y apart.
fn axis_keeps_coordinates(axis_angle_deg: f64) -> bool {
    let fold = ((axis_angle_deg % 90.0) + 90.0) % 90.0;
    fold < 1e-6 || 90.0 - fold < 1e-6
}

struct MirrorPlan<'a> {
    axis: MirrorAxis,
    axis_id: &'a str,
    // Source id -> its image: a fresh copy, or itself when it mirrors to itself.
    id_map: Vec<(String, String)>,
    self_ids: Vec<String>,
    // The entity rows by id in first-seen order, a duplicated id holding its
    // last row (the TypeScript `Map` construction).
    entities: Vec<(String, Map<String, Value>)>,
    initial: Map<String, Value>,
}

impl MirrorPlan<'_> {
    fn entity(&self, id: &str) -> Option<&Map<String, Value>> {
        self.entities
            .iter()
            .find(|(held, _)| held == id)
            .map(|(_, def)| def)
    }

    fn params(&self, id: &str) -> Vec<f64> {
        params_of(self.initial.get(id))
    }
}

fn entity_table(entities: &[Value]) -> Vec<(String, Map<String, Value>)> {
    let mut table: Vec<(String, Map<String, Value>)> = Vec::new();
    for row in entities.iter().filter_map(Value::as_object) {
        let Some(id) = row.get("id").and_then(Value::as_str) else {
            continue;
        };
        match table.iter_mut().find(|(held, _)| held == id) {
            Some(entry) => entry.1 = row.clone(),
            None => table.push((id.to_string(), row.clone())),
        }
    }
    table
}

fn matches(reference: &str, entity_id: &str) -> bool {
    ref_matches_entity(Some(&Value::from(reference)), entity_id)
}

/// The `$` spelling a bare stored ref is matched in.
fn dollar(reference: &str, wire: bool) -> String {
    if wire {
        reference.to_string()
    } else {
        format!("${reference}")
    }
}

/// Rewrite one operand ref to the image of what it names, with whether it now
/// names a fresh copy, or None when the mirror does not carry what it names.
fn rewrite_ref(reference: &str, plan: &MirrorPlan) -> Option<(String, bool)> {
    if reference.starts_with('@') {
        return None;
    }
    let wire = reference.starts_with('$');
    let spelled = dollar(reference, wire);
    if matches(&spelled, plan.axis_id) {
        return Some((reference.to_string(), false));
    }
    // A point on the axis line mirrors to itself, like an axis ref.
    let axis = &plan.axis;
    for (entity_id, def) in &plan.entities {
        if def.get("kind").and_then(Value::as_str) != Some("point") || !matches(&spelled, entity_id)
        {
            continue;
        }
        let params = plan.params(entity_id);
        if params.len() != 2 || !params[0].is_finite() || !params[1].is_finite() {
            continue;
        }
        let (px, py) = (params[0], params[1]);
        let ux = axis.x2 - axis.x1;
        let uy = axis.y2 - axis.y1;
        let len = js_hypot(ux, uy);
        if len <= 1e-18 {
            continue;
        }
        let dist = ((px - axis.x1) * uy - (py - axis.y1) * ux).abs() / len;
        let scale = js_max(&[1.0, px.abs(), py.abs(), axis.x1.abs(), axis.y1.abs()]);
        if dist <= 1e-4 * scale {
            return Some((reference.to_string(), false));
        }
    }
    let part = if wire { &reference[1..] } else { reference };
    let prefix = if wire { "$" } else { "" };
    for (source_id, new_id) in &plan.id_map {
        let copy = !plan.self_ids.contains(source_id);
        if part == source_id {
            return Some((format!("{prefix}{new_id}"), copy));
        }
        if matches(&spelled, source_id) {
            let key = &part[source_id.len()..];
            let def = plan.entity(source_id)?;
            let kind = def.get("kind").and_then(Value::as_str).unwrap_or("");
            let handles = Handles::from_str(def.get("handles").and_then(Value::as_str));
            let params = plan.params(source_id);
            let image = (!copy).then_some(params.as_slice());
            let mapped = mirror_vertex_key(kind, key, &params, axis, handles, image)?;
            return Some((format!("{prefix}{new_id}{mapped}"), copy));
        }
    }
    None
}

/// The cloned form of one constraint, or None when the policy drops it.
fn clone_constraint(
    c: &Map<String, Value>,
    plan: &MirrorPlan,
    constraints: &[Value],
    mint: &mut IdMint,
) -> Option<Map<String, Value>> {
    let mut cloned = c.clone();
    let kind = c.get("kind").and_then(Value::as_str).unwrap_or("");

    if kind == "group" {
        let refs = c.get("refs").and_then(Value::as_array)?;
        if refs.is_empty() {
            return None;
        }
        let mut copied = Vec::with_capacity(refs.len());
        let mut names_copy = false;
        for reference in refs {
            let text = reference.as_str()?;
            let spelled = dollar(text, text.starts_with('$') || text.starts_with('@'));
            if !plan
                .id_map
                .iter()
                .any(|(source_id, _)| matches(&spelled, source_id))
            {
                return None;
            }
            let (rewritten, copy) = rewrite_ref(text, plan)?;
            names_copy |= copy;
            copied.push(Value::from(rewritten));
        }
        // Every member is its own image: the original already carries it.
        if !names_copy {
            return None;
        }
        cloned.insert("refs".to_string(), Value::Array(copied));
        let id = unique_constraint_id(constraints, kind, mint);
        cloned.insert("id".to_string(), Value::from(id));
        return Some(cloned);
    }

    if !CARRY_KINDS.contains(&kind) {
        return None;
    }
    if c.get("refs")
        .and_then(Value::as_array)
        .is_some_and(|refs| !refs.is_empty())
    {
        return None;
    }
    let mut names_copy = false;
    for field in CONSTRAINT_REF_FIELDS {
        let Some(text) = c.get(field).and_then(Value::as_str) else {
            continue;
        };
        let (rewritten, copy) = rewrite_ref(text, plan)?;
        names_copy |= copy;
        cloned.insert(field.to_string(), Value::from(rewritten));
    }
    // A constraint among the axis and self images only would restate itself.
    if !names_copy {
        return None;
    }

    // A name belongs to one dimension; the copy starts unnamed.
    cloned.shift_remove("name");
    let axis_angle = mirror_axis_angle_deg(&plan.axis);
    let mut new_kind = kind;
    if kind == "horizontal" || kind == "vertical" {
        new_kind = axis_aligned_kind(kind, axis_angle)?;
        cloned.insert("kind".to_string(), Value::from(new_kind));
    }
    if let Some(sign) = c.get("sign") {
        if SIGN_FLIP_KINDS.contains(&kind) {
            cloned.insert("sign".to_string(), num(-js_num(sign)));
        }
    }
    if kind == "fixed" {
        let x = c.get("x");
        let y = c.get("y");
        // A one-coordinate pin has an image only on an axis that keeps x and y
        // apart; elsewhere "x = 3" mirrors to a slanted line.
        if x.is_some() != y.is_some() && !axis_keeps_coordinates(axis_angle) {
            return None;
        }
        let at = [x.map_or(0.0, js_num), y.map_or(0.0, js_num)];
        let image = mirror_point(at, &plan.axis);
        if x.is_some() {
            cloned.insert("x".to_string(), num(round_stored(image[0])));
        }
        if y.is_some() {
            cloned.insert("y".to_string(), num(round_stored(image[1])));
        }
    }
    if let Some(pos) = c.get("pos") {
        let [px, py] = mirror_vector(pair_of(pos), &plan.axis);
        cloned.insert(
            "pos".to_string(),
            Value::Array(vec![num(round_stored(px)), num(round_stored(py))]),
        );
    }
    let id = unique_constraint_id(constraints, new_kind, mint);
    cloned.insert("id".to_string(), Value::from(id));
    Some(cloned)
}

/// `applyMirrorEntities`: clone `source_ids` as mirrored authored geometry
/// across the line entity `line_id`. The axis is never mirrored itself.
pub(crate) fn mirror_entities(
    doc: &mut Value,
    feature_id: &str,
    source_ids: &[String],
    line_id: &str,
    mint: &mut IdMint,
) {
    let Some(feature) = find_sketch_mut(doc, feature_id) else {
        return;
    };
    // The containers exist even when the axis is refused, as they always did.
    materialize(feature, &["entities", "initial", "constraints"]);
    let entities: Vec<Value> = feature
        .get("entities")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let initial = feature.get("initial").and_then(Value::as_object);
    let first = |id: &str| {
        entities
            .iter()
            .filter_map(Value::as_object)
            .find(|row| row.get("id").and_then(Value::as_str) == Some(id))
    };
    let Some(axis_def) = first(line_id) else {
        return;
    };
    if axis_def.get("kind").and_then(Value::as_str) != Some("line") {
        return;
    }
    let Some(axis) =
        mirror_axis_from_line_params(&params_of(initial.and_then(|init| init.get(line_id))))
    else {
        return;
    };

    let mut copies: Vec<(String, Map<String, Value>, Vec<f64>)> = Vec::new();
    let mut self_ids: Vec<String> = Vec::new();
    let mut seen: Vec<&str> = Vec::new();
    for id in source_ids {
        if id == line_id || seen.contains(&id.as_str()) {
            continue;
        }
        seen.push(id);
        let Some(def) = first(id) else {
            continue;
        };
        let kind = def.get("kind").and_then(Value::as_str).unwrap_or("");
        let handles = Handles::from_str(def.get("handles").and_then(Value::as_str));
        let block = params_of(initial.and_then(|init| init.get(id.as_str())));
        let Some(params) = mirror_entity_params(kind, &block, &axis, handles) else {
            continue;
        };
        // An entity that mirrors to itself is its own image; a copy would be a
        // second coincident edge.
        if mirrors_to_itself(kind, &block, &axis, handles, def.contains_key("handles")) {
            self_ids.push(id.clone());
            continue;
        }
        copies.push((id.clone(), def.clone(), params));
    }
    if copies.is_empty() {
        return;
    }

    let new_ids = fresh_entity_ids(&entities, copies.len(), mint);
    let mut id_map: Vec<(String, String)> =
        self_ids.iter().map(|id| (id.clone(), id.clone())).collect();
    for ((source_id, def, params), new_id) in copies.iter().zip(&new_ids) {
        id_map.push((source_id.clone(), new_id.clone()));
        if let Some(rows) = feature.get_mut("entities").and_then(Value::as_array_mut) {
            rows.push(copied_entity_row(new_id, def));
        }
        if let Some(init) = feature.get_mut("initial").and_then(Value::as_object_mut) {
            init.insert(new_id.clone(), number_array(params));
        }
    }

    let plan = MirrorPlan {
        axis,
        axis_id: line_id,
        id_map,
        self_ids,
        entities: entity_table(
            feature
                .get("entities")
                .and_then(Value::as_array)
                .map_or(&[][..], Vec::as_slice),
        ),
        initial: feature
            .get("initial")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default(),
    };
    // Iterate a snapshot: the clones must not feed the loop that made them.
    let snapshot: Vec<Value> = feature
        .get("constraints")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    for c in snapshot.iter().filter_map(Value::as_object) {
        let Some(constraints) = feature.get_mut("constraints").and_then(Value::as_array_mut) else {
            return;
        };
        if let Some(cloned) = clone_constraint(c, &plan, constraints, mint) {
            constraints.push(Value::Object(cloned));
        }
    }
}
