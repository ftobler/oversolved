//! `applyDeleteElements`: remove sketch entities, constraints and fit points.
//!
//! Two projection-specific readings:
//! - A derived face-projection member has no row to remove. Deleting it adds its
//!   construction token to the owning projection's `excluded`, the durable "the
//!   user removed this edge" fact; undo removes the token.
//! - Deleting the face projection itself may carry `materialize`, the member
//!   rows the solve derived. Written with their derived ids and params, they
//!   become ordinary geometry, so constraints on them keep working; the
//!   constraint is removed after them. The payload is recorded with the
//!   mutation, so a replay writes the same bytes without solving.
//!
//! The downstream-projection report the editor shows beside a delete is a
//! query-scope fact and stays with the TypeScript adapter, which reads it
//! before the crossing.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::mutations::round_stored;

use super::fit_spline::delete_fit_point;
use super::geometry::{
    fit_point_index, ref_matches_entity, CONSTRAINT_REF_FIELDS, MAX_FIT_POINT_KEY,
};
use super::{find_sketch, find_sketch_mut};

/// One solved face-projection member written back as an ordinary row.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(schemars::JsonSchema))]
pub struct MaterializedMember {
    pub id: String,
    pub kind: String,
    pub params: Vec<f64>,
}

/// An insertion-ordered set: the TypeScript `Set` iteration order is the order
/// the exclusion tokens are appended in. The second field answers `contains`.
#[derive(Default)]
pub(super) struct OrderedSet(Vec<String>, BTreeSet<String>);

impl OrderedSet {
    pub(super) fn insert(&mut self, id: &str) {
        if self.1.insert(id.to_string()) {
            self.0.push(id.to_string());
        }
    }

    fn contains(&self, id: &str) -> bool {
        self.1.contains(id)
    }

    fn remove(&mut self, id: &str) {
        self.1.remove(id);
        self.0.retain(|held| held != id);
    }

    fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

#[derive(Default)]
pub(super) struct Doomed {
    pub(super) entities: OrderedSet,
    pub(super) constraints: OrderedSet,
    /// Face projections that go with every member they derive. A member is
    /// known by its id alone, `<projection id>.<hash>`: the stored member map is
    /// a solve fact and may still be missing.
    pub(super) faces: OrderedSet,
}

impl Doomed {
    /// Whether a stored `$` ref names an element that goes, or a point of it.
    fn takes_ref(&self, reference: Option<&Value>) -> bool {
        self.entities
            .0
            .iter()
            .any(|id| ref_matches_entity(reference, id))
            || self.faces.0.iter().any(|id| {
                reference
                    .and_then(Value::as_str)
                    .and_then(|text| text.strip_prefix('$')?.strip_prefix(id.as_str()))
                    .is_some_and(|rest| rest.starts_with('.'))
            })
    }
}

pub(super) fn refs_deleted_entity(constraint: &Map<String, Value>, doomed: &Doomed) -> bool {
    if CONSTRAINT_REF_FIELDS
        .iter()
        .any(|field| doomed.takes_ref(constraint.get(*field)))
    {
        return true;
    }
    // N-ary refs (ngon sugar): a dangling member ref would break the next
    // lowering, so losing any member removes the whole constraint.
    constraint
        .get("refs")
        .and_then(Value::as_array)
        .is_some_and(|refs| refs.iter().any(|r| doomed.takes_ref(Some(r))))
}

const VERTEX_KEYS: [&str; 10] = [
    "start", "end", "center", "xy", "major1", "major2", "minor1", "minor2", "c1", "c2",
];

/// `resolveVertexRef(known, ref)?.point !== undefined` for one stored group
/// ref: true when the ref names a point of a remaining entity, not a whole one.
fn names_a_point(known: &[String], reference: &Value) -> bool {
    let has = |id: &str| known.iter().any(|known| known == id);
    match reference {
        Value::Object(row) => {
            let Some(entity) = row.get("entity").and_then(Value::as_str) else {
                return false;
            };
            if !has(entity) {
                return false;
            }
            match row.get("point") {
                None | Some(Value::Null) => false,
                Some(Value::String(key)) => {
                    VERTEX_KEYS.contains(&key.as_str()) || fit_point_index(key).is_some()
                }
                Some(_) => false,
            }
        }
        Value::String(text) => {
            let Some(bare) = text.strip_prefix('$') else {
                return false;
            };
            if has(bare) {
                return false;
            }
            let fit_keys = (1..=MAX_FIT_POINT_KEY).map(|k| format!("fit{k}"));
            VERTEX_KEYS
                .iter()
                .map(|key| (*key).to_string())
                .chain(fit_keys)
                .any(|key| {
                    bare.len() > key.len()
                        && bare.ends_with(&key)
                        && has(&bare[..bare.len() - key.len()])
                })
        }
        _ => false,
    }
}

/// The `fit<k>` indices deleted from one fit spline: (feature, entity, k).
type FitDeletes = (String, String, Vec<usize>);

/// One frozen member row to write: (id, kind, construction, params).
type FrozenRow = (String, String, bool, Vec<f64>);

/// The target classification pass: entity and constraint ids per feature, and
/// the `fit<k>` point deletes per fit spline (applied high-to-low later, so
/// every index keeps naming the point the caller saw).
fn classify(doc: &Value, targets: &[String]) -> (Vec<(String, Doomed)>, Vec<FitDeletes>) {
    let mut by_feature: Vec<(String, Doomed)> = Vec::new();
    let mut fit_deletes: Vec<FitDeletes> = Vec::new();
    for target in targets {
        let parts: Vec<&str> = target.split(':').collect();
        let fid = parts.get(1).copied().unwrap_or_default().to_string();
        let slot = match by_feature.iter().position(|(id, _)| *id == fid) {
            Some(index) => index,
            None => {
                by_feature.push((fid.clone(), Doomed::default()));
                by_feature.len() - 1
            }
        };
        let id = parts.get(2).copied().unwrap_or_default();
        match parts[0] {
            "entity" => by_feature[slot].1.entities.insert(id),
            "constraint" => by_feature[slot].1.constraints.insert(id),
            "vertex" => {
                let fit = parts.get(3).and_then(|key| fit_point_index(key));
                let is_fit_spline = find_sketch(doc, &fid)
                    .and_then(|feature| feature.get("entities")?.as_array())
                    .and_then(|rows| {
                        rows.iter()
                            .find(|row| row.get("id").and_then(Value::as_str) == Some(id))
                    })
                    .is_some_and(|row| {
                        row.get("kind").and_then(Value::as_str) == Some("fit_spline")
                    });
                match fit {
                    Some(k) if is_fit_spline => {
                        let entry = fit_deletes
                            .iter()
                            .position(|(f, e, _)| *f == fid && e == id);
                        match entry {
                            Some(index) => {
                                if !fit_deletes[index].2.contains(&k) {
                                    fit_deletes[index].2.push(k);
                                }
                            }
                            None => fit_deletes.push((fid.clone(), id.to_string(), vec![k])),
                        }
                    }
                    _ => by_feature[slot].1.entities.insert(id),
                }
            }
            _ => {}
        }
    }
    (by_feature, fit_deletes)
}

/// A derived member has no row: deleting it records the exclusion on its
/// projection instead, so undo restores it under the same derived id.
fn exclude_derived_members(feature: &mut Map<String, Value>, doomed: &mut Doomed) {
    let Some(constraints) = feature.get_mut("constraints").and_then(Value::as_array_mut) else {
        return;
    };
    // member id -> (constraint index, token); the first owner wins.
    let mut owner: BTreeMap<String, (usize, String)> = BTreeMap::new();
    for (index, constraint) in constraints.iter().enumerate() {
        if constraint.get("kind").and_then(Value::as_str) != Some("projection") {
            continue;
        }
        let Some(members) = constraint.get("members").and_then(Value::as_object) else {
            continue;
        };
        for (token, id) in members {
            if let Some(id) = id.as_str() {
                owner
                    .entry(id.to_string())
                    .or_insert((index, token.clone()));
            }
        }
    }
    for id in doomed.entities.0.clone() {
        let Some((index, token)) = owner.get(&id) else {
            continue;
        };
        if let Some(constraint) = constraints[*index].as_object_mut() {
            let excluded = constraint
                .entry("excluded")
                .or_insert_with(|| Value::Array(Vec::new()));
            if !excluded.is_array() {
                *excluded = Value::Array(Vec::new());
            }
            if let Some(list) = excluded.as_array_mut() {
                if !list.iter().any(|held| held.as_str() == Some(token)) {
                    list.push(Value::from(token.clone()));
                }
            }
        }
        doomed.entities.remove(&id);
    }
}

/// Freeze: the solve's member bytes become rows under the same ids. Only the
/// members the deleted constraint owns are written, and never one the same
/// press already excluded, so a stale payload cannot invent an entity.
fn freeze_members(feature: &mut Map<String, Value>, doomed: &Doomed, rows: &[MaterializedMember]) {
    let mut writes: Vec<FrozenRow> = Vec::new();
    let constraints = feature.get("constraints").and_then(Value::as_array);
    for constraint_id in &doomed.constraints.0 {
        let Some(constraint) = constraints.and_then(|list| {
            list.iter()
                .find(|row| row.get("id").and_then(Value::as_str) == Some(constraint_id))
        }) else {
            continue;
        };
        if constraint.get("kind").and_then(Value::as_str) != Some("projection") {
            continue;
        }
        let Some(members) = constraint.get("members").and_then(Value::as_object) else {
            continue;
        };
        let excluded: Vec<&str> = constraint
            .get("excluded")
            .and_then(Value::as_array)
            .map(|list| list.iter().filter_map(Value::as_str).collect())
            .unwrap_or_default();
        let construction = constraint.get("construction") == Some(&Value::Bool(true));
        for row in rows {
            // The last token naming the id wins, as `new Map(entries)` keeps it.
            let token = members
                .iter()
                .filter(|(_, id)| id.as_str() == Some(row.id.as_str()))
                .map(|(token, _)| token.as_str())
                .next_back();
            let Some(token) = token else { continue };
            if excluded.contains(&token) {
                continue;
            }
            writes.push((
                row.id.clone(),
                row.kind.clone(),
                construction,
                row.params.clone(),
            ));
        }
    }
    for (id, kind, construction, params) in writes {
        super::materialize(feature, &["entities"]);
        if let Some(entities) = feature.get_mut("entities").and_then(Value::as_array_mut) {
            let present = entities
                .iter()
                .any(|row| row.get("id").and_then(Value::as_str) == Some(id.as_str()));
            if !present {
                let mut row = Map::new();
                row.insert("id".to_string(), Value::from(id.clone()));
                row.insert("kind".to_string(), Value::from(kind));
                // The frozen rows inherit the wire's construction flag: they
                // must keep bounding no profile, exactly as the live members did.
                if construction {
                    row.insert("construction".to_string(), Value::Bool(true));
                }
                entities.push(Value::Object(row));
            }
        }
        super::materialize(feature, &["initial"]);
        if let Some(initial) = feature.get_mut("initial").and_then(Value::as_object_mut) {
            let stored = params
                .iter()
                .map(|p| crate::mutations::defs::num(round_stored(*p)))
                .collect();
            initial.insert(id, Value::Array(stored));
        }
    }
}

/// A constraint's id as the GC set keys it. The TypeScript set held `c.id`
/// verbatim, so an id-less row doomed by the cascade took every other id-less
/// row with it; one shared key keeps that, and no string id can equal it.
fn constraint_key(constraint: &Map<String, Value>) -> String {
    match constraint.get("id").and_then(Value::as_str) {
        Some(id) => id.to_string(),
        None => "\u{0}no-id".to_string(),
    }
}

/// Remove the doomed rows, then garbage-collect the constraints that named
/// them. A group shrinks instead: only losing its last member, or being left
/// with one lone point, removes it.
pub(super) fn remove_rows(feature: &mut Map<String, Value>, doomed: &mut Doomed) {
    if !doomed.entities.is_empty() || !doomed.faces.is_empty() {
        if let Some(entities) = feature.get_mut("entities").and_then(Value::as_array_mut) {
            entities.retain(|row| {
                !row.get("id")
                    .and_then(Value::as_str)
                    .is_some_and(|id| doomed.entities.contains(id))
            });
        }
        if let Some(initial) = feature.get_mut("initial").and_then(Value::as_object_mut) {
            for id in &doomed.entities.0 {
                initial.shift_remove(id);
            }
        }
        let remaining: Vec<String> = feature
            .get("entities")
            .and_then(Value::as_array)
            .map(|rows| {
                rows.iter()
                    .filter_map(|row| row.get("id").and_then(Value::as_str))
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();
        if let Some(constraints) = feature.get_mut("constraints").and_then(Value::as_array_mut) {
            for row in constraints.iter_mut() {
                let Some(constraint) = row.as_object_mut() else {
                    continue;
                };
                let id = constraint_key(constraint);
                let is_group = constraint.get("kind").and_then(Value::as_str) == Some("group");
                if is_group {
                    if let Some(refs) = constraint.get("refs").and_then(Value::as_array) {
                        let kept: Vec<Value> = refs
                            .iter()
                            .filter(|r| !doomed.takes_ref(Some(r)))
                            .cloned()
                            .collect();
                        if kept.is_empty() {
                            doomed.constraints.insert(&id);
                        } else if kept.len() != refs.len() {
                            if kept.len() == 1 && names_a_point(&remaining, &kept[0]) {
                                doomed.constraints.insert(&id);
                            } else {
                                constraint.insert("refs".to_string(), Value::Array(kept));
                            }
                        }
                        continue;
                    }
                }
                if refs_deleted_entity(constraint, doomed) {
                    doomed.constraints.insert(&id);
                } else if constraint.contains_key("circle")
                    && doomed.takes_ref(constraint.get("circle"))
                {
                    // An n-gon survives losing its circumcircle: it stays regular
                    // and only loses its centre.
                    constraint.shift_remove("circle");
                }
            }
        }
    }
    if !doomed.constraints.is_empty() {
        if let Some(constraints) = feature.get_mut("constraints").and_then(Value::as_array_mut) {
            constraints.retain(|row| {
                row.as_object().is_none_or(|constraint| {
                    !doomed.constraints.contains(&constraint_key(constraint))
                })
            });
        }
    }
}

pub(crate) fn delete(
    doc: &mut Value,
    targets: &[String],
    materialize: Option<&[MaterializedMember]>,
) {
    let (mut by_feature, fit_deletes) = classify(doc, targets);
    for (fid, doomed) in by_feature.iter_mut() {
        if let Some(feature) = find_sketch_mut(doc, fid) {
            exclude_derived_members(feature, doomed);
        }
    }
    if let Some(rows) = materialize.filter(|rows| !rows.is_empty()) {
        for (fid, doomed) in &by_feature {
            if doomed.constraints.is_empty() {
                continue;
            }
            if let Some(feature) = find_sketch_mut(doc, fid) {
                freeze_members(feature, doomed, rows);
            }
        }
    }
    for (fid, eid, mut indices) in fit_deletes {
        indices.sort_unstable_by(|a, b| b.cmp(a));
        for k in indices {
            delete_fit_point(doc, &fid, &eid, k);
        }
    }
    for (fid, doomed) in by_feature.iter_mut() {
        if let Some(feature) = find_sketch_mut(doc, fid) {
            remove_rows(feature, doomed);
        }
    }
}
