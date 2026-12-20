//! Step 1 to 5 of the spine: classify every face, pair the skins, group the
//! panels and bends and set the closed forms aside before any unsupported
//! surface refuses.

use super::{BendEl, Classified, FormGroup, PanelEl, Recognition};
use crate::math::*;
use crate::model::*;
use crate::refusal::*;

use super::pair::neighbours;

pub fn plane_of(face: &FaceFacts) -> Option<(P3, P3)> {
    match face.surface {
        Surface::Plane { origin, normal, .. } => Some((origin, normal)),
        _ => None,
    }
}

pub fn cylinder_of(face: &FaceFacts) -> Option<(P3, P3, f64)> {
    match face.surface {
        Surface::Cylinder {
            origin,
            axis,
            radius,
            ..
        } => Some((origin, axis, radius)),
        _ => None,
    }
}

/// A cylinder face is convex when its outward normal points away from the axis,
/// which the extraction folded into `outward_sign`.
pub fn is_convex(face: &FaceFacts) -> Option<bool> {
    match face.surface {
        Surface::Cylinder { .. } => Some(face.outward_sign >= 0.0),
        _ => None,
    }
}

pub fn classify(rec: &Recognition<'_>, fixed_face: u32) -> SheetResult<Classified> {
    let facts = rec.facts;
    let n = facts.faces.len();
    let mut c = Classified {
        pair: vec![None; n],
        convex: facts.faces.iter().map(is_convex).collect(),
        panels: Vec::new(),
        bends: Vec::new(),
        forms: Vec::new(),
        side: vec![false; n],
        hole: vec![false; n],
        form: vec![false; n],
        patch: vec![false; n],
        panel_of_face: vec![None; n],
        bend_of_face: vec![None; n],
        notes: Vec::new(),
    };

    pair_planes(rec, &mut c, fixed_face)?;
    pair_cylinders(rec, &mut c)?;
    group_panels(facts, &mut c, fixed_face);
    group_bends(rec, &mut c)?;
    super::forms::classify_forms(rec, &mut c)?;
    super::sides::classify_sides(rec, &mut c)?;
    Ok(c)
}

/// True when `p` is a side face bordering a paired skin plane: a side face is
/// never a second panel skin even when its normal happens to be parallel to
/// another panel's skin across a bend.
fn borders_paired_skin(rec: &Recognition<'_>, c: &Classified, p: u32) -> bool {
    let facts = rec.facts;
    let Some((_, np)) = plane_of(&facts.faces[p as usize]) else {
        return false;
    };
    for edge in &facts.edges {
        if !edge.faces.contains(&p) {
            continue;
        }
        for &other in &edge.faces {
            if other == p || c.pair[other as usize].is_none() {
                continue;
            }
            if let Some((_, no)) = plane_of(&facts.faces[other as usize]) {
                if rec.tol.perpendicular(np, no) {
                    return true;
                }
            }
        }
    }
    false
}

fn pair_planes(rec: &Recognition<'_>, c: &mut Classified, fixed_face: u32) -> SheetResult<()> {
    let facts = rec.facts;
    let t = rec.thickness;
    let planes: Vec<u32> = (0..facts.faces.len() as u32)
        .filter(|i| plane_of(&facts.faces[*i as usize]).is_some())
        .collect();
    // Pair the fixed face first so its own side is the A side by construction.
    let fixed_normal = plane_of(&facts.faces[fixed_face as usize]).unwrap().1;
    let mut best: Option<(f64, u32)> = None;
    for q in &planes {
        if *q == fixed_face {
            continue;
        }
        let (oq, nq) = plane_of(&facts.faces[*q as usize]).unwrap();
        if !rec.tol.parallel(fixed_normal, nq, -1.0) {
            continue;
        }
        let (of, _) = plane_of(&facts.faces[fixed_face as usize]).unwrap();
        let s = plane_gap(of, oq, fixed_normal);
        if s < 0.0
            && rec.tol.length_eq(-s, t)
            && super::pair::common_side(facts, fixed_face, *q)
            && best.is_none_or(|(bd, _)| -s < bd)
        {
            best = Some((-s, *q));
        }
    }
    if let Some((_, partner)) = best {
        c.pair[fixed_face as usize] = Some(partner);
        c.pair[partner as usize] = Some(fixed_face);
    } else {
        // A fixed skin whose rim is a bend all the way round (a tray's base)
        // shares no side face with its opposite skin; the nearest opposite
        // plane one thickness away is still its mate. `deduce_thickness` reads
        // the same face, so the two cannot disagree.
        let mut fallback: Option<(f64, u32)> = None;
        for q in &planes {
            if *q == fixed_face {
                continue;
            }
            let (oq, nq) = plane_of(&facts.faces[*q as usize]).unwrap();
            if !rec.tol.parallel(fixed_normal, nq, -1.0) {
                continue;
            }
            let (of, _) = plane_of(&facts.faces[fixed_face as usize]).unwrap();
            let s = plane_gap(of, oq, fixed_normal);
            if s < 0.0 && rec.tol.length_eq(-s, t) && fallback.is_none_or(|(bd, _)| -s < bd) {
                fallback = Some((-s, *q));
            }
        }
        let Some((_, partner)) = fallback else {
            return Err(SheetRefusal::new(RefusalCode::NotConstantThickness).face(fixed_face));
        };
        c.pair[fixed_face as usize] = Some(partner);
        c.pair[partner as usize] = Some(fixed_face);
    }
    for p in &planes {
        if c.pair[*p as usize].is_some() {
            continue;
        }
        let (op, np) = plane_of(&facts.faces[*p as usize]).unwrap();
        let mut found = None;
        for q in &planes {
            if q == p || c.pair[*q as usize].is_some() {
                continue;
            }
            let (oq, nq) = plane_of(&facts.faces[*q as usize]).unwrap();
            if !rec.tol.parallel(np, nq, -1.0) {
                continue;
            }
            let s = plane_gap(op, oq, np);
            if s < 0.0 && rec.tol.length_eq(-s, t) && super::pair::common_side(facts, *p, *q) {
                found = Some(*q);
                break;
            }
        }
        if let Some(q) = found {
            c.pair[*p as usize] = Some(q);
            c.pair[q as usize] = Some(*p);
        }
    }
    // A skin-sized plane parallel to a paired skin at a different distance is a
    // second panel thickness (2.03 beside 2.00), not an unrelated side face.
    for p in &planes {
        if c.pair[*p as usize].is_some() {
            continue;
        }
        let (op, np) = plane_of(&facts.faces[*p as usize]).unwrap();
        for q in &planes {
            if q == p || c.pair[*q as usize].is_none() {
                continue;
            }
            let (oq, nq) = plane_of(&facts.faces[*q as usize]).unwrap();
            // A side face bordering a paired skin is not a second panel
            // thickness even when a perpendicular panel's skin is parallel to
            // it across a large gap; the area test alone would mistake it for
            // a thickness mismatch on a narrow flange.
            if !rec.tol.parallel(np, nq, -1.0) || borders_paired_skin(rec, c, *p) {
                continue;
            }
            let gap = -plane_gap(op, oq, np);
            if gap > 0.0
                && !rec.tol.length_eq(gap, t)
                && facts.faces[*p as usize].area > 0.5 * facts.faces[*q as usize].area
            {
                return Err(SheetRefusal::new(RefusalCode::ThicknessMismatch)
                    .face(*p)
                    .with_numbers(gap, t));
            }
        }
    }
    Ok(())
}

/// The extent of a face along an axis, from its boundary curves projected on
/// the axis. Two concentric skins of one bend share a stretch of axis; skins of
/// two separate partial bends on the same edge do not.
fn axial_range(facts: &SheetFacts, face: u32, origin: P3, axis: P3) -> (f64, f64) {
    let mut lo = f64::INFINITY;
    let mut hi = f64::NEG_INFINITY;
    for lp in &facts.faces[face as usize].loops {
        for le in lp {
            let curve = &facts.edges[le.edge as usize].curve;
            let mut push = |p: P3| {
                let t = dot(sub(p, origin), axis);
                lo = lo.min(t);
                hi = hi.max(t);
            };
            push(curve.start());
            push(curve.end());
            if let Curve::Sampled { points, .. } = curve {
                for p in points {
                    push(*p);
                }
            }
        }
    }
    (lo, hi)
}

fn pair_cylinders(rec: &Recognition<'_>, c: &mut Classified) -> SheetResult<()> {
    let facts = rec.facts;
    let t = rec.thickness;
    let cyls: Vec<u32> = (0..facts.faces.len() as u32)
        .filter(|i| cylinder_of(&facts.faces[*i as usize]).is_some())
        .collect();
    for p in &cyls {
        if c.pair[*p as usize].is_some() || c.convex[*p as usize] != Some(false) {
            continue;
        }
        let (op, ap, rp) = cylinder_of(&facts.faces[*p as usize]).unwrap();
        let (p_lo, p_hi) = axial_range(facts, *p, op, ap);
        let mut found = None;
        for q in &cyls {
            if q == p || c.pair[*q as usize].is_some() || c.convex[*q as usize] != Some(true) {
                continue;
            }
            let (oq, aq, rq) = cylinder_of(&facts.faces[*q as usize]).unwrap();
            if !rec.tol.parallel(ap, aq, 1.0) && !rec.tol.parallel(ap, aq, -1.0) {
                continue;
            }
            if norm(cross(sub(oq, op), ap)) > rec.tol.linear * 10.0 {
                continue;
            }
            if !rec.tol.length_eq(rq - rp, t) {
                continue;
            }
            let (q_lo, q_hi) = axial_range(facts, *q, op, ap);
            if p_hi.min(q_hi) <= p_lo.max(q_lo) + rec.tol.linear {
                continue;
            }
            found = Some(*q);
            break;
        }
        if let Some(q) = found {
            c.pair[*p as usize] = Some(q);
            c.pair[q as usize] = Some(*p);
        }
    }
    Ok(())
}

fn group_panels(facts: &SheetFacts, c: &mut Classified, fixed_face: u32) {
    let mut seen = vec![false; facts.faces.len()];
    for start in 0..facts.faces.len() {
        let sp = start as u32;
        if seen[start] || c.pair[start].is_none() || plane_of(&facts.faces[start]).is_none() {
            continue;
        }
        let pair = c.pair[start].unwrap();
        if seen[pair as usize] {
            continue;
        }
        let (origin, normal) = plane_of(&facts.faces[start]).unwrap();
        let mut side0 = vec![sp];
        let mut side1 = vec![pair];
        seen[start] = true;
        seen[pair as usize] = true;
        // Breadth first over same-side coplanar neighbours: a STEP panel or a
        // boolean that skipped the face merge arrives as several A faces.
        let mut queue = vec![sp, pair];
        while let Some(face) = queue.pop() {
            for nb in neighbours(facts, face) {
                if seen[nb as usize] {
                    continue;
                }
                let Some(mate) = c.pair[nb as usize] else {
                    continue;
                };
                if seen[mate as usize] {
                    continue;
                }
                let Some((_, nn)) = plane_of(&facts.faces[nb as usize]) else {
                    continue;
                };
                if (dot(nn, normal) - 1.0).abs() > TOL_ANGULAR_LOCAL
                    && (dot(nn, normal) + 1.0).abs() > TOL_ANGULAR_LOCAL
                {
                    continue;
                }
                let same = dot(nn, normal) > 0.0;
                if same {
                    side0.push(nb);
                    side1.push(mate);
                } else {
                    side1.push(nb);
                    side0.push(mate);
                }
                seen[nb as usize] = true;
                seen[mate as usize] = true;
                queue.push(nb);
                queue.push(mate);
            }
        }
        let idx = c.panels.len();
        for f in side0.iter().chain(side1.iter()) {
            c.panel_of_face[*f as usize] = Some(idx);
        }
        let mut a_side = 0;
        if side1.contains(&fixed_face) {
            a_side = 1;
        }
        // The panel origin is the A skin's plane origin, so the flat frame and
        // every mapped panel point land on the fixed face's side regardless of
        // which face the B-rep explorer listed first.
        let a_face = if a_side == 1 { side1[0] } else { side0[0] };
        let origin = plane_of(&facts.faces[a_face as usize])
            .map(|(o, _)| o)
            .unwrap_or(origin);
        c.panels.push(PanelEl {
            sides: [side0, side1],
            normals: [normal, scale(normal, -1.0)],
            origin,
            a_side,
        });
    }
}

const TOL_ANGULAR_LOCAL: f64 = 1e-7;

fn group_bends(rec: &Recognition<'_>, c: &mut Classified) -> SheetResult<()> {
    let facts = rec.facts;
    let mut seen = vec![false; facts.faces.len()];
    for start in 0..facts.faces.len() {
        if seen[start] || c.pair[start].is_none() || cylinder_of(&facts.faces[start]).is_none() {
            continue;
        }
        let pair = c.pair[start].unwrap();
        if seen[pair as usize] {
            continue;
        }
        let (origin, axis, _) = cylinder_of(&facts.faces[start]).unwrap();
        let r = cylinder_of(&facts.faces[start]).unwrap().2;
        let start_convex = c.convex[start] == Some(true);
        let mut inner = Vec::new();
        let mut outer = Vec::new();
        if start_convex {
            outer.push(start as u32);
            inner.push(pair);
        } else {
            inner.push(start as u32);
            outer.push(pair);
        }
        seen[start] = true;
        seen[pair as usize] = true;
        let mut queue = vec![start as u32, pair];
        while let Some(face) = queue.pop() {
            for nb in neighbours(facts, face) {
                if seen[nb as usize] {
                    continue;
                }
                let Some(mate) = c.pair[nb as usize] else {
                    continue;
                };
                let Some((no, na, nr)) = cylinder_of(&facts.faces[nb as usize]) else {
                    continue;
                };
                if !rec.tol.parallel(axis, na, 1.0) && !rec.tol.parallel(axis, na, -1.0) {
                    continue;
                }
                if norm(cross(sub(no, origin), axis)) > rec.tol.linear * 10.0 {
                    continue;
                }
                if (nr - r).abs() > rec.tol.linear {
                    continue;
                }
                let convex = c.convex[nb as usize] == Some(true);
                if convex {
                    outer.push(nb);
                } else {
                    inner.push(nb);
                }
                let mate_convex = c.convex[mate as usize] == Some(true);
                if mate_convex {
                    outer.push(mate);
                } else {
                    inner.push(mate);
                }
                seen[nb as usize] = true;
                if !seen[mate as usize] {
                    seen[mate as usize] = true;
                    queue.push(mate);
                }
                queue.push(nb);
            }
        }
        let idx = c.bends.len();
        for f in inner.iter().chain(outer.iter()) {
            c.bend_of_face[*f as usize] = Some(idx);
        }
        let inner_radius = cylinder_of(&facts.faces[inner[0] as usize]).unwrap().2;
        let outer_radius = cylinder_of(&facts.faces[outer[0] as usize]).unwrap().2;
        c.bends.push(BendEl {
            inner,
            outer,
            axis_origin: origin,
            axis_dir: axis,
            inner_radius,
            outer_radius,
            k: facts.seed.k,
            a_is_inner: true,
            direction: BendDirection::Up,
            angle: 0.0,
            near_radial: [0.0; 3],
            far_radial: [0.0; 3],
            near_point: [0.0; 3],
            far_point: [0.0; 3],
            near_panel: None,
            far_panel: None,
        });
    }
    // A bend split by a cut is still one bend: coaxial same-radius pairs merge
    // even when the cut removed the shared edge between the halves. Two separate
    // bends on one panel edge (two partial flanges) are coaxial too, so only
    // pieces touching the same panels are halves of one bend; a second bend on
    // the same edge reaches a different far panel.
    let mut bend_panels: Vec<Vec<usize>> = c
        .bends
        .iter()
        .map(|bend| {
            let mut out = Vec::new();
            for edge in &facts.edges {
                if !edge
                    .faces
                    .iter()
                    .any(|f| bend.inner.contains(f) || bend.outer.contains(f))
                {
                    continue;
                }
                for f in &edge.faces {
                    if let Some(pi) = c.panel_of_face.get(*f as usize).copied().flatten() {
                        if !out.contains(&pi) {
                            out.push(pi);
                        }
                    }
                }
            }
            out.sort_unstable();
            out
        })
        .collect();
    let mut i = 0;
    while i < c.bends.len() {
        let mut j = i + 1;
        while j < c.bends.len() {
            let same = {
                let a = &c.bends[i];
                let b = &c.bends[j];
                !bend_panels[i].is_empty()
                    && bend_panels[i] == bend_panels[j]
                    && (rec.tol.parallel(a.axis_dir, b.axis_dir, 1.0)
                        || rec.tol.parallel(a.axis_dir, b.axis_dir, -1.0))
                    && (a.inner_radius - b.inner_radius).abs() <= rec.tol.linear
                    && norm(cross(sub(b.axis_origin, a.axis_origin), a.axis_dir))
                        <= rec.tol.linear * 10.0
            };
            if same {
                let moved_inner = c.bends[j].inner.clone();
                let moved_outer = c.bends[j].outer.clone();
                c.bends[i].inner.extend(moved_inner);
                c.bends[i].outer.extend(moved_outer);
                c.bends.remove(j);
                bend_panels.remove(j);
            } else {
                j += 1;
            }
        }
        i += 1;
    }
    for (idx, bend) in c.bends.iter().enumerate() {
        for f in bend.inner.iter().chain(bend.outer.iter()) {
            c.bend_of_face[*f as usize] = Some(idx);
        }
    }
    Ok(())
}

/// The angular extent of a bend's cylinder faces, from the loop edge endpoints
/// about the axis. A full wrap reports 2 pi.
pub fn bend_span(facts: &SheetFacts, axis_dir: P3, axis_origin: P3, faces: &[u32]) -> f64 {
    let xdir = perpendicular(axis_dir);
    let ydir = cross(axis_dir, xdir);
    let mut angles: Vec<f64> = Vec::new();
    for face in faces {
        for lp in &facts.faces[*face as usize].loops {
            for le in lp {
                let edge = &facts.edges[le.edge as usize];
                let mut push = |p: P3| {
                    let rel = sub(p, axis_origin);
                    angles.push(dot(rel, ydir).atan2(dot(rel, xdir)));
                };
                push(edge.curve.start());
                push(edge.curve.end());
                if let Curve::Sampled { points, .. } = &edge.curve {
                    for p in points {
                        push(*p);
                    }
                }
            }
        }
    }
    if angles.is_empty() {
        return 0.0;
    }
    // Unwrap around the first angle: find the minimal arc that covers every
    // angle, which is the bend's true extent even when it crosses the seam.
    let base = angles[0];
    let mut lo = 0.0f64;
    let mut hi = 0.0f64;
    for a in &angles {
        let mut d = a - base;
        while d < -std::f64::consts::PI {
            d += 2.0 * std::f64::consts::PI;
        }
        while d > std::f64::consts::PI {
            d -= 2.0 * std::f64::consts::PI;
        }
        lo = lo.min(d);
        hi = hi.max(d);
    }
    // A face that wraps the seam has points spread over the whole circle; the
    // complement gap tells the true extent.
    let mut sorted: Vec<f64> = angles.to_vec();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let mut max_gap: f64 = 0.0;
    for i in 0..sorted.len() {
        let next = if i + 1 < sorted.len() {
            sorted[i + 1]
        } else {
            sorted[0] + 2.0 * std::f64::consts::PI
        };
        max_gap = max_gap.max(next - sorted[i]);
    }
    let span = 2.0 * std::f64::consts::PI - max_gap;
    if (hi - lo) > span {
        hi - lo
    } else {
        span
    }
}

/// The panel's own A-skin origin, for the flat frame.
pub fn panel_origin(facts: &SheetFacts, panel: &PanelEl) -> P3 {
    plane_of(&facts.faces[panel.sides[panel.a_side][0] as usize])
        .map(|(o, _)| o)
        .unwrap_or([0.0; 3])
}

/// Build one form group's record.
pub fn form_group(faces: Vec<u32>, panel: usize, boundary_edges: Vec<u32>) -> FormGroup {
    FormGroup {
        faces,
        panel,
        boundary_edges,
    }
}
