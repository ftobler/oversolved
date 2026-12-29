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

/// A large arc and its long tangent side weld within millimetres of the corner.
/// A small arc joined there that comes back onto the side inside that reach
/// really crosses it.
#[test]
fn a_third_curve_that_crosses_close_to_the_corner_keeps_its_crossing() {
    let r = 1000.0;
    for slide in [0.0, 0.05, -0.05] {
        for back in [0.2_f64, 0.7, 2.0] {
            // The tip leaves the corner upwards and to the left, the side runs
            // down from it, and the hook bulges right of the side.
            let tip = arc([-r, 0.0], r, 0.0, 60.0);
            let far = tip.end.unwrap();
            let radius = 0.8 * back;
            let half = (0.5 * back / radius).asin().to_degrees();
            let centre = [
                -(radius * radius - 0.25 * back * back).sqrt(),
                -0.5 * back,
            ];
            // From beyond the side, through it at `back`, to the corner.
            let hook = arc(centre, radius, -half - 40.0, half);
            let geometry = vec![
                ("tip".into(), tip),
                ("side".into(), line([0.0, slide], [0.0, -r])),
                ("base".into(), line([0.0, -r], far)),
                ("hook".into(), hook),
            ];
            let contacts = vec![
                contact(
                    "j1",
                    ContactKind::Join,
                    end("side", "end"),
                    end("base", "start"),
                ),
                contact(
                    "j2",
                    ContactKind::Join,
                    end("base", "end"),
                    end("tip", "end"),
                ),
                contact(
                    "j3",
                    ContactKind::Join,
                    end("hook", "end"),
                    end("tip", "start"),
                ),
                contact("on1", ContactKind::On, end("side", "start"), whole("tip")),
                contact("on2", ContactKind::On, end("tip", "start"), whole("side")),
            ];
            let t = detect_topology(&geometry, &contacts);
            let label = format!("back at {back}, slid {slide}");
            assert_eq!(t.surfaces.len(), 2, "{label}: areas");
            let crossed = [0.0, -back];
            let nearest = t
                .vertices
                .iter()
                .map(|(_, v)| (v[0] - crossed[0]).hypot(v[1] - crossed[1]))
                .fold(f64::INFINITY, f64::min);
            assert!(nearest < 1e-6, "{label}: the crossing is off by {nearest}");
        }
    }
}

/// The curves of the spline outline, all along (0,0) (4,0) (8,3) (10,8).
#[derive(Clone, Copy, Debug, PartialEq)]
enum Wave {
    Bezier,
    /// The same shape walked from its other end.
    BezierReversed,
    /// An interpolating spline whose handle keeps the tangent.
    Fit,
}

/// A spline that leaves the origin along x, a tangent line that ends there
/// `slide` past the corner, and two lines that close the outline.
fn spline_outline(wave: Wave, slide: f64, size: f64) -> (Sketch, Vec<Contact>) {
    let at = |x: f64, y: f64| [x * size, y * size];
    let bezier = |p: [Vec2; 4]| InputEntity {
        kind: Some("spline".into()),
        start: Some(p[0]),
        c1: Some(p[1]),
        c2: Some(p[2]),
        end: Some(p[3]),
        ..Default::default()
    };
    let poles = [at(0.0, 0.0), at(4.0, 0.0), at(8.0, 3.0), at(10.0, 8.0)];
    let [p0, p1, p2, p3] = poles;
    let (wave, near, far) = match wave {
        Wave::Bezier => (bezier(poles), "start", "end"),
        Wave::BezierReversed => (bezier([p3, p2, p1, p0]), "end", "start"),
        Wave::Fit => (
            InputEntity {
                kind: Some("fit_spline".into()),
                points: Some(vec![p0, at(5.6, 1.6), p3]),
                handle_start: Some(at(1.5, 0.0)),
                ..Default::default()
            },
            "start",
            "end",
        ),
    };
    let geometry = vec![
        ("wave".into(), wave),
        ("side".into(), line(at(slide, 0.0), at(-10.0, 0.0))),
        ("back".into(), line(at(-10.0, 0.0), at(-10.0, 8.0))),
        ("top".into(), line(at(-10.0, 8.0), p3)),
    ];
    let contacts = vec![
        contact(
            "j1",
            ContactKind::Join,
            end("side", "end"),
            end("back", "start"),
        ),
        contact(
            "j2",
            ContactKind::Join,
            end("back", "end"),
            end("top", "start"),
        ),
        contact("j3", ContactKind::Join, end("top", "end"), end("wave", far)),
        contact("on1", ContactKind::On, end("side", "start"), whole("wave")),
        contact("on2", ContactKind::On, end("wave", near), whole("side")),
    ];
    (geometry, contacts)
}

#[test]
fn a_line_slid_along_a_spline_makes_one_corner_at_any_size() {
    for wave in [Wave::Bezier, Wave::BezierReversed, Wave::Fit] {
        for size in [1.0, 10.0, 100.0] {
            let want = area(&detect_topology(&spline_outline(wave, 0.0, size).0, &[]));
            for slide in [0.003, 0.005, 0.01] {
                // The rows bound the miss across the curves, and that bound
                // grows with the sketch as the miss of the same slide does.
                let (geometry, contacts) = spline_outline(wave, slide, size);
                let label = format!("{wave:?} x{size} slid {slide}");
                let t = detect_topology(&geometry, &contacts);
                assert_eq!(t.surfaces.len(), 1, "{label}: areas");
                assert_eq!(t.surfaces[0].boundary.len(), 4, "{label}: sides");
                assert!(
                    (area(&t) - want).abs() < 1e-4 * want,
                    "{label}: {} for {want}",
                    area(&t)
                );
            }
        }
    }
}

#[test]
fn bend_is_the_curvature_whatever_the_curve_is_made_of() {
    use crate::topology::dcel::build::bend;
    use crate::topology::profile_loops::EdgeGeom;
    for size in [0.01, 1.0, 100.0] {
        // The osculating circle of each curve at its start has this radius.
        let ellipse = EdgeGeom::EllipseArc {
            center: [0.0, 0.0],
            a: 4.0 * size,
            b: 2.0 * size,
            theta: 30.0,
            angle_start_deg: 0.0,
            angle_end_deg: 90.0,
            ccw: true,
            start: [0.0, 0.0],
            end: [0.0, 0.0],
        };
        let near = |got: f64, want: f64| (got * size / want - 1.0).abs() < 1e-9;
        assert!(near(bend(&ellipse), 1.0), "a over b squared at the tip");
        let p = |x: f64, y: f64| [x * size, y * size];
        let (p0, p1, p2, p3) = (p(0.0, 0.0), p(4.0, 0.0), p(8.0, 3.0), p(10.0, 8.0));
        // Two thirds of the third pole's height over the first leg squared.
        let want = 2.0 / 3.0 * 3.0 / 16.0;
        let bezier = EdgeGeom::Spline {
            start: p0,
            c1: p1,
            c2: p2,
            end: p3,
        };
        assert!(near(bend(&bezier), want), "bezier x{size}");
        let fit = EdgeGeom::FitSpline {
            poles: vec![p0, p1, p2, p3],
            knots: vec![0.0, 7.0],
        };
        assert!(near(bend(&fit), want), "fit spline x{size}");
    }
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

#[test]
fn rows_that_were_not_met_make_no_corner() {
    // The side runs beside the tip arc, along its tangent and a hundredth of
    // the slide off it: near enough along the curves, but they do not touch.
    let (mut geometry, contacts) = outline(Partner::Line, 2.6e-3);
    let off = 3e-4;
    let out = geometry[0].1.start.unwrap().map(|x| x * off / R);
    let side = &mut geometry[1].1;
    for p in [&mut side.start, &mut side.end].into_iter().flatten() {
        *p = [p[0] + out[0], p[1] + out[1]];
    }
    let own = side.start.unwrap();
    let t = detect_topology(&geometry, &contacts);
    let gap = own_ends_apart(&t, geometry[0].1.start.unwrap(), own);
    assert!(gap > MERGE, "the ends were welded");
    assert!(
        t.unmet_contacts.iter().any(|c| c.id == "on1"),
        "the row is reported: {:?}",
        t.unmet_contacts
    );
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
