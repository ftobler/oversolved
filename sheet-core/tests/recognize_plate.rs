//! The smallest recognition: a plain plate is one panel, one flat outline and
//! an area equal to its face. This pins the pairing, the flat mapping and the
//! wire-independent entry before the fixtures arrive.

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

fn plate_facts() -> SheetFacts {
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

#[test]
fn a_plate_is_one_panel_and_its_face_area() {
    let facts = plate_facts();
    let (out, roles) = sheet_core::recognize(&facts).expect("the plate recognizes");
    assert_eq!(out.model.thickness, 2.0);
    assert_eq!(out.model.panels.len(), 1);
    assert_eq!(out.model.bends.len(), 0);
    assert_eq!(out.model.fixed_panel, 0);
    assert!(
        (out.flat.area - 6000.0).abs() < 1e-6,
        "area {}",
        out.flat.area
    );
    assert_eq!(out.flat.outer.len(), 4);
    assert!(out.flat.holes.is_empty());
    assert!(roles.face_roles.iter().all(|r| r.role == FaceRole::ASkin
        || r.role == FaceRole::BSkin
        || r.role == FaceRole::Side));
    assert_eq!(roles.face_roles.len(), 6);
    assert!(roles
        .edge_roles
        .iter()
        .any(|r| r.role == EdgeRole::OutlineA));
}
