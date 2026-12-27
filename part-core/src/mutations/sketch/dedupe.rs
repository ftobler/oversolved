//! Merging elements that lie on each other, the third job of the sketch cleanup.
//!
//! The plan names pairs whose solved shapes are equal and says which one stays.
//! The other goes, and everything that named it moves to the one that stays:
//! its constraints, and the direct references of other features. Both shapes
//! are equal and the sketch is solved, so nothing moves.
//!
//! A pair that cannot be merged without changing something is left alone, both
//! elements included. The editor asks `mergeable_duplicates` before it offers
//! the cleanup, so the rule has no second copy there.
//!
//! All pairs are decided first and applied in one pass over the document: a
//! drawing pasted twice brings a thousand of them.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::load::tables::{is_drivable_constraint_kind, resolve_vertex_ref, Resolved};
use crate::mutations::names::driving_sibling_references_name;

use super::constraint_duplicates::{copy_key, is_copy_of};
use super::freeze::is_projection;
use super::geometry::{
    fit_point_index, fit_spline_point_count, is_ellipse_axis_key, Handles, CONSTRAINT_REF_FIELDS,
};
use super::refs::{parse_sketch_ref, Spelling};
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

/// Where the references to a merged element go.
struct Move {
    keep: String,
    turn: u8,
    kind: String,
    fit_points: Option<usize>,
}

impl Move {
    /// The key on the kept element of a point the removed one names.
    fn key(&self, key: &str) -> String {
        if is_ellipse_axis_key(key) {
            let at = AXIS_KEYS.iter().position(|held| *held == key).unwrap_or(0);
            return AXIS_KEYS[(at + usize::from(self.turn)) % 4].to_string();
        }
        if self.turn == 0 {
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

    /// The point a bare curve stands for in a slot that takes a point: an open
    /// curve gives its start, a closed one its centre.
    fn bare_point(&self) -> &str {
        let open = matches!(self.kind.as_str(), "line" | "spline" | "fit_spline");
        if self.turn == 2 && open {
            "end"
        } else {
            ""
        }
    }
}

/// The rows and references that can forbid a merge, each read once.
struct Guards {
    // Element to the rows that need it to differ from the others they name: the
    // sides of an n-gon, and the two curves of a tangent a docked point sits on.
    apart: BTreeMap<String, BTreeSet<usize>>,
    sides: BTreeSet<String>,
    // Elements another one of the sketch is projected from.
    sources: BTreeSet<String>,
    // Elements some feature takes as a whole curve, direction included.
    directed: BTreeSet<String>,
}

impl Guards {
    fn new(doc: &Value, sketch: &str, known: &BTreeSet<String>) -> Self {
        let mut guards = Self {
            apart: BTreeMap::new(),
            sides: BTreeSet::new(),
            sources: BTreeSet::new(),
            directed: BTreeSet::new(),
        };
        let list = || {
            let feature = find_sketch(doc, sketch);
            let list = feature.map(|feature| rows(feature, "constraints"));
            list.into_iter().flatten().filter_map(Value::as_object)
        };
        let hosts: BTreeSet<&str> = list()
            .filter(|row| text(row, "kind") == Some("dock"))
            .filter_map(|row| text(row, "host"))
            .collect();
        let entity = |held: &Value| resolve_vertex_ref(known, held).map(|at| at.entity);
        for (index, row) in list().enumerate() {
            let mut apart: Vec<String> = Vec::new();
            if text(row, "kind") == Some("ngon") {
                apart = rows(row, "refs").filter_map(entity).collect();
                guards.sides.extend(apart.iter().cloned());
            } else if text(row, "id").is_some_and(|id| hosts.contains(id)) {
                let ends = ["a", "b"].iter().filter_map(|key| row.get(*key));
                apart = ends.filter_map(entity).collect();
            } else if let ("projection", Some(source)) =
                (text(row, "kind").unwrap_or_default(), row.get("source"))
            {
                let named = source.as_str().and_then(parse_sketch_ref);
                let own = named.filter(|named| named.sketch == sketch);
                let own = own.map(|named| named.entity.to_string());
                guards.sources.extend(own.or_else(|| entity(source)));
            }
            for id in apart {
                guards.apart.entry(id).or_default().insert(index);
            }
        }
        for feature in doc
            .get("features")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            // Only a hole reads which point a vertex pick names. The others take
            // the curve it is on.
            let points = feature.get("kind").and_then(Value::as_str) == Some("hole");
            note_directed(feature, sketch, points, &mut guards.directed);
        }
        guards
    }

    fn forbid(&self, pair: &DuplicateElement) -> bool {
        let turned = pair.turn != 0;
        let together = self
            .apart
            .get(&pair.remove)
            .zip(self.apart.get(&pair.keep))
            .is_some_and(|(a, b)| !a.is_disjoint(b));
        together
            || self.sources.contains(&pair.remove)
            || (turned
                && (self.sides.contains(&pair.remove) || self.directed.contains(&pair.remove)))
    }

    /// From here on the kept element is what the removed one was.
    fn merge(&mut self, pair: &DuplicateElement) {
        if let Some(rows) = self.apart.remove(&pair.remove) {
            self.apart
                .entry(pair.keep.clone())
                .or_default()
                .extend(rows);
        }
        for set in [&mut self.sides, &mut self.directed] {
            if set.contains(&pair.remove) {
                set.insert(pair.keep.clone());
            }
        }
    }
}

fn note_directed(value: &Value, sketch: &str, points: bool, found: &mut BTreeSet<String>) {
    match value {
        Value::String(text) => {
            let named = parse_sketch_ref(text).filter(|named| named.sketch == sketch);
            let Some(named) = named else { return };
            if named.key.is_none() || (named.spelling == Spelling::Vertex && !points) {
                found.insert(named.entity.to_string());
            }
        }
        Value::Array(list) => list
            .iter()
            .for_each(|value| note_directed(value, sketch, points, found)),
        Value::Object(map) => map
            .values()
            .for_each(|value| note_directed(value, sketch, points, found)),
        _ => {}
    }
}

/// The merges of one sketch, decided but not yet applied.
struct Merges {
    // Every element the sketch had, the merged ones included.
    known: BTreeSet<String>,
    moves: BTreeMap<String, Move>,
}

/// Decide every pair in order; the answers line up with `pairs`.
fn decide(doc: &Value, sketch: &str, pairs: &[DuplicateElement]) -> (Merges, Vec<bool>) {
    let mut left = find_sketch(doc, sketch).map(elements).unwrap_or_default();
    let known: BTreeSet<String> = left.keys().cloned().collect();
    let mut guards = Guards::new(doc, sketch, &known);
    let mut moves: BTreeMap<String, Move> = BTreeMap::new();
    let mut kept = BTreeSet::new();
    let mut decide = |pair: &DuplicateElement| {
        let (Some(removed), Some(keep)) = (left.get(&pair.remove), left.get(&pair.keep)) else {
            return false;
        };
        // A member that was never cast has no known kind.
        let kind = if removed.kind.is_empty() {
            &keep.kind
        } else {
            &removed.kind
        };
        let same_kind = keep.kind.is_empty() || keep.kind == *kind;
        // A turned element moves its points by its kind and its point count.
        let unread = kind.is_empty() || (kind == "fit_spline" && removed.fit_points.is_none());
        if pair.remove == pair.keep
            || pair.turn > 3
            || !same_kind
            || (pair.turn != 0 && unread)
            || guards.forbid(pair)
        {
            return false;
        }
        let moved = Move {
            keep: pair.keep.clone(),
            turn: pair.turn,
            kind: kind.clone(),
            fit_points: removed.fit_points,
        };
        guards.merge(pair);
        left.remove(&pair.remove);
        // The removed element may have taken over another one before.
        if kept.contains(&pair.remove) {
            for earlier in moves.values_mut().filter(|held| held.keep == pair.remove) {
                earlier.keep.clone_from(&pair.keep);
                earlier.turn = (earlier.turn + pair.turn) % 4;
            }
        }
        kept.insert(pair.keep.clone());
        moves.insert(pair.remove.clone(), moved);
        true
    };
    let answers = pairs.iter().map(&mut decide).collect();
    (Merges { known, moves }, answers)
}

/// Which pairs `merge_duplicates` would merge, in the order given.
pub(crate) fn mergeable_duplicates(
    doc: &Value,
    sketch: &str,
    pairs: &[DuplicateElement],
) -> Vec<bool> {
    decide(doc, sketch, pairs).1
}

impl Merges {
    fn resolve(&self, reference: Option<&Value>) -> Option<Resolved> {
        resolve_vertex_ref(&self.known, reference?)
    }

    /// The stored ref on the kept element, or None when nothing moves it.
    /// `as_point` says the slot takes a curve for one of its points.
    fn moved(&self, reference: &Value, as_point: bool) -> Option<Value> {
        let at = self.resolve(Some(reference))?;
        let to = self.moves.get(&at.entity)?;
        let key = match at.point {
            Some(key) => to.key(&key),
            None if as_point => to.bare_point().to_string(),
            None => String::new(),
        };
        Some(Value::from(format!("${}{key}", to.keep)))
    }

    /// Move every operand of one row, and with a reversed line what the row
    /// reads from its direction. Returns whether it named a removed element.
    fn rewrite(&self, row: &mut Map<String, Value>) -> bool {
        let kind = text(row, "kind").unwrap_or_default().to_string();
        let reversed = |field: &str| {
            self.resolve(row.get(field))
                .and_then(|at| self.moves.get(&at.entity))
                .is_some_and(|to| to.turn == 2)
        };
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

    /// Whether a moved row says something about one element alone that is always
    /// true: two copies held together, or no distance between them.
    fn is_empty_statement(&self, row: &Map<String, Value>) -> bool {
        let (a, b) = if row.contains_key("line") && row.contains_key("arc") {
            ("line", "arc")
        } else {
            ("a", "b")
        };
        let (Some(a), Some(b)) = (self.resolve(row.get(a)), self.resolve(row.get(b))) else {
            return false;
        };
        if a.entity != b.entity {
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

    /// A group names each element once, and a whole element holds its own
    /// points.
    fn drop_repeated_members(&self, row: &mut Map<String, Value>) {
        let Some(refs) = row.get_mut("refs").and_then(Value::as_array_mut) else {
            return;
        };
        let is_whole = |at: &Resolved| at.point.as_deref().is_none_or(|key| key == "xy");
        let named: Vec<Option<Resolved>> =
            refs.iter().map(|held| self.resolve(Some(held))).collect();
        let mut whole: BTreeMap<&str, usize> = BTreeMap::new();
        for (index, at) in named.iter().enumerate() {
            if let Some(at) = at.as_ref().filter(|at| is_whole(at)) {
                whole.entry(&at.entity).or_insert(index);
            }
        }
        let mut seen = BTreeSet::new();
        let mut index = 0;
        refs.retain(|_| {
            let at = named[index].as_ref();
            let stays = at.is_none_or(|at| {
                whole.get(at.entity.as_str()).map_or_else(
                    || seen.insert((&at.entity, &at.point)),
                    |first| *first == index,
                )
            });
            index += 1;
            stays
        });
    }

    /// A group of one point holds nothing.
    fn is_lone_point(&self, row: &Map<String, Value>) -> bool {
        let mut refs = rows(row, "refs");
        let (Some(only), None) = (refs.next(), refs.next()) else {
            return false;
        };
        self.resolve(Some(only))
            .is_some_and(|at| at.point.is_some_and(|key| key != "xy"))
    }

    /// Move the removed elements' constraints to the kept ones and drop the
    /// rows that say nothing new there, the projections of the removed elements
    /// included.
    fn move_constraints(&self, feature: &mut Map<String, Value>) {
        let Some(Value::Array(mut list)) = feature.get_mut("constraints").map(Value::take) else {
            return;
        };
        let mut gone = vec![false; list.len()];
        let mut moved = Vec::new();
        for (index, row) in list.iter_mut().enumerate() {
            if is_projection(row) {
                gone[index] = self
                    .resolve(row.get("target"))
                    .is_some_and(|at| self.moves.contains_key(&at.entity));
                self.exclude_members(row);
                continue;
            }
            let Some(row) = row.as_object_mut() else {
                continue;
            };
            if !self.rewrite(row) {
                continue;
            }
            if text(row, "kind") == Some("group") {
                self.drop_repeated_members(row);
                gone[index] = self.is_lone_point(row);
            } else {
                gone[index] = !has_name(row) && self.is_empty_statement(row);
            }
            if !gone[index] {
                moved.push(index);
            }
        }
        let named = drop_copies(&mut list, &mut gone, &moved);
        let mut gone = gone.into_iter();
        list.retain(|_| !gone.next().unwrap_or(false));
        feature.insert("constraints".to_string(), Value::Array(list));
        measure_named_copies(feature, &named);
    }

    /// A removed face member has no row: its projection leaves it out instead.
    fn exclude_members(&self, projection: &mut Value) {
        let members = projection.get("members").and_then(Value::as_object);
        let tokens: Vec<Value> = members
            .into_iter()
            .flatten()
            .filter(|(_, id)| id.as_str().is_some_and(|id| self.moves.contains_key(id)))
            .map(|(token, _)| Value::from(token.clone()))
            .collect();
        let Some(row) = projection.as_object_mut().filter(|_| !tokens.is_empty()) else {
            return;
        };
        let excluded = row
            .entry("excluded")
            .or_insert_with(|| Value::Array(Vec::new()));
        if let Some(list) = excluded.as_array_mut() {
            let new = tokens.into_iter().filter(|token| !list.contains(token));
            let new: Vec<Value> = new.collect();
            list.extend(new);
        }
    }

    /// Point the references of every feature at the kept elements. A picked face
    /// or area keeps its query: it is named after the element that made it.
    fn move_references(&self, value: &mut Value, sketch: &str) {
        match value {
            Value::String(text) => {
                if let Some(moved) = self.moved_reference(text, sketch) {
                    *text = moved;
                }
            }
            Value::Array(list) => {
                let moves: Vec<bool> = list
                    .iter()
                    .map(|value| {
                        let text = value.as_str();
                        text.is_some_and(|text| self.moved_reference(text, sketch).is_some())
                    })
                    .collect();
                for value in list.iter_mut() {
                    self.move_references(value, sketch);
                }
                if moves.contains(&true) {
                    drop_repeated_picks(list, &moves);
                }
            }
            Value::Object(map) => {
                for (_, value) in map.iter_mut() {
                    self.move_references(value, sketch);
                }
            }
            _ => {}
        }
    }

    fn moved_reference(&self, reference: &str, sketch: &str) -> Option<String> {
        let named = parse_sketch_ref(reference).filter(|named| named.sketch == sketch)?;
        let to = self.moves.get(named.entity)?;
        let key = named.key.map(|key| to.key(key));
        Some(named.renamed(&to.keep, key.as_deref()))
    }
}

/// Both copies were picked: the moved pick goes when the list already has one of
/// the same place, whatever its spelling.
fn drop_repeated_picks(list: &mut Vec<Value>, moved: &[bool]) {
    let place = |value: &Value| {
        let named = parse_sketch_ref(value.as_str()?)?;
        let key = named.key.map(str::to_string);
        Some((named.sketch.to_string(), named.entity.to_string(), key))
    };
    let mut seen: BTreeSet<_> = list
        .iter()
        .zip(moved)
        .filter(|(_, moved)| !**moved)
        .filter_map(|(value, _)| place(value))
        .collect();
    let mut moved = moved.iter();
    list.retain(|value| {
        moved.next() != Some(&true) || place(value).is_none_or(|place| seen.insert(place))
    });
}

/// Of rows that say the same, keep one. The earlier one stays, but a named
/// dimension always does: an expression may read its name. Returns the pairs of
/// named ones, which both stay.
fn drop_copies(list: &mut [Value], gone: &mut [bool], moved: &[usize]) -> Vec<[String; 2]> {
    let mut alike: BTreeMap<Vec<String>, Vec<usize>> = BTreeMap::new();
    for (index, row) in list.iter().enumerate() {
        if let (false, false, Some(row)) = (gone[index], is_projection(row), row.as_object()) {
            alike.entry(copy_key(row)).or_default().push(index);
        }
    }
    let row = |list: &[Value], index: usize| list[index].as_object().cloned().unwrap_or_default();
    let id = |row: &Map<String, Value>| text(row, "id").unwrap_or_default().to_string();
    let mut named = Vec::new();
    // A docked point follows the row it sits on.
    let mut hosts: BTreeMap<String, String> = BTreeMap::new();
    for &index in moved {
        let candidates = alike.get(&copy_key(&row(list, index)));
        for &other in candidates.into_iter().flatten() {
            if other == index || gone[index] || gone[other] {
                continue;
            }
            let (first, second) = (index.min(other), index.max(other));
            let (first_row, second_row) = (row(list, first), row(list, second));
            if !is_copy_of(&first_row, &second_row) {
                continue;
            }
            let (keep, drop) = match (has_name(&first_row), has_name(&second_row)) {
                (true, true) => {
                    named.push([id(&first_row), id(&second_row)]);
                    continue;
                }
                (false, true) => (second, first),
                _ => (first, second),
            };
            gone[drop] = true;
            let dropped = row(list, drop);
            if let (true, Some(kept)) = (dropped.contains_key("hold"), list[keep].as_object_mut()) {
                kept.insert("hold".to_string(), Value::Bool(true));
            }
            hosts.insert(id(&dropped), id(&row(list, keep)));
        }
    }
    for row in list.iter_mut().filter_map(Value::as_object_mut) {
        let mut host = text(row, "host").unwrap_or_default();
        let mut moved = None;
        // The row that stayed can have gone in its turn. Bounded, because a
        // document can repeat an id.
        for _ in 0..hosts.len() {
            let Some(next) = hosts.get(host) else { break };
            host = next;
            moved = Some(next.clone());
        }
        if let Some(host) = moved {
            row.insert("host".to_string(), Value::from(host));
        }
    }
    named
}

/// Of two named dimensions that say the same the later one only measures,
/// unless a dimension of this sketch reads it, because it could not read a
/// measured value.
fn measure_named_copies(feature: &mut Map<String, Value>, pairs: &[[String; 2]]) {
    for [first, second] in pairs {
        let row = |id: &str| {
            let mut list = rows(feature, "constraints").filter_map(Value::as_object);
            list.position(|row| text(row, "id") == Some(id))
        };
        let (Some(first), Some(second)) = (row(first), row(second)) else {
            continue;
        };
        let at = |index: usize| feature.get("constraints")?.get(index)?.as_object();
        let drives = |index: &usize| at(*index).is_some_and(|row| !row.contains_key("driven"));
        if ![first, second].iter().all(drives) {
            continue;
        }
        let measures = [second, first].into_iter().find(|&index| {
            at(index).is_some_and(|row| {
                let id = text(row, "id").unwrap_or_default();
                let name = text(row, "name").unwrap_or_default().trim();
                text(row, "kind").is_some_and(is_drivable_constraint_kind)
                    && !driving_sibling_references_name(feature, id, name)
            })
        });
        let list = feature.get_mut("constraints").and_then(Value::as_array_mut);
        let row = list
            .zip(measures)
            .and_then(|(list, index)| list[index].as_object_mut());
        if let Some(row) = row {
            row.insert("driven".to_string(), Value::Bool(true));
        }
    }
}

/// Merge every pair of one sketch's plan. Returns whether all of them were: a
/// pair whose elements are gone, or that cannot be merged, is left alone.
pub(super) fn merge_duplicates(doc: &mut Value, sketch: &str, pairs: &[DuplicateElement]) -> bool {
    let (merges, answers) = decide(doc, sketch, pairs);
    if let Some(feature) = find_sketch_mut(doc, sketch).filter(|_| !merges.moves.is_empty()) {
        merges.move_constraints(feature);
        if let Some(entities) = feature.get_mut("entities").and_then(Value::as_array_mut) {
            entities.retain(|row| {
                let id = row.get("id").and_then(Value::as_str);
                !id.is_some_and(|id| merges.moves.contains_key(id))
            });
        }
        if let Some(initial) = feature.get_mut("initial").and_then(Value::as_object_mut) {
            initial.retain(|id, _| !merges.moves.contains_key(id));
        }
        if let Some(features) = doc.get_mut("features") {
            merges.move_references(features, sketch);
        }
    }
    answers.iter().all(|merged| *merged)
}
