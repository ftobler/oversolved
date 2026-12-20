//! Steps 6 and 7: walk the A skin breadth first from the fixed panel, through
//! alternating panels and bends, and refuse a kink, a sharp edge or a closed
//! loop. Each bend's direction, angle and tangent lines are settled here.

use super::classify::{bend_span, plane_of};
use super::{BendEl, Classified, Recognition};
use crate::math::*;
use crate::model::*;
use crate::refusal::*;

#[derive(Clone, Debug, Default)]
pub struct Tree {
    pub fixed_panel: usize,
    /// Panel ids, one per panel (None when no face carries a UUID).
    pub panel_ids: Vec<Option<String>>,
    pub bend_ids: Vec<Option<String>>,
    pub bend_from: Vec<Node>,
    pub bend_to: Vec<Node>,
    pub panel_flat: Vec<Rigid3>,
    pub bend_zones: Vec<[Line2; 2]>,
    pub bend_centres: Vec<Line2>,
}

/// The midpoint of the shared edges between two faces, or None.
fn shared_edge_mid(facts: &SheetFacts, a: u32, b: u32) -> Option<P3> {
    let mut points: Vec<P3> = Vec::new();
    for edge in &facts.edges {
        if edge.faces.contains(&a) && edge.faces.contains(&b) {
            points.push(edge.curve.start());
            points.push(edge.curve.end());
        }
    }
    if points.is_empty() {
        return None;
    }
    let mut sum = [0.0, 0.0, 0.0];
    for p in &points {
        sum = add(sum, *p);
    }
    Some(scale(sum, 1.0 / points.len() as f64))
}

fn shared_edge_line(facts: &SheetFacts, a: u32, b: u32) -> Option<(P3, P3)> {
    for edge in &facts.edges {
        if edge.faces.contains(&a) && edge.faces.contains(&b) {
            return Some((edge.curve.start(), edge.curve.end()));
        }
    }
    None
}

pub fn walk(rec: &Recognition<'_>, c: &mut Classified) -> SheetResult<Tree> {
    let facts = rec.facts;
    let fixed_panel = c
        .panel_of_face
        .get(rec.fixed_face as usize)
        .copied()
        .flatten()
        .ok_or_else(|| SheetRefusal::new(RefusalCode::NoPanel).face(rec.fixed_face))?;
    let mut panel_a_side: Vec<Option<usize>> = vec![None; c.panels.len()];
    panel_a_side[fixed_panel] = Some(c.panels[fixed_panel].a_side);
    let mut panel_seen = vec![false; c.panels.len()];
    let mut bend_seen = vec![false; c.bends.len()];
    let mut bend_from: Vec<Option<Node>> = vec![None; c.bends.len()];
    let mut bend_to: Vec<Option<Node>> = vec![None; c.bends.len()];

    // Adjacency: panel, bend, and every pair of faces that share a tangent
    // edge. Recording only the first pair per panel/bend was a skin-order trap:
    // the first face in each group is explorer order, not the A side, so a
    // top-fixed sheet found the B-side edge first and the walk skipped the pair
    // as not on the fixed panel's A skin, leaving the bend unreachable. The
    // walk below filters by the A face, so every pair is a candidate.
    let mut panel_bend: Vec<(usize, usize, u32, u32)> = Vec::new();
    for (pi, panel) in c.panels.iter().enumerate() {
        for (bi, bend) in c.bends.iter().enumerate() {
            for face in panel.sides[0].iter().chain(panel.sides[1].iter()) {
                for bf in bend.inner.iter().chain(bend.outer.iter()) {
                    if shared_edge_line(facts, *face, *bf).is_some() {
                        panel_bend.push((pi, bi, *face, *bf));
                    }
                }
            }
        }
    }
    let mut bend_bend: Vec<(usize, usize, u32, u32)> = Vec::new();
    for i in 0..c.bends.len() {
        for j in 0..c.bends.len() {
            if i == j {
                continue;
            }
            for fi in c.bends[i].inner.iter().chain(c.bends[i].outer.iter()) {
                for fj in c.bends[j].inner.iter().chain(c.bends[j].outer.iter()) {
                    if shared_edge_line(facts, *fi, *fj).is_some() {
                        bend_bend.push((i, j, *fi, *fj));
                    }
                }
            }
        }
    }

    let mut queue: Vec<Node> = vec![Node::Panel(fixed_panel as u32)];
    panel_seen[fixed_panel] = true;
    let mut cycle = false;
    // The bend faces whose removal would open a closed loop: one per cycle.
    // They are suggested as the refusal's faces, and Convert rips them.
    let mut suggested: Vec<u32> = Vec::new();
    let mut suggested_bends: Vec<usize> = Vec::new();
    let mut suggest = |c: &Classified, _facts: &SheetFacts, _a: u32, b: u32| {
        // One suggestion per bend, though the same cycle can be reached from
        // either skin and from both of its ends.
        if let Some(bi) = c.bend_of_face.get(b as usize).copied().flatten() {
            if !suggested_bends.contains(&bi) {
                suggested_bends.push(bi);
                suggested.push(b);
            }
        }
    };
    while let Some(node) = queue.pop() {
        match node {
            Node::Panel(pi) => {
                let pi = pi as usize;
                let a_side = panel_a_side[pi].unwrap_or(0);
                let a_faces = c.panels[pi].sides[a_side].clone();
                for (p, bi, pf, bf) in panel_bend.clone() {
                    if p != pi || !a_faces.contains(&pf) {
                        continue;
                    }
                    if bend_seen[bi] {
                        // The bend reached from its other end is the same tree
                        // edge, not a loop; a second, unrelated edge is a loop.
                        if c.bends[bi].near_panel == Some(pi) || c.bends[bi].far_panel == Some(pi) {
                            continue;
                        }
                        cycle = true;
                        suggest(c, facts, pf, bf);
                        continue;
                    }
                    let inner = c.bends[bi].inner.contains(&bf);
                    if inner {
                        c.bends[bi].a_is_inner = true;
                        c.bends[bi].direction = BendDirection::Up;
                    } else {
                        c.bends[bi].a_is_inner = false;
                        c.bends[bi].direction = BendDirection::Down;
                    }
                    c.bends[bi].near_point = shared_edge_mid(facts, pf, bf).unwrap_or([0.0; 3]);
                    c.bends[bi].near_panel = Some(pi);
                    let radial = radial_of(facts, &c.bends[bi], c.bends[bi].near_point);
                    if !rec.tol.parallel(c.panels[pi].normals[a_side], radial, 1.0)
                        && !rec.tol.parallel(c.panels[pi].normals[a_side], radial, -1.0)
                    {
                        return Err(SheetRefusal::new(RefusalCode::KinkedBend).face(pf).face(bf));
                    }
                    c.bends[bi].near_radial = radial;
                    if bend_from[bi].is_none() {
                        bend_from[bi] = Some(Node::Panel(pi as u32));
                    }
                    bend_seen[bi] = true;
                    queue.push(Node::Bend(bi as u32));
                }
            }
            Node::Bend(bi) => {
                let bi = bi as usize;
                if !c.bends[bi].a_is_inner && c.bends[bi].direction == BendDirection::Up {
                    c.bends[bi].direction = BendDirection::Down;
                }
                // A bend-to-bend tangent: the next bend's A side is the face
                // sharing this bend's A face edge.
                for (i, j, fi, fj) in bend_bend.clone() {
                    if i != bi || bend_seen[j] {
                        continue;
                    }
                    let a_is_inner = c.bends[bi].a_is_inner;
                    let own_a = if a_is_inner {
                        &c.bends[bi].inner
                    } else {
                        &c.bends[bi].outer
                    };
                    if !own_a.contains(&fi) {
                        continue;
                    }
                    let next_inner = c.bends[j].inner.contains(&fj);
                    c.bends[j].a_is_inner = next_inner;
                    c.bends[j].direction = if next_inner {
                        BendDirection::Up
                    } else {
                        BendDirection::Down
                    };
                    c.bends[j].near_point = shared_edge_mid(facts, fi, fj).unwrap_or([0.0; 3]);
                    c.bends[j].near_radial = radial_of(facts, &c.bends[j], c.bends[j].near_point);
                    bend_from[j] = Some(Node::Bend(bi as u32));
                    bend_seen[j] = true;
                    queue.push(Node::Bend(j as u32));
                }
                // The far tangent: the A face's other edge, shared with a panel
                // or another bend.
                let a_is_inner = c.bends[bi].a_is_inner;
                let own_a: Vec<u32> = if a_is_inner {
                    c.bends[bi].inner.clone()
                } else {
                    c.bends[bi].outer.clone()
                };
                let near_faces: Vec<u32> = c.bends[bi]
                    .near_panel
                    .map(|np| c.panels[np].sides[panel_a_side[np].unwrap_or(0)].clone())
                    .unwrap_or_default();
                let mut far_best: Option<(f64, u32, u32, P3, Option<usize>)> = None;
                for fi in &own_a {
                    for edge in &facts.edges {
                        if !edge.faces.contains(fi) {
                            continue;
                        }
                        // A tangent edge is a straight line parallel to the
                        // bend axis. A hole wall or a split sibling can share an
                        // edge with the bend A face too; the axis test keeps
                        // them out.
                        let Curve::Line { p0, p1 } = edge.curve else {
                            continue;
                        };
                        if !rec
                            .tol
                            .parallel(unit(sub(p1, p0)), c.bends[bi].axis_dir, 1.0)
                            && !rec
                                .tol
                                .parallel(unit(sub(p1, p0)), c.bends[bi].axis_dir, -1.0)
                        {
                            continue;
                        }
                        for other in &edge.faces {
                            if other == fi {
                                continue;
                            }
                            if near_faces.contains(other) {
                                continue;
                            }
                            if c.bend_of_face.get(*other as usize).copied().flatten() == Some(bi) {
                                continue;
                            }
                            let is_panel = c.panel_of_face.get(*other as usize).copied().flatten();
                            let is_bend = c.bend_of_face.get(*other as usize).copied().flatten();
                            if is_panel.is_none() && is_bend.is_none() {
                                continue;
                            }
                            let mid = shared_edge_mid(facts, *fi, *other).unwrap_or([0.0; 3]);
                            let radial = radial_of(facts, &c.bends[bi], mid);
                            // The far tangent is the one across the bend.
                            let score = 1.0 - dot(radial, c.bends[bi].near_radial);
                            if score <= rec.tol.angular {
                                continue;
                            }
                            if far_best.is_none_or(|(best, ..)| score > best) {
                                far_best = Some((score, *fi, *other, mid, is_panel));
                            }
                        }
                    }
                }
                let Some((_, bf, of, mid, far_panel)) = far_best else {
                    return Err(SheetRefusal::new(RefusalCode::RolledSurface).face(own_a[0]));
                };
                c.bends[bi].far_point = mid;
                c.bends[bi].far_radial = radial_of(facts, &c.bends[bi], mid);
                let signed = signed_angle(
                    c.bends[bi].near_radial,
                    c.bends[bi].far_radial,
                    c.bends[bi].axis_dir,
                );
                c.bends[bi].angle = signed.abs();
                if c.bends[bi].angle > std::f64::consts::PI + rec.tol.angular {
                    return Err(SheetRefusal::new(RefusalCode::ClosedHem).face(bf));
                }
                if let Some(fp) = far_panel {
                    let side = if c.panels[fp].sides[0].contains(&of) {
                        0
                    } else {
                        1
                    };
                    if panel_seen[fp] || panel_a_side[fp].is_some_and(|s| s != side) {
                        cycle = true;
                        // The closing bend's own face is what a rip removes to
                        // open the loop; its far tangent is only the edge the
                        // bend would have continued through.
                        suggest(c, facts, of, bf);
                    }
                    if panel_a_side[fp].is_none() {
                        panel_a_side[fp] = Some(side);
                        c.panels[fp].a_side = side;
                        // a_side was only known for the fixed panel in
                        // group_panels; re-seat this panel's origin on its own
                        // A skin now that the walk has found which side it is.
                        let a_face = c.panels[fp].sides[side][0];
                        if let Some((origin, _)) = plane_of(&facts.faces[a_face as usize]) {
                            c.panels[fp].origin = origin;
                        }
                    }
                    if !rec
                        .tol
                        .parallel(c.panels[fp].normals[side], c.bends[bi].far_radial, 1.0)
                        && !rec.tol.parallel(
                            c.panels[fp].normals[side],
                            c.bends[bi].far_radial,
                            -1.0,
                        )
                    {
                        return Err(SheetRefusal::new(RefusalCode::KinkedBend).face(of).face(bf));
                    }
                    c.bends[bi].far_panel = Some(fp);
                    bend_to[bi] = Some(Node::Panel(fp as u32));
                    if !panel_seen[fp] {
                        panel_seen[fp] = true;
                        queue.push(Node::Panel(fp as u32));
                    }
                } else if let Some(j) = c.bend_of_face[of as usize] {
                    bend_to[bi] = Some(Node::Bend(j as u32));
                    if !bend_seen[j] {
                        let next_inner = c.bends[j].inner.contains(&of);
                        c.bends[j].a_is_inner = next_inner;
                        c.bends[j].direction = if next_inner {
                            BendDirection::Up
                        } else {
                            BendDirection::Down
                        };
                        c.bends[j].near_point = mid;
                        c.bends[j].near_radial = radial_of(facts, &c.bends[j], mid);
                        bend_seen[j] = true;
                        queue.push(Node::Bend(j as u32));
                    }
                }
            }
        }
    }
    if cycle {
        let mut refusal = SheetRefusal::new(RefusalCode::ClosedLoop);
        for face in &suggested {
            refusal = refusal.face(*face);
        }
        return Err(refusal);
    }
    // Every sheet element must be reachable from the fixed panel; an island is
    // a second sheet region, not part of this one.
    for (i, seen) in panel_seen.iter().enumerate() {
        if !seen && !c.panels[i].sides[0].is_empty() {
            return Err(
                SheetRefusal::new(RefusalCode::DisconnectedSheet).face(c.panels[i].sides[0][0])
            );
        }
    }
    for (i, seen) in bend_seen.iter().enumerate() {
        if !seen {
            return Err(SheetRefusal::new(RefusalCode::DisconnectedSheet).face(c.bends[i].inner[0]));
        }
    }

    // A sharp edge between two directly adjacent panels is not a bend: v1
    // refuses and points at insert bends.
    for (pi, panel) in c.panels.iter().enumerate() {
        for (pj, other) in c.panels.iter().enumerate() {
            if pi >= pj {
                continue;
            }
            for fa in panel.sides[0].iter().chain(panel.sides[1].iter()) {
                for fb in other.sides[0].iter().chain(other.sides[1].iter()) {
                    if shared_edge_line(facts, *fa, *fb).is_some() {
                        // Two panels meeting directly are either the same panel
                        // split by a seam (handled by grouping) or a sharp edge.
                        let same_plane = plane_of(&facts.faces[*fa as usize])
                            .zip(plane_of(&facts.faces[*fb as usize]))
                            .is_some_and(|((oa, na), (ob, _))| {
                                dot(na, na) > 0.0
                                    && plane_distance(oa, na, ob).abs() <= rec.tol.linear
                            });
                        if !same_plane {
                            return Err(SheetRefusal::new(RefusalCode::InsertBends)
                                .face(*fa)
                                .face(*fb));
                        }
                    }
                }
            }
        }
    }

    // Angles for every bend: the cylinder's own extent is the authority for a
    // 180 hem, where the near and far tangent edges are parallel.
    for b in c.bends.iter_mut() {
        if b.angle == 0.0 {
            let signed = signed_angle(b.near_radial, b.far_radial, b.axis_dir);
            b.angle = signed.abs();
        }
        b.angle = b
            .angle
            .max(bend_span(facts, b.axis_dir, b.axis_origin, &b.inner));
        if b.angle <= rec.tol.angular {
            return Err(SheetRefusal::new(RefusalCode::RolledSurface).face(b.inner[0]));
        }
        if b.angle > std::f64::consts::PI + rec.tol.angular {
            return Err(SheetRefusal::new(RefusalCode::ClosedHem).face(b.inner[0]));
        }
    }

    let mut tree = Tree {
        fixed_panel,
        panel_ids: vec![None; c.panels.len()],
        bend_ids: vec![None; c.bends.len()],
        bend_from: bend_from
            .iter()
            .map(|n| n.unwrap_or(Node::Panel(fixed_panel as u32)))
            .collect(),
        bend_to: bend_to
            .iter()
            .map(|n| n.unwrap_or(Node::Panel(fixed_panel as u32)))
            .collect(),
        panel_flat: vec![Rigid3::IDENTITY; c.panels.len()],
        bend_zones: vec![
            [Line2 {
                a: [0.0; 2],
                b: [0.0; 2]
            }; 2];
            c.bends.len()
        ],
        bend_centres: vec![
            Line2 {
                a: [0.0; 2],
                b: [0.0; 2]
            };
            c.bends.len()
        ],
    };
    assign_ids(facts, c, &mut tree);
    Ok(tree)
}

fn radial_of(_facts: &SheetFacts, bend: &BendEl, point: P3) -> P3 {
    let rel = sub(point, bend.axis_origin);
    let axial = scale(bend.axis_dir, dot(rel, bend.axis_dir));
    unit(sub(rel, axial))
}

/// K5: a panel id is its first A-face UUID; a bend id the first UUID of its
/// inner faces, unless the previous model's face set matched.
fn assign_ids(facts: &SheetFacts, c: &mut Classified, tree: &mut Tree) {
    let uuid_of = |f: u32| facts.uuids.get(f as usize).and_then(|u| u.clone());
    let parent_of = |f: u32| facts.parent_uuid.get(f as usize).and_then(|u| u.clone());
    let matched = |faces: &[u32], previous: &[PreviousElement]| -> Option<String> {
        let mut names: Vec<String> = Vec::new();
        for f in faces {
            if let Some(u) = uuid_of(*f) {
                names.push(u);
            }
            if let Some(p) = parent_of(*f) {
                names.push(p);
            }
        }
        previous
            .iter()
            .find(|e| e.faces.iter().any(|u| names.contains(u)))
            .map(|e| e.id.clone())
    };
    for (i, panel) in c.panels.iter().enumerate() {
        let a = &panel.sides[panel.a_side];
        let id =
            matched(a, &facts.seed.previous.panels).or_else(|| a.iter().find_map(|f| uuid_of(*f)));
        tree.panel_ids[i] = id;
    }
    for i in 0..c.bends.len() {
        let (inner, outer) = {
            let bend = &c.bends[i];
            (bend.inner.clone(), bend.outer.clone())
        };
        let mut faces: Vec<u32> = inner.clone();
        faces.extend(outer.clone());
        let id = matched(&inner, &facts.seed.previous.bends)
            .or_else(|| matched(&faces, &facts.seed.previous.bends))
            .or_else(|| inner.iter().find_map(|f| uuid_of(*f)));
        c.bends[i].k = id
            .as_deref()
            .and_then(|id| {
                facts
                    .seed
                    .bend_k
                    .iter()
                    .find(|bk| bk.bend_id == id)
                    .map(|bk| bk.k)
            })
            .unwrap_or(facts.seed.k);
        tree.bend_ids[i] = id;
    }
}

/// True when any panel or bend carries no id, which the caller notes.
pub fn has_unnamed(_c: &Classified, tree: &Tree) -> bool {
    tree.panel_ids.iter().any(|id| id.is_none()) || tree.bend_ids.iter().any(|id| id.is_none())
}
