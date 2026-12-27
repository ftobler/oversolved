//! Merging elements that lie on each other, the third job of the sketch cleanup.
//!
//! The plan names pairs whose solved shapes are equal and says which one stays.
//! The other goes, and everything that named it moves to the one that stays:
//! its constraints, and the direct references of other features. Both shapes
//! are equal and the sketch is solved, so nothing moves.
//!
//! A pair that cannot be merged without changing something is left alone, both
//! elements included. The editor reads that off the result, so the rule has no
//! second copy there.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::load::tables::{is_drivable_constraint_kind, resolve_vertex_ref, Resolved};
use crate::mutations::names::driving_sibling_references_name;

use super::constraint_problems::is_copy_of;
use super::delete::{exclude_derived_members, remove_rows, Doomed};
use super::freeze::is_projection;
use super::geometry::{
    fit_point_index, fit_spline_point_count, is_ellipse_axis_key, Handles, CONSTRAINT_REF_FIELDS,
};
use super::{find_sketch, find_sketch_mut};

/// One element of a sketch that lies on an equal one.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct DuplicateElement {
    /// The element that goes.
    pub remove: String,
    /// The equal element that takes over its constraints.
    pub keep: String,
    /// How far the removed element is turned against the kept one, in quarter
    /// turns: 0 for the same direction, 2 for the opposite one. 1 and 3 occur
    /// between ellipses of two equal radii only.
    pub turn: u8,
}

/// The points of an ellipse in the order a quarter turn walks them.
const AXIS_KEYS: [&str; 4] = ["major1", "minor1", "major2", "minor2"];

fn text<'a>(row: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    row.get(key).and_then(Value::as_str)
}

fn rows<'a>(feature: &'a Map<String, Value>, key: &str) -> impl Iterator<Item = &'a Value> {
    let list = feature.get(key).and_then(Value::as_array);
    list.into_iter().flatten()
}

fn has_name(row: &Map<String, Value>) -> bool {
    text(row, "name").is_some_and(|name| !name.trim().is_empty())
}

/// What a sketch knows of one element, a row or a face projection's member.
struct Element {
    kind: String,
    fit_points: Option<usize>,
}

/// Every element of the sketch by id. An excluded member is not in it.
fn elements(feature: &Map<String, Value>) -> BTreeMap<String, Element> {
    let mut found = BTreeMap::new();
    for constraint in rows(feature, "constraints").filter(|row| is_projection(row)) {
        let excluded = constraint.get("excluded").and_then(Value::as_array);
        let members = constraint.get("members").and_then(Value::as_object);
        for (token, member) in members.into_iter().flatten() {
            let gone = excluded.is_some_and(|list| list.iter().any(|held| held == token));
            let (Some(id), false) = (member.as_str(), gone) else {
                continue;
            };
            let cast = constraint.get("cast").and_then(|cast| cast.get(token));
            let kind = cast.and_then(|cast| cast.get("kind")?.as_str());
            let params = cast.and_then(|cast| cast.get("params")?.as_array());
            found.insert(
                id.to_string(),
                Element {
                    kind: kind.unwrap_or_default().to_string(),
                    fit_points: params.and_then(|list| fit_spline_point_count(list.len(), None)),
                },
            );
        }
    }
    for row in rows(feature, "entities").filter_map(Value::as_object) {
        let Some(id) = text(row, "id") else {
            continue;
        };
        let params = feature.get("initial").and_then(|initial| initial.get(id));
        let handles = Handles::from_str(text(row, "handles"));
        let points = params
            .and_then(Value::as_array)
            .and_then(|list| fit_spline_point_count(list.len(), handles));
        found.insert(
            id.to_string(),
            Element {
                kind: text(row, "kind").unwrap_or_default().to_string(),
                fit_points: points,
            },
        );
    }
    found
}

/// A pair the plan names, with what it takes to rewrite a ref to it.
struct Merge<'a> {
    pair: &'a DuplicateElement,
    fit_points: Option<usize>,
    known: BTreeSet<String>,
}

impl Merge<'_> {
    fn is_turned(&self) -> bool {
        self.pair.turn != 0
    }

    /// The key on the kept element of a point the removed one names.
    fn key(&self, key: &str) -> String {
        if is_ellipse_axis_key(key) {
            let at = AXIS_KEYS.iter().position(|held| *held == key).unwrap_or(0);
            return AXIS_KEYS[(at + usize::from(self.pair.turn)) % 4].to_string();
        }
        if !self.is_turned() {
            return key.to_string();
        }
        if let (Some(index), Some(points)) = (fit_point_index(key), self.fit_points) {
            return format!("fit{}", points.saturating_sub(1 + index));
        }
        match key {
            "start" => "end",
            "end" => "start",
            "c1" => "c2",
            "c2" => "c1",
            other => other,
        }
        .to_string()
    }

    fn resolve(&self, reference: Option<&Value>) -> Option<Resolved> {
        resolve_vertex_ref(&self.known, reference?)
    }

    fn names_removed(&self, reference: Option<&Value>) -> bool {
        self.resolve(reference)
            .is_some_and(|at| at.entity == self.pair.remove)
    }

    /// The stored ref on the kept element, or None when it names another one.
    /// `as_point` says the slot takes a curve for its first point.
    fn moved(&self, reference: &Value, as_point: bool) -> Option<Value> {
        let at = self.resolve(Some(reference))?;
        if at.entity != self.pair.remove {
            return None;
        }
        let key = match at.point {
            Some(key) => self.key(&key),
            None if as_point && self.pair.turn == 2 => "end".to_string(),
            None => String::new(),
        };
        Some(Value::from(format!("${}{key}", self.pair.keep)))
    }

    /// Move every operand of one row, and with a reversed line what the row
    /// reads from its direction. Returns whether it named the removed element.
    fn rewrite(&self, row: &mut Map<String, Value>) -> bool {
        let kind = text(row, "kind").unwrap_or_default().to_string();
        let reversed = |field: &str| self.pair.turn == 2 && self.names_removed(row.get(field));
        let (a_reversed, b_reversed) = (reversed("a"), reversed("b"));
        let mut touched = false;
        for field in CONSTRAINT_REF_FIELDS.iter().chain(&["circle"]) {
            let as_point = kind.starts_with("point_distance")
                || (kind == "midpoint" && *field != "line")
                || (kind == "line_distance" && *field == "b" && !self.spans_two_lines(row));
            if let Some(moved) = row.get(*field).and_then(|held| self.moved(held, as_point)) {
                row.insert((*field).to_string(), moved);
                touched = true;
            }
        }
        if let Some(refs) = row.get_mut("refs").and_then(Value::as_array_mut) {
            for held in refs {
                if let Some(moved) = self.moved(held, false) {
                    *held = moved;
                    touched = true;
                }
            }
        }
        let sign = row.get("sign").and_then(Value::as_f64);
        if kind == "angle" && a_reversed != b_reversed {
            // The number shown stays the same: it now names the other wedge.
            if row.shift_remove("supplement") != Some(Value::Bool(true)) {
                row.insert("supplement".to_string(), Value::Bool(true));
            }
            if let Some(sign) = sign {
                row.insert("sign".to_string(), crate::mutations::defs::num(-sign));
            }
        }
        if kind == "line_distance" && a_reversed {
            let sign = -sign.unwrap_or(1.0);
            row.insert("sign".to_string(), crate::mutations::defs::num(sign));
        }
        touched
    }

    /// Whether a line distance holds two whole lines apart. Otherwise it
    /// measures to a point, which a bare curve gives as its start.
    fn spans_two_lines(&self, row: &Map<String, Value>) -> bool {
        ["a", "b"].iter().all(|field| {
            self.resolve(row.get(*field))
                .is_some_and(|at| at.point.is_none())
        })
    }

    /// Whether a moved row says something about the kept element alone that is
    /// always true: two copies held together, or no distance between them.
    fn is_empty_statement(&self, row: &Map<String, Value>) -> bool {
        let (a, b) = if row.contains_key("line") && row.contains_key("arc") {
            ("line", "arc")
        } else {
            ("a", "b")
        };
        let (Some(a), Some(b)) = (self.resolve(row.get(a)), self.resolve(row.get(b))) else {
            return false;
        };
        if a.entity != self.pair.keep || b.entity != self.pair.keep {
            return false;
        }
        let on_curve = |point: &Option<String>| {
            point.as_deref().is_some_and(|key| {
                matches!(key, "start" | "end")
                    || is_ellipse_axis_key(key)
                    || fit_point_index(key).is_some()
            })
        };
        a.point == b.point
            || (matches!(
                text(row, "kind"),
                Some("coincident" | "colinear" | "line_distance")
            ) && ((a.point.is_none() && on_curve(&b.point))
                || (b.point.is_none() && on_curve(&a.point))))
    }

    /// Whether merging would change something. An n-gon needs its sides to be
    /// different elements that run one way, a docked point needs the tangent it
    /// sits on, a copy projected from this element needs it, and a feature that
    /// takes a whole curve also takes its direction.
    fn is_blocked(&self, doc: &Value, sketch: &str, feature: &Map<String, Value>) -> bool {
        let DuplicateElement { remove, keep, .. } = self.pair;
        let row_map = || rows(feature, "constraints").filter_map(Value::as_object);
        let names = |reference: &Value, id: &str| {
            self.resolve(Some(reference))
                .is_some_and(|at| at.entity == id)
        };
        let joins_both = |row: &Map<String, Value>| {
            ["a", "b"].iter().all(|field| {
                row.get(*field)
                    .is_some_and(|held| names(held, remove) || names(held, keep))
            })
        };
        let direct = format!("@{sketch}/{remove}");
        let sourced = |source: &str| {
            names(&Value::from(source), remove)
                || source
                    .strip_prefix(&direct)
                    .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
        };
        row_map().any(|row| match text(row, "kind") {
            Some("ngon") => {
                let has = |id: &str| rows(row, "refs").any(|held| names(held, id));
                has(remove) && (self.is_turned() || has(keep))
            }
            Some("dock") => row_map()
                .filter(|host| text(host, "id") == text(row, "host"))
                .any(joins_both),
            Some("projection") => text(row, "source").is_some_and(sourced),
            _ => false,
        }) || (self.is_turned() && names_exactly(doc, &direct))
    }
}

fn names_exactly(value: &Value, wanted: &str) -> bool {
    match value {
        Value::String(text) => text == wanted,
        Value::Array(list) => list.iter().any(|value| names_exactly(value, wanted)),
        Value::Object(map) => map.values().any(|value| names_exactly(value, wanted)),
        _ => false,
    }
}

/// A group names each element once, and a whole element holds its own points.
fn drop_repeated_members(merge: &Merge, row: &mut Map<String, Value>) {
    // None for another element, else whether the ref names the whole kept one.
    let whole = |held: &Value| {
        let at = merge.resolve(Some(held))?;
        (at.entity == merge.pair.keep).then(|| at.point.is_none_or(|key| key == "xy"))
    };
    let Some(refs) = row.get_mut("refs").and_then(Value::as_array_mut) else {
        return;
    };
    let first_whole = refs.iter().position(|held| whole(held) == Some(true));
    let mut kept: Vec<Value> = Vec::new();
    for (index, held) in refs.drain(..).enumerate() {
        let covered = whole(&held).is_some() && first_whole.is_some_and(|first| first != index);
        if !covered && !kept.contains(&held) {
            kept.push(held);
        }
    }
    *refs = kept;
}

/// A group of one point holds nothing.
fn is_lone_point(merge: &Merge, row: &Map<String, Value>) -> bool {
    let mut refs = rows(row, "refs");
    let (Some(only), None) = (refs.next(), refs.next()) else {
        return false;
    };
    merge
        .resolve(Some(only))
        .is_some_and(|at| at.point.is_some_and(|key| key != "xy"))
}

/// Of two rows that say the same, take one out. The earlier one stays, but a
/// named dimension always does: an expression may read its name. Two named ones
/// both stay and the later one only measures, unless a dimension of this sketch
/// reads it, because it could not read a measured value.
fn resolve_copy(feature: &mut Map<String, Value>, gone: &mut [bool], first: usize, second: usize) {
    let named = |feature: &Map<String, Value>, index: usize| {
        rows(feature, "constraints")
            .nth(index)
            .and_then(Value::as_object)
            .is_some_and(has_name)
    };
    let (keep, drop) = match (named(feature, first), named(feature, second)) {
        (true, true) => {
            let measures = [second, first].into_iter().find(|&index| {
                let row = rows(feature, "constraints")
                    .nth(index)
                    .and_then(Value::as_object);
                row.is_some_and(|row| {
                    let id = text(row, "id").unwrap_or_default();
                    let name = text(row, "name").unwrap_or_default().trim();
                    text(row, "kind").is_some_and(is_drivable_constraint_kind)
                        && !driving_sibling_references_name(feature, id, name)
                })
            });
            if let Some(row) = measures.and_then(|index| row_mut(feature, index)) {
                row.insert("driven".to_string(), Value::Bool(true));
            }
            return;
        }
        (false, true) => (second, first),
        _ => (first, second),
    };
    gone[drop] = true;
    let row = |index: usize| {
        rows(feature, "constraints")
            .nth(index)
            .and_then(Value::as_object)
    };
    let id = |index: usize| row(index).and_then(|row| row.get("id")).cloned();
    let holds = row(drop).is_some_and(|row| row.contains_key("hold"));
    let (kept_id, dropped_id) = (id(keep), id(drop));
    if let (true, Some(row)) = (holds, row_mut(feature, keep)) {
        row.insert("hold".to_string(), Value::Bool(true));
    }
    let list = feature.get_mut("constraints").and_then(Value::as_array_mut);
    for row in list.into_iter().flatten().filter_map(Value::as_object_mut) {
        if let (true, Some(kept)) = (
            row.contains_key("host") && row.get("host") == dropped_id.as_ref(),
            &kept_id,
        ) {
            row.insert("host".to_string(), kept.clone());
        }
    }
}

fn row_mut(feature: &mut Map<String, Value>, index: usize) -> Option<&mut Map<String, Value>> {
    feature
        .get_mut("constraints")?
        .get_mut(index)?
        .as_object_mut()
}

/// Move the removed element's constraints to the kept one and drop the rows
/// that say nothing new there. The removed element's own projection is left:
/// it goes with the element.
fn move_constraints(feature: &mut Map<String, Value>, merge: &Merge) {
    let count = rows(feature, "constraints").count();
    let mut gone = vec![false; count];
    let mut moved = Vec::new();
    for (index, gone) in gone.iter_mut().enumerate() {
        let Some(row) =
            row_mut(feature, index).filter(|row| text(row, "kind") != Some("projection"))
        else {
            continue;
        };
        if !merge.rewrite(row) {
            continue;
        }
        if text(row, "kind") == Some("group") {
            drop_repeated_members(merge, row);
            *gone = is_lone_point(merge, row);
        } else {
            *gone = !has_name(row) && merge.is_empty_statement(row);
        }
        if !*gone {
            moved.push(index);
        }
    }
    for &index in &moved {
        for other in 0..count {
            if other == index || gone[index] || gone[other] {
                continue;
            }
            let row = |index: usize| {
                rows(feature, "constraints")
                    .nth(index)
                    .and_then(Value::as_object)
            };
            let same = row(other)
                .zip(row(index))
                .is_some_and(|(held, row)| is_copy_of(held, row));
            if same {
                resolve_copy(feature, &mut gone, index.min(other), index.max(other));
            }
        }
    }
    if let Some(list) = feature.get_mut("constraints").and_then(Value::as_array_mut) {
        let mut gone = gone.into_iter();
        list.retain(|_| !gone.next().unwrap_or(false));
    }
}

/// Point the direct references of every feature at the kept element. A picked
/// face or area keeps its query: it is named after the element that made it.
fn move_references(value: &mut Value, merge: &Merge, sketch: &str) {
    match value {
        Value::String(text) => {
            if let Some(moved) = moved_reference(text, merge, sketch) {
                *text = moved;
            }
        }
        Value::Array(list) => {
            for index in (0..list.len()).rev() {
                let before = list[index].clone();
                move_references(&mut list[index], merge, sketch);
                // Both copies were picked: the kept one is in the list already.
                let is_moved = before.is_string() && list[index] != before;
                if is_moved && list.iter().filter(|held| **held == list[index]).count() > 1 {
                    list.remove(index);
                }
            }
        }
        Value::Object(map) => {
            for (_, value) in map.iter_mut() {
                move_references(value, merge, sketch);
            }
        }
        _ => {}
    }
}

fn moved_reference(reference: &str, merge: &Merge, sketch: &str) -> Option<String> {
    let rest = reference
        .strip_prefix('@')?
        .strip_prefix(sketch)?
        .strip_prefix('/')?
        .strip_prefix(merge.pair.remove.as_str())?;
    let kept = format!("@{sketch}/{}", merge.pair.keep);
    if rest.is_empty() {
        return Some(kept);
    }
    let key = rest.strip_prefix('/')?;
    Some(format!("{kept}/{}", merge.key(key)))
}

/// Merge every pair of one sketch's plan. Returns whether all of them were: a
/// pair whose elements are gone, or that cannot be merged, is left alone.
pub(super) fn merge_duplicates(doc: &mut Value, sketch: &str, pairs: &[DuplicateElement]) -> bool {
    let mut all = true;
    for pair in pairs {
        all &= merge_pair(doc, sketch, pair);
    }
    all
}

fn merge_pair(doc: &mut Value, sketch: &str, pair: &DuplicateElement) -> bool {
    let Some(feature) = find_sketch(doc, sketch) else {
        return false;
    };
    let found = elements(feature);
    let (Some(removed), Some(kept)) = (found.get(&pair.remove), found.get(&pair.keep)) else {
        return false;
    };
    // A member that was never cast has no known kind.
    let same_kind = removed.kind.is_empty() || kept.kind.is_empty() || removed.kind == kept.kind;
    // Without its point count a reversed fit spline cannot name its fit points.
    let uncounted = removed.kind == "fit_spline" && removed.fit_points.is_none();
    let merge = Merge {
        pair,
        fit_points: removed.fit_points,
        known: found.keys().cloned().collect(),
    };
    if pair.remove == pair.keep
        || pair.turn > 3
        || !same_kind
        || (uncounted && merge.is_turned())
        || merge.is_blocked(doc, sketch, feature)
    {
        return false;
    }
    if let Some(feature) = find_sketch_mut(doc, sketch) {
        move_constraints(feature, &merge);
        let mut doomed = Doomed::default();
        doomed.entities.insert(&pair.remove);
        exclude_derived_members(feature, &mut doomed);
        remove_rows(feature, &mut doomed);
    }
    if let Some(features) = doc.get_mut("features") {
        move_references(features, &merge, sketch);
    }
    true
}
