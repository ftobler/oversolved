//! A click on a cut edge of a section: a bore cut through its axis shows two
//! edges of one face, and a dimension of its width needs each of them.

use std::path::Path;

use crate::annotate::anchor_at;
use crate::doc::features::{AnchorRole, Extreme};
use crate::layout::{plan_views, Placement};
use crate::projection::{decode, Projection};
use crate::render::PickTarget;

use super::{exec_ok, session};

// The fixture's bore, and the x between the ends of both of its cut edges.
const BORE: u32 = 7;
const LOW: f64 = 11.0;
const HIGH: f64 = 19.0;
const ALONG: f64 = -2.0;

fn fixture() -> Projection {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/box-hole-section.dvp");
    decode(&std::fs::read(path).expect("the fixture reads")).expect("the fixture decodes")
}

fn placement(projection: &Projection) -> Placement {
    let mut session = session();
    exec_ok(
        &mut session,
        serde_json::json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    let map = std::collections::HashMap::from([("v1".to_string(), projection)]);
    plan_views(session.doc(), &map).remove(0)
}

/// The role a dimension click stores and the view point it stands on.
fn clicked(projection: &Projection, face: usize, at: [f64; 2]) -> (AnchorRole, Option<[f64; 2]>) {
    let placement = placement(projection);
    let pick = PickTarget::SectionEdge {
        view: "v1".to_string(),
        face: projection
            .face_query(&projection.faces[face])
            .expect("a minted query")
            .to_string(),
        instance: None,
    };
    let hit = anchor_at(&pick, &placement, projection, placement.model_to_sheet(at))
        .expect("a cut edge takes an anchor");
    (hit.anchor.role, hit.geometry.map(|geometry| geometry.point))
}

fn expect_both_walls(projection: &Projection) {
    for (y, extreme) in [(LOW, Extreme::YMin), (HIGH, Extreme::YMax)] {
        // Off the edge a little, on the side of the other one.
        let toward = if y == LOW { 0.4 } else { -0.4 };
        let (role, point) = clicked(projection, BORE as usize, [ALONG, y + toward]);
        assert_eq!(
            role,
            AnchorRole::SectionEdge {
                extreme: Some(extreme)
            }
        );
        assert!((point.expect("a place")[1] - y).abs() < 1e-9);
    }
}

#[test]
fn a_click_on_one_wall_of_a_cut_bore_names_that_wall() {
    expect_both_walls(&fixture());
}

/// A cut along the bore's seam leaves its two walls as two faces of one name.
#[test]
fn the_walls_of_a_bore_cut_along_its_seam_are_two_rows_of_one_face() {
    let mut projection = fixture();
    let twin = projection.faces.len() as u32;
    projection
        .faces
        .push(projection.faces[BORE as usize].clone());
    for curve in projection.regions[1]
        .loops
        .iter_mut()
        .flat_map(|loop_| &mut loop_.curves)
    {
        if curve.face == Some(BORE) {
            curve.face = Some(twin);
        }
    }
    expect_both_walls(&projection);
}

#[test]
fn a_face_with_one_cut_edge_needs_no_side() {
    let mut projection = fixture();
    projection.regions.truncate(1);
    let (role, point) = clicked(&projection, BORE as usize, [ALONG, LOW]);
    assert_eq!(role, AnchorRole::SectionEdge { extreme: None });
    assert!(point.is_some());
}
