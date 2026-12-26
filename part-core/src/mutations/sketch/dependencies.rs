//! Which redundant constraints something still depends on. Redundant means the
//! equations of a row are implied by the others, but some rows are also read by
//! another row, which changes meaning or disappears without them, and the area
//! builder reads the tangents and coincidents of the profile. The twin is
//! `app/src/utils/yamlMutations/cleanupDependencies.ts`; the two must agree.
//!
//! Every ref is resolved once, and a candidate only looks at the few rows that
//! can read a row of its kind: a sketch may hold hundreds of constraints.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{Map, Value};

use crate::load::tables::{resolve_vertex_ref, Resolved};

/// One constraint with its two operands resolved.
struct Row<'a> {
    source: &'a Map<String, Value>,
    kind: &'a str,
    ends: [Option<Resolved>; 2],
    // Both ends, when both name something in this sketch.
    sides: Option<(Resolved, Resolved)>,
}

/// A point the solver treats as one: the entity and the point on it.
type PointKey = (String, String);

/// Something at the far side of a joining row, and which row joins it.
type Links<T> = BTreeMap<T, Vec<(T, usize)>>;

/// The arcs a distance measures, each with whether its radius says the same.
type ArcReads = BTreeSet<(String, bool)>;

/// A coincident that can tell a tangent where its two curves touch.
type Contact = (usize, [Option<String>; 2]);

/// A distance measured between an arc's centre and its end.
struct ArcDistance {
    row: usize,
    from: PointKey,
    to: PointKey,
    reads: ArcReads,
}

struct SketchReads<'a> {
    rows: Vec<Row<'a>>,
    alive: Vec<bool>,
    kinds: BTreeMap<String, String>,
    construction: BTreeSet<String>,
    // Host id to the docks on it.
    docks: BTreeMap<String, Vec<usize>>,
    // Curve pair to its tangents, and to the coincidents that name a contact.
    tangents: BTreeMap<(String, String), Vec<usize>>,
    contacts: BTreeMap<(String, String), Vec<Contact>>,
    joined: Links<PointKey>,
    concentric: Links<String>,
    // The points the area builder is told are one, the points that are held
    // together in any way (the origin included), and the points on each curve.
    welded: Links<PointKey>,
    held: Links<PointKey>,
    on_curve: BTreeMap<String, Vec<(usize, PointKey)>>,
    // Arc to the rows that state its radius.
    radii: BTreeMap<String, Vec<usize>>,
    arc_distances: Vec<ArcDistance>,
}

/// The sketch origin, a point no entity has.
const ORIGIN: &str = "@builtin_origin";

/// The two sides of a coincident as the area builder's contacts see them.
enum Touch {
    Points(PointKey, PointKey),
    OnCurve(PointKey, String),
    Neither,
}

fn text(value: Option<&Value>) -> Option<&str> {
    value.and_then(Value::as_str)
}

fn is_true(value: Option<&Value>) -> bool {
    value.and_then(Value::as_bool) == Some(true)
}

fn is_end(point: Option<&str>) -> bool {
    matches!(point, Some("start" | "end"))
}

fn pair_key(a: &Resolved, b: &Resolved) -> (String, String) {
    if a.entity <= b.entity {
        (a.entity.clone(), b.entity.clone())
    } else {
        (b.entity.clone(), a.entity.clone())
    }
}

fn link<T: Clone + Ord>(links: &mut Links<T>, a: &T, b: &T, row: usize) {
    links.entry(a.clone()).or_default().push((b.clone(), row));
    links.entry(b.clone()).or_default().push((a.clone(), row));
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

impl<'a> SketchReads<'a> {
    fn new(feature: &Map<String, Value>, rows: &[&'a Map<String, Value>]) -> Self {
        let list = |key: &str| {
            let list = feature.get(key).and_then(Value::as_array);
            list.into_iter().flatten()
        };
        let mut kinds = BTreeMap::new();
        let mut construction = BTreeSet::new();
        for entity in list("entities") {
            if let Some(id) = text(entity.get("id")) {
                let kind = text(entity.get("kind")).unwrap_or_default();
                kinds.insert(id.to_string(), kind.to_string());
                if is_true(entity.get("construction")) {
                    construction.insert(id.to_string());
                }
            }
        }
        for constraint in list("constraints") {
            let members = constraint.get("members").and_then(Value::as_object);
            for (token, member) in members.into_iter().flatten() {
                let cast = constraint.get("cast").and_then(|cast| cast.get(token));
                let kind = text(cast.and_then(|cast| cast.get("kind"))).unwrap_or_default();
                if let Some(id) = member.as_str() {
                    kinds.insert(id.to_string(), kind.to_string());
                    if is_true(constraint.get("construction")) {
                        construction.insert(id.to_string());
                    }
                }
            }
        }
        let ids: BTreeSet<String> = kinds.keys().cloned().collect();
        let resolve = |reference: Option<&Value>| resolve_vertex_ref(&ids, reference?);
        // A driven row never reaches the solver, so it neither reads nor is read.
        let rows: Vec<Row> = rows
            .iter()
            .filter(|row| !is_true(row.get("driven")))
            .map(|source| {
                let (a, b) = if source.contains_key("line") && source.contains_key("arc") {
                    ("line", "arc")
                } else {
                    ("a", "b")
                };
                let ends = [resolve(source.get(a)), resolve(source.get(b))];
                Row {
                    source,
                    kind: text(source.get("kind")).unwrap_or_default(),
                    sides: ends[0].clone().zip(ends[1].clone()),
                    ends,
                }
            })
            .collect();
        let mut reads = Self {
            alive: vec![true; rows.len()],
            rows: Vec::new(),
            kinds,
            construction,
            docks: BTreeMap::new(),
            tangents: BTreeMap::new(),
            contacts: BTreeMap::new(),
            joined: Links::new(),
            concentric: Links::new(),
            welded: Links::new(),
            held: Links::new(),
            on_curve: BTreeMap::new(),
            radii: BTreeMap::new(),
            arc_distances: Vec::new(),
        };
        for (index, row) in rows.iter().enumerate() {
            if matches!(row.kind, "radius" | "diameter") {
                if let Some(target) = resolve(row.source.get("target")) {
                    reads.radii.entry(target.entity).or_default().push(index);
                }
            }
            reads.index(row, index);
        }
        reads.rows = rows;
        reads.arc_distances = reads.find_arc_distances();
        reads
    }

    fn index(&mut self, row: &Row, index: usize) {
        if let (true, Some(host)) = (row.kind == "dock", text(row.source.get("host"))) {
            self.docks.entry(host.to_string()).or_default().push(index);
        }
        if matches!(row.kind, "coincident" | "colinear") {
            match self.touch(row) {
                Touch::Points(a, b) => {
                    link(&mut self.held, &a, &b, index);
                    if self.is_profile_end(&a) && self.is_profile_end(&b) {
                        link(&mut self.welded, &a, &b, index);
                    }
                }
                Touch::OnCurve(point, curve) => {
                    self.on_curve.entry(curve).or_default().push((index, point));
                }
                Touch::Neither => {}
            }
        }
        let Some((a, b)) = &row.sides else {
            return;
        };
        match row.kind {
            "tangent" => self.tangents.entry(pair_key(a, b)).or_default().push(index),
            "concentric" => link(&mut self.concentric, &a.entity, &b.entity, index),
            // A colinear row reaches the solver as a coincident.
            "coincident" | "colinear" => {
                let (at_a, at_b) = (a.point.as_deref(), b.point.as_deref());
                let usable = |point: Option<&str>| point.is_none() || is_end(point);
                if usable(at_a) && usable(at_b) && (is_end(at_a) || is_end(at_b)) {
                    let (first, second) = if a.entity <= b.entity { (a, b) } else { (b, a) };
                    let at = [first.point.clone(), second.point.clone()];
                    let contacts = self.contacts.entry(pair_key(a, b)).or_default();
                    contacts.push((index, at));
                }
                if self.is_point(a) && self.is_point(b) {
                    let (a, b) = (self.point_key(a), self.point_key(b));
                    link(&mut self.joined, &a, &b, index);
                }
            }
            _ => {}
        }
    }

    fn kind_of(&self, entity: &str) -> &str {
        self.kinds.get(entity).map_or("", String::as_str)
    }

    fn is_point(&self, side: &Resolved) -> bool {
        side.point.is_some() || self.kind_of(&side.entity) == "point"
    }

    /// One key per point the solver treats as one: a bare circle is its centre,
    /// a bare line or arc its start.
    fn point_key(&self, side: &Resolved) -> PointKey {
        let point = match self.kind_of(&side.entity) {
            "point" => "",
            "circle" => "center",
            _ => side.point.as_deref().unwrap_or("start"),
        };
        (side.entity.clone(), point.to_string())
    }

    /// What a coincident says touches: two points, or a point and a curve that
    /// can bound an area.
    fn touch(&self, row: &Row) -> Touch {
        let point = |key: &str, end: &Option<Resolved>| {
            if text(row.source.get(key)) == Some(ORIGIN) {
                return Some((ORIGIN.to_string(), String::new()));
            }
            end.as_ref()
                .filter(|end| self.is_point(end))
                .map(|end| self.point_key(end))
        };
        let [a, b] = &row.ends;
        let (point, curve) = match (point("a", a), point("b", b)) {
            (Some(a), Some(b)) => return Touch::Points(a, b),
            (Some(point), None) => (point, b),
            (None, Some(point)) => (point, a),
            (None, None) => return Touch::Neither,
        };
        match curve {
            Some(curve) if self.is_profile(curve) => Touch::OnCurve(point, curve.entity.clone()),
            _ => Touch::Neither,
        }
    }

    /// Whether a ref names a whole curve that can bound an area.
    fn is_profile(&self, side: &Resolved) -> bool {
        side.point.is_none() && self.is_profile_curve(&side.entity)
    }

    fn is_profile_curve(&self, entity: &str) -> bool {
        // The kind of a face member that was never cast is not known here.
        entity != ORIGIN
            && !self.construction.contains(entity)
            && matches!(
                self.kind_of(entity),
                "" | "line" | "arc" | "circle" | "ellipse" | "spline" | "fit_spline"
            )
    }

    fn is_profile_end(&self, (entity, point): &PointKey) -> bool {
        is_end(Some(point)) && self.is_profile_curve(entity)
    }

    fn find_arc_distances(&self) -> Vec<ArcDistance> {
        let mut found = Vec::new();
        for (row, distance) in self.rows.iter().enumerate() {
            if !matches!(distance.kind, "point_distance_x" | "point_distance_y") {
                continue;
            }
            let Some((a, b)) = &distance.sides else {
                continue;
            };
            let (from, to) = (self.point_key(a), self.point_key(b));
            let reads = self.measured_arcs(row, &from, &to, None);
            // Without a row less can be reached, never more: a distance that
            // finds no arc now never will.
            if !reads.is_empty() {
                found.push(ArcDistance {
                    row,
                    from,
                    to,
                    reads,
                });
            }
        }
        found
    }

    /// Whether the row at `index` is there, taking `without` as removed.
    fn stays(&self, index: usize, without: Option<usize>) -> bool {
        Some(index) != without && self.alive[index]
    }

    /// Everything the remaining rows but `without` link to `start`.
    fn reach<T: Clone + Ord>(
        &self,
        start: &T,
        links: &Links<T>,
        without: Option<usize>,
    ) -> BTreeSet<T> {
        let mut seen = BTreeSet::from([start.clone()]);
        let mut open = vec![start.clone()];
        while let Some(at) = open.pop() {
            for (to, row) in links.get(&at).into_iter().flatten() {
                if self.stays(*row, without) && !seen.contains(to) {
                    seen.insert(to.clone());
                    open.push(to.clone());
                }
            }
        }
        seen
    }

    /// The arcs whose centre and end a distance measures between, each with
    /// whether the arc's own radius states the same length. The solver finds the
    /// arc through the joined points and holds its angle when the lengths agree.
    fn measured_arcs(
        &self,
        distance: usize,
        from: &PointKey,
        to: &PointKey,
        without: Option<usize>,
    ) -> ArcReads {
        let value = self.rows[distance].source.get("value");
        let from = self.reach(from, &self.joined, without);
        let to = self.reach(to, &self.joined, without);
        let mut found = ArcReads::new();
        for (ends, centres) in [(&from, &to), (&to, &from)] {
            for (arc, point) in ends {
                if !is_end(Some(point)) || self.kind_of(arc) != "arc" {
                    continue;
                }
                let shared = self.reach(arc, &self.concentric, without);
                if !shared
                    .iter()
                    .any(|id| centres.contains(&(id.clone(), "center".to_string())))
                {
                    continue;
                }
                let stated = self.radii.get(arc).into_iter().flatten().any(|&row| {
                    let Row { source, kind, .. } = &self.rows[row];
                    let factor = if *kind == "radius" { 1.0 } else { 0.5 };
                    self.stays(row, without)
                        && may_be_same_length(value, source.get("value"), factor)
                });
                found.insert((arc.clone(), stated));
            }
        }
        found
    }

    /// Whether the area builder takes a tangent as a declared contact. The solve
    /// only meets a tangency approximately, so without the row the two curves
    /// may cross twice or miss, and the areas they bound change.
    fn bounds_areas(&self, row: &Row) -> bool {
        row.sides
            .as_ref()
            .is_some_and(|(a, b)| self.is_profile(a) && self.is_profile(b))
    }

    /// Whether a coincident holds the corner of an area shut. It is redundant
    /// when dimensions put the two ends together as well, but those are rounded
    /// numbers and may leave a gap wider than the area builder closes.
    fn closes_corner(&self, row: &Row, index: usize) -> bool {
        let without = Some(index);
        let has_profile_end =
            |points: &BTreeSet<PointKey>| points.iter().any(|key| self.is_profile_end(key));
        match self.touch(row) {
            Touch::Points(a, b) if self.is_profile_end(&a) && self.is_profile_end(&b) => {
                !self.reach(&a, &self.welded, without).contains(&b)
            }
            Touch::Points(a, b) => {
                let near = self.reach(&a, &self.held, without);
                !near.contains(&b)
                    && has_profile_end(&near)
                    && has_profile_end(&self.reach(&b, &self.held, without))
            }
            Touch::OnCurve(point, curve) => {
                let mut others = self.on_curve.get(&curve).into_iter().flatten();
                !others.any(|(other, at)| self.stays(*other, without) && *at == point)
                    && has_profile_end(&self.reach(&point, &self.held, without))
            }
            Touch::Neither => false,
        }
    }

    /// Whether anything that stays depends on the row at `index`.
    fn is_read(&self, index: usize) -> bool {
        let row = &self.rows[index];
        let others = |list: Option<&Vec<usize>>, wanted: &dyn Fn(usize) -> bool| {
            list.into_iter()
                .flatten()
                .any(|&other| self.stays(other, Some(index)) && wanted(other))
        };
        let id = text(row.source.get("id")).unwrap_or_default();
        if others(self.docks.get(id), &|_| true) {
            return true;
        }
        match (row.kind, &row.sides) {
            ("tangent", Some((a, b))) => {
                self.bounds_areas(row)
                    && !others(self.tangents.get(&pair_key(a, b)), &|copy| {
                        self.bounds_areas(&self.rows[copy])
                    })
            }
            ("coincident" | "colinear", sides) => {
                let contact = sides
                    .as_ref()
                    .is_some_and(|(a, b)| self.is_tangent_contact(&pair_key(a, b), index));
                contact || self.closes_corner(row, index) || self.is_read_by_distance(index)
            }
            ("concentric" | "radius" | "diameter", _) => self.is_read_by_distance(index),
            _ => false,
        }
    }

    /// Whether a tangent touches where this coincident says. The solver writes a
    /// tangent for the contact the first coincident of both curves names;
    /// without one a spline tangent is not used at all, and the others fall back
    /// to a form that is singular at the contact.
    fn is_tangent_contact(&self, pair: &(String, String), index: usize) -> bool {
        let tangents = self.tangents.get(pair).into_iter().flatten();
        if !tangents.into_iter().any(|&tangent| self.alive[tangent]) {
            return false;
        }
        let mut contacts = self
            .contacts
            .get(pair)
            .into_iter()
            .flatten()
            .filter(|(row, _)| self.alive[*row]);
        let Some((first, at)) = contacts.next() else {
            return false;
        };
        *first == index && contacts.next().is_none_or(|(_, next)| next != at)
    }

    fn is_read_by_distance(&self, index: usize) -> bool {
        self.arc_distances.iter().any(|distance| {
            self.alive[distance.row]
                && self.measured_arcs(distance.row, &distance.from, &distance.to, Some(index))
                    != distance.reads
        })
    }
}

/// The `candidates` that can go without changing what stays. `rows` are the
/// constraints that stay unless they are a candidate.
pub(super) fn removable_rows(
    feature: &Map<String, Value>,
    rows: &[&Map<String, Value>],
    candidates: &BTreeSet<&str>,
) -> BTreeSet<String> {
    let mut reads = SketchReads::new(feature, rows);
    let id_of = |row: &Row| text(row.source.get("id")).unwrap_or_default().to_string();
    // The last candidate is tried first, so of two equal rows the earlier one
    // stays.
    let mut left: Vec<usize> = (0..reads.rows.len())
        .rev()
        .filter(|&index| candidates.contains(id_of(&reads.rows[index]).as_str()))
        .collect();
    let mut removed = BTreeSet::new();
    // The rounds repeat because a row that goes frees the ones it read.
    loop {
        let before = left.len();
        left.retain(|&index| {
            if reads.is_read(index) {
                return true;
            }
            reads.alive[index] = false;
            removed.insert(id_of(&reads.rows[index]));
            false
        });
        if left.len() == before {
            return removed;
        }
    }
}
