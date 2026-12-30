//! Step 9: the flat region. Every A-skin face's loops are mapped into the flat,
//! the internal seams and the tangent edges are dropped, and the rest is
//! chained by exact shared endpoints into the outer loop and the holes.

use super::unroll::FlatSets;
use super::walk::Tree;
use super::{Classified, Recognition};
use crate::math::*;
use crate::model::*;
use crate::refusal::*;

pub fn map_panel_loop(
    facts: &SheetFacts,
    sets: &FlatSets,
    panel: usize,
    lp: &[LoopEdge],
) -> FlatLoop {
    lp.iter()
        .map(|le| {
            map_panel_curve(
                facts,
                sets,
                panel,
                le.edge,
                &facts.edges[le.edge as usize].curve,
                le.reversed,
            )
        })
        .collect()
}

pub fn build_flat(
    rec: &Recognition<'_>,
    c: &mut Classified,
    sets: &FlatSets,
    tree: &Tree,
) -> SheetResult<FlatPattern> {
    let facts = rec.facts;
    let mut runs: Vec<super::chain::Run> = Vec::new();
    let mut closed: Vec<FlatLoop> = Vec::new();
    let mut vertex_of: std::collections::HashMap<[i64; 3], u32> = std::collections::HashMap::new();
    let mut collect = |face: u32, lp: &[LoopEdge], map: &mut dyn FnMut(u32, bool) -> FlatCurve| {
        let dropped: Vec<bool> = lp.iter().map(|le| is_dropped(c, facts, le.edge)).collect();
        if !dropped.iter().any(|d| *d) {
            closed.push(lp.iter().map(|le| map(le.edge, le.reversed)).collect());
            return;
        }
        let n = lp.len();
        let first = dropped.iter().position(|d| *d).unwrap();
        let mut start_after = lp[first].edge;
        let mut curves: Vec<FlatCurve> = Vec::new();
        let mut start_vertex = 0;
        let mut end_vertex = 0;
        for k in 1..=n {
            let i = (first + k) % n;
            if dropped[i] {
                if !curves.is_empty() {
                    runs.push(super::chain::Run {
                        start_after,
                        end_before: lp[i].edge,
                        start_vertex,
                        end_vertex,
                        face,
                        curves: std::mem::take(&mut curves),
                    });
                }
                start_after = lp[i].edge;
            } else {
                let le = &lp[i];
                let (sv, ev) = source_vertices(facts, &mut vertex_of, le.edge, le.reversed);
                if curves.is_empty() {
                    start_vertex = sv;
                }
                end_vertex = ev;
                curves.push(map(le.edge, le.reversed));
            }
        }
        if !curves.is_empty() {
            runs.push(super::chain::Run {
                start_after,
                end_before: lp[first].edge,
                start_vertex,
                end_vertex,
                face,
                curves,
            });
        }
    };
    for (pi, panel) in c.panels.iter().enumerate() {
        let a_side = panel.a_side;
        for face in &panel.sides[a_side] {
            for lp in &facts.faces[*face as usize].loops {
                let mut map = |edge: u32, reversed: bool| {
                    let curve = &facts.edges[edge as usize].curve;
                    map_panel_curve(facts, sets, pi, edge, curve, reversed)
                };
                collect(*face, lp, &mut map);
            }
        }
    }
    for (bi, bend) in c.bends.iter().enumerate() {
        let faces = if bend.a_is_inner {
            &bend.inner
        } else {
            &bend.outer
        };
        for face in faces {
            for lp in &facts.faces[*face as usize].loops {
                let mut map = |edge: u32, reversed: bool| {
                    let curve = &facts.edges[edge as usize].curve;
                    map_bend_curve(facts, sets, bi, edge, curve, reversed)
                };
                collect(*face, lp, &mut map);
            }
        }
    }

    let mut loops = super::chain::chain_runs(runs, closed)?;
    if loops.is_empty() {
        return Err(SheetRefusal::new(RefusalCode::NoPanel).face(rec.fixed_face));
    }
    loops.sort_by(|a, b| {
        let aa = loop_area(a).abs();
        let ba = loop_area(b).abs();
        ba.partial_cmp(&aa).unwrap_or(std::cmp::Ordering::Equal)
    });
    let outer = loops.remove(0);
    let holes = loops;

    // Forms: a panel inner loop whose edges are all shared with form faces is
    // the form's footprint, not a hole. Its area stays in the panel.
    let mut form_loops: Vec<(Vec<u32>, FlatLoop)> = Vec::new();
    for (pi, panel) in c.panels.iter().enumerate() {
        let a_side = panel.a_side;
        for face in &panel.sides[a_side] {
            for lp in &facts.faces[*face as usize].loops {
                if lp.is_empty() {
                    continue;
                }
                let all_form = lp.iter().all(|le| {
                    facts.edges[le.edge as usize]
                        .faces
                        .iter()
                        .filter(|f| **f != *face)
                        .any(|f| c.form.get(*f as usize).copied().unwrap_or(false))
                });
                if !all_form {
                    continue;
                }
                let mapped: FlatLoop = lp
                    .iter()
                    .map(|le| {
                        map_panel_curve(
                            facts,
                            sets,
                            pi,
                            le.edge,
                            &facts.edges[le.edge as usize].curve,
                            le.reversed,
                        )
                    })
                    .collect();
                let edges: Vec<u32> = lp.iter().map(|le| le.edge).collect();
                form_loops.push((edges, mapped));
            }
        }
    }
    let mut holes = holes;
    holes.retain(|lp| {
        let sources: Vec<u32> = lp.iter().filter_map(|c| c.source_edge()).collect();
        !form_loops
            .iter()
            .any(|(edges, _)| sources.iter().all(|e| edges.contains(e)))
    });
    let forms: Vec<FlatForm> = c
        .forms
        .iter()
        .enumerate()
        .map(|(i, group)| {
            let found = form_loops
                .iter()
                .find(|(edges, _)| group.boundary_edges.iter().any(|e| edges.contains(e)))
                .map(|(_, lp)| lp.clone())
                .unwrap_or_default();
            let centre = loop_centroid(&found);
            FlatForm {
                form: i as u32,
                footprint: found,
                centre,
            }
        })
        .collect();

    let mut hole_note_list = Vec::new();
    hole_notes(rec, c, &holes, &mut hole_note_list);
    c.notes.extend(hole_note_list);

    let bend_lines = bend_lines(c, tree);
    let bend_table = bend_table(c, rec.thickness);
    let fixed = tree.panel_flat[tree.fixed_panel];

    let points: Vec<P2> = std::iter::once(&outer)
        .chain(&holes)
        .flatten()
        .flat_map(extent_points)
        .collect();
    let bbox = if points.is_empty() {
        [[0.0; 2]; 2]
    } else {
        bounds_2d(&points)
    };
    let area = loop_area(&outer).abs() - holes.iter().map(|l| loop_area(l).abs()).sum::<f64>();

    let web = super::web::min_web(&outer, &holes, rec.tol.linear);
    if let Some(web) = &web {
        if !rec.tol.within(rec.thickness, web.width) {
            c.notes
                .push(SheetNote::with_edges(NoteCode::MinWeb, web.edges.clone()));
        }
    }
    Ok(FlatPattern {
        outer,
        holes,
        bend_lines,
        forms,
        bend_table,
        fixed_frame: fixed,
        area,
        bbox,
        min_web: web.map_or(f64::INFINITY, |w| w.width),
    })
}

/// True when the curve leaves the outline: an internal seam or a tangent edge
/// shared by two A faces.
fn is_dropped(c: &Classified, facts: &SheetFacts, edge: u32) -> bool {
    facts.edges[edge as usize]
        .faces
        .iter()
        .filter(|f| is_a_skin(c, **f))
        .count()
        >= 2
}

fn is_a_skin(c: &Classified, face: u32) -> bool {
    if let Some(pi) = c.panel_of_face.get(face as usize).copied().flatten() {
        let p = &c.panels[pi];
        return p.sides[p.a_side].contains(&face);
    }
    if let Some(bi) = c.bend_of_face.get(face as usize).copied().flatten() {
        let b = &c.bends[bi];
        return if b.a_is_inner {
            b.inner.contains(&face)
        } else {
            b.outer.contains(&face)
        };
    }
    false
}

fn source_vertices(
    facts: &SheetFacts,
    map: &mut std::collections::HashMap<[i64; 3], u32>,
    edge: u32,
    reversed: bool,
) -> (u32, u32) {
    let id = |map: &mut std::collections::HashMap<[i64; 3], u32>, p: P3| -> u32 {
        let key = [
            (p[0] * 1e9).round() as i64,
            (p[1] * 1e9).round() as i64,
            (p[2] * 1e9).round() as i64,
        ];
        if let Some(v) = map.get(&key) {
            return *v;
        }
        let v = map.len() as u32;
        map.insert(key, v);
        v
    };
    let curve = &facts.edges[edge as usize].curve;
    let s = id(map, curve.start());
    let e = id(map, curve.end());
    if reversed {
        (e, s)
    } else {
        (s, e)
    }
}

fn map_panel_curve(
    facts: &SheetFacts,
    sets: &FlatSets,
    panel: usize,
    edge: u32,
    curve: &Curve,
    reversed: bool,
) -> FlatCurve {
    let _ = facts;
    let mapped = match curve {
        Curve::Line { p0, p1 } => {
            let a = sets.map_panel(panel, *p0);
            let b = sets.map_panel(panel, *p1);
            FlatCurve::Line {
                a: [a[0], a[1]],
                b: [b[0], b[1]],
                source_edge: Some(edge),
            }
        }
        Curve::Circle {
            centre,
            axis,
            radius,
            p0,
            sweep,
            ..
        } => {
            let c0 = sets.map_panel(panel, *centre);
            let a = sets.map_panel(panel, *p0);
            let a0 = (a[1] - c0[1]).atan2(a[0] - c0[0]);
            // The sweep turns about the arc's own axis. Seen from the A skin, an
            // arc whose axis points into the sheet turns the other way round.
            let turn = if sets.panel_direction(panel, *axis)[2] >= 0.0 {
                *sweep
            } else {
                -*sweep
            };
            FlatCurve::Arc {
                centre: [c0[0], c0[1]],
                radius: *radius,
                start_angle: a0,
                end_angle: a0 + turn,
                ccw: turn >= 0.0,
                source_edge: Some(edge),
            }
        }
        Curve::Sampled { points, .. } => {
            let pts: Vec<P2> = points
                .iter()
                .map(|p| {
                    let q = sets.map_panel(panel, *p);
                    [q[0], q[1]]
                })
                .collect();
            classify_2d(&pts, edge)
        }
    };
    if reversed {
        mapped.reversed()
    } else {
        mapped
    }
}

fn map_bend_curve(
    facts: &SheetFacts,
    sets: &FlatSets,
    bend: usize,
    edge: u32,
    curve: &Curve,
    reversed: bool,
) -> FlatCurve {
    let _ = facts;
    let samples: Vec<P3> = match curve {
        Curve::Line { p0, p1 } => vec![*p0, *p1],
        Curve::Circle {
            centre,
            axis,
            radius,
            p0,
            sweep,
            ..
        } => {
            let n = 32;
            let radial = unit(project_point(*p0, *centre, *axis));
            let y = cross(*axis, radial);
            let mut pts = Vec::new();
            for i in 0..=n {
                let t = (*sweep) * i as f64 / n as f64;
                let dir = add(scale(radial, t.cos()), scale(y, t.sin()));
                pts.push(add(*centre, scale(dir, *radius)));
            }
            pts
        }
        Curve::Sampled { points, .. } => points.clone(),
    };
    let pts: Vec<P2> = samples
        .iter()
        .map(|p| {
            let q = sets.map_bend(bend, *p);
            [q[0], q[1]]
        })
        .collect();
    let mapped = classify_2d(&pts, edge);
    if reversed {
        mapped.reversed()
    } else {
        mapped
    }
}

/// Two points are a line; points on one circle are an arc; anything else is a
/// fitted spline.
fn classify_2d(points: &[P2], edge: u32) -> FlatCurve {
    if points.len() < 2 {
        return FlatCurve::Line {
            a: [0.0; 2],
            b: [0.0; 2],
            source_edge: Some(edge),
        };
    }
    let first = points[0];
    let last = points[points.len() - 1];
    let span = [last[0] - first[0], last[1] - first[1]];
    let len = (span[0] * span[0] + span[1] * span[1]).sqrt();
    // Never looser than the sampling, or a long shallow edge loses its bow.
    let tol = (1e-6 * (1.0 + len)).min(1e-5);
    let closed = points.len() > 3 && len <= tol;
    let mut max_dev: f64 = 0.0;
    if len > 0.0 {
        for p in points {
            let d = [p[0] - first[0], p[1] - first[1]];
            let cross = span[0] * d[1] - span[1] * d[0];
            max_dev = max_dev.max((cross / len).abs());
        }
    } else {
        max_dev = points
            .iter()
            .map(|p| ((p[0] - first[0]).powi(2) + (p[1] - first[1]).powi(2)).sqrt())
            .fold(0.0, f64::max);
    }
    if !closed && max_dev <= tol {
        return FlatCurve::Line {
            a: first,
            b: last,
            source_edge: Some(edge),
        };
    }
    if let Some((centre, radius)) = fit_circle(points) {
        let residual = points
            .iter()
            .map(|p| {
                (((p[0] - centre[0]).powi(2) + (p[1] - centre[1]).powi(2)).sqrt() - radius).abs()
            })
            .fold(0.0, f64::max);
        if residual <= tol {
            let a0 = (first[1] - centre[1]).atan2(first[0] - centre[0]);
            let a1 = (last[1] - centre[1]).atan2(last[0] - centre[0]);
            let signed = signed_area(points);
            let ccw = if signed.abs() > 1e-18 {
                signed > 0.0
            } else {
                true
            };
            if closed {
                let end = if ccw {
                    a0 + std::f64::consts::TAU
                } else {
                    a0 - std::f64::consts::TAU
                };
                return FlatCurve::Arc {
                    centre,
                    radius,
                    start_angle: a0,
                    end_angle: end,
                    ccw,
                    source_edge: Some(edge),
                };
            }
            // The point sequence decides the winding, not the endpoints, which
            // cannot tell an arc from the rest of its circle.
            let turn = if ccw { a1 - a0 } else { a0 - a1 }.rem_euclid(std::f64::consts::TAU);
            return FlatCurve::Arc {
                centre,
                radius,
                start_angle: a0,
                end_angle: if ccw { a0 + turn } else { a0 - turn },
                ccw,
                source_edge: Some(edge),
            };
        }
    }
    match super::spline::fit_chain(points) {
        Some((poles, knots)) => FlatCurve::Spline {
            poles,
            knots,
            source_edge: Some(edge),
        },
        // All the points are one, so the line has no length.
        None => FlatCurve::Line {
            a: first,
            b: last,
            source_edge: Some(edge),
        },
    }
}

fn fit_circle(points: &[P2]) -> Option<(P2, f64)> {
    let n = points.len() as f64;
    if n < 3.0 {
        return None;
    }
    let (mut sx, mut sy, mut sxx, mut syy, mut sxy, mut sxz, mut syz, mut sz) =
        (0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0);
    for p in points {
        let z = p[0] * p[0] + p[1] * p[1];
        sx += p[0];
        sy += p[1];
        sxx += p[0] * p[0];
        syy += p[1] * p[1];
        sxy += p[0] * p[1];
        sxz += p[0] * z;
        syz += p[1] * z;
        sz += z;
    }
    let m = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]];
    let mut rhs = [sxz, syz, sz];
    let mut a = m;
    for col in 0..3 {
        let mut piv = col;
        for row in (col + 1)..3 {
            if a[row][col].abs() > a[piv][col].abs() {
                piv = row;
            }
        }
        a.swap(col, piv);
        rhs.swap(col, piv);
        if a[col][col].abs() < 1e-14 {
            return None;
        }
        for row in (col + 1)..3 {
            let f = a[row][col] / a[col][col];
            let pivot_row = a[col];
            for (cell, pivot) in a[row][col..].iter_mut().zip(&pivot_row[col..]) {
                *cell -= f * pivot;
            }
            rhs[row] -= f * rhs[col];
        }
    }
    let mut sol = [0.0; 3];
    for row in (0..3).rev() {
        let mut acc = rhs[row];
        for k in (row + 1)..3 {
            acc -= a[row][k] * sol[k];
        }
        sol[row] = acc / a[row][row];
    }
    let cx = sol[0] / 2.0;
    let cy = sol[1] / 2.0;
    let r = (sol[2] + cx * cx + cy * cy).sqrt();
    if !r.is_finite() || r <= 0.0 {
        return None;
    }
    Some(([cx, cy], r))
}

/// The points that bound a curve's box: its ends and every point where an arc
/// or a spline runs level or upright.
fn extent_points(curve: &FlatCurve) -> Vec<P2> {
    match curve {
        FlatCurve::Line { a, b, .. } => vec![*a, *b],
        FlatCurve::Arc {
            centre,
            radius,
            start_angle,
            end_angle,
            ccw,
            ..
        } => {
            let turn = arc_turn(*start_angle, *end_angle, *ccw);
            let lo = start_angle.min(start_angle + turn);
            let hi = lo + turn.abs();
            let quarter = std::f64::consts::FRAC_PI_2;
            let mut out = vec![curve.start(), curve.end()];
            let mut angle = (lo / quarter).ceil() * quarter;
            while angle <= hi {
                out.push([
                    centre[0] + radius * angle.cos(),
                    centre[1] + radius * angle.sin(),
                ]);
                angle += quarter;
            }
            out
        }
        FlatCurve::Spline { poles, .. } => {
            let mut out = Vec::new();
            for piece in spline_pieces(poles) {
                out.extend([piece[0], piece[3]]);
                for t in turning_points(&piece) {
                    out.push(bezier_at(&piece, t));
                }
            }
            out
        }
    }
}

/// Where a Bezier piece runs level or upright: the roots of its derivative in
/// each direction, inside the piece.
fn turning_points(piece: &[P2; 4]) -> Vec<f64> {
    let mut out = Vec::new();
    for i in [0, 1] {
        let d = [0, 1, 2].map(|k| piece[k + 1][i] - piece[k][i]);
        // The derivative is a t^2 + 2 b t + c, up to a factor.
        let (a, b, c) = (d[0] - 2.0 * d[1] + d[2], d[1] - d[0], d[0]);
        let root = (b * b - a * c).max(0.0).sqrt();
        // This form of the solution holds for a vanishing `a` as well.
        let q = -(b + root.copysign(b));
        out.extend([q / a, c / q].into_iter().filter(|t| *t > 0.0 && *t < 1.0));
    }
    out
}

/// The polygon point list of a flat loop, sampled for area and clearance.
pub fn loop_points(lp: &[FlatCurve]) -> Vec<P2> {
    let mut out = Vec::new();
    for c in lp {
        match c {
            FlatCurve::Line { a, .. } => out.push(*a),
            FlatCurve::Arc {
                centre,
                radius,
                start_angle,
                end_angle,
                ccw,
                ..
            } => {
                let span = arc_turn(*start_angle, *end_angle, *ccw);
                let n = 16;
                for i in 0..n {
                    let t = *start_angle + span * i as f64 / n as f64;
                    out.push([centre[0] + radius * t.cos(), centre[1] + radius * t.sin()]);
                }
            }
            FlatCurve::Spline { poles, .. } => {
                // The next curve brings the end point.
                let points = spline_points(poles);
                out.extend(&points[..points.len().saturating_sub(1)]);
            }
        }
    }
    out
}

fn signed_area(points: &[P2]) -> f64 {
    let mut sum = 0.0;
    for i in 0..points.len() {
        let a = points[i];
        let b = points[(i + 1) % points.len()];
        sum += a[0] * b[1] - b[0] * a[1];
    }
    sum / 2.0
}

/// The exact area: a line contributes its chord, an arc the circular
/// segment, a spline the integral along its pieces.
pub fn loop_area(lp: &[FlatCurve]) -> f64 {
    let mut sum = 0.0;
    for c in lp {
        match c {
            FlatCurve::Line { a, b, .. } => sum += a[0] * b[1] - b[0] * a[1],
            FlatCurve::Arc {
                centre,
                radius,
                start_angle,
                end_angle,
                ccw,
                ..
            } => {
                let span = arc_turn(*start_angle, *end_angle, *ccw);
                let p0 = [
                    centre[0] + radius * start_angle.cos(),
                    centre[1] + radius * start_angle.sin(),
                ];
                let p1 = [
                    centre[0] + radius * end_angle.cos(),
                    centre[1] + radius * end_angle.sin(),
                ];
                sum += p0[0] * p1[1] - p1[0] * p0[1];
                sum += radius * radius * (span - span.sin());
            }
            FlatCurve::Spline { poles, .. } => {
                for p in spline_pieces(poles) {
                    let c = |i: usize, j: usize| p[i][0] * p[j][1] - p[j][0] * p[i][1];
                    // The integral of x dy - y dx along a cubic Bezier piece.
                    sum += (6.0 * c(0, 1)
                        + 3.0 * c(0, 2)
                        + c(0, 3)
                        + 3.0 * c(1, 2)
                        + 3.0 * c(1, 3)
                        + 6.0 * c(2, 3))
                        / 10.0;
                }
            }
        }
    }
    sum / 2.0
}

fn loop_centroid(lp: &[FlatCurve]) -> P2 {
    let pts = loop_points(lp);
    if pts.is_empty() {
        return [0.0; 2];
    }
    let area = signed_area(&pts);
    if area.abs() < 1e-15 {
        let mut s = [0.0, 0.0];
        for p in &pts {
            s[0] += p[0];
            s[1] += p[1];
        }
        return [s[0] / pts.len() as f64, s[1] / pts.len() as f64];
    }
    let mut cx = 0.0;
    let mut cy = 0.0;
    for i in 0..pts.len() {
        let a = pts[i];
        let b = pts[(i + 1) % pts.len()];
        let f = a[0] * b[1] - b[0] * a[1];
        cx += (a[0] + b[0]) * f;
        cy += (a[1] + b[1]) * f;
    }
    [cx / (6.0 * area), cy / (6.0 * area)]
}

fn hole_notes(rec: &Recognition<'_>, c: &Classified, holes: &[FlatLoop], out: &mut Vec<SheetNote>) {
    let facts = rec.facts;
    for lp in holes {
        let sources: Vec<u32> = lp.iter().filter_map(|curve| curve.source_edge()).collect();
        let mut bends: Vec<usize> = Vec::new();
        let mut panels: Vec<usize> = Vec::new();
        let mut post_form = false;
        for edge in &sources {
            let e = &facts.edges[*edge as usize];
            for af in e.faces.iter().copied().filter(|f| is_a_skin(c, *f)) {
                if let Some(pi) = c.panel_of_face.get(af as usize).copied().flatten() {
                    if !panels.contains(&pi) {
                        panels.push(pi);
                    }
                }
                if let Some(bi) = c.bend_of_face.get(af as usize).copied().flatten() {
                    if !bends.contains(&bi) {
                        bends.push(bi);
                    }
                    let axis = c.bends[bi].axis_dir;
                    for other in e.faces.iter().copied().filter(|f| *f != af) {
                        if let Surface::Cylinder { axis: wall, .. } =
                            facts.faces[other as usize].surface
                        {
                            if !rec.tol.parallel(axis, wall, 1.0)
                                && !rec.tol.parallel(axis, wall, -1.0)
                            {
                                post_form = true;
                            }
                        }
                    }
                }
            }
        }
        if !panels.is_empty() && !bends.is_empty() {
            out.push(SheetNote::with_faces(
                NoteCode::HoleStraddlesBend,
                bends.iter().map(|b| c.bends[*b].inner[0]).collect(),
            ));
        } else if !bends.is_empty() && post_form {
            out.push(SheetNote::with_faces(
                NoteCode::PostFormHole,
                bends.iter().map(|b| c.bends[*b].inner[0]).collect(),
            ));
        }
    }
}

fn bend_lines(c: &Classified, tree: &Tree) -> Vec<FlatBendLine> {
    let mut out = Vec::new();
    for bi in 0..c.bends.len() {
        let z = tree.bend_zones[bi];
        out.push(FlatBendLine {
            bend: bi as u32,
            kind: BendLineKind::ZoneStart,
            a: z[0].a,
            b: z[0].b,
        });
        out.push(FlatBendLine {
            bend: bi as u32,
            kind: BendLineKind::ZoneEnd,
            a: z[1].a,
            b: z[1].b,
        });
        let centre = tree.bend_centres[bi];
        out.push(FlatBendLine {
            bend: bi as u32,
            kind: BendLineKind::Centre,
            a: centre.a,
            b: centre.b,
        });
    }
    out
}

fn bend_table(c: &Classified, t: f64) -> Vec<BendTableRow> {
    c.bends
        .iter()
        .enumerate()
        .map(|(i, b)| {
            let k = b.k;
            let rn = b.inner_radius + k * t;
            let ba = b.angle * rn;
            let angle_deg = b.angle * 180.0 / std::f64::consts::PI;
            let (bd, ossb) = if b.angle < std::f64::consts::PI - 1e-9 {
                let setback = (b.angle / 2.0).tan() * (b.inner_radius + t);
                (Some(2.0 * setback - ba), Some(setback))
            } else {
                (None, None)
            };
            BendTableRow {
                bend: i as u32,
                angle_deg,
                inner_radius: b.inner_radius,
                direction: b.direction,
                k,
                ba,
                bend_deduction: bd,
                outer_setback: ossb,
            }
        })
        .collect()
}
