//! Topology helpers shared by the pairing, walking and flat steps: which faces
//! meet at an edge, and whether two faces are directly adjacent.

use crate::model::SheetFacts;

/// Faces adjacent to `face`, through shared edges.
pub fn neighbours(facts: &SheetFacts, face: u32) -> Vec<u32> {
    let mut out = Vec::new();
    for edge in &facts.edges {
        if edge.faces.contains(&face) {
            for other in &edge.faces {
                if *other != face && !out.contains(other) {
                    out.push(*other);
                }
            }
        }
    }
    out
}

/// True when the two faces share at least one edge.
pub fn faces_adjacent(facts: &SheetFacts, a: u32, b: u32) -> bool {
    facts
        .edges
        .iter()
        .any(|e| e.faces.contains(&a) && e.faces.contains(&b))
}

/// The edges shared by two faces.
pub fn shared_edges(facts: &SheetFacts, a: u32, b: u32) -> Vec<u32> {
    facts
        .edges
        .iter()
        .enumerate()
        .filter(|(_, e)| e.faces.contains(&a) && e.faces.contains(&b))
        .map(|(i, _)| i as u32)
        .collect()
}

/// True when a third face shares an edge with each of the two: the side face
/// that proves a pair really is one wall's two skins, not two unrelated sheets
/// that happen to be one thickness apart.
pub fn common_side(facts: &SheetFacts, a: u32, b: u32) -> bool {
    let na = neighbours(facts, a);
    let nb = neighbours(facts, b);
    na.iter().any(|f| *f != a && *f != b && nb.contains(f))
}
