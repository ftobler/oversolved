//! A click on a cut edge of a section or a local cut, and what a dimension on it
//! measures. A bore cut through its axis shows two edges of one face; a face
//! that ribs stand on is cut into more, some of them outermost on no side.

use std::f64::consts::{FRAC_PI_2, PI, TAU};
use std::path::Path;

use crate::annotate::{anchor_at, centre_mark_anchor_at, leader_anchor_at, AnchorAt};
use crate::annotate::{DimensionStatus, GrabSlot};
use crate::doc::features::{Anchor, AnchorRole, CutPoint, DimKind, Extreme, SectionEdgeRole};
use crate::layout::{plan_views, Placement};
use crate::projection::{
    decode, Curve2d, EdgeGeom, EdgeRow, Projection, Region, RegionCurve, RegionLoop,
};
use crate::render::PickTarget;

use super::model_space::{def, measure};
use super::{exec_ok, session};

type P = [f64; 2];

// The fixture's bore, and an x on both of its cut edges that is out of reach of
// their ends and middles.
const BORE: u32 = 7;
const LOW: f64 = 11.0;
const HIGH: f64 = 19.0;
const ALONG: f64 = -2.5;

/// The face the ribs of [`comb`] stand on, and one for all its other edges.
const FOOT: u32 = 1;
const OTHER: u32 = 0;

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

fn face_name(projection: &Projection, face: u32) -> String {
    projection
        .face_query(&projection.faces[face as usize])
        .expect("a minted query")
        .to_string()
}

fn pick(projection: &Projection, face: u32) -> PickTarget {
    PickTarget::SectionEdge {
        view: "v1".to_string(),
        face: face_name(projection, face),
        instance: None,
    }
}

fn answer(projection: &Projection, target: &PickTarget, at: P) -> AnchorAt {
    let placement = placement(projection);
    anchor_at(target, &placement, projection, placement.model_to_sheet(at))
        .expect("a drawn line takes an anchor")
}

/// The role a dimension click stores and the view point it stands on.
fn clicked(projection: &Projection, face: u32, at: P) -> (AnchorRole, Option<P>) {
    let hit = answer(projection, &pick(projection, face), at);
    (hit.anchor.role, hit.geometry.map(|geometry| geometry.point))
}

fn cut(extreme: Option<Extreme>, rank: Option<u32>, at: Option<CutPoint>) -> AnchorRole {
    AnchorRole::SectionEdge(SectionEdgeRole { extreme, rank, at })
}

fn on(projection: &Projection, face: u32, role: AnchorRole) -> Anchor {
    Anchor {
        r#ref: face_name(projection, face),
        role,
        instance: None,
    }
}

fn near(a: P, b: P) {
    assert!(
        (a[0] - b[0]).hypot(a[1] - b[1]) <= 1e-9,
        "{a:?} is not at {b:?}"
    );
}

fn line(p0: P, p1: P, face: Option<u32>) -> RegionCurve {
    RegionCurve {
        curve: Curve2d::Line { p0, p1 },
        face,
    }
}

/// The fixture with its cut material replaced by these loops.
fn cut_into(loops: Vec<Vec<RegionCurve>>) -> Projection {
    let mut projection = fixture();
    projection.regions = loops
        .into_iter()
        .map(|curves| Region {
            body: 0,
            loops: vec![RegionLoop {
                outer: true,
                curves,
            }],
        })
        .collect();
    projection
}

/// A closed outline through the points; the edges at y 0 are cut from `FOOT`.
fn outline(points: &[P]) -> Vec<RegionCurve> {
    (0..points.len())
        .map(|index| {
            let (a, b) = (points[index], points[(index + 1) % points.len()]);
            let foot = a[1] == 0.0 && b[1] == 0.0;
            line(a, b, Some(if foot { FOOT } else { OTHER }))
        })
        .collect()
}

/// A 60 x 30 box cut across its three pockets, 25 deep from below: two walls
/// and two ribs stand on one face.
fn comb(ribs: [[f64; 2]; 2]) -> Vec<P> {
    let [left, right] = ribs;
    let mut points = vec![[60.0, 30.0], [0.0, 30.0], [0.0, 0.0]];
    for [from, to] in [[8.0, left[0]], [left[1], right[0]], [right[1], 52.0]] {
        points.extend([[from, 0.0], [from, 25.0], [to, 25.0], [to, 0.0]]);
    }
    points.push([60.0, 0.0]);
    points
}

const RIBS: [[f64; 2]; 2] = [[16.0, 24.0], [36.0, 44.0]];

fn expect_both_walls(projection: &Projection) {
    for (y, extreme) in [(LOW, Extreme::YMin), (HIGH, Extreme::YMax)] {
        // Off the edge a little, on the side of the other one.
        let toward = if y == LOW { 0.4 } else { -0.4 };
        let (role, point) = clicked(projection, BORE, [ALONG, y + toward]);
        assert_eq!(role, cut(Some(extreme), None, None));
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
    let (role, point) = clicked(&projection, BORE, [ALONG, LOW]);
    assert_eq!(role, cut(None, None, None));
    assert!(point.is_some());
}

#[test]
fn a_role_from_before_the_rank_reads_and_writes_as_it_was() {
    for text in [
        r#"{"section_edge":{}}"#,
        r#"{"section_edge":{"extreme":"y_max"}}"#,
    ] {
        let role: AnchorRole = serde_json::from_str(text).expect("an old role");
        assert_eq!(serde_json::to_string(&role).expect("JSON"), text);
    }
    let projection = fixture();
    let width = def(
        DimKind::Aligned,
        on(&projection, BORE, cut(Some(Extreme::YMin), None, None)),
        Some(on(&projection, BORE, cut(Some(Extreme::YMax), None, None))),
    );
    let out = measure(&projection, &placement(&projection), &width);
    assert_eq!(out.status, DimensionStatus::Ok, "{:?}", out.message);
    assert!((out.value.expect("a value") - (HIGH - LOW)).abs() <= 1e-9);
}

// ─── lines and rounds ───

#[test]
fn a_straight_cut_edge_answers_its_two_ends() {
    let projection = fixture();
    let placement = placement(&projection);
    let hit = answer(&projection, &pick(&projection, BORE), [ALONG, LOW]);
    let [start, end] = hit.span.expect("a line has two ends");
    near(start, placement.model_to_sheet([-10.0, LOW]));
    near(end, placement.model_to_sheet([0.0, LOW]));
    assert!(!hit.trimmed);
}

/// Half a disc: a straight edge and the round of a cut boss or fillet.
fn half_disc(sweep: f64) -> Projection {
    let mut curves = vec![RegionCurve {
        curve: Curve2d::Arc {
            center: [10.0, 10.0],
            radius: 6.0,
            angle_start: 0.0,
            angle_end: sweep,
        },
        face: Some(BORE),
    }];
    if sweep < TAU {
        curves.push(line([4.0, 10.0], [16.0, 10.0], Some(OTHER)));
    }
    cut_into(vec![curves])
}

#[test]
fn a_cut_round_answers_as_a_circle_or_an_arc_with_its_centre() {
    for (sweep, shape, kind, value) in [
        (PI, "arc", DimKind::Radius, 6.0),
        (TAU, "circle", DimKind::Diameter, 12.0),
    ] {
        let projection = half_disc(sweep);
        let placement = placement(&projection);
        // On an end of the arc: a round has no ends to pick, only its size.
        let at = [16.0, 10.0];
        let hit = answer(&projection, &pick(&projection, BORE), at);
        assert_eq!(hit.anchor.role, cut(None, None, Some(CutPoint::Center)));
        let geometry = hit.geometry.expect("a place");
        assert_eq!(geometry.class.as_str(), shape);
        assert_eq!(geometry.circle.expect("a round").radius, 6.0);
        near(geometry.point, [10.0, 10.0]);
        // The anchor names a face, and a centre mark wants an edge.
        let mark = centre_mark_anchor_at(
            &pick(&projection, BORE),
            &placement,
            &projection,
            placement.model_to_sheet(at),
        );
        assert_eq!(mark, None);
        let out = measure(&projection, &placement, &def(kind, hit.anchor, None));
        assert_eq!(out.status, DimensionStatus::Ok, "{:?}", out.message);
        assert_eq!(out.value, Some(value));
    }
}

/// Two rounds of one face side by side.
fn two_rounds() -> Projection {
    let round = |x: f64| RegionCurve {
        curve: Curve2d::Arc {
            center: [x, 10.0],
            radius: 4.0,
            angle_start: 0.0,
            angle_end: TAU,
        },
        face: Some(BORE),
    };
    cut_into(vec![vec![round(5.0)], vec![round(25.0)]])
}

fn between_rounds(at: Option<CutPoint>) -> Option<f64> {
    let projection = two_rounds();
    let across = def(
        DimKind::Aligned,
        on(&projection, BORE, cut(Some(Extreme::XMin), None, at)),
        Some(on(&projection, BORE, cut(Some(Extreme::XMax), None, at))),
    );
    measure(&projection, &placement(&projection), &across).value
}

#[test]
fn a_clicked_round_stores_that_it_stands_on_its_centre() {
    let projection = two_rounds();
    for (x, side) in [(5.0, Extreme::XMin), (25.0, Extreme::XMax)] {
        let (role, point) = clicked(&projection, BORE, [x, 14.0]);
        assert_eq!(role, cut(Some(side), None, Some(CutPoint::Center)));
        near(point.expect("a place"), [x, 10.0]);
    }
    assert_eq!(between_rounds(Some(CutPoint::Center)), Some(20.0));
}

/// A stored value must not change on its own: before `at` there was only the
/// point on the side that names the round.
#[test]
fn a_round_stored_with_only_a_side_keeps_its_value() {
    assert_eq!(between_rounds(None), Some(28.0));
}

#[test]
fn a_centre_on_a_straight_cut_edge_is_unresolved() {
    let projection = fixture();
    let low = cut(Some(Extreme::YMin), None, Some(CutPoint::Center));
    let out = measure(
        &projection,
        &placement(&projection),
        &def(DimKind::Radius, on(&projection, BORE, low), None),
    );
    let message = out.message.expect("a sentence");
    assert!(message.contains("no longer round"), "{message}");
}

// ─── which piece ───

#[test]
fn every_piece_of_a_face_cut_by_ribs_can_be_clicked() {
    let projection = cut_into(vec![outline(&comb(RIBS))]);
    for (middle, side, rank) in [
        (4.0, Extreme::XMin, None),
        (20.0, Extreme::XMin, Some(1)),
        (40.0, Extreme::XMax, Some(1)),
        (56.0, Extreme::XMax, None),
    ] {
        // Between the end and the middle, where neither is within reach.
        let hit = answer(&projection, &pick(&projection, FOOT), [middle + 2.1, 0.0]);
        let whole = SectionEdgeRole {
            extreme: Some(side),
            rank,
            at: None,
        };
        let AnchorRole::SectionEdge(role) = hit.anchor.role else {
            panic!("a cut edge");
        };
        assert_eq!(SectionEdgeRole { at: None, ..role }, whole);
        let out = measure(
            &projection,
            &placement(&projection),
            &def(
                DimKind::Aligned,
                on(&projection, FOOT, AnchorRole::SectionEdge(whole)),
                None,
            ),
        );
        assert_eq!(out.status, DimensionStatus::Ok, "{:?}", out.message);
        assert!((out.value.expect("a length") - 8.0).abs() <= 1e-9);
    }
}

/// Four blocks of one face in two rows of two: no side has a piece to itself.
#[test]
fn level_pieces_are_counted_along_the_other_axis() {
    let foot = |x: f64, y: f64| {
        let mut block = outline(&[[x + 10.0, y], [x + 10.0, y + 5.0], [x, y + 5.0], [x, y]]);
        block[3].face = Some(FOOT);
        for side in &mut block[..3] {
            side.face = Some(OTHER);
        }
        block
    };
    let corners = [[0.0, 0.0], [20.0, 0.0], [0.0, 10.0], [20.0, 10.0]];
    // A hair of the kernel's rounding must not order what is level.
    let noise = [0.0, 3e-10, -2e-10, 1e-10];
    let blocks = |order: [usize; 4]| {
        cut_into(
            order
                .iter()
                .map(|index| foot(corners[*index][0], corners[*index][1] + noise[*index]))
                .collect(),
        )
    };
    let projection = blocks([0, 1, 2, 3]);
    let shuffled = blocks([3, 1, 0, 2]);
    let mut roles = Vec::new();
    for [x, y] in corners {
        let (role, point) = clicked(&projection, FOOT, [x + 2.4, y]);
        let AnchorRole::SectionEdge(role) = role else {
            panic!("a cut edge");
        };
        assert!(role.rank.is_some(), "{role:?}");
        assert!(!roles.contains(&role), "two pieces share a name: {role:?}");
        roles.push(role);
        assert!(point.is_some());
        // The order the kernel lists the pieces in means nothing.
        assert_eq!(
            clicked(&shuffled, FOOT, [x + 2.4, y]).0,
            AnchorRole::SectionEdge(role)
        );
    }
}

#[test]
fn a_rank_follows_a_growing_rib_and_is_unresolved_past_the_last_piece() {
    let second = cut(Some(Extreme::XMin), Some(1), None);
    let length = |projection: &Projection| {
        measure(
            projection,
            &placement(projection),
            &def(DimKind::Aligned, on(projection, FOOT, second.clone()), None),
        )
    };
    let thicker = cut_into(vec![outline(&comb([[14.0, 26.0], [34.0, 46.0]]))]);
    assert_eq!(length(&thicker).value, Some(12.0));
    // One piece left: the face still has a cut edge, but not this one.
    let plain = cut_into(vec![outline(&[
        [60.0, 30.0],
        [0.0, 30.0],
        [0.0, 0.0],
        [60.0, 0.0],
    ])]);
    let out = length(&plain);
    assert_eq!(out.status, DimensionStatus::Error);
    assert!(out.lost);
    let message = out.message.expect("a sentence");
    assert!(message.contains("fewer pieces"), "{message}");
}

/// The accepted limit of an order, and of `extreme` before it: it counts the
/// pieces that are there, so a new one before the named one takes its place.
#[test]
fn a_piece_added_before_a_ranked_one_hands_the_rank_to_its_neighbour() {
    let blocks = |feet: &[[f64; 2]]| {
        cut_into(
            feet.iter()
                .map(|[a, b]| outline(&[[*b, 30.0], [*a, 30.0], [*a, 0.0], [*b, 0.0]]))
                .collect(),
        )
    };
    let second = |projection: &Projection| {
        let role = cut(Some(Extreme::XMin), Some(1), None);
        let length = def(DimKind::Aligned, on(projection, FOOT, role), None);
        measure(projection, &placement(projection), &length).value
    };
    let feet = [[0.0, 8.0], [20.0, 29.0], [40.0, 50.0]];
    assert_eq!(second(&blocks(&feet)), Some(9.0));
    let mut more = feet.to_vec();
    more.push([12.0, 15.0]);
    assert_eq!(second(&blocks(&more)), Some(3.0));
    assert_eq!(second(&blocks(&feet[1..])), Some(10.0));
}

#[test]
fn a_rank_without_a_side_is_refused() {
    let mut session = session();
    exec_ok(
        &mut session,
        serde_json::json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    let mutation = serde_json::json!({
        "type": "add_dimension", "view": "@v1", "kind": "aligned",
        "a": {"ref": "q1", "role": {"section_edge": {"rank": 1}}}, "text_at": [0, 0]
    });
    let refusal = session
        .execute(&serde_json::from_value(mutation).expect("a mutation"))
        .expect_err("a rank counts from a side");
    assert!(refusal.message.contains("rank"), "{}", refusal.message);
}

// ─── ends and middles ───

#[test]
fn a_click_near_an_end_or_the_middle_of_a_cut_edge_names_that_point() {
    let projection = cut_into(vec![outline(&comb(RIBS))]);
    for (at, point, name) in [
        ([16.5, 0.3], [16.0, 0.0], CutPoint::Start),
        ([23.0, 0.0], [24.0, 0.0], CutPoint::End),
        ([20.4, 0.0], [20.0, 0.0], CutPoint::Mid),
    ] {
        let hit = answer(&projection, &pick(&projection, FOOT), at);
        assert_eq!(
            hit.anchor.role,
            cut(Some(Extreme::XMin), Some(1), Some(name))
        );
        near(hit.geometry.expect("a place").point, point);
        assert_eq!(hit.span, None, "a point has no length");
    }
    // Corner to corner, straight across the gap between the ribs.
    let across = def(
        DimKind::Aligned,
        on(
            &projection,
            FOOT,
            cut(Some(Extreme::XMin), Some(1), Some(CutPoint::End)),
        ),
        Some(on(
            &projection,
            FOOT,
            cut(Some(Extreme::XMax), Some(1), Some(CutPoint::Start)),
        )),
    );
    let out = measure(&projection, &placement(&projection), &across);
    assert_eq!(out.status, DimensionStatus::Ok, "{:?}", out.message);
    assert_eq!(out.value, Some(12.0));
}

/// The kernel may walk an edge either way, so the ends go by how it lies.
#[test]
fn an_end_keeps_its_name_when_the_edge_is_walked_the_other_way() {
    for (a, b) in [
        ([0.0, 0.0], [20.0, 0.0]),
        ([0.0, 0.0], [0.0, 20.0]),
        ([0.0, 20.0], [20.0, 0.0]),
        ([0.0, 0.0], [20.0, 20.0]),
        // The slopes 5:2, 1:2, 4:3 and 3:4.
        ([0.0, 25.0], [10.0, 0.0]),
        ([0.0, 0.0], [10.0, 25.0]),
        ([0.0, 10.0], [20.0, 0.0]),
        ([0.0, 0.0], [20.0, 10.0]),
        ([0.0, 20.0], [15.0, 0.0]),
        ([0.0, 0.0], [15.0, 20.0]),
        ([0.0, 15.0], [20.0, 0.0]),
        // A wall that leans a little keeps its lower end first.
        ([0.2, 0.0], [0.0, 20.0]),
        ([0.0, 0.0], [0.2, 20.0]),
        ([5.0, 0.0], [0.0, 13.2]),
    ] {
        for noise in [-1e-9, 0.0, 1e-9] {
            for (p0, p1) in [(a, b), (b, a)] {
                let bent = [p1[0] + noise, p1[1] - noise];
                let projection = cut_into(vec![vec![line(p0, bent, Some(FOOT))]]);
                let (role, _) = clicked(&projection, FOOT, a);
                assert_eq!(role, cut(None, None, Some(CutPoint::Start)), "{a:?} {b:?}");
                let (role, _) = clicked(&projection, FOOT, b);
                assert_eq!(role, cut(None, None, Some(CutPoint::End)), "{a:?} {b:?}");
            }
        }
    }
}

#[test]
fn a_cut_edges_length_can_be_dragged_at_both_ends() {
    let projection = fixture();
    let placement = placement(&projection);
    let low = |at| on(&projection, BORE, cut(Some(Extreme::YMin), None, at));
    let out = measure(
        &projection,
        &placement,
        &def(DimKind::Aligned, low(None), None),
    );
    let points = out.grab.expect("a drawn dimension").points;
    assert_eq!(points.len(), 2, "{points:?}");
    for (point, slot, x, keeps) in [
        (&points[0], GrabSlot::A, -10.0, CutPoint::End),
        (&points[1], GrabSlot::B, 0.0, CutPoint::Start),
    ] {
        assert_eq!(point.slot, slot);
        near(point.at, placement.model_to_sheet([x, LOW]));
        assert_eq!(point.keeps, Some(low(Some(keeps))));
    }
}

#[test]
fn a_leader_names_the_whole_cut_edge_even_near_its_end() {
    let projection = cut_into(vec![outline(&comb(RIBS))]);
    let placement = placement(&projection);
    let click = placement.model_to_sheet([16.5, 0.0]);
    let leader = leader_anchor_at(&pick(&projection, FOOT), &placement, &projection, click)
        .expect("a leader");
    assert_eq!(leader.anchor.role, cut(None, None, None));
    near(leader.tip, click);
}

// ─── the border of a local cut ───

/// A 40 x 20 block that the border of a local cut stops on its right side.
fn trimmed() -> Projection {
    cut_into(vec![vec![
        line([0.0, 0.0], [40.0, 0.0], Some(FOOT)),
        line([40.0, 0.0], [42.0, 10.0], None),
        line([42.0, 10.0], [40.0, 20.0], None),
        line([40.0, 20.0], [0.0, 20.0], Some(4)),
        line([0.0, 20.0], [0.0, 0.0], Some(OTHER)),
    ]])
}

#[test]
fn an_edge_the_border_trims_has_one_end_and_no_length() {
    let projection = trimmed();
    for (face, y) in [(FOOT, 0.0), (4, 20.0)] {
        let target = pick(&projection, face);
        // At the border and in the middle of what is left: no point of the part.
        for x in [39.5, 20.0] {
            let hit = answer(&projection, &target, [x, y]);
            assert_eq!(hit.anchor.role, cut(None, None, None));
            assert!(hit.trimmed);
            assert!(hit.span.is_some(), "it still has a direction");
        }
        let hit = answer(&projection, &target, [0.5, y]);
        assert_eq!(hit.anchor.role, cut(None, None, Some(CutPoint::Start)));
        assert!(!hit.trimmed);
        near(hit.geometry.expect("a place").point, [0.0, y]);
    }
    let placement = placement(&projection);
    let of = |at| {
        def(
            DimKind::Aligned,
            on(&projection, FOOT, cut(None, None, at)),
            None,
        )
    };
    let out = measure(&projection, &placement, &of(None));
    assert_eq!(out.status, DimensionStatus::Error, "no length");
    for at in [CutPoint::End, CutPoint::Mid] {
        let out = measure(&projection, &placement, &of(Some(at)));
        let message = out.message.expect("a sentence");
        assert!(message.contains("stops short"), "{message}");
    }
    // Between two of them there is a distance.
    let height = def(
        DimKind::Aligned,
        on(&projection, FOOT, cut(None, None, None)),
        Some(on(&projection, 4, cut(None, None, None))),
    );
    assert_eq!(measure(&projection, &placement, &height).value, Some(20.0));
}

#[test]
fn a_trimmed_arc_keeps_its_radius_and_loses_its_middle() {
    let projection = cut_into(vec![vec![
        RegionCurve {
            curve: Curve2d::Arc {
                center: [10.0, 0.0],
                radius: 8.0,
                angle_start: 0.0,
                angle_end: FRAC_PI_2,
            },
            face: Some(FOOT),
        },
        line([10.0, 8.0], [10.0, 0.0], None),
        line([10.0, 0.0], [18.0, 0.0], Some(OTHER)),
    ]]);
    // On the end the border stops: a round offers its size there too.
    let hit = answer(&projection, &pick(&projection, FOOT), [10.0, 8.0]);
    assert!(!hit.trimmed, "a radius needs no whole arc");
    let placement = placement(&projection);
    let radius = def(DimKind::Radius, hit.anchor, None);
    assert_eq!(measure(&projection, &placement, &radius).value, Some(8.0));
    for (at, there) in [
        (CutPoint::Start, false),
        (CutPoint::Mid, false),
        (CutPoint::End, true),
    ] {
        let to_corner = def(
            DimKind::Aligned,
            on(&projection, FOOT, cut(None, None, Some(at))),
            Some(on(
                &projection,
                FOOT,
                cut(None, None, Some(CutPoint::Center)),
            )),
        );
        let out = measure(&projection, &placement, &to_corner);
        assert_eq!(out.value, there.then_some(8.0), "{at:?}");
    }
}

/// One piece of border can close the loop alone, and it may meet an arc at
/// either of the arc's own ends.
#[test]
fn the_border_is_found_at_the_end_it_meets() {
    let both = cut_into(vec![vec![
        line([0.0, 0.0], [40.0, 0.0], Some(FOOT)),
        RegionCurve {
            curve: Curve2d::Arc {
                center: [20.0, 0.0],
                radius: 20.0,
                angle_start: 0.0,
                angle_end: PI,
            },
            face: None,
        },
    ]]);
    for x in [0.0, 40.0] {
        assert_eq!(clicked(&both, FOOT, [x, 0.0]).0, cut(None, None, None));
    }
    // Walked clockwise, an arc is met at its end first.
    let ellipse = RegionCurve {
        curve: Curve2d::Ellipse {
            center: [0.0, 0.0],
            a: 30.0,
            b: 20.0,
            rotation: 0.0,
            t0: 0.0,
            t1: FRAC_PI_2,
        },
        face: Some(FOOT),
    };
    let corner = cut_into(vec![vec![
        line([0.0, 0.0], [0.0, 20.0], None),
        ellipse,
        line([30.0, 0.0], [0.0, 0.0], Some(OTHER)),
    ]]);
    let (role, point) = clicked(&corner, FOOT, [30.0, 0.0]);
    assert_eq!(role, cut(None, None, Some(CutPoint::End)));
    near(point.expect("a place"), [30.0, 0.0]);
    assert_eq!(clicked(&corner, FOOT, [0.0, 20.0]).0, cut(None, None, None));
}

// ─── a line behind the cut edge ───

/// The comb with the long far edge of the face its ribs stand on, which a view
/// draws exactly over the cut edges of the ribs.
fn comb_before_an_edge() -> (Projection, PickTarget) {
    let mut projection = cut_into(vec![outline(&comb(RIBS))]);
    let query = projection.strings.len() as u32;
    projection.strings.push("far".to_string());
    projection.edges.push(EdgeRow {
        body: 0,
        query,
        geom: EdgeGeom::Line {
            start: [0.0, 0.0, -10.0],
            end: [60.0, 0.0, -10.0],
        },
    });
    let far = PickTarget::Edge {
        view: "v1".to_string(),
        minted: "far".to_string(),
        instance: None,
    };
    (projection, far)
}

#[test]
fn a_cut_edge_answers_for_the_longer_line_behind_it() {
    let (projection, far) = comb_before_an_edge();
    let rib = |at| cut(Some(Extreme::XMin), Some(1), at);
    for (x, role) in [
        (16.4, rib(Some(CutPoint::Start))),
        (22.1, rib(Some(CutPoint::End))),
        // Beyond the rib, but within reach of its corner.
        (25.0, rib(Some(CutPoint::End))),
        // Over the gap there is only the far edge.
        (27.0, AnchorRole::Whole),
        // Both have a corner here, and it is one place.
        (0.4, AnchorRole::Start),
    ] {
        let hit = answer(&projection, &far, [x, 0.0]);
        assert_eq!(hit.anchor.role, role, "at {x}");
    }
    // An edge that ends where the cut edge does keeps its own name.
    let mut same = trimmed();
    same.strings.push("far".to_string());
    same.regions[0].loops[0].curves =
        outline(&[[40.0, 0.0], [40.0, 20.0], [0.0, 20.0], [0.0, 0.0]]);
    same.edges.push(EdgeRow {
        body: 0,
        query: same.strings.len() as u32 - 1,
        geom: EdgeGeom::Line {
            start: [0.0, 0.0, -10.0],
            end: [40.0, 0.0, -10.0],
        },
    });
    let hit = answer(&same, &far, [10.0, 0.0]);
    assert_eq!(hit.anchor.role, AnchorRole::Whole);
}

/// The role a click at `x` stores where far edges lie over cut edges, all of
/// them on y 0.
fn role_over(cuts: &[[f64; 2]], far: [f64; 2], x: f64) -> (AnchorRole, P) {
    let mut projection = cut_into(
        cuts.iter()
            .map(|[a, b]| outline(&[[*b, 30.0], [*a, 30.0], [*a, 0.0], [*b, 0.0]]))
            .collect(),
    );
    projection.strings.push("far".to_string());
    projection.edges.push(EdgeRow {
        body: 0,
        query: projection.strings.len() as u32 - 1,
        geom: EdgeGeom::Line {
            start: [far[0], 0.0, -10.0],
            end: [far[1], 0.0, -10.0],
        },
    });
    let target = PickTarget::Edge {
        view: "v1".to_string(),
        minted: "far".to_string(),
        instance: None,
    };
    let hit = answer(&projection, &target, [x, 0.0]);
    (hit.anchor.role, hit.geometry.expect("a place").point)
}

#[test]
fn the_nearer_point_wins_between_a_cut_edge_and_the_line_behind_it() {
    // The two starts are 1.5 apart, both within reach of either click.
    let starts = |x| role_over(&[[1.5, 40.0]], [0.0, 60.0], x);
    assert_eq!(starts(0.0), (AnchorRole::Start, [0.0, 0.0]));
    assert_eq!(starts(0.7).0, AnchorRole::Start);
    let front = cut(None, None, Some(CutPoint::Start));
    assert_eq!(starts(0.8), (front.clone(), [1.5, 0.0]));
    assert_eq!(starts(1.5).0, front);
    // Halfway between them the one in front has it.
    assert_eq!(starts(0.75).0, front);
    // The two middles are 1 apart.
    let middles = |x| role_over(&[[0.0, 58.0]], [0.0, 60.0], x);
    assert_eq!(middles(30.0), (AnchorRole::Mid, [30.0, 0.0]));
    assert_eq!(middles(29.0).0, cut(None, None, Some(CutPoint::Mid)));
}

/// A notch in the back breaks the far edge under one long cut edge.
#[test]
fn a_corner_behind_a_whole_cut_edge_can_be_clicked() {
    let on_far = |far, x| role_over(&[[0.0, 60.0]], far, x);
    assert_eq!(on_far([0.0, 20.0], 20.0), (AnchorRole::End, [20.0, 0.0]));
    assert_eq!(on_far([20.0, 40.0], 20.0), (AnchorRole::Start, [20.0, 0.0]));
    // Away from every point the edge in front gives its length.
    assert_eq!(on_far([0.0, 20.0], 5.0).0, cut(None, None, None));
    assert_eq!(on_far([20.0, 40.0], 25.0).0, cut(None, None, None));
}

#[test]
fn a_line_behind_a_trimmed_cut_edge_keeps_its_length() {
    let mut projection = trimmed();
    projection.strings.push("far".to_string());
    projection.edges.push(EdgeRow {
        body: 0,
        query: projection.strings.len() as u32 - 1,
        geom: EdgeGeom::Line {
            start: [0.0, 0.0, -10.0],
            end: [60.0, 0.0, -10.0],
        },
    });
    let far = PickTarget::Edge {
        view: "v1".to_string(),
        minted: "far".to_string(),
        instance: None,
    };
    let hit = answer(&projection, &far, [12.0, 0.0]);
    assert_eq!(hit.anchor.role, AnchorRole::Whole);
    assert!(!hit.trimmed);
}
