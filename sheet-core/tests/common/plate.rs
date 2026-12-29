//! A plain plate written out as facts, and through holes for it. No OCC.

use sheet_core::model::*;

fn line(p0: [f64; 3], p1: [f64; 3]) -> Curve {
    Curve::Line { p0, p1 }
}

fn plane(origin: [f64; 3], normal: [f64; 3]) -> Surface {
    Surface::Plane {
        origin,
        normal,
        xdir: [1.0, 0.0, 0.0],
    }
}

/// A 100 x 60 x 2 plate, its top skin the fixed face.
pub fn plate_facts() -> SheetFacts {
    let edge = |a, b| EdgeFacts {
        curve: line(a, b),
        faces: Vec::new(),
    };
    let mut edges = vec![
        edge([0.0, 0.0, 2.0], [100.0, 0.0, 2.0]),
        edge([100.0, 0.0, 2.0], [100.0, 60.0, 2.0]),
        edge([100.0, 60.0, 2.0], [0.0, 60.0, 2.0]),
        edge([0.0, 60.0, 2.0], [0.0, 0.0, 2.0]),
        edge([0.0, 0.0, 0.0], [100.0, 0.0, 0.0]),
        edge([100.0, 0.0, 0.0], [100.0, 60.0, 0.0]),
        edge([100.0, 60.0, 0.0], [0.0, 60.0, 0.0]),
        edge([0.0, 60.0, 0.0], [0.0, 0.0, 0.0]),
        edge([0.0, 0.0, 0.0], [0.0, 0.0, 2.0]),
        edge([100.0, 0.0, 0.0], [100.0, 0.0, 2.0]),
        edge([100.0, 60.0, 0.0], [100.0, 60.0, 2.0]),
        edge([0.0, 60.0, 0.0], [0.0, 60.0, 2.0]),
    ];
    let face_edges = [
        [0u32, 1, 2, 3],
        [4, 5, 6, 7],
        [0, 4, 8, 8],
        [1, 5, 9, 9],
        [2, 6, 10, 10],
        [3, 7, 11, 11],
    ];
    for (fi, list) in face_edges.iter().enumerate() {
        for e in list {
            if !edges[*e as usize].faces.contains(&(fi as u32)) {
                edges[*e as usize].faces.push(fi as u32);
            }
        }
    }
    let face = |surface: Surface, sign: f64, area: f64, loop_idx: &[u32]| FaceFacts {
        surface,
        outward_sign: sign,
        area,
        loops: vec![loop_idx
            .iter()
            .map(|e| LoopEdge {
                edge: *e,
                reversed: false,
            })
            .collect()],
    };
    SheetFacts {
        faces: vec![
            face(
                plane([0.0, 0.0, 2.0], [0.0, 0.0, 1.0]),
                1.0,
                6000.0,
                &[0, 1, 2, 3],
            ),
            face(
                plane([0.0, 0.0, 0.0], [0.0, 0.0, -1.0]),
                1.0,
                6000.0,
                &[4, 5, 6, 7],
            ),
            face(plane([0.0, 0.0, 0.0], [0.0, -1.0, 0.0]), 1.0, 200.0, &[]),
            face(plane([100.0, 0.0, 0.0], [1.0, 0.0, 0.0]), 1.0, 120.0, &[]),
            face(plane([100.0, 60.0, 0.0], [0.0, 1.0, 0.0]), 1.0, 200.0, &[]),
            face(plane([0.0, 60.0, 0.0], [-1.0, 0.0, 0.0]), 1.0, 120.0, &[]),
        ],
        edges,
        uuids: (0..6).map(|i| Some(format!("u_f{i}"))).collect(),
        edge_uuids: (0..12).map(|i| Some(format!("e_{i}"))).collect(),
        parent_uuid: vec![None; 6],
        shape_tol: 1e-7,
        imported: false,
        seed: SheetSeed {
            fixed_face: Some("u_f0".to_string()),
            k: 0.5,
            ..SheetSeed::default()
        },
    }
}

/// Drill a through hole: a rim on either skin and the wall between them.
pub fn with_hole(facts: &mut SheetFacts, x: f64, y: f64, r: f64) {
    let wall = facts.faces.len() as u32;
    for (skin, z) in [(0u32, 2.0), (1, 0.0)] {
        let edge = facts.edges.len() as u32;
        facts.edges.push(EdgeFacts {
            curve: Curve::Circle {
                centre: [x, y, z],
                axis: [0.0, 0.0, 1.0],
                radius: r,
                p0: [x + r, y, z],
                p1: [x + r, y, z],
                sweep: std::f64::consts::TAU,
            },
            faces: vec![skin, wall],
        });
        facts.edge_uuids.push(Some(format!("e_{edge}")));
        let face = &mut facts.faces[skin as usize];
        face.loops.push(vec![LoopEdge {
            edge,
            reversed: true,
        }]);
        face.area -= std::f64::consts::PI * r * r;
    }
    facts.faces.push(FaceFacts {
        surface: Surface::Cylinder {
            origin: [x, y, 0.0],
            axis: [0.0, 0.0, 1.0],
            radius: r,
            fitted: false,
        },
        outward_sign: -1.0,
        area: 2.0 * std::f64::consts::TAU * r,
        loops: Vec::new(),
    });
    facts.uuids.push(Some(format!("u_f{wall}")));
    facts.parent_uuid.push(None);
}
