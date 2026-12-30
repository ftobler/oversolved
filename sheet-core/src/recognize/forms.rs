//! Step 2: closed forms first. A connected group of torus, sphere or cone
//! faces inside one panel is set aside before any "unsupported surface"
//! refusal, so a dimple flattens as if it were absent and only its footprint is
//! marked.

use super::pair::neighbours;
use super::{Classified, Recognition};
use crate::model::*;
use crate::refusal::*;

fn is_freeform(face: &FaceFacts) -> bool {
    matches!(
        face.surface,
        Surface::Cone { .. }
            | Surface::Sphere { .. }
            | Surface::Torus { .. }
            | Surface::Other { .. }
    )
}

/// The skin side (A or B) a face belongs to, for a direct adjacency test.
fn skin_side(c: &Classified, face: u32) -> Option<(bool, usize)> {
    if let Some(pi) = c.panel_of_face.get(face as usize).copied().flatten() {
        let p = &c.panels[pi];
        return Some((p.sides[p.a_side].contains(&face), pi));
    }
    if let Some(bi) = c.bend_of_face.get(face as usize).copied().flatten() {
        let b = &c.bends[bi];
        let a = if b.a_is_inner {
            b.inner.contains(&face)
        } else {
            b.outer.contains(&face)
        };
        return Some((a, bi));
    }
    None
}

/// True when `edge` sits in an inner (hole) loop of `face`.
pub fn edge_in_hole_loop(facts: &SheetFacts, face: u32, edge: u32) -> bool {
    let loops = &facts.faces[face as usize].loops;
    loops
        .iter()
        .enumerate()
        .skip(1)
        .any(|(_, lp)| lp.iter().any(|le| le.edge == edge))
}

/// The panel A faces a face touches, and the boundary edges between them.
fn panel_boundary(c: &Classified, facts: &SheetFacts, faces: &[u32]) -> (Vec<usize>, Vec<u32>) {
    let mut panels = Vec::new();
    let mut edges = Vec::new();
    for f in faces {
        for nb in neighbours(facts, *f) {
            if let Some(pi) = c.panel_of_face.get(nb as usize).copied().flatten() {
                let p = &c.panels[pi];
                if !p.sides[p.a_side].contains(&nb) {
                    continue;
                }
                if !panels.contains(&pi) {
                    panels.push(pi);
                }
                for (ei, edge) in facts.edges.iter().enumerate() {
                    if edge.faces.contains(f) && edge.faces.contains(&nb) {
                        edges.push(ei as u32);
                    }
                }
            }
        }
    }
    (panels, edges)
}

fn touches_hole_loop(c: &Classified, facts: &SheetFacts, f: u32) -> bool {
    for nb in neighbours(facts, f) {
        let Some((a, _)) = skin_side(c, nb) else {
            continue;
        };
        if !a {
            continue;
        }
        for (ei, edge) in facts.edges.iter().enumerate() {
            if edge.faces.contains(&f)
                && edge.faces.contains(&nb)
                && edge_in_hole_loop(facts, nb, ei as u32)
            {
                return true;
            }
        }
    }
    false
}

pub fn classify_forms(rec: &Recognition<'_>, c: &mut Classified) -> SheetResult<()> {
    let facts = rec.facts;
    let n = facts.faces.len();
    let mut seen = vec![false; n];
    // Countersinks first: a cone on a hole wall is a worked-around hole, not a
    // form.
    for (f, seen_f) in seen.iter_mut().enumerate() {
        if *seen_f || !is_freeform(&facts.faces[f]) {
            continue;
        }
        if !matches!(facts.faces[f].surface, Surface::Cone { .. }) {
            continue;
        }
        if touches_hole_loop(c, facts, f as u32) {
            c.hole[f] = true;
            *seen_f = true;
            c.notes
                .push(SheetNote::with_faces(NoteCode::Countersink, vec![f as u32]));
        }
    }
    for start in 0..n {
        if seen[start] || !is_freeform(&facts.faces[start]) {
            continue;
        }
        let mut group = vec![start as u32];
        seen[start] = true;
        let mut queue = vec![start as u32];
        while let Some(f) = queue.pop() {
            for nb in neighbours(facts, f) {
                if seen[nb as usize] || !is_freeform(&facts.faces[nb as usize]) {
                    continue;
                }
                seen[nb as usize] = true;
                group.push(nb);
                queue.push(nb);
            }
        }
        // A corner patch where three bends meet is a doubly curved blend, not a
        // form: it touches two or more bends. It is set aside for the walk,
        // which refuses the closed loop a missing rip causes before this refuses
        // the patch by name; a rip's relief is what removes it.
        let mut bend_touches = 0;
        for f in &group {
            for nb in neighbours(facts, *f) {
                if c.bend_of_face.get(nb as usize).copied().flatten().is_some() {
                    bend_touches += 1;
                }
            }
        }
        if bend_touches >= 2 {
            for f in &group {
                c.patch[*f as usize] = true;
            }
            continue;
        }
        if bend_touches == 1 {
            return Err(SheetRefusal::new(RefusalCode::FormTouchesBend).face(group[0]));
        }
        let (panels, boundary) = panel_boundary(c, facts, &group);
        if panels.len() != 1 {
            return Err(SheetRefusal::new(RefusalCode::RolledSurface).face(group[0]));
        }
        // The form's boundary with the panel must be one whole inner loop; an
        // open boundary is a lanced form (a louver or an extruded hole).
        let panel = panels[0];
        let a_side = c.panels[panel].a_side;
        let mut closed = false;
        for face in &c.panels[panel].sides[a_side] {
            for (li, lp) in facts.faces[*face as usize].loops.iter().enumerate() {
                if li == 0 {
                    continue;
                }
                if !lp.is_empty() && lp.iter().all(|le| boundary.contains(&le.edge)) {
                    closed = true;
                }
            }
        }
        if !closed {
            return Err(SheetRefusal::new(RefusalCode::LancedForm).face(group[0]));
        }
        for f in &group {
            c.form[*f as usize] = true;
        }
        c.notes.push(SheetNote::with_faces(
            NoteCode::FormInsidePanel,
            group.clone(),
        ));
        let feats = super::FormGroup {
            faces: group.clone(),
            panel,
            boundary_edges: boundary,
        };
        c.forms.push(feats);
    }
    Ok(())
}
