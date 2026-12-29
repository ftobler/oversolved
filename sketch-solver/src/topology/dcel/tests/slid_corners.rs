//! Two curve ends declared ON each other's curve where the curves touch
//! (reports 20261228_2301_mangled_sketch_area and 20261228_2302_no_sketch_area).
//! At a tangent both rows hold to the verdict width while the ends sit
//! thousandths apart, so the pair has to read as one corner.

use super::helpers::line;
use crate::topology::dcel::{
    detect_topology, Contact, ContactKind, ContactRef, InputEntity, TopologyOut,
};
use crate::topology::oracle::{check_topology_with_contacts, loop_area_centroid};
use crate::topology::profile_loops::Vec2;
use crate::topology::TOL_TOPOLOGY_MERGE as MERGE;

type Sketch = Vec<(String, InputEntity)>;

fn whole(entity: &str) -> ContactRef {
    ContactRef {
        entity: entity.into(),
        point: None,
    }
}

fn end(entity: &str, point: &str) -> ContactRef {
    ContactRef {
        entity: entity.into(),
        point: Some(point.into()),
    }
}

fn contact(id: &str, kind: ContactKind, a: ContactRef, b: ContactRef) -> Contact {
    Contact {
        id: id.into(),
        kind,
        a,
        b,
    }
}

fn arc(c: Vec2, r: f64, a0: f64, a1: f64) -> InputEntity {
    let at = |deg: f64| {
        let a = crate::radians(deg);
        [c[0] + r * a.cos(), c[1] + r * a.sin()]
    };
    InputEntity {
        center: Some(c),
        radius: Some(r),
        start: Some(at(a0)),
        end: Some(at(a1)),
        angle_start: Some(a0),
        angle_end: Some(a1),
        ..Default::default()
    }
}

/// What meets the r10 tip arc at its start, tangent there.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Partner {
    Line,
    /// An arc bending the other way, so the two touch from outside.
    Outside,
    /// A larger arc bending the same way, touching from inside.
    Inside,
}

const R: f64 = 10.0;

/// A closed outline of three sides whose corner at the tip arc's start is
/// declared by two ON rows. `slide` moves the partner's end along its own
/// curve: positive runs past the corner, negative stops short of it.
fn outline(partner: Partner, slide: f64) -> (Sketch, Vec<Contact>) {
    let (a0, a1) = (30.0_f64, 150.0_f64);
    let tip = arc([0.0, 0.0], R, a0, a1);
    let corner = tip.start.unwrap();
    let (nx, ny) = (corner[0] / R, corner[1] / R);
    let far = tip.end.unwrap();
    let (side, own_end, side_far) = match partner {
        Partner::Line => {
            let along = |s: f64| [corner[0] - s * ny, corner[1] + s * nx];
            (line(along(slide), along(-20.0)), "start", along(-20.0))
        }
        Partner::Outside => {
            let r = 6.0;
            let c = [corner[0] + r * nx, corner[1] + r * ny];
            let e = arc(c, r, a0 + 180.0 - (slide / r).to_degrees(), a0 + 205.0);
            (e.clone(), "start", e.end.unwrap())
        }
        Partner::Inside => {
            let r = 20.0;
            let c = [corner[0] - r * nx, corner[1] - r * ny];
            let e = arc(c, r, a0 - 40.0, a0 + (slide / r).to_degrees());
            (e.clone(), "end", e.start.unwrap())
        }
    };
    let geometry = vec![
        ("tip".into(), tip),
        ("side".into(), side),
        ("base".into(), line(side_far, far)),
    ];
    let side_far_end = if own_end == "start" { "end" } else { "start" };
    let contacts = vec![
        contact(
            "j1",
            ContactKind::Join,
            end("side", side_far_end),
            end("base", "start"),
        ),
        contact(
            "j2",
            ContactKind::Join,
            end("base", "end"),
            end("tip", "end"),
        ),
        contact("on1", ContactKind::On, end("side", own_end), whole("tip")),
        contact("on2", ContactKind::On, end("tip", "start"), whole("side")),
    ];
    (geometry, contacts)
}

fn tangent() -> Contact {
    contact(
        "t",
        ContactKind::Tangent { join: false },
        whole("side"),
        whole("tip"),
    )
}

/// Mirrored at the y axis, turned, scaled: the rules must not see any of it.
/// Mirroring turns an arc round, so its ends trade names in the contacts.
fn placed(
    (geometry, contacts): (Sketch, Vec<Contact>),
    mirror: bool,
    turn: f64,
    scale: f64,
) -> (Sketch, Vec<Contact>) {
    let at = |p: Vec2| {
        let x = if mirror { -p[0] } else { p[0] };
        let (c, s) = (
            crate::radians(turn).cos() * scale,
            crate::radians(turn).sin() * scale,
        );
        [x * c - p[1] * s, x * s + p[1] * c]
    };
    let is_arc = |id: &str| {
        geometry
            .iter()
            .any(|(eid, e)| eid == id && e.radius.is_some())
    };
    let contacts = contacts
        .into_iter()
        .map(|mut c| {
            for r in [&mut c.a, &mut c.b] {
                if mirror && is_arc(&r.entity) {
                    r.point = r
                        .point
                        .as_deref()
                        .map(|p| if p == "start" { "end" } else { "start" }.into());
                }
            }
            c
        })
        .collect();
    let geometry = geometry
        .iter()
        .map(|(id, e)| {
            let e = match (e.center, e.radius) {
                (Some(c), Some(r)) => {
                    let (a0, a1) = (e.angle_start.unwrap(), e.angle_end.unwrap());
                    let (a0, a1) = if mirror {
                        (180.0 - a1, 180.0 - a0)
                    } else {
                        (a0, a1)
                    };
                    arc(at(c), r * scale, a0 + turn, a1 + turn)
                }
                _ => line(at(e.start.unwrap()), at(e.end.unwrap())),
            };
            (id.clone(), e)
        })
        .collect();
    (geometry, contacts)
}

fn swap_ends_of_lines(
    (mut geometry, mut contacts): (Sketch, Vec<Contact>),
) -> (Sketch, Vec<Contact>) {
    let mut lines = Vec::new();
    for (id, e) in &mut geometry {
        if e.radius.is_none() {
            std::mem::swap(&mut e.start, &mut e.end);
            lines.push(id.clone());
        }
    }
    for c in &mut contacts {
        for r in [&mut c.a, &mut c.b] {
            if lines.contains(&r.entity) {
                r.point = r
                    .point
                    .as_deref()
                    .map(|p| if p == "start" { "end" } else { "start" }.into());
            }
        }
    }
    (geometry, contacts)
}

fn area(t: &TopologyOut) -> f64 {
    loop_area_centroid(&t.surfaces[0].boundary).0
}

fn assert_one_outline(label: &str, geometry: &Sketch, contacts: &[Contact], want: f64) {
    let t = detect_topology(geometry, contacts);
    assert_eq!(t.surfaces.len(), 1, "{label}: areas");
    assert_eq!(t.surfaces[0].boundary.len(), 3, "{label}: sides");
    assert!(
        (area(&t) - want).abs() < 1e-5 * want,
        "{label}: area {} for {want}",
        area(&t)
    );
    assert!(
        t.unmet_contacts.is_empty(),
        "{label}: {:?}",
        t.unmet_contacts
    );
    let judged = check_topology_with_contacts(geometry, contacts, &t);
    assert!(judged.is_empty(), "{label}: {judged:?}");
}

/// The sides of the area must meet in space too, not only by vertex name: the
/// profile handoff can not move an arc's end.
fn widest_joint(t: &TopologyOut) -> f64 {
    let sides = &t.surfaces[0].boundary;
    let ends: Vec<(Vec2, Vec2)> = sides
        .iter()
        .map(|b| {
            let whole = crate::topology::oracle::edge_polyline(&b.geom, 1e-3).pts;
            (whole[0], *whole.last().unwrap())
        })
        .collect();
    (0..ends.len())
        .map(|i| {
            let (a, b) = (ends[i].1, ends[(i + 1) % ends.len()].0);
            (a[0] - b[0]).hypot(a[1] - b[1])
        })
        .fold(0.0, f64::max)
}

const PARTNERS: [Partner; 3] = [Partner::Line, Partner::Outside, Partner::Inside];

#[test]
fn ends_on_each_others_curve_are_one_corner_wherever_they_slid() {
    for partner in PARTNERS {
        let want = area(&detect_topology(&outline(partner, 0.0).0, &[]));
        for gap in [1e-4, 1e-3, 2.6e-3, 5e-3] {
            for slide in [gap, -gap] {
                for with_tangent in [true, false] {
                    let (geometry, mut contacts) = outline(partner, slide);
                    if with_tangent {
                        contacts.push(tangent());
                    }
                    let label = format!("{partner:?} slid {slide} tangent {with_tangent}");
                    assert_one_outline(&label, &geometry, &contacts, want);
                    let joint = widest_joint(&detect_topology(&geometry, &contacts));
                    assert!(joint < MERGE, "{label}: the sides miss by {joint}");
                }
            }
        }
    }
}

#[test]
fn a_slid_corner_does_not_depend_on_how_it_is_drawn() {
    for partner in PARTNERS {
        let want = area(&detect_topology(&outline(partner, 0.0).0, &[]));
        for slide in [2.6e-3, -2.6e-3] {
            for mirror in [false, true] {
                for turn in [0.0, 37.0, 90.0, 150.0, 211.0] {
                    for scale in [0.01, 1.0, 100.0] {
                        let (geometry, contacts) =
                            placed(outline(partner, slide), mirror, turn, scale);
                        let label = format!("{partner:?} {slide} {mirror} {turn} x{scale}");
                        let want = want * scale * scale;
                        assert_one_outline(&label, &geometry, &contacts, want);
                        let (geometry, contacts) = swap_ends_of_lines((geometry, contacts));
                        assert_one_outline(&format!("{label} swapped"), &geometry, &contacts, want);
                    }
                }
            }
        }
    }
}

#[test]
fn the_order_of_the_sides_does_not_matter() {
    let (geometry, contacts) = outline(Partner::Outside, 2.6e-3);
    let want = area(&detect_topology(&outline(Partner::Outside, 0.0).0, &[]));
    for shift in 0..3 {
        let mut turned = geometry.clone();
        turned.rotate_left(shift);
        assert_one_outline("rotated", &turned, &contacts, want);
        turned.reverse();
        assert_one_outline("reversed", &turned, &contacts, want);
    }
}

#[test]
fn a_third_end_joined_to_the_corner_adds_no_sliver() {
    // A spoke from the corner into the area: joined to the side's end, which is
    // the one of the two that slid.
    let (mut geometry, mut contacts) = outline(Partner::Line, 2.6e-3);
    let from = geometry[1].1.start.unwrap();
    geometry.push(("spoke".into(), line(from, [0.0, 0.0])));
    contacts.push(contact(
        "j3",
        ContactKind::Join,
        end("spoke", "start"),
        end("side", "start"),
    ));
    let t = detect_topology(&geometry, &contacts);
    assert_eq!(t.surfaces.len(), 1);
    assert_eq!(t.surfaces[0].boundary.len(), 3, "the spoke bounds nothing");
}

// ─── What must stay two contacts ───

#[test]
fn two_overlapping_lines_are_not_one_corner() {
    let overlap = 5e-3;
    let geometry = vec![
        ("a".into(), line([0.0, 0.0], [10.0 + overlap, 0.0])),
        ("b".into(), line([10.0, 0.0], [20.0, 0.0])),
        ("c".into(), line([20.0, 0.0], [10.0, 15.0])),
        ("d".into(), line([10.0, 15.0], [0.0, 0.0])),
    ];
    let contacts = vec![
        contact("on1", ContactKind::On, end("a", "end"), whole("b")),
        contact("on2", ContactKind::On, end("b", "start"), whole("a")),
    ];
    let t = detect_topology(&geometry, &contacts);
    assert_eq!(t.surfaces.len(), 1);
    assert_eq!(
        t.surfaces[0].boundary.len(),
        5,
        "the overlap stays a piece of its own"
    );
}

#[test]
fn two_arcs_of_one_circle_are_not_one_corner() {
    let geometry = vec![
        ("a".into(), arc([0.0, 0.0], R, 0.0, 90.0)),
        // The same circle up to the solver's own noise.
        ("b".into(), arc([0.0, 0.0], R * (1.0 + 1e-12), 89.97, 180.0)),
        ("c".into(), line([-R, 0.0], [R, 0.0])),
    ];
    let contacts = vec![
        contact("on1", ContactKind::On, end("a", "end"), whole("b")),
        contact("on2", ContactKind::On, end("b", "start"), whole("a")),
    ];
    let t = detect_topology(&geometry, &contacts);
    let ends = (geometry[0].1.end.unwrap(), geometry[1].1.start.unwrap());
    assert!(own_ends_apart(&t, ends.0, ends.1) > MERGE);
}

#[test]
fn ends_that_cross_at_an_angle_are_not_one_corner() {
    // Both ends run a hair past the crossing, within the width of each other's
    // curve, but the curves part at 30 degrees: nothing slid here.
    let r = 500.0;
    let rim = arc([0.0, 0.0], r, -(1.5e-4_f64 / r).to_degrees(), 90.0);
    let past = crate::radians(120.0);
    let own = [r - 1.5e-4 * past.cos(), -1.5e-4 * past.sin()];
    let far = [r + 400.0 * past.cos(), 400.0 * past.sin()];
    let geometry = vec![("rim".into(), rim), ("side".into(), line(own, far))];
    let contacts = vec![
        contact("on1", ContactKind::On, end("side", "start"), whole("rim")),
        contact("on2", ContactKind::On, end("rim", "start"), whole("side")),
    ];
    let t = detect_topology(&geometry, &contacts);
    let gap = own_ends_apart(&t, geometry[0].1.start.unwrap(), own);
    assert!(gap > MERGE, "the ends were welded");
}

/// The distance between the vertices two ends were registered at.
fn own_ends_apart(t: &TopologyOut, a: Vec2, b: Vec2) -> f64 {
    let at = |p: Vec2| {
        let far = |v: &Vec2| (v[0] - p[0]).hypot(v[1] - p[1]);
        let vertices = t.vertices.iter().map(|(_, v)| *v);
        vertices
            .min_by(|v, w| far(v).total_cmp(&far(w)))
            .expect("the sketch has vertices")
    };
    let (a, b) = (at(a), at(b));
    (a[0] - b[0]).hypot(a[1] - b[1])
}

#[test]
fn an_end_on_an_arc_with_no_row_back_stays_a_touch() {
    let (geometry, mut contacts) = outline(Partner::Line, 2.6e-3);
    contacts.retain(|c| c.id != "on2");
    let t = detect_topology(&geometry, &contacts);
    let own = geometry[1].1.start.unwrap();
    assert!(
        t.vertices
            .iter()
            .any(|(_, v)| (v[0] - own[0]).hypot(v[1] - own[1]) < 1e-9),
        "the line keeps its own end"
    );
}
