//! `import_dxf` and `add_text`: append rows another module produced to a sketch
//! as authored geometry, one mutation and one undo entry per run.
//!
//! The document core never reads DXF text or glyph outlines. The TypeScript
//! applier adapter parses the file (`parseDxfProfile`) or expands the string
//! (`textEntityRows` through `planAddText`) and hands the result over in the
//! payload's internal `entities` / `rows` field; without it the reducer has
//! nothing to write and leaves the document alone.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::copy_math::{all_finite, MAX_SKETCH_ENTITIES};
use super::ids::{fresh_entity_ids, unique_constraint_id};
use super::pattern::number_array;
use super::{find_sketch_mut, materialize};
use crate::mutations::{round_stored, IdMint};

/// One parsed or expanded entity: its kind and flat params.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SketchRow {
    pub kind: String,
    pub params: Vec<f64>,
}

fn push_row(feature: &mut Map<String, Value>, id: &str, kind: &str, params: &[f64]) {
    if let Some(entities) = feature.get_mut("entities").and_then(Value::as_array_mut) {
        let mut row = Map::new();
        row.insert("id".to_string(), Value::from(id));
        row.insert("kind".to_string(), Value::from(kind));
        entities.push(Value::Object(row));
    }
    if let Some(initial) = feature.get_mut("initial").and_then(Value::as_object_mut) {
        initial.insert(id.to_string(), number_array(params));
    }
}

fn fresh_ids(feature: &Map<String, Value>, count: usize, mint: &mut IdMint) -> Vec<String> {
    let entities = feature.get("entities").and_then(Value::as_array);
    fresh_entity_ids(entities.map_or(&[][..], Vec::as_slice), count, mint)
}

/// `applyImportDxf`: append every parsed row, held by one Group constraint
/// over them unless `group` is false.
pub(crate) fn import_dxf(
    doc: &mut Value,
    feature_id: &str,
    rows: &[SketchRow],
    group: Option<bool>,
    mint: &mut IdMint,
) {
    let Some(feature) = find_sketch_mut(doc, feature_id) else {
        return;
    };
    materialize(feature, &["entities", "initial"]);
    // The parser checks each coordinate; this is the seed writers' gate.
    let rows: Vec<&SketchRow> = rows.iter().filter(|row| all_finite(&row.params)).collect();
    // One batch: minting reads every entity of the sketch, so asking per row
    // makes the import quadratic in the drawing.
    let imported = fresh_ids(feature, rows.len(), mint);
    for (row, id) in rows.iter().zip(&imported) {
        let stored: Vec<f64> = row.params.iter().map(|v| round_stored(*v)).collect();
        push_row(feature, id, &row.kind, &stored);
    }
    if group == Some(false) || imported.is_empty() {
        return;
    }
    // `feature.constraints ?? (feature.constraints = [])`: only a missing or
    // null list is replaced.
    if matches!(feature.get("constraints"), None | Some(Value::Null)) {
        feature.insert("constraints".to_string(), Value::Array(Vec::new()));
    }
    let Some(constraints) = feature.get_mut("constraints").and_then(Value::as_array_mut) else {
        return;
    };
    let mut row = Map::new();
    row.insert(
        "id".to_string(),
        Value::from(unique_constraint_id(constraints, "group", mint)),
    );
    row.insert("kind".to_string(), Value::from("group"));
    row.insert(
        "refs".to_string(),
        Value::Array(
            imported
                .iter()
                .map(|id| Value::from(format!("${id}")))
                .collect(),
        ),
    );
    constraints.push(Value::Object(row));
}

/// `applyAddText`: append the expanded outline rows with one block of ids. A
/// run that draws nothing or would overflow the sketch writes nothing.
pub(crate) fn add_text(doc: &mut Value, feature_id: &str, rows: &[SketchRow], mint: &mut IdMint) {
    let Some(feature) = find_sketch_mut(doc, feature_id) else {
        return;
    };
    let holding = feature
        .get("entities")
        .and_then(Value::as_array)
        .map_or(0, Vec::len);
    if rows.is_empty() || holding + rows.len() > MAX_SKETCH_ENTITIES {
        return;
    }
    if rows.iter().any(|row| !all_finite(&row.params)) {
        return;
    }
    materialize(feature, &["entities", "initial"]);
    let ids = fresh_ids(feature, rows.len(), mint);
    for (row, id) in rows.iter().zip(&ids) {
        push_row(feature, id, &row.kind, &row.params);
    }
}
