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

/// The skin normal of `face` at `at` (a point on the shared edge), so a bend's
/// radial is read where the two faces actually meet. Reading it at an arbitrary
/// edge of the bend put a rip wall at the far end of a corner outside the
/// tolerance and refused a legitimate side.
fn skin_normal(c: &Classified, _facts: &SheetFacts, face: u32, at: P3) -> P3 {
    if let Some(pi) = c.panel_of_face.get(face as usize).copied().flatten() {
        return c.panels[pi].normals[c.panels[pi].a_side];
    }
    if let Some(bi) = c.bend_of_face.get(face as usize).copied().flatten() {
        let b = &c.bends[bi];
        let rel = sub(at, b.axis_origin);
        let axial = scale(b.axis_dir, dot(rel, b.axis_dir));
        return unit(sub(rel, axial));
    }
    [0.0, 0.0, 1.0]
}

/// The midpoint of the shared edges between two faces, or `at` when they share
/// none.
fn shared_mid(facts: &SheetFacts, a: u32, b: u32, at: P3) -> P3 {
    let mut sum = [0.0; 3];
    let mut count = 0.0;
    for edge in &facts.edges {
        if !edge.faces.contains(&a) || !edge.faces.contains(&b) {
            continue;
        }
        sum = add(sum, edge.curve.start());
        sum = add(sum, edge.curve.end());
        count += 2.0;
    }
    if count == 0.0 {
        at
    } else {
        scale(sum, 1.0 / count)
    }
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

/// True when `face` reads as a thickness side against any of `normals`: a plane
/// perpendicular to the skin, or a cylinder about the skin normal.
fn face_is_side_against(rec: &Recognition<'_>, face: &FaceFacts, normals: &[P3]) -> bool {
    match &face.surface {
        Surface::Plane { normal, .. } => normals
            .iter()
            .any(|skin| rec.tol.perpendicular(*skin, *normal)),
        Surface::Cylinder { axis, .. } => normals.iter().any(|skin| {
            rec.tol.parallel(*skin, *axis, 1.0) || rec.tol.parallel(*skin, *axis, -1.0)
        }),
        _ => false,
    }
}

pub fn classify_sides(rec: &Recognition<'_>, c: &mut Classified) -> SheetResult<()> {
    let facts = rec.facts;
    for f in 0..facts.faces.len() {
        if c.pair[f].is_some() || c.form[f] || c.hole[f] {
            continue;
        }
        let face = &facts.faces[f];
        // A sphere or torus is the doubly curved patch where three bends meet
        // (a box corner). It is not a side and has no rule of its own: it lies
        // inside a rip's corner relief. Set it aside here so the walk can name
        // the closed loop a missing rip causes before this refuses by name.
        if matches!(face.surface, Surface::Sphere { .. } | Surface::Torus { .. }) {
            c.patch[f] = true;
            continue;
        }
        let mut a_normals: Vec<P3> = Vec::new();
        let mut b_normals: Vec<P3> = Vec::new();
        let mut b_touch = false;
        let mut a_skin = None;
        for nb in neighbours(facts, f as u32) {
            if let Some((is_a, _)) = skin_side(c, nb) {
                let at = shared_mid(facts, f as u32, nb, edge_point(facts, nb));
                if is_a {
                    a_normals.push(skin_normal(c, facts, nb, at));
                    a_skin = Some(nb);
                } else {
                    b_touch = true;
                    b_normals.push(skin_normal(c, facts, nb, at));
                }
            }
        }
        if a_normals.is_empty() {
            if b_touch {
                // A face that borders only the B skin may still be a rip wall:
                // the walk has not run yet, so which skin of a bend is A is not
                // known here, and a cut beside a bend can touch only one side.
                // Accept it when its own geometry is a side against that skin;
                // a skin-edge fillet or chamfer is neither normal to the skin
                // nor parallel to it, so it still refuses.
                if face_is_side_against(rec, face, &b_normals) {
                    c.side[f] = true;
                    continue;
                }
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
    // skin that never paired. A corner patch is set aside for the walk to judge.
    for f in 0..facts.faces.len() {
        if c.pair[f].is_none() && !c.side[f] && !c.hole[f] && !c.form[f] && !c.patch[f] {
            return Err(SheetRefusal::new(RefusalCode::NotConstantThickness).face(f as u32));
        }
    }
    Ok(())
}
