//! `applyAddProjectedEntity`: one projection into a sketch.
//!
//! A single-entity source becomes one held entity row plus its `projection`
//! constraint. A face source is one live constraint whose members are derived
//! ids, not rows: no target and no entity, the geometry lives in the solve.
//!
//! What needs the solve stays with the TypeScript adapter: the face boundary
//! that yields a fresh member map, the face's derived constraint id, and the
//! source-problem check for a sketch ref. The adapter hands their answers in as
//! `constraintId` and `members`; this reducer validates and stores them.

use std::collections::BTreeMap;

use serde_json::{json, Map, Value};

use crate::load::tables::{derive_member_ids, is_face_projection_source};
use crate::mutations::IdMint;

use super::ids::mint_entity_id;
use super::{find_sketch_mut, materialize};

/// The optional parts of an add, as the payload spells them.
pub(crate) struct ProjectionAdd<'a> {
    pub entity_id: Option<&'a str>,
    pub constraint_id: Option<&'a str>,
    pub members: Option<&'a BTreeMap<String, String>>,
    pub excluded: Option<&'a [String]>,
    pub construction: Option<bool>,
}

fn is_construction_token(token: &str) -> bool {
    token.strip_prefix("u|").is_some_and(|body| {
        !body.is_empty() && body.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
    })
}

/// `derivedMemberMap`: true when a supplied map is exactly what the loader
/// derives for this constraint id, so the document can reopen.
fn derived_member_map(constraint_id: &str, members: &BTreeMap<String, String>) -> bool {
    if !members.keys().all(|token| is_construction_token(token)) {
        return false;
    }
    let tokens: Vec<String> = members.keys().cloned().collect();
    let expected = derive_member_ids(constraint_id, &tokens);
    members
        .iter()
        .all(|(token, id)| expected.get(token) == Some(id))
}

fn constraint_ids(constraints: &[Value]) -> Vec<&str> {
    constraints
        .iter()
        .filter_map(|row| row.get("id").and_then(Value::as_str))
        .collect()
}

/// One cast row is usable when it carries a non-empty kind and a numeric params
/// block: the defensively-read shape the TypeScript `projectionCastRows` keeps.
fn usable_cast_row(row: &Value) -> bool {
    let Some(row) = row.as_object() else {
        return false;
    };
    row.get("kind")
        .and_then(Value::as_str)
        .is_some_and(|kind| !kind.is_empty())
        && row
            .get("params")
            .and_then(Value::as_array)
            .is_some_and(|params| params.iter().all(Value::is_number))
}

/// True when a face projection holds geometry the solve would draw: a cast row
/// for at least one member the user did not exclude. The twin of the TypeScript
/// `hasUsableCastRow`, so "nothing was cast" means one thing in the solve's
/// warning and in the cleanup sweep.
pub(crate) fn face_projection_has_usable_cast(constraint: &Map<String, Value>) -> bool {
    let Some(cast) = constraint.get("cast").and_then(Value::as_object) else {
        return false;
    };
    let excluded: std::collections::BTreeSet<&str> = constraint
        .get("excluded")
        .and_then(Value::as_array)
        .map(|rows| rows.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    constraint
        .get("members")
        .and_then(Value::as_object)
        .is_some_and(|members| {
            members.iter().any(|(token, _)| {
                !excluded.contains(token.as_str()) && cast.get(token).is_some_and(usable_cast_row)
            })
        })
}

/// Returns the face projection's `{ constraintId, members }` when one was
/// added, so the dispatch can journal the derived ids; null otherwise.
pub(crate) fn add_projected_entity(
    doc: &mut Value,
    feature_id: &str,
    kind: &str,
    source: &str,
    add: &ProjectionAdd<'_>,
    mint: &mut IdMint,
) -> Value {
    let Some(feature) = find_sketch_mut(doc, feature_id) else {
        return Value::Null;
    };
    materialize(feature, &["entities", "constraints"]);
    if is_face_projection_source(source) {
        return add_face(feature, source, add);
    }
    let entities = feature.get("entities").and_then(Value::as_array);
    let eid = mint_entity_id(entities.map_or(&[][..], Vec::as_slice), add.entity_id, mint);
    let held = format!("${eid}");
    let constraints = feature
        .get("constraints")
        .and_then(Value::as_array)
        .map_or(&[][..], Vec::as_slice);
    // A second projection of the same entity is refused silently.
    let duplicate = constraints.iter().any(|row| {
        row.get("kind").and_then(Value::as_str) == Some("projection")
            && row.get("target").and_then(Value::as_str) == Some(held.as_str())
    });
    if duplicate {
        return Value::Null;
    }
    // An explicit name is honoured, suffixed `_2`, `_3` past a taken one.
    let taken = constraint_ids(constraints);
    let base = add
        .constraint_id
        .map_or_else(|| format!("proj_{eid}"), str::to_string);
    let mut cid = base.clone();
    if taken.contains(&cid.as_str()) {
        let mut i = 2;
        while taken.contains(&format!("{base}_{i}").as_str()) {
            i += 1;
        }
        cid = format!("{base}_{i}");
    }
    let mut row = Map::new();
    row.insert("id".to_string(), Value::from(eid.clone()));
    row.insert("kind".to_string(), Value::from(kind));
    if add.construction == Some(true) {
        row.insert("construction".to_string(), Value::Bool(true));
    }
    if let Some(entities) = feature.get_mut("entities").and_then(Value::as_array_mut) {
        entities.push(Value::Object(row));
    }
    if let Some(constraints) = feature.get_mut("constraints").and_then(Value::as_array_mut) {
        constraints
            .push(json!({ "id": cid, "kind": "projection", "target": held, "source": source }));
    }
    Value::Null
}

fn add_face(feature: &mut Map<String, Value>, source: &str, add: &ProjectionAdd<'_>) -> Value {
    // The adapter passes the face's derived id; a source with no UUID has none.
    let Some(cid) = add.constraint_id else {
        return Value::Null;
    };
    let constraints = feature
        .get("constraints")
        .and_then(Value::as_array)
        .map_or(&[][..], Vec::as_slice);
    // One projection per face and one per id: a second pick of the same face
    // would derive the same member ids under another constraint id.
    if constraint_ids(constraints).contains(&cid) {
        return Value::Null;
    }
    let same_face = constraints.iter().any(|row| {
        row.get("kind").and_then(Value::as_str) == Some("projection")
            && row.get("source").and_then(Value::as_str) == Some(source)
            && row.get("target").is_none()
    });
    if same_face {
        return Value::Null;
    }
    // Without a member set there is nothing to record: a constraint with no
    // ids would resolve only after a solve the caller cannot see.
    let Some(members) = add.members else {
        return Value::Null;
    };
    if !derived_member_map(cid, members) || members.is_empty() {
        return Value::Null;
    }
    let mut excluded: Vec<&str> = Vec::new();
    for token in add.excluded.unwrap_or(&[]) {
        if !token.is_empty() && !excluded.contains(&token.as_str()) {
            excluded.push(token);
        }
    }
    let mut row = Map::new();
    row.insert("id".to_string(), Value::from(cid));
    row.insert("kind".to_string(), Value::from("projection"));
    row.insert("source".to_string(), Value::from(source));
    row.insert("members".to_string(), json!(members));
    if !excluded.is_empty() {
        row.insert("excluded".to_string(), json!(excluded));
    }
    if add.construction == Some(true) {
        row.insert("construction".to_string(), Value::Bool(true));
    }
    if let Some(constraints) = feature.get_mut("constraints").and_then(Value::as_array_mut) {
        constraints.push(Value::Object(row));
    }
    json!({ "constraintId": cid, "members": members })
}
