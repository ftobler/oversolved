//! The smallest recognition: a plain plate is one panel, one flat outline and
//! an area equal to its face. This pins the pairing, the flat mapping and the
//! wire-independent entry before the fixtures arrive.

use sheet_core::model::*;

#[allow(dead_code)]
#[path = "common/plate.rs"]
mod plate;
use plate::plate_facts;

#[test]
fn the_flat_frame_follows_the_fixed_face_whichever_skin_it_is() {
    let frame_of = |fixed: &str| {
        let mut facts = plate_facts();
        facts.seed.fixed_face = Some(fixed.to_string());
        let (out, _) = sheet_core::recognize(&facts).expect("the plate recognizes");
        let r = out.flat.fixed_frame.rot;
        let t = out.flat.fixed_frame.trans;
        let normal = [r[6], r[7], r[8]];
        let origin = [
            -(r[0] * t[0] + r[3] * t[1] + r[6] * t[2]),
            -(r[1] * t[0] + r[4] * t[1] + r[7] * t[2]),
            -(r[2] * t[0] + r[5] * t[1] + r[8] * t[2]),
        ];
        (normal, origin)
    };
    // Face 1 is the higher index of the pair: a_side == 1. The frame must
    // follow the fixed face's own outward normal and plane, not face 0's.
    let (n1, o1) = frame_of("u_f1");
    assert!((n1[0]).abs() < 1e-9 && (n1[1]).abs() < 1e-9, "n1 {n1:?}");
    assert!((n1[2] + 1.0).abs() < 1e-9, "n1 {n1:?}");
    assert!(o1[2].abs() < 1e-9, "origin on z=0: {o1:?}");
    // The mirror case, fixed face 0 (a_side == 0), answers the same way for
    // its own skin: normal +z and origin on z=2.
    let (n0, o0) = frame_of("u_f0");
    assert!((n0[0]).abs() < 1e-9 && (n0[1]).abs() < 1e-9, "n0 {n0:?}");
    assert!((n0[2] - 1.0).abs() < 1e-9, "n0 {n0:?}");
    assert!((o0[2] - 2.0).abs() < 1e-9, "origin on z=2: {o0:?}");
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
