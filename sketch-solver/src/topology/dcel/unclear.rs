//! Places where an area is lost because the edges round a vertex could not be
//! put in order.
//!
//! Curves that leave a vertex almost on top of each other sort by differences
//! smaller than the geometry carries. In the wrong order the walk round one face
//! crosses into the next, two faces become one walk, and an outline the user sees
//! closed publishes no area. The count gives it away: a drawing in the plane has
//! exactly `E - V + 2` faces per connected part, the outer one included.

use std::collections::{HashMap, HashSet};

use super::build::HalfEdge;
use super::{UnclearArea, Verts};

/// One place for each connected part of the drawing that lost a face.
/// `walk_of` names the face walk every half-edge belongs to.
pub(super) fn unclear_areas(
    hes: &[HalfEdge],
    he_eid: &[String],
    walk_of: &[usize],
    verts: &Verts,
) -> Vec<UnclearArea> {
    let part = parts(hes);
    let mut found = Vec::new();
    let mut names: Vec<usize> = Vec::new();
    for &p in &part {
        if !names.contains(&p) {
            names.push(p);
        }
    }
    for name in names {
        let edges: Vec<usize> = (0..hes.len())
            .step_by(2)
            .filter(|&i| part[i / 2] == name)
            .collect();
        let sides = || edges.iter().flat_map(|&i| [i, i ^ 1]);
        let corners: HashSet<&str> = sides().map(|i| hes[i].0.as_str()).collect();
        let faces: HashSet<usize> = sides().map(|i| walk_of[i]).collect();
        if corners.len() + faces.len() >= edges.len() + 2 {
            continue;
        }
        found.extend(crossing(&edges, hes, he_eid, walk_of, verts));
    }
    found
}

/// Where the walk crossed: it runs along both sides of an edge that is no bridge,
/// which no face of a drawing does. The shortest such edge lies between the
/// curves that could not be told apart.
fn crossing(
    edges: &[usize],
    hes: &[HalfEdge],
    he_eid: &[String],
    walk_of: &[usize],
    verts: &Verts,
) -> Option<UnclearArea> {
    let ends = |i: usize| Some((verts.get(&hes[i].0)?, verts.get(&hes[i].1)?));
    let mut candidates: Vec<(f64, usize)> = edges
        .iter()
        .filter_map(|&i| {
            let (a, b) = ends(i)?;
            Some(((a[0] - b[0]).hypot(a[1] - b[1]), i))
        })
        .collect();
    candidates.sort_by(|a, b| a.0.total_cmp(&b.0));
    let doubled = |i: usize| walk_of[i] == walk_of[i ^ 1];
    let (_, edge) = *candidates
        .iter()
        .find(|&&(_, i)| doubled(i) && !is_bridge(i, edges, hes))
        .or(candidates.first())?;
    let (a, b) = ends(edge)?;
    let mut entities: Vec<String> = Vec::new();
    for &i in edges {
        let meets = [&hes[edge].0, &hes[edge].1]
            .iter()
            .any(|v| **v == hes[i].0 || **v == hes[i].1);
        if meets && !entities.contains(&he_eid[i]) {
            entities.push(he_eid[i].clone());
        }
    }
    Some(UnclearArea {
        entities,
        at: [0.5 * (a[0] + b[0]), 0.5 * (a[1] + b[1])],
    })
}

/// Whether the two ends of `edge` hang together by that edge alone.
fn is_bridge(edge: usize, edges: &[usize], hes: &[HalfEdge]) -> bool {
    let mut next: HashMap<&str, Vec<&str>> = HashMap::new();
    for &i in edges.iter().filter(|&&i| i != edge) {
        let (a, b) = (hes[i].0.as_str(), hes[i].1.as_str());
        next.entry(a).or_default().push(b);
        next.entry(b).or_default().push(a);
    }
    let (from, to) = (hes[edge].0.as_str(), hes[edge].1.as_str());
    let mut seen = HashSet::from([from]);
    let mut open = vec![from];
    while let Some(v) = open.pop() {
        for &w in next.get(v).into_iter().flatten() {
            if seen.insert(w) {
                open.push(w);
            }
        }
    }
    !seen.contains(to)
}

/// The connected part each edge (a pair of half-edges) belongs to.
fn parts(hes: &[HalfEdge]) -> Vec<usize> {
    fn root(parent: &mut [usize], mut i: usize) -> usize {
        while parent[i] != i {
            parent[i] = parent[parent[i]];
            i = parent[i];
        }
        i
    }
    let mut index: HashMap<&str, usize> = HashMap::new();
    let mut parent: Vec<usize> = Vec::new();
    let mut at: Vec<usize> = Vec::new();
    for (a, b, _) in hes.iter().step_by(2) {
        let [ia, ib] = [a.as_str(), b.as_str()].map(|v| {
            *index.entry(v).or_insert_with(|| {
                parent.push(parent.len());
                parent.len() - 1
            })
        });
        let (ra, rb) = (root(&mut parent, ia), root(&mut parent, ib));
        parent[rb] = ra;
        at.push(ia);
    }
    at.into_iter().map(|i| root(&mut parent, i)).collect()
}
