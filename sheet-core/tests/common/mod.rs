//! A fact generator for the property fuzz: a strip of straight panels joined by
//! cylindrical bends, built analytically from the same offset-of-a-filleted-
//! centerline idea as the TS fixture builder. No OCC is involved.
//!
//! `lines` are the tangent line lengths directly (the flat's panel lengths), so
//! the flat length is `sum(lines) + sum(BA)` by construction.

use sheet_core::model::{Curve, EdgeFacts, FaceFacts, LoopEdge, SheetFacts, SheetSeed, Surface};

#[derive(Clone, Debug)]
enum Piece {
    Line {
        a: [f64; 2],
        b: [f64; 2],
    },
    Arc {
        c: [f64; 2],
        r: f64,
        a0: f64,
        a1: f64,
        ccw: bool,
    },
}

impl Piece {
    fn start(&self) -> [f64; 2] {
        match self {
            Piece::Line { a, .. } => *a,
            Piece::Arc { c, r, a0, .. } => [c[0] + r * a0.cos(), c[1] + r * a0.sin()],
        }
    }

    fn end(&self) -> [f64; 2] {
        match self {
            Piece::Line { b, .. } => *b,
            Piece::Arc { c, r, a1, .. } => [c[0] + r * a1.cos(), c[1] + r * a1.sin()],
        }
    }
}

fn left(d: [f64; 2]) -> [f64; 2] {
    [-d[1], d[0]]
}

fn unit(v: [f64; 2]) -> [f64; 2] {
    let l = (v[0] * v[0] + v[1] * v[1]).sqrt();
    [v[0] / l, v[1] / l]
}

fn rotate(v: [f64; 2], a: f64) -> [f64; 2] {
    [
        v[0] * a.cos() - v[1] * a.sin(),
        v[0] * a.sin() + v[1] * a.cos(),
    ]
}

fn tangent_path(lines: &[f64], turns: &[f64], rc: f64) -> Vec<Piece> {
    let mut pieces = Vec::new();
    let mut cursor = [0.0, 0.0];
    let mut dir = [1.0, 0.0];
    for i in 0..lines.len() {
        let end = [cursor[0] + dir[0] * lines[i], cursor[1] + dir[1] * lines[i]];
        pieces.push(Piece::Line { a: cursor, b: end });
        cursor = end;
        if i < turns.len() {
            let turn = turns[i];
            let sign = turn.signum();
            let center = [
                end[0] + left(dir)[0] * sign * rc,
                end[1] + left(dir)[1] * sign * rc,
            ];
            let a0 = (end[1] - center[1]).atan2(end[0] - center[0]);
            let finish = [
                center[0] + rc * (a0 + turn).cos(),
                center[1] + rc * (a0 + turn).sin(),
            ];
            pieces.push(Piece::Arc {
                c: center,
                r: rc,
                a0,
                a1: a0 + turn,
                ccw: turn > 0.0,
            });
            cursor = finish;
            dir = rotate(dir, turn);
        }
    }
    pieces
}

fn offset_piece(p: &Piece, d: f64) -> Piece {
    match p {
        Piece::Line { a, b } => {
            let dir = unit([b[0] - a[0], b[1] - a[1]]);
            let n = [left(dir)[0] * d, left(dir)[1] * d];
            Piece::Line {
                a: [a[0] + n[0], a[1] + n[1]],
                b: [b[0] + n[0], b[1] + n[1]],
            }
        }
        Piece::Arc { c, r, a0, a1, ccw } => {
            let radius = if *ccw { r - d } else { r + d };
            Piece::Arc {
                c: *c,
                r: radius,
                a0: *a0,
                a1: *a1,
                ccw: *ccw,
            }
        }
    }
}

fn p3(p: [f64; 2], z: f64) -> [f64; 3] {
    [p[0], p[1], z]
}

fn plane(origin: [f64; 2], normal: [f64; 2]) -> Surface {
    Surface::Plane {
        origin: p3(origin, 0.0),
        normal: [normal[0], normal[1], 0.0],
        xdir: [normal[1], -normal[0], 0.0],
    }
}

fn cylinder(origin: [f64; 2], radius: f64) -> Surface {
    Surface::Cylinder {
        origin: p3(origin, 0.0),
        axis: [0.0, 0.0, 1.0],
        radius,
        fitted: false,
    }
}

/// One generated strip and the metadata the checks need.
pub struct Generated {
    pub facts: SheetFacts,
    pub lines: Vec<f64>,
    pub turns: Vec<f64>,
    /// Per bend: the near and far cross edge index on the A skin.
    pub near_edge: Vec<u32>,
    pub far_edge: Vec<u32>,
    /// Per bend: the near and far panel index.
    pub near_panel: Vec<usize>,
    pub far_panel: Vec<usize>,
    pub volume: f64,
    pub r: f64,
    pub t: f64,
    pub width: f64,
}

fn curve_of(p: &Piece, z: f64) -> Curve {
    match p {
        Piece::Line { a, b } => Curve::Line {
            p0: p3(*a, z),
            p1: p3(*b, z),
        },
        Piece::Arc { c, r, a0, a1, .. } => {
            let p0 = [c[0] + r * a0.cos(), c[1] + r * a0.sin()];
            let p1 = [c[0] + r * a1.cos(), c[1] + r * a1.sin()];
            Curve::Circle {
                centre: p3(*c, z),
                axis: [0.0, 0.0, 1.0],
                radius: *r,
                p0: p3(p0, z),
                p1: p3(p1, z),
                sweep: a1 - a0,
            }
        }
    }
}

/// Generate one strip. `lines` are the tangent line lengths; `turns` are signed
/// deflections between them (their count is lines - 1).
pub fn generate(lines: &[f64], turns: &[f64], r: f64, t: f64, width: f64, k: f64) -> Generated {
    assert_eq!(lines.len(), turns.len() + 1);
    let rc = r + t / 2.0;
    let center = tangent_path(lines, turns, rc);
    let left_skin: Vec<Piece> = center.iter().map(|p| offset_piece(p, t / 2.0)).collect();
    let right_skin: Vec<Piece> = center.iter().map(|p| offset_piece(p, -t / 2.0)).collect();
    let n = center.len();

    let line_pos: Vec<usize> = (0..n)
        .filter(|i| matches!(center[*i], Piece::Line { .. }))
        .collect();
    let arc_pos: Vec<usize> = (0..n)
        .filter(|i| matches!(center[*i], Piece::Arc { .. }))
        .collect();
    let line_of_arc: Vec<usize> = arc_pos
        .iter()
        .map(|i| line_pos.iter().filter(|l| **l < *i).count() - 1)
        .collect();

    let mut faces: Vec<FaceFacts> = Vec::new();
    let mut edges: Vec<EdgeFacts> = Vec::new();
    let mut a_face = vec![0usize; n];
    let mut b_face = vec![0usize; n];

    for (li, pi) in line_pos.iter().enumerate() {
        let p = &left_skin[*pi];
        let q = &right_skin[*pi];
        let nrm = unit(left(unit([
            p.end()[0] - p.start()[0],
            p.end()[1] - p.start()[1],
        ])));
        a_face[*pi] = faces.len();
        faces.push(FaceFacts {
            surface: plane(p.start(), nrm),
            outward_sign: 1.0,
            area: lines[li] * width,
            loops: vec![],
        });
        b_face[*pi] = faces.len();
        faces.push(FaceFacts {
            surface: plane(q.start(), [-nrm[0], -nrm[1]]),
            outward_sign: 1.0,
            area: lines[li] * width,
            loops: vec![],
        });
        let _ = li;
    }
    for (ai, pi) in arc_pos.iter().enumerate() {
        let pa = &left_skin[*pi];
        let pb = &right_skin[*pi];
        let (ca, ra, ccw) = match pa {
            Piece::Arc { c, r, ccw, .. } => (*c, *r, *ccw),
            _ => unreachable!(),
        };
        let (cb, rb) = match pb {
            Piece::Arc { c, r, .. } => (*c, *r),
            _ => unreachable!(),
        };
        a_face[*pi] = faces.len();
        faces.push(FaceFacts {
            surface: cylinder(ca, ra),
            outward_sign: if ccw { -1.0 } else { 1.0 },
            area: turns[ai].abs() * ra * width,
            loops: vec![],
        });
        b_face[*pi] = faces.len();
        faces.push(FaceFacts {
            surface: cylinder(cb, rb),
            outward_sign: if ccw { 1.0 } else { -1.0 },
            area: turns[ai].abs() * rb * width,
            loops: vec![],
        });
        let _ = ai;
    }
    let cap_start = faces.len();
    let d0 = unit([
        left_skin[0].end()[0] - left_skin[0].start()[0],
        left_skin[0].end()[1] - left_skin[0].start()[1],
    ]);
    faces.push(FaceFacts {
        surface: plane(left_skin[0].start(), [-d0[0], -d0[1]]),
        outward_sign: 1.0,
        area: 1.0,
        loops: vec![],
    });
    let cap_end = faces.len();
    let dn = unit([
        left_skin[n - 1].end()[0] - left_skin[n - 1].start()[0],
        left_skin[n - 1].end()[1] - left_skin[n - 1].start()[1],
    ]);
    faces.push(FaceFacts {
        surface: plane(left_skin[n - 1].end(), dn),
        outward_sign: 1.0,
        area: 1.0,
        loops: vec![],
    });
    let width0 = faces.len();
    faces.push(FaceFacts {
        surface: Surface::Plane {
            origin: [0.0, 0.0, 0.0],
            normal: [0.0, 0.0, -1.0],
            xdir: [1.0, 0.0, 0.0],
        },
        outward_sign: 1.0,
        area: 1.0,
        loops: vec![],
    });
    let width_w = faces.len();
    faces.push(FaceFacts {
        surface: Surface::Plane {
            origin: [0.0, 0.0, width],
            normal: [0.0, 0.0, 1.0],
            xdir: [1.0, 0.0, 0.0],
        },
        outward_sign: 1.0,
        area: 1.0,
        loops: vec![],
    });

    let make_skin = |skin: &[Piece],
                     face_of: &[usize],
                     cap_s: usize,
                     cap_e: usize,
                     edges: &mut Vec<EdgeFacts>,
                     faces: &mut Vec<FaceFacts>|
     -> Vec<u32> {
        let mut cross: Vec<u32> = Vec::new();
        for i in 0..=n {
            let p = if i < n {
                skin[i].start()
            } else {
                skin[n - 1].end()
            };
            let mut fs: Vec<u32> = Vec::new();
            if i > 0 {
                fs.push(face_of[i - 1] as u32);
            }
            if i < n {
                fs.push(face_of[i] as u32);
            }
            if i == 0 {
                fs.push(cap_s as u32);
            }
            if i == n {
                fs.push(cap_e as u32);
            }
            edges.push(EdgeFacts {
                curve: Curve::Line {
                    p0: p3(p, 0.0),
                    p1: p3(p, width),
                },
                faces: fs,
            });
            cross.push((edges.len() - 1) as u32);
        }
        for i in 0..n {
            let z0 = edges.len() as u32;
            edges.push(EdgeFacts {
                curve: curve_of(&skin[i], 0.0),
                faces: vec![face_of[i] as u32, width0 as u32],
            });
            let zw = edges.len() as u32;
            edges.push(EdgeFacts {
                curve: curve_of(&skin[i], width),
                faces: vec![face_of[i] as u32, width_w as u32],
            });
            faces[face_of[i]].loops = vec![vec![
                LoopEdge {
                    edge: cross[i],
                    reversed: false,
                },
                LoopEdge {
                    edge: zw,
                    reversed: false,
                },
                LoopEdge {
                    edge: cross[i + 1],
                    reversed: true,
                },
                LoopEdge {
                    edge: z0,
                    reversed: true,
                },
            ]];
        }
        cross
    };

    let a_cross = make_skin(
        &left_skin, &a_face, cap_start, cap_end, &mut edges, &mut faces,
    );
    let b_cross = make_skin(
        &right_skin,
        &b_face,
        cap_start,
        cap_end,
        &mut edges,
        &mut faces,
    );
    let _ = b_cross;

    let sa = p3(left_skin[0].start(), 0.0);
    let sb = p3(right_skin[0].start(), 0.0);
    let ea = p3(left_skin[n - 1].end(), 0.0);
    let eb = p3(right_skin[n - 1].end(), 0.0);
    edges.push(EdgeFacts {
        curve: Curve::Line { p0: sa, p1: sb },
        faces: vec![cap_start as u32, width0 as u32],
    });
    edges.push(EdgeFacts {
        curve: Curve::Line {
            p0: [sa[0], sa[1], width],
            p1: [sb[0], sb[1], width],
        },
        faces: vec![cap_start as u32, width_w as u32],
    });
    edges.push(EdgeFacts {
        curve: Curve::Line { p0: ea, p1: eb },
        faces: vec![cap_end as u32, width0 as u32],
    });
    edges.push(EdgeFacts {
        curve: Curve::Line {
            p0: [ea[0], ea[1], width],
            p1: [eb[0], eb[1], width],
        },
        faces: vec![cap_end as u32, width_w as u32],
    });

    let mut near_edge = Vec::new();
    let mut far_edge = Vec::new();
    let mut near_panel = Vec::new();
    let mut far_panel = Vec::new();
    for (ai, pi) in arc_pos.iter().enumerate() {
        near_edge.push(a_cross[*pi]);
        far_edge.push(a_cross[*pi + 1]);
        near_panel.push(line_of_arc[ai]);
        far_panel.push(line_of_arc[ai] + 1);
    }

    let profile_area =
        lines.iter().sum::<f64>() * t + turns.iter().map(|a| a.abs() * rc * t).sum::<f64>();
    let volume = profile_area * width;

    let uuids = (0..faces.len())
        .map(|i| Some(format!("u_gen_{i}")))
        .collect::<Vec<_>>();
    let edge_uuids = (0..edges.len())
        .map(|i| Some(format!("e_gen_{i}")))
        .collect::<Vec<_>>();
    let facts = SheetFacts {
        faces,
        edges,
        uuids,
        edge_uuids,
        parent_uuid: vec![None; 0],
        shape_tol: 1e-7,
        imported: false,
        seed: SheetSeed {
            fixed_face: Some("u_gen_0".to_string()),
            k,
            ..SheetSeed::default()
        },
    };
    let facts = SheetFacts {
        parent_uuid: vec![None; facts.faces.len()],
        ..facts
    };
    Generated {
        facts,
        lines: lines.to_vec(),
        turns: turns.to_vec(),
        near_edge,
        far_edge,
        near_panel,
        far_panel,
        volume,
        r,
        t,
        width,
    }
}
