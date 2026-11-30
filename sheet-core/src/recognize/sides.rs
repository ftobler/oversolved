//! Step 5: classify the unpaired faces. A normal planar or cylindrical side is
//! a side face; a cylinder around a hole loop is a hole wall; a face that
//! touches one skin only is a skin-edge break; anything else refuses by name.

use super::pair::neighbours;
use super::{Classified, Recognition};
use crate::math::*;
use crate::model::*;
use crate::refusal::*;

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

fn skin_normal(c: &Classified, facts: &SheetFacts, face: u32) -> P3 {
    if let Some(pi) = c.panel_of_face.get(face as usize).copied().flatten() {
        return c.panels[pi].normals[c.panels[pi].a_side];
    }
    if let Some(bi) = c.bend_of_face.get(face as usize).copied().flatten() {
        let b = &c.bends[bi];
        let a_face = if b.a_is_inner { b.inner[0] } else { b.outer[0] };
        let rel = sub(edge_point(facts, a_face), b.axis_origin);
        let axial = scale(b.axis_dir, dot(rel, b.axis_dir));
        return unit(sub(rel, axial));
    }
    [0.0, 0.0, 1.0]
}

fn edge_point(facts: &SheetFacts, face: u32) -> P3 {
    for edge in &facts.edges {
        if edge.faces.contains(&face) {
            return edge.curve.start();
        }
    }
    [0.0; 3]
}

/// True when an edge of `skin` shared with `other` sits in an inner loop.
fn shared_edge_in_hole(facts: &SheetFacts, skin: u32, other: u32) -> bool {
    for (ei, edge) in facts.edges.iter().enumerate() {
        if !edge.faces.contains(&skin) || !edge.faces.contains(&other) {
            continue;
        }
        let loops = &facts.faces[skin as usize].loops;
        if loops
            .iter()
            .enumerate()
            .skip(1)
            .any(|(_, lp)| lp.iter().any(|le| le.edge == ei as u32))
        {
            return true;
        }
    }
    false
}

pub fn classify_sides(rec: &Recognition<'_>, c: &mut Classified) -> SheetResult<()> {
    let facts = rec.facts;
    for f in 0..facts.faces.len() {
        if c.pair[f].is_some() || c.form[f] || c.hole[f] {
            continue;
        }
        let face = &facts.faces[f];
        let mut a_normals: Vec<P3> = Vec::new();
        let mut b_touch = false;
        let mut a_skin = None;
        for nb in neighbours(facts, f as u32) {
            if let Some((is_a, _)) = skin_side(c, nb) {
                if is_a {
                    a_normals.push(skin_normal(c, facts, nb));
                    a_skin = Some(nb);
                } else {
                    b_touch = true;
                }
            }
        }
        if a_normals.is_empty() {
            if b_touch {
                // Touches only the B skin: a fillet or chamfer along the skin
                // edge, where the two outlines differ.
                return Err(SheetRefusal::new(RefusalCode::SkinEdgeBreak).face(f as u32));
            }
            // Touches no skin at all: a rolled or otherwise free surface.
            return Err(SheetRefusal::new(RefusalCode::RolledSurface).face(f as u32));
        }
        let a_normal = a_normals[0];
        match &face.surface {
            Surface::Plane { normal, .. } => {
                if rec.tol.perpendicular(a_normal, *normal) {
                    c.side[f] = true;
                    continue;
                }
                // Not ruled along the sheet normal: a bevelled side is small, a
                // second (tapered) skin is large.
                let big = a_skin.is_some_and(|s| face.area > 0.5 * facts.faces[s as usize].area);
                if big {
                    return Err(SheetRefusal::new(RefusalCode::NotConstantThickness).face(f as u32));
                }
                return Err(SheetRefusal::new(RefusalCode::NonNormalSide).face(f as u32));
            }
            Surface::Cylinder { axis, .. } => {
                if rec.tol.parallel(a_normal, *axis, 1.0) || rec.tol.parallel(a_normal, *axis, -1.0)
                {
                    // A cylinder around the sheet normal at an outline edge is a
                    // corner round; alongside a hole loop it is a hole wall.
                    if let Some(skin) = a_skin {
                        if shared_edge_in_hole(facts, skin, f as u32) {
                            c.hole[f] = true;
                            continue;
                        }
                    }
                    c.side[f] = true;
                    continue;
                }
                // A cylinder whose axis lies in the sheet plane and is not a
                // paired bend is a fillet along a skin edge, so the A and B
                // outlines differ there.
                return Err(SheetRefusal::new(RefusalCode::SkinEdgeBreak).face(f as u32));
            }
            Surface::Cone { .. } | Surface::Sphere { .. } | Surface::Torus { .. } => {
                return Err(SheetRefusal::new(RefusalCode::UnsupportedSurface).face(f as u32));
            }
            Surface::Other { .. } => {
                return Err(SheetRefusal::new(RefusalCode::UnsupportedSurface).face(f as u32));
            }
        }
    }
    // Every face now needs exactly one role; an unclassified one is a second
    // skin that never paired.
    for f in 0..facts.faces.len() {
        if c.pair[f].is_none() && !c.side[f] && !c.hole[f] && !c.form[f] {
            return Err(SheetRefusal::new(RefusalCode::NotConstantThickness).face(f as u32));
        }
    }
    Ok(())
}
