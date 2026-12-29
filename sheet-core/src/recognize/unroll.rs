//! Step 8: unroll. Every element gets a rigid place from body space into the
//! flat, composed root to leaf along the tree. A panel is rigid; a bend is
//! developed by arc length at the neutral fibre.

use super::walk::Tree;
use super::{BendEl, Classified, Recognition};
use crate::math::*;
use crate::model::*;

/// One bend's developed frame, the flat mapping every point on its A face uses.
#[derive(Clone, Debug)]
pub struct BendFlat {
    pub near_flat: P3,
    pub away_flat: P3,
    pub axis_flat: P3,
    pub neutral_radius: f64,
    pub turn_sign: f64,
    pub near_point: P3,
    pub axis_origin: P3,
    pub axis_dir: P3,
    pub near_radial: P3,
    pub v_min: f64,
    pub v_max: f64,
}

#[derive(Clone, Debug, Default)]
pub struct FlatSets {
    /// The rigid body-to-flat rotation per panel (`R` rows are the flat images
    /// of the panel's own x, y and normal).
    pub panel_rot: Vec<[f64; 9]>,
    /// The panel's flat origin: where its A plane origin lands.
    pub panel_origin: Vec<P3>,
    /// The panel's own A-plane origin in body space.
    pub panel_base: Vec<P3>,
    /// The mapped A loops per panel, in the flat plane.
    pub panel_loops: Vec<Vec<FlatLoop>>,
    pub bends: Vec<BendFlat>,
    /// The accumulated body-to-flat rotation at each bend's near side.
    pub bend_near_rot: Vec<[f64; 9]>,
}

impl FlatSets {
    /// The flat position of a panel point.
    pub fn map_panel(&self, panel: usize, p: P3) -> P3 {
        let r = &self.panel_rot[panel];
        let o = self.panel_base[panel];
        let f = self.panel_origin[panel];
        let d = sub(p, o);
        [
            r[0] * d[0] + r[1] * d[1] + r[2] * d[2] + f[0],
            r[3] * d[0] + r[4] * d[1] + r[5] * d[2] + f[1],
            r[6] * d[0] + r[7] * d[1] + r[8] * d[2] + f[2],
        ]
    }

    /// A body direction seen in a panel's flat frame, +z out of the A skin.
    pub fn panel_direction(&self, panel: usize, v: P3) -> P3 {
        apply_rot(&self.panel_rot[panel], v)
    }

    /// The flat position of a bend A-face point.
    pub fn map_bend(&self, bend: usize, p: P3) -> P3 {
        let b = &self.bends[bend];
        let rel = sub(p, b.axis_origin);
        let axial = scale(b.axis_dir, dot(rel, b.axis_dir));
        let radial = unit(sub(rel, axial));
        let theta = signed_angle(b.near_radial, radial, b.axis_dir);
        let u = b.turn_sign * theta * b.neutral_radius;
        let v = dot(sub(p, b.near_point), b.axis_dir);
        add(
            b.near_flat,
            add(scale(b.away_flat, u), scale(b.axis_flat, v)),
        )
    }
}

fn mul_rot(a: &[f64; 9], b: &[f64; 9]) -> [f64; 9] {
    let mut out = [0.0; 9];
    for i in 0..3 {
        for j in 0..3 {
            let mut acc = 0.0;
            for k in 0..3 {
                acc += a[i * 3 + k] * b[k * 3 + j];
            }
            out[i * 3 + j] = acc;
        }
    }
    out
}

fn apply_rot(r: &[f64; 9], v: P3) -> P3 {
    [
        r[0] * v[0] + r[1] * v[1] + r[2] * v[2],
        r[3] * v[0] + r[4] * v[1] + r[5] * v[2],
        r[6] * v[0] + r[7] * v[1] + r[8] * v[2],
    ]
}

fn frame_rot(x: P3, y: P3, z: P3) -> [f64; 9] {
    [x[0], x[1], x[2], y[0], y[1], y[2], z[0], z[1], z[2]]
}

/// The panel's own plane frame: x perpendicular to its A normal, y = n cross x.
fn panel_frame(facts: &SheetFacts, panel: &super::PanelEl) -> (P3, P3, P3) {
    // The flat frame is the A skin's plane, never whichever side happened to
    // come first in the B-rep face order.
    let side = panel.a_side;
    let face = &facts.faces[panel.sides[side][0] as usize];
    let n = match face.surface {
        Surface::Plane { normal, .. } => normal,
        _ => [0.0, 0.0, 1.0],
    };
    let n = if dot(n, panel.normals[side]) >= 0.0 {
        n
    } else {
        scale(n, -1.0)
    };
    let x = perpendicular(n);
    let y = unit(cross(n, x));
    (x, y, n)
}

pub fn unroll(
    rec: &Recognition<'_>,
    c: &mut Classified,
    tree: &mut Tree,
) -> crate::refusal::SheetResult<FlatSets> {
    let facts = rec.facts;
    let mut sets = FlatSets {
        panel_rot: vec![[0.0; 9]; c.panels.len()],
        panel_origin: vec![[0.0; 3]; c.panels.len()],
        panel_base: vec![[0.0; 3]; c.panels.len()],
        panel_loops: vec![Vec::new(); c.panels.len()],
        bends: vec![empty_bend(); c.bends.len()],
        bend_near_rot: vec![[0.0; 9]; c.bends.len()],
    };

    let root = tree.fixed_panel;
    let (x, y, n) = panel_frame(facts, &c.panels[root]);
    let root_rot = frame_rot(x, y, n);
    sets.panel_rot[root] = root_rot;
    sets.panel_origin[root] = [0.0; 3];
    sets.panel_base[root] = c.panels[root].origin;
    tree.panel_flat[root] = Rigid3 {
        rot: root_rot,
        trans: scale(apply_rot(&root_rot, c.panels[root].origin), -1.0),
    };

    let mut panel_rot: Vec<Option<[f64; 9]>> = vec![None; c.panels.len()];
    panel_rot[root] = Some(root_rot);
    let mut seen_panel = vec![false; c.panels.len()];
    let mut seen_bend = vec![false; c.bends.len()];
    seen_panel[root] = true;
    let mut queue: Vec<Node> = vec![Node::Panel(root as u32)];

    while let Some(node) = queue.pop() {
        match node {
            Node::Panel(pi) => {
                let pi = pi as usize;
                let r = panel_rot[pi].unwrap();
                for (bi, bend_seen) in seen_bend.iter_mut().enumerate() {
                    if *bend_seen {
                        continue;
                    }
                    if !matches!(tree.bend_from[bi], Node::Panel(p) if p as usize == pi) {
                        continue;
                    }
                    let b = &c.bends[bi];
                    let turn = signed_angle(b.near_radial, b.far_radial, b.axis_dir);
                    let turn_sign = if turn >= 0.0 { 1.0 } else { -1.0 };
                    let away_body = unit(scale(cross(b.axis_dir, b.near_radial), turn_sign));
                    let away_flat = unit(project_plane(apply_rot(&r, away_body), [0.0, 0.0, 1.0]));
                    let near_flat = sets.map_panel(pi, b.near_point);
                    fill_bend(&mut sets, facts, rec, c, bi, near_flat, away_flat, r);
                    *bend_seen = true;
                    queue.push(Node::Bend(bi as u32));
                }
            }
            Node::Bend(bi) => {
                let bi = bi as usize;
                let b = c.bends[bi].clone();
                let near = sets.bends[bi].clone();
                let turn = signed_angle(b.near_radial, b.far_radial, b.axis_dir);
                let delta = rotation_about(b.axis_dir, -turn);
                let far_rot = mul_rot(&sets.bend_near_rot[bi], &delta);
                let allowance = turn.abs() * near.neutral_radius;
                match tree.bend_to[bi] {
                    Node::Panel(pj) => {
                        if seen_panel[pj as usize] {
                            continue;
                        }
                        let pj = pj as usize;
                        seen_panel[pj] = true;
                        let panel = &c.panels[pj];
                        let q = near.near_point;
                        let o = panel.origin;
                        let axis_point = b.axis_origin;
                        let rotated_o = add(axis_point, apply_rot(&delta, sub(o, axis_point)));
                        let near_rot = sets.bend_near_rot[bi];
                        let base = add(near.near_flat, scale(near.away_flat, allowance));
                        let o_flat = add(base, apply_rot(&near_rot, sub(rotated_o, q)));
                        panel_rot[pj] = Some(far_rot);
                        sets.panel_rot[pj] = far_rot;
                        sets.panel_origin[pj] = o_flat;
                        sets.panel_base[pj] = o;
                        tree.panel_flat[pj] = Rigid3 {
                            rot: far_rot,
                            trans: sub(o_flat, apply_rot(&far_rot, o)),
                        };
                        queue.push(Node::Panel(pj as u32));
                    }
                    Node::Bend(bj) => {
                        let bj = bj as usize;
                        if seen_bend[bj] {
                            continue;
                        }
                        seen_bend[bj] = true;
                        let child = &c.bends[bj];
                        let v_off = dot(sub(child.near_point, b.far_point), child.axis_dir);
                        let near_flat = add(
                            add(near.near_flat, scale(near.away_flat, allowance)),
                            scale(near.axis_flat, v_off),
                        );
                        fill_bend(
                            &mut sets,
                            facts,
                            rec,
                            c,
                            bj,
                            near_flat,
                            near.away_flat,
                            far_rot,
                        );
                        queue.push(Node::Bend(bj as u32));
                    }
                }
            }
        }
    }

    for panel in 0..c.panels.len() {
        let mut loops = Vec::new();
        let a_side = c.panels[panel].a_side;
        for face in &c.panels[panel].sides[a_side] {
            for lp in &facts.faces[*face as usize].loops {
                loops.push(super::flat::map_panel_loop(facts, &sets, panel, lp));
            }
        }
        sets.panel_loops[panel] = loops;
    }

    for bi in 0..c.bends.len() {
        let b = sets.bends[bi].clone();
        let allowance = c.bends[bi].angle * b.neutral_radius;
        let near_a = add(b.near_flat, scale(b.axis_flat, b.v_min));
        let near_b = add(b.near_flat, scale(b.axis_flat, b.v_max));
        let far_base = add(b.near_flat, scale(b.away_flat, allowance));
        let far_a = add(far_base, scale(b.axis_flat, b.v_min));
        let far_b = add(far_base, scale(b.axis_flat, b.v_max));
        let mid_base = add(b.near_flat, scale(b.away_flat, allowance / 2.0));
        let mid_a = add(mid_base, scale(b.axis_flat, b.v_min));
        let mid_b = add(mid_base, scale(b.axis_flat, b.v_max));
        tree.bend_zones[bi] = [
            Line2 {
                a: [near_a[0], near_a[1]],
                b: [near_b[0], near_b[1]],
            },
            Line2 {
                a: [far_a[0], far_a[1]],
                b: [far_b[0], far_b[1]],
            },
        ];
        tree.bend_centres[bi] = Line2 {
            a: [mid_a[0], mid_a[1]],
            b: [mid_b[0], mid_b[1]],
        };
    }
    Ok(sets)
}

fn empty_bend() -> BendFlat {
    BendFlat {
        near_flat: [0.0; 3],
        away_flat: [1.0, 0.0, 0.0],
        axis_flat: [0.0, 1.0, 0.0],
        neutral_radius: 0.0,
        turn_sign: 1.0,
        near_point: [0.0; 3],
        axis_origin: [0.0; 3],
        axis_dir: [0.0, 0.0, 1.0],
        near_radial: [1.0, 0.0, 0.0],
        v_min: 0.0,
        v_max: 0.0,
    }
}

#[allow(clippy::too_many_arguments)]
fn fill_bend(
    sets: &mut FlatSets,
    facts: &SheetFacts,
    rec: &Recognition<'_>,
    c: &Classified,
    bi: usize,
    near_flat: P3,
    away_flat: P3,
    near_rot: [f64; 9],
) {
    let b = &c.bends[bi];
    let turn = signed_angle(b.near_radial, b.far_radial, b.axis_dir);
    let turn_sign = if turn >= 0.0 { 1.0 } else { -1.0 };
    let axis_flat = unit(project_plane(
        apply_rot(&near_rot, b.axis_dir),
        [0.0, 0.0, 1.0],
    ));
    let rn = b.inner_radius + b.k * rec.thickness;
    let (v_min, v_max) = axial_extent(facts, b, b.near_point, b.axis_dir);
    sets.bend_near_rot[bi] = near_rot;
    sets.bends[bi] = BendFlat {
        near_flat,
        away_flat,
        axis_flat,
        neutral_radius: rn,
        turn_sign,
        near_point: b.near_point,
        axis_origin: b.axis_origin,
        axis_dir: b.axis_dir,
        near_radial: b.near_radial,
        v_min,
        v_max,
    };
}

fn project_plane(v: P3, normal: P3) -> P3 {
    sub(v, scale(normal, dot(v, normal)))
}

fn axial_extent(facts: &SheetFacts, bend: &BendEl, near_point: P3, axis: P3) -> (f64, f64) {
    let faces: Vec<u32> = if bend.a_is_inner {
        bend.inner.clone()
    } else {
        bend.outer.clone()
    };
    let mut lo = f64::INFINITY;
    let mut hi = f64::NEG_INFINITY;
    for face in faces {
        for lp in &facts.faces[face as usize].loops {
            for le in lp {
                let curve = &facts.edges[le.edge as usize].curve;
                let pts: Vec<P3> = match curve {
                    Curve::Line { p0, p1 } => vec![*p0, *p1],
                    Curve::Circle { p0, p1, .. } => vec![*p0, *p1],
                    Curve::Sampled { points, .. } => points.clone(),
                };
                for p in pts {
                    let v = dot(sub(p, near_point), axis);
                    lo = lo.min(v);
                    hi = hi.max(v);
                }
            }
        }
    }
    if !lo.is_finite() || !hi.is_finite() {
        (0.0, 0.0)
    } else {
        (lo, hi)
    }
}
