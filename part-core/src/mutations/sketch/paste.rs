//! `paste_sketch_entities`: write one clipboard clip into a sketch as ordinary
//! authored geometry: fresh ids, the unit conversion, one offset, and the
//! carried constraints rewritten onto the new entities.
//!
//! The clipboard format is TypeScript's (`utils/clipboard/sketchClipboard.ts`):
//! the applier adapter runs `validateClip` and hands this reducer the checked
//! clip, so only the document-side refusals (no sketch, a full sketch, a block
//! that cannot be pasted) are decided here, with the sentences the toast shows.

use serde_json::{Map, Value};

use doc_core::refusal::Refusal;

use super::copy_math::{
    params_of, scale_entity_params, transform_entity_params, translation, MAX_SKETCH_ENTITIES,
};
use super::geometry::{is_vertex_point_key, Handles, CONSTRAINT_REF_FIELDS};
use super::ids::{fresh_entity_ids, unique_constraint_id};
use super::pattern::{copied_entity_row, js_num, number_array, pair_of};
use super::{find_sketch, find_sketch_mut, materialize};
use crate::mutations::defs::num;
use crate::mutations::names::feature_display_name;
use crate::mutations::{features_of, round_stored, IdMint};

/// `PASTE_NEEDS_SKETCH` in `sketchClipboard.ts`.
const PASTE_NEEDS_SKETCH: &str = "Open a sketch to paste sketch geometry.";
/// `NOT_OURS` in `sketchClipboard.ts`.
const NOT_OURS: &str = "The clipboard does not hold Oversolved sketch geometry.";

/// The constraint kinds whose `value` is a length, so a cross-unit paste
/// converts it.
const LENGTH_VALUE_KINDS: [&str; 8] = [
    "length",
    "radius",
    "diameter",
    "radius_difference",
    "point_distance",
    "point_distance_x",
    "point_distance_y",
    "line_distance",
];

fn mm_per_unit(unit: Option<&str>) -> f64 {
    if unit == Some("inch") {
        25.4
    } else {
        1.0
    }
}

/// The `$` prefix a clip ref spells when it names `clip_id` (whole or one
/// vertex), or None.
fn same_sketch_ref<'a>(reference: &'a str, clip_id: &str) -> Option<&'a str> {
    let prefix = if reference.starts_with('$') { "$" } else { "" };
    let bare = &reference[prefix.len()..];
    let rest = bare.strip_prefix(clip_id)?;
    (rest.is_empty() || is_vertex_point_key(rest)).then_some(prefix)
}

/// Rewrite one clip ref onto its pasted entity, keeping its `$` and its
/// vertex suffix. The clip was validated, so a miss is a broken map.
fn rewrite_ref(reference: &Value, id_map: &[(String, String)]) -> Result<Value, Refusal> {
    let text = reference.as_str().unwrap_or("");
    for (clip_id, new_id) in id_map {
        if let Some(prefix) = same_sketch_ref(text, clip_id) {
            let rest = &text[prefix.len() + clip_id.len()..];
            return Ok(Value::from(format!("{prefix}{new_id}{rest}")));
        }
    }
    let shown = match reference {
        Value::String(text) => text.clone(),
        other => other.to_string(),
    };
    Err(Refusal::refused(format!(
        "The clipboard names {shown}, which is not in the copied geometry."
    )))
}

fn not_pastable(id: &str) -> Refusal {
    Refusal::refused(format!(
        "Entity {id} in the clipboard is not valid: its parameters cannot be pasted."
    ))
}

/// The clip's three lists and its unit.
struct ClipParts<'a> {
    entities: &'a [Value],
    initial: &'a Map<String, Value>,
    constraints: &'a [Value],
    unit: &'a str,
}

/// The clip's parts, or None for a shape `validateClip` never passes.
fn clip_parts(clip: &Value) -> Option<ClipParts<'_>> {
    let unit = clip.get("length_unit")?.as_str()?;
    if unit != "mm" && unit != "inch" {
        return None;
    }
    Some(ClipParts {
        entities: clip.get("entities")?.as_array()?,
        initial: clip.get("initial")?.as_object()?,
        constraints: clip.get("constraints")?.as_array()?,
        unit,
    })
}

/// `applyPasteSketchEntities`: paste `clip` into the sketch `feature_id`,
/// offset by `offset` in the target document unit.
pub(crate) fn paste_sketch_entities(
    doc: &mut Value,
    feature_id: &str,
    clip: &Value,
    offset: Option<[f64; 2]>,
    mint: &mut IdMint,
) -> Result<(), Refusal> {
    let Some(sketch) = find_sketch(doc, feature_id) else {
        return Err(Refusal::refused(PASTE_NEEDS_SKETCH));
    };
    let Some(ClipParts {
        entities: clip_entities,
        initial: clip_initial,
        constraints: clip_constraints,
        unit: clip_unit,
    }) = clip_parts(clip)
    else {
        return Err(Refusal::refused(NOT_OURS));
    };
    let holding = sketch
        .get("entities")
        .and_then(Value::as_array)
        .map_or(0, Vec::len);
    let name = feature_display_name(
        Some(&Value::Object(sketch.clone())),
        features_of(doc).map_or(&[][..], Vec::as_slice),
    );
    let factor =
        mm_per_unit(Some(clip_unit)) / mm_per_unit(doc.get("length_unit").and_then(Value::as_str));

    let Some(target) = find_sketch_mut(doc, feature_id) else {
        return Err(Refusal::refused(PASTE_NEEDS_SKETCH));
    };
    materialize(target, &["entities", "initial", "constraints"]);
    let adding = clip_entities.len();
    if holding + adding > MAX_SKETCH_ENTITIES {
        return Err(Refusal::refused(format!(
            "would add {adding} entities to the {holding} already in {name}; the sketch holds at most {MAX_SKETCH_ENTITIES}"
        )));
    }
    let [ox, oy] = offset.unwrap_or([0.0, 0.0]);
    if !ox.is_finite() || !oy.is_finite() {
        return Err(Refusal::refused(
            "The paste offset must be a finite [x, y] point.",
        ));
    }

    let ids = {
        let entities = target.get("entities").and_then(Value::as_array);
        fresh_entity_ids(entities.map_or(&[][..], Vec::as_slice), adding, mint)
    };
    let mut id_map: Vec<(String, String)> = Vec::with_capacity(adding);
    for (entity, new_id) in clip_entities.iter().zip(&ids) {
        let clip_id = entity.get("id").and_then(Value::as_str).unwrap_or("");
        id_map.push((clip_id.to_string(), new_id.clone()));
    }

    let shift = translation(ox, oy);
    for (entity, new_id) in clip_entities.iter().zip(&ids) {
        let Some(row) = entity.as_object() else {
            return Err(Refusal::refused(NOT_OURS));
        };
        let clip_id = row.get("id").and_then(Value::as_str).unwrap_or("");
        let kind = row.get("kind").and_then(Value::as_str).unwrap_or("");
        let handles = Handles::from_str(row.get("handles").and_then(Value::as_str));
        let block = params_of(clip_initial.get(clip_id));
        let scaled = scale_entity_params(kind, &block, factor, handles)
            .ok_or_else(|| not_pastable(clip_id))?;
        let moved = transform_entity_params(kind, &scaled, &shift, handles)
            .ok_or_else(|| not_pastable(clip_id))?;
        if let Some(rows) = target.get_mut("entities").and_then(Value::as_array_mut) {
            rows.push(copied_entity_row(new_id, row));
        }
        if let Some(initial) = target.get_mut("initial").and_then(Value::as_object_mut) {
            initial.insert(new_id.clone(), number_array(&moved));
        }
    }

    let existing: Vec<Value> = target
        .get("constraints")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut carried = Vec::with_capacity(clip_constraints.len());
    for source in clip_constraints.iter().filter_map(Value::as_object) {
        let mut cloned = source.clone();
        for field in CONSTRAINT_REF_FIELDS {
            if let Some(reference) = source.get(field).filter(|value| value.is_string()) {
                cloned.insert(field.to_string(), rewrite_ref(reference, &id_map)?);
            }
        }
        if let Some(refs) = source.get("refs").and_then(Value::as_array) {
            let rewritten = refs
                .iter()
                .map(|reference| rewrite_ref(reference, &id_map))
                .collect::<Result<Vec<_>, _>>()?;
            cloned.insert("refs".to_string(), Value::Array(rewritten));
        }
        if let Some(circle) = source.get("circle").filter(|value| value.is_string()) {
            cloned.insert("circle".to_string(), rewrite_ref(circle, &id_map)?);
        }
        let kind = source
            .get("kind")
            .and_then(Value::as_str)
            .unwrap_or("undefined");
        if let Some(value) = source.get("value") {
            if LENGTH_VALUE_KINDS.contains(&kind) {
                // An expression keeps its text: a unit factor cannot be pushed
                // through a variable name without changing what was typed.
                let converted = match value {
                    Value::String(_) => value.clone(),
                    _ => num(round_stored(js_num(value) * factor)),
                };
                cloned.insert("value".to_string(), converted);
            }
        }
        // `pos` is the label's offset from its own anchor, not a sketch
        // position: only the unit conversion scales it.
        if let Some(pos) = source.get("pos") {
            let [px, py] = pair_of(pos);
            cloned.insert(
                "pos".to_string(),
                Value::Array(vec![
                    num(round_stored(px * factor)),
                    num(round_stored(py * factor)),
                ]),
            );
        }
        let id = unique_constraint_id(&existing, kind, mint);
        cloned.insert("id".to_string(), Value::from(id));
        carried.push(Value::Object(cloned));
    }
    if let Some(constraints) = target.get_mut("constraints").and_then(Value::as_array_mut) {
        constraints.extend(carried);
    }
    Ok(())
}
