//! Recognition: facts plus seed in, model and flat pattern out (K1).
//!
//! The algorithm follows the spine's eleven steps in this module's order. The
//! submodules own one step each: `classify` pairs skins and groups elements,
//! `walk` builds the tangent tree, `unroll` places every element in the flat,
//! `flat` maps and chains the outline, `web` checks clearance, `area` checks the
//! outline against the folded faces, `forms` sets the closed forms aside,
//! `roles` emits the role tables and `chain` is the exact topological loop
//! builder.

pub mod area;
pub mod chain;
pub mod classify;
pub mod flat;
pub mod forms;
pub mod pair;
pub mod roles;
pub mod sides;
mod spline;
pub mod unroll;
pub mod walk;
pub mod web;

use crate::math::*;
use crate::model::*;
use crate::refusal::*;
use crate::tolerance::Tolerances;

/// A panel candidate: a run of coplanar, edge-adjacent paired planes.
#[derive(Clone, Debug)]
pub struct PanelEl {
    /// The two skins, indexed [0, 1]; `a_side` says which one is A.
    pub sides: [Vec<u32>; 2],
    pub normals: [P3; 2],
    pub origin: P3,
    pub a_side: usize,
}

/// A bend candidate: a run of coaxial paired cylinders.
#[derive(Clone, Debug)]
pub struct BendEl {
    pub inner: Vec<u32>,
    pub outer: Vec<u32>,
    pub axis_origin: P3,
    pub axis_dir: P3,
    pub inner_radius: f64,
    pub outer_radius: f64,
    /// The K factor every bend uses: the seed's one K from Convert.
    pub k: f64,
    /// Set by the walk: which cylinder side is the A skin.
    pub a_is_inner: bool,
    pub direction: BendDirection,
    /// The signed deflection and the tangential sweep.
    pub angle: f64,
    /// The near and far radial directions (unit, from the axis).
    pub near_radial: P3,
    pub far_radial: P3,
    /// Points on the near and far tangent lines.
    pub near_point: P3,
    pub far_point: P3,
    pub near_panel: Option<usize>,
    pub far_panel: Option<usize>,
}

#[derive(Clone, Debug)]
pub struct FormGroup {
    pub faces: Vec<u32>,
    pub panel: usize,
    /// The panel's inner loop boundary edges around the form.
    pub boundary_edges: Vec<u32>,
}

/// Everything classification learned, consumed by the later steps.
#[derive(Clone, Debug, Default)]
pub struct Classified {
    /// Per face: paired opposite skin, if any.
    pub pair: Vec<Option<u32>>,
    /// Per face: Some(true) for a convex cylinder, Some(false) for concave.
    pub convex: Vec<Option<bool>>,
    pub panels: Vec<PanelEl>,
    pub bends: Vec<BendEl>,
    pub forms: Vec<FormGroup>,
    /// Per face: classified as a side face, a hole wall, a form or unsupported.
    pub side: Vec<bool>,
    pub hole: Vec<bool>,
    pub form: Vec<bool>,
    /// Per face: a doubly curved corner patch (see `patch` in `classify`).
    pub patch: Vec<bool>,
    /// The panel each skin face belongs to.
    pub panel_of_face: Vec<Option<usize>>,
    /// The bend each cylinder face belongs to.
    pub bend_of_face: Vec<Option<usize>>,
    pub notes: Vec<SheetNote>,
}

pub struct Recognition<'a> {
    pub facts: &'a SheetFacts,
    pub tol: Tolerances,
    pub thickness: f64,
    pub fixed_face: u32,
}

/// The public entry (K1).
pub fn recognize(facts: &SheetFacts) -> SheetResult<(SheetOutcome, RoleTables)> {
    let fixed_face = resolve_fixed_face(facts)?;
    let (thickness, tol) = deduce_thickness(facts, fixed_face)?;
    let rec = Recognition {
        facts,
        tol,
        thickness,
        fixed_face,
    };

    let mut classified = classify::classify(&rec, fixed_face)?;
    let mut tree = walk::walk(&rec, &mut classified)?;
    // A corner patch the walk could not route around is not a sheet element:
    // without a rip's relief it cannot fold. A closed loop is reported first,
    // because a rip is what opens it and its relief is what removes the patch.
    if let Some(patch) =
        (0..facts.faces.len()).find(|f| classified.patch[*f] && !classified.form[*f])
    {
        return Err(SheetRefusal::new(RefusalCode::UnsupportedCornerPatch).face(patch as u32));
    }
    if walk::has_unnamed(&classified, &tree) {
        classified
            .notes
            .push(SheetNote::new(NoteCode::UnnamedElement));
    }
    let sets = unroll::unroll(&rec, &mut classified, &mut tree)?;
    let flat = flat::build_flat(&rec, &mut classified, &sets, &tree)?;
    web::check_web(&rec, &flat)?;
    area::check_area(&rec, &classified, &flat)?;
    let roles = roles::role_tables(&rec, &classified);

    let model = model_from(&rec, &classified, &tree, &sets, &flat);
    let mut notes = classified.notes.clone();
    if facts
        .faces
        .iter()
        .any(|f| matches!(f.surface, Surface::Cylinder { fitted: true, .. }))
    {
        notes.push(SheetNote::new(NoteCode::CylinderFit));
    }
    Ok((SheetOutcome { model, flat, notes }, roles))
}

fn resolve_fixed_face(facts: &SheetFacts) -> SheetResult<u32> {
    let Some(want) = facts.seed.fixed_face.as_deref() else {
        return Err(SheetRefusal::new(RefusalCode::FixedFaceNotFound));
    };
    facts
        .uuids
        .iter()
        .position(|u| u.as_deref() == Some(want))
        .map(|i| i as u32)
        .ok_or_else(|| SheetRefusal::new(RefusalCode::FixedFaceNotFound))
}

/// The thickness of the fixed face's opposite skin, or the entered one checked
/// against it (decision 8).
fn deduce_thickness(facts: &SheetFacts, fixed: u32) -> SheetResult<(f64, Tolerances)> {
    let face = &facts.faces[fixed as usize];
    let Surface::Plane { origin, normal, .. } = face.surface else {
        return Err(SheetRefusal::new(RefusalCode::RolledSurface).face(fixed));
    };
    // The angular rung does not need the thickness, so a provisional 1.0 is
    // enough to decide the opposite normal.
    let angular = Tolerances::for_input(1.0, facts.shape_tol, facts.imported).angular;
    let mut best: Option<(f64, u32)> = None;
    for (i, other) in facts.faces.iter().enumerate() {
        if i == fixed as usize {
            continue;
        }
        let Surface::Plane {
            origin: o2,
            normal: n2,
            ..
        } = other.surface
        else {
            continue;
        };
        if dot(normal, n2) > -1.0 + angular {
            continue;
        }
        let s = plane_gap(origin, o2, normal);
        if s >= -1e-9 {
            continue;
        }
        let d = -s;
        if best.is_none_or(|(bd, _)| d < bd) {
            best = Some((d, i as u32));
        }
    }
    let Some((measured, partner)) = best else {
        return Err(SheetRefusal::new(RefusalCode::NotConstantThickness).face(fixed));
    };
    let tol = Tolerances::for_input(measured, facts.shape_tol, facts.imported);
    if let Some(entered) = facts.seed.thickness {
        if !tol.length_eq(entered, measured) {
            return Err(SheetRefusal::new(RefusalCode::ThicknessMismatch)
                .face(partner)
                .with_numbers(measured, entered));
        }
        return Ok((
            entered,
            Tolerances::for_input(entered, facts.shape_tol, facts.imported),
        ));
    }
    Ok((measured, tol))
}

fn model_from(
    rec: &Recognition<'_>,
    c: &Classified,
    tree: &walk::Tree,
    sets: &unroll::FlatSets,
    flat: &FlatPattern,
) -> SheetModel {
    let panels = c
        .panels
        .iter()
        .enumerate()
        .map(|(i, p)| Panel {
            id: tree.panel_ids.get(i).cloned().flatten(),
            a_faces: p.sides[p.a_side].clone(),
            b_faces: p.sides[1 - p.a_side].clone(),
            origin: p.origin,
            normal: p.normals[p.a_side],
            loops: sets.panel_loops.get(i).cloned().unwrap_or_default(),
            to_flat: tree.panel_flat.get(i).copied().unwrap_or_default(),
        })
        .collect();

    let bends = c
        .bends
        .iter()
        .enumerate()
        .map(|(i, b)| {
            let id = tree.bend_ids.get(i).cloned().flatten();
            let k = b.k;
            let rn = b.inner_radius + k * rec.thickness;
            Bend {
                id,
                kind: BendKind::Cylindrical,
                from: tree
                    .bend_from
                    .get(i)
                    .copied()
                    .unwrap_or(Node::Panel(tree.fixed_panel as u32)),
                to: tree
                    .bend_to
                    .get(i)
                    .copied()
                    .unwrap_or(Node::Panel(tree.fixed_panel as u32)),
                axis: Line3 {
                    origin: b.axis_origin,
                    dir: b.axis_dir,
                },
                inner_radius: b.inner_radius,
                bend_angle: b.angle,
                direction: b.direction,
                k,
                allowance: b.angle * rn,
                inner_faces: b.inner.clone(),
                outer_faces: b.outer.clone(),
                zone: tree.bend_zones.get(i).copied().unwrap_or([
                    Line2 {
                        a: [0.0, 0.0],
                        b: [0.0, 0.0],
                    },
                    Line2 {
                        a: [0.0, 0.0],
                        b: [0.0, 0.0],
                    },
                ]),
                centre: tree.bend_centres.get(i).copied().unwrap_or(Line2 {
                    a: [0.0, 0.0],
                    b: [0.0, 0.0],
                }),
                reliefs: bend_reliefs(rec.facts, b),
            }
        })
        .collect();

    let forms = c
        .forms
        .iter()
        .enumerate()
        .map(|(i, group)| Form {
            id: group
                .faces
                .first()
                .and_then(|f| rec.facts.uuids.get(*f as usize).cloned().flatten()),
            kind: FormKind::Closed,
            panel: group.panel as u32,
            faces: group.faces.clone(),
            footprint: flat
                .forms
                .get(i)
                .map(|f| f.footprint.clone())
                .unwrap_or_default(),
            centre: flat.forms.get(i).map(|f| f.centre).unwrap_or([0.0, 0.0]),
        })
        .collect();

    SheetModel {
        thickness: rec.thickness,
        k_factor: rec.facts.seed.k,
        default_radius: rec
            .facts
            .seed
            .default_radius
            .unwrap_or_else(|| c.bends.first().map(|b| b.inner_radius).unwrap_or(0.0)),
        fixed_panel: tree.fixed_panel as u32,
        panels,
        bends,
        rips: rip_entries(rec, c, tree),
        forms,
        tolerance: rec.tol.linear,
    }
}

/// The seed's rips, reported as model entries. The target edge is gone after
/// the cut, so a rip is named by the wall faces the cut left behind (the seed
/// records exactly those UUIDs); its owner is the element nearer the fixed
/// panel in the walk, which is the same rule the start leaf cuts by.
fn rip_entries(rec: &Recognition<'_>, c: &Classified, tree: &walk::Tree) -> Vec<Rip> {
    let facts = rec.facts;
    facts
        .seed
        .rips
        .iter()
        .filter_map(|seed| {
            let mut wall_faces: Vec<u32> = seed
                .wall_faces
                .iter()
                .filter_map(|uuid| {
                    facts
                        .uuids
                        .iter()
                        .position(|u| u.as_deref() == Some(uuid.as_str()))
                        .map(|i| i as u32)
                })
                .collect();
            wall_faces.sort_unstable();
            wall_faces.dedup();
            let first = wall_faces.first().copied()?;
            Some(Rip {
                id: seed.wall_faces.first().cloned().unwrap_or_default(),
                wall_faces,
                edges: Vec::new(),
                gap: seed.gap,
                owner: rip_owner(facts, c, tree, first),
                corner: seed.relief.clone(),
            })
        })
        .collect()
}

/// The depth of a tree node, counted from the fixed panel.
fn node_depth(tree: &walk::Tree, node: Node) -> u32 {
    fn go(tree: &walk::Tree, node: Node, fuel: usize) -> Option<u32> {
        if fuel == 0 {
            return None;
        }
        match node {
            Node::Panel(p) => {
                if p as usize == tree.fixed_panel {
                    return Some(0);
                }
                let bend = tree.bend_to.iter().position(|to| *to == Node::Panel(p))?;
                go(tree, *tree.bend_from.get(bend)?, fuel - 1).map(|d| d + 1)
            }
            Node::Bend(b) => go(tree, *tree.bend_from.get(b as usize)?, fuel - 1).map(|d| d + 1),
        }
    }
    let fuel = tree.bend_from.len() + tree.panel_ids.len() + 2;
    go(tree, node, fuel).unwrap_or(0)
}

/// The element a rip wall belongs to: the A skin that borders it.
fn rip_owner(facts: &SheetFacts, c: &Classified, tree: &walk::Tree, wall: u32) -> Node {
    let mut best: Option<(u32, u32, Node)> = None;
    for edge in &facts.edges {
        if !edge.faces.contains(&wall) {
            continue;
        }
        for other in &edge.faces {
            if *other == wall {
                continue;
            }
            let node = if let Some(pi) = c.panel_of_face.get(*other as usize).copied().flatten() {
                if !c.panels[pi].sides[c.panels[pi].a_side].contains(other) {
                    continue;
                }
                Node::Panel(pi as u32)
            } else if let Some(bi) = c.bend_of_face.get(*other as usize).copied().flatten() {
                let b = &c.bends[bi];
                let a = if b.a_is_inner {
                    b.inner.contains(other)
                } else {
                    b.outer.contains(other)
                };
                if !a {
                    continue;
                }
                Node::Bend(bi as u32)
            } else {
                continue;
            };
            let depth = node_depth(tree, node);
            // Tie-break on the element index so two equally near elements still
            // name one owner, deterministically.
            let index = match node {
                Node::Panel(i) | Node::Bend(i) => i,
            };
            if best.is_none_or(|(d, i, _)| (depth, index) < (d, i)) {
                best = Some((depth, index, node));
            }
        }
    }
    best.map(|(_, _, node)| node)
        .unwrap_or(Node::Panel(tree.fixed_panel as u32))
}

/// The relief a bend end takes from a seed rip whose wall faces belong to this
/// bend. The start feature's rip list is empty in phase 1, so this normally
/// stays `None`; it is here so a phase-4 seed is not silently discarded.
fn bend_reliefs(facts: &SheetFacts, bend: &BendEl) -> [Relief; 2] {
    let faces: Vec<u32> = bend
        .inner
        .iter()
        .chain(bend.outer.iter())
        .copied()
        .collect();
    let uuids: Vec<&str> = faces
        .iter()
        .filter_map(|f| facts.uuids.get(*f as usize).and_then(|u| u.as_deref()))
        .collect();
    for rip in &facts.seed.rips {
        if rip.wall_faces.iter().any(|w| uuids.contains(&w.as_str())) {
            return [rip.relief.clone(), rip.relief.clone()];
        }
    }
    [Relief::None, Relief::None]
}
