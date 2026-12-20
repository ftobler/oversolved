//! Step 11: the role tables. Every face and edge gets exactly one role, so the
//! MCP `select` predicate, the flat body's face map and the flange edge check
//! never have to re-derive one.

use super::{Classified, Recognition};
use crate::model::*;

fn skin(c: &Classified, face: u32) -> Option<(bool, Option<u32>, Option<u32>)> {
    if let Some(pi) = c.panel_of_face.get(face as usize).copied().flatten() {
        let p = &c.panels[pi];
        let a = p.sides[p.a_side].contains(&face);
        return Some((a, Some(pi as u32), None));
    }
    if let Some(bi) = c.bend_of_face.get(face as usize).copied().flatten() {
        let b = &c.bends[bi];
        let a = if b.a_is_inner {
            b.inner.contains(&face)
        } else {
            b.outer.contains(&face)
        };
        return Some((a, None, Some(bi as u32)));
    }
    None
}

pub fn role_tables(rec: &Recognition<'_>, c: &Classified) -> RoleTables {
    let facts = rec.facts;
    let mut face_roles = Vec::new();
    for f in 0..facts.faces.len() {
        let face = f as u32;
        let (role, panel, bend) = if c.form[f] {
            let panel = c
                .panels
                .iter()
                .position(|p| p.sides[p.a_side].iter().any(|x| *x as usize == f));
            (FaceRole::Form, panel.map(|p| p as u32), None)
        } else if c.hole[f] {
            (FaceRole::HoleWall, None, None)
        } else if let Some((a, panel, bend)) = skin(c, face) {
            (
                if a { FaceRole::ASkin } else { FaceRole::BSkin },
                panel,
                bend,
            )
        } else {
            (FaceRole::Side, None, None)
        };
        face_roles.push(FaceRoleRow {
            face,
            role,
            panel,
            bend,
        });
    }
    let mut edge_roles = Vec::new();
    for (ei, edge) in facts.edges.iter().enumerate() {
        let mut a: Option<u32> = None;
        let mut b: Option<u32> = None;
        let mut hole = false;
        let mut a_count = 0;
        for f in &edge.faces {
            if let Some((is_a, _, _)) = skin(c, *f) {
                if is_a {
                    a = Some(*f);
                    a_count += 1;
                } else {
                    b = Some(*f);
                }
            } else if c.hole[*f as usize] {
                hole = true;
            }
        }
        let (role, panel, bend) = if a_count >= 2 {
            (EdgeRole::Tangent, None, None)
        } else if let (Some(_), Some(_)) = (a, b) {
            (EdgeRole::Thickness, None, None)
        } else if let (Some(af), true) = (a, hole) {
            let (_, panel, bend) = skin(c, af).unwrap();
            (EdgeRole::HoleA, panel, bend)
        } else if let (Some(bf), true) = (b, hole) {
            let (_, panel, bend) = skin(c, bf).unwrap();
            (EdgeRole::HoleB, panel, bend)
        } else if let Some(af) = a {
            let (_, panel, bend) = skin(c, af).unwrap();
            (EdgeRole::OutlineA, panel, bend)
        } else if let Some(bf) = b {
            let (_, panel, bend) = skin(c, bf).unwrap();
            (EdgeRole::OutlineB, panel, bend)
        } else {
            // Side-to-side corner edges run along the thickness direction and
            // belong to no panel outline; keeping them out of outline_a/b means
            // a sheet outline selector never offers a panel-less edge.
            (EdgeRole::Thickness, None, None)
        };
        edge_roles.push(EdgeRoleRow {
            edge: ei as u32,
            role,
            panel,
            bend,
        });
    }
    RoleTables {
        face_roles,
        edge_roles,
    }
}
