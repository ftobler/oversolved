//! Which redundant constraints another constraint still depends on. Redundant
//! means the equations of a row are implied by the others, but some rows are
//! also read by another row, which changes meaning or disappears without them.
//! The twin is `app/src/utils/yamlMutations/cleanupDependencies.ts`; the two
//! must agree.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{Map, Value};

use crate::load::tables::{resolve_vertex_ref, Resolved};

type Row<'a> = &'a Map<String, Value>;

/// What the refs of one sketch resolve against, face members included.
struct Known {
    ids: BTreeSet<String>,
    kinds: BTreeMap<String, String>,
}

impl Known {
    fn new(feature: &Map<String, Value>) -> Self {
        let rows = |key: &str| {
            feature
                .get(key)
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
        };
        let mut kinds = BTreeMap::new();
        for entity in rows("entities") {
            if let Some(id) = text(entity.get("id")) {
                let kind = text(entity.get("kind")).unwrap_or_default();
                kinds.insert(id.to_string(), kind.to_string());
            }
        }
        for constraint in rows("constraints") {
            let members = constraint.get("members").and_then(Value::as_object);
            for (token, member) in members.into_iter().flatten() {
                let cast = constraint.get("cast").and_then(|cast| cast.get(token));
                let kind = text(cast.and_then(|cast| cast.get("kind"))).unwrap_or_default();
                if let Some(id) = member.as_str() {
                    kinds.insert(id.to_string(), kind.to_string());
                }
            }
        }
        Self {
            ids: kinds.keys().cloned().collect(),
            kinds,
        }
    }

    fn resolve(&self, reference: Option<&Value>) -> Option<Resolved> {
        resolve_vertex_ref(&self.ids, reference?)
    }

    fn operands(&self, row: Row) -> Option<(Resolved, Resolved)> {
        let (a, b) = if row.contains_key("line") && row.contains_key("arc") {
            ("line", "arc")
        } else {
            ("a", "b")
        };
        Some((self.resolve(row.get(a))?, self.resolve(row.get(b))?))
    }

    /// One key per point the solver treats as one: a bare circle is its centre,
    /// a bare line or arc its start. None for a whole curve when `strict`.
    fn point_key(&self, side: &Resolved, strict: bool) -> Option<(String, String)> {
        let kind = self.kinds.get(&side.entity).map_or("", String::as_str);
        let point = match (kind, &side.point) {
            ("point", _) => "",
            (_, None) if strict => return None,
            ("circle", _) => "center",
            (_, point) => point.as_deref().unwrap_or("start"),
        };
        Some((side.entity.clone(), point.to_string()))
    }
}

fn text(value: Option<&Value>) -> Option<&str> {
    value.and_then(Value::as_str)
}

fn kind_of<'a>(row: Row<'a>) -> &'a str {
    text(row.get("kind")).unwrap_or_default()
}

/// A colinear row reaches the solver as a coincident.
fn is_coincident(row: Row) -> bool {
    matches!(kind_of(row), "coincident" | "colinear")
}

/// What one row reads from the others.
#[derive(PartialEq)]
enum Reads {
    Nothing,
    Host,
    Contact(Option<String>, Option<String>),
    Arcs(Vec<(String, bool)>),
}

/// Where the first coincident of both curves says a tangent touches. The solver
/// writes the tangent for that contact; without one a spline tangent is not used
/// at all, and the others fall back to a form that is singular at the contact.
fn tangent_contact(tangent: Row, rows: &[Row], known: &Known) -> Reads {
    let is_end = |side: &Resolved| matches!(side.point.as_deref(), Some("start" | "end"));
    let Some(curves) = known.operands(tangent) else {
        return Reads::Nothing;
    };
    for row in rows.iter().filter(|row| is_coincident(row)) {
        let Some((a, b)) = known.operands(row) else {
            continue;
        };
        let (first, second) = if a.entity == curves.0.entity {
            (a, b)
        } else {
            (b, a)
        };
        if first.entity != curves.0.entity || second.entity != curves.1.entity {
            continue;
        }
        let usable = |side: &Resolved| side.point.is_none() || is_end(side);
        if (is_end(&first) || is_end(&second)) && usable(&first) && usable(&second) {
            return Reads::Contact(first.point, second.point);
        }
    }
    Reads::Nothing
}

/// Everything reachable from `start` over undirected `edges`, itself included.
fn reach<T: Clone + Ord>(start: T, edges: &[(T, T)]) -> BTreeSet<T> {
    let mut seen = BTreeSet::from([start.clone()]);
    let mut open = vec![start];
    while let Some(at) = open.pop() {
        for (a, b) in edges {
            for (from, to) in [(a, b), (b, a)] {
                if *from == at && seen.insert(to.clone()) {
                    open.push(to.clone());
                }
            }
        }
    }
    seen
}

/// The same number, or a text whose number is not known here.
fn may_be_same_length(a: Option<&Value>, b: Option<&Value>, factor: f64) -> bool {
    let number = |value: Option<&Value>| value.and_then(Value::as_f64);
    let (Some(a), Some(b)) = (number(a), number(b)) else {
        return true;
    };
    let (a, b) = (a.abs(), b.abs() * factor);
    (a - b).abs() <= 1e-6 * a.max(b)
}

/// The arcs whose centre and end an axis distance measures between, each with
/// whether the arc's own radius states the same length. The solver finds the arc
/// through the joined points and holds the arc's angle when the lengths agree.
fn measured_arcs(distance: Row, rows: &[Row], known: &Known) -> Reads {
    let Some((from, to)) = known.operands(distance) else {
        return Reads::Nothing;
    };
    let mut joined = Vec::new();
    let mut concentric = Vec::new();
    for row in rows {
        let is_concentric = kind_of(row) == "concentric";
        if !is_concentric && !is_coincident(row) {
            continue;
        }
        let Some((a, b)) = known.operands(row) else {
            continue;
        };
        if is_concentric {
            concentric.push((a.entity, b.entity));
        } else if let (Some(a), Some(b)) = (known.point_key(&a, true), known.point_key(&b, true)) {
            joined.push((a, b));
        }
    }
    let side = |side: &Resolved| {
        known
            .point_key(side, false)
            .map(|key| reach(key, &joined))
            .unwrap_or_default()
    };
    let (from, to) = (side(&from), side(&to));
    let mut arcs = Vec::new();
    for (arc, _) in known.kinds.iter().filter(|(_, kind)| *kind == "arc") {
        let has = |side: &BTreeSet<(String, String)>, id: &str, point: &str| {
            side.contains(&(id.to_string(), point.to_string()))
        };
        let has_end = |side| has(side, arc, "start") || has(side, arc, "end");
        let centres = reach(arc.clone(), &concentric);
        let has_centre = |side| centres.iter().any(|id| has(side, id, "center"));
        if !(has_end(&from) && has_centre(&to) || has_end(&to) && has_centre(&from)) {
            continue;
        }
        let stated = rows.iter().any(|row| {
            let factor = match kind_of(row) {
                "radius" => 1.0,
                "diameter" => 0.5,
                _ => return false,
            };
            known
                .resolve(row.get("target"))
                .is_some_and(|target| target.entity == *arc)
                && may_be_same_length(distance.get("value"), row.get("value"), factor)
        });
        arcs.push((arc.clone(), stated));
    }
    Reads::Arcs(arcs)
}

fn reads_from(row: Row, rows: &[Row], known: &Known) -> Reads {
    match kind_of(row) {
        "dock" if rows.iter().any(|host| host.get("id") == row.get("host")) => Reads::Host,
        "tangent" => tangent_contact(row, rows, known),
        "point_distance_x" | "point_distance_y" => measured_arcs(row, rows, known),
        _ => Reads::Nothing,
    }
}

/// The `candidates` that can go without changing what a remaining row reads.
/// `rows` are the constraints that stay unless they are a candidate. The last
/// candidate is tried first, so of two equal rows the earlier one stays, and the
/// rounds repeat because a row that goes frees the ones it read.
pub(super) fn removable_rows(
    feature: &Map<String, Value>,
    rows: &[Row],
    candidates: &BTreeSet<&str>,
) -> BTreeSet<String> {
    let known = Known::new(feature);
    // A driven row never reaches the solver, so it neither reads nor is read.
    let mut left: Vec<Row> = rows
        .iter()
        .filter(|row| row.get("driven").and_then(Value::as_bool) != Some(true))
        .copied()
        .collect();
    let mut removed = BTreeSet::new();
    loop {
        let before = removed.len();
        for index in (0..left.len()).rev() {
            let Some(id) = text(left[index].get("id")).filter(|id| candidates.contains(id)) else {
                continue;
            };
            let mut without = left.clone();
            without.remove(index);
            let read = without
                .iter()
                .any(|row| reads_from(row, &left, &known) != reads_from(row, &without, &known));
            if !read {
                removed.insert(id.to_string());
                left = without;
            }
        }
        if removed.len() == before {
            return removed;
        }
    }
}
